import { ImageListPagination, ImageListSearch, ImageListToolbar } from "./ImageListToolbar";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import type { GameBenchmarkReviewSetup } from "../gameAuxWindows";
import type { BenchmarkConfig } from "../gameTextBenchmark";
import { gameDuration } from "../gameModelPerformance";
import { jasnaRepairSummary } from "../jasna";
import { readImageBenchmarkDetails, type ImageBenchmarkInput } from "../benchmark/imageBenchmarkHistory";
import { buildJasnaImageComparisons, type JasnaComparisonArchive, type JasnaComparisonResult } from "../benchmark/jasnaImageComparisons";
import { latestJasnaRuns } from "../benchmark/jasnaRunHistory";
import { compareJasnaPixels, createJasnaRegionComparator, type JasnaPixelOutcome, type JasnaPixelRequest, type JasnaReferenceComparison } from "../benchmark/jasnaRegionPixels";
import { readFileBytes } from "../localDocFile";
import { useDatasetListSplit } from "../hooks/useDatasetListSplit";
import { ImageBrowser } from "./ImageBrowser";
import { ImageCanvasMinimap, ImageCanvasViewport, useImageCanvasScroll } from "./ImageCanvas";
import { JasnaConfigurationPanel } from "./JasnaConfigurationPanel";
import type { JasnaTab } from "../jasnaLayout";
import type { JasnaView } from "../jasna";
import { showAppNotice } from "./AppNotice";
import { JasnaMaskOverlay } from "./JasnaMaskOverlay";
import { jasnaComparisonLayout } from "./jasnaComparisonLayout";
import { detectionSummary, isDetectionPreview, buildJasnaOverview, recordedJasnaChanges } from "../benchmark/jasnaOverview";
import { JasnaResultOverview } from "./JasnaResultOverview";
import "./jasnaBenchmarkFields.css";
import "../styles/jasna.css";

const nameOf=(path:string)=>path.split(/[/\\]/).at(-1)||path;

function ReferenceComparison(request:JasnaPixelRequest) {
  const [measurement,setMeasurement]=useState<{name:string;values:JasnaReferenceComparison}>();
  const [busy,setBusy]=useState(false);
  async function selectReference() {
    setBusy(true);
    try {
      const path=await openDialog({title:"选择与输入像素对齐的干净参考图",multiple:false,
        filters:[{name:"图片",extensions:["png","jpg","jpeg","webp","bmp"]}]});
      if(typeof path!=="string")return;
      setMeasurement(undefined);
      const [outcome]=await compareJasnaPixels([{...request,reference:path}]);
      const values=outcome?.comparison?.reference;
      if(!values)throw Error(outcome?.error||"没有返回参考图对照结果");
      setMeasurement({name:nameOf(path),values});
    } catch(error) { showAppNotice(String(error),"error"); }
    finally { setBusy(false); }
  }
  const values=measurement?.values;
  return <details className="jasna-comparison-metrics-note"><summary>干净参考图对照</summary>
    <p>选择同一画面、尺寸相同且像素对齐的未打码图。</p>
    <button type="button" className="unity-btn" disabled={busy} onClick={()=>void selectReference()}>
      {busy?"正在对照…":measurement?"更换参考图":"选择参考图"}</button>
    {measurement&&values&&<><p>{measurement.name} · 蒙版合计 {values.maskedPixels} 像素 · 框外相对输入改动 {values.outsideChangedPixels} / {values.outsidePixels} 像素</p>
      <table className="jasna-region-table" aria-label="相对干净参考的误差">
        <thead><tr><th scope="col">RGB 平均绝对误差</th><th scope="col">样本数</th><th scope="col">输入</th><th scope="col">修复后</th></tr></thead>
        <tbody>{([["蒙版内像素",values.maskedRgb],["蒙版内相邻梯度",values.interiorGradient],["跨蒙版边界梯度",values.boundaryGradient]] as const)
          .map(([label,pair])=><tr key={label}><th scope="row">{label}</th><td>{pair.samples}</td>
            <td>{pair.input?.toFixed(3)??"—"}</td><td>{pair.output?.toFixed(3)??"—"}</td></tr>)}</tbody>
      </table>
      <p className="hint">误差越小越接近参考。梯度按水平、垂直相邻像素的 RGB 差计算，所有指标忽略透明度。</p></>}
  </details>;
}

