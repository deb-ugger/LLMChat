#include "DashboardData.h"
#include <nlohmann/json.hpp>
#include <algorithm>
#include <cstdint>
#include <map>
#include <string>
#include <tuple>

namespace dashboard {
using Json = nlohmann::json;

Json outputRecords(std::string_view text) {
    auto records = Json::array();
    bool incomplete = false;
    size_t lines = 0;
    while (!text.empty()) {
        const auto end = text.find('\n');
        auto line = text.substr(0, end);
        text.remove_prefix(end == text.npos ? text.size() : end + 1);
        if (line.find_first_not_of(" \t\r") == line.npos) continue;
        ++lines;
        auto row = Json::parse(line.begin(), line.end(), nullptr, false);
        if (!row.is_object() || !row.contains("id") || !row.at("id").is_string()
            || !row.contains("text") || !row.at("text").is_string()) {
            incomplete = true;
            continue;
        }
        records.push_back(std::move(row));
    }
    return {{"records",std::move(records)}, {"lineCount",lines}, {"incomplete",incomplete}};
}

std::vector<Json> hourlyChart(const std::vector<Json>& priced) {
    // Prices are computed at the original minute. Keep dissimilar token
    // accounting separate so max(prompt - cache, 0) stays additive.
    using Key = std::tuple<std::string, std::string, std::string, std::string, std::string,
                           std::string, std::string, std::string, std::string, bool, bool>;
    std::map<Key, size_t> index;
    std::vector<Json> result;
    for (const auto& row : priced) {
        const auto time = row.value("time", "");
        const auto prompt = row.value("promptTokens", int64_t{});
        const auto cached = row.value("cacheReadTokens", int64_t{}) + row.value("cacheWriteTokens", int64_t{});
        const auto total = row.value("totalTokens", int64_t{});
        if (time.size() < 5 || time[2] != ':' || prompt < 0 || total < 0 ||
            row.value("completionTokens",0) < 0 || row.value("cacheReadTokens",0) < 0 || row.value("cacheWriteTokens",0) < 0 ||
            (total > 0 && !prompt && !cached && !row.value("completionTokens",0))) {
            result.push_back(row);
            continue;
        }
        const auto hour = time.substr(0,2) + ":00:00";
        const auto day = row.value("date","");
        Key key{day,hour,row.value("channel",""),row.value("vendor",""),row.value("model",""),
                row.value("engineId",""),row.value("engineKind",""),row.value("feature",""),
                row.value("pricingBand","flat"),cached>prompt,row.contains("cost")};
        auto [it, fresh] = index.try_emplace(std::move(key), result.size());
        if (fresh) {
            result.push_back(row);
            auto& bucket = result.back();
            bucket["time"] = hour;
            bucket["ts"] = day + "T" + hour;
            bucket["requestType"] = "";
            for (auto field : {"requests","okCount","failCount","supplementCount","promptTokens","completionTokens",
                               "cacheReadTokens","cacheWriteTokens","totalTokens","sourceChars"})
                bucket[field] = 0;
            if (row.contains("cost")) bucket["cost"] = 0.0;
        }
        auto& bucket = result[it->second];
        const auto count = std::max<int64_t>(1, row.value("requests",int64_t{1}));
        const bool supplement = row.value("requestType","") == "supplement";
        const bool ok = row.value("ok",false);
        auto add = [&](const char* field, int64_t value) {
            bucket[field] = bucket.at(field).get<int64_t>() + value;
        };
        add("requests",count);
        add("okCount",row.value("okCount",(!supplement && ok) ? count : 0));
        add("failCount",row.value("failCount",(!supplement && !ok) ? count : 0));
        add("supplementCount",row.value("supplementCount",supplement ? count : 0));
        for (auto field : {"promptTokens","completionTokens","cacheReadTokens","cacheWriteTokens","totalTokens","sourceChars"})
            add(field,row.value(field,int64_t{}));
        if (row.contains("cost")) bucket["cost"] = bucket.at("cost").get<double>() + row.value("cost",0.0);
    }
    return result;
}
}
