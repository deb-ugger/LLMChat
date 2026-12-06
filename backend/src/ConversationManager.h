#pragma once

#include <nlohmann/json.hpp>
#include <memory>
#include <mutex>
#include <optional>
#include <string>

struct Conversation {
    std::string id;
    std::string title;
    nlohmann::json messages = nlohmann::json::array();
    std::string createTime;
    std::string model;
    nlohmann::json statistics = nlohmann::json::object();
};

struct ConversationModelAttempt {
    std::string model;
    long long elapsedMs = 0;
    std::optional<int> inputTokens;
    std::optional<int> outputTokens;
    std::optional<int> totalTokens;
    std::optional<int> cacheReadTokens;
    std::optional<double> generationMs;
    std::optional<int> contextLimit;
};

class ConversationManager {
public:
    explicit ConversationManager(std::string filePath);
    ~ConversationManager();

    Conversation createConversation();
    bool deleteConversation(const std::string& id);
    bool addMessage(const std::string& convId, const std::string& role, const std::string& content,
        const ConversationModelAttempt* attempt = nullptr, const std::string& image = {});
    bool setTitle(const std::string& convId, const std::string& title);
    bool setModel(const std::string& convId, const std::string& model);
    void recordFailedAttempt(const std::string& convId, const ConversationModelAttempt& attempt);

    /** Only id/title/createTime/messageCount; never loads message bodies. */
    nlohmann::json summaries() const;
    Conversation conversation(const std::string& id) const;
    nlohmann::json page(const std::string& id, int limit, int before = -1) const;
    std::string currentConversationId() const;
    void switchToConversation(const std::string& id);

    nlohmann::json toJson(const Conversation& conv, bool includeMessages) const;

private:
    std::string generateId() const;
    struct Impl;
    std::unique_ptr<Impl> impl_;
    mutable std::mutex mutex_;
    std::string currentConvId_;
};