function ComparisonPicture({title,path,sample,error,metadata,status,detection,showMasks,original=false,pixels,onParameters,onRevealMasks}:{
  title:string;path?:string;sample:ImageBenchmarkInput;error?:string;metadata?:string;status?:string;detection?:string;showMasks:boolean;original?:boolean;pixels?:JasnaPixelOutcome;onParameters?:()=>void;onRevealMasks:()=>void;
}) {
  const [picture,setPicture]=useState<{url:string;width:number;height:number}>(),[loadError,setLoadError]=useState("");
  const [selectedMask,setSelectedMask]=useState<number>();
  useEffect(()=>{
    let live=true,url="";
    setPicture(undefined);setLoadError("");setSelectedMask(undefined);
    if(path)void(async()=>{
      const blob=new Blob([await readFileBytes(path)]),bitmap=await createImageBitmap(blob);
      const {width,height}=bitmap;bitmap.close();
      if(!live)return;
      url=URL.createObjectURL(blob);setPicture({url,width,height});
    })().catch(error=>{if(live)setLoadError("图片读取失败："+String(error));});
    return()=>{live=false;if(url)URL.revokeObjectURL(url);};
  },[path]);
  const canvas=useImageCanvasScroll({width:picture?.width??sample.width,height:picture?.height??sample.height,src:picture?.url,fitMax:8,maxZoom:8,fitInsetX:16,fitInsetY:16,resetKey:path});
  return <article className="jasna-comparison-card" aria-label={title} data-kind={original?"original":"generated"}>
    <header><div><strong>{title}</strong>{detection&&<span className="hint">{detection}</span>}{status&&status!=="完成"&&<span className="jasna-result-state">{status}</span>}
      {!original&&!detection&&path&&!!sample.boxes?.length&&(pixels?.error||!pixels)&&<span className={"hint"+(pixels?.error?" jasna-region-error":"")} role={pixels?.error?"alert":"status"}>
        {pixels?.error?"蒙版对照失败："+pixels.error:"正在逐框比较…"}
      </span>}
    </div>
      {onParameters&&<button type="button" className="unity-btn" onClick={onParameters}>配置</button>}
    </header>
    <div className="image-canvas-viewer-frame">
    {!!sample.boxes?.length&&<nav className="jasna-comparison-masks" aria-label="蒙版定位" data-image-canvas-controls="">{sample.boxes.map((box,index)=>{
      const region=original?undefined:pixels?.comparison?.regions[index];
      return <button key={index} type="button" className="unity-btn" disabled={!picture} aria-pressed={selectedMask===index} data-unchanged={region&&!region.changed||undefined}
        data-tooltip={region&&!region.changed?"区域像素未变化，点击定位此蒙版":"定位蒙版 "+(index+1)}
        onClick={()=>{setSelectedMask(index);onRevealMasks();canvas.panToImagePoint((box[0]+box[2])/2/sample.width,(box[1]+box[3])/2/sample.height);}}>
        蒙版 {index+1}{region&&!region.changed?" · 未动":""}
      </button>;
    })}</nav>}
      <ImageCanvasViewport ref={canvas.viewport} tabIndex={0} data-game-image-preview-pane="" data-image-name={title}
        aria-label={title+"画布"} className={"jasna-result-canvas"+(canvas.panning?" is-panning":"")} onWheelZoom={canvas.onWheelZoom} onScroll={canvas.syncCanvasScroll}
        onPointerDown={event=>{if(event.button===0||event.button===1)canvas.startPan(event);}} onPointerMove={canvas.movePan}
        onPointerUp={canvas.endPan} onPointerCancel={canvas.endPan} onLostPointerCapture={canvas.endPan}>
        {picture?<div className="image-canvas-scroll-track" style={{paddingInline:canvas.canvasPadding.padX,paddingBlock:canvas.canvasPadding.padY}}>
          <div ref={canvas.bitmap} className="image-canvas-stage" style={{width:picture.width*canvas.zoom,height:picture.height*canvas.zoom}}>
            <img src={picture.url} alt={title} draggable={false}/>
            {showMasks&&sample.boxes&&<JasnaMaskOverlay boxes={sample.boxes} width={sample.width} height={sample.height} changed={original?undefined:pixels?.comparison?.regions.map(region=>region.changed)} selected={selectedMask}/>}
          </div></div>:<p role={loadError||error?"alert":"status"}>{loadError||error||(path?"正在读取图片…":"没有原图路径")}</p>}
      </ImageCanvasViewport>
      {canvas.minimap&&(canvas.minimap.view.width+.5<canvas.minimap.mapW||canvas.minimap.view.height+.5<canvas.minimap.mapH)&&<ImageCanvasMinimap map={canvas.minimap} onNavigate={canvas.panToImagePoint}/>}
    </div>
    <footer><div className="jasna-comparison-zoom"><button type="button" className="unity-btn" aria-label="缩小图片" disabled={!path} onClick={()=>canvas.changeZoom(canvas.zoom/1.2)}>−</button>
      <button type="button" className="unity-btn" aria-label="恢复原始比例" disabled={!path} onClick={()=>canvas.changeZoom(1)}>{Math.round(canvas.zoom*100)}%</button>
      <button type="button" className="unity-btn" aria-label="放大图片" disabled={!path} onClick={()=>canvas.changeZoom(canvas.zoom*1.2)}>+</button></div>
      {metadata&&<span className="jasna-comparison-metadata" data-tooltip="轮次与整轮耗时">{metadata}</span>}
      <button type="button" className="unity-btn" disabled={!path} onClick={()=>void api.revealPath(path!).catch(error=>showAppNotice(String(error),"error"))}>打开位置</button>
    </footer>
  </article>;
}

