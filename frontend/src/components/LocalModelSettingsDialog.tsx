import { useState } from "react";
import {
  imageTokenFloors, loadLlamaCppModelOverrides, maxLlamaCppContext, saveLlamaCppModelOverride, validLlamaCppContext, type LlamaCppSlots,
} from "../gameLlamaReview";
import { labelForModelId, loadLocalModelProfiles } from "../modelPresets";
import { loadOllamaModelContext, maxOllamaContext, saveOllamaModelContext, validOllamaContext } from "../ollamaContext";
import { ConfirmDialog } from "./ConfirmDialog";

export function LocalModelSettingsButton({ model, onClick }: { model: string; onClick: () => void }) {
  return <button type="button" className="settings-model-action" aria-label={`设置 ${labelForModelId(model)}`}
    data-tooltip="模型设置" onClick={onClick}>
    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.7"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10 2h4l.6 2.5 1.6.9 2.5-.7 2 3.5-1.9 1.8v2l1.9 1.8-2 3.5-2.5-.7-1.6.9L14 20h-4l-.6-2.5-1.6-.9-2.5.7-2-3.5L5.2 12v-2L3.3 8.2l2-3.5 2.5.7 1.6-.9Z" transform="translate(0 1)" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  </button>;
}

type Props = {
  model: string;
  commonContext: number;
  onCancel: () => void;
  onSaved: () => void;
  onError: (message: string) => void;
} & ({ engine: "Ollama" } | { engine: "llama.cpp"; commonSlots: LlamaCppSlots });

export function LocalModelSettingsDialog(props: Props) {
  const { model, engine, commonContext, onCancel, onSaved, onError } = props;
  const ollama = engine === "Ollama";
  const modelOverride = ollama ? undefined : loadLlamaCppModelOverrides()[model];
  const savedContext = ollama ? loadOllamaModelContext(model) : modelOverride?.contextPerSlot;
  const [customContext, setCustomContext] = useState(savedContext !== undefined);
  const [context, setContext] = useState(String(savedContext ?? commonContext));
  const [slots, setSlots] = useState<LlamaCppSlots | undefined>(modelOverride?.slots);
  const value = customContext ? Number(context) : undefined;
  const maxContext = ollama ? maxOllamaContext : maxLlamaCppContext;
  const valid = value === undefined || context !== "" && (ollama ? validOllamaContext(value) : validLlamaCppContext(value));
  const [imageMinTokens, setImageMinTokens] = useState(modelOverride?.imageMinTokens);
  const dirty = value !== savedContext || slots !== modelOverride?.slots || imageMinTokens !== modelOverride?.imageMinTokens;
  const save = () => {
    if (!valid || !dirty) return;
    try {
      if (ollama) saveOllamaModelContext(model, value);
      else saveLlamaCppModelOverride(model, { contextPerSlot: value, slots, imageMinTokens });
      onSaved();
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  };
  const label = ollama ? "上下文长度" : "每槽上下文长度";
  const commonLabel = commonContext === 0 ? (ollama ? "Ollama 默认值" : "模型默认值") : `${commonContext} token`;

  return <ConfirmDialog
    title={`${labelForModelId(model)} · 模型设置`}
    titleMeta={engine}
    className="confirm-dialog-details-plain"
    details={<div className="ollama-service-proxy local-model-settings">
      <label className="settings-engine-field">{label}
        <select value={customContext ? "custom" : "common"} onChange={event => setCustomContext(event.target.value === "custom")}>
          <option value="common">跟随通用（{commonLabel}）</option>
          <option value="custom">单独设置</option>
        </select>
      </label>
      {customContext && <label className="settings-engine-field">{label}（token）
        <input type="number" min={0} max={maxContext} step={1} value={context}
          aria-invalid={!valid || undefined} onChange={event => setContext(event.target.value)} />
        <span>填写 0 使用{ollama ? " Ollama " : "模型"}默认值，其余可填 1024–{maxContext} 的整数。</span>
      </label>}
      {props.engine === "llama.cpp" && <label className="settings-engine-field">并行槽数
        <select value={slots ?? ""} onChange={event => setSlots(event.target.value === "" ? undefined : event.target.value === "2" ? 2 : 1)}>
          <option value="">跟随通用（{props.commonSlots} 槽）</option>
          <option value="1">1 槽</option>
          <option value="2">2 槽</option>
        </select>
      </label>}
      {!ollama && (modelOverride?.imageMinTokens || loadLocalModelProfiles()[model]?.vision) &&
        <label className="settings-engine-field">每张图片最少使用的 token
          <select value={imageMinTokens ?? ""} onChange={event => setImageMinTokens(imageTokenFloors.find(n => n === Number(event.target.value)))}>
            <option value="">模型默认值</option>
            {imageTokenFloors.map(n => <option key={n} value={n}>{n}</option>)}
          </select>
          <span>小字定位可试 768。提高下限会占用更多上下文，可能增加耗时。</span>
        </label>}
      <p>{ollama ? "保存后从该模型的下一次请求起生效。" : "下次启动或重启本软件管理的 llama.cpp 服务后生效。"}</p>
    </div>}
    confirmLabel="保存设置" confirmDisabled={!valid || !dirty} onConfirm={save} onCancel={onCancel} />;
}
