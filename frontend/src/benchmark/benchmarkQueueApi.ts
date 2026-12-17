import { readTextTaskPlan } from "./benchmarkTaskPlan";
import { readJasnaTaskConfigs, readMosaicTaskPlan } from "./benchmarkTaskPlan";
import { resolveJasnaTaskSamples, readJasnaSampleSelection } from "./jasnaTaskImport";
import { readDatasetCatalog } from "./trainingDatasets";
import { readImageBenchmarkDetails } from "./imageBenchmarkHistory";
import { readBenchmarkTextDetails } from "./benchmarkTextArchive";
import { summarizeRun } from "./benchmarkCompare";
import { imageBenchmarkSteps, type ImageBenchmarkStep } from "../gameImageBenchmark";
import { normalizeGameOcrInputBudget } from "../gameImageRecognitionInput";
import { readMosaicSettings } from "../gameMosaic";
import type { BenchmarkInput, BenchmarkSnapshot, BenchmarkRequest } from "./benchmarkRunner";
import type { QueueControlCommand, TaskControlCommand } from "./benchmarkQueueControl";
import type { BenchmarkConfig, BenchmarkResult } from "../gameTextBenchmark";
import { redactRuntimeMessage } from "../runtimeLog";

export const benchmarkQueueProtocolVersion=1;
export const benchmarkQueueMaxBytes=8*1024*1024;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const receiptPrefix="llmchat-benchmark-ipc-receipt-v1:";
const taskOperations = { start: "benchmark-start", stop: "benchmark-stop", remove: "benchmark-remove" } as const;
const mutationsWithReceipt = ["import", "start-all", "pause-all", ...Object.keys(taskOperations)];
const operations = ["capabilities", "status", "validate", "results", ...mutationsWithReceipt];
type Request={version:number;requestId:string;operation:string;scope?:string;plan?:string;taskId?:string;runId?:string;offset?:number;limit?:number;selection?:"keep"|"replace"};
type Receipt={hash:string;scope:string;taskIds:string[];state:"processing"|"saved"};
type Runner={
  snapshot:()=>BenchmarkSnapshot;bindProject:(input:BenchmarkInput)=>void;
  enqueue:(input:BenchmarkInput,requests:BenchmarkRequest[],options:{deferStart:boolean;taskIds:string[];beforeAppend:()=>void})=>Promise<unknown>;
  savedTaskIds:()=>string[];requestFor:(id:string)=>BenchmarkRequest|undefined;
};
export type BenchmarkQueueApiDependencies={
  runner:Runner;getInput:()=>BenchmarkInput|undefined;
  validateModels:(requests:readonly BenchmarkRequest[])=>Promise<void>;
  control:(kind:QueueControlCommand|TaskControlCommand,taskId?:string)=>unknown;
  history:()=>Promise<BenchmarkResult[]>;storage:Pick<Storage,"getItem"|"setItem"|"removeItem">;
};
export class QueueError extends Error { constructor(readonly code:string,message:string){super(message);} }
function fail(code:string,message:string):never{throw new QueueError(code,message);}
function numeric(value:unknown):unknown {
  if(typeof value==="number")return Number.isFinite(value)?value:null;
  if(!value||typeof value!=="object"||Array.isArray(value))return undefined;
  return Object.fromEntries(Object.entries(value).flatMap(([key,item])=>{const n=numeric(item);return n===undefined?[]:[[key,n]];}));
}
function performanceForExport(p:BenchmarkResult["performance"]) {
  return {beginTime:p.beginTime,endedAt:p.endedAt,elapsedMs:p.elapsedMs,
    timing:numeric(p.timing),wallTiming:numeric(p.wallTiming),
    models:Object.values(p.models).map(model=>({model:model.model,concurrency:model.concurrency,requests:model.requests,
      tokens:model.tokens,generationTokens:model.generationTokens,requestMs:model.requestMs,generationMs:model.generationMs,
      outcomes:numeric(model.outcomes),usage:numeric(model.usage)}))};
}
export function exportBenchmarkQueueRuns(runs:readonly BenchmarkResult[],id:string) {
  return runs.filter(run=>run.performance.benchmark?.queueId===id).map(run=>{
    const benchmark = run.performance.benchmark;
    const config = benchmark?.config as BenchmarkConfig | undefined;
    const { delivered, deliveredPerSecond, successRate } = summarizeRun(run);
    return {
      runId:run.performance.taskId,imageDetails:benchmark?.imageDetails===true,textDetails:benchmark?.textDetails===true,
      ...(benchmark?.reviewOnly ? { reviewOnly: true, textTiming: numeric(benchmark.textTiming) } : {}),
      imageOcrBudget:run.performance.step==="recognize" && config?.models?.text?.id
        ? normalizeGameOcrInputBudget(config.imageOcrBudget) : undefined,
      round:run.round,label:run.label,status:run.status,selected:run.selected,
      delivered, deliveredPerSecond, completionRate: successRate,
      translated:run.translated,failed:run.failed,detail:run.detail?redactRuntimeMessage(run.detail):undefined,
      summary:run.summary?redactRuntimeMessage(run.summary):undefined,performance:performanceForExport(run.performance),
    };
  });
}
function parseRequest(raw:unknown):Request {
  if(!raw||typeof raw!=="object"||Array.isArray(raw))fail("INVALID_REQUEST","请求须为JSON对象");
  const r=raw as Request;
  if(r.version!==1)fail("UNSUPPORTED_VERSION","只支持测试队列协议版本1");
  if(typeof r.requestId!=="string"||!uuid.test(r.requestId))fail("INVALID_REQUEST","requestId须为UUID");
  if(!operations.includes(r.operation))
    fail("UNSUPPORTED_OPERATION","不支持的测试队列操作");
  if(Object.keys(r).some(key=>!["version","requestId","operation","scope","plan","taskId","selection","runId","offset","limit"].includes(key)))
    fail("INVALID_REQUEST","请求含未支持的字段");
  if(new TextEncoder().encode(JSON.stringify(r)).length>benchmarkQueueMaxBytes)fail("INPUT_TOO_LARGE","请求不能超过8MiB");
  if(["validate","import"].includes(r.operation)&&typeof r.plan!=="string")fail("INVALID_PLAN","缺少配置单文本");
  if(r.plan!==undefined&&!["validate","import"].includes(r.operation))fail("INVALID_REQUEST","该操作不接受配置单");
  if(r.scope!==undefined&&(typeof r.scope!=="string"||r.scope.length>4096))fail("INVALID_REQUEST","工程标识无效");
  if((r.operation==="results"||Object.hasOwn(taskOperations,r.operation))&&(typeof r.taskId!=="string"||!uuid.test(r.taskId)))fail("INVALID_TASK_ID","测试任务ID无效");
  if(r.runId!==undefined&&(typeof r.runId!=="string"||!uuid.test(r.runId)))fail("INVALID_RUN_ID","运行编号无效");
  if((r.offset!==undefined&&(!Number.isSafeInteger(r.offset)||r.offset<0))||
     (r.limit!==undefined&&(!Number.isSafeInteger(r.limit)||r.limit<1||r.limit>100)))fail("INVALID_PAGE","分页参数无效，每页最多100项");
  return r;
}

