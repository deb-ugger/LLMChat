import { invoke, isTauri } from "@tauri-apps/api/core";
import { Fragment, useEffect, useState } from "react";
import { gameOutputBudget } from "../gameOutputBudget";
import { localLlamaCppUrl } from "../gameLlamaReview";
import { type GameLlamaParameters, type LlamaGenerationDefaults, llamaAdvancedFields, llamaAdvancedGroups, llamaDefaultLabel,
  llamaJsonFields, llamaPrimaryFields, llamaSwitchFields, llamaThinkingBudget, readAdvancedLlamaJson } from "../gameLlamaParameters";
import { loadLlmRuntime } from "../llmRuntime";

type NumberDescription = typeof llamaPrimaryFields[number];

const thinkingLimit = 128;
const numericFields = new Map([...llamaPrimaryFields, ...llamaAdvancedFields].map(field => [field.key, field]));
const switchFields = new Map<string, typeof llamaSwitchFields[number]>(llamaSwitchFields.map(field => [field.key, field]));
const units: Partial<Record<string, string>> = {
  max_tokens: "Token", reasoning_budget_tokens: "Token", n_keep: "Token", n_discard: "Token",
  n_cache_reuse: "Token", t_max_predict_ms: "毫秒",
};
const hints: Readonly<Partial<Record<string, string>>> = {
  max_tokens: "留空沿用软件的输出预算。断行排版在未设全局上限时，会按当前文字区域数计算。",
  reasoning_budget_tokens: "限制思考阶段的 Token 数，需要模型模板支持。",
  temperature: "调节输出的随机性。温度越低，越倾向高概率候选。",
  top_p: "从累计概率达到阈值的一组高概率候选中采样。",
  top_k: "只考虑概率最高的 K 个候选。",
  min_p: "按最可能候选的概率设置相对下限。",
  seed: "固定随机种子，便于在相同条件下重跑比较。",
  typical_p: "按候选的信息量是否接近当前分布的典型水平进行筛选。",
  top_n_sigma: "保留与最高得分相差在指定标准差范围内的候选。",
  dynatemp_range: "限制动态温度围绕基础温度的变化幅度。",
  dynatemp_exponent: "控制分布的不确定性如何影响动态温度。",
  xtc_probability: "设定触发 XTC 移除高概率候选的机会。",
  xtc_threshold: "设定哪些候选符合 XTC 移除条件。",
  min_keep: "设置采样筛选后至少保留的候选数。",
  backend_sampling: "在支持时使用推理后端的采样实现。",
  repeat_penalty: "降低近期出现过的 Token 再次被选中的机会。",
  repeat_last_n: "设置普通重复惩罚回看的 Token 数。",
  presence_penalty: "按候选是否已经出现施加惩罚。",
  frequency_penalty: "根据候选出现的次数叠加惩罚。",
  dry_multiplier: "调节重复片段的 DRY 惩罚强度。",
  dry_base: "设定 DRY 惩罚随重复片段变长而增长的速度。",
  dry_allowed_length: "设置触发 DRY 惩罚前允许的重复长度。",
  dry_penalty_last_n: "设置 DRY 查找重复片段时回看的 Token 数。",
  mirostat: "选择关闭、Mirostat 或 Mirostat 2.0。",
  mirostat_tau: "设置 Mirostat 的目标熵。",
  mirostat_eta: "设置 Mirostat 向目标熵调整的速度。",
  adaptive_target: "设置 Adaptive-P 所趋近的候选概率。",
  adaptive_decay: "调节先前采样结果对 Adaptive-P 调整的影响。",
  cache_prompt: "尽量复用本次和上次提示共有前缀的缓存。",
  n_cache_reuse: "设置通过 KV 移位尝试复用缓存时的最小片段长度。",
  n_keep: "上下文超限并发生移位时，保留提示开头的 Token 数。",
  n_discard: "设置上下文移位时可从保留前缀之后移除的 Token 数。",
  n_indent: "设置生成文本的最小行缩进，主要用于代码补全。",
  t_max_predict_ms: "从首个生成 Token 开始计时，达到时限并符合换行条件时停止。",
  ignore_eos: "遇到模型结束标记时继续生成，仍受其他停止条件约束。",
  n_probs: "为每个生成位置返回前 N 个候选的概率信息。",
  post_sampling_probs: "返回经过采样链处理后的候选概率，与返回候选数量搭配。",
  timings_per_token: "在响应中附带提示处理和生成过程的计时信息。",
  return_tokens: "在响应中附带生成内容对应的 Token 编号。",
};

