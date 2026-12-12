#include "TranslateClient.h"
#include "translate/Providers.h"
#include "RequestCancellation.h"

#include <algorithm>
#include <cctype>
#include <functional>
#include <sstream>
#include <utility>
#include <vector>

using namespace translation;

namespace translation {
size_t utf8CharLen(unsigned char lead)
{
    if (lead < 0x80) return 1;
    if ((lead >> 5) == 0x6) return 2;
    if ((lead >> 4) == 0xE) return 3;
    if ((lead >> 3) == 0x1E) return 4;
    return 1;
}

size_t utf8CodepointCount(const std::string& s)
{
    size_t count = 0;
    for (size_t i = 0; i < s.size();)
    {
        const size_t n = utf8CharLen(static_cast<unsigned char>(s[i]));
        i += std::min(n, s.size() - i);
        ++count;
    }
    return count;
}
} // namespace translation

namespace {

constexpr size_t kMyMemoryMaxQueryChars = 450;
constexpr size_t kGoogleMaxQueryChars = 1200;

void replaceAllInPlace(std::string& str, const std::string& from, const std::string& to)
{
    if (from.empty()) return;
    size_t pos = 0;
    while ((pos = str.find(from, pos)) != std::string::npos)
    {
        str.replace(pos, from.size(), to);
        pos += to.size();
    }
}

/**
 * MT engines (esp. Google) often drop "+" in "C++" / "#" in "C#".
 * Protect with stable ASCII placeholders, then restore after translate.
 * Encoding itself is fine ( '+' → "%2B" ); this is an engine quirk.
 */
std::string protectCodeTokens(std::string s)
{
    // Longer tokens first
    replaceAllInPlace(s, "C++", "@@CPP@@");
    replaceAllInPlace(s, "c++", "@@cpp@@");
    replaceAllInPlace(s, "C#", "@@CSHARP@@");
    replaceAllInPlace(s, "c#", "@@csharp@@");
    replaceAllInPlace(s, "F#", "@@FSHARP@@");
    replaceAllInPlace(s, "f#", "@@fsharp@@");
    return s;
}

std::string restoreCodeTokens(std::string s)
{
    replaceAllInPlace(s, "@@CPP@@", "C++");
    replaceAllInPlace(s, "@@cpp@@", "c++");
    replaceAllInPlace(s, "@@CSHARP@@", "C#");
    replaceAllInPlace(s, "@@csharp@@", "c#");
    replaceAllInPlace(s, "@@FSHARP@@", "F#");
    replaceAllInPlace(s, "@@fsharp@@", "f#");
    // Engines sometimes insert spaces inside placeholders
    replaceAllInPlace(s, "@@ CPP @@", "C++");
    replaceAllInPlace(s, "@@ cpp @@", "c++");
    replaceAllInPlace(s, "@@ CSHARP @@", "C#");
    replaceAllInPlace(s, "@@ csharp @@", "c#");
    return s;
}

TranslateResult restoreCodeTokensResult(TranslateResult r)
{
    if (r.ok) r.translation = restoreCodeTokens(std::move(r.translation));
    return r;
}

std::string normalizeProvider(std::string p)
{
    p = toLower(p);
    if (p.empty() || p == "free") return "mymemory";
    if (p == "blind" || p == "microsoft") return "bing";
    if (p == "xiaoniu" || p == "niu") return "niutrans";
    return p;
}

#ifdef _WIN32
json parseEngineKeys(const std::string& raw)
{
    if (raw.empty()) return json::object();
    try
    {
        auto j = json::parse(raw);
        if (j.is_object()) return j;
    }
    catch (...)
    {
    }
    return json::object();
}

std::string engineField(const json& keys, const std::string& provider, const std::string& field)
{
    if (!keys.contains(provider) || !keys[provider].is_object()) return {};
    const auto& o = keys[provider];
    if (o.contains(field) && o[field].is_string())
        return o[field].get<std::string>();
    return {};
}

bool isBreakChar(char c)
{
    return c == '\n' || c == '\r' || c == '.' || c == '!' || c == '?'
        || c == ';' || c == ':' || c == ' ' || c == '\t';
}

std::vector<std::string> splitChunks(const std::string& text, size_t maxChars, size_t maxWireBytes = std::string::npos)
{
    std::vector<std::string> chunks;
    if (text.empty()) return chunks;
    if (utf8CodepointCount(text) <= maxChars && (maxWireBytes == std::string::npos || protectCodeTokens(text).size() <= maxWireBytes))
    {
        chunks.push_back(text);
        return chunks;
    }
    size_t i = 0;
    while (i < text.size())
    {
        size_t cps = 0;
        size_t j = i;
        size_t lastBreak = i;
        while (j < text.size() && cps < maxChars)
        {
            const size_t n = utf8CharLen(static_cast<unsigned char>(text[j]));
            if (j + n > text.size()) break;
            if (maxWireBytes != std::string::npos && protectCodeTokens(text.substr(i, j + n - i)).size() > maxWireBytes) break;
            if (isBreakChar(text[j])) lastBreak = j + n;
            j += n;
            ++cps;
        }
        size_t end = j;
        if (j < text.size() && lastBreak > i) end = lastBreak;
        if (end <= i)
        {
            const size_t n = utf8CharLen(static_cast<unsigned char>(text[i]));
            end = std::min(i + n, text.size());
        }
        chunks.push_back(text.substr(i, end - i));
        i = end;
    }
    return chunks;
}

size_t engineDefaultMax(const std::string& p)
{
    if (p == "mymemory") return kMyMemoryMaxQueryChars;
    if (p == "google") return kGoogleMaxQueryChars;
    if (p == "bing") return 3000;
    if (p == "llm") return 0;
    return 2000;
}

TranslateResult markNetworkIfNeeded(TranslateResult r)
{
    if (!r.ok)
    {
        // Prefer keeping original English; only annotate if still pure English
        const bool hasZhParen = r.error.find("（") != std::string::npos;
        if (!hasZhParen)
        {
            if (looksLikeNetworkError(r.error))
            {
                r.code = r.code.empty() ? "NETWORK_TIMEOUT" : r.code;
                r.error = withZhHint(
                    r.error,
                    "网络异常或连接超时，请检查网络或代理");
            }
            else
            {
                r.error = friendlyMyMemoryError(
                    r.error.empty() ? "translate failed" : r.error);
            }
        }
        else if (r.code.empty() && looksLikeNetworkError(r.error))
        {
            r.code = "NETWORK_TIMEOUT";
        }
    }
    return r;
}

TranslateResult joinChunkTranslations(
    const std::vector<std::string>& chunks,
    const std::function<TranslateResult(const std::string&)>& fn)
{
    TranslateResult result;
    std::ostringstream joined;
    for (size_t i = 0; i < chunks.size(); ++i)
    {
        if (request_cancel::current) {
            request_cancel::current->applyStop(result.ok, result.code, result.error);
            if (!result.code.empty()) return result;
        }
        const TranslateResult part = fn(chunks[i]);
        if (part.externalCall)
            result.externalCall = true;
        if (!part.ok)
            return part;
        if (i > 0
            && !chunks[i - 1].empty() && !chunks[i].empty()
            && !std::isspace(static_cast<unsigned char>(chunks[i - 1].back()))
            && !std::isspace(static_cast<unsigned char>(chunks[i].front())))
        {
            joined << ' ';
        }
        joined << part.translation;
        result.provider = part.provider;
    }
    result.translation = joined.str();
    result.ok = !result.translation.empty();
    if (!result.ok) result.error = "Empty translation";
    return result;
}
#endif

} // namespace

