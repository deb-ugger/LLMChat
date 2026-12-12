#pragma once
#include "TranslateClient.h"
#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <functional>
#include <future>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <thread>
#include <vector>

/** Short-window batching for the game's synchronous plain-text translation bridge. */
class RuntimeLlmBatcher {
    using Invoke = std::function<std::vector<TranslateResult>(const std::vector<std::string>&)>;
    using Clock = std::chrono::steady_clock;
    struct Job {
        std::string key, text;
        Invoke invoke;
        Clock::time_point deadline = Clock::now() + std::chrono::milliseconds(8);
        bool running = false;
        std::vector<std::promise<TranslateResult>> callers;
    };
    using Batch = std::vector<std::shared_ptr<Job>>;
    std::mutex mutex_;
    std::condition_variable changed_;
    Batch jobs_;
    bool stopping_ = false;
    std::vector<std::thread> workers_;

    // Inspect pending jobs without reserving the first one. Only one worker
    // takes a ready batch, and time already spent waiting counts toward 8 ms.
    Batch takeBatch() {
        std::unique_lock lock(mutex_);
        for (;;) {
            Batch batch;
            size_t bytes = 0, callers = 0;
            for (const auto& job : jobs_) {
                if (job->running || (!batch.empty() && job->key != batch.front()->key)) continue;
                if (!batch.empty() && bytes + job->text.size() > 8000) break;
                batch.push_back(job);
                bytes += job->text.size();
                callers += job->callers.size();
                if (callers >= maxInFlight) break;
            }
            if (batch.empty()) {
                if (stopping_) return {};
                changed_.wait(lock);
                continue;
            }
            const auto deadline = batch.front()->deadline;
            if (!stopping_ && callers < maxInFlight && bytes < 8000 && Clock::now() < deadline) {
                changed_.wait_until(lock, deadline);
                continue;
            }
            for (auto& job : batch) job->running = true;
            return batch;
        }
    }

    std::vector<TranslateResult> invokeBatch(const Batch& batch) {
        std::vector<std::string> texts;
        for (const auto& job : batch) texts.push_back(job->text);
        for (int attempt = 0; ; ++attempt) {
            auto values = batch.front()->invoke(texts);
            if (values.size() != texts.size()) throw std::runtime_error("Runtime translation result count mismatch");
            const bool transient = std::all_of(values.begin(), values.end(), [](const auto& r) {
                return !r.ok && (r.code == "NETWORK_TIMEOUT" || r.error.find("429") != std::string::npos ||
                    r.error.find("503") != std::string::npos);
            });
            if (!transient || attempt >= 2) return values;
            std::unique_lock lock(mutex_);
            if (changed_.wait_for(lock, std::chrono::seconds(1 << attempt), [&]{ return stopping_; })) return values;
        }
    }

    void worker() {
        for (;;) {
            auto batch = takeBatch();
            if (batch.empty()) return;
            std::vector<TranslateResult> values;
            try {
                values = invokeBatch(batch);
            } catch (const std::exception& error) {
                TranslateResult failed;
                failed.error = error.what();
                failed.code = "ERROR";
                values.assign(batch.size(), failed);
            }
            std::lock_guard lock(mutex_);
            for (size_t i = 0; i < batch.size(); ++i) {
                auto& result = values[i];
                for (auto& caller : batch[i]->callers) {
                    caller.set_value(result);
                    // Each HTTP caller records usage, but only the first owns the upstream tokens.
                    result.promptTokens = result.completionTokens = result.totalTokens = 0;
                    result.cacheReadTokens = result.cacheWriteTokens = 0;
                    result.externalCall = false;
                }
                std::erase(jobs_, batch[i]);
            }
        }
    }

public:
    static constexpr int maxInFlight = 4;

    RuntimeLlmBatcher() {
        for (int i = 0; i < 2; ++i) workers_.emplace_back([this]{ worker(); });
    }
    ~RuntimeLlmBatcher() {
        { std::lock_guard lock(mutex_); stopping_ = true; }
        changed_.notify_all();
        for (auto& thread : workers_) thread.join();
    }

    std::future<TranslateResult> submit(std::string key, std::string text, Invoke invoke) {
        std::lock_guard lock(mutex_);
        if (stopping_) throw std::runtime_error("Runtime translation queue closed");
        const auto match = std::find_if(jobs_.begin(), jobs_.end(), [&](const auto& job) {
            return job->key == key && job->text == text;
        });
        auto& job = match != jobs_.end() ? *match : jobs_.emplace_back(std::make_shared<Job>(
            Job{std::move(key), std::move(text), std::move(invoke)}));
        auto result = job->callers.emplace_back().get_future();
        changed_.notify_all();
        return result;
    }
};
