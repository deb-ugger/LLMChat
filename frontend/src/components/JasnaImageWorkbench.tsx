import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { open as choose } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { cancelJasna, jasnaOperation, jasnaCliFields, type JasnaConfig, type JasnaOptions, type JasnaResult } from "../jasna";
import { fileStat, readFileBytes } from "../localDocFile";
import { GameImageViewer, useImageBlobUrl } from "./GameImageViewer";
import { useImageContextMenu } from "./ImageContextMenu";
import { snapshotJasnaConfiguration, jasnaPreviewParameters } from "../jasnaHistory";
import { showAppNotice } from "./AppNotice";
import "./JasnaImageWorkbench.css";
import { validateJasnaPreprocess } from "../jasnaPreprocess";
import { validateJasnaDetection } from "../jasna";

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

const seedMax=jasnaCliFields.find(field=>field.flag==="--sd15-seed")!.max!;
const variantBounds=jasnaCliFields.find(field=>field.flag==="--sd15-variants")!;
function Arrow({next=false}:{next?:boolean}) { return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={next?"m9 6 6 6-6 6":"m15 6-6 6 6 6"}/></svg>; }
type Candidate = { input: string; seed: number; path: string; cacheKey: string; configuration:JasnaOptions; generationSeed:number; signature:string; seconds?:number; batchSize:number };
type PreviewBatch = { candidates:{seed:number;path:string;cacheKey:string}[]; log:string; generated:number };
export function JasnaImageWorkbench({ config, options, files, onClose, onRunningChange, onGenerated, onSaved, onDeleted }: {
  config: JasnaConfig; options: JasnaOptions; files: string[]; onClose: () => void; onRunningChange?: (running: boolean) => void;
  onGenerated?:(candidate:Candidate)=>void;
  onSaved?:(candidate:Candidate,path:string)=>void;
  onDeleted?:(candidate:Candidate)=>void;
}) {
  const [images, setImages] = useState([...new Set(files)]), [index, setIndex] = useState(0);
  const [seed, setSeed] = useState(String(options.seed)), [error, setError] = useState("");
  const [pageDraft,setPageDraft]=useState(files.length?"1":"0"),[pageError,setPageError]=useState("");
  const [variants,setVariants]=useState(String(options.cli?.["--sd15-variants"]??1)),[variantError,setVariantError]=useState("");
  const controlId=useId();
  const [candidates, setCandidates] = useState<Candidate[]>([]), [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false), [status, setStatus] = useState("");
  const [savedPaths, setSavedPaths] = useState<Record<string, string>>({});
  const task = useRef<{ id: string; cancelled: boolean } | undefined>(undefined);
  const input = images[index], currentCandidates = candidates.filter(item => item.input === input);
  const candidate = currentCandidates.find(item => item.cacheKey === selected) || currentCandidates.at(-1);
  useEffect(()=>{setPageDraft(String(images.length?index+1:0));setPageError("");},[index,images.length]);
  useEffect(() => { onRunningChange?.(busy);return () => onRunningChange?.(false); }, [busy, onRunningChange]);
  useEffect(() => () => { if (task.current) void cancelJasna(task.current.id).catch(console.error); }, []);
  function validateSeed() {
    if (!seed.trim()) { setError("请填写数字");return; }
    const number = Number(seed);
    if (!Number.isInteger(number)) { setError("请输入整数");return; }
    return Math.min(seedMax, Math.max(0, number));
  }
  function validateVariants() {
    if(!variants.trim()){setVariantError("请填写变体数量");return;}
    const value=Number(variants);
    if(!Number.isFinite(value)||!Number.isInteger(value)){setVariantError("请输入整数");return;}
    return Math.min(variantBounds.max!,Math.max(variantBounds.min!,value));
  }
  function selectImage(next:number) {
    if(!images.length)return;
    next=Math.min(images.length-1,Math.max(0,next));
    setPageDraft(String(next+1));setPageError("");
    if(next===index)return;
    const previous=candidates.filter(item=>item.input===images[next]).at(-1);
    setIndex(next);setSelected(previous?.cacheKey??"");
    if(previous){setSeed(String(previous.seed));setError("");}
  }
  function jumpImage() {
    if(!pageDraft.trim()){setPageError("请填写图片序号");return;}
    const value=Number(pageDraft);
    if(!Number.isFinite(value)||!Number.isInteger(value)){setPageError("请输入整数");return;}
    selectImage(value-1);
  }
  function randomSeed() {
    const count=validateVariants();if(count===undefined)return;
    const maximum=seedMax-count+1;
    setSeed(String(Math.floor(crypto.getRandomValues(new Uint32Array(1))[0]/4294967296*(maximum+1))));setError("");
  }
  async function addImages() {
    try {
      const paths = await choose({ multiple: true, filters: [{ name: "图片", extensions: ["png","jpg","jpeg","webp","bmp","tif","tiff"] }] });
      if (paths) setImages(previous => [...new Set([...previous, ...(typeof paths === "string" ? [paths] : paths)])]);
    } catch (error) { showAppNotice(String(error), "error"); }
  }
  async function generate(change = 0) {
    if (task.current || !input) return;
    const preprocessing=options.detectionMode&&options.detectionMode!=='off'?validateJasnaDetection(options):validateJasnaPreprocess(options.preprocess);
    if(preprocessing){showAppNotice(preprocessing.message,"error");return;}
    if(!pageDraft.trim()){setPageError("请填写图片序号");return;}
    const value = validateSeed(),count=validateVariants();if (value === undefined || count===undefined) return;
    const number = Math.min(seedMax, Math.max(0, value + change));setSeed(String(number));setVariants(String(count));setError("");setVariantError("");
    if(number+count-1>seedMax){setError("生成这些变体时，起始种子不能超过 "+(seedMax-count+1));return;}
    const current = { id: crypto.randomUUID(), cancelled: false };task.current = current;setBusy(true);setStatus("正在检查已有候选…");
    try {
      const [sourceStat,programStat]=await Promise.all([fileStat(input),fileStat(config.executable)]);
      if(current.cancelled)return;
      const plans=Array.from({length:count},(_,offset)=>{
        const configuration=snapshotJasnaConfiguration({...options,seed:number+offset,cli:{...options.cli,"--sd15-seed":String(number+offset),"--sd15-variants":String(count)}},input);
        return {configuration,signature:JSON.stringify([input,sourceStat,programStat,config.executable,jasnaPreviewParameters(configuration)])};
      });
      const existing=plans.map(plan=>candidates.find(candidate=>candidate.signature===plan.signature));
      if(existing.every((candidate):candidate is Candidate=>!!candidate)) {
        const files=await Promise.allSettled(existing.map(candidate=>fileStat(candidate.path)));
        if(current.cancelled)return;
        if(files.every(result=>result.status==="fulfilled")) {
          setSelected(existing[0].cacheKey);setStatus("候选已存在，未重复生成");showAppNotice("已有 "+count+" 个相同配置的候选，未重复生成");return;
        }
      }
      setStatus("正在生成候选…");
      const started = performance.now();
      const result = await jasnaOperation<PreviewBatch>(config, "image-preview-batch", { ...options, input, seed: number,
        cli:{...options.cli,"--sd15-seed":String(number),"--sd15-variants":String(count)},promptId: current.id }, setStatus);
      if (!current.cancelled) {
        if(!result.candidates.length)throw new Error("官方程序没有返回候选结果");
        const seconds = result.generated > 0 ? (performance.now() - started) / 1000 : undefined;
        const items=result.candidates.map(item=>({...item,input,generationSeed:number,...plans[item.seed-number],seconds,batchSize:result.candidates.length}));
        for(const item of items)onGenerated?.(item);
        const keys=new Set(items.map(item=>item.cacheKey));
        setCandidates(previous => [...previous.filter(candidate => !keys.has(candidate.cacheKey)), ...items]);setSelected(items[0].cacheKey);
        if(result.generated===0){setStatus("候选已存在，未重复生成");showAppNotice("已有 "+count+" 个相同配置的候选，未重复生成");}
        else setStatus(result.generated<items.length?"已复用 "+(items.length-result.generated)+" 个候选，补齐 "+result.generated+" 个候选":items.length+" 个候选已就绪，选择后保存");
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

    <div className="jasna-workbench-toolbar">
      <button type="button" className="unity-btn" disabled={busy} onClick={() => void addImages()}>添加图片</button>
      <div className="jasna-workbench-control">
        <label htmlFor={controlId+"-page"}>图片</label>
        <div className="jasna-workbench-stepper jasna-workbench-page">
          <button type="button" className="unity-btn jasna-workbench-icon" aria-label="上一张" data-tooltip="上一张图片" disabled={busy || !images.length || index===0} onClick={()=>selectImage(index-1)}><Arrow/></button>
          <span className="jasna-workbench-position"><input id={controlId+"-page"} aria-label="图片序号" type="text" inputMode="numeric" value={pageDraft} disabled={busy || !images.length}
            aria-invalid={!!pageError} aria-describedby={pageError?controlId+"-page-error":undefined} data-tooltip="输入图片序号，按回车跳转"
            onChange={event=>{if(/^\d*$/.test(event.target.value)){setPageDraft(event.target.value);setPageError("");}}}
            onBlur={jumpImage} onKeyDown={event=>{if(event.key==="Enter"){event.preventDefault();jumpImage();}}}/><span>/ {images.length}</span></span>
          <button type="button" className="unity-btn jasna-workbench-icon" aria-label="下一张" data-tooltip="下一张图片" disabled={busy || !images.length || index>=images.length-1} onClick={()=>selectImage(index+1)}><Arrow next/></button>
        </div>
        {pageError&&<small id={controlId+"-page-error"} className="jasna-field-error" role="alert">{pageError}</small>}
      </div>
      <div className="jasna-workbench-control">
        <label htmlFor={controlId+"-seed"}>种子</label>
        <div className="jasna-workbench-stepper jasna-workbench-seed">
          <button type="button" className="unity-btn jasna-workbench-icon" aria-label="上一个种子" data-tooltip="使用上一个种子生成候选" disabled={busy || !input || !seed.trim() || Number(seed)<=0} onClick={()=>void generate(-1)}><Arrow/></button>
          <input id={controlId+"-seed"} aria-label="交互图片种子" type="text" inputMode="numeric" value={seed} disabled={busy} aria-invalid={!!error}
            aria-describedby={error?controlId+"-seed-error":undefined} data-tooltip={"种子范围：0–"+seedMax+"。按回车生成候选。"}
            onChange={event=>{if(/^\d*$/.test(event.target.value)){setSeed(event.target.value);setError("");}}}
            onBlur={()=>{const value=validateSeed();if(value!==undefined)setSeed(String(value));}}
            onKeyDown={event=>{if(event.key==="Enter"){event.preventDefault();void generate();}}}/>
          <button type="button" className="unity-btn jasna-workbench-icon" aria-label="下一个种子" data-tooltip="使用下一个种子生成候选"
            disabled={busy || !input || !seed.trim() || Number(seed)>=seedMax-(Number(variants)||1)+1} onClick={()=>void generate(1)}><Arrow next/></button>
          <button type="button" className="unity-btn jasna-workbench-icon" aria-label="随机种子" data-tooltip="随机设置起始种子；点击生成候选或按回车开始" disabled={busy} onClick={randomSeed}>↻</button>
        </div>
        {error&&<small id={controlId+"-seed-error"} className="jasna-field-error" role="alert">{error}</small>}
      </div>
      <div className="jasna-workbench-control jasna-workbench-variants">
        <label htmlFor={controlId+"-variants"}>变体数量</label>
        <input id={controlId+"-variants"} aria-label="交互变体数量" type="text" inputMode="numeric" value={variants} disabled={busy} aria-invalid={!!variantError}
          aria-describedby={variantError?controlId+"-variants-error":undefined} data-tooltip="每次生成 1–8 个候选，连续使用起始种子及后续种子。"
          onChange={event=>{if(/^\d*$/.test(event.target.value)){setVariants(event.target.value);setVariantError("");}}}
          onBlur={()=>{const value=validateVariants();if(value!==undefined)setVariants(String(value));}}/>
        {variantError&&<small id={controlId+"-variants-error"} className="jasna-field-error" role="alert">{variantError}</small>}
      </div>
      <button type="button" className="unity-btn unity-btn-primary" disabled={busy || !input} onClick={()=>void generate()}>生成候选</button>
      {busy&&task.current&&<button type="button" className="unity-btn" onClick={()=>void stop()}>停止生成</button>}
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
