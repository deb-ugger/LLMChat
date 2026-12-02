import { StatusBadge } from "./StatusBadge";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { open as choosePath } from "@tauri-apps/plugin-dialog";
import { fileStat, readFileBytes } from "../localDocFile";
import { useDatasetListSplit } from "../hooks/useDatasetListSplit";
import { FeatureIcon } from "./FeatureIcon";
import { ImageBrowser, routeImageBrowserKey, useImageListLayout } from "./ImageBrowser";
import { PythonEnvironmentSelect } from "./PythonEnvironmentSelect";
import type { AnnotatedImage } from "../benchmark/imageSampleSet";
import { openTrainingDataset, readDatasetCatalog, type TrainingDataset } from "../benchmark/trainingDatasets";
import { cancelScheme, inspectScheme, isExternalScheme, mergeSchemeEnvironments, readSchemeEnvironments, runScheme, runJasnaSchemeBatch, clearJasnaSchemeCache, saveSchemeEnvironments,
  schemeChoices, type SchemeEnvironment, type SchemeEnvironments, type SchemeId } from "../benchmark/schemeTests";
import { schemeResultBalancedRows } from "../benchmark/schemeResultLayout";
import { readSchemeTestSession, saveSchemeTestSession, type SchemeTestSession, type SchemeTestResult, type SchemeMaskHistory, type SchemeQueuedImage, type SchemeImageFilter } from "../benchmark/schemeTestSession";
import { SchemeImageQueue } from "./SchemeImageQueue";
import { DatasetImageList, DatasetSourceSelect, datasetBrowseSamples, localUploadSource, openDatasetSourcePicker } from "./DatasetImagePicker";
import { registerAppCloseGuard } from "../appClose";
import { mosaicDefaultSteps, type MosaicBox } from "../gameMosaic";
import { sha256Hex } from "../fileFingerprint";
import { TrainingDatasetImage, type DatasetMask } from "./TrainingDatasetImage";
import { GameImageViewer, useImageBlobUrl } from "./GameImageViewer";
import { showAppNotice } from "./AppNotice";
import { useImageContextMenu } from "./ImageContextMenu";
import { ImageCanvasMinimap, ImageCanvasViewport, useImageCanvasScroll } from "./ImageCanvas";
import "../styles/trainingDatasets.css";
import "../styles/schemeTests.css";
import { defaultJasnaOptions, loadJasnaConfig, saveJasnaConfig, inspectJasna, type JasnaOptions, type JasnaConfig } from "../jasna";
import { useJasnaSchemeHost, openJasnaSchemeConfiguration } from "../jasnaSchemeConfiguration";

type Sample = { image: AnnotatedImage; read: TrainingDataset["data"]["read"]; sourcePath?: string };
type UploadSample = Sample & { blob: Blob };
type Result = SchemeTestResult;
type MaskHistory = SchemeMaskHistory;
type InstalledEnvironments = { environments: SchemeEnvironments; pythons: string[]; globalPython?: string | null };
async function readInstalledEnvironments(): Promise<InstalledEnvironments> {
  if (!isTauri()) return { environments: {}, pythons: [] };
  const inventory = await invoke<{ environments: SchemeEnvironments; training?: { python?: string }; globalPython?: string | null }>("run_style_redraw", {
    directory: "", image: "", steps: 1, regions: [], mode: "scheme-environments", profile: {}, progress: new Channel<string>(),
  });
  const paths = [...new Set([...Object.values(inventory.environments).map(environment => environment?.python), inventory.training?.python].filter((path): path is string => !!path))];
  const checked = await Promise.all(paths.map(async path => { try { await fileStat(path); return path; } catch { return undefined; } }));
  return { environments: inventory.environments, pythons: checked.filter((path): path is string => !!path), globalPython: inventory.globalPython };
}
const initialMasks = (sample: Sample): DatasetMask[] => (sample.image.annotation.mosaic?.boxes ?? []).map(box => ({ box: [...box] as MosaicBox, part: "" }));
const archiveSafe = (name: string) => name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim() || "image";
const imageStem = (name: string) => name.replace(/\.[^.]+$/, "") || name;
function uniqueArchiveName(name: string, used: Set<string>) {
  let candidate = name, suffix = 2;
  while (used.has(candidate.toLowerCase())) candidate = name + "-" + suffix++;
  used.add(candidate.toLowerCase());
  return candidate;
}

function SchemeInspectionBadge({ value }: { value?: string }) {
  const detail = value || "待检查";
  const ready = detail === "ComfyUI 接口就绪" || detail === "文件就绪" || detail === "官方程序与授权就绪";
  const pending = detail === "检查中…";
  const label = ready ? "就绪" : pending || detail === "待检查" ? detail : "未就绪";
  return <StatusBadge className="scheme-test-scheme-badge" data-tone={ready ? "ok" : pending ? "muted" : "warn"}
    tone={ready ? "success" : pending || detail === "待检查" ? "neutral" : "warning"}
    role="status" title={detail} aria-label={detail}>{label}</StatusBadge>;
}

function OriginalCompareTile({ name, editor }: { name: string; editor: ReactNode }) {
  return <article className="scheme-result scheme-result-original">
    <div className="scheme-result-title"><strong>原图</strong><span title={name}>{name}</span></div>
    <div className="scheme-result-media scheme-result-editor">{editor}</div>
  </article>;
}