function NumberInput({ field, value, placeholder, change, emptyValue }: {
  field: NumberDescription;
  value?: number;
  placeholder?: string;
  change: (value: number | undefined) => void;
  emptyValue?: number;
}) {
  const [draft, setDraft] = useState<string>();
  const unit = units[field.key];
  return <label className="game-llama-field" data-tooltip={hints[field.key]}>
    <span>{unit ? field.label.replace(/ Token$|（毫秒）$/u, "") : field.label}</span>
    <span className="game-llama-number">
      <input type="number" aria-label={field.label} value={draft ?? value ?? ""} placeholder={placeholder ?? "未读取"}
        min={field.min} max={field.max} step={field.step} onBlur={() => setDraft(undefined)}
        onChange={event => {
          const { value: input, valueAsNumber } = event.currentTarget;
          setDraft(input);
          if (!input) change(emptyValue);
          else if (Number.isFinite(valueAsNumber) && valueAsNumber >= field.min && valueAsNumber <= field.max &&
            (field.step !== 1 || Number.isInteger(valueAsNumber))) change(valueAsNumber);
        }} />
      {unit && <small aria-hidden="true">{unit}</small>}
    </span>
  </label>;
}

type DefaultsSnapshot = { apiUrl: string; modelId: string; values: LlamaGenerationDefaults | undefined };

function useLlamaGenerationDefaults(open: boolean, apiUrl?: string, modelId?: string) {
  const [snapshot, setSnapshot] = useState<DefaultsSnapshot>();
  useEffect(() => {
    if (!open || !apiUrl || !modelId || !isTauri()) return;
    let port: number;
    try { port = Number(new URL(localLlamaCppUrl(apiUrl)).port || 80); }
    catch { return; }
    let current = true;
    const apply = (values: LlamaGenerationDefaults | undefined) => {
      if (current) setSnapshot({ apiUrl, modelId, values });
    };
    type Status = { runtime?: { model?: string; generationDefaults?: LlamaGenerationDefaults } };
    void invoke<Status>("llama_cpp_status", { port }).then(
      ({ runtime }) => apply(runtime?.model === modelId ? runtime.generationDefaults : undefined),
      () => apply(undefined),
    );
    return () => { current = false; };
  }, [open, apiUrl, modelId]);
  return snapshot && snapshot.apiUrl === apiUrl && snapshot.modelId === modelId ? snapshot.values : undefined;
}

