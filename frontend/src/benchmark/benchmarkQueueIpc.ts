import { useEffect } from "react";
import { handleAppCommand } from "../appCommands";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api } from "../api";
import { readProjectBenchmarkInput } from "../gameBenchmarkWindow";
import { readGameBenchmarkHistory } from "../gameTextBenchmark";
import { loadLocalModelProfiles, resolveFeatureLlm } from "../modelPresets";
import { gameLocalModelConnection } from "../unityTranslation";
import { benchmarkRunner } from "./benchmarkRunner";
import { controlBenchmarkQueue } from "./benchmarkQueueControl";
import { createBenchmarkQueueApi, QueueError } from "./benchmarkQueueApi";
import { ollamaRequestContext } from "../ollamaContext";
import type { BenchmarkRequest } from "./benchmarkRunner";
import { benchmarkLocalEndpoint } from "./benchmarkLocalEndpoint";

const loopback=(raw:string)=>{
  try{const url=new URL(raw);return ["http:","https:"].includes(url.protocol)&&["localhost","127.0.0.1","[::1]"].includes(url.hostname);}
  catch{return false;}
};
type FormalQueueHandler=(request:unknown)=>Promise<unknown>;
let formalHandler:FormalQueueHandler|undefined;
/** The formal workflow module owns its schema, state and allowed operations. */
export function registerFormalQueueHandler(handler:FormalQueueHandler) {
  if(formalHandler)throw new Error("正式工作流接口已经注册");
  formalHandler=handler;
  return()=>{if(formalHandler===handler)formalHandler=undefined;};
}
export async function validateLocalModels(requests:readonly BenchmarkRequest[]) {
  const settings=await api.getSettings();
  let ollama:Promise<string[]>|undefined;
  for(const request of requests) {
    if(request.step==="jasna")continue;
    for(const config of [...request.configs,...Object.values(request.roundConfigs??{}).flat()]) {
      if(!config.models.text.id&&["translate","review","imageTranslate"].includes(request.step))throw new QueueError("MODEL_NOT_CONFIGURED","本机测试需要显式本地模型");
      if(config.localApiUrl) {
        if(request.step!=="translate"||config.localOllama)throw new QueueError("INVALID_PLAN","测试地址覆盖仅用于已配置模型的正文翻译及初译复核");
        benchmarkLocalEndpoint(config.localApiUrl);
        for(const model of new Set([config.models.text.id,config.models.dialogue.id,config.models.names.id,config.reviewModel].filter((id):id is string=>!!id))) {
          if(!resolveFeatureLlm(settings,model).apiUrl?.trim())throw new QueueError("MODEL_UNAVAILABLE","测试模型尚未配置："+model);
        }
        continue;
      }
      if(request.step==="translate"&&config.semanticReview!==false&&(config.semanticReview||config.reviewModel)) {
        const model=config.reviewModel;
        if(!model)throw new QueueError("MODEL_NOT_CONFIGURED","语义复核需要显式复核模型");
        if(config.localOllama)throw new QueueError("INVALID_PLAN","直接 Ollama 模式不支持语义复核");
        // The review request uses this resolver, even when the body uses a separate local profile.
        const {apiUrl}=resolveFeatureLlm(settings,model);
        if(!apiUrl?.trim())throw new QueueError("MODEL_UNAVAILABLE","复核模型未配置可用端点："+model);
        if(!loopback(apiUrl))throw new QueueError("LOCAL_MODEL_REQUIRED","语义复核需要已配置的回环模型端点："+model);
      }
      const models=new Set([config.models.text.id,config.models.dialogue.id,config.models.names.id,
        request.step==="translate"?undefined:config.reviewModel,request.step==="mosaicScreen"?config.mosaic?.screenVisionModel:undefined,
        ...(request.step==="mosaicRefine"?[config.mosaic?.refineModel,config.mosaic?.refineGuardModel]:[])].filter((id):id is string=>!!id));
      for(const model of models) {
        if(config.localOllama) {
          const url=localStorage.getItem("llmchat-ollama-url")||"http://127.0.0.1:11434/v1/chat/completions";
          if(!loopback(url)||!ollamaRequestContext(url).ollamaNative)throw new QueueError("LOCAL_MODEL_REQUIRED","Ollama测试须使用已配置的本机Ollama地址");
          ollama??=api.listOllamaModels("",url);
          let names:string[];
          try{names=await ollama;}catch{throw new QueueError("MODEL_UNAVAILABLE","无法连接本机Ollama或读取模型列表");}
          if(!names.includes(model))throw new QueueError("MODEL_UNAVAILABLE","本机Ollama中未安装模型："+model);
        } else {
          const connection=resolveFeatureLlm(settings,model);
          const local=loadLocalModelProfiles()[model]&&gameLocalModelConnection(model);
          if(!loopback(connection.apiUrl)||(local&&!loopback(local.apiUrl)))throw new QueueError("LOCAL_MODEL_REQUIRED","本机队列接口需要已配置的回环模型端点："+model);
        }
      }
    }
  }
}

export function useBenchmarkQueueIpc() {
  useEffect(()=>{
    if(!isTauri()||getCurrentWindow().label!=="main")return;
    const handle=createBenchmarkQueueApi({runner:benchmarkRunner,getInput:readProjectBenchmarkInput,
      validateModels:validateLocalModels,control:controlBenchmarkQueue,history:()=>readGameBenchmarkHistory(),storage:localStorage});
    let disposed=false,remove:(()=>void)|undefined;
    void listen<{id:string;request:unknown}>("benchmark-queue-request",event=>{
      if(disposed)return;
      const request=event.payload.request as {operation?:unknown};
      const formal=typeof request?.operation==="string"&&request.operation.startsWith("formal-");
      const work=request?.operation === "formal-app" ? handleAppCommand(request) : formal
        ?formalHandler?formalHandler(request):Promise.resolve({version:1,ok:false,error:{code:"FORMAL_NOT_READY",message:"正式工作流接口尚未就绪"}})
        :handle(request);
      void work.then(reply=>invoke("benchmark_queue_reply",{id:event.payload.id,reply})).catch(error=>
        invoke("benchmark_queue_reply",{id:event.payload.id,reply:{version:1,ok:false,error:{code:"OPERATION_FAILED",message:String(error)}}}).catch(console.error));
    }).then(async unlisten=>{
      if(disposed){unlisten();return;}
      remove=unlisten;
      await invoke("benchmark_queue_ready",{ready:true});
      if(disposed)await invoke("benchmark_queue_ready",{ready:false});
    }).catch(console.error);
    return()=>{disposed=true;remove?.();void invoke("benchmark_queue_ready",{ready:false}).catch(console.error);};
  },[]);
}
