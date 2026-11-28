import { useEffect, useMemo, useRef, useState } from "react";
import type { AnnotatedImage } from "../benchmark/imageSampleSet";
import { openTrainingDataset, readDatasetCatalog, type TrainingDataset } from "../benchmark/trainingDatasets";
import { cancelScheme, discoverSchemeEnvironments, inspectScheme, isExternalScheme, mergeSchemeEnvironments, readSchemeEnvironments, runScheme, saveSchemeEnvironments,
  schemeChoices, type SchemeEnvironments, type SchemeId } from "../benchmark/schemeTests";
import { mosaicDefaultSteps, type MosaicBox } from "../gameMosaic";
import { sha256Hex } from "../fileFingerprint";
import { SamplePicture, TrainingDatasetImage, type DatasetMask } from "./TrainingDatasetImage";
import { GameImageViewer, useImageBlobUrl } from "./GameImageViewer";
import { showAppNotice } from "./AppNotice";
import "../styles/trainingDatasets.css";
import "../styles/schemeTests.css";

type Sample = { image: AnnotatedImage; read: TrainingDataset["data"]["read"] };
type Result = { id: string; image: AnnotatedImage; engine: SchemeId; seed: number; seconds: number;
  boxes: MosaicBox[]; source: Blob; blob?: Blob; detected?: MosaicBox[]; error?: string };
type MaskHistory = { masks: DatasetMask[]; past: DatasetMask[][]; future: DatasetMask[][] };
const initialMasks = (sample: Sample): DatasetMask[] => (sample.image.annotation.mosaic?.boxes ?? []).map(box => ({ box: [...box] as MosaicBox, part: "" }));

function ResultPicture({ result, onView, onMasks }: { result: Result; onView: () => void; onMasks: () => void }) {
  const url = useImageBlobUrl(result.blob);
  const label = schemeChoices.find(item => item.id === result.engine)!.label;
  function download() {
    if (!url) return;
    const anchor = document.createElement("a"); anchor.href = url;
    anchor.download = result.image.name.replace(/\.[^.]+$/, "") + "-" + result.engine + ".png"; anchor.click();
  }
  return <article className="scheme-result">
    <header><strong>{label}</strong><span>{result.seconds.toFixed(1)} 秒 · 种子 {result.seed}</span></header>
    {url && <button type="button" className="scheme-result-image" onClick={onView} aria-label={label + " 对比原图"}>
      <img src={url} alt={label + " 测试结果"} /></button>}
    {result.error && <p className="game-mosaic-error" role="alert">{result.error}</p>}
    {url && <footer><button type="button" className="unity-btn" onClick={onView}>对比原图</button>
      <button type="button" className="unity-btn" onClick={download}>下载结果</button>
      {result.detected && <button type="button" className="unity-btn" onClick={onMasks}>使用检测蒙版 · {result.detected.length}</button>}</footer>}
  </article>;
}

