import { useEffect, useRef } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { WebviewWindow } from "@tauri-apps/api/webviewWindow";
import { getCurrentWindow, PhysicalPosition } from "@tauri-apps/api/window";
import { centeredAuxiliaryPosition, openBrowserAuxiliaryWindow } from "./auxiliaryWindows";
import type { JasnaOutputRecord } from "./jasnaHistory";

export const jasnaHistoryWindowId = new URLSearchParams(window.location.search).get("jasna-history");
const channelName = "llmchat-jasna-output-history";
const openingWindows = new Map<string, Promise<void>>();
type HistoryRequest = { type:"request"; id:string; recordId:string; action:"apply" | "preset"; name?:string };
export function useJasnaHistoryHost(actions: { find:(id:string)=>JasnaOutputRecord | undefined;
  apply:(record:JasnaOutputRecord)=>void; preset:(record:JasnaOutputRecord,name:string)=>void }) {
  const latest = useRef(actions); latest.current = actions;
  useEffect(() => {
    const channel = new BroadcastChannel(channelName);
    channel.onmessage = event => {
      const request = event.data as HistoryRequest;
      if (request?.type !== "request") return;
      try {
        const record = latest.current.find(request.recordId);
        if (!record) throw new Error("这条输出历史已移除，请从当前历史重新打开");
        if (request.action === "apply") latest.current.apply(record);
        else if (request.action === "preset") latest.current.preset(record,request.name ?? "");
        else throw new Error("不支持的历史配置操作");
        channel.postMessage({type:"response",id:request.id});
      } catch (error) { channel.postMessage({type:"response",id:request.id,error:String(error)}); }
    };
    return () => channel.close();
  }, []);
}

export async function requestJasnaHistory(recordId: string, action: HistoryRequest["action"], name?: string) {
  const channel = new BroadcastChannel(channelName), id = crypto.randomUUID();
  try {
    await new Promise<void>((resolve,reject) => {
      const timer = window.setTimeout(() => reject(new Error("无法联系 Jasna 页面，请确认主窗口中的 Jasna 页面仍然打开")),10000);
      channel.onmessage = event => {
        if (event.data?.type !== "response" || event.data.id !== id) return;
        clearTimeout(timer);
        if (event.data.error) reject(new Error(event.data.error)); else resolve();
      };
      channel.postMessage({type:"request",id,recordId,action,name} satisfies HistoryRequest);
    });
  } finally { channel.close(); }
}

export async function openJasnaHistoryWindow(record: JasnaOutputRecord) {
  const label = "jasna-history-" + record.id;
  const url = "index.html?jasna-history=" + encodeURIComponent(record.id);
  return openJasnaAuxiliaryWindow(label,url,"Jasna 详细配置");
}

export async function openJasnaAuxiliaryWindow(label:string,url:string,title:string) {
  if (!isTauri()) {
    openBrowserAuxiliaryWindow(label,new URL(url,window.location.href),940,760);
    return;
  }
  const opening = openingWindows.get(label) ?? (async () => {
    const existing = await WebviewWindow.getByLabel(label);
    if (existing) {
      await existing.show();
      await existing.unminimize();
      await existing.setFocus();
      return;
    }
    await new Promise<void>((resolve,reject) => {
      const child = new WebviewWindow(label,{url,title,width:940,height:760,minWidth:520,minHeight:400,decorations:false,visible:false});
      void child.once("tauri://created",async()=>{
        try {
          const parent=getCurrentWindow();
          const [position,size]=await Promise.all([parent.outerPosition(),parent.outerSize()]);
          // Move onto the parent's monitor before measuring the child's physical size.
          await child.setPosition(new PhysicalPosition(position.x,position.y));
          const bounds=await child.outerSize();
          const center=centeredAuxiliaryPosition({...position,...size},bounds);
          await child.setPosition(new PhysicalPosition(center.x,center.y));
          await child.show();await child.setFocus();resolve();
        } catch(error) {reject(error);}
      }).catch(reject);
      void child.once("tauri://error",event=>reject(new Error(String(event.payload)))).catch(reject);
    });
  })();
  openingWindows.set(label,opening);
  try { await opening; }
  finally { if (openingWindows.get(label) === opening) openingWindows.delete(label); }
}
