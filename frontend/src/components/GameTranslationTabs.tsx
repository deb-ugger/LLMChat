import { GameConcurrencyDraft } from "./GameFlowSequence";
import { GameFlowGroupedParameters, GameFlowNumberChip } from "./GameFlowCard";
import { modelConcurrency } from "../gameModelPerformance";
import { recommendedGameModels } from "../gameModelPreset";
import { ModelFilterSelect, readModelFilter } from "./ModelFilterSelect";
import { GamePromptContext, useGamePromptCatalog, type GamePromptScene } from "../gamePrompts";
import { useContext, useEffect, useId, useLayoutEffect, useRef, type CSSProperties } from "react";
import { currentEffectivePresets, loadLocalModelProfiles, loadVendorProfiles, resolveFeatureLlm } from "../modelPresets";
import type { Settings } from "../api";
import type { GameTranslationKind } from "../unityTranslation";
import { SearchableSelect } from "./SearchableSelect";
import { gameOcrInputBudgetLabels, normalizeGameOcrInputBudget, type GameOcrInputBudget } from "../gameImageRecognitionInput";
import { isLlamaCppProfile } from "../gameLlamaReview";
import { isLocalHunyuanOcr } from "../gameHunyuanOcr";
import { GameLlamaParametersEditor } from "./GameLlamaParameters";
import { loadGameLlamaParameters } from "../gameLlamaParameters";

export function GameOcrBudgetSelect({ value, onChange, disabled }: {
  value?: GameOcrInputBudget; onChange: (value: GameOcrInputBudget) => void; disabled?: boolean;
}) {
  return <label data-tooltip="原始沿用原有识字尺寸。自适应按图像内容分配分辨率，结果不确定时用原始预算复核。">
    视觉输入预算<select value={normalizeGameOcrInputBudget(value)} disabled={disabled}
      onChange={event => onChange(normalizeGameOcrInputBudget(event.target.value))}>
      {Object.entries(gameOcrInputBudgetLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select>
  </label>;
}

export function GameTranslationMethod({ kind, disabled, onChange, segmented = false }: {
  kind: GameTranslationKind; disabled: boolean; onChange: (kind: GameTranslationKind) => void; segmented?: boolean;
}) {
  return <GameProcessingMethod segmented={segmented} hideLabel={segmented} modelFirst={segmented} label="翻译方式" localLabel="翻译引擎" value={kind !== "engine" ? "llm" : "local"}
    disabled={disabled} onChange={value => onChange(value === "llm" ? "llm" : "engine")} />;
}

export function GameProcessingMethod({ label, localLabel, value, disabled, onChange, segmented = false, modelFirst = false, hideLabel = false }: {
  label: string; localLabel: string; value: "local" | "llm"; disabled: boolean; onChange: (value: "local" | "llm") => void; segmented?: boolean; modelFirst?: boolean; hideLabel?: boolean;
}) {
  if (segmented) {
    const order = modelFirst ? ["llm", "local"] as const : ["local", "llm"] as const;
    return <GameMethodButtons label={label} value={value} disabled={disabled} onChange={onChange} hideLabel={hideLabel}
      options={order.map(id => ({ id, label: id === "local" ? localLabel : "大模型" }))} />;
  }
  return <label>{label}<select value={value} disabled={disabled} onChange={event => onChange(event.target.value === "llm" ? "llm" : "local")}>
    <option value="local">{localLabel}</option><option value="llm">大模型</option>
  </select></label>;
}

export function GameRefineMethod({ value, disabled, onChange }: {
  value: "local" | "llm" | "off"; disabled: boolean; onChange: (value: "local" | "llm" | "off") => void;
}) {
  return <GameMethodButtons label="复筛方式" value={value} disabled={disabled} onChange={onChange} hideLabel options={[
    { id: "local", label: "本地筛选" }, { id: "llm", label: "大模型" }, { id: "off", label: "关闭" },
  ]} />;
}

function GameMethodButtons<T extends string>({ label, value, disabled, onChange, options, hideLabel = false }: {
  label: string; value: T; disabled: boolean; onChange: (value: T) => void;
  options: readonly { id: T; label: string }[]; hideLabel?: boolean;
}) {
  return <div className={"game-processing-segment" + (hideLabel ? " is-unlabelled" : "")}>{!hideLabel && <span>{label}</span>}
    <div className="game-processing-segment-options" role="group" aria-label={label}>
      {options.map(option => <button type="button" key={option.id} aria-pressed={value === option.id} disabled={disabled}
        onClick={() => { if (option.id !== value) onChange(option.id); }}>{option.label}</button>)}
    </div>
  </div>;
}

export function gameAvailableModels(settings: Settings) {
  const locals = loadLocalModelProfiles(), vendors = loadVendorProfiles(), presets = currentEffectivePresets();
  return [...new Set([settings.model, ...presets.map(preset => preset.model), ...Object.keys(locals)])].filter(model => {
    if (!model) return false;
    const connection = resolveFeatureLlm(settings, model, locals, vendors, presets);
    return !!connection.apiUrl.trim() && (!presets.some(preset => preset.model === model) || !!connection.apiKey.trim());
  });
}

const modelRequestTrail = [[22, .08], [18, .13], [14, .19], [10, .24], [7, .29], [4.6, .38], [2.5, .5]] as const;

function GameModelRequestHighlight() {
  const ref = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    const frame = ref.current;
    const row = frame?.parentElement;
    if (!frame || !row) return;
    const fields = row.querySelectorAll<HTMLElement>(
      ":scope > .game-model-column :is(.game-model-head, .game-model-filter, .game-flow-chip, .game-model-concurrency-control), :scope > label",
    );
    const update = () => {
      const bounds = row.getBoundingClientRect();
      if (!bounds.width) return;
      const controls = Array.from(fields, field => field.getBoundingClientRect());
      const top = Math.min(...controls.map(control => control.top)) - bounds.top - 4;
      const bottom = Math.max(...controls.map(control => control.bottom)) - bounds.top + 4;
      frame.style.insetBlockStart = top + "px";
      frame.style.blockSize = bottom - top + "px";
      frame.setAttribute("viewBox", `0 0 ${bounds.width + 8} ${bottom - top}`);
    };
    const observer = new ResizeObserver(update);
    observer.observe(row);
    fields.forEach(field => observer.observe(field));
    update();
    return () => observer.disconnect();
  }, []);
  return <svg ref={ref} className="game-model-request-highlight" aria-hidden="true">
    <rect className="game-model-request-frame" />
    {modelRequestTrail.map(([length, opacity]) => <rect key={length} pathLength="100"
      className="game-model-request-trace" strokeDasharray={`${length} ${100 - length}`}
      style={{ opacity, "--game-model-trace-start": (length - 22) * .74 + "px" } as CSSProperties} />)}
  </svg>;
}

