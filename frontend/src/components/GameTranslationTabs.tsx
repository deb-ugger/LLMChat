import { GameConcurrencyDraft } from "./GameFlowSequence";
import { GameFlowGroupedParameters, GameFlowNumberChip } from "./GameFlowCard";
import { modelConcurrency } from "../gameModelPerformance";
import { recommendedGameModels } from "../gameModelPreset";
import { ModelFilterSelect, readModelFilter } from "./ModelFilterSelect";
import { GamePromptContext, useGamePromptCatalog, type GamePromptScene } from "../gamePrompts";
import { useContext, useEffect, useId, type ReactNode } from "react";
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
  if (segmented) return <div className={"game-processing-segment" + (hideLabel ? " is-unlabelled" : "")}>{!hideLabel && <span>{label}</span>}
    <div className="game-processing-segment-options" role="group" aria-label={label}>
      {(modelFirst ? ["llm", "local"] as const : ["local", "llm"] as const).map(option =>
        <button type="button" key={option} aria-pressed={value === option} disabled={disabled}
          onClick={() => { if (option !== value) onChange(option); }}>{option === "local" ? localLabel : "大模型"}</button>)}
    </div>
  </div>;
  return <label>{label}<select value={value} disabled={disabled} onChange={event => onChange(event.target.value === "llm" ? "llm" : "local")}>
    <option value="local">{localLabel}</option><option value="llm">大模型</option>
  </select></label>;
}

export function GameProcessingTabs({ label, localLabel, value, disabled, onChange, children }: {
  label: string; localLabel: string; value: "local" | "llm"; disabled: boolean;
  onChange: (value: "local" | "llm") => void; children: ReactNode;
}) {
  return <GameMethodTabs label={label} localLabel={localLabel} model={value === "llm"} disabled={disabled}
    onChange={model => onChange(model ? "llm" : "local")}>{children}</GameMethodTabs>;
}

function GameMethodTabs({ label, localLabel, model, disabled, onChange, children }: {
  label: string; localLabel: string; model: boolean; disabled: boolean;
  onChange: (model: boolean) => void; children: ReactNode;
}) {
  const id = useId();
  const selected = model ? "llm" : "local";
  return <>
    <div className="game-translation-tabs" role="tablist" aria-label={label}>
      {(["local", "llm"] as const).map(value => <button key={value} type="button" role="tab"
        id={id + value} aria-controls={id + "panel"} aria-selected={selected === value} disabled={disabled}
        onClick={() => { if (value !== selected) onChange(value === "llm"); }}>
        {value === "local" ? localLabel : "大模型"}
      </button>)}
    </div>
    <div className="game-translation-page" id={id + "panel"} role="tabpanel" aria-labelledby={id + selected}>{children}</div>
  </>;
}

export function gameAvailableModels(settings: Settings) {
  const locals = loadLocalModelProfiles(), vendors = loadVendorProfiles(), presets = currentEffectivePresets();
  return [...new Set([settings.model, ...presets.map(preset => preset.model), ...Object.keys(locals)])].filter(model => {
    if (!model) return false;
    const connection = resolveFeatureLlm(settings, model, locals, vendors, presets);
    return !!connection.apiUrl.trim() && (!presets.some(preset => preset.model === model) || !!connection.apiKey.trim());
  });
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
  const concurrency = drafts?.value(promptKey, value) ?? modelConcurrency(context?.scope || "game", promptKey, value);
  const promptId = context?.selection[promptKey] || "builtin:" + promptKey;
  useEffect(()=>{if(!autoSelect||value||optional||disabled)return;const preset=recommendedGameModels(),candidate=promptKey==="recognize"||promptKey==="screen"?preset?.vision||models.find(model=>/^qwen3-vl:4b-instruct$/i.test(model)):promptKey==="review"?preset?.review:promptKey==="names"?preset?.names:promptKey==="dialogue"?preset?.dialogue:preset?.text;if(candidate&&models.includes(candidate))onChange(candidate);},[autoSelect,value,optional,disabled,models,promptKey,onChange]);
  const scope = context?.scope || "game";
  const profiles = loadLocalModelProfiles();
  const llama = !!value && isLlamaCppProfile(value, profiles[value]);
  const eligibleModels = promptKey === "recognize" ? models : models.filter(model => !isLocalHunyuanOcr(model, profiles[model]));
  return <div className="game-model-prompt-row">
    <div className="game-model-column">
      <div className="game-model-head">
        <span>{compactLabel || label}</span>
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
    {promptKey === "recognize" && isLocalHunyuanOcr(value, profiles[value]) &&
      <small className="game-llama-model-hint">HunyuanOCR 返回未评分结果，核对后纳入翻译。</small>}
    {llama && <GameLlamaParametersEditor key={promptKey + ":" + value} modelLabel={label}
      value={drafts?.llama(promptKey, value) ?? loadGameLlamaParameters(scope, promptKey, value)}
      disabled={disabled || !drafts}
      onChange={parameters => drafts?.updateLlama({ role: promptKey, model: value, parameters })} />}
  </div>;
}
