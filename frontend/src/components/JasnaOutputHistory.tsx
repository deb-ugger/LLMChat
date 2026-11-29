import { useEffect, useRef, useState, type MouseEvent } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api } from "../api";
import { isJasnaImage, type JasnaView } from "../jasna";
import { type JasnaOutputRecord, restoreJasnaHistory } from "../jasnaHistory";
import { readJasnaSession } from "../jasnaSession";
import { jasnaHistoryWindowId, openJasnaHistoryWindow, requestJasnaHistory } from "../jasnaHistoryWindow";
import type { JasnaTab } from "../jasnaLayout";
import { getFixedMenuPoint } from "../viewportLayout";
import { AuxiliaryWindowChrome } from "./WindowControls";
import { JasnaConfigurationPanel } from "./JasnaConfigurationPanel";
import { showAppNotice } from "./AppNotice";
import "../styles/jasna.css";

const name = (path:string) => path.split(/[/\\]/).at(-1) || path;
const recordName=(record:JasnaOutputRecord)=>record.previewPath===record.path ? name(record.input)+" · 种子 "+record.seed : name(record.path);
const report = (error:unknown) => showAppNotice(String(error),"error");
const duration = (record:JasnaOutputRecord) => record.seconds === undefined ? "耗时未记录" :
  (record.batchSize && record.batchSize > 1 ? "本批耗时 " : "耗时 ") + record.seconds.toFixed(1) + " 秒";