function ResultPicture({ result, onView, onMasks, onDelete }: { result: Result; onView: () => void; onMasks: () => void; onDelete: () => void }) {
  const url = useImageBlobUrl(result.blob);
  const label = (schemeChoices.find(item => item.id === result.engine)?.label ?? result.engine)+(result.detectionOnly?" · 仅检测":"");
  const context = useImageContextMenu({ fileActions: !!result.blob, extraItems: close => <>
    {result.blob && <button type="button" role="menuitem" onClick={() => { close(); onView(); }}>对比原图</button>}
    {result.detected && <button type="button" role="menuitem" onClick={() => { close(); onMasks(); }}>使用检测蒙版 · {result.detected.length}</button>}
    <button type="button" role="menuitem" onClick={() => { close(); onDelete(); }}>删除</button>
  </> });
  return <article className={"scheme-result" + (result.error ? " is-error" : "")}
    onContextMenuCapture={event => context.open(event, async () => result.blob!, imageStem(result.image.name) + "-" + result.engine + ".png")}>
    <div className="scheme-result-title"><strong title={label}>{label}</strong><span>{result.cached ? "复用缓存" : result.seconds === undefined ? "耗时未记录" :
      (result.timingScope === "batch" ? "本批耗时 " : "") + (result.seconds < .1 ? "<0.1" : result.seconds.toFixed(1)) + " 秒"} · 种子 {result.seed}</span></div>
    {result.error ? <div className="scheme-result-media"><p className="game-mosaic-error" role="alert">{result.error}</p></div>
      : <div className="scheme-result-media"><ResultCanvas result={result} url={url} label={label} /></div>}
    {context.element}
  </article>;
}

function ResultCanvas({ result, url, label }: { result: Result; url: string; label: string }) {
  const { viewport, bitmap, zoom, changeZoom, canvasPadding, minimap, panToImagePoint, syncCanvasScroll, onWheelZoom,
    panning, startPan, movePan, endPan } = useImageCanvasScroll({ width: result.image.width, height: result.image.height, src: url });
  return <div className="scheme-result-canvas training-dataset-canvas-frame">
    <ImageCanvasViewport ref={viewport} tabIndex={0} className={"training-dataset-canvas is-pan-ready" + (panning ? " is-panning" : "")}
      aria-label={label + " 结果画布"} data-image-name={result.image.name} onWheelZoom={onWheelZoom} onScroll={syncCanvasScroll}
      onPointerDown={event => {
        if (event.button === 0 || event.button === 1) startPan(event);
      }} onPointerMove={movePan} onPointerUp={endPan} onPointerCancel={endPan} onLostPointerCapture={endPan}>
      <div className="image-canvas-scroll-track" style={{ paddingInline: canvasPadding.padX, paddingBlock: canvasPadding.padY }}>
        <div ref={bitmap} className="training-dataset-canvas-image image-canvas-stage" style={{ width: result.image.width * zoom, height: result.image.height * zoom }}>
          {url ? <img src={url} alt={label + " 测试结果"} draggable={false} /> : <span>正在读取图片…</span>}
        </div>
      </div>
    </ImageCanvasViewport>
    <button type="button" className="training-dataset-meta-chip training-dataset-zoom-chip scheme-result-scale" data-tooltip="滚轮缩放；双击恢复 100%"
      onDoubleClick={() => changeZoom(1)}>{Math.round(zoom * 100)}%</button>
    {minimap && <ImageCanvasMinimap map={minimap} onNavigate={panToImagePoint} />}
  </div>;
}

type CompareTile = { kind: "original" } | { kind: "result"; result: Result };

function SchemeTestResults({ items, originalUrl, source, imageName, originalEditor, maxPerRow, onView, onMasks, onDelete }: {
  items: Result[]; originalUrl?: string; source?: Blob; imageName: string; originalEditor: ReactNode; maxPerRow: number;
  onView: (result: Result) => void; onMasks: (result: Result) => void; onDelete: (result: Result) => void;
}) {
  const tiles = useMemo<CompareTile[]>(() => {
    const next: CompareTile[] = originalUrl && source ? [{ kind: "original" }] : [];
    return next.concat(items.map(result => ({ kind: "result", result })));
  }, [items, originalUrl, source]);
  const grid = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(maxPerRow);
  useLayoutEffect(() => {
    const element = grid.current;
    if (!element) return;
    const resize = () => {
      const gap = parseFloat(getComputedStyle(element).columnGap) || 0;
      setColumns(Math.max(1, Math.min(maxPerRow, Math.floor((element.clientWidth + gap) / (180 + gap)))));
    };
    const observer = new ResizeObserver(resize); observer.observe(element); resize();
    return () => observer.disconnect();
  }, [maxPerRow]);
  const rows = useMemo(() => schemeResultBalancedRows(tiles.length, columns), [tiles.length, columns]);
  let offset = 0;
  return <div ref={grid} className="scheme-test-results" role="region" aria-label="原图与方案结果对比">
    {rows.map((cols, row) => {
      const slice = tiles.slice(offset, offset + cols);
      offset += cols;
      return <div key={row} className="scheme-test-results-row" style={{ "--scheme-result-cols": cols } as CSSProperties}>
        {slice.map(tile => tile.kind === "original"
          ? <OriginalCompareTile key="original" name={imageName} editor={originalEditor} />
          : <ResultPicture key={tile.result.id} result={tile.result}
              onView={() => onView(tile.result)} onMasks={() => onMasks(tile.result)} onDelete={() => onDelete(tile.result)} />)}
      </div>;
    })}
  </div>;
}

export function SchemeTestPage() {
  const [session, setSession] = useState<SchemeTestSession | null>();
  const [error, setError] = useState(""), [retry, setRetry] = useState(0);
  useEffect(() => {
    let live = true;
    void readSchemeTestSession().then(value => { if (live) setSession(value); })
      .catch(error => { if (live) setError(String(error)); });
    return () => { live = false; };
  }, [retry]);
  if (error) return <section className="scheme-test-page"><p role="alert">恢复方案测试状态失败：{error}</p>
    <button type="button" className="unity-btn" onClick={() => { setError(""); setRetry(value => value + 1); }}>重试</button></section>;
  if (session === undefined) return <p className="hint" role="status">正在恢复方案测试…</p>;
  return <SchemeTestWorkspace initial={session} />;
}

