import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { api } from "../api";
import type { GameBenchmarkReviewSetup } from "../gameAuxWindows";
import { readImageBenchmarkDetails, type ImageBenchmarkDetails } from "../benchmark/imageBenchmarkHistory";
import { readFileBytes } from "../localDocFile";
import { useDatasetListSplit } from "../hooks/useDatasetListSplit";
import { ImageBrowser } from "./ImageBrowser";
import { ImageCanvasMinimap, ImageCanvasViewport, useImageCanvasScroll } from "./ImageCanvas";
import { showAppNotice } from "./AppNotice";
import { JasnaMaskOverlay } from "./JasnaMaskOverlay";
import "./jasnaBenchmarkFields.css";

const nameOf = (path: string) => path.split(/[/\\]/).at(-1) || path;

export function JasnaBenchmarkResultWindow({setup,onClose}:{setup:GameBenchmarkReviewSetup;onClose:()=>void}) {
  const [details,setDetails]=useState<ImageBenchmarkDetails>(),[loadError,setLoadError]=useState("");
  const [index,setIndex]=useState(0),[original,setOriginal]=useState(false);
  const [showMasks,setShowMasks]=useState(true);
  const [picture,setPicture]=useState<{url:string;width:number;height:number}>(),[pictureError,setPictureError]=useState("");
  useEffect(()=>{
    let live=true;
    if(!setup.runId){setLoadError("缺少运行记录编号");return;}
    void readImageBenchmarkDetails(setup.queueId,setup.runId).then(value=>{if(live)setDetails(value);})
      .catch(error=>{if(live)setLoadError("读取结果失败："+String(error));});
    return()=>{live=false;};
  },[setup.queueId,setup.runId]);
  const entries=useMemo(()=>details?.samples.flatMap((sample,sampleIndex)=>{
    const outcome=details.results[sampleIndex],paths=outcome?.outputs?.length?outcome.outputs:[undefined];
    return paths.map((output,variant)=>({id:sample.id+":"+variant,sample,sampleIndex,output,source:outcome?.inputPath,
      seed:outcome?.seed===undefined?undefined:outcome.seed+variant,
      status:outcome?.status??"尚未完成",reason:outcome?.reason,
      error:output?undefined:outcome?.reason|| (outcome?.status==="失败"?"处理失败":"尚无生成结果")}));
  })??[],[details]);
  const active=entries[index],path=original?active?.source:active?.output;
  const title=active?`图片 ${active.sampleIndex+1}${active.seed===undefined?"":" · 种子 "+active.seed}`:"";
  useEffect(()=>{
    let live=true,url="";
    setPicture(undefined);setPictureError("");
    if(path)void (async()=>{
      const blob=new Blob([await readFileBytes(path)]),bitmap=await createImageBitmap(blob);
      const {width,height}=bitmap;bitmap.close();
      if(!live)return;
      url=URL.createObjectURL(blob);setPicture({url,width,height});
    })().catch(error=>{if(live)setPictureError("图片读取失败："+String(error));});
    return()=>{live=false;if(url)URL.revokeObjectURL(url);};
  },[path]);
  const canvas=useImageCanvasScroll({width:picture?.width??active?.sample.width??1,height:picture?.height??active?.sample.height??1,
    src:picture?.url,fitMax:1,resetKey:path});
  const split=useDatasetListSplit(!!details,{storageKey:"llmchat-jasna-result-list-width",defaultWidth:260,minWidth:180,reserveDetail:360,
    dividerLabel:"调整结果列表宽度",resetTooltip:"拖动调整结果列表宽度；双击恢复260px"});
  function select(next:number){setIndex(Math.max(0,Math.min(entries.length-1,next)));setOriginal(false);}
  function navigate(event:KeyboardEvent<HTMLDivElement>){
    if(event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey||event.nativeEvent.isComposing)return;
    if((event.target as Element).closest("input,textarea,select"))return;
    const direction=["ArrowUp","ArrowLeft","PageUp"].includes(event.key)?-1:["ArrowDown","ArrowRight","PageDown"].includes(event.key)?1:0;
    if(direction){event.preventDefault();select(index+direction);}
  }
  return <main className="jasna-result-window" aria-label="Jasna 测试结果">
    <header className="jasna-result-header"><div><strong>{setup.label}</strong><span className="hint">{details?`${details.samples.length} 张输入 · ${entries.filter(entry=>entry.output).length} 个结果`:""}</span></div>
      <button type="button" className="unity-btn" onClick={onClose}>关闭</button></header>
    {!details?<p role={loadError?"alert":"status"}>{loadError||"正在读取结果…"}</p>:!entries.length?<p className="hint">这次运行没有图片记录。</p>:
    <ImageBrowser ref={split.workspaceRef} className="jasna-result-browser" style={{gridTemplateColumns:`${split.width}px 7px minmax(0,1fr)`}}
      onListKeyDown={navigate} onPreviewKeyDown={navigate}
      getListImage={target=>{const entry=entries.find(entry=>entry.id===target.closest<HTMLElement>("[data-result-id]")?.dataset.resultId);return entry?.output?async()=>new Blob([await readFileBytes(entry.output!)]):undefined;}}
      list={<><h3>生成结果</h3><ul role="listbox" aria-label="生成结果">{entries.map((entry,position)=><li key={entry.id} role="option" aria-selected={position===index}
        data-result-id={entry.id} data-image-name={entry.output?nameOf(entry.output):nameOf(entry.sample.file)}>
        <button type="button" onClick={()=>select(position)}><strong>图片 {entry.sampleIndex+1}{entry.seed!==undefined&&<span>种子 {entry.seed}</span>}</strong>
          <span className="jasna-result-file" title={entry.sample.file}>{nameOf(entry.sample.file)}</span><span className="jasna-result-state" data-error={!!entry.error}>{entry.error||entry.reason||entry.status}</span></button>
      </li>)}</ul></>}
      divider={<button {...split.dividerProps} className="jasna-result-divider"/>}>
      <section className="jasna-result-preview" aria-label="结果图片">
        <header className="jasna-result-toolbar"><strong>{title}</strong><div>
          <button type="button" className="unity-btn" aria-label="上一张" disabled={index===0} onClick={()=>select(index-1)}>‹</button>
          <span>{index+1} / {entries.length}</span>
          <button type="button" className="unity-btn" aria-label="下一张" disabled={index===entries.length-1} onClick={()=>select(index+1)}>›</button>
          <button type="button" className="unity-btn" aria-pressed={original} disabled={!active?.source} onClick={()=>setOriginal(true)}>原图</button>
          <button type="button" className="unity-btn" aria-pressed={!original} disabled={!active?.output} onClick={()=>setOriginal(false)}>生成结果</button>
          {!!active?.sample.boxes?.length&&<label className="jasna-mask-toggle" data-tooltip="当次运行记录的输入蒙版，不代表 Jasna 自身的检测范围"><input type="checkbox" aria-label="显示输入蒙版" checked={showMasks} onChange={event=>setShowMasks(event.target.checked)}/>输入蒙版 {active.sample.boxes.length}</label>}
        </div><div>
          <button type="button" className="unity-btn" aria-label="缩小图片" onClick={()=>canvas.changeZoom(canvas.zoom/1.2)}>−</button>
          <button type="button" className="unity-btn" aria-label="恢复原始比例" onClick={()=>canvas.changeZoom(1)}>{Math.round(canvas.zoom*100)}%</button>
          <button type="button" className="unity-btn" aria-label="放大图片" onClick={()=>canvas.changeZoom(canvas.zoom*1.2)}>+</button>
          <button type="button" className="unity-btn" disabled={!path} onClick={()=>void api.revealPath(path!).catch(error=>showAppNotice(String(error),"error"))}>打开文件位置</button>
        </div></header>
        <div className="image-canvas-viewer-frame">
          <ImageCanvasViewport ref={canvas.viewport} tabIndex={0} data-game-image-preview-pane="" aria-label="结果图片画布"
            className={"jasna-result-canvas"+(canvas.panning?" is-panning":"")} onWheelZoom={canvas.onWheelZoom} onScroll={canvas.syncCanvasScroll}
            onPointerDown={event=>{if(event.button===0||event.button===1)canvas.startPan(event);}} onPointerMove={canvas.movePan}
            onPointerUp={canvas.endPan} onPointerCancel={canvas.endPan} onLostPointerCapture={canvas.endPan}>
            {picture?<div className="image-canvas-scroll-track" style={{paddingInline:canvas.canvasPadding.padX,paddingBlock:canvas.canvasPadding.padY}}>
              <div ref={canvas.bitmap} className="image-canvas-stage" style={{width:picture.width*canvas.zoom,height:picture.height*canvas.zoom}}>
                <img src={picture.url} alt={title+(original?" 原图":" 生成结果")} draggable={false}/>
                {showMasks&&active?.sample.boxes&&<JasnaMaskOverlay boxes={active.sample.boxes} width={active.sample.width} height={active.sample.height}/>}
              </div></div>:<p role={pictureError||active?.error?"alert":"status"}>{pictureError||(!path?active?.error||"没有原图路径":"正在读取图片…")}</p>}
          </ImageCanvasViewport>
          {canvas.minimap&&<ImageCanvasMinimap map={canvas.minimap} onNavigate={canvas.panToImagePoint}/>}
        </div>
      </section>
    </ImageBrowser>}
  </main>;
}
