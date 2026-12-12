#include "RuntimeLlmBatcher.h"
#include <atomic>
#include <cassert>

int main() {
    RuntimeLlmBatcher queue;
    std::atomic<int> calls{0};
    auto translate = [&](const std::vector<std::string>& texts) {
        ++calls;
        std::vector<TranslateResult> results;
        for (const auto& text : texts) {
            auto& value = results.emplace_back();
            value.ok = value.externalCall = true;
            value.translation = text;
            value.promptTokens = 10;
            value.completionTokens = 2;
            value.totalTokens = 12;
            value.cacheReadTokens = 3;
            value.cacheWriteTokens = 4;
        }
        return results;
    };
    auto a = queue.submit("ja", "one", translate);
    auto b = queue.submit("ja", "two", translate);
    auto c = queue.submit("ja", "one", translate);
    auto d = queue.submit("ja", "four", translate);
    assert(a.get().totalTokens == 12);
    assert(b.get().translation == "two");
    const auto repeated = c.get();
    assert(repeated.translation == "one" && repeated.ok && !repeated.externalCall);
    assert(!repeated.promptTokens && !repeated.completionTokens && !repeated.totalTokens);
    assert(!repeated.cacheReadTokens && !repeated.cacheWriteTokens);
    assert(d.get().translation == "four" && calls == 1);

    std::promise<void> started, release;
    auto running = queue.submit("ja", "one", [&](const auto& texts) {
        started.set_value();
        release.get_future().wait();
        return translate(texts);
    });
    started.get_future().wait();
    auto joined = queue.submit("ja", "one", translate);
    auto other = queue.submit("en", "one", translate);
    const auto independent = other.wait_for(std::chrono::seconds(2));
    release.set_value();
    assert(independent == std::future_status::ready && other.get().externalCall);
    assert(running.get().externalCall && !joined.get().externalCall && calls == 3);

    auto failed = queue.submit("ja", "one", [](const auto&) -> std::vector<TranslateResult> {
        throw std::runtime_error("failed");
    });
    assert(failed.get().error == "failed");
    assert(queue.submit("ja", "one", translate).get().ok && calls == 4);
    auto longText = queue.submit("ja", std::string(7999, 'a'), translate);
    auto shortText = queue.submit("ja", "ab", translate);
    assert(longText.get().translation.size() == 7999 && shortText.get().ok && calls == 6);
}
