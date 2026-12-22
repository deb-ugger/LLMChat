#include "AsciiText.h"
#include "UsageStore.h"
#include "SqliteUsageDb.h"

#include <algorithm>
#include <atomic>
#include <unordered_map>
#include <chrono>
#include <cstdio>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <unordered_set>

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#endif

namespace fs = std::filesystem;
using json = nlohmann::json;

namespace {

constexpr auto modelWindow = std::chrono::seconds(10);

bool usageTokensKnown(const json& row)
{
    return row.value("totalTokens", 0) >= 0 && row.value("promptTokens", 0) >= 0;
}

int usageTokenField(const json& row, const char* key)
{
    const int v = row.value(key, 0);
    return v < 0 ? 0 : v;
}

std::string usageRequestType(const json& row)
{
    if (row.value("requestType", "") == "supplement")
        return "supplement";
    return row.value("ok", false) ? "ok" : "fail";
}

using ascii_text::trimCopy;

std::string toLower(std::string s)
{
    for (char& c : s)
        c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    return s;
}

std::string makeId()
{
    using clock = std::chrono::system_clock;
    const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
                        clock::now().time_since_epoch())
                        .count();
    static std::atomic<int> seq{0};
    const int n = seq.fetch_add(1);
    std::ostringstream oss;
    oss << "u" << ms << "-" << (n & 0xffff);
    return oss.str();
}

int localUtcOffsetMinutes()
{
#ifdef _WIN32
    TIME_ZONE_INFORMATION tzi{};
    const DWORD r = GetTimeZoneInformation(&tzi);
    long bias = tzi.Bias;
    if (r == TIME_ZONE_ID_DAYLIGHT)
        bias += tzi.DaylightBias;
    else if (r == TIME_ZONE_ID_STANDARD)
        bias += tzi.StandardBias;
    // Bias is minutes west of UTC; we want east-positive offset.
    return static_cast<int>(-bias);
#else
    const std::time_t t = std::time(nullptr);
    std::tm local{};
    std::tm utc{};
    localtime_r(&t, &local);
    gmtime_r(&t, &utc);
    return static_cast<int>(std::difftime(std::mktime(&local), timegm(&utc)) / 60);
#endif
}

} // namespace

UsageEvent UsageStore::makeEventSkeleton()
{
    UsageEvent ev;
    ev.id = makeId();

    const auto now = std::chrono::system_clock::now();
    const std::time_t t = std::chrono::system_clock::to_time_t(now);
    std::tm local{};
#ifdef _WIN32
    localtime_s(&local, &t);
#else
    localtime_r(&t, &local);
#endif

    char dateBuf[16];
    char timeBuf[16];
    char tsBuf[40];
    std::strftime(dateBuf, sizeof(dateBuf), "%Y-%m-%d", &local);
    std::strftime(timeBuf, sizeof(timeBuf), "%H:%M:%S", &local);

    const int offsetMin = localUtcOffsetMinutes();
    const char sign = offsetMin >= 0 ? '+' : '-';
    const int absMin = offsetMin >= 0 ? offsetMin : -offsetMin;
    std::snprintf(
        tsBuf,
        sizeof(tsBuf),
        "%sT%s%c%02d:%02d",
        dateBuf,
        timeBuf,
        sign,
        absMin / 60,
        absMin % 60);

    ev.ts = tsBuf;
    ev.date = dateBuf;
    ev.year = local.tm_year + 1900;
    ev.time = timeBuf;
    return ev;
}

std::string UsageStore::engineKindForProvider(const std::string& provider)
{
    const std::string p = toLower(trimCopy(provider));
    if (p.empty() || p == "llm")
        return "";
    if (p == "baidu" || p == "youdao" || p == "sogou" || p == "niutrans")
        return "keyed";
    return "free";
}

std::string UsageStore::hostFromApiUrl(const std::string& apiUrl)
{
    std::string u = trimCopy(apiUrl);
    if (u.empty())
        return "";
    const auto scheme = u.find("://");
    size_t start = scheme == std::string::npos ? 0 : scheme + 3;
    size_t end = u.find_first_of("/?#", start);
    if (end == std::string::npos)
        end = u.size();
    std::string host = u.substr(start, end - start);
    const auto at = host.rfind('@');
    if (at != std::string::npos)
        host = host.substr(at + 1);
    const auto colon = host.find(':');
    if (colon != std::string::npos)
        host = host.substr(0, colon);
    return toLower(host);
}

