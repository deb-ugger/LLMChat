import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { isTauri } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { gameDuration } from "../gameModelPerformance";
import { jasnaCoverageLabels, jasnaCoveragePercent, jasnaOverviewColumnLabel, jasnaSummaryCoverage, renderJasnaOverviewSvg,
  type JasnaOverview, type JasnaCoverageCell } from "../benchmark/jasnaOverview";
import type { JasnaComparisonResult, JasnaImageComparison } from "../benchmark/jasnaImageComparisons";
import { showAppNotice } from "./AppNotice";
import { readFileBytes } from "../localDocFile";
import { writeLocalFile } from "../localFileWrite";
import { getLayoutRect, getLayoutViewport } from "../viewportLayout";
import "./JasnaResultOverview.css";
import { JasnaResourceSummary } from "./JasnaResourceSummary";

const nameOf = (path: string) => path.split(/[/\\]/).at(-1) || path;
type ImageHint={key:string;anchor:HTMLElement;path?:string;original:boolean;issue?:string};
function OverviewImagePreview({hint,id}:{hint:ImageHint;id:string}) {
  const element=useRef<HTMLDivElement>(null);
  const [picture,setPicture]=useState<{path?:string;url:string;error:string}>();
  useEffect(()=>{
    let live=true,url="";
    setPicture(undefined);
    if(hint.path)void readFileBytes(hint.path).then(bytes=>{
      if(!live)return;
      url=URL.createObjectURL(new Blob([bytes]));setPicture({path:hint.path,url,error:""});
    }).catch(error=>{if(live)setPicture({path:hint.path,url:"",error:"图片读取失败："+String(error)});});
    return()=>{live=false;if(url)URL.revokeObjectURL(url);};
  },[hint.path]);
  const current=picture?.path===hint.path?picture:undefined;
  useLayoutEffect(()=>{
    const popup=element.current;if(!popup)return;
    const viewport=getLayoutViewport(),anchor=getLayoutRect(hint.anchor.getBoundingClientRect(),viewport.scale);
    popup.style.width=Math.min(380,viewport.width-16)+"px";
    const bounds=getLayoutRect(popup.getBoundingClientRect(),viewport.scale);
    const left=anchor.right+bounds.width+12<=viewport.width-8?anchor.right+12:anchor.left-bounds.width-12;
    popup.style.left=Math.max(8,Math.min(left,viewport.width-bounds.width-8))+"px";
    popup.style.top=Math.max(8,Math.min(anchor.top,viewport.height-bounds.height-8))+"px";
  },[hint,current?.url,current?.error]);
  const caption=hint.original?"原图":"生成结果";
  return createPortal(<div ref={element} id={id} role="tooltip" aria-label="图片预览" className="jasna-overview-image-preview">
    <header><strong>{caption}</strong>{hint.issue&&<span>{hint.issue}</span>}
      {hint.path&&!current&&<span role="status">正在读取图片…</span>}
      {current?.error&&<span role="alert">{current.error}</span>}
      {!hint.path&&!hint.issue&&<span>{hint.original?"没有原图路径":"没有生成结果"}</span>}
    </header>
    {current?.url?<img src={current.url} alt={caption} onError={()=>setPicture({path:hint.path,url:"",error:"图片无法解码"})}/>:hint.path&&!current?<div className="jasna-overview-preview-loading"/>:null}
  </div>,document.body);
}
export function JasnaResultOverview({ title, search, overview, audit, onOpen }: { title: string; search: string; overview: JasnaOverview;
  audit: { completed: number; total: number }; onOpen: (image: JasnaImageComparison, result?: JasnaComparisonResult) => void }) {
  const [filter, setFilter] = useState("all"), [column, setColumn] = useState("");
  const [hint,setHint]=useState<ImageHint>(),previewId=useId();
  useEffect(()=>{
    const hide=()=>setHint(undefined);
    const key=(event:KeyboardEvent)=>{if(event.key==="Escape")hide();};
    window.addEventListener("scroll",hide,true);window.addEventListener("resize",hide);window.addEventListener("blur",hide);
    document.addEventListener("pointerdown",hide,true);document.addEventListener("keydown",key);
    return()=>{window.removeEventListener("scroll",hide,true);window.removeEventListener("resize",hide);window.removeEventListener("blur",hide);document.removeEventListener("pointerdown",hide,true);document.removeEventListener("keydown",key);};
  },[]);
  const scroll = useRef<HTMLDivElement>(null), [availableWidth, setAvailableWidth] = useState(0);
  useLayoutEffect(() => {
    const element=scroll.current;if(!element)return;
    const measure=()=>{if(element.clientWidth)setAvailableWidth(Math.max(0,element.clientWidth-14));};
    measure();const observer=new ResizeObserver(measure);observer.observe(element);return()=>observer.disconnect();
  },[]);
  const [problemFirst, setProblemFirst] = useState(true), [page, setPage] = useState(0), [exporting, setExporting] = useState(false);
  useEffect(()=>setPage(0),[search]);
  const indices = useMemo(() => overview.columns.flatMap((item, index) => !column || item.id === column ? [index] : []), [overview.columns, column]);
  const rows = useMemo(() => {
    const matches = (cell: JasnaCoverageCell) => filter === "all" || filter === "problems" && cell.problem
      || filter === "unchanged" && cell.unchanged.length > 0
      || filter === "failed" && ["failed", "missing", "skipped"].includes(cell.state)
      || filter === "unverified" && ["pending", "unverified"].includes(cell.state);
    const selected = overview.rows.filter(row => row.image.sample.file.toLowerCase().includes(search.toLowerCase())
      && indices.some(index => matches(row.cells[index])));
    if (problemFirst) selected.sort((a, b) => indices.filter(index => b.cells[index].problem).length - indices.filter(index => a.cells[index].problem).length);
    return selected;
  }, [overview.rows, indices, search, filter, problemFirst]);
  const pages = Math.max(1, Math.ceil(rows.length / 48)), currentPage = Math.min(page, pages - 1), shown = rows.slice(currentPage * 48, (currentPage + 1) * 48);
  const configWidth=Math.min(420,Math.max(220,Math.floor((availableWidth-shown.length*30)/2)));
  const columnsPerBlock=Math.max(4,Math.min(48,Math.floor((availableWidth-configWidth)/30)));
  useEffect(()=>setHint(undefined),[search,filter,column,problemFirst,currentPage,columnsPerBlock]);
  const blocks=Array.from({length:Math.max(1,Math.ceil(shown.length/columnsPerBlock))},(_,index)=>shown.slice(index*columnsPerBlock,(index+1)*columnsPerBlock));
  const problemImages = overview.rows.filter(row => indices.some(index => row.cells[index].problem)).length;
  const auditing = audit.completed < audit.total || overview.summaries.some(summary => summary.pending > 0);
  async function exportFigure() {
    setExporting(true);
    try {
      const svg = renderJasnaOverviewSvg(title, overview, rows, indices), filename = "Jasna-结果总览.svg";
      if (isTauri()) {
        const path = await save({ title: "导出结果总览图", defaultPath: filename, filters: [{ name: "SVG 图像", extensions: ["svg"] }] });
        if (!path) return;
        await writeLocalFile(path, new TextEncoder().encode(svg));
      } else {
        const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
        const link = document.createElement("a");link.href = url;link.download = filename;link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      showAppNotice("总览图已导出", "success");
    } catch (error) { showAppNotice("导出总览图失败：" + String(error), "error"); }
    finally { setExporting(false); }
  }
  return <section className="jasna-overview" aria-label="配置覆盖总览">
    <JasnaResourceSummary runs={overview.columns.map(item=>({id:item.run.performance.taskId??item.id,label:item.label+" · 第 "+item.run.round+" 轮",resources:item.run.performance.benchmark?.resources,throughput:item.run.performance.benchmark?.throughput}))}/>
    <div className="jasna-overview-controls">
      <label>筛选<select aria-label="总览图片筛选" value={filter} onChange={event => { setFilter(event.target.value);setPage(0); }}>
        <option value="all">全部图片</option><option value="problems">需复核图片</option><option value="unchanged">存在未改动蒙版</option>
        <option value="failed">生成失败或缺失</option><option value="unverified">待核验或无法核验</option>
      </select></label>
      <label>配置<select aria-label="总览配置筛选" value={column} onChange={event => { setColumn(event.target.value);setPage(0); }}>
        <option value="">全部配置</option>{overview.columns.map(item => <option key={item.id} value={item.id}>{jasnaOverviewColumnLabel(item)}</option>)}
      </select></label>
      <label className="jasna-overview-checkbox"><input type="checkbox" checked={problemFirst} onChange={event => { setProblemFirst(event.target.checked);setPage(0); }} />问题优先</label>
      <button type="button" className="unity-btn" disabled={!rows.length || auditing || exporting} data-tooltip={auditing ? "旧记录核验完成后可导出完整总览" : "导出当前筛选的全部图片，不限于当前页；SVG 可放大查看"}
        onClick={() => void exportFigure()}>{exporting ? "正在导出…" : "导出总览图"}</button>
    </div>
    <div className="jasna-overview-caption"><span>统计全部 {overview.rows.length} 张 · {problemImages} 张需复核 · 当前筛选 {rows.length} 张</span>
      <span>格内为改动框 / 总框，列号对应左侧图片序号</span>
      {audit.total > 0 && <span role="status">旧记录核验 {audit.completed}/{audit.total} 张{auditing ? "…" : " · 完成"}</span>}</div>
    <div ref={scroll} className="jasna-overview-scroll" tabIndex={0} aria-label="配置与图片覆盖矩阵">
      {blocks.map((block,blockIndex)=>{
        const tableWidth=Math.max(availableWidth,configWidth+block.length*30),imageWidth=block.length?(tableWidth-configWidth)/block.length:30;
        return <table key={blockIndex} className="jasna-overview-matrix" data-expanded={imageWidth>=56} style={{width:tableWidth}}>
        <caption className="visually-hidden">每行是一项配置，每列是一张图片。点击单元格查看对应图片和问题。</caption>
        <colgroup><col style={{width:configWidth}}/>{block.map(row=><col key={row.image.id} style={{width:imageWidth}}/>)}</colgroup>
        <thead><tr><th scope="col">配置 / 图片</th>{block.map(row=>{
          const number=overview.rows.indexOf(row)+1;
          const key="original:"+row.image.id;
          const preview=(anchor:HTMLElement)=>setHint({key,anchor,path:row.image.source,original:true});
          return <th key={row.image.id} scope="col" data-image-header={row.image.id} onPointerEnter={event=>{if(event.pointerType!=="touch"&&!event.buttons)preview(event.currentTarget);}} onPointerLeave={()=>setHint(undefined)}><button type="button" data-tooltip=""
            aria-describedby={hint?.key===key?previewId:undefined} onFocus={event=>{if(event.currentTarget.matches(":focus-visible"))preview(event.currentTarget);}} onBlur={()=>setHint(undefined)}
            aria-label={"查看图片 "+number+" · "+nameOf(row.image.sample.file)} onClick={()=>{setHint(undefined);onOpen(row.image);}}>{number}</button></th>;
        })}</tr></thead>
        <tbody>{indices.map(index=>{
          const item=overview.columns[index],summary=overview.summaries[index];
          return <tr key={item.id} data-config-id={item.id}>
            <th scope="row"><strong title={item.label}>{item.label}</strong>
              {item.detectionOnly?<span>仅检测 · {summary.outputs}/{summary.expected} 张 · 复核 {summary.problems}</span>:<div className="jasna-overview-coverage"><b>{jasnaSummaryCoverage(summary)}</b><meter min={0} max={Math.max(1,summary.total)} value={summary.covered}
                aria-label={jasnaOverviewColumnLabel(item)+" 蒙版覆盖率"} aria-valuetext={jasnaSummaryCoverage(summary)}/><span title={summary.covered+"/"+summary.total+" 框有改动 · "+summary.problems+" 项需复核"}>{summary.covered}/{summary.total} 框 · 复核 {summary.problems}</span></div>}
              <span title={jasnaOverviewColumnLabel(item)+" · 整轮 "+gameDuration(item.run.performance.elapsedMs)}>第 {item.run.round} 轮 · {item.seed===undefined?"变体 "+(item.variant+1):"种子 "+item.seed} · 整轮 {gameDuration(item.run.performance.elapsedMs)}</span>
              {(item.archiveError||item.run.status!=="完成")&&<span className="jasna-overview-error" title={item.archiveError}>{item.archiveError?"记录读取失败":"任务"+item.run.status}</span>}
            </th>
            {block.map(row=>{
              const cell=row.cells[index],measured=["covered","partial","unchanged"].includes(cell.state);
              const label=nameOf(row.image.sample.file)+" · "+jasnaOverviewColumnLabel(item)+" · "+jasnaCoverageLabels[cell.state]+(measured?" "+jasnaCoveragePercent(cell.covered,cell.total)+"（"+cell.covered+"/"+cell.total+" 框）":"")+" · "+cell.issue;
              const short=cell.state==="detection"?cell.issue:({failed:"失败",missing:"缺失",skipped:"跳过",pending:"待验",unverified:"未知",unmarked:"无框",excluded:"未入"} as Record<string,string>)[cell.state];
              const key=item.id+":"+row.image.id;
              const preview=(anchor:HTMLElement)=>setHint({key,anchor,path:cell.result.path,original:false,issue:cell.problem||cell.state==="detection"?cell.issue:undefined});
              return <td key={row.image.id} data-image-id={row.image.id} data-state={cell.state} onPointerEnter={event=>{if(event.pointerType!=="touch"&&!event.buttons)preview(event.currentTarget);}} onPointerLeave={()=>setHint(undefined)}><button type="button" data-tooltip="" disabled={cell.state==="excluded"} aria-label={label}
                aria-describedby={hint?.key===key?previewId:undefined} onFocus={event=>{if(event.currentTarget.matches(":focus-visible"))preview(event.currentTarget);}} onBlur={()=>setHint(undefined)}
                onClick={()=>{setHint(undefined);onOpen(row.image,cell.result);}}><span className="jasna-overview-cell-value">{measured?cell.covered+"/"+cell.total:short}</span></button></td>;
            })}
          </tr>;
        })}</tbody>
      </table>;})}
      {!rows.length&&<p className="jasna-overview-empty">{overview.rows.length?"没有符合筛选条件的图片。":"没有可读取的逐图记录。"}</p>}
    </div>
    <footer className="jasna-overview-footer"><div className="jasna-overview-legend"><span data-tone="covered">全部有改动</span><span data-tone="partial">部分或全部未动</span><span data-tone="failed">失败 / 缺失</span><span data-tone="unknown">待验 / 未知 / 无框 / 未入</span></div>
      {pages>1&&<div className="jasna-overview-pagination"><button type="button" className="unity-btn" aria-label="上一页总览" disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>‹</button>
        <span>{currentPage + 1} / {pages}</span><button type="button" className="unity-btn" aria-label="下一页总览" disabled={currentPage === pages - 1} onClick={() => setPage(currentPage + 1)}>›</button></div>}
      <p>统计优先使用本次归档的逐框指标，旧记录自动核验。覆盖率按蒙版内是否有 RGB 像素改动计算；未核验不计为覆盖，像素改动不代表修复完成。</p>
    </footer>
    {hint&&<OverviewImagePreview hint={hint} id={previewId}/>}
  </section>;
}
