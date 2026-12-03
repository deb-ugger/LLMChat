#pragma once

#include <nlohmann/json.hpp>
#include <stdexcept>
#include <string>

namespace http_router {

inline nlohmann::json gameLlamaParameters(const nlohmann::json& request, bool localLlama)
{
    using json = nlohmann::json;
    if (!localLlama || !request.contains("llamaParameters")) return json::object();
    auto options = request.at("llamaParameters");
    if (!options.is_object()) throw std::invalid_argument("llama.cpp 参数须为 JSON 对象");
    for (const auto& [key, value] : options.items()) {
        const bool numeric =
            key == "max_tokens" || key == "temperature" || key == "top_p" || key == "top_k" ||
            key == "min_p" || key == "seed" || key == "typical_p" || key == "top_n_sigma" ||
            key == "dynatemp_range" || key == "dynatemp_exponent" || key == "xtc_probability" || key == "xtc_threshold" ||
            key == "repeat_penalty" || key == "repeat_last_n" || key == "presence_penalty" || key == "frequency_penalty" ||
            key == "dry_multiplier" || key == "dry_base" || key == "dry_allowed_length" || key == "dry_penalty_last_n" ||
            key == "mirostat" || key == "mirostat_tau" || key == "mirostat_eta" ||
            key == "adaptive_target" || key == "adaptive_decay" || key == "min_keep" ||
            key == "n_keep" || key == "n_discard" || key == "n_cache_reuse" || key == "n_probs" || key == "n_indent" || key == "t_max_predict_ms" ||
            key == "reasoning_budget_tokens";
        const bool boolean = key == "cache_prompt" || key == "ignore_eos" || key == "timings_per_token" || key == "reasoning_control" ||
            key == "backend_sampling" || key == "post_sampling_probs" || key == "return_tokens";
        const bool string = key == "reasoning_effort" || key == "reasoning_format" || key == "reasoning_budget_message";
        const bool stringOrArray = key == "stop" || key == "samplers";
        const bool valid = (numeric && value.is_number()) || (boolean && value.is_boolean()) ||
            (string && value.is_string()) || (stringOrArray && (value.is_string() || value.is_array())) ||
            ((key == "dry_sequence_breakers" || key == "lora") && value.is_array()) ||
            ((key == "chat_template_kwargs" || key == "logit_bias") && value.is_object());
        if (!valid) throw std::invalid_argument("llama.cpp 参数的名称或类型无效：" + key);
        if ((key == "max_tokens" || key == "reasoning_budget_tokens") &&
            (!value.is_number_integer() || value <= 0 || value > 1048576))
            throw std::invalid_argument("llama.cpp Token 上限无效：" + key);
    }
    if (options.contains("reasoning_budget_tokens") && options.value("reasoning_effort", "") != "none") {
        if (!options.contains("reasoning_effort")) options["reasoning_effort"] = "";
        options["chat_template_kwargs"]["enable_thinking"] = true;
    }
    return options;
}

inline bool isLoopbackGameModel(const std::string& host)
{
    return host == "127.0.0.1" || host == "localhost" || host == "::1" || host == "[::1]";
}

} // namespace http_router