export function GameLlamaParametersEditor({ modelLabel, modelId, role, apiUrl, value, disabled, onChange }: {
  modelLabel: string;
  modelId?: string;
  role?: string;
  apiUrl?: string;
  value: GameLlamaParameters;
  disabled?: boolean;
  onChange: (value: GameLlamaParameters) => void;
}) {
  const [open, setOpen] = useState(false);
  const [jsonDraft, setJsonDraft] = useState<string>();
  const [jsonError, setJsonError] = useState("");
  const defaults = useLlamaGenerationDefaults(open, apiUrl, modelId);
  const mode = value.reasoning_effort === "none" ? "off" : typeof value.reasoning_budget_tokens === "number" ? "limited" : "inherit";
  const change = (key: string, nextValue: unknown) => {
    const next = { ...value };
    if (nextValue === undefined) delete next[key]; else next[key] = nextValue;
    onChange(next);
  };
  const globalLimit = loadLlmRuntime().maxOutputTokens;
  const programLimit = gameOutputBudget(role, globalLimit, {
    reasoning_budget_tokens: value.reasoning_budget_tokens, reasoning_effort: value.reasoning_effort,
  }).limit;
  const outputDefault = programLimit > 0 ? String(programLimit) + (role === "layout" && !globalLimit ? " 起" : "")
    : llamaDefaultLabel("max_tokens", defaults);
  const advancedJson = Object.fromEntries(llamaJsonFields.flatMap(key => key in value ? [[key, value[key]]] : []));
  const numberField = (field: NumberDescription) =>
    <NumberInput key={field.key} field={field} value={value[field.key] as number | undefined}
      placeholder={field.key === "max_tokens" ? outputDefault : llamaDefaultLabel(field.key, defaults)}
      change={number => change(field.key, number)} />;
  const advancedField = (key: string) => {
    const field = numericFields.get(key);
    if (field) return numberField(field);
    const toggle = switchFields.get(key);
    if (!toggle) return null;
    const initial = defaults?.[key];
    const inherited = value[key] === undefined;
    return <label className="game-llama-field" data-tooltip={hints[key]} key={key}><span>{toggle.label}</span>
      <span className="game-llama-select">
        <select className={inherited ? "is-default" : undefined} value={inherited ? "" : String(value[key])}
          onChange={event => change(key, event.target.value === "" ? undefined : event.target.value === "true")}>
          <option value="">{typeof initial === "boolean" ? (initial ? "开启" : "关闭") + "（默认）" : "跟随服务"}</option>
          <option value="true">开启</option><option value="false">关闭</option>
        </select>
      </span>
    </label>;
  };

  return <details className="game-llama-parameters" onToggle={event => {
    if (event.target === event.currentTarget) setOpen(event.currentTarget.open);
  }}>
    <summary aria-label={modelLabel + "的 llama.cpp 参数"}>
      <span>llama.cpp 参数</span>
      <small>{mode === "off" ? "关闭思考" : mode === "limited" ? "思考 ≤ " + value.reasoning_budget_tokens : "思考跟随服务"}
        {typeof value.max_tokens === "number" ? " · 输出 ≤ " + value.max_tokens : outputDefault ? " · 输出 " + outputDefault : ""}</small>
    </summary>
    <fieldset disabled={disabled}>
      <section className="game-llama-section">
        <h6>思考与输出</h6>
        <div className="game-llama-fields">
          <label className="game-llama-field"><span>思考方式</span><span className="game-llama-select"><select value={mode} onChange={event => {
            const next = { ...value };
            delete next.reasoning_budget_tokens;
            const mode = event.target.value;
            next.reasoning_effort = mode === "off" ? "none" : "";
            if (mode === "limited") next.reasoning_budget_tokens = thinkingLimit;
            onChange(next);
          }}>
            <option value="inherit">跟随服务</option>
            <option value="off">关闭思考</option>
            <option value="limited">限制思考</option>
          </select></span></label>
          {numberField(llamaPrimaryFields[0])}
          {mode === "limited" && <NumberInput field={llamaThinkingBudget} emptyValue={thinkingLimit} placeholder={String(thinkingLimit)}
            value={value.reasoning_budget_tokens as number} change={number => change("reasoning_budget_tokens", number)} />}
          {mode === "inherit" && <label className="game-llama-field" data-tooltip="只对支持推理强度的模型模板生效。"><span>推理强度</span>
            <span className="game-llama-select"><select value={typeof value.reasoning_effort === "string" ? value.reasoning_effort : ""}
              onChange={event => change("reasoning_effort", event.target.value)}>
              <option value="">跟随服务</option>
              {["minimal", "low", "medium", "high", "xhigh", "max"].map(level => <option value={level} key={level}>{level}</option>)}
            </select></span>
          </label>}
        </div>
      </section>
      <section className="game-llama-section">
        <h6>常用采样</h6>
        <div className="game-llama-fields">{llamaPrimaryFields.slice(1).map(numberField)}</div>
      </section>
      <details className="game-llama-advanced">
        <summary><span>高级参数</span></summary>
        {llamaAdvancedGroups.map(group => <details className="game-llama-subgroup" key={group.title}>
          <summary><span>{group.title}</span><small>{group.hint}</small></summary>
          <div className="game-llama-subgroup-body">{group.sections.map((section, index) => <Fragment key={section.title ?? index}>
            {section.title && <h6>{section.title}</h6>}
            <div className="game-llama-fields">{section.fields.map(advancedField)}</div>
          </Fragment>)}</div>
        </details>)}
        <details className="game-llama-subgroup">
          <summary><span>其他请求参数</span><small>JSON</small></summary>
          <div className="game-llama-subgroup-body">
            <textarea className="game-llama-json" aria-label="其他请求参数" rows={4} spellCheck={false}
              aria-invalid={!!jsonError} value={jsonDraft ?? JSON.stringify(advancedJson, null, 2)}
              onChange={event => { setJsonDraft(event.target.value); setJsonError(""); }} />
            <small className="hint">支持 {llamaJsonFields.join("、")}。上下文容量和并行槽位在服务设置中调整。</small>
            {jsonDraft !== undefined && <div className="game-llama-json-actions">
              <button type="button" className="unity-btn" onClick={() => {
                try {
                  const next = { ...value };
                  for (const key of llamaJsonFields) delete next[key];
                  onChange({ ...next, ...readAdvancedLlamaJson(jsonDraft) });
                  setJsonDraft(undefined); setJsonError("");
                } catch (error) { setJsonError(error instanceof Error ? error.message : String(error)); }
              }}>应用 JSON</button>
              <button type="button" className="unity-btn" onClick={() => { setJsonDraft(undefined); setJsonError(""); }}>取消编辑</button>
            </div>}
            {jsonError && <p className="unity-offline-error" role="alert">{jsonError}</p>}
          </div>
        </details>
      </details>
    </fieldset>
  </details>;
}