function registeredDataset(value: unknown) {
  const entry=readDatasetCatalog().find(item=>item.workId===value||item.path===value);
  if(typeof value!=="string"||!entry)fail("UNKNOWN_DATASET","请先在应用的数据集列表登记样本集");
  return entry.path;
}
async function parsePlan(raw:string,input:BenchmarkInput,choice:Request["selection"],storage:BenchmarkQueueApiDependencies["storage"]):Promise<BenchmarkRequest[]> {
  const file=JSON.parse(raw);
  if(file?.kind==="llmchat-text-test-plan"){
    if(file.version!==1)fail("UNSUPPORTED_PLAN_VERSION","只支持正文配置单版本1");
    const requests=readTextTaskPlan(raw,input.scope,input.current,input.models);
    if(file.reviewSamples!==undefined&&file.step!==undefined&&file.step!=="translate")fail("INVALID_PLAN","初译复核仅用于正文翻译测试");
    if(requests.some(request=>request.configs.some(config=>config.localApiUrl))&&file.step!==undefined&&file.step!=="translate")fail("INVALID_PLAN","测试地址覆盖仅用于正文翻译及初译复核");
    if(file.step===undefined||file.step==="translate")return requests;
    if(file.step!=="screen")fail("UNSUPPORTED_STEP","文本计划仅支持screen及translate");
    if(requests.some(request=>request.configs.some(config=>config.localOllama)))fail("INVALID_PLAN","文本筛选使用工程中配置的本地模型");
    return requests.map(request=>({...request,step:"screen"}));
  }
  if(file?.format==="llmchat-jasna-presets"){
    if(choice!=="keep"&&choice!=="replace")fail("SELECTION_REQUIRED","请明确选择保留现有图片或使用配置单样本");
    const configs=readJasnaTaskConfigs(raw,input.current);
    const safeFlags=new Set(["--batch-size","--fp16","--no-progress","--log-level","--sd15-variants","--sd15-freeu","--detection-model","--detection-score-threshold","--image-restoration-model-name","--sd15-steps","--sd15-strength","--sd15-seed"]);
    for(const preset of file.presets)for(const [flag,value] of Object.entries(preset.options?.cli??{})) {
      if(!safeFlags.has(flag))fail("UNSUPPORTED_OPTION","本机批测不接受该CLI选项："+flag);
      if(flag==="--detection-model"&&!/^[\w-]{1,80}$/.test(String(value)))fail("INVALID_PLAN","检测模型只接受模型名称");
    }
    let paths:string[], sampleSetPath:string|undefined, rounds:number,sampleLimit:number;
    if(choice==="replace"){
      const selection=readJasnaSampleSelection(raw);
      if(!selection)fail("NO_SAMPLES","替换选择需要配置单中的sampleSelection");
      sampleSetPath=registeredDataset(selection.dataset);
      paths=(await resolveJasnaTaskSamples({...selection,dataset:sampleSetPath})).paths;
      rounds=selection.rounds??1;sampleLimit=0;
    }else{
      const saved=JSON.parse(storage.getItem("llmchat-game-benchmark:"+input.scope+":jasna")??"{}");
      paths=saved.imagePaths;sampleSetPath=saved.sampleSetPath||undefined;rounds=Number(saved.rounds??1);sampleLimit=Number(saved.sampleLimit??0);
      if(!Array.isArray(paths)||!paths.length)fail("NO_SAMPLES","请先在应用中保存 Jasna 图片队列");
    }
    return [{scope:input.scope,step:"jasna",configs,rounds,imagePaths:paths,sampleSetPath,sampleLimit}];
  }
  if(file?.kind==="llmchat-image-test-plan"){
    if(file.version!==1)fail("UNSUPPORTED_PLAN_VERSION","只支持图片测试配置单版本1");
    if(!input.images)fail("PROJECT_REQUIRED","当前工程没有图片工作台");
    if(!Array.isArray(file.tasks)||!file.tasks.length||file.tasks.length>24)fail("INVALID_PLAN","图片计划需要1至24个任务");
    const setup=input.images.setup;
    return file.tasks.map((row:Record<string,unknown>)=>{
      const step=row.step as ImageBenchmarkStep;
      if(!Object.hasOwn(imageBenchmarkSteps,step)||!Object.hasOwn(setup.steps,step))fail("UNSUPPORTED_STEP","工程不支持该图片步骤");
      if(Object.keys(row).some(key=>!["name","step","rounds","lanes","model","source","dataset","imageOcrBudget"].includes(key)))fail("INVALID_PLAN","图片任务包含不支持的参数");
      const model=row.model??setup.steps[step]??"",lanes=Number(row.lanes??1),rounds=Number(row.rounds??1);
      if(typeof row.name!=="string"||!row.name.trim()||typeof model!=="string"||model&&!input.models.includes(model)||
        ![1,2,4].includes(lanes)||!Number.isInteger(rounds)||rounds<1||rounds>100)fail("INVALID_PLAN","图片任务名称、模型、并发或轮次无效");
      if(!["project","dataset"].includes(String(row.source)))fail("INVALID_PLAN","请明确选择project或dataset");
      if(row.imageOcrBudget!==undefined&&(step!=="recognize"||!model||row.imageOcrBudget!=="original"&&row.imageOcrBudget!=="adaptive"))
        fail("INVALID_PLAN","视觉输入预算仅适用于大模型识字，可选 original 或 adaptive");
      const config={...input.current,id:crypto.randomUUID(),label:row.name,models:{text:{id:model,lanes},dialogue:{id:"",lanes},names:{id:"",lanes}},
        source:setup.source,target:setup.target,prompts:setup.prompts,skipTarget:setup.skipTarget,imageMode:step==="refine"?setup.refineMode??"precise":setup.mode,
        imageStrategy:setup.strategy,localLanes:lanes,imageConfidence:step==="refine"?setup.refineConfidence:setup.confidence,
        imageOcrBudget:step==="recognize"?normalizeGameOcrInputBudget(row.imageOcrBudget??setup.imageOcrBudget):undefined};
      return {scope:input.scope,step,rounds,configs:[config],sampleSetPath:row.source==="dataset"?registeredDataset(row.dataset):undefined};
    });
  }
  if(Array.isArray(file?.tasks)&&file.dataset&&!file.kind){
    if(!input.mosaicRoot)fail("PROJECT_REQUIRED","当前工程没有去码工作台");
    file.dataset=registeredDataset(file.dataset);
    if(file.tasks.some((task:{configs?:{screening?:{localModels?:unknown}}[]})=>task.configs?.some(c=>c.screening?.localModels)))fail("UNSUPPORTED_OPTION","外部配置单不能指定本地模型文件路径");
    return readMosaicTaskPlan(JSON.stringify(file),input.scope,input.current,readMosaicSettings(input.mosaicRoot),input.models);
  }
  if(file?.kind==="llmchat-mosaic-redraw-test-plan"&&file.version===1){
    if(!input.mosaicRoot)fail("PROJECT_REQUIRED","当前工程没有去码工作台");
    const mosaic=readMosaicSettings(input.mosaicRoot);
    const lanes=1,models={text:{id:"",lanes},dialogue:{id:"",lanes},names:{id:"",lanes}};
    return [{scope:input.scope,step:"mosaicRedraw",rounds:1,sampleSetPath:file.dataset?registeredDataset(file.dataset):undefined,
      configs:[{...input.current,id:crypto.randomUUID(),label:"重绘打码区域",models,mosaic:{...mosaic,selection:"checked",sampleLimit:0}}]}];
  }
  fail("UNSUPPORTED_PLAN","不支持该测试配置格式");
}