export function JasnaBenchmarkResultWindow({setup}:{setup:GameBenchmarkReviewSetup;onClose:()=>void}) {
  const [archives,setArchives]=useState<JasnaComparisonArchive[]>(),[loadError,setLoadError]=useState("");
  const [focused,setFocused]=useState<{imageId:string;result:JasnaComparisonResult}>();
  const [audited,setAudited]=useState<Map<string,JasnaPixelOutcome[]>>(()=>new Map());
  const [auditProgress,setAuditProgress]=useState({completed:0,total:0});
  const [selected,setSelected]=useState<string>(),[search,setSearch]=useState(""),[page,setPage]=useState(0),[showMasks,setShowMasks]=useState(true);
  const [columns,setColumns]=useState(0);
  const resultMode=selected===undefined?"overview":"compare";
  const [configuration,setConfiguration]=useState<JasnaComparisonResult>(),[view,setView]=useState<JasnaView>("expert"),[tab,setTab]=useState<JasnaTab>("图片");
  useEffect(()=>{
    let live=true;
    if(!setup.jasnaRuns?.length){setLoadError("缺少测试运行记录");return;}
    void Promise.all(latestJasnaRuns(setup.jasnaRuns).map(async run=>{
      try {return {run,details:await readImageBenchmarkDetails(setup.queueId,run.performance.taskId!)};}
      catch(error){return {run,error:"读取结果失败："+String(error)};}
    })).then(value=>{if(live)setArchives(value);});
    return()=>{live=false;};
  },[setup.queueId,setup.jasnaRuns]);
  const images=useMemo(()=>buildJasnaImageComparisons(archives??[]),[archives]);
  const filtered=useMemo(()=>images.filter(image=>nameOf(image.sample.file).toLowerCase().includes(search.toLowerCase())),[images,search]);
  const active=filtered.find(image=>image.id===selected)??filtered[0],activeIndex=filtered.findIndex(image=>image.id===active?.id);
  const compareRegions=useMemo(()=>createJasnaRegionComparator(),[setup.queueId]);
  const [pixelResults,setPixelResults]=useState<{image:typeof active;outcomes:JasnaPixelOutcome[]}>();
  const overview=useMemo(()=>buildJasnaOverview(archives??[],images,audited),[archives,images,audited]);
  useEffect(()=>{
    let live=true;
    setAudited(new Map());
    const pending=images.filter(image=>image.results.some(result=>!isDetectionPreview(result.outcome)&&result.path&&result.sample?.boxes?.length&&!recordedJasnaChanges(result)));
    setAuditProgress({completed:0,total:pending.length});
    void(async()=>{
      const batch=new Map<string,JasnaPixelOutcome[]>();
      for(const [index,image] of pending.entries()) {
        if(!live)break;
        const outcomes=await compareRegions(image);
        if(!live)break;
        batch.set(image.id,outcomes.filter(outcome=>image.results.some(result=>result.id===outcome.id&&!recordedJasnaChanges(result))));
        if(batch.size%12===0 || index+1===pending.length){
          setAudited(new Map(batch));
          setAuditProgress({completed:index+1,total:pending.length});
        }
      }
    })();
    return()=>{live=false;};
  },[images,compareRegions]);
  useEffect(()=>{
    if(!active||resultMode!=="compare")return;
    let live=true;
    void compareRegions(active).then(outcomes=>{if(live)setPixelResults({image:active,outcomes});});
    return()=>{live=false;};
  },[active,compareRegions,resultMode]);
  const activePixels=pixelResults&&pixelResults.image===active?pixelResults.outcomes:undefined;
  const grid=useRef<HTMLDivElement>(null),[gridSize,setGridSize]=useState({width:0,height:0});
  useLayoutEffect(()=>{
    const element=grid.current;if(!element)return;
    const measure=()=>{const width=Math.max(0,element.clientWidth-24),height=Math.max(0,element.clientHeight-24);setGridSize(previous=>previous.width===width&&previous.height===height?previous:{width,height});};
    measure();const observer=new ResizeObserver(measure);observer.observe(element);return()=>observer.disconnect();
  },[active?.id,!!configuration,resultMode]);
  const focusedResult=focused?.imageId===active?.id?focused?.result:undefined;
  const focusedCell=focusedResult?overview.rows.find(row=>row.image.id===active?.id)?.cells.find(cell=>cell.result.id===focusedResult.id):undefined;
  const displayedResults=focusedResult?[focusedResult]:active?.results??[];
  const seeds=new Set(displayedResults.flatMap(result=>result.seed===undefined?[]:[result.seed]));
  const commonSeed=seeds.size===1?[...seeds][0]:undefined;
  const layout=jasnaComparisonLayout(gridSize.width,gridSize.height,1+displayedResults.length,active?active.sample.width/active.sample.height:1,columns);
  const pages=Math.max(1,Math.ceil(filtered.length/48)),currentPage=Math.min(page,pages-1),shown=filtered.slice(currentPage*48,(currentPage+1)*48);
  const split=useDatasetListSplit(!!archives,{storageKey:"llmchat-jasna-result-list-width",defaultWidth:260,minWidth:180,reserveDetail:360,dividerLabel:"调整结果列表宽度",resetTooltip:"拖动调整结果列表宽度；双击恢复260px"});
  const config=configuration?.run.performance.benchmark?.config as BenchmarkConfig|undefined;
  const repair=configuration?.path?configuration.outcome?.repair:undefined;
  const variant=repair?.variants.find(item=>item.index===(configuration?.outcome?.outputs?.indexOf(configuration.path??"")??0));
  const phaseTimings=repair?.phaseTimings;
  const phaseSummary=phaseTimings?[["整图",phaseTimings.wholeMs],["逐框",phaseTimings.retryMs],["低阈值",phaseTimings.lowThresholdMs],
    ["小区域补检",phaseTimings.smallRegionMs],["网格候选",phaseTimings.gridMs],["重新打码",phaseTimings.remosaicMs]]
    .filter(([,value])=>value!==undefined).map(([label,value])=>label+" "+(Number(value)/1000).toFixed(2)+" 秒").join(" · "):"";
  const configurationPixels=activePixels?.find(item=>item.id===configuration?.id)?.comparison?.regions;
  function select(index:number){const image=filtered[Math.max(0,Math.min(filtered.length-1,index))];if(image){setSelected(image.id);setPage(Math.floor(filtered.indexOf(image)/48));setConfiguration(undefined);setFocused(undefined);}}
  function navigate(event:KeyboardEvent<HTMLDivElement>){
    if(event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey||event.nativeEvent.isComposing||(event.target as Element).closest("input,textarea,select"))return;
    const direction=["ArrowUp","ArrowLeft","PageUp"].includes(event.key)?-1:["ArrowDown","ArrowRight","PageDown"].includes(event.key)?1:0;
    if(direction){
      event.preventDefault();
      if(resultMode==="overview"){if(direction>0)select(0);}
      else if(activeIndex===0&&direction<0)setSelected(undefined);
      else select(activeIndex+direction);
    }
  }
  const configs=new Set(setup.jasnaRuns?.map(run=>(run.performance.benchmark?.config as BenchmarkConfig|undefined)?.id||run.label)).size;
  function showOverview(){setSelected(undefined);setConfiguration(undefined);setFocused(undefined);}
  const overviewButton=<button type="button" className="jasna-result-nav-icon jasna-result-nav-overview" aria-label="返回总览" data-tooltip="返回结果总览" onClick={showOverview}>
    <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>
  </button>;
  return <main className="jasna-result-window" aria-label="Jasna 测试结果">
    {!archives?<p role={loadError?"alert":"status"}>{loadError||"正在读取结果…"}</p>:
    <ImageBrowser ref={split.workspaceRef} className="jasna-result-browser" style={{gridTemplateColumns:`${split.width}px 7px minmax(0,1fr)`}} onListKeyDown={navigate} onPreviewKeyDown={resultMode==="compare"?navigate:undefined}
      getListImage={target=>{const image=images.find(image=>image.id===target.closest<HTMLElement>("[data-result-id]")?.dataset.resultId);return image?.source?async()=>new Blob([await readFileBytes(image.source!)]):undefined;}}
      list={<><header className="jasna-result-summary"><h3>{setup.label}</h3><span className="hint">{images.length} 张图片 · {configs} 个配置 · {new Set(setup.jasnaRuns?.map(run=>run.round)).size} 轮</span></header><ImageListToolbar className="image-list-toolbar-inset">
        <ImageListSearch aria-label="查找图片" placeholder="查找图片" value={search} onSearch={value=>{setSearch(value);setPage(0);setConfiguration(undefined);setFocused(undefined);}} />
        </ImageListToolbar>
        <ul role="listbox" aria-label="结果列表"><li role="option" aria-selected={resultMode==="overview"} data-result-overview="">
          <button type="button" onClick={showOverview}><strong>结果总览<span>{configs} 个配置</span></strong></button>
        </li>{shown.map(image=><li key={image.id} role="option" aria-selected={resultMode==="compare"&&image.id===active?.id} data-result-id={image.id} data-image-name={nameOf(image.sample.file)}>
          <button type="button" onClick={()=>select(filtered.indexOf(image))}><strong className="jasna-result-file" title={image.sample.file}>{nameOf(image.sample.file)}</strong><span>图片 {images.indexOf(image)+1} · {image.results.filter(result=>result.path).length}/{image.results.length} 个结果</span></button>
        </li>)}</ul>{!filtered.length&&<p className="hint">没有匹配的图片。</p>}
        <ImageListPagination label="结果图片分页" className="jasna-comparison-pagination" page={currentPage} pages={pages} onPage={setPage} /></>}
      divider={<button {...split.dividerProps} className="jasna-result-divider"/>}>
      <section className="jasna-comparison-content" aria-label={resultMode==="overview"?"结果总览":"图片对照"}>
      <div className="jasna-overview-host" hidden={resultMode!=="overview"}><JasnaResultOverview title={setup.label} search={search} overview={overview} audit={auditProgress} onOpen={(image,result)=>{
        select(filtered.indexOf(image));setFocused(result?{imageId:image.id,result}:undefined);
      }}/></div>
      {resultMode==="compare"&&<><header className="jasna-comparison-toolbar">{!focusedResult&&overviewButton}<strong title={active?.sample.file}>图片 {active?images.indexOf(active)+1:0} · {active&&nameOf(active.sample.file)}</strong><div>
        {seeds.size>0&&<span className="jasna-comparison-seed">{commonSeed===undefined?"种子随配置变化":"种子 "+commonSeed}</span>}
        {!configuration&&<label className="jasna-comparison-columns">每行<select aria-label="每行图片数量" value={columns===0?0:layout.columns} onChange={event=>setColumns(Number(event.target.value))}>
          <option value="0">自动</option>{Array.from({length:layout.maximum},(_,index)=><option key={index+1} value={index+1}>{index+1} 张</option>)}
        </select></label>}
        <button type="button" className="unity-btn" aria-label="上一张" disabled={activeIndex<=0} onClick={()=>select(activeIndex-1)}>‹</button><span>{activeIndex+1} / {filtered.length}</span><button type="button" className="unity-btn" aria-label="下一张" disabled={activeIndex>=filtered.length-1} onClick={()=>select(activeIndex+1)}>›</button>
        <label className="jasna-mask-toggle" data-tooltip="显示当次运行记录的输入蒙版，不能编辑"><input type="checkbox" aria-label="显示输入蒙版" checked={showMasks} onChange={event=>setShowMasks(event.target.checked)}/>输入蒙版</label>
      </div></header>
      {focusedResult&&<div className="jasna-comparison-focus">{overviewButton}<span>当前查看：{focusedResult.run.label}{focusedCell?.problem?" · "+focusedCell.issue:""}</span>
        <button type="button" className="unity-btn" onClick={()=>{setFocused(undefined);setConfiguration(undefined);}}>显示本图全部配置</button></div>}
      {configuration?<section className="jasna-comparison-configuration" aria-label="配置与耗时">
        <header className="jasna-comparison-configuration-head">
          <div className="jasna-comparison-configuration-title">
            <h2 title={configuration.run.label}>{configuration.run.label}</h2>
            <span className="hint">第 {configuration.run.round} 轮</span>
          </div>
          <button type="button" className="jasna-comparison-configuration-back" aria-label="返回对照" data-tooltip="返回图片对照" onClick={()=>setConfiguration(undefined)}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true"><rect x="4" y="5" width="7" height="14" rx="1.5"/><rect x="13" y="5" width="7" height="14" rx="1.5"/></svg>
            <span>返回对照</span>
          </button>
        </header>
        <section className="jasna-comparison-outcome" aria-label="逐框变化记录">
          {configuration.error&&<p className="jasna-region-error" role="alert">当前图片：{configuration.error}</p>}
          <dl className="jasna-comparison-outcome-stats">
            <div><dt>状态</dt><dd>{configuration.run.status}</dd></div>
            <div><dt>整轮耗时</dt><dd>{gameDuration(configuration.run.performance.elapsedMs)}</dd></div>
            <div><dt>完成</dt><dd>{configuration.run.translated}/{configuration.run.selected}</dd></div>
            {configuration.outcome&&isDetectionPreview(configuration.outcome)&&<div><dt>检测结果</dt><dd>{detectionSummary(configuration.outcome)}</dd></div>}
            {repair&&<div><dt>本图改动</dt><dd>{jasnaRepairSummary(repair,variant?.index)}</dd></div>}
          </dl>
          {repair&&variant&&<><p className="jasna-comparison-outcome-caption">当前结果的已有红框</p>
            <div className="jasna-comparison-table-wrap"><table className="jasna-region-table" aria-label="当前结果的已有红框">
              <thead><tr><th scope="col">框</th><th scope="col">可见非零像素</th><th scope="col">changedFrac（差 &gt; 8）</th><th scope="col">meanAbs</th><th scope="col">状态</th></tr></thead>
              <tbody>{variant.regions.map(region=>{
                const measured=configurationPixels?.[region.index],fraction=measured?.changedFrac??region.changedFrac,mean=measured?.meanAbs??region.meanAbs;
                const changed=mean===undefined?region.state!=="unchanged":mean!==0||(fraction??0)!==0;
                return <tr key={region.index} data-changed={changed?"true":"false"}><th scope="row" title={"原框："+region.box.join(", ")+(region.crop?"；裁块："+region.crop.join(", "):"")}>{region.index+1}</th><td>{region.changedPixels}/{region.pixels}</td>
                  <td>{fraction===undefined?"未记录":(fraction?(fraction*100).toPrecision(4):"0")+"%"}</td><td>{mean===undefined?"未记录":mean?mean.toPrecision(6):"0"}</td>
                  <td data-tone={changed?"changed":"unchanged"}>{changed?"有改动 · 待复核":"未改动 · 待复核"}</td></tr>;
              })}</tbody>
            </table></div></>}
          {(variant||phaseSummary)&&<p className="hint jasna-comparison-outcome-foot">{[variant?"框外改动 "+variant.outsideChangedPixels+" 像素（包含融合过渡带）":"",phaseSummary].filter(Boolean).join(" · ")}</p>}
          {repair&&!variant&&<p className="hint">本条记录没有逐框表。像素变化不代表修复完成。</p>}
          {repair&&<details className="jasna-comparison-metrics-note"><summary>指标含义</summary><p>meanAbs 按全部 RGB 差值计算；changedFrac 是任一通道差值大于 8 的像素比例，细微变化仍计入 meanAbs。像素变化不代表修复完成。</p></details>}
          {active?.source&&configuration.path&&!isDetectionPreview(configuration.outcome)&&!!(configuration.sample??active.sample).boxes?.length&&
            <ReferenceComparison key={JSON.stringify([active.id,configuration.id])} id={configuration.id} source={active.source}
              output={configuration.path} boxes={(configuration.sample??active.sample).boxes!}/>}
        </section>
        <div className="jasna-comparison-configuration-split" role="separator" aria-label="历史配置"><span>历史配置</span></div>
        <section className="jasna-comparison-history" aria-label="历史配置">
          {config?.jasna?<JasnaConfigurationPanel options={config.jasna.options} config={config.jasna.config} imageOnly readOnly view={view} tab={tab} setView={setView} setTab={setTab}/>:<p className="hint">这条记录没有配置快照。</p>}
        </section>
        {configuration.outcome?.log&&<details className="jasna-comparison-log"><summary>处理日志</summary><pre>{configuration.outcome.log}</pre></details>}
      </section>:active&&<div ref={grid} className="jasna-comparison-grid" style={{gridTemplateColumns:`repeat(${layout.columns},minmax(0,1fr))`,gridAutoRows:layout.height+"px"}}>
        <ComparisonPicture title="原图" original path={active.source} sample={active.sample} showMasks={showMasks} onRevealMasks={()=>setShowMasks(true)}/>
        {displayedResults.map(result=><ComparisonPicture key={result.id} title={result.run.label} path={result.path} sample={result.sample??active.sample} error={result.error} showMasks={showMasks} pixels={activePixels?.find(value=>value.id===result.id)} onRevealMasks={()=>setShowMasks(true)} detection={result.outcome&&isDetectionPreview(result.outcome)?detectionSummary(result.outcome):undefined} status={result.outcome?.status??result.run.status}
          metadata={`第 ${result.run.round} 轮 · ${gameDuration(result.run.performance.elapsedMs)}${commonSeed!==undefined||result.seed===undefined?"":" · 种子 "+result.seed}`} onParameters={()=>setConfiguration(result)}/>)}
      </div>}
      </>}
      </section>
    </ImageBrowser>}
  </main>;
}
