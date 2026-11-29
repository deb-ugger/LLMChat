import { useEffect, useRef, useState, type ReactNode } from "react";
import { open as choose } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { cancelJasna, jasnaOperation, type JasnaConfig, type JasnaOptions, type JasnaResult } from "../jasna";
import { readFileBytes } from "../localDocFile";
import { GameImageViewer, useImageBlobUrl } from "./GameImageViewer";
import { useImageContextMenu } from "./ImageContextMenu";
import { snapshotJasnaConfiguration } from "../jasnaHistory";
import { showAppNotice } from "./AppNotice";
import "./JasnaImageWorkbench.css";

function ImagePane({ path, label, controls, onDelete, busy }: {
  path?: string; label: string; controls?: ReactNode; onDelete?: () => void; busy: boolean;
}) {
  const [blob, setBlob] = useState<Blob>(), [error, setError] = useState("");
  const [view, setView] = useState<{ width: number; height: number }>();
  const image = useRef<HTMLImageElement>(null);
  const url = useImageBlobUrl(blob);
  const menu = useImageContextMenu({ extraItems: onDelete ? close => <button type="button" role="menuitem" disabled={busy}
    onClick={() => { close();onDelete(); }}>删除候选</button> : undefined });
  useEffect(() => {
    let live = true; setBlob(undefined);setError("");
    if (path) void readFileBytes(path).then(bytes => { if (live) setBlob(new Blob([bytes])); })
      .catch(error => { if (live) setError(String(error)); });
    return () => { live = false; };
  }, [path]);
  function enlarge() {
    if (image.current?.naturalWidth) setView({ width: image.current.naturalWidth, height: image.current.naturalHeight });
  }
  return <section className="jasna-image-pane" aria-label={label}>
    <header className="jasna-image-pane-header"><h4>{label}</h4>{controls}</header>
    {url ? <button type="button" className="jasna-image-preview" aria-label={"放大" + label}
      onDoubleClick={enlarge} onKeyDown={event => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault();enlarge(); }
      }} onContextMenu={event => menu.open(event, async () => blob!, path)}>
      <img ref={image} src={url} alt={label} draggable={false} />
    </button> : <p className="hint">{error || (path ? "正在读取图片…" : "生成后查看候选结果")}</p>}
    {menu.element}
    {view && blob && <GameImageViewer title={path?.split(/[\\/]/).at(-1) || label}
      views={[{ ...view, label, src: blob }]} onClose={() => setView(undefined)} />}
  </section>;
}