std::string TranslateClient::lookupDictionaryJson(
    const std::string& word,
    const std::string& source,
    const std::string& target,
    const std::string& proxyMode,
    const std::string& httpProxy)
{
#ifdef _WIN32
    ProxyScope scope(proxyMode, httpProxy);
    std::string q = word;
    while (!q.empty() && std::isspace(static_cast<unsigned char>(q.front())))
        q.erase(q.begin());
    while (!q.empty() && std::isspace(static_cast<unsigned char>(q.back())))
        q.pop_back();
    if (q.empty())
    {
        json err = {{"ok", false}, {"error", "请输入要查询的单词"}};
        return err.dump();
    }
    // Prefer Youdao (phonetics / bilingual examples / EN defs). Bing gloss is fallback.
    json youdao = lookupYoudaoDictionaryJson(q);
    if (youdao.value("ok", false)) return youdao.dump();
    json bing = lookupBingDictionaryJson(q, source, target);
    if (bing.value("ok", false)) return bing.dump();
    json err = {
        {"ok", false},
        {"error",
         youdao.value(
             "error",
             bing.value(
                 "error",
                 std::string("词典查询失败，请检查网络后重试")))},
    };
    return err.dump();
#else
    (void)source;
    (void)target;
    (void)proxyMode;
    (void)httpProxy;
    json err = {
        {"ok", false},
        {"error", "当前环境不支持词典查询"},
    };
    return err.dump();
#endif
}

