import { useEffect, useRef } from "react";
import type { JasnaConfig, JasnaOptions } from "./jasna";
import { openJasnaAuxiliaryWindow } from "./jasnaHistoryWindow";

export const isJasnaSchemeWindow = new URLSearchParams(window.location.search).has("jasna-scheme");
export const jasnaSchemeScope = new URLSearchParams(window.location.search).get("jasna-scope") || "";
export const jasnaSchemeTitle = jasnaSchemeScope ? "Jasna 测试任务配置" : "Jasna 方案测试配置";
const channelName=(scope:string)=>"llmchat-jasna-scheme-configuration"+(scope?":"+scope:"");
export type JasnaSchemeSetup={options:JasnaOptions;config:JasnaConfig};
type Request={type:"request";id:string;action:"load"|"save";value?:JasnaSchemeSetup};
export function useJasnaSchemeHost(actions:{load:()=>Promise<JasnaSchemeSetup>;save:(value:JasnaSchemeSetup)=>void},scope="") {
  const latest=useRef(actions);latest.current=actions;
  useEffect(()=>{
    const channel=new BroadcastChannel(channelName(scope));
    channel.onmessage=async event=>{
      const request=event.data as Request;if(request?.type!=="request")return;
      try {
        let value:JasnaSchemeSetup|undefined;
        if(request.action==="load")value=await latest.current.load();
        else if(request.action==="save" && request.value)latest.current.save(request.value);
        else throw new Error("不支持的配置操作");
        channel.postMessage({type:"response",id:request.id,value});
      }catch(error){channel.postMessage({type:"response",id:request.id,error:String(error)});}
    };
    return()=>channel.close();
  },[scope]);
}
export async function requestJasnaScheme(action:Request["action"],value?:JasnaSchemeSetup):Promise<JasnaSchemeSetup|undefined> {
  const channel=new BroadcastChannel(channelName(jasnaSchemeScope)),id=crypto.randomUUID();
  try {
    return await new Promise((resolve,reject)=>{
      const timer=window.setTimeout(()=>reject(new Error("无法联系测试页面，请确认原页面仍然打开")),10000);
      channel.onmessage=event=>{
        if(event.data?.type!=="response"||event.data.id!==id)return;
        clearTimeout(timer);
        if(event.data.error)reject(new Error(event.data.error));else resolve(event.data.value);
      };
      channel.postMessage({type:"request",id,action,value} satisfies Request);
    });
  }finally{channel.close();}
}
export function openJasnaSchemeConfiguration(scope="") {
  return openJasnaAuxiliaryWindow(scope?"jasna-task-configuration-"+scope:"jasna-scheme-configuration",
    "index.html?jasna-scheme=1"+(scope?"&jasna-scope="+encodeURIComponent(scope):""),scope?"Jasna 测试任务配置":"Jasna 方案测试配置");
}
