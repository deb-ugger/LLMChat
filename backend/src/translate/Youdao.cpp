#include "Providers.h"

#ifdef _WIN32
#include <cctype>
#include <chrono>
#include <map>
#include <regex>
#include <vector>

namespace translation {

std::string mapYoudaoLang(const std::string& code)
{
    const std::string c = toLower(code);
    if (c.empty() || c == "auto") return "auto";
    if (c.rfind("zh-tw", 0) == 0) return "zh-CHT";
    if (c.rfind("zh", 0) == 0) return "zh-CHS";
    if (c.rfind("en", 0) == 0) return "en";
    if (c.rfind("ja", 0) == 0) return "ja";
    if (c.rfind("ko", 0) == 0) return "ko";
    return c.size() >= 2 ? c.substr(0, 2) : c;
}

/** Prefer Youdao (rich CN gloss + phonetics + examples); fall back to Bing. */
json lookupYoudaoDictionaryJson(const std::string& word)
{
    json out = json::object();
    out["ok"] = false;
    const std::string url =
        "https://dict.youdao.com/jsonapi?q=" + urlEncode(word);
    const HttpResult http = winHttpGet(url);
    if (!http.ok || http.body.empty())
    {
        out["error"] = withZhHint(
            http.error.empty()
                ? ("HTTP " + std::to_string(http.status) + " from Youdao")
                : http.error,
            "有道词典请求失败");
        return out;
    }

    auto stripHtml = [](std::string s) {
        std::string r;
        r.reserve(s.size());
        bool inTag = false;
        for (char c : s)
        {
            if (c == '<')
            {
                inTag = true;
                continue;
            }
            if (c == '>')
            {
                inTag = false;
                continue;
            }
            if (!inTag) r.push_back(c);
        }
        return r;
    };

    auto mapPos = [](std::string tag) {
        for (char& c : tag)
            c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
        while (!tag.empty() && (tag.back() == '.' || tag.back() == ' '))
            tag.pop_back();
        if (tag == "n" || tag == "noun") return std::string("noun");
        if (tag == "v" || tag == "verb" || tag == "vi" || tag == "vt")
            return std::string("verb");
        if (tag == "adj" || tag == "a" || tag == "adjective")
            return std::string("adjective");
        if (tag == "adv" || tag == "ad" || tag == "adverb")
            return std::string("adverb");
        if (tag == "prep" || tag == "preposition") return std::string("preposition");
        if (tag == "conj" || tag == "conjunction") return std::string("conjunction");
        if (tag == "pron" || tag == "pronoun") return std::string("pronoun");
        if (tag == "int" || tag == "interjection") return std::string("interjection");
        if (tag == "num" || tag == "number") return std::string("number");
        if (tag == "art" || tag == "article") return std::string("article");
        return tag.empty() ? std::string("unknown") : tag;
    };

    auto splitZhDefs = [](std::string line) {
        // Drop leading "n. " / "v. " etc.
        static const std::regex posRe(
            R"regex(^\s*([a-zA-Z]+\.?)\s+)regex");
        std::smatch m;
        if (std::regex_search(line, m, posRe))
            line = line.substr(m[0].length());
        std::vector<std::string> parts;
        std::string cur;
        for (size_t i = 0; i < line.size(); ++i)
        {
            const unsigned char c = static_cast<unsigned char>(line[i]);
            const unsigned char c2 =
                i + 1 < line.size() ? static_cast<unsigned char>(line[i + 1]) : 0;
            // UTF-8 fullwidth semicolon U+FF1B = EF BC 9B
            if (c == 0xEF && c2 == 0xBC
                && i + 2 < line.size()
                && static_cast<unsigned char>(line[i + 2]) == 0x9B)
            {
                const auto t = trimCopy(cur);
                if (!t.empty()) parts.push_back(t);
                cur.clear();
                i += 2;
                continue;
            }
            if (c == ';')
            {
                const auto t = trimCopy(cur);
                if (!t.empty()) parts.push_back(t);
                cur.clear();
                continue;
            }
            cur.push_back(line[i]);
        }
        const auto t = trimCopy(cur);
        if (!t.empty()) parts.push_back(t);
        if (parts.empty() && !line.empty()) parts.push_back(trimCopy(line));
        return parts;
    };

    try
    {
        const json root = json::parse(http.body);
        json entry;
        entry["word"] = word;
        entry["phonetics"] = json::array();
        entry["meanings"] = json::array();
        entry["examples"] = json::array();

        const json* ecWord = nullptr;
        if (root.contains("ec") && root["ec"].contains("word")
            && root["ec"]["word"].is_array() && !root["ec"]["word"].empty())
        {
            ecWord = &root["ec"]["word"][0];
        }
        if (ecWord && ecWord->is_object())
        {
            const auto& w = *ecWord;
            if (w.contains("return-phrase"))
            {
                if (w["return-phrase"].is_string())
                    entry["word"] = w["return-phrase"].get<std::string>();
                else if (w["return-phrase"].is_object()
                    && w["return-phrase"].contains("l")
                    && w["return-phrase"]["l"].contains("i"))
                {
                    entry["word"] = w["return-phrase"]["l"]["i"].get<std::string>();
                }
            }
            const std::string usphone = w.value("usphone", "");
            const std::string ukphone = w.value("ukphone", "");
            const std::string usspeech = w.value("usspeech", "");
            const std::string ukspeech = w.value("ukspeech", "");
            if (!usphone.empty() || !usspeech.empty())
            {
                json p;
                if (!usphone.empty()) p["text"] = usphone;
                if (!usspeech.empty())
                    p["audio"] =
                        "https://dict.youdao.com/dictvoice?audio=" + usspeech;
                entry["phonetics"].push_back(p);
            }
            if (!ukphone.empty() || !ukspeech.empty())
            {
                json p;
                if (!ukphone.empty()) p["text"] = ukphone;
                if (!ukspeech.empty())
                    p["audio"] =
                        "https://dict.youdao.com/dictvoice?audio=" + ukspeech;
                entry["phonetics"].push_back(p);
            }

            std::map<std::string, json> byPos;
            if (w.contains("trs") && w["trs"].is_array())
            {
                for (const auto& block : w["trs"])
                {
                    if (!block.contains("tr") || !block["tr"].is_array()) continue;
                    for (const auto& tr : block["tr"])
                    {
                        if (!tr.contains("l") || !tr["l"].contains("i")) continue;
                        const auto& ii = tr["l"]["i"];
                        std::vector<std::string> lines;
                        if (ii.is_array())
                        {
                            for (const auto& x : ii)
                                if (x.is_string()) lines.push_back(x.get<std::string>());
                        }
                        else if (ii.is_string())
                        {
                            lines.push_back(ii.get<std::string>());
                        }
                        for (const auto& line0 : lines)
                        {
                            std::string line = trimCopy(line0);
                            if (line.empty()) continue;
                            std::string posTag = "unknown";
                            static const std::regex posRe(
                                R"regex(^\s*([a-zA-Z]+\.?)\s+)regex");
                            std::smatch m;
                            if (std::regex_search(line, m, posRe))
                                posTag = mapPos(m[1].str());
                            const auto defs = splitZhDefs(line);
                            if (!byPos.count(posTag))
                            {
                                byPos[posTag] = {
                                    {"partOfSpeech", posTag},
                                    {"definitions", json::array()},
                                    {"synonyms", json::array()},
                                };
                            }
                            for (const auto& def : defs)
                            {
                                if (byPos[posTag]["definitions"].size() >= 8) break;
                                byPos[posTag]["definitions"].push_back(
                                    {{"definition", def}});
                            }
                        }
                    }
                }
            }
            for (auto& kv : byPos)
            {
                if (!kv.second["definitions"].empty())
                    entry["meanings"].push_back(kv.second);
            }
        }

        // English definitions + inline examples
        if (root.contains("ee") && root["ee"].contains("word"))
        {
            const json& eeWord = root["ee"]["word"];
            const json* eeTrs = nullptr;
            if (eeWord.is_object() && eeWord.contains("trs"))
                eeTrs = &eeWord["trs"];
            else if (eeWord.is_array() && !eeWord.empty()
                && eeWord[0].contains("trs"))
                eeTrs = &eeWord[0]["trs"];
            if (eeTrs && eeTrs->is_array())
            {
                for (const auto& block : *eeTrs)
                {
                    const std::string pos = mapPos(block.value("pos", ""));
                    json meaning = {
                        {"partOfSpeech", pos.empty() ? "english" : pos},
                        {"definitions", json::array()},
                        {"synonyms", json::array()},
                    };
                    if (!block.contains("tr") || !block["tr"].is_array()) continue;
                    for (const auto& tr : block["tr"])
                    {
                        std::string def;
                        if (tr.contains("l") && tr["l"].contains("i"))
                        {
                            if (tr["l"]["i"].is_string())
                                def = tr["l"]["i"].get<std::string>();
                            else if (tr["l"]["i"].is_array() && !tr["l"]["i"].empty())
                                def = tr["l"]["i"][0].get<std::string>();
                        }
                        std::string exam;
                        try
                        {
                            exam = tr.at("exam").at("i").at("f").at("l")[0].at("i")
                                       .get<std::string>();
                        }
                        catch (...)
                        {
                        }
                        if (def.empty()) continue;
                        json item = {{"definition", "[英] " + def}};
                        if (!exam.empty()) item["example"] = exam;
                        meaning["definitions"].push_back(item);
                        if (meaning["definitions"].size() >= 6) break;
                    }
                    if (!meaning["definitions"].empty())
                        entry["meanings"].push_back(meaning);
                }
            }
        }

        // Bilingual example sentences
        if (root.contains("blng_sents_part")
            && root["blng_sents_part"].contains("sentence-pair")
            && root["blng_sents_part"]["sentence-pair"].is_array())
        {
            int n = 0;
            for (const auto& sp : root["blng_sents_part"]["sentence-pair"])
            {
                if (n >= 5) break;
                std::string en = sp.value("sentence", "");
                if (en.empty())
                    en = stripHtml(sp.value("sentence-eng", ""));
                else
                    en = stripHtml(en);
                const std::string zh =
                    stripHtml(sp.value("sentence-translation", ""));
                if (en.empty()) continue;
                json ex = {{"en", en}};
                if (!zh.empty()) ex["zh"] = zh;
                const std::string src = sp.value("source", "");
                if (!src.empty()) ex["source"] = src;
                entry["examples"].push_back(ex);
                ++n;
            }
        }

        // Synonyms from phrs / syno if present
        if (root.contains("syno") && root["syno"].contains("synos")
            && root["syno"]["synos"].is_array() && !entry["meanings"].empty())
        {
            json syns = json::array();
            for (const auto& s : root["syno"]["synos"])
            {
                if (!s.contains("syno") || !s["syno"].is_array()) continue;
                for (const auto& item : s["syno"])
                {
                    std::string w;
                    if (item.is_string()) w = item.get<std::string>();
                    else if (item.is_object())
                        w = item.value("word", item.value("name", ""));
                    if (w.empty()) continue;
                    syns.push_back(w);
                    if (syns.size() >= 12) break;
                }
                if (syns.size() >= 12) break;
            }
            if (!syns.empty())
                entry["meanings"][0]["synonyms"] = syns;
        }

        if (entry["meanings"].empty() && entry["examples"].empty())
        {
            out["error"] = withZhHint(
                "Youdao returned no meanings",
                "有道未返回该词义项");
            return out;
        }
        out["ok"] = true;
        out["entry"] = entry;
        out["provider"] = "youdao";
    }
    catch (const std::exception& ex)
    {
        out["error"] = withZhHint(
            std::string("Parse Youdao failed: ") + ex.what(),
            "有道词典返回无法解析");
    }
    return out;
}

std::string youdaoSignInput(const std::string& text)
{
    const size_t length = utf8CodepointCount(text);
    if (length <= 20) return text;
    size_t firstTen = 0, tail = 0;
    for (size_t count = 0; count < length - 10; ++count)
    {
        tail += utf8CharLen(static_cast<unsigned char>(text[tail]));
        if (count == 9) firstTen = tail;
    }
    return text.substr(0, firstTen) + std::to_string(length) + text.substr(tail);
}

std::string youdaoSignature(const std::string& appKey, const std::string& text,
    const std::string& salt, const std::string& curtime, const std::string& secret)
{
    return hashHex(appKey + youdaoSignInput(text) + salt + curtime + secret, CALG_SHA_256);
}

const char* youdaoErrorHint(const std::string& code)
{
    if (code == "101") return "请求缺少必填参数";
    if (code == "102") return "不支持当前翻译语种";
    if (code == "103") return "文本过长，请缩短文本或开启自动分段";
    if (code == "108") return "应用 ID 无效，请填写有道智云分配的 App Key，不是应用名称";
    if (code == "110") return "应用未绑定可用的文本翻译服务，请在有道智云控制台开通并绑定";
    if (code == "111") return "开发者账号无效，请检查平台账号状态";
    if (code == "202") return "签名校验失败，请检查应用 ID 与应用密钥是否配套";
    if (code == "203") return "当前 IP 不在应用的允许列表中";
    if (code == "206") return "请求时间戳无效，请校准电脑时间";
    if (code == "207") return "请求被判定为重复，请重新发起";
    if (code == "401") return "账户已欠费，请在有道智云控制台检查余额";
    if (code == "411" || code == "412") return "请求频率受限，请降低并发或稍后重试";
    return "请根据平台错误码检查服务状态";
}

TranslateResult translateYoudao(
    const std::string& text,
    const std::string& source,
    const std::string& target,
    const std::string& appKey,
    const std::string& appSecret)
{
    TranslateResult result;
    result.provider = "youdao";
    if (appKey.empty() || appSecret.empty())
    {
        result.error = withZhHint(
            "Youdao requires appId and secret",
            "有道翻译需要填写平台分配的应用 ID（App Key）与应用密钥（App Secret）");
        result.code = "CONFIG_ERROR";
        return result;
    }
    const std::string salt = randomSalt();
    const std::string curtime = std::to_string(std::chrono::duration_cast<std::chrono::seconds>(
        std::chrono::system_clock::now().time_since_epoch()).count());
    const std::string sign = youdaoSignature(appKey, text, salt, curtime, appSecret);
    if (sign.empty())
    {
        result.error = withZhHint("SHA-256 failed", "无法计算有道签名");
        result.code = "CONFIG_ERROR";
        return result;
    }
    const std::string body =
        "q=" + urlEncode(text)
        + "&from=" + urlEncode(mapYoudaoLang(source))
        + "&to=" + urlEncode(mapYoudaoLang(target))
        + "&appKey=" + urlEncode(appKey)
        + "&salt=" + urlEncode(salt)
        + "&signType=v3"
        + "&curtime=" + urlEncode(curtime)
        + "&sign=" + urlEncode(sign);
    result.externalCall = true;
    const HttpResult http = winHttpPost(
        "https://openapi.youdao.com/api",
        body,
        L"Content-Type: application/x-www-form-urlencoded\r\n");
    if (!http.ok)
    {
        result.error = http.error.empty()
            ? withZhHint("Youdao HTTP failed", "有道翻译请求失败")
            : http.error;
        result.code = "ERROR";
        return result;
    }
    try
    {
        const json j = json::parse(http.body);
        const std::string err = j.value("errorCode", "");
        if (err != "0")
        {
            result.error = withZhHint(
                "Youdao errorCode=" + err,
                "有道翻译失败（错误码 " + err + "）：" + youdaoErrorHint(err));
            result.code = "ERROR";
            return result;
        }
        if (!j.contains("translation") || !j["translation"].is_array() || j["translation"].empty())
        {
            result.error = withZhHint("Youdao empty translation", "有道翻译结果为空");
            result.code = "ERROR";
            return result;
        }
        result.translation = j["translation"][0].get<std::string>();
        result.ok = !result.translation.empty();
        if (!result.ok)
        {
            result.error = withZhHint("Youdao empty translation", "有道翻译结果为空");
            result.code = "ERROR";
        }
    }
    catch (const std::exception& ex)
    {
        result.error = withZhHint(
            std::string("Parse Youdao failed: ") + ex.what(),
            "有道翻译返回无法解析");
        result.code = "ERROR";
    }
    return result;
}

} // namespace translation
#endif
