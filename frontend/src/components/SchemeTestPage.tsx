import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useDatasetListSplit } from "../hooks/useDatasetListSplit";
import { ImageBrowser, ImageListViewToggle, useImageListLayout } from "./ImageBrowser";
import type { AnnotatedImage } from "../benchmark/imageSampleSet";
import { openTrainingDataset, readDatasetCatalog, type TrainingDataset } from "../benchmark/trainingDatasets";
import { cancelScheme, discoverSchemeEnvironments, inspectScheme, isExternalScheme, mergeSchemeEnvironments, readSchemeEnvironments, runScheme, saveSchemeEnvironments,
  schemeChoices, type SchemeEnvironments, type SchemeId } from "../benchmark/schemeTests";
import { mosaicDefaultSteps, type MosaicBox } from "../gameMosaic";
import { sha256Hex } from "../fileFingerprint";
import { SamplePicture, TrainingDatasetImage, type DatasetMask } from "./TrainingDatasetImage";
import { GameImageViewer, useImageBlobUrl } from "./GameImageViewer";
import { showAppNotice } from "./AppNotice";
import { useImageContextMenu } from "./ImageContextMenu";
import { useImageOriginalPreview } from "./ImageOriginalPreview";
import { saveImageDownload } from "../imageDownloads";
import "../styles/trainingDatasets.css";
import "../styles/schemeTests.css";

type Sample = { image: AnnotatedImage; read: TrainingDataset["data"]["read"] };
type Result = { id: string; image: AnnotatedImage; engine: SchemeId; seed: number; seconds: number;
  boxes: MosaicBox[]; source: Blob; blob?: Blob; detected?: MosaicBox[]; error?: string };
type MaskHistory = { masks: DatasetMask[]; past: DatasetMask[][]; future: DatasetMask[][] };
const initialMasks = (sample: Sample): DatasetMask[] => (sample.image.annotation.mosaic?.boxes ?? []).map(box => ({ box: [...box] as MosaicBox, part: "" }));
const archiveSafe = (name: string) => name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim() || "image";
const imageStem = (name: string) => name.replace(/\.[^.]+$/, "") || name;
function uniqueArchiveName(name: string, used: Set<string>) {
  let candidate = name, suffix = 2;
  while (used.has(candidate.toLowerCase())) candidate = name + "-" + suffix++;
  used.add(candidate.toLowerCase());
  return candidate;
}

function ResultPicture({ result, originalUrl, onView, onMasks }: { result: Result; originalUrl?: string; onView: () => void; onMasks: () => void }) {
  const url = useImageBlobUrl(result.blob);
  const label = schemeChoices.find(item => item.id === result.engine)!.label;
  const context = useImageContextMenu();
  const original = useImageOriginalPreview();
  function download() {
    if (result.blob) void saveImageDownload(async () => result.blob!, imageStem(result.image.name) + "-" + result.engine + ".png")
      .catch(error => showAppNotice("下载结果失败：" + String(error), "error"));
  }
  return <article className={"scheme-result" + (result.error ? " is-error" : "")}>
    <header><strong>{label}</strong><span>{result.seconds.toFixed(1)} 秒 · 种子 {result.seed}</span></header>
    {result.error ? <p className="game-mosaic-error" role="alert">{result.error}</p> : <div className="scheme-result-compare">
      {originalUrl && <figure className="scheme-result-pane">
        <figcaption>原图</figcaption>
        <img src={originalUrl} alt="原图" onDoubleClick={() => void original.open(async () => result.source, result.image.name)} onContextMenu={event => context.open(event, async () => result.source, result.image.name)} />
      </figure>}
      <figure className="scheme-result-pane">
        <figcaption>{label}</figcaption>
        {url ? <button type="button" className="scheme-result-zoom" onClick={onView} aria-label={label + " 大图对比"}>
          <img src={url} alt={label + " 测试结果"} onContextMenu={event => context.open(event, async () => result.blob!, imageStem(result.image.name) + "-" + result.engine + ".png")} /></button> : null}
      </figure>
    </div>}
    {url && <footer><button type="button" className="unity-btn" onClick={onView}>对比原图</button>
      <button type="button" className="unity-btn" onClick={download}>下载结果</button>
      {result.detected && <button type="button" className="unity-btn" onClick={onMasks}>使用检测蒙版 · {result.detected.length}</button>}</footer>}
    {context.element}
    {original.element}
  </article>;
}

