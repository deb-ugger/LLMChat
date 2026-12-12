import { ImageListToolbar, ImageSelectionCount } from "./ImageListToolbar";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { open as choose } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { readFileBytes } from "../localDocFile";
import type { AnnotatedImage } from "../benchmark/imageSampleSet";
import { openTrainingDataset, readDatasetCatalog } from "../benchmark/trainingDatasets";
import { useDatasetListSplit } from "../hooks/useDatasetListSplit";
import { DatasetImageList, DatasetSourceSelect, datasetBrowseSamples, type DatasetBrowseSample } from "./DatasetImagePicker";
import { ImageBrowser, ImageListViewToggle, useImageListLayout } from "./ImageBrowser";
import { ImageCanvasMinimap, ImageCanvasViewport, useImageCanvasScroll } from "./ImageCanvas";
import { useImageContextMenu } from "./ImageContextMenu";
import { SamplePicture, useSamplePicture } from "./TrainingDatasetImage";
import { showAppNotice } from "./AppNotice";
import { JasnaMaskOverlay } from "./JasnaMaskOverlay";
import { jasnaImageDatasetPaths } from "../jasnaImageSources";

const fileName = (path: string) => path.split(/[/\\]/).at(-1) || path;
const pathKey = (path: string) => path.replaceAll("\\", "/").toLowerCase();

function QueueThumbnail({ sample }: { sample: DatasetBrowseSample }) {
  const host = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(entries => {
      setVisible(!!entries.at(-1)?.isIntersecting);
    }, { rootMargin: "200px" });
    if (host.current) observer.observe(host.current);
    return () => observer.disconnect();
  }, []);
  return <span ref={host} style={{ display: "block", height: 100, width: "100%" }}>
    {visible && <SamplePicture image={sample.image} read={sample.read} />}
  </span>;
}

function TaskPicture({ sample }: { sample: DatasetBrowseSample }) {
  const picture = useSamplePicture(sample.image, sample.read);
  const boxes=sample.image.annotation.mosaic?.boxes??[],[showMasks,setShowMasks]=useState(true);
  const { viewport, bitmap, zoom, changeZoom, canvasPadding, minimap, panToImagePoint, syncCanvasScroll, onWheelZoom,
    panning, startPan, movePan, endPan } = useImageCanvasScroll({ width: sample.image.width, height: sample.image.height, src: picture.url });
  return <section className="jasna-task-picture" aria-label="大图展示">
    <header><strong>{sample.image.name}</strong><span>{sample.image.width} × {sample.image.height}</span>
      {boxes.length?<label className="jasna-mask-toggle"><input type="checkbox" aria-label="显示蒙版" checked={showMasks} onChange={event=>setShowMasks(event.target.checked)}/>蒙版 {boxes.length}</label>:<span>无蒙版</span>}
      <button type="button" className="unity-btn" data-tooltip="滚轮缩放；双击恢复 100%" onDoubleClick={() => changeZoom(1)}>{Math.round(zoom * 100)}%</button></header>
    <div className="training-dataset-canvas-frame">
      <ImageCanvasViewport ref={viewport} tabIndex={0} data-game-image-preview-pane="" data-image-name={sample.image.name}
        aria-label="测试图片画布" className={"training-dataset-canvas is-pan-ready" + (panning ? " is-panning" : "")}
        onWheelZoom={onWheelZoom} onScroll={syncCanvasScroll} onPointerDown={event => { if (event.button === 0 || event.button === 1) startPan(event); }}
        onPointerMove={movePan} onPointerUp={endPan} onPointerCancel={endPan} onLostPointerCapture={endPan}>
        <div className="image-canvas-scroll-track" style={{ paddingInline: canvasPadding.padX, paddingBlock: canvasPadding.padY }}>
          <div ref={bitmap} className="training-dataset-canvas-image image-canvas-stage" style={{ width: sample.image.width * zoom, height: sample.image.height * zoom }}>
            {picture.url ? <img src={picture.url} alt={sample.image.name} draggable={false} /> : <span>{picture.failed ? "图片读取失败" : "正在读取图片…"}</span>}
            {picture.url&&showMasks&&<JasnaMaskOverlay boxes={boxes} width={sample.image.width} height={sample.image.height}/>}
          </div>
        </div>
      </ImageCanvasViewport>
      {minimap && <ImageCanvasMinimap map={minimap} onNavigate={panToImagePoint} />}
    </div>
  </section>;
}