TranslateResult TranslateClient::translateFree(
    const std::string& text,
    const std::string& source,
    const std::string& target,
    const std::string& provider,
    int maxLength,
    bool autoChunk,
    const std::string& proxyMode,
    const std::string& httpProxy,
    const std::string& engineKeysJson,
    bool autoFallback)
{
    TranslateResult result;
    const std::string p = normalizeProvider(provider);
    result.provider = p;

    if (text.empty())
    {
        result.error = withZhHint("text required", "请输入要翻译的文本");
        result.code = "ERROR";
        return result;
    }

#ifdef _WIN32
    ProxyScope proxyScope(proxyMode, httpProxy);

    size_t limit = engineDefaultMax(p);
    if (maxLength > 0)
        limit = static_cast<size_t>(maxLength);

    const size_t cps = utf8CodepointCount(text);
    const bool byteLimit = p == "mymemory" && protectCodeTokens(text).size() > 500;
    if ((limit > 0 && cps > limit) || byteLimit)
    {
        if (!autoChunk)
        {
            result.code = "LENGTH_LIMIT";
            result.error = withZhHint(
                byteLimit ? "MyMemory request exceeds 500 UTF-8 bytes" : "Text exceeds max length (" + std::to_string(cps) + " > " + std::to_string(limit) + ")",
                byteLimit ? "MyMemory 单次最多 500 字节，请开启自动分段" : "文本过长，请增大最大长度或开启自动分段");
            return result;
        }
    }

    const size_t chunkSize = limit > 0 ? limit : cps;

    // Protect C++/C#/F# tokens: Google (and some others) drop "+" / "#" in output.
    auto runLimited = [&](auto&& fn) -> TranslateResult {
        auto wrapped = [&](const std::string& chunk) {
            return restoreCodeTokensResult(fn(protectCodeTokens(chunk)));
        };
        if (autoChunk && ((limit > 0 && cps > limit) || byteLimit))
            return markNetworkIfNeeded(joinChunkTranslations(splitChunks(text, chunkSize, p == "mymemory" ? 500 : std::string::npos), wrapped));
        return markNetworkIfNeeded(wrapped(text));
    };

    if (p == "mymemory")
    {
        const std::string pair = normalizeLangPair(source, target);
        return runLimited([&](const std::string& chunk) {
            return translateMyMemoryChunk(chunk, pair);
        });
    }
    if (p == "google")
    {
        const std::string src = source.empty() ? "en" : source;
        const std::string dst = target.empty() ? "zh-CN" : target;
        TranslateResult google = runLimited([&](const std::string& chunk) {
            return translateGoogleChunk(chunk, src, dst);
        });
        if (google.ok) return google;

        const bool captcha = google.code == "GOOGLE_CAPTCHA";
        if (autoFallback && (captcha || google.code == "UPSTREAM_HTML"))
        {
            TranslateResult bing = runLimited([&](const std::string& chunk) {
                return translateBing(chunk, source, target);
            });
            if (bing.ok)
            {
                bing.provider = "bing";
                return bing;
            }
            google.error = withZhHint(
                captcha ? "Google CAPTCHA and Bing fallback failed"
                        : "Google returned a web page and Bing fallback failed",
                captcha ? "谷歌翻译已触发人机验证，且 Bing 备用也失败。请稍后再试、换网络/代理，或改用有道/大模型"
                        : "谷歌翻译返回了网页，Bing 备用翻译也失败。请检查网络或代理，稍后重试或改用有道")
                + " | Google: " + google.error
                + " | Bing: " + (bing.error.empty() ? "failed" : bing.error);
        }
        return google;
    }
    if (p == "bing")
    {
        return runLimited([&](const std::string& chunk) {
            return translateBing(chunk, source, target);
        });
    }
    if (p == "youdao" || p == "baidu" || p == "sogou")
    {
        const auto translate = p == "youdao" ? translateYoudao : p == "baidu" ? translateBaidu : translateSogou;
        const json engineKeys = parseEngineKeys(engineKeysJson);
        const auto appId = engineField(engineKeys, p, "appId");
        const auto secret = engineField(engineKeys, p, "secret");
        return runLimited([&](const std::string& chunk) {
            return translate(chunk, source, target, appId, secret);
        });
    }
    if (p == "niutrans")
    {
        const auto apiKey = engineField(parseEngineKeys(engineKeysJson), p, "apiKey");
        return runLimited([&](const std::string& chunk) {
            return translateNiutrans(chunk, source, target, apiKey);
        });
    }

    result.error = withZhHint(
        "Unknown translate provider: " + p,
        "未知的翻译引擎，请重新选择");
    result.code = "ERROR";
#else
    (void)engineKeysJson;
    result.error = withZhHint(
        "Free translate only implemented on Windows",
        "当前环境不支持该免费翻译引擎");
    result.code = "ERROR";
#endif
    return result;
}
