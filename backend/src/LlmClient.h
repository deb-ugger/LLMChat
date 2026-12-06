#pragma once

#include <optional>
#include <string>
#include <vector>
#include <nlohmann/json.hpp>

struct LlmHttpTrace {
    std::optional<long long> beginUnixMs;
    std::optional<long long> elapsedMs;
    std::optional<long long> headersMs;
    std::optional<long long> firstBodyMs;
    const char* failureStage = nullptr;
    unsigned long windowsError = 0;
    bool attemptedSend = false;
};

struct LlmRequest {
    std::string apiUrl;
    std::string apiKey;
    std::string model;
    nlohmann::json messages;
    nlohmann::json options = nlohmann::json::object();
    std::string proxyMode;
    std::string httpProxy;
    bool requireComplete = false;
    bool nativeOllama = false;
    int ollamaContextLength = 0;
    bool ollamaRawChat = false;
    LlmHttpTrace* httpTrace = nullptr;
};

struct LlmServiceTiming {
    double totalMs;
    double loadMs;
    double promptMs;
    double generationMs;
};

struct LlmResponse {
    bool ok = false;
    std::string content;
    std::string error;
    std::string errorCode;
    int statusCode = 0;
    int promptTokens = 0;
    int completionTokens = 0;
    double generationTokensPerSecond = 0;
    std::optional<LlmServiceTiming> serviceTiming;
    int totalTokens = 0;
    /** Prompt-cache hit / read tokens (vendor-specific; 0 if unsupported). */
    int cacheReadTokens = 0;
    bool cacheReadTokensReported = false;
    /** Prompt-cache write / creation tokens (vendor-specific; 0 if unsupported). */
    int cacheWriteTokens = 0;
    /** True only after an outbound HTTP attempt to the vendor API. */
    bool externalCall = false;
    std::optional<long long> retryAfterMs;
};

struct LlmListModelsRequest {
    /** Usually .../v1/chat/completions; will be rewritten to .../v1/models */
    std::string apiUrl;
    std::string apiKey;
    std::string proxyMode;
    std::string httpProxy;
};

struct LlmListModelsResponse {
    bool ok = false;
    std::string error;
    int statusCode = 0;
    std::vector<std::string> modelIds;
    bool externalCall = false;
};

class LlmClient {
public:
    static LlmResponse chat(const LlmRequest& request);
    static LlmResponse testOllama(const std::string& apiUrl, const std::string& model, int contextLength);
    static LlmResponse parseOllamaTestResponse(const std::string& responseBody);
    /** Parse a completed non-streaming response, retaining usage on rejected output. */
    static LlmResponse parseChatResponse(const std::string& responseBody, bool requireComplete = false);
    /** GET OpenAI-compatible /v1/models and return model ids. */
    static LlmListModelsResponse listModels(const LlmListModelsRequest& request);
    /** Derive .../models URL from a chat/completions (or similar) URL. */
    static std::string modelsUrlFromChatUrl(const std::string& apiUrl);
};
