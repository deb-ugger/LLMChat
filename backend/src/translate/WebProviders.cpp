#include "Providers.h"

#ifdef _WIN32
#include <algorithm>
#include <sstream>

namespace translation {

static bool isMyMemoryLimitError(const std::string& msg)
{
    const std::string upper = toLower(msg);
    return upper.find("query length limit") != std::string::npos
        || upper.find("max allowed query") != std::string::npos
        || upper.find("used all available free translations") != std::string::npos
        || upper.find("mymemory warning") != std::string::npos;
}

std::string friendlyMyMemoryError(const std::string& raw)
{
    // Keep full upstream body for diagnosis (no truncation / no HTML stripping)
    const std::string full = raw.empty() ? "translate failed" : raw;
    if (isMyMemoryLimitError(raw))
    {
        if (toLower(raw).find("used all available") != std::string::npos
            || toLower(raw).find("mymemory warning") != std::string::npos)
        {
            return withZhHint(
                full,
                "今日免费翻译额度已用尽，请换用谷歌/Bing/大模型");
        }
        return withZhHint(full, "单次文本过长，请开启自动分段或更换引擎");
    }
    const std::string low = toLower(raw);
    if (low.find("429") != std::string::npos
        || low.find("too many") != std::string::npos)
    {
        return withZhHint(full, "请求过于频繁或额度不足，请稍后再试或更换引擎");
    }
    if (low.find("http request failed") != std::string::npos
        || low.find("winhttp") != std::string::npos
        || low.find("timeout") != std::string::npos)
    {
        return withZhHint(full, "网络异常或连接超时，请检查网络或代理");
    }
    if (low.find("parse") != std::string::npos)
    {
        return withZhHint(full, "返回内容无法解析，请换引擎或稍后重试");
    }
    if (low.find("empty") != std::string::npos)
    {
        return withZhHint(full, "翻译结果为空，请换引擎或稍后重试");
    }
    if (low.find('{') != std::string::npos
        || low.find("http ") == 0
        || low.find("mymemory") != std::string::npos)
    {
        return withZhHint(full, "翻译失败，请稍后重试或更换引擎");
    }
    return full;
}

void describeProviderHttpError(HttpResult& result)
{
    const auto status = result.status;
    const std::string en = "HTTP " + std::to_string(status)
        + (result.body.empty() ? "" : (": " + result.body));
    if (status == 429)
        result.error = withZhHint(en, "请求过于频繁或额度不足，请稍后再试或更换引擎");
    else if (status == 401 || status == 403)
        result.error = withZhHint(en, "没有访问权限，请检查 API 配置");
    else if (status == 404)
        result.error = withZhHint(en, "接口地址不正确或不存在");
    else if (status >= 500)
        result.error = withZhHint(en, "翻译服务暂时不可用，请稍后重试或更换引擎");
    else
        result.error = withZhHint(en, "翻译服务请求失败，请稍后重试或更换引擎");

    const auto lowerBody = toLower(result.body);
    const bool bingLimited = result.body.find("429001") != std::string::npos
        || lowerBody.find("exceeded request limits") != std::string::npos;
    if (status == 429 || bingLimited
        || lowerBody.find("mymemory warning") != std::string::npos
        || lowerBody.find("used all available") != std::string::npos)
    {
        if (bingLimited)
        {
            result.error = withZhHint(
                result.body.empty() ? en : result.body,
                "Bing 请求过于频繁，请稍后再试");
        }
        else
        {
            result.error = friendlyMyMemoryError(
                result.body.empty() ? en : result.body);
        }
    }
}

std::string normalizeLangPair(const std::string& source, const std::string& target)
{
    std::string src = source.empty() ? "en" : source;
    if (toLower(src) == "auto") src = "autodetect";
    std::string dst = target.empty() ? "zh-CN" : target;
    if (dst == "zh" || dst == "zh_CN") dst = "zh-CN";
    return src + "|" + dst;
}

/** Google free endpoint blocked by CAPTCHA / unusual-traffic page. */
bool isGoogleCaptchaOrBlockPage(const std::string& body)
{
    const size_t n = std::min(body.size(), size_t(8000));
    const std::string low = toLower(body.substr(0, n));
    return low.find("google") != std::string::npos
        && (low.find("recaptcha") != std::string::npos
            || low.find("captcha-form") != std::string::npos
            || low.find("unusual traffic") != std::string::npos);
}

bool classifyGooglePageError(TranslateResult& result, const std::string& body)
{
    if (isGoogleCaptchaOrBlockPage(body))
    {
        result.code = "GOOGLE_CAPTCHA";
        result.error = withZhHint(
            "Google CAPTCHA / unusual traffic from your network",
            "谷歌翻译触发人机验证（请求过频或 IP 被风控），请稍后再试，或改用 Bing/有道");
    }
    else if (looksLikeHtml(body))
    {
        result.code = "UPSTREAM_HTML";
        result.error = withZhHint(
            "Google returned a web page instead of a translation",
            "谷歌翻译返回了网页，未获得译文。网络或代理可能拦截了请求，请稍后重试或改用 Bing/有道");
    }
    else
    {
        return false;
    }
    result.ok = false;
    result.translation.clear();
    return true;
}

TranslateResult parseMyMemoryResponse(const std::string& body)
{
    TranslateResult result;
    result.provider = "mymemory";
    try
    {
        const json root = json::parse(body);
        const json rawStatus = root.value("responseStatus", json(200));
        const int status = rawStatus.is_string() ? std::stoi(rawStatus.get<std::string>()) : rawStatus.get<int>();
        result.translation = root.at("responseData").value("translatedText", "");
        if (status != 200 || isMyMemoryLimitError(result.translation))
        {
            std::string raw = root.value("responseDetails", "");
            if (raw.empty()) raw = result.translation.empty()
                ? ("MyMemory status " + std::to_string(status))
                : result.translation;
            if (toLower(raw).find("invalid source language") != std::string::npos || toLower(raw).find("invalid target language") != std::string::npos) {
                result.code = "CONFIG_ERROR";
                result.error = withZhHint(raw, "MyMemory 不支持所选语言，请调整原文或目标语言");
            } else {
                result.code = isMyMemoryLimitError(raw) ? "RATE_LIMIT" : "UPSTREAM_ERROR";
                result.error = friendlyMyMemoryError(raw);
            }
            result.translation.clear();
            return result;
        }
        if (result.translation.empty())
        {
            result.code = "EMPTY_RESPONSE";
            result.error = withZhHint(
                "Empty translation from MyMemory",
                "翻译结果为空，请换引擎或稍后重试");
            return result;
        }
        result.ok = true;
    }
    catch (const std::exception& ex)
    {
        result.code = "RESPONSE_FORMAT";
        result.error = withZhHint(
            std::string("Parse MyMemory failed: ") + ex.what(),
            "返回内容无法解析，请换引擎或稍后重试");
    }
    return result;
}

TranslateResult translateMyMemoryChunk(const std::string& text, const std::string& pair)
{
    const std::string url = "https://api.mymemory.translated.net/get?q=" + urlEncode(text) + "&langpair=" + urlEncode(pair);
    const HttpResult http = winHttpGet(url);
    if (http.ok) { auto result = parseMyMemoryResponse(http.body); result.externalCall = true; return result; }
    TranslateResult result; result.provider = "mymemory"; result.externalCall = true;
    result.error = friendlyMyMemoryError(http.error.empty() ? (http.body.empty() ? "MyMemory request failed" : http.body) : http.error);
    return result;
}

TranslateResult translateGoogleChunk(const std::string& text, const std::string& src, const std::string& dst)
{
    TranslateResult result;
    result.provider = "google";
    const std::string sl = src.empty() || toLower(src) == "auto" ? "auto" : src;
    const std::string url =
        "https://translate.googleapis.com/translate_a/single?client=gtx&sl="
        + urlEncode(sl) + "&tl=" + urlEncode(dst) + "&dt=t&q=" + urlEncode(text);
    result.externalCall = true;
    const HttpResult http = winHttpGet(url);

    if (classifyGooglePageError(result, http.body)) return result;
    if (!http.ok)
    {
        if (classifyGooglePageError(result, http.error)) return result;
        const std::string base = http.error.empty()
            ? "Google translate request failed"
            : http.error;
        result.error = withZhHint(
            base,
            "谷歌翻译连接失败，国内常需系统代理，可改用 Bing/有道");
        return result;
    }
    if (http.body.empty())
    {
        result.error = withZhHint(
            "Google translate empty body",
            "谷歌翻译返回为空，请改用 Bing/有道或配置代理");
        return result;
    }
    try
    {
        const json root = json::parse(http.body);
        std::ostringstream out;
        if (root.is_array() && !root.empty() && root[0].is_array())
        {
            for (const auto& part : root[0])
            {
                if (part.is_array() && !part.empty() && part[0].is_string())
                    out << part[0].get<std::string>();
            }
        }
        result.translation = out.str();
        if (result.translation.empty())
        {
            result.error = withZhHint(
                "Empty translation from Google",
                "谷歌翻译无有效结果，国内常需代理，可改用 Bing/有道");
            return result;
        }
        if (classifyGooglePageError(result, result.translation)) return result;
        result.ok = true;
    }
    catch (const std::exception& ex)
    {
        result.error = withZhHint(
            std::string("Parse Google failed: ") + ex.what(),
            "谷歌翻译返回无法解析，国内常需代理，可改用 Bing/有道");
    }
    return result;
}

} // namespace translation
#endif