export function JasnaOutputHistory({records,onRemove,busy}:{records:JasnaOutputRecord[];onRemove:(id:string)=>void;busy:boolean}) {
  const menu = useRef<HTMLDivElement>(null), confirmation = useRef<HTMLDialogElement>(null);
  const [context,setContext] = useState<{record:JasnaOutputRecord;x:number;y:number}>();
  const [deleting,setDeleting] = useState<JasnaOutputRecord>(), [removing,setRemoving] = useState(false);
  useEffect(() => {
    if (!context || !menu.current) return;
    const element=menu.current; element.showPopover();
    const point=getFixedMenuPoint(context.x,context.y,element.offsetWidth,element.offsetHeight);
    element.style.left=point.x+"px";element.style.top=point.y+"px";
    element.querySelector<HTMLButtonElement>("button")?.focus();
  },[context]);
  useEffect(() => { if (deleting) confirmation.current?.showModal(); },[deleting]);
  function openMenu(event:MouseEvent<HTMLElement>,record:JasnaOutputRecord) {
    event.preventDefault();event.stopPropagation();
    const rect=event.currentTarget.getBoundingClientRect();
    setContext({record,x:event.clientX || rect.left,y:event.clientY || rect.bottom});
  }
  const closeMenu=()=>menu.current?.hidePopover();
  const run=(action:()=>void)=>{closeMenu();action();};
  async function removeFile() {
    if (!deleting || removing) return;
    if (deleting.path.replaceAll("\\","/").toLowerCase() === deleting.input.replaceAll("\\","/").toLowerCase()) {
      report("不能删除原始输入文件");return;
    }
    setRemoving(true);
    try {
      await invoke("delete_download_file",{path:deleting.path});
      onRemove(deleting.id);confirmation.current?.close();setDeleting(undefined);showAppNotice("结果文件已删除");
    } catch (error) { report(error); }
    finally { setRemoving(false); }
  }
  return <aside className="jasna-output-history" aria-label="输出历史">
    <div className="jasna-queue-head"><h3>输出历史</h3><span>{records.length} 项</span></div>
    <div className="jasna-history-list">
      {!records.length && <p className="hint">生成的结果将保存在这里。</p>}
      {records.map(record=><article className="jasna-history-item" key={record.id} onContextMenu={event=>openMenu(event,record)}>
        <button type="button" className="jasna-file" title={record.path} onClick={()=>void api.openPath(record.path).catch(report)}>{recordName(record)}</button>
        <div className="jasna-file-meta"><span className={"jasna-type jasna-type-"+(isJasnaImage(record.input)?"image":"video")}>{isJasnaImage(record.input)?"图片":"视频"}</span>
          {record.seed !== undefined && <span>种子 {record.seed}</span>}
          <span title={record.batchSize && record.batchSize > 1 ? "整批 " + record.batchSize + " 个结果的运行耗时" : undefined}>{duration(record)}</span>
          <button type="button" className="jasna-history-more" aria-label={recordName(record)+"的操作"} onClick={event=>openMenu(event,record)}>⋯</button></div>
        {record.createdAt && <time dateTime={new Date(record.createdAt).toISOString()}>{new Date(record.createdAt).toLocaleString()}</time>}
      </article>)}
    </div>
    <div ref={menu} popover="auto" className="jasna-history-menu" role="menu" aria-label="输出操作" onKeyDown={event=>{
      if (!["ArrowUp","ArrowDown","Home","End"].includes(event.key))return;
      event.preventDefault();const buttons=[...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
      const at=buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[event.key==="Home"?0:event.key==="End"?buttons.length-1:(at+(event.key==="ArrowUp"?-1:1)+buttons.length)%buttons.length]?.focus();
    }}>
      {context && <>
        <button type="button" role="menuitem" onClick={()=>run(()=>void api.openPath(context.record.path).catch(report))}>打开结果</button>
        <button type="button" role="menuitem" onClick={()=>run(()=>void api.revealPath(context.record.path).catch(report))}>在文件夹中打开</button>
        <button type="button" role="menuitem" onClick={()=>run(()=>void openJasnaHistoryWindow(context.record).catch(report))}>查看详细配置</button>
        <button type="button" role="menuitem" onClick={()=>run(()=>onRemove(context.record.id))}>移除历史记录</button>
        <button type="button" role="menuitem" disabled={busy || removing} onClick={()=>run(()=>setDeleting(context.record))}>删除结果文件</button>
      </>}
    </div>
    <dialog ref={confirmation} className="jasna-decision" aria-label="删除结果文件" onCancel={event=>{if(removing)event.preventDefault();else setDeleting(undefined);}}>
      <h3>删除结果文件</h3><p>确认删除以下结果文件？同时移除这条历史记录。</p><p className="jasna-path">{deleting?.path}</p>
      <div className="jasna-buttons"><button type="button" className="unity-btn" disabled={removing} onClick={()=>{confirmation.current?.close();setDeleting(undefined);}}>取消</button>
        <button type="button" className="unity-btn" disabled={removing} onClick={()=>void removeFile()}>{removing?"正在删除…":"确认删除"}</button></div>
    </dialog>
  </aside>;
}

export function JasnaHistoryWindow() {
  const [record,setRecord]=useState<JasnaOutputRecord>(),[error,setError]=useState("");
  const [tab,setTab]=useState<JasnaTab>("模型"),[view,setView]=useState<JasnaView>("expert");
  const [presetName,setPresetName]=useState(""),[pending,setPending]=useState(false);
  useEffect(()=>{
    let live=true;
    void readJasnaSession().then(session=>{
      const found=restoreJasnaHistory(session).find(item=>item.id===jasnaHistoryWindowId);
      if(!found)throw new Error("输出历史不存在或已移除");
      if(live){setRecord(found);setTab(isJasnaImage(found.input)?"图片":"模型");}
    }).catch(error=>{if(live)setError(String(error));});
    return()=>{live=false;};
  },[]);
  async function request(action:"apply"|"preset") {
    if(!record || pending)return;setPending(true);
    try {await requestJasnaHistory(record.id,action,presetName);showAppNotice(action==="apply"?"配置已应用到当前页面":"已另存为新预设");if(action==="preset")setPresetName("");}
    catch(error){report(error);}finally{setPending(false);}
  }
  const close=()=>{if(isTauri())void getCurrentWindow().close().catch(report);else window.close();};
  return <AuxiliaryWindowChrome title="Jasna 详细配置">
    <main className="jasna-history-window">
      {!record ? <p role={error?"alert":"status"}>{error || "正在读取配置…"}</p> : <>
        <header className="jasna-history-metadata"><strong>{recordName(record)}</strong>
          <p>输入：{record.input}</p><p>输出：{record.path}</p>
          {record.createdAt && <p>生成时间：{new Date(record.createdAt).toLocaleString()}</p>}
          <p>{duration(record)}</p>
          {record.seed !== undefined && <p>本文件种子：{record.seed}</p>}
          {record.generationSeed !== undefined && record.generationSeed !== record.seed && <p>批量基础种子：{record.generationSeed}</p>}
          {record.legacy && <p>此历史仅包含当时已保存的参数。</p>}
        </header>
        <section className="jasna-params jasna-history-configuration" aria-label="历史参数">
          {record.configuration ? <JasnaConfigurationPanel options={record.configuration} readOnly view={view} tab={tab} setView={setView} setTab={setTab}/>
            : <p>此记录没有保存配置参数。</p>}
        </section>
      </>}
      <footer className="jasna-history-footer">
        <button type="button" className="unity-btn" disabled={!record?.configuration || pending} onClick={()=>void request("apply")}>将配置应用到当前页面</button>
        <label>新预设名称<input aria-label="历史配置新预设名称" value={presetName} disabled={!record?.configuration || pending} onChange={event=>setPresetName(event.target.value)}/></label>
        <button type="button" className="unity-btn" disabled={!record?.configuration || pending || !presetName.trim()} onClick={()=>void request("preset")}>另存为新预设</button>
        <button type="button" className="unity-btn" onClick={close}>关闭</button>
      </footer>
    </main>
  </AuxiliaryWindowChrome>;
}
