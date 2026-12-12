#include "Providers.h"

#ifdef _WIN32
#include <atomic>
#include <chrono>
#include <cctype>
#include <map>
#include <mutex>
#include <regex>
#include <utility>
#include <vector>

namespace translation {

std::string bingPageOrigin(const HttpResult& page, const std::string& fallback)
{
    bool https; std::wstring host, path; INTERNET_PORT port;
    if (!parseUrl(page.finalUrl, https, host, port, path)) return fallback;
    const bool standardPort = port == (https ? INTERNET_DEFAULT_HTTPS_PORT : INTERNET_DEFAULT_HTTP_PORT);
    return std::string(https ? "https://" : "http://") + fromWide(host) + (standardPort ? "" : ":" + std::to_string(port));
}

std::string bingInstanceId(const std::string& html)
{
    static const std::regex instance(R"regex(data-iid\s*=\s*"(translator\.[^"]+)")regex");
    std::smatch match;
    return std::regex_search(html, match, instance) ? match[1].str() : "";
}

namespace {

std::string mapLangForBing(std::string lang)
{
    lang = toLower(lang);
    if (lang == "zh-cn" || lang == "zh" || lang == "cn") return "zh-Hans";
    if (lang == "zh-tw") return "zh-Hant";
    if (lang == "auto") return "";
    return lang;
}

struct BingCred {
    std::string host;
    std::string iid;
    std::string ig;
    std::string key;
    std::string token;
    std::string cookies;
    std::chrono::steady_clock::time_point expires{};
};

bool parseCreds(const std::string& html, BingCred& out)
{
    static const std::regex pageId(R"regex(IG:"([^"]+)")regex");
    static const std::regex parameters(R"regex(params_AbusePreventionHelper\s*=\s*\[\s*(\d+)\s*,\s*"([^"]+)")regex");
    out.iid = bingInstanceId(html);
    std::smatch match;
    if (!std::regex_search(html, match, pageId)) return false;
    out.ig = match[1].str();
    if (!std::regex_search(html, match, parameters)) return false;
    out.key = match[1].str();
    out.token = match[2].str();
    return !out.iid.empty() && !out.ig.empty() && !out.key.empty() && !out.token.empty();
}

std::string fetchBingPage(BingCred& cred)
{
    std::string lastErr;
    for (const std::string host : {"https://cn.bing.com", "https://www.bing.com"})
    {
        const HttpResult page = winHttpGet(host + "/translator");
        if (!page.ok || page.body.empty())
        {
            lastErr = page.error.empty()
                ? ("HTTP " + std::to_string(page.status) + " from " + host + "/translator")
                : page.error;
            continue;
        }
        if (!parseCreds(page.body, cred))
        {
            lastErr = "Cannot parse Bing translator tokens from " + host;
            continue;
        }
        cred.host = bingPageOrigin(page, host);
        cred.cookies = page.cookies;
        return {};
    }
    return lastErr;
}

std::string translationCredentials(BingCred& cred, bool refresh = false)
{
    static std::mutex mu;
    static BingCred cache;
    const auto now = std::chrono::steady_clock::now();
    {
        std::lock_guard lock(mu);
        if (refresh && cache.token == cred.token) cache = {};
        if (now < cache.expires)
        {
            cred = cache;
            return {};
        }
    }
    BingCred next;
    const auto error = fetchBingPage(next);
    if (!error.empty()) return error;
    next.expires = now + std::chrono::minutes(25);
    {
        std::lock_guard lock(mu);
        cache = next;
    }
    cred = std::move(next);
    return {};
}

HttpResult postBing(const BingCred& cred, const std::string& fields, bool lookup)
{
    static std::atomic<unsigned long long> sequence{0};
    const auto requestId = lookup ? 1 : ++sequence;
    const auto url = cred.host + (lookup ? "/tlookupv3" : "/ttranslatev3")
        + "?isVertical=1&IG=" + urlEncode(cred.ig)
        + "&IID=" + urlEncode(cred.iid + "." + std::to_string(requestId));
    auto form = fields + "&token=" + urlEncode(cred.token) + "&key=" + urlEncode(cred.key);
    if (!lookup) form += "&tryFetchingGenderDebiasedTranslations=true";
    std::wstring headers =
        L"Content-Type: application/x-www-form-urlencoded\r\n"
        L"Origin: " + toWide(cred.host) + L"\r\n"
        L"Referer: " + toWide(cred.host + "/translator") + L"\r\n";
    if (!cred.cookies.empty())
        headers += L"Cookie: " + toWide(cred.cookies) + L"\r\n";
    return winHttpPost(url, form, headers);
}

} // namespace

TranslateResult translateBing(const std::string& text, const std::string& source, const std::string& target)
{
    TranslateResult result;
    result.provider = "bing";
    BingCred cred;
    // Credential bootstrap hits Bing over the network.
    result.externalCall = true;
    const std::string credErr = translationCredentials(cred);
    if (!credErr.empty())
    {
        result.error = withZhHint(
            credErr,
            "无法取得 Bing 网页翻译凭证，请检查网络或代理后重试");
        return result;
    }

    const std::string from = mapLangForBing(source.empty() ? "en" : source);
    const std::string to = mapLangForBing(target.empty() ? "zh-CN" : target);
    const std::string fromLang = from.empty() ? "auto-detect" : from;

    const std::string fields =
        "fromLang=" + urlEncode(fromLang)
        + "&to=" + urlEncode(to)
        + "&text=" + urlEncode(text);

    auto http = postBing(cred, fields, false);
    // Token expired / challenge → refresh once
    if (http.status == 401 || http.status == 403 || http.status == 404
        || http.body.find("\"statusCode\":") != std::string::npos || (http.ok && http.body.empty()))
    {
        if (translationCredentials(cred, true).empty()) http = postBing(cred, fields, false);
    }

    if (!http.ok || looksLikeHtml(http.body) || http.body.empty())
    {
        const std::string raw = http.error.empty()
            ? (http.body.empty() ? "Empty response from Bing webpage API" : "HTTP " + std::to_string(http.status) + " from Bing webpage API")
            : http.error;
        result.error = withZhHint(
            raw,
            "Bing 翻译请求失败，请稍后重试、检查代理，或换有道/大模型");
        if (http.ok && http.body.empty()) result.code = "EMPTY_RESPONSE";
        return result;
    }

    try
    {
        const json root = json::parse(http.body);
        // Webpage API: [{ translations: [{ text }] }]
        // or { statusCode, … }
        if (root.is_object() && root.contains("statusCode"))
        {
            result.error = withZhHint(
                "Bing status " + root.value("statusCode", json(0)).dump(),
                "Bing 拒绝了请求（可能触发风控），请稍后再试");
            return result;
        }
        if (root.is_array() && !root.empty())
        {
            const json& first = root[0];
            if (first.contains("translations")
                && first["translations"].is_array()
                && !first["translations"].empty())
            {
                result.translation =
                    first["translations"][0].value("text", "");
            }
        }
        if (result.translation.empty())
        {
            result.error = withZhHint(
                "Empty translation from Bing",
                "Bing 翻译结果为空，请稍后重试或更换引擎");
            return result;
        }
        if (looksLikeHtml(result.translation))
        {
            result.translation.clear();
            result.error = withZhHint(
                "Bing translation looked like HTML",
                "Bing 翻译返回异常，请稍后重试或更换引擎");
            return result;
        }
        result.ok = true;
    }
    catch (const std::exception& ex)
    {
        result.error = withZhHint(
            std::string("Parse Bing failed: ") + ex.what(),
            "Bing 翻译返回无法解析，请稍后重试或更换引擎");
    }
    return result;
}

json lookupBingDictionaryJson(
    const std::string& word,
    const std::string& source,
    const std::string& target)
{
    json out = json::object();
    out["ok"] = false;
    BingCred cred;
    const auto error = fetchBingPage(cred);
    if (!error.empty())
    {
        out["error"] = withZhHint(error, "无法打开必应翻译页获取词典凭证，请检查网络后重试");
        return out;
    }

    const std::string from = mapLangForBing(source.empty() ? "en" : source);
    const std::string to = mapLangForBing(target.empty() ? "zh-CN" : target);
    const std::string fields =
        "text=" + urlEncode(word)
        + "&from=" + urlEncode(from.empty() ? "en" : from)
        + "&to=" + urlEncode(to.empty() ? "zh-Hans" : to);
    const HttpResult http = postBing(cred, fields, true);
    if (!http.ok)
    {
        out["error"] = withZhHint(
            http.error.empty()
                ? ("HTTP " + std::to_string(http.status) + " from Bing dictionary")
                : http.error,
            "必应词典请求失败，请稍后重试");
        return out;
    }

    try
    {
        const json root = json::parse(http.body);
        if (!root.is_array() || root.empty())
        {
            out["error"] = withZhHint(
                "Empty Bing dictionary response",
                "未找到该词的词典义项");
            return out;
        }
        const json& row = root[0];
        json entry;
        entry["word"] = row.value("displaySource", row.value("normalizedSource", word));
        entry["phonetics"] = json::array();
        entry["meanings"] = json::array();

        auto mapPos = [](std::string tag) {
            for (char& c : tag) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
            if (tag == "adj") return std::string("adjective");
            if (tag == "adv") return std::string("adverb");
            if (tag == "noun" || tag == "verb" || tag == "pronoun"
                || tag == "preposition" || tag == "conjunction"
                || tag == "interjection" || tag == "article")
                return tag;
            return tag.empty() ? std::string("unknown") : tag;
        };

        std::map<std::string, json> byPos;
        if (row.contains("translations") && row["translations"].is_array())
        {
            for (const auto& tr : row["translations"])
            {
                const std::string pos = mapPos(tr.value("posTag", ""));
                if (!byPos.count(pos))
                {
                    byPos[pos] = {
                        {"partOfSpeech", pos},
                        {"definitions", json::array()},
                        {"synonyms", json::array()},
                    };
                }
                const std::string def = tr.value(
                    "displayTarget",
                    tr.value("normalizedTarget", ""));
                if (!def.empty())
                {
                    byPos[pos]["definitions"].push_back({{"definition", def}});
                }
                if (tr.contains("backTranslations") && tr["backTranslations"].is_array())
                {
                    for (const auto& bt : tr["backTranslations"])
                    {
                        const std::string syn = bt.value(
                            "displayText",
                            bt.value("normalizedText", ""));
                        if (syn.empty()) continue;
                        auto& arr = byPos[pos]["synonyms"];
                        bool exists = false;
                        for (const auto& x : arr)
                        {
                            if (x.get<std::string>() == syn)
                            {
                                exists = true;
                                break;
                            }
                        }
                        if (!exists && arr.size() < 12) arr.push_back(syn);
                    }
                }
            }
        }
        for (auto& kv : byPos)
        {
            if (!kv.second["definitions"].empty())
                entry["meanings"].push_back(kv.second);
        }
        if (entry["meanings"].empty())
        {
            out["error"] = withZhHint(
                "No meanings in Bing dictionary",
                "未找到该词的词典义项");
            return out;
        }
        out["ok"] = true;
        out["entry"] = entry;
        out["provider"] = "bing";
    }
    catch (const std::exception& ex)
    {
        out["error"] = withZhHint(
            std::string("Parse Bing dictionary failed: ") + ex.what(),
            "词典返回无法解析，请稍后重试");
    }
    return out;
}

} // namespace translation
#endif
