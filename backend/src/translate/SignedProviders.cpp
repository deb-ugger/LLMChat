#include "Providers.h"

#ifdef _WIN32
#include <chrono>
#include <iomanip>
#include <random>
#include <sstream>

namespace translation {

std::string hashHex(const std::string& data, ALG_ID algorithm)
{
    HCRYPTPROV prov = 0;
    HCRYPTHASH hash = 0;
    std::string out;
    if (!CryptAcquireContextW(&prov, nullptr, nullptr, PROV_RSA_AES, CRYPT_VERIFYCONTEXT))
    {
        return out;
    }
    if (!CryptCreateHash(prov, algorithm, 0, 0, &hash))
    {
        CryptReleaseContext(prov, 0);
        return out;
    }
    if (!CryptHashData(hash, reinterpret_cast<const BYTE*>(data.data()),
            static_cast<DWORD>(data.size()), 0))
    {
        CryptDestroyHash(hash);
        CryptReleaseContext(prov, 0);
        return out;
    }
    BYTE digest[32];
    DWORD len = sizeof(digest);
    if (CryptGetHashParam(hash, HP_HASHVAL, digest, &len, 0))
    {
        std::ostringstream oss;
        oss << std::hex << std::setfill('0');
        for (DWORD i = 0; i < len; ++i)
            oss << std::setw(2) << static_cast<int>(digest[i]);
        out = oss.str();
    }
    CryptDestroyHash(hash);
    CryptReleaseContext(prov, 0);
    return out;
}

std::string randomSalt()
{
    const auto t = std::chrono::steady_clock::now().time_since_epoch().count();
    std::mt19937 rng(static_cast<unsigned>(t ^ (t >> 32)));
    return std::to_string(rng());
}

std::string mapBaiduLang(const std::string& code)
{
    const std::string c = toLower(code);
    if (c.empty() || c == "auto") return "auto";
    if (c.rfind("zh-tw", 0) == 0 || c == "cht") return "cht";
    if (c.rfind("zh", 0) == 0) return "zh";
    if (c.rfind("en", 0) == 0) return "en";
    if (c.rfind("ja", 0) == 0 || c == "jp") return "jp";
    if (c.rfind("ko", 0) == 0 || c == "kor") return "kor";
    return c.size() >= 2 ? c.substr(0, 2) : c;
}

std::string mapNiuLang(const std::string& code)
{
    const std::string c = toLower(code);
    if (c.empty() || c == "auto") return "auto";
    if (c.rfind("zh", 0) == 0) return "zh";
    if (c.rfind("en", 0) == 0) return "en";
    if (c.rfind("ja", 0) == 0) return "ja";
    if (c.rfind("ko", 0) == 0) return "ko";
    return c.size() >= 2 ? c.substr(0, 2) : c;
}

const char* baiduErrorHint(const std::string& code)
{
    if (code == "52001") return "请求超时，请稍后重试";
    if (code == "52002") return "百度服务异常，请稍后重试";
    if (code == "52003") return "未授权用户，请检查平台分配的数字 APP ID，以及是否已开通通用文本翻译服务";
    if (code == "54000") return "请求缺少必填参数";
    if (code == "54001") return "签名校验失败，请检查 APP ID 与密钥是否配套";
    if (code == "54003" || code == "54005") return "请求频率受限，请降低并发或稍后重试";
    if (code == "54004") return "账户余额不足，请在百度翻译开放平台检查余额";
    if (code == "58000") return "当前 IP 不在平台允许列表中，请检查开发者信息中的 IP 设置";
    if (code == "58001") return "不支持当前翻译语种方向";
    if (code == "58002") return "服务已关闭，请在百度翻译开放平台开启通用文本翻译服务";
    return "请根据平台错误码检查服务状态";
}

TranslateResult translateBaidu(
    const std::string& text,
    const std::string& source,
    const std::string& target,
    const std::string& appId,
    const std::string& secret)
{
    TranslateResult result;
    result.provider = "baidu";
    if (appId.empty() || secret.empty())
    {
        result.error = withZhHint(
            "Baidu requires appId and secret",
            "百度通用翻译需要填写平台分配的数字 APP ID 与配套密钥，APP ID 不是应用名称");
        result.code = "CONFIG_ERROR";
        return result;
    }
    const std::string salt = randomSalt();
    const std::string sign = hashHex(appId + text + salt + secret, CALG_MD5);
    if (sign.empty())
    {
        result.error = withZhHint("MD5 failed", "无法计算百度签名");
        result.code = "CONFIG_ERROR";
        return result;
    }
    const std::string url =
        "https://fanyi-api.baidu.com/api/trans/vip/translate"
        "?q=" + urlEncode(text)
        + "&from=" + urlEncode(mapBaiduLang(source))
        + "&to=" + urlEncode(mapBaiduLang(target))
        + "&appid=" + urlEncode(appId)
        + "&salt=" + urlEncode(salt)
        + "&sign=" + urlEncode(sign);
    result.externalCall = true;
    const HttpResult http = winHttpGet(url);
    if (!http.ok)
    {
        result.error = http.error.empty()
            ? withZhHint("Baidu HTTP failed", "百度翻译请求失败")
            : http.error;
        result.code = "ERROR";
        return result;
    }
    try
    {
        const json j = json::parse(http.body);
        if (j.contains("error_code"))
        {
            const std::string code = j["error_code"].is_string()
                ? j["error_code"].get<std::string>()
                : std::to_string(j["error_code"].get<int>());
            result.error = withZhHint(
                "Baidu error_code=" + code,
                "百度翻译失败（错误码 " + code + "）：" + baiduErrorHint(code));
            result.code = "ERROR";
            return result;
        }
        if (!j.contains("trans_result") || !j["trans_result"].is_array()
            || j["trans_result"].empty())
        {
            result.error = withZhHint("Baidu empty result", "百度翻译结果为空");
            result.code = "ERROR";
            return result;
        }
        std::string joined;
        for (const auto& row : j["trans_result"])
        {
            if (!joined.empty()) joined += "\n";
            joined += row.value("dst", "");
        }
        result.translation = joined;
        result.ok = !result.translation.empty();
        if (!result.ok)
        {
            result.error = withZhHint("Baidu empty result", "百度翻译结果为空");
            result.code = "ERROR";
        }
    }
    catch (const std::exception& ex)
    {
        result.error = withZhHint(
            std::string("Parse Baidu failed: ") + ex.what(),
            "百度翻译返回无法解析");
        result.code = "ERROR";
    }
    return result;
}

TranslateResult translateSogou(
    const std::string& text,
    const std::string& source,
    const std::string& target,
    const std::string& pid,
    const std::string& key)
{
    TranslateResult result;
    result.provider = "sogou";
    if (pid.empty() || key.empty())
    {
        result.error = withZhHint(
            "Sogou requires pid and key",
            "搜狗翻译需要填写 PID 与 Key（在设置→翻译引擎中配置）");
        result.code = "CONFIG_ERROR";
        return result;
    }
    const std::string salt = randomSalt();
    const std::string sign = hashHex(pid + text + salt + key, CALG_MD5);
    if (sign.empty())
    {
        result.error = withZhHint("MD5 failed", "无法计算搜狗签名");
        result.code = "CONFIG_ERROR";
        return result;
    }
    // Sogou open platform text translate (pid/key signature)
    const std::string body =
        "from=" + urlEncode(mapBaiduLang(source))
        + "&to=" + urlEncode(mapBaiduLang(target))
        + "&pid=" + urlEncode(pid)
        + "&q=" + urlEncode(text)
        + "&salt=" + urlEncode(salt)
        + "&sign=" + urlEncode(sign);
    result.externalCall = true;
    const HttpResult http = winHttpPost(
        "https://fanyi.sogou.com/reventondc/api/sogouTranslate",
        body,
        L"Content-Type: application/x-www-form-urlencoded\r\n");
    if (!http.ok)
    {
        result.error = http.error.empty()
            ? withZhHint("Sogou HTTP failed", "搜狗翻译请求失败")
            : http.error;
        result.code = "ERROR";
        return result;
    }
    try
    {
        const json j = json::parse(http.body);
        if (j.contains("errorCode") && j["errorCode"].get<std::string>() != "0")
        {
            const std::string code = j["errorCode"].get<std::string>();
            result.error = withZhHint(
                "Sogou errorCode=" + code,
                "搜狗翻译失败（错误码 " + code + "），请根据平台错误码检查服务状态");
            result.code = "ERROR";
            return result;
        }
        result.translation = j.value("translation", "");
        if (result.translation.empty() && j.contains("trans_result"))
        {
            if (j["trans_result"].is_object())
                result.translation = j["trans_result"].value("translation", "");
        }
        result.ok = !result.translation.empty();
        if (!result.ok)
        {
            result.error = withZhHint("Sogou empty result", "搜狗翻译结果为空或接口不可用");
            result.code = "ERROR";
        }
    }
    catch (const std::exception& ex)
    {
        result.error = withZhHint(
            std::string("Parse Sogou failed: ") + ex.what(),
            "搜狗翻译返回无法解析");
        result.code = "ERROR";
    }
    return result;
}

TranslateResult translateNiutrans(
    const std::string& text,
    const std::string& source,
    const std::string& target,
    const std::string& apiKey)
{
    TranslateResult result;
    result.provider = "niutrans";
    if (apiKey.empty())
    {
        result.error = withZhHint(
            "Niutrans requires apikey",
            "小牛翻译需要填写 API Key（在设置→翻译引擎中配置）");
        result.code = "CONFIG_ERROR";
        return result;
    }
    const std::string url =
        "https://api.niutrans.com/NiuTransServer/translation"
        "?from=" + urlEncode(mapNiuLang(source))
        + "&to=" + urlEncode(mapNiuLang(target))
        + "&src_text=" + urlEncode(text)
        + "&apikey=" + urlEncode(apiKey);
    result.externalCall = true;
    const HttpResult http = winHttpGet(url);
    if (!http.ok)
    {
        result.error = http.error.empty()
            ? withZhHint("Niutrans HTTP failed", "小牛翻译请求失败")
            : http.error;
        result.code = "ERROR";
        return result;
    }
    try
    {
        const json j = json::parse(http.body);
        if (j.contains("error_code") || j.contains("errorCode"))
        {
            const std::string code = j.contains("error_code")
                ? (j["error_code"].is_string()
                      ? j["error_code"].get<std::string>()
                      : std::to_string(j["error_code"].get<int>()))
                : (j["errorCode"].is_string()
                      ? j["errorCode"].get<std::string>()
                      : std::to_string(j["errorCode"].get<int>()));
            result.error = withZhHint(
                "Niutrans error=" + code,
                "小牛翻译失败（错误码 " + code + "），请根据平台错误码检查服务状态");
            result.code = "ERROR";
            return result;
        }
        result.translation = j.value("tgt_text", j.value("translation", ""));
        result.ok = !result.translation.empty();
        if (!result.ok)
        {
            result.error = withZhHint("Niutrans empty result", "小牛翻译结果为空");
            result.code = "ERROR";
        }
    }
    catch (const std::exception& ex)
    {
        result.error = withZhHint(
            std::string("Parse Niutrans failed: ") + ex.what(),
            "小牛翻译返回无法解析");
        result.code = "ERROR";
    }
    return result;
}

} // namespace translation
#endif