function SchemeTestWorkspace({ initial }: { initial: SchemeTestSession | null }) {
  const id = useId();
  const initialBrowserOpen = initial?.browserOpen !== false && (!!initial?.path || !!initial?.uploads.length);
  const [catalog, setCatalog] = useState(readDatasetCatalog);
  const [path, setPath] = useState(initialBrowserOpen ? initial?.path ?? "" : "");
  const [dataset, setDataset] = useState<TrainingDataset>();
  const [loading, setLoading] = useState(initialBrowserOpen && !!initial?.path);
  const [uploads, setUploads] = useState<UploadSample[]>(() => (initial?.uploads ?? []).map(value => ({ ...value, read: async () => value.blob })));
  const [queue, setQueue] = useState<SchemeQueuedImage[]>(initial?.queue ?? []);
  const [queueSelected, setQueueSelected] = useState(() => new Set(initial?.queueSelected ?? []));
  const [browserOpen, setBrowserOpen] = useState(initialBrowserOpen);
  const [imageFilter, setImageFilter] = useState<SchemeImageFilter>(initial?.imageFilter ?? "all");
  const [adding, setAdding] = useState(false), [runningId, setRunningId] = useState("");
  const [activeId, setActiveId] = useState(initial?.activeId ?? "");
  const [selected, setSelected] = useState(() => new Set(initialBrowserOpen ? initial?.selected ?? [] : []));
  const [engines, setEngines] = useState(() => new Set<SchemeId>(initial?.engines.filter(engine => schemeChoices.some(choice => choice.id === engine)) ?? ["illustrious-line-refine"]));
  const [environments, setEnvironments] = useState<SchemeEnvironments>(readSchemeEnvironments);
  const [detectedPythons, setDetectedPythons] = useState<string[]>([]);
  const [globalPython, setGlobalPython] = useState<string | null>();
  const installationScan = useRef<Promise<InstalledEnvironments> | undefined>(undefined);
  const [inspection, setInspection] = useState<Record<string, string>>({});
  const [expandedEnvironments, setExpandedEnvironments] = useState(() => new Set<SchemeId>(initial?.expandedEnvironments ??
    schemeChoices.filter(choice => isExternalScheme(choice.id) && engines.has(choice.id) && !initial?.collapsedEnvironments?.includes(choice.id)).map(choice => choice.id)));
  const [checking, setChecking] = useState(false);
  const [history, setHistory] = useState<Record<string, MaskHistory>>(initial?.history ?? {});
  const [seed, setSeed] = useState(initial?.seed ?? 1);
  const [jasnaOptions,setJasnaOptions]=useState<JasnaOptions>(()=>structuredClone(initial?.jasnaOptions ?? defaultJasnaOptions));
  const [jasnaConfig,setJasnaConfig]=useState<JasnaConfig>();
  const [results, setResults] = useState<Result[]>(initial?.results ?? []);
  const [clearing, setClearing] = useState(false);
  const [viewer, setViewer] = useState<Result>();
  const [busy, setBusy] = useState(false), [status, setStatus] = useState(initial?.status ?? ""), [packing, setPacking] = useState(false);
  const [search, setSearch] = useState(initial?.search ?? ""), [page, setPage] = useState(initial?.page ?? 0);
  const [original, setOriginal] = useState<Blob>();
  const [maxPerRow, setMaxPerRow] = useState(() => {
    if (initial) return initial.maxPerRow;
    const value = Number(localStorage.getItem("llmchat-scheme-test-max-columns") ?? 5);
    return Number.isSafeInteger(value) && value > 0 ? value : 5;
  });
  const [controlsHidden, setControlsHidden] = useState(initial?.controlsHidden ?? false);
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
  const queueSplit = useDatasetListSplit(true, {
    storageKey: "llmchat-scheme-test-queue-width", defaultWidth: 240, minWidth: 200, reserveDetail: 540,
    dividerLabel: "调整图片队列宽度", resetTooltip: "拖动调整图片队列宽度；双击恢复240px；方向键调整，Home/End到边界",
  });
  const listSplit = useDatasetListSplit(browserOpen, {
    storageKey: "llmchat-scheme-test-list-width",
    defaultWidth: 260,
    minWidth: 200,
    reserveDetail: 300,
    dividerLabel: "调整图片列表宽度",
    resetTooltip: "拖动调整图片列表宽度；双击恢复260px；方向键调整，Home/End到边界",
  });
  const task = useRef<{ controller: AbortController; job?: { id: string; engine: SchemeId } } | undefined>(undefined);
  const persistedStatus = busy ? "上次测试未完成" : status;
  const savedUploads=useMemo(()=>uploads.map(({image,blob,sourcePath})=>({image,blob,sourcePath})),[uploads]);
  const snapshot = useMemo<SchemeTestSession>(() => ({ path, activeId, selected: [...selected], engines: [...engines], seed, search, page,
    controlsHidden, maxPerRow, status: persistedStatus, history, results, expandedEnvironments: [...expandedEnvironments],
    uploads: savedUploads, jasnaOptions,
    queue, queueSelected: [...queueSelected], browserOpen, imageFilter,
  }), [path, activeId, selected, engines, seed, search, page, controlsHidden, maxPerRow, persistedStatus, history, results, savedUploads, expandedEnvironments,jasnaOptions,queue,queueSelected,browserOpen,imageFilter]);
  useJasnaSchemeHost({load:async()=>{
    const config=jasnaConfig ?? await loadJasnaConfig();setJasnaConfig(config);
    return {options:{...jasnaOptions,seed},config};
  },save:value=>{
    if(busy || checking || clearing)throw new Error("请等待当前测试或检查结束后再保存配置");
    setJasnaOptions(structuredClone(value.options));setSeed(value.options.seed);setJasnaConfig(value.config);saveJasnaConfig(value.config);
    setInspection(previous=>({...previous,jasna:"待检查"}));
  }});
  const latestSession = useRef(snapshot); latestSession.current = snapshot;
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void saveSchemeTestSession(snapshot).catch(error => showAppNotice("保存方案测试状态失败：" + String(error), "error"));
    }, 200);
    return () => window.clearTimeout(timer);
  }, [snapshot]);
  useEffect(() => {
    let live = true, unregister: (() => void) | undefined;
    void registerAppCloseGuard(async () => { await saveSchemeTestSession(latestSession.current); return true; })
      .then(remove => { if (live) unregister = remove; else remove(); })
      .catch(error => showAppNotice("注册方案测试保存流程失败：" + String(error), "error"));
    return () => { live = false; unregister?.();
      void saveSchemeTestSession(latestSession.current).catch(error=>showAppNotice("保存方案测试状态失败："+String(error),"error"));
    };
  }, []);
  function changeDataset(value: string) {
    const local = value === localUploadSource;
    setPath(local ? "" : value); setDataset(undefined); setSelected(new Set()); setPage(0); setBrowserOpen(local || !!value);
  }
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null), keyboardFocus = useRef<"list" | "canvas" | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void installations().then(value => { if (live) {
      setDetectedPythons(value.pythons);
      setGlobalPython(value.globalPython);
      setEnvironments(previous => { const next = mergeSchemeEnvironments(previous, value.environments); saveSchemeEnvironments(next); return next; });
    } }).catch(error => { if (live) setStatus("本地环境自动发现失败 · " + String(error)); });
    return () => { live = false; };
  }, []);
  function installations() {
    return installationScan.current ??= readInstalledEnvironments().finally(() => { installationScan.current = undefined; });
  }
  function refreshPythonChoices() {
    void installations().then(value => { setDetectedPythons(value.pythons); setGlobalPython(value.globalPython); }).catch(error => showAppNotice("检测 Python 程序失败：" + String(error), "error"));
  }
  function changeEnvironment(engine: keyof SchemeEnvironments, patch: Partial<SchemeEnvironment>) {
    setEnvironments(previous => {
      const next = { ...previous, [engine]: { project: "", python: "", weights: "", ...previous[engine], ...patch } };
      saveSchemeEnvironments(next); return next;
    });
    setInspection(previous => ({ ...previous, [engine]: "待检查" }));
  }
  async function browseEnvironment(engine: keyof SchemeEnvironments, field: "project" | "python") {
    const label = schemeChoices.find(choice => choice.id === engine)?.label ?? engine;
    try {
      const value = await choosePath(field === "project" ? { directory: true, multiple: false, title: "选择 " + label + " 源码目录", defaultPath: environments[engine]?.project || undefined }
        : { multiple: false, title: "选择 Python 程序", defaultPath: environments[engine]?.python || undefined, filters: [{ name: "Python 程序", extensions: ["exe"] }] });
      if (typeof value !== "string") return;
      if (field === "python") await fileStat(value);
      changeEnvironment(engine, { [field]: value });
    } catch (error) { showAppNotice("选择环境路径失败：" + String(error), "error"); }
  }
  useEffect(() => {
    const refresh = () => setCatalog(readDatasetCatalog());
    window.addEventListener("llmchat-training-datasets-changed", refresh); window.addEventListener("storage", refresh);
    return () => { window.removeEventListener("llmchat-training-datasets-changed", refresh); window.removeEventListener("storage", refresh); };
  }, []);
  useEffect(() => {
    let live = true;
    setDataset(undefined);
    if (!path) { setLoading(false); return; }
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
  const samples = useMemo<Sample[]>(() => [...(dataset ? datasetBrowseSamples(dataset) : []), ...uploads], [dataset, uploads]);
  const queuedSamples = useMemo<Sample[]>(() => queue.map(item => ({ ...item, read: async () => item.blob })), [queue]);
  const active = samples.find(sample => sample.image.id === activeId) ?? queuedSamples.find(sample => sample.image.id === activeId);
  useEffect(() => {
    const controller = new AbortController(); setOriginal(undefined);
    if (active) void active.read(active.image, controller.signal).then(blob => { if (!controller.signal.aborted) setOriginal(blob); })
      .catch(error => { if (!controller.signal.aborted) showAppNotice(String(error), "error"); });
    return () => controller.abort();
  }, [active]);
  const queuedIds = new Set(queue.map(item => item.image.id));
  const testedIds = useMemo(() => new Set(results.map(result => result.image.id)), [results]);
  const visible = samples.filter(sample => {
    if (!sample.image.name.toLowerCase().includes(search.toLowerCase())) return false;
    const hasMasks = !!(history[sample.image.id]?.masks ?? initialMasks(sample)).length;
    const tested = testedIds.has(sample.image.id);
    return imageFilter === "all" || imageFilter === "queued" && queuedIds.has(sample.image.id) || imageFilter === "unqueued" && !queuedIds.has(sample.image.id) ||
      imageFilter === "masks" && hasMasks || imageFilter === "no-masks" && !hasMasks || imageFilter === "tested" && tested || imageFilter === "untested" && !tested;
  });
  const pageCount = Math.max(1, Math.ceil(visible.length / 48));
  const currentPage = Math.min(page, pageCount - 1);
  const shown = visible.slice(currentPage * 48, (currentPage + 1) * 48);
  const allSelected = engines.size === schemeChoices.length;
  const pythonChoices = [...new Set([...detectedPythons, ...Object.values(environments).map(environment => environment?.python)].filter((path): path is string => !!path))];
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

  async function inspectEngines(scope: "internal" | "external") {
    if (busy || checking || clearing) return;
    const label = scope === "internal" ? "接口检测" : "环境检测";
    const choices = schemeChoices.filter(choice => engines.has(choice.id) && isExternalScheme(choice.id) === (scope === "external"));
    if (!choices.length) { showAppNotice("请先选择要检查的方案"); return; }
    setChecking(true); setStatus(label + "中：" + choices.length + " 个已选方案…");
    setInspection(previous => ({ ...previous, ...Object.fromEntries(choices.map(choice => [choice.id, "检查中…"])) }));
    let comfy: Promise<{ online: boolean }> | undefined;
    try {
      const outcomes: boolean[] = [];
      // Environment probes use the backend's exclusive redraw worker. Finish each before submitting the next.
      for (const choice of choices) {
        try {
          if (!isTauri()) throw new Error("接口检查需要桌面端");
          let detail: string, ready: boolean;
          if(choice.id === "jasna") {
            const config=jasnaConfig ?? await loadJasnaConfig();setJasnaConfig(config);
            const value=await inspectJasna(config);ready=value.ready;detail=ready?"官方程序与授权就绪":"缺少 "+value.missing.join("、");
          } else if (isExternalScheme(choice.id)) {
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
          outcomes.push(ready);
        } catch (error) {
          setInspection(previous => ({ ...previous, [choice.id]: error instanceof Error ? error.message : String(error) }));
          outcomes.push(false);
        }
      }
      const ready = outcomes.filter(Boolean).length;
      setStatus(label + "完成：" + ready + " 个通过，" + (choices.length - ready) + " 个待处理");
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
  async function upload(files: (File|string)[]) {
    setLoading(true);
    try {
      const additions: UploadSample[] = [];
      for (const source of files) {
        const file=typeof source === "string" ? new File([await readFileBytes(source)],source.split(/[/\\]/).at(-1)||"image.png") : source;
        const bitmap = await createImageBitmap(file);
        try {
          const hash = await sha256Hex(await file.arrayBuffer());
          const image: AnnotatedImage = { id: crypto.randomUUID(), file: file.name, container: "本地上传", objectId: "", kind: "Texture2D",
            name: file.name, width: bitmap.width, height: bitmap.height, sourceFile: file.name, sourceHash: hash,
            renderedFile: "", renderedHash: "", selected: true, ocrCompleted: false, completed: false, error: "", regions: [], annotation: {} };
          additions.push({ image, blob: file, read: async () => file, sourcePath: typeof source === "string" ? source : undefined });
        } finally { bitmap.close(); }
      }
      setUploads(previous => [...previous, ...additions]);
      setBrowserOpen(true); setImageFilter("all"); setPage(0);
      setSelected(previous => new Set([...previous, ...additions.map(sample => sample.image.id)]));
      if (additions.length) setActiveId(additions[0].image.id);
    } catch (error) { showAppNotice("读取图片失败 · " + String(error), "error"); }
    finally { setLoading(false); }
  }
  async function chooseUploads() {
    if (!isTauri()) { input.current?.click(); return; }
    try {
      const paths = await choosePath({ multiple: true, title: "选择测试图片", filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "bmp", "gif", "avif"] }] });
      if (!paths) return;
      const values = typeof paths === "string" ? [paths] : paths;
      setLoading(true);
      await upload(values);
    } catch (error) { showAppNotice("读取图片失败：" + String(error), "error"); }
    finally { setLoading(false); }
  }
  async function addToQueue() {
    if (adding || busy || clearing) return;
    const targets = samples.filter(sample => selected.has(sample.image.id) && !queuedIds.has(sample.image.id));
    if (!targets.length) { showAppNotice("所选图片已在任务队列中"); return; }
    setAdding(true);
    const additions: SchemeQueuedImage[] = [], failures: string[] = [];
    for (const sample of targets) {
      try { additions.push({ image: sample.image, sourcePath: sample.sourcePath, blob: await sample.read(sample.image, new AbortController().signal) }); }
      catch (error) { failures.push(sample.image.name + "：" + String(error)); }
    }
    setQueue(previous => [...previous, ...additions.filter(item => !previous.some(old => old.image.id === item.image.id))]);
    setQueueSelected(previous => new Set([...previous, ...additions.map(item => item.image.id)]));
    if (additions.length) setActiveId(additions[0].image.id);
    setAdding(false);
    showAppNotice("已加入 " + additions.length + " 张图片" + (failures.length ? "；" + failures.length + " 张读取失败：" + failures.join("；") : ""), failures.length ? "error" : "success");
  }
  async function clearResults(targets: Result[]) {
    if (!targets.length) return;
    const ids = new Set(targets.map(result => result.id));
    const retained = results.filter(result => !ids.has(result.id));
    if (targets.some(result => result.engine === "jasna")) {
      const config = jasnaConfig ?? await loadJasnaConfig();
      await clearJasnaSchemeCache(config, targets, retained);
    }
    setResults(previous => previous.filter(result => !ids.has(result.id)));
    setViewer(previous => previous && ids.has(previous.id) ? undefined : previous);
  }
  async function removeResult(result: Result) {
    if (busy || clearing) return;
    setClearing(true);
    try { await clearResults([result]); }
    catch (error) { showAppNotice("清理结果缓存失败，结果仍保留：" + String(error), "error"); }
    finally { setClearing(false); }
  }
  async function removeQueued(ids: Set<string>) {
    if (busy || clearing) return;
    setClearing(true);
    try {
      await clearResults(results.filter(result => ids.has(result.image.id)));
      const remaining = queue.filter(item => !ids.has(item.image.id));
      setQueue(remaining);
      setQueueSelected(previous => new Set([...previous].filter(id => !ids.has(id))));
      if (ids.has(activeId) && !samples.some(sample => sample.image.id === activeId)) setActiveId(remaining[0]?.image.id ?? "");
    } catch (error) { showAppNotice("清理结果缓存失败，图片仍保留在队列：" + String(error), "error"); }
    finally { setClearing(false); }
  }
  async function run(targets: Sample[]) {
    if (task.current) return;
    if (!targets.length || !engines.size) { showAppNotice("请选择图片和测试方案"); return; }
    const controller = new AbortController(); const current = { controller, job: undefined as { id: string; engine: SchemeId } | undefined };
    task.current = current; setBusy(true);
    try {
      for (const engine of engines) {
        controller.signal.throwIfAborted();
        if (engine === "jasna") {
          const batchId = crypto.randomUUID(); current.job = { id: batchId, engine };
          const jobs: { id: string; source: Blob; boxes: MosaicBox[] }[] = [];
          const pending = new Map<string, Omit<Result, "seconds">>();
          for (const sample of targets) {
            controller.signal.throwIfAborted();
            try {
              const source = await sample.read(sample.image, controller.signal);
              const boxes = (history[sample.image.id]?.masks ?? initialMasks(sample)).map(mask => mask.box);
              const base = { id: crypto.randomUUID(), image: sample.image, engine, seed, source, boxes,
                jasnaOptions: structuredClone({ ...jasnaOptions, seed }) };
              pending.set(base.id, base); jobs.push({ id: base.id, source, boxes });
            } catch (error) {
              controller.signal.throwIfAborted();
              showAppNotice(sample.image.name + "：" + String(error), "error");
            }
          }
          try {
            if (jobs.length) await runJasnaSchemeBatch({ config: jasnaConfig ?? await loadJasnaConfig(), options: jasnaOptions,
              jobs, seed, promptId: batchId, signal: controller.signal, progress: setStatus, onItem: event => {
                if (controller.signal.aborted) return;
                const base = pending.get(event.id);
                if (event.running && base) { setRunningId(base.image.id);setStatus(base.image.name + " · Jasna"); }
                if (event.result) {
                  if (base) {
                    pending.delete(event.id);
                    setResults(previous => [...previous, { ...base, ...event.result }]);
                  } else setResults(previous => previous.map(result => result.id === event.id ? { ...result, ...event.result } : result));
                }
              } });
          } catch (error) {
            if (!controller.signal.aborted) setResults(previous => [...previous, ...[...pending.values()].map(base => ({
              ...base, error: String(error),
            }))]);
          }
          controller.signal.throwIfAborted();
          continue;
        }
        for (const sample of targets) {
          controller.signal.throwIfAborted();
          setRunningId(sample.image.id);
          const source = await sample.read(sample.image, controller.signal);
          const boxes = (history[sample.image.id]?.masks ?? initialMasks(sample)).map(mask => mask.box);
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
      }
    } catch (error) { if (!controller.signal.aborted) showAppNotice(String(error), "error"); }
    finally { task.current = undefined; setBusy(false); setRunningId(""); setStatus(controller.signal.aborted ? "已停止" : "测试完成"); }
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
    await downloadArchive(targets, true);
  }
  async function downloadArchive(targets: Sample[], includeOriginal: boolean) {
    setPacking(true);
    try {
      const { default: JSZip } = await import("jszip");
      const zip = new JSZip();
      const folders = new Set<string>();
      let files = 0;
      for (const sample of targets) {
        const folder = zip.folder(uniqueArchiveName(archiveSafe(imageStem(sample.image.name)), folders))!;
        const names = new Set<string>();
        if (includeOriginal) {
          const originalBlob = await sample.read(sample.image, new AbortController().signal);
          const originalName = archiveSafe(sample.image.name);
          folder.file(/\./.test(originalName) ? originalName : originalName + ".png", originalBlob);
          files += 1;
        }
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
      showAppNotice("已下载 " + files + " 个文件（" + targets.length + " 张图" + (includeOriginal ? "，含原图与测试结果" : "的测试结果") + "）");
    } catch (error) { showAppNotice("打包下载失败 · " + String(error), "error"); }
    finally { setPacking(false); }
  }
  return <section className="scheme-test-page" aria-label="方案测试">
    <header className="scheme-test-sources" role="toolbar" aria-label="数据来源">
      <button type="button" className="chat-icon-button scheme-test-scheme-panel-toggle"
        aria-controls={id + "-scheme-controls"} aria-expanded={!controlsHidden}
        aria-label={controlsHidden ? "展开测试方案" : "收起测试方案"}
        data-tooltip={controlsHidden ? "展开测试方案" : "收起测试方案"}
        onClick={() => setControlsHidden(hidden => !hidden)}>
        <FeatureIcon feature={controlsHidden ? "scheme-panel-collapsed" : "chat-sidebar"} size={20} />
      </button>
      <div className="scheme-test-source-controls">
      <button type="button" className="chat-icon-button" aria-label={browserOpen ? "收起图片查看" : "打开图片查看"} aria-expanded={browserOpen} aria-controls={id + "-image-list"}
        data-tooltip={browserOpen ? "收起图片查看" : "打开图片查看"} disabled={!browserOpen && (busy || loading || adding)} onClick={event => {
          if (browserOpen) changeDataset(""); else openDatasetSourcePicker(event.currentTarget);
        }}><FeatureIcon feature="folder" size={19} /></button>
      <div className="scheme-test-source-field"><DatasetSourceSelect catalog={catalog} value={browserOpen && !path && uploads.length ? localUploadSource : path}
        uploadCount={uploads.length} disabled={busy || loading || adding} onChange={changeDataset} /></div>
      <button type="button" className="unity-btn" disabled={busy || loading || adding} onClick={() => void chooseUploads()}>上传图片</button>
      <input ref={input} type="file" accept="image/*" multiple hidden onChange={event => { void upload(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
      <span className="scheme-test-source-stat">{samples.length} 张 · 已选 {selected.size} 张 · 队列 {queue.length} 张</span>
      </div>
    </header>
    <div className={"scheme-test-layout" + (controlsHidden ? " is-controls-hidden" : "")}
      ref={controlsHidden ? undefined : schemeSplit.workspaceRef}>
      {!controlsHidden && <>
        <aside id={id + "-scheme-controls"} className="scheme-test-controls" style={{ "--scheme-test-controls-width": `${schemeSplit.width}px` } as CSSProperties}>
          <header className="scheme-test-controls-head">
            <h3>测试方案</h3>
            <label className="scheme-test-global-seed">种子<input aria-label="测试种子" type="text" inputMode="numeric" pattern="[0-9]+" maxLength={10} value={String(seed)} disabled={busy}
              title="整次测试共用的随机种子，用于复现结果；范围 0–4294967295，仅限整数。"
              data-tooltip="整次测试共用的随机种子，用于复现结果；范围 0–4294967295，仅限整数。"
              onChange={event => { if (/^\d*$/.test(event.target.value)) setSeed(Math.min(4294967295,Number(event.target.value))); }} /></label>
            <button type="button" className="unity-btn" disabled={busy || checking || clearing}
              onClick={() => setEngines(allSelected ? new Set() : new Set(schemeChoices.map(choice => choice.id)))}>
              {allSelected ? "取消全选" : "全选"}
            </button>
          </header>
          {([{ scope: "internal", title: "内置方案", action: "接口检测" }, { scope: "external", title: "外部方案", action: "环境检测" }] as const).map(group => {
            const external = group.scope === "external";
            const choices = schemeChoices.filter(choice => isExternalScheme(choice.id) === external);
            const selectedChoices = choices.filter(choice => engines.has(choice.id));
            return <section key={group.scope} className="scheme-test-scheme-section" aria-labelledby={id + "-" + group.scope}>
              <div className="scheme-test-scheme-section-head">
                <h4 id={id + "-" + group.scope}>{group.title}</h4>
                <button type="button" className="unity-btn" aria-busy={checking} disabled={busy || checking || clearing || !selectedChoices.length}
                  onClick={() => void inspectEngines(group.scope)}>{group.action}</button>
                <span className="scheme-test-scheme-count" aria-label={"已选 " + selectedChoices.length + " / " + choices.length}>
                  {selectedChoices.length} / {choices.length}
                </span>
                {!external && !!selectedChoices.length && <SchemeInspectionBadge value={inspection[selectedChoices[0].id]} />}
              </div>
              {!external && <p className="hint scheme-test-scheme-hint">共用 ComfyUI，使用工作流默认步数；轮廓重绘 {mosaicDefaultSteps['illustrious-line-refine']} 步。</p>}
              <div className="scheme-test-scheme-stack" role="group" aria-label={group.title}>
                {choices.map(choice => {
                  const checked = engines.has(choice.id);
                  const expanded = expandedEnvironments.has(choice.id);
                  const environment = external ? environments[choice.id as keyof SchemeEnvironments] : undefined;
                  return <div key={choice.id} className="scheme-test-scheme-item" data-scheme-id={choice.id}>
                    <div className="scheme-test-scheme-row" data-checked={checked}>
                      <label className="scheme-test-scheme-select">
                        <input type="checkbox" checked={checked} disabled={busy || checking || clearing} onChange={event => setEngines(previous => {
                          const next = new Set(previous);
                          if (event.target.checked) next.add(choice.id); else next.delete(choice.id);
                          return next;
                        })} />
                        <span className="scheme-test-scheme-text">
                          <strong>{choice.label}</strong>
                          {choice.description && <small>{choice.description}</small>}
                        </span>
                      </label>
                      {external && <div className="scheme-test-scheme-row-actions">
                        {checked && <SchemeInspectionBadge value={inspection[choice.id] || (choice.id==="jasna" ? jasnaConfig?.executable && jasnaConfig.python ? "待检查" : "未配置" : environment?.project && environment.python ? "待检查" : "未配置")} />}
                        {choice.id==="jasna" ? <button type="button" className="scheme-test-env-toggle" aria-label="配置 Jasna" data-tooltip="打开 Jasna 独立配置窗口" disabled={busy || checking || clearing} onClick={()=>void openJasnaSchemeConfiguration().catch(error=>showAppNotice(String(error),"error"))}><FeatureIcon feature="settings" size={17}/></button> : <button type="button" className="scheme-test-env-toggle" aria-expanded={expanded} aria-controls={id + "-env-" + choice.id}
                          aria-label={(expanded ? "收起 " : "展开 ") + choice.label + " 配置"} data-tooltip={expanded ? "收起配置" : "展开配置"}
                          onClick={() => setExpandedEnvironments(previous => {
                            const next = new Set(previous); if (expanded) next.delete(choice.id); else next.add(choice.id); return next;
                          })}>
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
                        </button>}
                      </div>}
                    </div>
                    {external && choice.id!=="jasna" && <div id={id + "-env-" + choice.id} className="scheme-test-scheme-env" hidden={!expanded} role="group" aria-label={choice.label + "环境"}>
                      {([['project','源码目录'],['python','Python 程序'],['weights','权重路径（Lada）']] as const)
                        .filter(([field]) => field !== "weights" || choice.id === "lada").map(([field,label]) => {
                          const controlId = id + "-env-" + choice.id + "-" + field;
                          const engine = choice.id as keyof SchemeEnvironments;
                          return <div key={field} className="scheme-test-env-field">
                            <label htmlFor={controlId}>{label}</label>
                            {field === "python" ? <PythonEnvironmentSelect id={controlId} className="scheme-test-python-select" aria-label="Python 程序"
                              value={environment?.python || ""} paths={pythonChoices} globalPython={globalPython} disabled={busy || checking || clearing}
                              onRefresh={refreshPythonChoices} onBrowse={() => void browseEnvironment(engine, "python")}
                              onChange={python => changeEnvironment(engine, { python })} /> : <div className={"scheme-test-path-control" + (field === "project" ? " has-browse" : "")}>
                              <input id={controlId} value={environment?.[field] || ""} title={environment?.[field] || ""} disabled={busy || checking || clearing}
                                onChange={event => changeEnvironment(engine, { [field]: event.target.value })} />
                              {field === "project" && <button type="button" className="scheme-test-path-browse" aria-label={"选择 " + choice.label + " 源码目录"}
                                data-tooltip="选择源码目录" disabled={busy || checking || clearing} onClick={() => void browseEnvironment(engine, "project")}>
                                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true"><path d="M3 7V4h7l2 3h9v13H3V7Zm0 3h18" /></svg>
                              </button>}
                            </div>}
                          </div>;
                        })}
                    </div>}
                  </div>;
                })}
              </div>
            </section>;
          })}
        </aside>
        <button {...schemeSplit.dividerProps} aria-controls={id + "-scheme-controls"} />
      </>}
      <div ref={queueSplit.workspaceRef} className="scheme-test-queue-workspace">
      <SchemeImageQueue items={queue} selected={queueSelected} setSelected={setQueueSelected} activeId={activeId} onActivate={setActiveId}
        onRemove={ids => void removeQueued(ids)} busy={busy || adding || clearing} runningId={runningId} results={results} style={{ "--scheme-test-queue-width": `${queueSplit.width}px` } as CSSProperties} />
      <button {...queueSplit.dividerProps} />
      <ImageBrowser ref={listSplit.workspaceRef} className="training-dataset-workspace scheme-test-browser"
        style={{ ["--training-dataset-list-width" as string]: `${listSplit.width}px` }}
        listProps={{ className: "training-dataset-image-list", id: id + "-image-list", role: "complementary", "aria-label": "测试图片列表" }}
        onListKeyDown={navigateSamples} onPreviewKeyDown={navigateSamples}
        onKeyDown={event => { if (!browserOpen) routeImageBrowserKey(event, key => {
          const offset = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1, PageUp: -48, PageDown: 48 }[key.key];
          if (offset === undefined || busy || !queue.length) return;
          key.preventDefault();
          const index = queue.findIndex(item => item.image.id === activeId);
          setActiveId(queue[Math.max(0, Math.min(queue.length - 1, index + offset))].image.id);
        }); }}
        getListImage={target => {
          const sample = samples.find(item => item.image.id === target.closest<HTMLElement>("[data-image-id]")?.dataset.imageId);
          return sample ? () => sample.read(sample.image, new AbortController().signal) : undefined;
        }}
        divider={browserOpen && <button {...listSplit.dividerProps} aria-controls={id + "-image-list"} />}
        list={browserOpen ? <DatasetImageList samples={samples} shown={shown} total={visible.length} activeId={activeId}
          selected={selected} setSelected={setSelected} onActivate={setActiveId} layout={layout} setLayout={setLayout} listRef={list}
          search={search} onSearch={value => { setSearch(value); setPage(0); }} filter={imageFilter}
          onFilter={value => { setImageFilter(value as SchemeImageFilter); setPage(0); }} page={currentPage} pages={pageCount} onPage={setPage}
          busy={busy || loading || packing || clearing} adding={adding} canAdd={samples.some(sample => selected.has(sample.image.id) && !queuedIds.has(sample.image.id))}
          onAdd={() => void addToQueue()} onClose={() => changeDataset("")} onDownload={() => void downloadSelected()} /> : null}>
        <div className="training-dataset-detail scheme-test-detail">
          <div className="scheme-test-actions" role="toolbar" aria-label="方案测试操作">
            <div className="scheme-test-actions-group">
              <button type="button" className="unity-btn unity-btn-primary" disabled={busy || checking || adding || clearing || !queuedIds.has(activeId)} data-tooltip="测试队列中当前查看的图片" onClick={() => { const sample = queuedSamples.find(sample => sample.image.id === activeId); if (sample) void run([sample]); }}>测试当前图</button>
              <button type="button" className="unity-btn" disabled={busy || checking || adding || clearing || !queueSelected.size} onClick={() => void run(queuedSamples.filter(sample => queueSelected.has(sample.image.id)))}>测试已选图片</button>
              <button type="button" className="unity-btn" disabled={busy || checking || adding || clearing || !queue.length} onClick={() => void run(queuedSamples)}>测试任务队列</button>
              <button type="button" className="unity-btn" disabled={packing || !active || !results.some(result => result.image.id === activeId && result.blob)}
                data-tooltip="打包下载当前图片的全部测试结果" onClick={() => active && void downloadArchive([active], false)}>下载全部结果</button>
              {busy && <button type="button" className="unity-btn" onClick={() => void stop()}>停止</button>}
            </div>
            <label className="scheme-test-column-limit">每行最多<input aria-label="每行最多图片数" type="number" min={1} step={1} value={maxPerRow}
              onChange={event => {
                const value = Number(event.target.value);
                if (Number.isSafeInteger(value) && value > 0) { setMaxPerRow(value); localStorage.setItem("llmchat-scheme-test-max-columns", String(value)); }
              }} />张</label>
            <p className="scheme-test-actions-status" role="status" data-tooltip={clearing ? "正在清理结果缓存…" : packing ? "正在打包下载…" : status}>{clearing ? "正在清理结果缓存…" : packing ? "正在打包下载…" : status}</p>
          </div>
          {active ? <>
            <div className="scheme-test-stage scheme-test-results-tray" data-game-image-preview-pane="">
              <SchemeTestResults items={results.filter(result => result.image.id === activeId)} originalUrl={originalUrl} source={original}
                imageName={active.image.name} maxPerRow={maxPerRow} originalEditor={<TrainingDatasetImage key={active.image.id} image={active.image} read={active.read} masks={masks}
                  editable busy={busy}
                  onChange={async next => updateMasks(active, next)} onUndo={() => undo()} canUndo={!!activeHistory?.past.length}
                  onRedo={() => undo(true)} canRedo={!!activeHistory?.future.length} onPreview={() => {}} />}
                onView={setViewer} onMasks={result => active && updateMasks(active, (result.detected ?? []).map(box => ({ box, part: "" })))}
                onDelete={result => void removeResult(result)} />
              {!originalUrl && <p className="hint">正在读取原图…</p>}
            </div>
          </> : <p className="hint training-dataset-gallery-empty">从左侧列表选择一张图片进行蒙版编辑与测试。</p>}
        </div>
      </ImageBrowser>
      </div>
    </div>
    {viewer?.blob && <GameImageViewer title={viewer.image.name} views={[
      { label: "原图", width: viewer.image.width, height: viewer.image.height, src: viewer.source },
      { label: schemeChoices.find(item => item.id === viewer.engine)?.label ?? viewer.engine, width: viewer.image.width, height: viewer.image.height, src: viewer.blob },
    ]} initialIndex={1} onClose={() => setViewer(undefined)} />}
  </section>;
}
