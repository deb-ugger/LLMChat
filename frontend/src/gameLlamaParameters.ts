import { gameLlamaLayoutModel, gameLlamaReviewer, isLlamaCppProfile } from "./gameLlamaReview";
import { loadLocalModelProfiles } from "./modelPresets";

type NumericField = { key: string; label: string; min: number; max: number; step: number };
export const llamaPrimaryFields: readonly NumericField[] = [
  { key: "max_tokens", label: "最大输出 Token", min: 1, max: 1048576, step: 1 },
  { key: "temperature", label: "温度", min: 0, max: 10, step: .01 },
  { key: "top_p", label: "Top P", min: 0, max: 1, step: .01 },
  { key: "top_k", label: "Top K", min: 0, max: 2147483647, step: 1 },
  { key: "min_p", label: "Min P", min: 0, max: 1, step: .01 },
  { key: "seed", label: "随机种子", min: -1, max: 4294967295, step: 1 },
];
export const llamaAdvancedFields: readonly NumericField[] = [
  { key: "typical_p", label: "Typical P", min: 0, max: 1, step: .01 },
  { key: "top_n_sigma", label: "Top N Sigma", min: -1, max: 100, step: .01 },
  { key: "dynatemp_range", label: "动态温度范围", min: 0, max: 10, step: .01 },
  { key: "dynatemp_exponent", label: "动态温度指数", min: 0, max: 10, step: .01 },
  { key: "xtc_probability", label: "XTC 概率", min: 0, max: 1, step: .01 },
  { key: "xtc_threshold", label: "XTC 阈值", min: 0, max: 1, step: .01 },
  { key: "repeat_penalty", label: "重复惩罚", min: 0, max: 10, step: .01 },
  { key: "repeat_last_n", label: "重复检测窗口", min: 0, max: 2147483647, step: 1 },
  { key: "presence_penalty", label: "存在惩罚", min: -10, max: 10, step: .01 },
  { key: "frequency_penalty", label: "频率惩罚", min: -10, max: 10, step: .01 },
  { key: "dry_multiplier", label: "DRY 强度", min: 0, max: 10, step: .01 },
  { key: "dry_base", label: "DRY 基数", min: 1, max: 10, step: .01 },
  { key: "dry_allowed_length", label: "DRY 允许长度", min: 0, max: 2147483647, step: 1 },
  { key: "dry_penalty_last_n", label: "DRY 检测窗口", min: 0, max: 2147483647, step: 1 },
  { key: "mirostat", label: "Mirostat 模式", min: 0, max: 2, step: 1 },
  { key: "mirostat_tau", label: "Mirostat 目标值", min: 0, max: 20, step: .01 },
  { key: "mirostat_eta", label: "Mirostat 学习率", min: 0, max: 1, step: .01 },
  { key: "adaptive_target", label: "自适应采样目标", min: -1, max: 1, step: .01 },
  { key: "adaptive_decay", label: "自适应采样衰减", min: 0, max: .99, step: .01 },
  { key: "min_keep", label: "最少保留候选", min: 0, max: 2147483647, step: 1 },
  { key: "n_keep", label: "保留前缀 Token", min: -1, max: 2147483647, step: 1 },
  { key: "n_discard", label: "上下文移除 Token", min: 0, max: 2147483647, step: 1 },
  { key: "n_cache_reuse", label: "最小复用 Token", min: 0, max: 2147483647, step: 1 },
  { key: "n_probs", label: "返回候选数量", min: 0, max: 100, step: 1 },
  { key: "n_indent", label: "最小行缩进", min: 0, max: 2147483647, step: 1 },
  { key: "t_max_predict_ms", label: "生成时间上限（毫秒）", min: -1, max: Number.MAX_SAFE_INTEGER, step: 1 },
];
export const llamaSwitchFields = [
  { key: "cache_prompt", label: "复用提示缓存" },
  { key: "ignore_eos", label: "忽略结束标记" },
  { key: "timings_per_token", label: "记录逐 Token 耗时" },
  { key: "backend_sampling", label: "推理后端采样" },
  { key: "post_sampling_probs", label: "返回采样后概率" },
  { key: "return_tokens", label: "返回 Token 编号" },
] as const;
export const llamaJsonFields = ["stop", "samplers", "logit_bias", "lora", "dry_sequence_breakers", "chat_template_kwargs",
  "reasoning_format", "reasoning_budget_message", "reasoning_control"] as const;