export function SchemeTestPage() {
  const id = useId();
  const [catalog, setCatalog] = useState(readDatasetCatalog);
  const [path, setPath] = useState("");
  const [dataset, setDataset] = useState<TrainingDataset>();
  const [loading, setLoading] = useState(false);
  const [uploads, setUploads] = useState<Sample[]>([]);
  const [activeId, setActiveId] = useState("");
  const [selected, setSelected] = useState(new Set<string>());
  const [engines, setEngines] = useState(new Set<SchemeId>(["illustrious-line-refine"]));
  const [environments, setEnvironments] = useState<SchemeEnvironments>(readSchemeEnvironments);
  const [inspection, setInspection] = useState<Record<string, string>>({});
  const [checking, setChecking] = useState(false);
  const [history, setHistory] = useState<Record<string, MaskHistory>>({});
  const [seed, setSeed] = useState(1);
  const [results, setResults] = useState<Result[]>([]);
  const [viewer, setViewer] = useState<Result>();
  const [busy, setBusy] = useState(false), [status, setStatus] = useState(""), [packing, setPacking] = useState(false);
  const [search, setSearch] = useState(""), [page, setPage] = useState(0);
  const [original, setOriginal] = useState<Blob>();
  const [controlsHidden, setControlsHidden] = useState(false);
  const [layout, setLayout] = useImageListLayout("llmchat-scheme-test-image-layout");
  const originalUrl = useImageBlobUrl(original);
  const schemeSplit = useDatasetListSplit(!controlsHidden, {
    storageKey: "llmchat-scheme-test-controls-width",
    defaultWidth: 240,
    minWidth: 180,
    reserveDetail: 420,
    dividerLabel: "调整方案栏宽度",
    resetTooltip: "拖动调整方案栏宽度；双击恢复240px；方向键调整，Home/End到边界",
  });
  const listSplit = useDatasetListSplit(true, {
    storageKey: "llmchat-scheme-test-list-width",
    defaultWidth: 260,
    minWidth: 200,
    reserveDetail: 300,
    dividerLabel: "调整图片列表宽度",
    resetTooltip: "拖动调整图片列表宽度；双击恢复260px；方向键调整，Home/End到边界",
  });
  const task = useRef<{ controller: AbortController; job?: { id: string; engine: SchemeId } } | undefined>(undefined);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null), keyboardFocus = useRef<"list" | "canvas" | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void discoverSchemeEnvironments().then(defaults => { if (live) setEnvironments(previous => {
      const next = mergeSchemeEnvironments(previous, defaults); saveSchemeEnvironments(next); return next;
    }); }).catch(error => { if (live) setStatus("本地环境自动发现失败 · " + String(error)); });
    return () => { live = false; };
  }, []);
  useEffect(() => {
    const refresh = () => setCatalog(readDatasetCatalog());
    window.addEventListener("llmchat-training-datasets-changed", refresh); window.addEventListener("storage", refresh);
    return () => { window.removeEventListener("llmchat-training-datasets-changed", refresh); window.removeEventListener("storage", refresh); };
  }, []);
  useEffect(() => {
    let live = true;
    setDataset(undefined); setSelected(new Set()); setActiveId(""); setPage(0);
    if (!path) return;
    setLoading(true);
    void openTrainingDataset(path, catalog.find(item => item.path === path)?.workId).then(value => {
      if (live) setDataset(value);
    }).catch(error => { if (live) showAppNotice(String(error), "error"); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [path]);
  useEffect(() => () => {
    task.current?.controller.abort();
    const job = task.current?.job;
    if (job) void cancelScheme(job.id, job.engine).catch(() => {});
  }, []);
  const samples = useMemo<Sample[]>(() => [...(dataset?.data.images.map(image => ({ image, read: dataset.data.read })) ?? []), ...uploads], [dataset, uploads]);
  const active = samples.find(sample => sample.image.id === activeId);
  useEffect(() => {
    const controller = new AbortController(); setOriginal(undefined);
    if (active) void active.read(active.image, controller.signal).then(blob => { if (!controller.signal.aborted) setOriginal(blob); })
      .catch(error => { if (!controller.signal.aborted) showAppNotice(String(error), "error"); });
    return () => controller.abort();
  }, [active]);
  const visible = samples.filter(sample => sample.image.name.toLowerCase().includes(search.toLowerCase()));
  const pageCount = Math.max(1, Math.ceil(visible.length / 48));
  const currentPage = Math.min(page, pageCount - 1);
  const shown = visible.slice(currentPage * 48, (currentPage + 1) * 48);
  const activeInPage = shown.some(sample => sample.image.id === activeId);
  const internalSchemes = schemeChoices.filter(choice => engines.has(choice.id) && !isExternalScheme(choice.id));
  useLayoutEffect(() => {
    const focus = keyboardFocus.current;
    if (!focus) return;
    keyboardFocus.current = undefined;
    const element = focus === "canvas" ? listSplit.workspaceRef.current?.querySelector<HTMLElement>(".training-dataset-canvas")
      : list.current?.querySelector<HTMLElement>('[data-image-id="' + CSS.escape(activeId) + '"] .training-dataset-sample');
    element?.focus({ preventScroll: true });
  }, [activeId, currentPage]);
  const activeHistory = active && history[active.image.id];
  const masks = activeHistory?.masks ?? (active ? initialMasks(active) : []);
  function navigateSamples(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target as Element, inList = !!target.closest(".image-browser-list");
    if (busy || loading || !visible.length || event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      target.closest("input, textarea, select, [contenteditable]")) return;
    const focused = target.closest<HTMLElement>("[data-image-id]")?.dataset.imageId ?? activeId;
    const index = visible.findIndex(sample => sample.image.id === focused);
    const columns = inList && layout === "thumbnails" && list.current ? getComputedStyle(list.current).gridTemplateColumns.split(" ").length : 1;
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = Math.max(0, index - 1); break;
      case "ArrowRight": next = index < 0 ? 0 : Math.min(visible.length - 1, index + 1); break;
      case "ArrowUp": next = Math.max(0, index - columns); break;
      case "ArrowDown": next = index < 0 ? 0 : Math.min(visible.length - 1, index + columns); break;
      case "PageUp": next = Math.max(0, currentPage - 1) * 48; break;
      case "PageDown": next = Math.min(pageCount - 1, currentPage + 1) * 48; break;
      case "Home": if (!inList) return; next = 0; break;
      case "End": if (!inList) return; next = visible.length - 1; break;
      case " ": {
        if (!inList || index < 0) return;
        event.preventDefault();
        const imageId = visible[index].image.id;
        setSelected(previous => { const value = new Set(previous); if (value.has(imageId)) value.delete(imageId); else value.add(imageId); return value; });
        setActiveId(imageId); return;
      }
      default: return;
    }
    event.preventDefault();
    const sample = visible[next], nextPage = Math.floor(next / 48);
    if (sample.image.id === activeId && nextPage === currentPage) return;
    keyboardFocus.current = inList ? "list" : "canvas";
    setPage(nextPage); setActiveId(sample.image.id);
  }

  async function inspectSelected() {
    if (busy || checking) return;
    const choices = schemeChoices.filter(choice => engines.has(choice.id));
    if (!choices.length) { showAppNotice("请先选择要检查的方案"); return; }
    setChecking(true); setStatus("正在检查 " + choices.length + " 个已选方案…");
    setInspection(previous => ({ ...previous, ...Object.fromEntries(choices.map(choice => [choice.id, "检查中…"])) }));
    let comfy: Promise<{ online: boolean }> | undefined;
    try {
      const outcomes = await Promise.all(choices.map(async choice => {
        try {
          if (!isTauri()) throw new Error("接口检查需要桌面端");
          let detail: string, ready: boolean;
          if (isExternalScheme(choice.id)) {
            const environment = environments[choice.id];
            if (!environment?.project || !environment.python) throw new Error("请配置源码目录和 Python 程序");
            const value = await inspectScheme(choice.id, environment);
            ready = value.ready; detail = ready ? "文件就绪" : "缺少 " + value.missing.join("、");
          } else {
            comfy ??= invoke<{ online: boolean }>("read_redraw_queue");
            const value = await comfy;
            ready = value.online; detail = ready ? "ComfyUI 接口就绪" : "ComfyUI 未连接";
          }
          setInspection(previous => ({ ...previous, [choice.id]: detail }));
          return ready;
        } catch (error) {
          setInspection(previous => ({ ...previous, [choice.id]: error instanceof Error ? error.message : String(error) }));
          return false;
        }
      }));
      const ready = outcomes.filter(Boolean).length;
      setStatus("接口检查完成：" + ready + " 个通过，" + (choices.length - ready) + " 个待处理");
    } finally { setChecking(false); }
  }
  function updateMasks(sample: Sample, masks: DatasetMask[]) {
    setHistory(previous => {
      const old = previous[sample.image.id] ?? { masks: initialMasks(sample), past: [], future: [] };
      return { ...previous, [sample.image.id]: { masks, past: [...old.past, old.masks], future: [] } };
    });
  }
  function undo(redo = false) {
    if (!active) return;
    setHistory(previous => {
      const old = previous[active.image.id];
      if (!old) return previous;
      const stack = redo ? old.future : old.past, next = stack.at(-1);
      if (!next) return previous;
      return { ...previous, [active.image.id]: redo
        ? { masks: next, past: [...old.past, old.masks], future: stack.slice(0,-1) }
        : { masks: next, past: stack.slice(0,-1), future: [...old.future, old.masks] } };
    });
  }
  async function upload(files: File[]) {
    setLoading(true);
    try {
      const additions: Sample[] = [];
      for (const file of files) {
        const bitmap = await createImageBitmap(file);
        try {
          const hash = await sha256Hex(await file.arrayBuffer());
          const image: AnnotatedImage = { id: crypto.randomUUID(), file: file.name, container: "本地上传", objectId: "", kind: "Texture2D",
            name: file.name, width: bitmap.width, height: bitmap.height, sourceFile: file.name, sourceHash: hash,
            renderedFile: "", renderedHash: "", selected: true, ocrCompleted: false, completed: false, error: "", regions: [], annotation: {} };
          additions.push({ image, read: async () => file });
        } finally { bitmap.close(); }
      }
      setUploads(previous => [...previous, ...additions]);
      setSelected(previous => new Set([...previous, ...additions.map(sample => sample.image.id)]));
      if (additions.length) setActiveId(additions[0].image.id);
    } catch (error) { showAppNotice("读取图片失败 · " + String(error), "error"); }
    finally { setLoading(false); }
  }
  async function run(targets: Sample[]) {
    if (task.current) return;
    if (!targets.length || !engines.size) { showAppNotice("请选择图片和测试方案"); return; }
    const controller = new AbortController(); const current = { controller, job: undefined as { id: string; engine: SchemeId } | undefined };
    task.current = current; setBusy(true);
    try {
      for (const sample of targets) {
        const source = await sample.read(sample.image, controller.signal);
        const boxes = (history[sample.image.id]?.masks ?? initialMasks(sample)).map(mask => mask.box);
        for (const engine of engines) {
          controller.signal.throwIfAborted();
          const job = { id: crypto.randomUUID(), engine }; current.job = job;
          const started = performance.now();
          const base = { id: job.id, image: sample.image, engine, seed, boxes, source };
          setStatus(sample.image.name + " · " + schemeChoices.find(item => item.id === engine)!.label);
          try {
            if (!boxes.length && engine !== "hentai") throw new Error("请先在原图上添加蒙版，或先运行 hent-AI 检测");
            const value = await runScheme({ engine, source, boxes, seed,
              environment: isExternalScheme(engine) ? environments[engine] : undefined,
              promptId: job.id, signal: controller.signal, progress: setStatus });
            setResults(previous => [...previous, { ...base, blob: value.blob,
              detected: "boxes" in value ? value.boxes : undefined, seconds: (performance.now()-started)/1000 }]);
          } catch (error) {
            if (controller.signal.aborted) break;
            setResults(previous => [...previous, { ...base, error: String(error), seconds: (performance.now()-started)/1000 }]);
          }
        }
        controller.signal.throwIfAborted();
      }
    } catch (error) { if (!controller.signal.aborted) showAppNotice(String(error), "error"); }
    finally { task.current = undefined; setBusy(false); setStatus(controller.signal.aborted ? "已停止" : "测试完成"); }
  }
  async function stop() {
    const current = task.current; if (!current) return;
    current.controller.abort(); setStatus("正在停止…");
    if (current.job) try { await cancelScheme(current.job.id, current.job.engine); }
    catch (error) { showAppNotice(String(error), "error"); }
  }
  async function downloadSelected() {
    const targets = samples.filter(sample => selected.has(sample.image.id));
    if (!targets.length) { showAppNotice("请先在列表中勾选要下载的图片"); return; }
    setPacking(true);
    try {
      const { default: JSZip } = await import("jszip");
      const zip = new JSZip();
      const folders = new Set<string>();
      let files = 0;
      for (const sample of targets) {
        const folder = zip.folder(uniqueArchiveName(archiveSafe(imageStem(sample.image.name)), folders))!;
        const names = new Set<string>();
        const originalBlob = await sample.read(sample.image, new AbortController().signal);
        const originalName = archiveSafe(sample.image.name);
        folder.file(/\./.test(originalName) ? originalName : originalName + ".png", originalBlob);
        files += 1;
        for (const result of results) {
          if (result.image.id !== sample.image.id || !result.blob) continue;
          const name = uniqueArchiveName(archiveSafe(imageStem(sample.image.name)) + "-" + result.engine, names);
          folder.file(name + ".png", result.blob);
          files += 1;
        }
      }
      if (!files) { showAppNotice("没有可打包的文件"); return; }
      const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-");
      const archive = await zip.generateAsync({ type: "blob" });
      const url = URL.createObjectURL(archive);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = "方案测试-" + targets.length + "张-" + stamp + ".zip";
      anchor.click();
      URL.revokeObjectURL(url);
      showAppNotice("已下载 " + files + " 个文件（" + targets.length + " 张图，含原图与测试结果）");
    } catch (error) { showAppNotice("打包下载失败 · " + String(error), "error"); }
    finally { setPacking(false); }
  }
  return <section className="scheme-test-page" aria-label="方案测试">
    <div className="scheme-test-sources">
      <label>数据集<select aria-label="数据集" value={path} disabled={busy || loading} onChange={event => setPath(event.target.value)}>
        <option value="">选择已有数据集</option>{catalog.map(item => <option key={item.path} value={item.path}>{item.displayTitle || item.title} · {item.count} 张</option>)}</select></label>
      <button type="button" className="unity-btn" disabled={busy || loading} onClick={() => input.current?.click()}>上传图片</button>
      <input ref={input} type="file" accept="image/*" multiple hidden onChange={event => { void upload(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
      <span>{samples.length} 张 · 已选 {selected.size} 张</span>
    </div>
    <div className={"scheme-test-layout" + (controlsHidden ? " is-controls-hidden" : "")}
      ref={controlsHidden ? undefined : schemeSplit.workspaceRef}>
      {!controlsHidden && <>
        <aside id={id + "-scheme-controls"} className="scheme-test-controls" style={{ "--scheme-test-controls-width": `${schemeSplit.width}px` } as CSSProperties}>
          <div className="scheme-test-controls-head">
            <h3>测试方案</h3>
            <div className="scheme-test-controls-tools">
              <button type="button" className="unity-btn" disabled={busy || checking} onClick={() => setEngines(new Set(schemeChoices.map(choice => choice.id)))}>全选</button>
              <button type="button" className="unity-btn" onClick={() => setControlsHidden(true)}>隐藏</button>
            </div>
          </div>
          <label className="scheme-test-scheme-picker">
            <select className="scheme-test-scheme-select" aria-label="测试方案" multiple disabled={busy || checking} size={Math.min(8, schemeChoices.length)}
              value={[...engines]} onChange={event => setEngines(new Set(
                Array.from(event.target.selectedOptions, option => option.value as SchemeId),
              ))}>
              {schemeChoices.map(choice => <option key={choice.id} value={choice.id} title={choice.description || undefined}>{choice.label}</option>)}
            </select>
          </label>
          <p className="hint scheme-test-scheme-hint">按住 Ctrl 或 Shift 多选；已选 {engines.size} 个方案</p>
          {!!internalSchemes.length && <p className="hint scheme-test-common-inspection">{internalSchemes.length} 个内置方案共用 ComfyUI · {inspection[internalSchemes[0].id] || "待检查"}</p>}
          {schemeChoices.filter(choice => engines.has(choice.id) && isExternalScheme(choice.id)).map(choice => {
            const environment = environments[choice.id as keyof SchemeEnvironments];
            return <div className="scheme-test-engine-env" key={choice.id}>
              <strong>{choice.label}</strong>
              <details><summary>运行环境 · {inspection[choice.id] || (environment?.python ? "待检查" : "未配置")}</summary>
                {([['project','源码目录'],['python','Python 程序'],['weights','权重路径（Lada）']] as const).filter(([field]) => field !== "weights" || choice.id === "lada").map(([field,label]) =>
                  <label key={field}>{label}<input value={environment?.[field] || ""} disabled={busy || checking} onChange={event => {
                    const next = { ...environments, [choice.id]: { project: "", python: "", weights: "", ...environment, [field]: event.target.value } };
                    setEnvironments(next); saveSchemeEnvironments(next); setInspection(previous => ({ ...previous, [choice.id]: "待检查" }));
                  }} /></label>)}
              </details>
            </div>;
          })}
          <div className="scheme-test-parameters">
            <label>种子<input type="number" min={0} max={4294967295} value={seed} disabled={busy} onChange={event => setSeed(Math.max(0,Math.min(4294967295,Math.trunc(Number(event.target.value)))))} /></label>
            <span className="hint">ComfyUI 使用各工作流的默认步数，轮廓重绘 {mosaicDefaultSteps['illustrious-line-refine']} 步。</span>
          </div>
        </aside>
        <button {...schemeSplit.dividerProps} aria-controls={id + "-scheme-controls"} />
      </>}
      <ImageBrowser ref={listSplit.workspaceRef} className="training-dataset-workspace scheme-test-browser"
        style={{ ["--training-dataset-list-width" as string]: `${listSplit.width}px` }}
        listProps={{ className: "training-dataset-image-list", id: id + "-image-list", role: "complementary", "aria-label": "测试图片列表" }}
        onListKeyDown={navigateSamples} onPreviewKeyDown={navigateSamples}
        getListImage={target => {
          const sample = samples.find(item => item.image.id === target.closest<HTMLElement>("[data-image-id]")?.dataset.imageId);
          return sample ? () => sample.read(sample.image, new AbortController().signal) : undefined;
        }}
        divider={<button {...listSplit.dividerProps} aria-controls={id + "-image-list"} />}
        list={<>
          <header className="training-dataset-list-head">
            <div className="training-dataset-list-head-row training-dataset-list-head-row-actions">
              <h3 className="training-dataset-list-title">图片列表</h3>
              <ImageListViewToggle value={layout} onChange={setLayout} />
              <div className="training-dataset-pagination training-dataset-list-batch" aria-label="批量选择">
                <button type="button" className="unity-btn" disabled={busy || !shown.length} onClick={() => setSelected(previous => new Set([...previous, ...shown.map(sample => sample.image.id)]))}>选中本页</button>
                <button type="button" className="unity-btn" disabled={busy} onClick={() => setSelected(new Set())}>取消选择</button>
                <button type="button" className="unity-btn" disabled={busy || loading || packing || !selected.size} onClick={() => void downloadSelected()}>下载已选</button>
                <span className="training-dataset-result-count" aria-live="polite">已选 {selected.size} 张</span>
              </div>
            </div>
            <label className="training-dataset-search-field" style={{ margin: "0 8px 8px" }}>
              <span className="training-dataset-search-icon" aria-hidden="true">⌕</span>
              <input type="search" aria-label="查找测试图片" placeholder="查找图片" disabled={busy} value={search}
                onChange={event => { setSearch(event.target.value); setPage(0); }} />
            </label>
          </header>
          <ul ref={list} className="training-dataset-images image-browser-items scheme-test-images" data-layout={layout} role="listbox" aria-multiselectable="true" aria-label="测试图片" aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight PageUp PageDown Home End Space">
            {shown.map((sample, index) => {
              const activeItem = activeId === sample.image.id;
              const picked = selected.has(sample.image.id);
              return <li key={sample.image.id} className="training-dataset-tile scheme-test-tile" data-image-id={sample.image.id} data-image-name={sample.image.name} data-active={activeItem} data-selected={picked} role="option" aria-selected={picked}>
                <button type="button" className="training-dataset-sample" tabIndex={activeItem || (!activeInPage && index === 0) ? 0 : -1}
                  aria-current={activeItem ? "true" : undefined} disabled={busy || loading}
                  onClick={() => setActiveId(sample.image.id)}>
                  <span className="training-dataset-thumbnail"><SamplePicture image={sample.image} read={sample.read} /></span>
                  <span className="training-dataset-tile-meta">
                    <strong title={sample.image.name}>{sample.image.name}</strong>
                    <small>{sample.image.width} × {sample.image.height}</small>
                  </span>
                </button>
                <label className="scheme-test-tile-check"><input type="checkbox" aria-label={"选中 " + sample.image.name} checked={picked} disabled={busy}
                  onChange={event => setSelected(previous => {
                    const next = new Set(previous); if (event.target.checked) next.add(sample.image.id); else next.delete(sample.image.id); return next;
                  })} /></label>
              </li>;
            })}
            {!samples.length && <li className="hint scheme-test-list-empty">选择数据集，或上传要比较方案的图片。</li>}
          </ul>
          <footer className="training-dataset-list-footer">
            <nav className="training-dataset-pagination training-dataset-list-footer-nav" aria-label="图片分页">
              <div className="training-dataset-page-controls">
                <button type="button" className="unity-btn" disabled={busy || !currentPage} aria-label="上一页" onClick={() => setPage(currentPage - 1)}>‹</button>
                <span>{currentPage + 1} / {pageCount}</span>
                <button type="button" className="unity-btn" disabled={busy || currentPage + 1 >= pageCount} aria-label="下一页" onClick={() => setPage(currentPage + 1)}>›</button>
              </div>
            </nav>
          </footer>
        </>}>
        <div className="training-dataset-detail scheme-test-detail">
          {controlsHidden && <button type="button" className="unity-btn scheme-test-controls-reveal" onClick={() => setControlsHidden(false)}>显示方案</button>}
          <div className="scheme-test-actions">
            <button type="button" className="unity-btn" disabled={busy || checking || !engines.size} aria-busy={checking} onClick={() => void inspectSelected()}>检查接口</button>
            <button type="button" className="unity-btn unity-btn-primary" disabled={busy || checking || loading || !active} onClick={() => active && void run([active])}>测试当前图</button>
            <button type="button" className="unity-btn" disabled={busy || checking || loading || !selected.size} onClick={() => void run(samples.filter(sample => selected.has(sample.image.id)))}>测试已选图片</button>
            {busy && <button type="button" className="unity-btn" onClick={() => void stop()}>停止</button>}
            {(status || packing) && <p role="status">{packing ? "正在打包下载…" : status}</p>}
          </div>
          {active ? <>
            <div className="scheme-test-stage" data-game-image-preview-pane="">
              <TrainingDatasetImage key={active.image.id} image={active.image} read={active.read} masks={masks}
                editable busy={busy}
                onChange={async next => updateMasks(active, next)} onUndo={() => undo()} canUndo={!!activeHistory?.past.length}
                onRedo={() => undo(true)} canRedo={!!activeHistory?.future.length} onPreview={() => {}} />
            </div>
            <p className="hint scheme-test-mask-hint">测试蒙版仅用于本页。修复候选按测试蒙版回贴，并保留原图透明通道。</p>
            <div className="scheme-test-results-tray">
              <div className="scheme-test-results">{results.filter(result => result.image.id === activeId).map(result => <ResultPicture key={result.id} result={result} originalUrl={originalUrl}
                onView={() => setViewer(result)} onMasks={() => updateMasks(active, (result.detected ?? []).map(box => ({ box, part: "" })))} />)}</div>
              {original && !results.some(result => result.image.id === activeId) && <p className="hint">添加或确认蒙版后运行，原图与生成图将等宽并列显示。</p>}
            </div>
          </> : <p className="hint training-dataset-gallery-empty">从左侧列表选择一张图片进行蒙版编辑与测试。</p>}
        </div>
      </ImageBrowser>
    </div>
    {viewer?.blob && <GameImageViewer title={viewer.image.name} views={[
      { label: "原图", width: viewer.image.width, height: viewer.image.height, src: viewer.source },
      { label: schemeChoices.find(item => item.id === viewer.engine)!.label, width: viewer.image.width, height: viewer.image.height, src: viewer.blob },
    ]} initialIndex={1} onClose={() => setViewer(undefined)} />}
  </section>;
}
