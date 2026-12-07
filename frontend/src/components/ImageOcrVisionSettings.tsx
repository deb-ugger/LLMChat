import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ImageVisionChoice } from "../ocr/imageRecognition";
import { FeatureIcon } from "./FeatureIcon";
import { showAppNotice } from "./AppNotice";

type Props = {
  active: boolean;
  models: readonly ImageVisionChoice[];
  detect?: () => Promise<number>;
  current: string;
  onSave: (model: string) => void;
};

const perPage = 6;
const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
const normalize = (value: string) => value.normalize("NFKC").toLowerCase();

export function ImageOcrVisionSettings({ active, models, detect, current, onSave }: Props) {
  const titleId = useId();
  const [draft, setDraft] = useState(current);
  const [query, setQuery] = useState("");
  const [source, setSource] = useState("");
  const [page, setPage] = useState(1);
  const [detecting, setDetecting] = useState(false);
  const [metadataStatus, setMetadataStatus] = useState("");
  const inFlight = useRef(false);
  const refresh = useCallback(async () => {
    if (!detect || inFlight.current) return;
    inFlight.current = true;
    setDetecting(true);
    try {
      const count = await detect();
      setMetadataStatus(count ? `已读取 ${count} 个模型的能力` : "未读取到能力信息，请确认本机 Ollama 已运行。");
    } catch {
      setMetadataStatus("无法更新模型能力，请重试。");
    } finally {
      inFlight.current = false;
      setDetecting(false);
    }
  }, [detect]);
  useEffect(() => { if (active) void refresh(); }, [active, refresh]);
  useEffect(() => { if (active) setDraft(current); }, [active, current]);

  const sources = [...new Set(models.map(model => model.provider))].sort(collator.compare);
  const activeSource = sources.includes(source) ? source : "";
  const words = normalize(query).trim().split(/\s+/).filter(Boolean);
  const selected = models.find(model => model.id === current);
  const results = models.filter(model => (!activeSource || model.provider === activeSource) &&
    words.every(word => normalize([model.label, model.id, model.provider].join(" ")).includes(word)))
    .sort((left, right) => collator.compare(left.label, right.label) || collator.compare(left.provider, right.provider) ||
      collator.compare(left.id, right.id));
  const shownPage = Math.min(page, Math.max(1, Math.ceil(results.length / perPage)));
  const start = (shownPage - 1) * perPage;
  const hasNext = start + perPage < results.length;
  const save = () => {
    try {
      onSave(draft);
      showAppNotice("视觉大模型已保存");
    } catch {
      showAppNotice("无法保存视觉大模型，请重试。", "error");
    }
  };

  return <section className="settings-card ocr-vision-settings" aria-labelledby={titleId}>
    <div className="ocr-vision-heading">
      <div>
        <h2 id={titleId}>视觉大模型</h2>
        <p className="hint">在识别页面选择「视觉大模型」时使用此模型。</p>
      </div>
      <div className="ocr-vision-current">
        <span>当前模型</span>
        <strong>{selected ? `${selected.label} · ${selected.provider}` : current ? "已保存的模型不可用" : "未设置"}</strong>
      </div>
    </div>
    <div className="ocr-vision-toolbar">
      <label className="ocr-vision-search">
        <FeatureIcon feature="search" size={17} />
        <input type="search" aria-label="搜索视觉大模型" placeholder="搜索名称、模型 ID 或来源"
          value={query} onChange={event => { setQuery(event.target.value); setPage(1); }} />
      </label>
      {sources.length > 1 && <select aria-label="模型来源" value={activeSource}
        onChange={event => { setSource(event.target.value); setPage(1); }}>
        <option value="">全部来源</option>
        {sources.map(value => <option key={value} value={value}>{value}</option>)}
      </select>}
      {detect && <button type="button" disabled={detecting} onClick={() => void refresh()}>
        {detecting ? "检测中…" : "检测模型能力"}
      </button>}
    </div>
    {detect && metadataStatus && <p className="hint" role="status">{metadataStatus}</p>}
    <div className="ocr-vision-list" role="radiogroup" aria-label="视觉大模型">
      {results.slice(start, start + perPage).map(model => <label key={model.id} className="ocr-vision-model">
        <input type="radio" name={titleId} checked={draft === model.id}
          aria-label={`${model.label}，${model.provider}`} onChange={() => setDraft(model.id)} />
        <span className="ocr-vision-model-copy">
          <strong>{model.label}</strong>
          {model.id !== model.label && <code>{model.id}</code>}
        </span>
        <span className="ocr-vision-provider">{model.provider}{model.needsDetection && <small>待检测</small>}</span>
      </label>)}
      {!results.length && <p className="hint">{models.length ? "没有匹配的视觉模型。" : "请先在「通用」中配置支持图片输入的模型。"}</p>}
    </div>
    <div className="ocr-vision-footer">
      <span className="hint" aria-live="polite">{results.length ? `显示 ${start + 1}–${Math.min(start + perPage, results.length)}，共 ${results.length} 个模型` : "0 个模型"}</span>
      <div className="ocr-vision-actions">
        {results.length > perPage && <>
          <button type="button" disabled={shownPage === 1} onClick={() => setPage(shownPage - 1)}>上一页</button>
          <button type="button" disabled={!hasNext} onClick={() => setPage(shownPage + 1)}>下一页</button>
        </>}
        <button type="button" className="settings-panel-save" disabled={draft === current || !models.some(model => model.id === draft)} onClick={save}>保存模型</button>
      </div>
    </div>
  </section>;
}