export const llamaThinkingBudget: NumericField = { key: "reasoning_budget_tokens", label: "思考上限 Token", min: 1, max: 1048576, step: 1 };
const numbers = new Map([...llamaPrimaryFields, ...llamaAdvancedFields, llamaThinkingBudget].map(field => [field.key, field]));
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const strings = (value: unknown) => Array.isArray(value) && value.every(item => typeof item === "string");
export type GameLlamaParameters = Record<string, unknown>;

function valid(key: string, value: unknown) {
  const field = numbers.get(key);
  if (field) return typeof value === "number" && Number.isFinite(value) && value >= field.min && value <= field.max &&
    (field.step !== 1 || Number.isInteger(value));
  if (llamaSwitchFields.some(item => item.key === key) || key === "reasoning_control") return typeof value === "boolean";
  if (key === "reasoning_effort") return typeof value === "string";
  if (key === "reasoning_format") return ["none", "auto", "deepseek", "deepseek-legacy"].some(format => format === value);
  if (key === "reasoning_budget_message") return typeof value === "string";
  if (key === "stop" || key === "samplers") return typeof value === "string" || strings(value);
  if (key === "dry_sequence_breakers") return strings(value) && (value as string[]).length > 0;
  if (key === "lora") return Array.isArray(value) && value.every(item => object(item) && Object.keys(item).length === 2 &&
    typeof item.id === "number" && Number.isInteger(item.id) && item.id >= 0 && typeof item.scale === "number" && Number.isFinite(item.scale));
  if (key === "chat_template_kwargs") return object(value);
  if (key === "logit_bias") return object(value) && Object.values(value).every(bias => bias === false || typeof bias === "number" && Number.isFinite(bias));
  return false;
}

export function normalizeGameLlamaParameters(value: unknown): GameLlamaParameters {
  if (!object(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([key, item]) => valid(key, item)).sort(([a], [b]) => a.localeCompare(b)));
}

export function readAdvancedLlamaJson(raw: string): GameLlamaParameters {
  const value: unknown = JSON.parse(raw || "{}");
  if (!object(value)) throw new Error("请输入 JSON 对象");
  for (const [key, item] of Object.entries(value))
    if (!llamaJsonFields.some(field => field === key) || !valid(key, item)) throw new Error(`参数 ${key} 的值或类型无效`);
  return value;
}

export function defaultGameLlamaParameters(role: string, model: string): GameLlamaParameters {
  if ((role === "layout" && model === gameLlamaLayoutModel) || role === "line") return { reasoning_effort: "none" };
  if (role === "review" && model === gameLlamaReviewer.model) return { reasoning_budget_tokens: 128 };
  return {};
}

const parameterKey = (scope: string, role: string, model: string) => "llmchat-game-llama:" + JSON.stringify([scope, role, model]);
export function loadGameLlamaParameters(scope: string, role: string, model: string) {
  try {
    const stored = localStorage.getItem(parameterKey(scope, role, model));
    if (stored !== null) return normalizeGameLlamaParameters(JSON.parse(stored));
  } catch { /* Ignore invalid old local settings. */ }
  return defaultGameLlamaParameters(role, model);
}

export function saveGameLlamaParameters(scope: string, role: string, model: string, params: GameLlamaParameters | undefined) {
  const key = parameterKey(scope, role, model);
  if (params === undefined) localStorage.removeItem(key);
  else localStorage.setItem(key, JSON.stringify(normalizeGameLlamaParameters(params)));
}

export function gameLlamaInputKey(role: string, model: string, params?: GameLlamaParameters): [GameLlamaParameters] | [] {
  if (!params) return [];
  const effective = normalizeGameLlamaParameters(params);
  const defaults = normalizeGameLlamaParameters(defaultGameLlamaParameters(role, model));
  return JSON.stringify(effective) === JSON.stringify(defaults) ? [] : [effective];
}

export function gameLlamaExecution(scope: string | undefined, role: string, model: string) {
  if (!isLlamaCppProfile(model, loadLocalModelProfiles()[model])) return {};
  return { llamaCpp: true as const, llamaParameters: scope ? loadGameLlamaParameters(scope, role, model) : defaultGameLlamaParameters(role, model) };
}