std::string UsageStore::vendorFromHostOrModel(
    const std::string& apiHost,
    const std::string& model,
    const std::string& hintVendor)
{
    const std::string hv = trimCopy(hintVendor);
    if (!hv.empty())
        return hv;

    const std::string h = toLower(apiHost);
    if (h.find("deepseek") != std::string::npos)
        return "DeepSeek";
    if (h.find("openai") != std::string::npos)
        return "OpenAI";
    if (h.find("googleapis") != std::string::npos || h.find("generativelanguage") != std::string::npos)
        return "Google";
    if (h.find("dashscope") != std::string::npos || h.find("aliyun") != std::string::npos)
        return "通义";

    const std::string m = toLower(model);
    if (m.find("deepseek") != std::string::npos)
        return "DeepSeek";
    if (m.rfind("gpt-", 0) == 0 || m.find("o1") == 0 || m.find("o3") == 0)
        return "OpenAI";
    if (m.find("gemini") != std::string::npos)
        return "Google";
    if (m.find("qwen") != std::string::npos)
        return "通义";

    if (!h.empty())
        return h;
    return "unknown";
}

UsageStore::UsageStore(std::string filePath)
    : path_(std::move(filePath))
    , sqlite_(std::make_unique<SqliteUsageDb>(path_))
{
}

UsageStore::~UsageStore() = default;

json UsageStore::toJson(const UsageEvent& ev) const
{
    return json{
        {"id", ev.id},
        {"ts", ev.ts},
        {"date", ev.date},
        {"year", ev.year},
        {"time", ev.time},
        {"feature", ev.feature},
        {"ok", ev.ok},
        {"requestType", ev.requestType},
        {"errorCode", ev.errorCode},
        {"channel", ev.channel},
        {"engineId", ev.engineId},
        {"engineKind", ev.engineKind},
        {"vendor", ev.vendor},
        {"model", ev.model},
        {"apiHost", ev.apiHost},
        {"promptTokens", ev.promptTokens},
        {"completionTokens", ev.completionTokens},
        {"totalTokens", ev.totalTokens},
        {"cacheReadTokens", ev.cacheReadTokens},
        {"cacheWriteTokens", ev.cacheWriteTokens},
        {"sourceChars", ev.sourceChars},
        {"endpoint", ev.endpoint},
        {"note", ev.note},
        {"errorMessage", ev.errorMessage},
    };
}

void UsageStore::append(const UsageEvent& ev)
{
    std::lock_guard<std::mutex> lock(mu_);
    try
    {
        const json row = toJson(ev);
        if (sqlite_ && sqlite_->upsert(row))
            return;

        // Keep a JSONL fallback if the system SQLite library is unavailable.
        const fs::path p(path_);
        std::error_code ec;
        fs::create_directories(p.parent_path(), ec);
        std::ofstream out(p, std::ios::binary | std::ios::app);
        if (!out)
            return;
        out << row.dump() << "\n";
        out.flush();
    }
    catch (...)
    {
        // Never break API calls due to usage logging.
    }
}

void UsageStore::markPending(UsageEvent& ev)
{
    ev.ok = false;
    ev.errorCode = "PENDING";
    ev.promptTokens = kUsageTokensUnknown;
    ev.completionTokens = kUsageTokensUnknown;
    ev.totalTokens = kUsageTokensUnknown;
    ev.cacheReadTokens = kUsageTokensUnknown;
    ev.cacheWriteTokens = kUsageTokensUnknown;
    ev.errorMessage =
        "请求未完成（等待响应时程序已退出），Token 消耗未知";
    append(ev);
    if (ev.channel == "llm" && !ev.model.empty() && ev.requestType.empty()) {
        std::lock_guard lock(activityMutex_);
        activeModelRequests_[ev.id] = ev.model;
    }
}

void UsageStore::finalize(const UsageEvent& ev)
{
    try {
        std::lock_guard lock(activityMutex_);
        activeModelRequests_.erase(ev.id);
        if (ev.channel == "llm" && !ev.model.empty() && ev.requestType.empty()) {
            const auto now = ActivityClock::now();
            pruneModelActivity(now);
            recentCompletions_.push_back({now, ev.model, std::max(0, ev.completionTokens)});
        }
    } catch (...) {
        // Activity counters must not interfere with usage persistence.
    }
    append(ev);
}

void UsageStore::pruneModelActivity(ActivityClock::time_point now)
{
    while (!recentCompletions_.empty() && recentCompletions_.front().at <= now - modelWindow)
        recentCompletions_.pop_front();
}