export function JasnaTaskImages({ path, imagePaths, onDataset, onImages, onBrowse, disabled, onClose }: {
  path: string; imagePaths: readonly string[]; onDataset?: (path: string) => void; onImages?: (paths: string[]) => void; onBrowse?: () => void; disabled: boolean; onClose: () => void;
}) {
  const [catalog, setCatalog] = useState(readDatasetCatalog);
  const [samples, setSamples] = useState<DatasetBrowseSample[]>([]);
  const queuePaths = !onImages && path && !imagePaths.length ? [...new Map(samples.map(sample=>[pathKey(sample.sourcePath!),sample.sourcePath!])).values()] : imagePaths;
  const pathsKey = JSON.stringify(queuePaths);
  const cache = useRef(new Map<string, DatasetBrowseSample>());
  const [revision, setRevision] = useState(0), [loading, setLoading] = useState(false), [error, setError] = useState("");
  const [sourceRevision,setSourceRevision]=useState(0);
  const [activePath, setActivePath] = useState("");
  const [selected, setSelected] = useState(new Set<string>()), [queueSelected, setQueueSelected] = useState(new Set<string>());
  const [search, setSearch] = useState(""), [filter, setFilter] = useState("all"), [page, setPage] = useState(0);
  const [layout, setLayout] = useImageListLayout("llmchat-jasna-task-browser-layout");
  const [queueLayout, setQueueLayout] = useImageListLayout("llmchat-jasna-task-queue-layout");
  const [browserOpen, setBrowserOpen] = useState(true);
  const list = useRef<HTMLUListElement>(null);
  const queueList = useRef<HTMLUListElement>(null);
  const queueSplit = useDatasetListSplit(true, { storageKey: "llmchat-jasna-task-queue-width", defaultWidth: 200, minWidth: 140, reserveDetail: 560,
    dividerLabel: "调整图片队列宽度", resetTooltip: "拖动调整图片队列宽度；双击恢复200px；方向键调整，Home/End到边界" });
  const split = useDatasetListSplit(browserOpen, { storageKey: "llmchat-jasna-task-browser-width", defaultWidth: 260, minWidth: 200, reserveDetail: 280,
    resetTooltip: "拖动调整图片列表宽度；双击恢复260px；方向键调整，Home/End到边界" });
  const queuePath = useRef("");
  const menu = useImageContextMenu({ extraItems: close => <>
    <button type="button" role="menuitem" onClick={() => { close(); void api.revealPath(queuePath.current).catch(error => showAppNotice(String(error), "error")); }}>从文件夹中打开</button>
    <button type="button" role="menuitem" disabled={disabled} onClick={() => { close(); onImages?.(queuePaths.filter(path => pathKey(path) !== pathKey(queuePath.current))); }}>移除</button>
  </> });
  useEffect(() => {
    const refresh = () => {setCatalog(readDatasetCatalog());cache.current.clear();setSourceRevision(value=>value+1);};
    const storage=(event:StorageEvent)=>{if(!event.key||event.key==="llmchat-training-datasets")refresh();};
    window.addEventListener("llmchat-training-datasets-changed", refresh); window.addEventListener("storage", storage);window.addEventListener("focus",refresh);
    return () => { window.removeEventListener("llmchat-training-datasets-changed", refresh); window.removeEventListener("storage", storage);window.removeEventListener("focus",refresh); };
  }, []);
  useEffect(() => {
    let live = true;
    setError("");
    const sources=[...new Set([path,...jasnaImageDatasetPaths(imagePaths,readDatasetCatalog())].filter(Boolean))];
    setLoading(!!sources.length);
    void Promise.all(sources.map(async source=>({source,dataset:await openTrainingDataset(source)}))).then(datasets=>{
      if (!live) return;
      const wanted = new Set(queuePaths.map(pathKey));
      for (const { dataset } of datasets) {
        for (const sample of datasetBrowseSamples(dataset)) {
          const key = pathKey(sample.sourcePath!);
          if (wanted.has(key)) cache.current.set(key, sample);
        }
      }
      const browsing=datasets.find(value=>value.source===path);
      setSamples(browsing?datasetBrowseSamples(browsing.dataset):[]);setRevision(value=>value+1);
    }).catch(reason=>{if(live)setError("读取测试集失败："+String(reason));}).finally(()=>{if(live)setLoading(false);});
    return () => { live = false; };
  }, [path,sourceRevision,pathsKey]);
  useEffect(()=>{setSamples([]);setSelected(new Set());setPage(0);if(path)setBrowserOpen(true);},[path]);
  useEffect(() => {
    let live = true;
    const paths = new Set(queuePaths);
    const keys = new Set(queuePaths.map(pathKey));
    for (const key of cache.current.keys()) {
      if (!keys.has(key)) cache.current.delete(key);
    }
    const missing = queuePaths.filter(path => !cache.current.has(pathKey(path)));
    if (missing.length) void (async () => {
      for (const path of missing) {
        if (!live) return;
        if (cache.current.has(pathKey(path))) continue;
        try {
          const bitmap = await createImageBitmap(new Blob([await readFileBytes(path)]));
          try {
            if (!live) return;
            const image: AnnotatedImage = { id: pathKey(path), name: fileName(path), file: path, sourceFile: path, sourceHash: pathKey(path),
              width: bitmap.width, height: bitmap.height, kind: "PNG", container: "手动添加", objectId: "", renderedFile: "", renderedHash: "",
              selected: true, ocrCompleted: false, completed: false, error: "", regions: [], annotation: {} };
            if (!cache.current.has(pathKey(path))) cache.current.set(pathKey(path), { image, sourcePath: path, read: async (_, signal) => {
              signal.throwIfAborted(); const bytes = await readFileBytes(path); signal.throwIfAborted(); return new Blob([bytes]);
            } });
            setRevision(value => value + 1);
          } finally { bitmap.close(); }
        } catch (reason) { if (live) setError("读取队列图片失败：" + String(reason)); }
      }
    })();
    setQueueSelected(previous => new Set([...previous].filter(path => paths.has(path))));
    return () => { live = false; };
  }, [pathsKey,sourceRevision]);
  const samplesByPath = useMemo(() => {
    const index = new Map<string, DatasetBrowseSample>();
    for (const sample of samples) {
      const key = pathKey(sample.sourcePath!);
      if (!index.has(key)) index.set(key, sample);
    }
    return index;
  }, [samples]);
  const queued = useMemo(() => new Set(queuePaths.map(pathKey)), [pathsKey]);
  const queueByPath = useMemo(() => {
    const index = new Map<string, DatasetBrowseSample>();
    for (const key of queued) {
      const sample = samplesByPath.get(key) ?? cache.current.get(key);
      if (sample) index.set(key, sample);
    }
    return index;
  }, [queued, revision, samplesByPath]);
  const queueSamples = useMemo(() => Array.from(queueByPath.values()), [queueByPath]);
  const browseSamples = path ? samples : queueSamples;
  const visible = useMemo(() => {
    const query = search.toLowerCase();
    return browseSamples.filter(sample => {
      if (query && !sample.image.name.toLowerCase().includes(query)) return false;
      if (filter === "queued") return queued.has(pathKey(sample.sourcePath!));
      if (filter === "unqueued") return !queued.has(pathKey(sample.sourcePath!));
      const masks = !!sample.image.annotation.mosaic?.boxes?.length;
      if (filter === "masks") return masks;
      if (filter === "no-masks") return !masks;
      return filter !== "tested";
    });
  }, [browseSamples, search, filter, queued]);
  const pages = Math.max(1, Math.ceil(visible.length / 48)), currentPage = Math.min(page, pages - 1), shown = visible.slice(currentPage * 48, (currentPage + 1) * 48);
  const activeKey = pathKey(activePath);
  const active = (path ? samplesByPath.get(activeKey) : undefined) ?? queueByPath.get(activeKey) ?? shown[0] ?? queueSamples[0];
  function activate(id: string) { const sample = browseSamples.find(sample => sample.image.id === id); if (sample) setActivePath(sample.sourcePath!); }
  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || (event.target as Element).closest("input,textarea,select,[contenteditable]")) return;
    const index = Math.max(0, visible.findIndex(sample => sample === active));
    const next = event.key === "PageDown" ? Math.min(visible.length - 1, (currentPage + 1) * 48) : event.key === "PageUp" ? Math.max(0, (currentPage - 1) * 48) :
      ["ArrowDown", "ArrowRight"].includes(event.key) ? Math.min(visible.length - 1, index + 1) : ["ArrowUp", "ArrowLeft"].includes(event.key) ? Math.max(0, index - 1) : undefined;
    if (next === undefined || !visible[next]) return;
    event.preventDefault(); activate(visible[next].image.id); setPage(Math.floor(next / 48));
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>('[data-image-id="' + CSS.escape(visible[next].image.id) + '"] button')?.focus({ preventScroll: true }));
  }
  function addSelected() {
    const additions = browseSamples.filter(sample => selected.has(sample.image.id)).map(sample => sample.sourcePath!);
    onImages?.([...new Map([...queuePaths, ...additions].map(path => [pathKey(path), path])).values()]);
  }
  function navigateQueue(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || !(event.target as Element).closest(".jasna-task-queue-image")) return;
    const index = Math.max(0, queuePaths.findIndex(path => pathKey(path) === pathKey(active?.sourcePath ?? "")));
    const step = Math.max(1, Math.floor((queueList.current?.clientHeight ?? 320) / (queueList.current?.firstElementChild?.clientHeight || 32)));
    const next = event.key === "PageDown" ? Math.min(queuePaths.length - 1, index + step) : event.key === "PageUp" ? Math.max(0, index - step) :
      ["ArrowDown", "ArrowRight"].includes(event.key) ? Math.min(queuePaths.length - 1, index + 1) : ["ArrowUp", "ArrowLeft"].includes(event.key) ? Math.max(0, index - 1) : undefined;
    if (next === undefined || !queuePaths[next]) return;
    event.preventDefault(); setActivePath(queuePaths[next]);
    requestAnimationFrame(() => queueList.current?.querySelectorAll<HTMLButtonElement>(".jasna-task-queue-image")[next]?.focus({ preventScroll: false }));
  }
  return <section className="jasna-task-images" aria-label="Jasna 图片工作区">
    <div className="jasna-task-source-actions">
      <button type="button" className="unity-btn" onClick={onClose}>返回配置</button>
      <DatasetSourceSelect catalog={catalog} value={path} disabled={disabled} onChange={value => onDataset?.(value)} />
      {!browserOpen && <button type="button" className="unity-btn" onClick={() => setBrowserOpen(true)}>图片查看</button>}
      {onBrowse && <button type="button" className="unity-btn" disabled={disabled} onClick={onBrowse}>浏览测试集</button>}
      <button type="button" className="unity-btn" disabled={disabled} onClick={() => void (async () => {
        try { const result = await choose({ multiple: true, title: "添加 Jasna 测试图片", filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff"] }] });
          if (result) onImages?.([...new Map([...queuePaths, ...(typeof result === "string" ? [result] : result)].map(path => [pathKey(path), path])).values()]);
        } catch (reason) { showAppNotice("选择图片失败：" + String(reason), "error"); }
      })()}>添加图片</button><span>{queuePaths.length} 张待处理</span>
      {loading && <span role="status">正在读取测试集…</span>}{error && <span className="jasna-task-output-error" role="alert">{error}</span>}
    </div>
    <div className="jasna-task-image-columns" ref={queueSplit.workspaceRef} style={{ gridTemplateColumns: `${queueSplit.width}px 6px minmax(0, 1fr)` }}>
      <ImageBrowser className="jasna-task-image-queue" listProps={{ "aria-label": "图片队列" }} onListKeyDown={navigateQueue}
        getListImage={target => { const item = queueSamples.find(sample => sample.sourcePath === target.closest<HTMLElement>("[data-source-path]")?.dataset.sourcePath); return item ? () => item.read(item.image, new AbortController().signal) : undefined; }}
        list={<><header><h4>图片队列 <small>{queuePaths.length} 张</small></h4><ImageListViewToggle value={queueLayout} onChange={setQueueLayout} />
          <ImageListToolbar><button className="unity-btn" type="button" disabled={disabled || !queueSelected.size} onClick={() => onImages?.(queuePaths.filter(path => !queueSelected.has(path)))}>移除所选</button>
            <button className="unity-btn" type="button" disabled={disabled || !queuePaths.length} onClick={() => onImages?.([])}>清空</button><ImageSelectionCount selected={queueSelected.size} /></ImageListToolbar></header>
          <ul ref={queueList} data-layout={queueLayout}>{queuePaths.map(path => {
            const sample = queueByPath.get(pathKey(path));
            const name = sample?.image.name || fileName(path);
            return <li key={path} data-source-path={path} data-image-name={name} data-active={active && pathKey(active.sourcePath!) === pathKey(path)}
              onContextMenu={event => { queuePath.current = path; menu.open(event, () => sample ? sample.read(sample.image, new AbortController().signal) : Promise.reject(new Error("图片尚未读取")), name); }}>
              <input type="checkbox" aria-label={"选择队列图片 " + name} checked={queueSelected.has(path)} onChange={event => { const checked = event.target.checked; setQueueSelected(previous => { const next = new Set(previous); if (checked) next.add(path); else next.delete(path); return next; }); }} />
              <button className="jasna-task-queue-image" type="button" aria-label={"查看 " + name} onClick={() => setActivePath(path)}>
                {queueLayout === "thumbnails" && sample && <QueueThumbnail sample={sample} />}<strong title={path}>{name}</strong>
                <span className="jasna-task-mask-status">{sample?sample.image.annotation.mosaic?.boxes?.length?`蒙版 ${sample.image.annotation.mosaic.boxes.length}`:"无蒙版":"读取中…"}</span>
              </button>
            </li>;
          })}</ul>{!queuePaths.length && <p className="hint">从右侧选中图片加入队列，或直接添加图片。</p>}</>} />
      <button {...queueSplit.dividerProps} className="jasna-task-image-divider" />
      <ImageBrowser className="jasna-task-image-browser" ref={split.workspaceRef}
        onKeyDown={event => { if (!browserOpen) navigate(event); }}
        style={{ gridTemplateColumns: browserOpen ? `minmax(0, ${split.width}px) 6px minmax(0, 1fr)` : "minmax(0, 1fr)" }}
        listProps={{ className: "training-dataset-image-list", "aria-label": "图片查看列表" }}
        divider={browserOpen && <button {...split.dividerProps} className="jasna-task-image-divider" />}
        getListImage={target => { const sample = browseSamples.find(sample => sample.image.id === target.closest<HTMLElement>("[data-image-id]")?.dataset.imageId); return sample ? () => sample.read(sample.image, new AbortController().signal) : undefined; }}
        onListKeyDown={navigate} onPreviewKeyDown={navigate}
        list={browserOpen ? <DatasetImageList compactFilter samples={browseSamples} shown={shown} total={visible.length} activeId={active?.image.id ?? ""} selected={selected} setSelected={setSelected}
          onActivate={activate} layout={layout} setLayout={setLayout} listRef={list} search={search} onSearch={value => { setSearch(value); setPage(0); }}
          filter={filter} onFilter={value => { setFilter(value); setPage(0); }} page={currentPage} pages={pages} onPage={setPage}
          busy={loading} adding={false} canAdd={!disabled && browseSamples.some(sample => selected.has(sample.image.id) && !queued.has(pathKey(sample.sourcePath!)))}
          onAdd={addSelected} onClose={() => { setBrowserOpen(false); onDataset?.(""); }} /> : null}>
        {active ? <TaskPicture key={active.sourcePath+":"+sourceRevision} sample={active} /> : <p className="hint jasna-task-picture-empty">选择图片查看原图。</p>}
      </ImageBrowser>
    </div>{menu.element}
  </section>;
}