type Candidate = { input: string; seed: number; path: string; cacheKey: string; configuration:JasnaOptions };
export function JasnaImageWorkbench({ config, options, files, onClose, onRunningChange, onGenerated, onSaved, onDeleted }: {
  config: JasnaConfig; options: JasnaOptions; files: string[]; onClose: () => void; onRunningChange?: (running: boolean) => void;
  onGenerated?:(candidate:Candidate)=>void;
  onSaved?:(candidate:Candidate,path:string)=>void;
  onDeleted?:(candidate:Candidate)=>void;
}) {
  const [images, setImages] = useState([...new Set(files)]), [index, setIndex] = useState(0);
  const [seed, setSeed] = useState(String(options.seed)), [error, setError] = useState("");
  const [candidates, setCandidates] = useState<Candidate[]>([]), [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false), [status, setStatus] = useState("");
  const [savedPaths, setSavedPaths] = useState<Record<string, string>>({});
  const task = useRef<{ id: string; cancelled: boolean } | undefined>(undefined);
  const input = images[index], currentCandidates = candidates.filter(item => item.input === input);
  const candidate = currentCandidates.find(item => item.cacheKey === selected) || currentCandidates.at(-1);
  useEffect(() => { onRunningChange?.(busy);return () => onRunningChange?.(false); }, [busy, onRunningChange]);
  useEffect(() => () => { if (task.current) void cancelJasna(task.current.id).catch(console.error); }, []);
  function validateSeed() {
    if (!seed.trim()) { setError("请填写数字");return; }
    const number = Number(seed);
    if (!Number.isInteger(number)) { setError("请输入整数");return; }
    return Math.min(4294967295, Math.max(0, number));
  }
  async function addImages() {
    try {
      const paths = await choose({ multiple: true, filters: [{ name: "图片", extensions: ["png","jpg","jpeg","webp","bmp","tif","tiff"] }] });
      if (paths) setImages(previous => [...new Set([...previous, ...(typeof paths === "string" ? [paths] : paths)])]);
    } catch (error) { showAppNotice(String(error), "error"); }
  }
  async function generate(change = 0) {
    if (task.current || !input) return;
    const value = validateSeed();if (value === undefined) return;
    const number = Math.min(4294967295, Math.max(0, value + change));setSeed(String(number));setError("");
    const current = { id: crypto.randomUUID(), cancelled: false };task.current = current;setBusy(true);setStatus("正在生成候选…");
    const configuration=snapshotJasnaConfiguration({...options,seed:number,cli:{...options.cli,"--sd15-variants":"1"}},input);
    try {
      const result = await jasnaOperation<JasnaResult>(config, "image-preview", { ...options, input, seed: number, promptId: current.id }, setStatus);
      if (!current.cancelled) {
        const item = { input, seed: number, path: result.path, cacheKey: result.cacheKey!, configuration };
        onGenerated?.(item);
        setCandidates(previous => [...previous.filter(candidate => candidate.cacheKey !== item.cacheKey), item]);setSelected(item.cacheKey);setStatus("候选已生成，选择后保存");
      }
    } catch (error) { if (!current.cancelled) { setStatus("生成失败");showAppNotice(String(error), "error"); } }
    finally { task.current = undefined;setBusy(false); }
  }
  async function stop() {
    if (!task.current) return;task.current.cancelled = true;setStatus("正在停止…");
    try { await cancelJasna(task.current.id); } catch (error) { showAppNotice(String(error), "error"); }
  }
  async function save() {
    if (!candidate || busy) return;setBusy(true);
    try {
      const result = await jasnaOperation<JasnaResult>(config, "save-preview", { ...options, input: candidate.input, seed: candidate.seed, cacheKey: candidate.cacheKey });
      setSavedPaths(previous => ({ ...previous, [candidate.cacheKey]: result.path }));
      if(!result.skipped)onSaved?.(candidate,result.path);
      setStatus(result.path);showAppNotice(result.skipped ? "已有文件，按策略跳过" : "所选候选已保存");
    } catch (error) { showAppNotice(String(error), "error"); }
    finally { setBusy(false); }
  }
  async function deleteCandidate() {
    if (!candidate || busy) return;
    setBusy(true);
    try {
      await jasnaOperation<JasnaResult>(config, "delete-preview", { cacheKey: candidate.cacheKey });
      onDeleted?.(candidate);
      const remaining = currentCandidates.filter(item => item.cacheKey !== candidate.cacheKey);
      const next = remaining.at(-1);
      setCandidates(previous => previous.filter(item => item.cacheKey !== candidate.cacheKey));
      setSelected(next?.cacheKey || "");
      if (next) setSeed(String(next.seed));
      setStatus("已删除候选");showAppNotice("已删除候选");
    } catch (error) { showAppNotice(String(error), "error"); }
    finally { setBusy(false); }
  }
  return <div className="jasna-image-backdrop"><section role="dialog" aria-modal="true" aria-label="交互式处理图片" className="jasna-image-workbench"
    onKeyDown={event => { if (event.key === "Escape" && !busy) { event.stopPropagation();onClose(); } }}>
    <header className="jasna-image-header"><strong>交互式处理图片</strong><span>{input?.split(/[\\/]/).at(-1) || "请选择图片"}</span>
      <button type="button" className="unity-btn" disabled={busy} onClick={onClose}>关闭工作台</button></header>
    <div className="jasna-buttons">
      <button type="button" className="unity-btn" disabled={busy} onClick={() => void addImages()}>添加图片</button>
      <button type="button" className="unity-btn" disabled={busy || index === 0} onClick={() => { setIndex(value => value - 1);setSelected(""); }}>上一张</button>
      <span>{images.length ? index + 1 : 0} / {images.length}</span>
      <button type="button" className="unity-btn" disabled={busy || index >= images.length - 1} onClick={() => { setIndex(value => value + 1);setSelected(""); }}>下一张</button>
      <label className="jasna-field">图片种子<input aria-label="交互图片种子" type="text" inputMode="numeric" value={seed} disabled={busy} aria-invalid={!!error}
        data-tooltip="图片随机种子：0–4294967295 的整数。换种子可生成不同细节；已有候选保留，保存仅复制所选结果。"
        onChange={event => { if (/^\d*$/.test(event.target.value)) { setSeed(event.target.value);setError(""); } }}
        onBlur={() => { const value = validateSeed();if (value !== undefined) setSeed(String(value)); }} />{error && <small className="jasna-field-error" role="alert">{error}</small>}</label>
      <button type="button" className="unity-btn" disabled={busy || !input} onClick={() => void generate(-1)}>上一个种子</button>
      <button type="button" className="unity-btn" disabled={busy || !input} onClick={() => void generate(1)}>下一个种子</button>
      <button type="button" className="unity-btn unity-btn-primary" disabled={busy || !input} data-tooltip="新种子需完成一次官方图片处理；已生成的相同候选可直接复用缓存。候选先存入预览缓存，只有点击保存才导出到结果目录。" onClick={() => void generate()}>生成候选</button>
      {busy && task.current && <button type="button" className="unity-btn" onClick={() => void stop()}>停止生成</button>}
    </div>
    <div className="jasna-image-comparison">
      <ImagePane key={input} path={input} label="原图" busy={busy} />
      <ImagePane key={candidate?.path || "empty"} path={candidate?.path} label="所选候选" busy={busy}
        onDelete={candidate ? () => void deleteCandidate() : undefined}
        controls={<select aria-label="候选结果" value={candidate?.cacheKey || ""} disabled={busy || !currentCandidates.length}
          onChange={event => {
            const item = currentCandidates.find(item => item.cacheKey === event.target.value)!;
            setSelected(item.cacheKey);setSeed(String(item.seed));
          }}>
          {!currentCandidates.length && <option value="">暂无候选</option>}
          {currentCandidates.map(item => <option key={item.cacheKey} value={item.cacheKey}>{item.seed}</option>)}
        </select>} />
    </div>
    <footer className="jasna-image-footer"><button type="button" className="unity-btn unity-btn-primary" disabled={busy || !candidate} onClick={() => void save()}>保存所选候选</button>
      <button type="button" className="unity-btn" disabled={busy || !candidate}
        onClick={() => candidate && void api.revealPath(savedPaths[candidate.cacheKey] || candidate.path)
          .catch(error => showAppNotice(String(error), "error"))}>打开文件夹</button>
      <button type="button" className="unity-btn" disabled={busy} data-tooltip="官方 CLI 不提供蒙版视图。此入口打开官方程序，在其图片页进入原生交互界面，可查看官方检测蒙版。"
        onClick={() => void api.openPath(config.executable).catch(error => showAppNotice(String(error), "error"))}>打开官方交互界面</button>
      <span role="status">{status}</span></footer>
    <p className="hint">原生蒙版视图在官方程序的图片页提供。</p>
  </section></div>;
}