ModelActivity UsageStore::recentModelActivity()
{
    std::lock_guard lock(activityMutex_);
    pruneModelActivity(ActivityClock::now());
    uint64_t tokens = 0;
    std::unordered_set<std::string_view> models;
    for (const auto& completion : recentCompletions_)
    {
        tokens += completion.completionTokens;
        models.insert(completion.model);
    }
    return {static_cast<double>(tokens) / modelWindow.count(), models.size(), activeModelRequests_.size()};
}

bool UsageStore::clear()
{
    std::lock_guard<std::mutex> lock(mu_);
    try
    {
        // Preserve the fallback log if an existing database cannot be cleared.
        if (sqlite_ && (sqlite_->available() || fs::exists(sqlite_->databasePath())) && !sqlite_->clear())
            return false;
        std::error_code ec;
        fs::remove(path_, ec);
        return !ec;
    }
    catch (const fs::filesystem_error&)
    {
        return false;
    }
}

bool UsageStore::dateInRange(
    const std::string& date,
    const std::string& fromDate,
    const std::string& toDate)
{
    if (!fromDate.empty() && date < fromDate)
        return false;
    if (!toDate.empty() && date > toDate)
        return false;
    return true;
}

std::vector<json> UsageStore::events(
    const std::string& fromDate,
    const std::string& toDate,
    const std::string& feature,
    const std::string& okFilter) const
{
    std::lock_guard<std::mutex> lock(mu_);
    std::vector<json> out;
    std::vector<json> rows;
    if (sqlite_ && sqlite_->query(fromDate, toDate, feature, okFilter, out))
        return out;

    std::ifstream in(path_, std::ios::binary);
    if (!in)
        return out;

    std::string line;
    while (std::getline(in, line))
    {
        if (trimCopy(line).empty())
            continue;
        try
        {
            json row = json::parse(line);
            const std::string date = row.value("date", "");
            if (!dateInRange(date, fromDate, toDate))
                continue;
            if (!feature.empty() && row.value("feature", "") != feature)
                continue;
            const std::string requestType = usageRequestType(row);
            if (okFilter == "ok" && requestType != "ok")
                continue;
            if (okFilter == "fail" && requestType != "fail")
                continue;
            if (okFilter == "supplement" && requestType != "supplement")
                continue;
            rows.push_back(std::move(row));
        }
        catch (...)
        {
        }
    }

    std::unordered_map<std::string, size_t> lastIdxById;
    for (size_t i = 0; i < rows.size(); ++i)
    {
        const std::string id = rows[i].value("id", "");
        if (!id.empty())
            lastIdxById[id] = i;
    }

    for (size_t i = 0; i < rows.size(); ++i)
    {
        const std::string id = rows[i].value("id", "");
        if (!id.empty())
        {
            const auto it = lastIdxById.find(id);
            if (it == lastIdxById.end() || it->second != i)
                continue;
        }
        out.push_back(rows[i]);
    }
    return out;
}

std::vector<json> UsageStore::eventPage(
    const std::string& fromDate,
    const std::string& toDate,
    const std::string& feature,
    const std::string& okFilter,
    int page,
    int pageSize,
    int& totalRows,
    const std::function<bool(const json&)>& matches) const
{
    page = std::max(1, page);
    pageSize = std::max(1, std::min(200, pageSize));
    {
        std::lock_guard<std::mutex> lock(mu_);
        std::vector<json> rows;
        if (sqlite_
            && sqlite_->queryPage(
                fromDate,
                toDate,
                feature,
                okFilter,
                page,
                pageSize,
                rows,
                totalRows,
                matches))
            return rows;
    }

    auto rows = events(fromDate, toDate, feature, okFilter);
    std::reverse(rows.begin(), rows.end());
    std::stable_sort(rows.begin(), rows.end(), [](const json& a, const json& b) {
        return a.value("ts", "") > b.value("ts", "");
    });
    if (matches)
        std::erase_if(rows, [&](const json& row) { return !matches(row); });
    totalRows = static_cast<int>(rows.size());
    const size_t begin = std::min(
        rows.size(),
        static_cast<size_t>(page - 1) * static_cast<size_t>(pageSize));
    const size_t end = std::min(rows.size(), begin + static_cast<size_t>(pageSize));
    return std::vector<json>(rows.begin() + begin, rows.begin() + end);
}

