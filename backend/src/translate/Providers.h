#pragma once

#include "TranslateClient.h"
#include "ProviderTransport.h"
#include <cstddef>
#ifdef _WIN32
#include <wincrypt.h>
#endif

namespace translation {

using json = nlohmann::json;
size_t utf8CharLen(unsigned char lead);
size_t utf8CodepointCount(const std::string& s);

#ifdef _WIN32
TranslateResult translateMyMemoryChunk(const std::string& text, const std::string& pair);
TranslateResult translateGoogleChunk(const std::string& text, const std::string& src, const std::string& dst);
TranslateResult translateBing(const std::string& text, const std::string& source, const std::string& target);
TranslateResult translateYoudao(
    const std::string& text,
    const std::string& source,
    const std::string& target,
    const std::string& appKey,
    const std::string& appSecret);
TranslateResult translateBaidu(
    const std::string& text,
    const std::string& source,
    const std::string& target,
    const std::string& appId,
    const std::string& secret);
TranslateResult translateSogou(
    const std::string& text,
    const std::string& source,
    const std::string& target,
    const std::string& pid,
    const std::string& key);
TranslateResult translateNiutrans(
    const std::string& text,
    const std::string& source,
    const std::string& target,
    const std::string& apiKey);
json lookupYoudaoDictionaryJson(const std::string& word);
json lookupBingDictionaryJson(
    const std::string& word,
    const std::string& source,
    const std::string& target);

// Helpers shared by provider implementations and offline protocol checks.
std::string hashHex(const std::string& data, ALG_ID algorithm);
std::string randomSalt();
std::string normalizeLangPair(const std::string& source, const std::string& target);
std::string bingPageOrigin(const HttpResult& page, const std::string& fallback);
std::string bingInstanceId(const std::string& html);
bool isGoogleCaptchaOrBlockPage(const std::string& body);
bool classifyGooglePageError(TranslateResult& result, const std::string& body);
std::string friendlyMyMemoryError(const std::string& raw);
TranslateResult parseMyMemoryResponse(const std::string& body);
std::string youdaoSignInput(const std::string& text);
std::string youdaoSignature(const std::string& appKey, const std::string& text,
    const std::string& salt, const std::string& curtime, const std::string& secret);
const char* youdaoErrorHint(const std::string& code);
const char* baiduErrorHint(const std::string& code);
#endif

} // namespace translation