/** One instance per main WebView. Mutations serialize; status remains readable during pause. */
export function createBenchmarkQueueApi(deps:BenchmarkQueueApiDependencies) {
  let mutations:Promise<unknown>=Promise.resolve();
  const inflight=new Map<string,{body:string;result:Promise<unknown>}>();
  let pausing:Promise<unknown>|undefined;
  let pauseError:string|undefined;
  const project=(scope?:string)=>{
    const input=deps.getInput();
    if(!input)fail("NO_PROJECT","请在应用中打开对应游戏工程");
    if(scope!==undefined&&scope!==input.scope)fail("PROJECT_CHANGED","当前游戏工程与请求不符");
    deps.runner.bindProject(input);
    return input;
  };
  const status=()=>{
    const input=deps.getInput(),snapshot=deps.runner.snapshot(),saved=new Set(deps.runner.savedTaskIds());
    return {project:input?{scope:input.scope}:null,projectState:input?"ready":"no-project",
      state:pauseError?"pause-failed":pausing||snapshot.stopping?"pausing":snapshot.formalBusy&&snapshot.running?"waiting-formal":snapshot.running?"running":"idle",
      pauseError,
      formalBusy:snapshot.formalBusy,blockedTaskId:snapshot.blockedTaskId,
      jobs:snapshot.jobs.map(job=>({id:job.id,label:job.label,scope:job.requestScope,status:job.status,
        needsProject:!!job.needsProject,saved:saved.has(job.id),failure:job.failure?redactRuntimeMessage(job.failure):undefined,
        progress:job.progress?{phase:job.progress.phase,current:job.progress.current,total:job.progress.total,
          elapsedMs:job.progress.elapsedMs,configElapsedMs:job.progress.configElapsedMs,percent:job.progress.percent,
          round:job.progress.round,rounds:job.progress.rounds,failed:job.progress.failed}:undefined}))};
  };
  async function execute(r:Request) {
    if(r.operation==="capabilities")return {version:1,maxBytes:benchmarkQueueMaxBytes,
      operations,textPlan:{kind:"llmchat-text-test-plan",version:1,localModelsOnly:true,reviewSamples:true,reviewSamplePercent:true,localApiUrl:true},
      otherTypes:{jasna:{format:"llmchat-jasna-presets",selection:["keep","replace"]},mosaic:{versions:[1,2,3,4],redraw:"llmchat-mosaic-redraw-test-plan"},images:{kind:"llmchat-image-test-plan",steps:Object.keys(imageBenchmarkSteps)}},
      persistence:"应用原队列快照；导入请求回执按requestId持久化",
      results:"已归档运行结果、性能、有记录的逐条正文或逐图详情，不含配置凭证或任意文件读取"};
    if(r.operation==="status"){
      const input=deps.getInput();
      if(input)deps.runner.bindProject(input);
      return status();
    }
    if(r.operation==="results"){
      const runs=exportBenchmarkQueueRuns(await deps.history(),r.taskId!);
      if(!runs.length)fail("RESULT_NOT_ARCHIVED","该测试任务尚无已归档结果");
      if(r.runId){
        const run=runs.find(run=>run.runId===r.runId);
        if(!run)fail("RESULT_NOT_ARCHIVED","该任务中没有此运行归档");
        const offset=r.offset??0,limit=r.limit??20;
        if(run.textDetails){
          const page=await readBenchmarkTextDetails(r.taskId!,r.runId,offset,limit);
          return {taskId:r.taskId,runId:r.runId,state:"archived",kind:"text",...page};
        }
        if(!run.imageDetails)fail("RESULT_NOT_ARCHIVED","此运行仅保存汇总，没有逐条正文或逐图归档");
        const details=await readImageBenchmarkDetails(r.taskId!,r.runId);
        const items=details.samples.slice(offset,offset+limit).map((sample,i)=>{
          const result=details.results[offset+i];
          return {id:sample.id,file:sample.file,width:sample.width,height:sample.height,category:result?.category,
            status:result?.status,reason:result?.reason&&redactRuntimeMessage(result.reason),boxes:result?.boxes,
            outputs:result?.outputs,regions:result?.regions?.map(({box,text,confidence,translation,reason})=>({box,text,confidence,translation,reason}))};
        });
        return {taskId:r.taskId,runId:r.runId,state:"archived",offset,total:details.samples.length,items};
      }
      return {taskId:r.taskId,state:"archived",runs};
    }
    if (Object.hasOwn(taskOperations, r.operation)) {
      const operation = r.operation as keyof typeof taskOperations;
      const input = project(r.scope);
      const id = r.taskId!;
      const checkedJob = () => {
        const snapshot = deps.runner.snapshot();
        if (pausing || snapshot.stopping) fail("QUEUE_PAUSING", "正在保存并暂停，请稍后重试");
        const job = snapshot.jobs.find(item => item.id === id);
        if (!job) fail("TASK_NOT_FOUND", "队列中没有此测试任务");
        if (job.needsProject || job.requestScope !== input.scope) fail("PROJECT_REQUIRED", "请打开该测试任务对应的工程");
        const allowed = operation === "start" ? ["待开始", "已暂停"].includes(job.status)
          : operation === "stop" ? job.status === "运行中" : job.status !== "运行中";
        if (!allowed) fail("TASK_STATE_CONFLICT", "当前任务状态不支持此操作");
        if (operation === "remove" && snapshot.blockedTaskId === id)
          fail("TASK_CONFIRMATION_REQUIRED", "请先处理队列的启动确认");
        return job;
      };
      checkedJob();
      if (operation === "start") {
        const request = deps.runner.requestFor(id);
        if (!request) fail("TASK_NOT_FOUND", "找不到测试任务的配置");
        await deps.validateModels([request]);
        project(input.scope);
        checkedJob();
      }
      await deps.control(taskOperations[operation], id);
      return { taskId: id, accepted: true, ...status() };
    }
    if(r.operation==="pause-all"){
      if(!pausing) {
        pauseError=undefined;
        const work=Promise.resolve(deps.control("benchmark-pause-queue"));
        pausing=work.catch(error=>{pauseError=redactRuntimeMessage(String(error));}).finally(()=>{pausing=undefined;});
        void pausing.catch(()=>{});
      }
      return status();
    }
    if(r.operation==="start-all"){
      if(pausing||deps.runner.snapshot().stopping)fail("QUEUE_PAUSING","正在保存并暂停，请稍后再开始");
      const input=project(r.scope),snapshot=deps.runner.snapshot();
      const pending=snapshot.jobs.filter(job=>["待开始","等待","已暂停"].includes(job.status));
      if(!pending.length)return {taskId:null,...status()};
      if(pending.some(job=>job.needsProject||job.requestScope!==input.scope))fail("PROJECT_REQUIRED","请先打开队列任务对应的工程");
      await deps.validateModels(pending.map(job=>deps.runner.requestFor(job.id)!).filter(Boolean));
      project(input.scope);
      const current=deps.runner.snapshot();
      if(current.stopping||current.jobs.filter(job=>["待开始","等待","已暂停"].includes(job.status)).map(job=>job.id).join(",")!==pending.map(job=>job.id).join(","))
        fail("QUEUE_CHANGED","校验期间队列已变化，请刷新后重试");
      const id=await deps.control("benchmark-start-queue");
      return {taskId:id,...status()};
    }
    const input=project(r.scope);
    const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify([input.scope,r.plan,r.selection])));
    const hash=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,"0")).join("");
    const key=receiptPrefix+r.requestId.toLowerCase();
    let receipt:Receipt|undefined;
    try{const old=r.operation==="import"?deps.storage.getItem(key):null;receipt=old?JSON.parse(old):undefined;}catch{fail("RECEIPT_UNREADABLE","无法读取导入请求回执");}
    if(receipt&&(receipt.hash!==hash||receipt.scope!==input.scope))fail("REQUEST_ID_CONFLICT","同一requestId已用于不同配置或工程");
    if(receipt?.state==="saved")return {...receipt,replayed:true};
    let requests:BenchmarkRequest[];
    try{requests=await parsePlan(r.plan!,input,r.selection,deps.storage);}
    catch(error){if(error instanceof QueueError)throw error;fail("INVALID_PLAN",String(error));}
    await deps.validateModels(requests);
    project(input.scope);
    if(r.operation==="validate")return {state:"valid",scope:input.scope,tasks:requests.length};
    // Save ordinary archive-compatible UUIDs before enqueue; retries reuse these exact IDs.
    const ids=receipt?.taskIds??requests.map(()=>crypto.randomUUID());
    const write=(state:Receipt["state"])=>{
      try{deps.storage.setItem(key,JSON.stringify({hash,scope:input.scope,taskIds:ids,state}));}
      catch{fail("NOT_SAVED","无法保存导入请求回执；未自动开始，请检查存储空间");}
    };
    write("processing");
    const existing=new Set(deps.runner.snapshot().jobs.map(job=>job.id));
    if(!ids.every(id=>existing.has(id))) {
      if(receipt) {
        const archived=new Set((await deps.history()).map(run=>run.performance.benchmark?.queueId));
        const saved=new Set(deps.runner.savedTaskIds());
        if(ids.every(id=>archived.has(id)||saved.has(id))) {write("saved");return {state:"saved",taskIds:ids,replayed:true};}
        fail("IMPORT_INCOMPLETE","上次导入中断，请核对回执中的任务编号；未重复入队");
      }
      try {
        await deps.runner.enqueue(input,requests.map(request=>({...request,localIpcOnly:true})),{deferStart:true,taskIds:ids,beforeAppend:()=>project(input.scope)});
      } catch(cause) {
        if(!deps.runner.snapshot().jobs.some(job=>ids.includes(job.id)))deps.storage.removeItem(key);
        throw cause;
      }
    }
    const saved=new Set(deps.runner.savedTaskIds());
    if(!ids.every(id=>saved.has(id)))fail("NOT_SAVED","任务已入队但快照未保存，未自动开始；请保留requestId重试");
    write("saved");
    return {state:"saved",scope:input.scope,taskIds:ids,replayed:!!receipt};
  }
  return async(raw:unknown)=>{
    let r:Request;
    try{r=parseRequest(raw);}
    catch(error){const e=error as QueueError;return {version:1,ok:false,error:{code:e.code??"INVALID_REQUEST",message:e.message}};}
    try{
      let data:unknown;
      if(mutationsWithReceipt.includes(r.operation)) {
        const body=JSON.stringify(r),old=inflight.get(r.requestId);
        if(old&&old.body!==body)fail("REQUEST_ID_CONFLICT","同一requestId不能提交不同操作");
        if(old)data=await old.result;
        else {
          if(inflight.size>=1024)fail("REQUEST_LIMIT","本次应用会话的控制回执已达上限，请保留任务后重开应用");
          const work=mutations.catch(()=>{}).then(()=>execute(r));
          inflight.set(r.requestId,{body,result:work});mutations=work;
          // Imports have durable receipts. Control replies survive for the current WebView session.
          if(r.operation==="import")void work.finally(()=>inflight.delete(r.requestId)).catch(()=>{});
          data=await work;
        }
      } else data=await execute(r);
      return {version:1,requestId:r.requestId,ok:true,data};
    }catch(error){
      const e=error as QueueError;
      return {version:1,requestId:r.requestId,ok:false,error:{code:e.code??"QUEUE_OPERATION_FAILED",message:redactRuntimeMessage(String(e.message??error))}};
    }
  };
}