std::vector<json> UsageStore::chartBuckets(
    const std::string& fromDate,
    const std::string& toDate,
    const std::string& feature,
    const std::string& okFilter) const
{
    {
        std::lock_guard<std::mutex> lock(mu_);
        std::vector<json> rows;
        if (sqlite_
            && sqlite_->aggregateByMinute(fromDate, toDate, feature, okFilter, rows))
            return rows;
    }
    return events(fromDate, toDate, feature, okFilter);
}

json UsageStore::summaryFromEvents(
    const std::vector<json>& rows,
    const std::string& groupBy)
{
    json buckets = json::object();

    auto keyOf = [&](const json& row) -> std::string {
        const std::string gb = groupBy.empty() ? "feature" : groupBy;
        if (gb == "day")
            return row.value("date", "unknown");
        if (gb == "engine")
        {
            const std::string ch = row.value("channel", "");
            if (ch == "llm")
                return "";
            const std::string id = row.value("engineId", "");
            const std::string kind = row.value("engineKind", "");
            if (id.empty())
                return "";
            return kind.empty() ? id : (id + "|" + kind);
        }
        if (gb == "llm")
        {
            if (row.value("channel", "") != "llm")
                return "";
            const std::string vendor = row.value("vendor", "unknown");
            const std::string model = row.value("model", "unknown");
            return vendor + "|" + model;
        }
        if (gb == "band")
        {
            const std::string band = row.value(
                "pricingBand",
                row.value("band", "flat"));
            if (band == "idle" || band == "peak")
                return band;
            return "flat";
        }
        // feature
        return row.value("feature", "unknown");
    };

    for (const auto& row : rows)
    {
        const std::string key = keyOf(row);
        if (key.empty())
            continue;
        if (!buckets.contains(key))
        {
            buckets[key] = {
                {"key", key},
                {"requests", 0},
                {"ok", 0},
                {"fail", 0},
                {"supplement", 0},
                {"promptTokens", 0},
                {"completionTokens", 0},
                {"totalTokens", 0},
                {"cacheReadTokens", 0},
                {"cacheWriteTokens", 0},
                {"sourceChars", 0},
                {"cost", 0.0},
            };
        }
        auto& b = buckets[key];
        const int requests = std::max(1, row.value("requests", 1));
        b["requests"] = b.value("requests", 0) + requests;
        const std::string requestType = usageRequestType(row);
        if (row.contains("okCount") || row.contains("failCount")
            || row.contains("supplementCount"))
        {
            b["ok"] = b.value("ok", 0) + row.value("okCount", 0);
            b["fail"] = b.value("fail", 0) + row.value("failCount", 0);
            b["supplement"] =
                b.value("supplement", 0) + row.value("supplementCount", 0);
        }
        else if (requestType == "supplement")
            b["supplement"] = b.value("supplement", 0) + requests;
        else if (requestType == "ok")
            b["ok"] = b.value("ok", 0) + requests;
        else
            b["fail"] = b.value("fail", 0) + requests;
        if (usageTokensKnown(row))
        {
            b["promptTokens"] =
                b.value("promptTokens", 0) + usageTokenField(row, "promptTokens");
            b["completionTokens"] = b.value("completionTokens", 0)
                + usageTokenField(row, "completionTokens");
            b["totalTokens"] =
                b.value("totalTokens", 0) + usageTokenField(row, "totalTokens");
            b["cacheReadTokens"] = b.value("cacheReadTokens", 0)
                + usageTokenField(row, "cacheReadTokens");
            b["cacheWriteTokens"] = b.value("cacheWriteTokens", 0)
                + usageTokenField(row, "cacheWriteTokens");
        }
        b["sourceChars"] = b.value("sourceChars", 0) + row.value("sourceChars", 0);
        b["cost"] = b.value("cost", 0.0) + row.value("cost", 0.0);
    }

    json items = json::array();
    for (auto it = buckets.begin(); it != buckets.end(); ++it)
    {
        const auto& b = it.value();
        const int requests = b.value("requests", 0);
        const int totalTokens = b.value("totalTokens", 0);
        if (requests <= 0 && totalTokens <= 0)
            continue;
        items.push_back(b);
    }

    return json{
        {"ok", true},
        {"groupBy", groupBy.empty() ? "feature" : groupBy},
        {"items", items},
        {"totalEvents", static_cast<int>(rows.size())},
    };
}

json UsageStore::summary(
    const std::string& fromDate,
    const std::string& toDate,
    const std::string& feature,
    const std::string& groupBy,
    const std::string& okFilter) const
{
    return summaryFromEvents(events(fromDate, toDate, feature, okFilter), groupBy);
}