export function GameModelSelect({ label, value, models, disabled, onChange, optional = false, autoSelect = true, promptKey = "text", compactLabel }: {
  label: string; value: string; models: string[]; disabled: boolean; onChange: (model: string) => void; optional?: boolean; promptKey?: GamePromptScene; compactLabel?: string;
  autoSelect?: boolean;
}) {
  const unset = useId();
  const concurrencyId = unset + "-concurrency";
  const prompts = useGamePromptCatalog().filter(entry => entry.scene === promptKey);
  const context = useContext(GamePromptContext);
  const drafts = useContext(GameConcurrencyDraft);
  const grouped = useContext(GameFlowGroupedParameters);
  const running = !!value && !!drafts?.isModelRunning(promptKey, value);
  const concurrency = drafts?.value(promptKey, value) ?? modelConcurrency(context?.scope || "game", promptKey, value);
  const promptId = context?.selection[promptKey] || "builtin:" + promptKey;
  useEffect(()=>{if(!autoSelect||value||optional||disabled)return;const preset=recommendedGameModels(),candidate=promptKey==="recognize"||promptKey==="screen"?preset?.vision||models.find(model=>/^qwen3-vl:4b-instruct$/i.test(model)):promptKey==="review"?preset?.review:promptKey==="names"?preset?.names:promptKey==="dialogue"?preset?.dialogue:preset?.text;if(candidate&&models.includes(candidate))onChange(candidate);},[autoSelect,value,optional,disabled,models,promptKey,onChange]);
  const scope = context?.scope || "game";
  const profiles = loadLocalModelProfiles();
  const llama = !!value && isLlamaCppProfile(value, profiles[value]);
  const eligibleModels = promptKey === "recognize" ? models : models.filter(model => !isLocalHunyuanOcr(model, profiles[model]));
  return <div className="game-model-prompt-row" data-model-running={running || undefined}>
    <div className="game-model-column">
      <div className="game-model-head">
        <span title={running ? "模型正在处理请求" : undefined}>{compactLabel || label}</span>
        {!grouped && <label htmlFor={concurrencyId}>并发</label>}
      </div>
      <div className="game-model-controls">
        <div className="game-model-filter">
          <ModelFilterSelect key={scope + ":" + promptKey} label={label} value={value} models={eligibleModels}
            disabled={disabled} optionalValue={optional ? unset : undefined}
            filter={drafts?.filter(promptKey) ?? readModelFilter(scope + ":" + promptKey)}
            setFilter={filter => drafts?.updateFilter(promptKey, filter)}
            onChange={model => onChange(model === unset ? "" : model)} />
        </div>
        {grouped ? <GameFlowNumberChip label="并发" ariaLabel={label + "并发数"}
          choices={[1, 2, 3, 4]} value={concurrency} disabled={disabled || !value || !drafts}
          hint="使用 Ollama 时，修改后重启服务。"
          onChange={count => drafts?.update({ role: promptKey, model: value, count })} />
        : <select id={concurrencyId} aria-label={label + "并发数"} data-tooltip="并发请求数（1–4）。使用 Ollama 时，修改后重启服务。"
          className="game-model-concurrency-control" disabled={disabled || !value || !drafts} value={concurrency}
          onChange={event => drafts?.update({ role: promptKey, model: value, count: Number(event.target.value) })}>
          {[1, 2, 3, 4].map(count => <option key={count} value={count}>{count}</option>)}
        </select>}
      </div>
    </div>
    <label>提示词
    <SearchableSelect aria-label={label + "提示词"} value={promptId} disabled={disabled || !context}
      placeholder="请选择提示词" optionTags={Object.fromEntries(prompts.map(entry => [entry.id, entry.tags]))}
      onChange={event => context?.select(promptKey, event.target.value)}>
      {prompts.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
    </SearchableSelect>
  </label>
    {running && <GameModelRequestHighlight />}
    {promptKey === "recognize" && isLocalHunyuanOcr(value, profiles[value]) &&
      <small className="game-llama-model-hint">HunyuanOCR 返回未评分结果，核对后纳入翻译。</small>}
    {llama && <GameLlamaParametersEditor key={promptKey + ":" + value} modelLabel={label} modelId={value} role={promptKey} apiUrl={profiles[value]?.apiUrl}
      value={drafts?.llama(promptKey, value) ?? loadGameLlamaParameters(scope, promptKey, value)}
      disabled={disabled || !drafts}
      onChange={parameters => drafts?.updateLlama({ role: promptKey, model: value, parameters })} />}
  </div>;
}