export function SchemeTestPage() {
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
  const [history, setHistory] = useState<Record<string, MaskHistory>>({});
  const [seed, setSeed] = useState(1);
  const [results, setResults] = useState<Result[]>([]);
  const [viewer, setViewer] = useState<Result>();
  const [busy, setBusy] = useState(false), [status, setStatus] = useState("");
  const [search, setSearch] = useState(""), [page, setPage] = useState(0);
  const [original, setOriginal] = useState<Blob>();
  const task = useRef<{ controller: AbortController; job?: { id: string; engine: SchemeId } } | undefined>(undefined);
  const input = useRef<HTMLInputElement>(null);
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
  const activeHistory = active && history[active.image.id];
  const masks = activeHistory?.masks ?? (active ? initialMasks(active) : []);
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
  return <section className="scheme-test-page" aria-label="方案测试">
    <div className="scheme-test-sources">
      <label>数据集<select aria-label="数据集" value={path} disabled={busy || loading} onChange={event => setPath(event.target.value)}>
        <option value="">选择已有数据集</option>{catalog.map(item => <option key={item.path} value={item.path}>{item.displayTitle || item.title} · {item.count} 张</option>)}</select></label>
      <button type="button" className="unity-btn" disabled={busy || loading} onClick={() => input.current?.click()}>上传图片</button>
      <input ref={input} type="file" accept="image/*" multiple hidden onChange={event => { void upload(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
      <span>{samples.length} 张 · 已选 {selected.size} 张</span>
    </div>
    <div className="scheme-test-layout">
      <aside className="scheme-test-controls">
        <h3>测试方案</h3>
        <div className="scheme-test-actions"><button type="button" className="unity-btn unity-btn-primary" disabled={busy || loading || !active} onClick={() => active && void run([active])}>测试当前图</button>
          <button type="button" className="unity-btn" disabled={busy || loading || !selected.size} onClick={() => void run(samples.filter(sample => selected.has(sample.image.id)))}>测试已选图片</button>
          {busy && <button type="button" className="unity-btn" onClick={() => void stop()}>停止</button>}</div>
        {status && <p role="status">{status}</p>}

        {schemeChoices.map(choice => {
          const external = isExternalScheme(choice.id), environment = external ? environments[choice.id as keyof SchemeEnvironments] : undefined;
          return <div className="scheme-test-engine" key={choice.id}>
            <label><input type="checkbox" checked={engines.has(choice.id)} disabled={busy} onChange={event => setEngines(previous => {
              const next = new Set(previous); if (event.target.checked) next.add(choice.id); else next.delete(choice.id); return next;
            })} />{choice.label}</label>{choice.description && <p className="hint">{choice.description}</p>}
            {external && <details><summary>运行环境 · {inspection[choice.id] || (environment?.python ? "待检查" : "未配置")}</summary>
              {([['project','源码目录'],['python','Python 程序'],['weights','权重路径（Lada）']] as const).filter(([field]) => field !== "weights" || choice.id === "lada").map(([field,label]) =>
                <label key={field}>{label}<input value={environment?.[field] || ""} disabled={busy} onChange={event => {
                  const next = { ...environments, [choice.id]: { project: "", python: "", weights: "", ...environment, [field]: event.target.value } };
                  setEnvironments(next); saveSchemeEnvironments(next); setInspection(previous => ({ ...previous, [choice.id]: "待检查" }));
                }} /></label>)}
              <button type="button" className="unity-btn" disabled={busy || !environment?.project || !environment.python} onClick={() => {
                if (!isExternalScheme(choice.id) || !environment) return;
                setInspection(previous => ({ ...previous, [choice.id]: "检查中…" }));
                void inspectScheme(choice.id, environment).then(value => setInspection(previous => ({ ...previous,
                  [choice.id]: value.ready ? "文件就绪" : "缺少 " + value.missing.join("、") })))
                  .catch(error => setInspection(previous => ({ ...previous, [choice.id]: String(error) })));
              }}>检查接口</button>
            </details>}
          </div>;
        })}
        <div className="scheme-test-parameters">
          <label>种子<input type="number" min={0} max={4294967295} value={seed} disabled={busy} onChange={event => setSeed(Math.max(0,Math.min(4294967295,Math.trunc(Number(event.target.value)))))} /></label>
          <span className="hint">ComfyUI 使用各工作流的默认步数，轮廓重绘 {mosaicDefaultSteps['illustrious-line-refine']} 步。</span>
        </div>
      </aside>
      <div className="scheme-test-workspace">
        <div className="scheme-test-gallery">
          <header><input aria-label="查找测试图片" placeholder="查找图片" value={search} onChange={event => { setSearch(event.target.value); setPage(0); }} />
            <button type="button" className="unity-btn" disabled={busy} onClick={() => setSelected(previous => new Set([...previous, ...shown.map(sample => sample.image.id)]))}>选中本页</button>
            <button type="button" className="unity-btn" disabled={busy} onClick={() => setSelected(new Set())}>取消选择</button>
            <button type="button" className="unity-btn" disabled={!currentPage} onClick={() => setPage(currentPage-1)}>上一页</button><span>{currentPage+1} / {pageCount}</span>
            <button type="button" className="unity-btn" disabled={currentPage+1>=pageCount} onClick={() => setPage(currentPage+1)}>下一页</button></header>
          <div className="scheme-test-thumbnails">{shown.map(sample => <div key={sample.image.id} data-active={activeId === sample.image.id}>
            <button type="button" disabled={busy} onClick={() => setActiveId(sample.image.id)}><SamplePicture image={sample.image} read={sample.read} /></button>
            <label><input type="checkbox" checked={selected.has(sample.image.id)} disabled={busy} onChange={event => setSelected(previous => {
              const next = new Set(previous); if (event.target.checked) next.add(sample.image.id); else next.delete(sample.image.id); return next;
            })} />{sample.image.name}</label></div>)}</div>
          {!samples.length && <p className="hint">选择数据集，或上传要比较方案的图片。</p>}
        </div>
        {active && <><TrainingDatasetImage key={active.image.id} image={active.image} read={active.read} masks={masks}
          editable busy={busy} status={`${active.image.name} · ${active.image.width} × ${active.image.height}`}
          onChange={async next => updateMasks(active, next)} onUndo={() => undo()} canUndo={!!activeHistory?.past.length}
          onRedo={() => undo(true)} canRedo={!!activeHistory?.future.length} onPreview={() => {}} onContextMenu={event => event.preventDefault()} />
          <p className="hint">测试蒙版仅用于本页。修复候选按测试蒙版回贴，并保留原图透明通道。</p>
          <div className="scheme-test-results">{results.filter(result => result.image.id === activeId).map(result => <ResultPicture key={result.id} result={result}
            onView={() => setViewer(result)} onMasks={() => updateMasks(active, (result.detected ?? []).map(box => ({ box, part: "" })))} />)}</div>
          {original && !results.some(result => result.image.id === activeId) && <p className="hint">添加或确认蒙版后运行，结果在这里并排显示。</p>}
        </>}
      </div>
    </div>
    {viewer?.blob && <GameImageViewer title={viewer.image.name} views={[
      { label: "原图", width: viewer.image.width, height: viewer.image.height, src: viewer.source },
      { label: schemeChoices.find(item => item.id === viewer.engine)!.label, width: viewer.image.width, height: viewer.image.height, src: viewer.blob },
    ]} initialIndex={1} onClose={() => setViewer(undefined)} />}
  </section>;
}
