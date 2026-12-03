import { useState } from "react";
import { type GameLlamaParameters, llamaAdvancedFields, llamaJsonFields, llamaPrimaryFields, llamaSwitchFields,
  llamaThinkingBudget, readAdvancedLlamaJson } from "../gameLlamaParameters";

type NumberDescription = typeof llamaPrimaryFields[number];
function NumberInput({ field, value, change, required = false }: {
  field: NumberDescription; value?: number; change: (value: number | undefined) => void; required?: boolean;
}) {
  const [draft, setDraft] = useState<string>();
  return <label>{field.label}<input type="number" value={draft ?? value ?? ""} placeholder="自动"
    min={field.min} max={field.max} step={field.step} onBlur={() => setDraft(undefined)}
    onChange={event => {
      const { value: input, valueAsNumber } = event.currentTarget;
      setDraft(input);
      if (!input && !required) change(undefined);
      else if (Number.isFinite(valueAsNumber) && valueAsNumber >= field.min && valueAsNumber <= field.max &&
        (field.step !== 1 || Number.isInteger(valueAsNumber))) change(valueAsNumber);
    }} /></label>;
}

export function GameLlamaParametersEditor({ modelLabel, value, disabled, onChange }: {
  modelLabel: string; value: GameLlamaParameters; disabled?: boolean; onChange: (value: GameLlamaParameters) => void;
}) {
  const [jsonDraft, setJsonDraft] = useState<string>();
  const [jsonError, setJsonError] = useState("");
  const mode = value.reasoning_effort === "none" ? "off" : typeof value.reasoning_budget_tokens === "number" ? "limited" : "inherit";
  const change = (key: string, nextValue: unknown) => {
    const next = { ...value };
    if (nextValue === undefined) delete next[key]; else next[key] = nextValue;
    onChange(next);
  };
  const advancedJson = Object.fromEntries(llamaJsonFields.flatMap(key => key in value ? [[key, value[key]]] : []));
  const numbers = (fields: readonly NumberDescription[]) => fields.map(field =>
    <NumberInput key={field.key} field={field} value={value[field.key] as number | undefined} change={number => change(field.key, number)} />);
  return <details className="game-llama-parameters">
    <summary aria-label={`${modelLabel}的 llama.cpp 参数`}>
      <span>llama.cpp 参数</span>
      <small>{mode === "off" ? "关闭思考" : mode === "limited" ? `思考 ≤ ${value.reasoning_budget_tokens}` : "思考跟随服务"}
        {" · "}{typeof value.max_tokens === "number" ? `输出 ≤ ${value.max_tokens}` : "输出自动"}</small>
    </summary>
    <fieldset disabled={disabled}>
      <div className="game-llama-fields">
        <label>思考方式<select value={mode} onChange={event => {
          const next = { ...value };
          delete next.reasoning_budget_tokens;
          const mode = event.target.value;
          next.reasoning_effort = mode === "off" ? "none" : "";
          if (mode === "limited") next.reasoning_budget_tokens = 128;
          onChange(next);
        }}>
          <option value="inherit">跟随服务</option>
          <option value="off">关闭思考</option>
          <option value="limited">限制思考</option>
        </select></label>
        {mode === "limited" && <NumberInput field={llamaThinkingBudget} required
          value={value.reasoning_budget_tokens as number} change={number => change("reasoning_budget_tokens", number)} />}
        {numbers(llamaPrimaryFields)}
      </div>
      <details className="game-llama-advanced">
        <summary>高级采样与缓存</summary>
        <div className="game-llama-fields">
          {mode === "inherit" && <label data-tooltip="只对支持推理强度的模型模板生效。">推理强度
            <select value={typeof value.reasoning_effort === "string" ? value.reasoning_effort : ""}
              onChange={event => change("reasoning_effort", event.target.value)}>
              <option value="">跟随服务</option>
              {["minimal", "low", "medium", "high", "xhigh", "max"].map(level => <option value={level} key={level}>{level}</option>)}
            </select>
          </label>}
          {numbers(llamaAdvancedFields)}
          {llamaSwitchFields.map(({ key, label }) => <label key={key}>{label}<select
            value={value[key] === undefined ? "" : String(value[key])}
            onChange={event => change(key, event.target.value === "" ? undefined : event.target.value === "true")}>
            <option value="">跟随服务</option><option value="true">开启</option><option value="false">关闭</option>
          </select></label>)}
        </div>
        <label className="game-llama-json">其他请求参数<textarea rows={4} spellCheck={false}
          aria-invalid={!!jsonError} value={jsonDraft ?? JSON.stringify(advancedJson, null, 2)}
          onChange={event => { setJsonDraft(event.target.value); setJsonError(""); }} /></label>
        <small className="hint">支持 {llamaJsonFields.join("、")}。上下文和并行槽位在服务设置中调整。</small>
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
      </details>
    </fieldset>
  </details>;
}
