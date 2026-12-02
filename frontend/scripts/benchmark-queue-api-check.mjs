import assert from "node:assert/strict";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { createRequire } from "node:module";

// The real runner drives the queue. Only model work, archive IO and the browser
// environment are replaced. This process cannot connect to a running desktop.
const src=fileURLToPath(new URL("../src/",import.meta.url));
const runnerFile=new URL("../src/benchmark/benchmarkRunner.ts",import.meta.url);
const mock=new Map();
globalThis.window=globalThis;
globalThis.localStorage={getItem:k=>mock.get(k)??null,setItem:(k,v)=>mock.set(k,v),removeItem:k=>mock.delete(k)};
const recorded=[],archives=[],executedBudgets=new Map();
let blockFirst=true;
globalThis.worker=async(job,context)=>{
  recorded.push(job.id);
  executedBudgets.set(job.id,job.imageOcrBudget);
  if(blockFirst) {
    blockFirst=false;
    await new Promise((_,reject)=>context.signal.addEventListener("abort",()=>reject(Error("pause")),{once:true}));
  }
  return job.label==="failure"?1:0;
};
const binary=await build({
  stdin:{resolveDir:src,loader:"ts",contents:[
    'export * from "./benchmark/benchmarkQueueApi";',
    'export * from "./benchmark/benchmarkRunner";',
    'export * from "./benchmark/benchmarkQueueControl";',
    'export {sameBenchmarkConfig} from "./benchmark/benchmarkRoundPlan";',
  ].join("\n")},bundle:true,write:false,format:"esm",platform:"node",
  plugins:[{name:"isolated-workers",setup(b){
    b.onLoad({filter:/benchmarkRunner\.ts$/},()=>{
      const raw=readFileSync(runnerFile,"utf8");
      const start=raw.indexOf("async function prepareJob("),end=raw.indexOf("const jobs: QueuedJob[]",start);
      assert.ok(start>0&&end>start);
      return {loader:"ts",contents:raw.slice(0,start)+
        'async function prepareJob(input,request){return {count:1,scope:input.scope,runScope:"test",checkpointId:()=>undefined,cleanup(){},run:ctx=>globalThis.worker({id:ctx.id,label:request.configs[0].label,imageOcrBudget:request.configs[0].imageOcrBudget},ctx)}}\n'+
        raw.slice(end)+'\nexport function setFormal(state){formalWorkflows.set("formal",{id:"formal",game:"fixture",label:"formal",state});publish();pumpQueue()}\nexport {loadPausedTasks};'};
    });
    const modules=[
      [/benchmarkQueueIpc\.ts$/,'export const validateLocalModels=async()=>{};'],
      [/gameModelPerformance\.ts$/,'export const flushGamePerformanceArchive=async()=>{};export const gameDuration=String;export const stepPerformance=()=>({});export const beginGameStep=()=>{};export const finishGameStep=()=>{};export const clearGamePerformance=()=>{};'],
      [/gameTextBenchmark\.ts$/,'export const benchmarkRoles=["text","dialogue","names"];export const groupBenchmarkTasks=()=>[];export const readGameBenchmarkHistory=()=>[];'],
      [/gameImageBenchmark\.ts$/,'export const imageBenchmarkRows=()=>[];export const imageBenchmarkSteps=Object.fromEntries(["filter","refine","recognize","imageTranslate","review","render"].map(key=>[key,{title:key}]));'],
      [/gameMosaicBenchmark\.ts$/,'export const captureMosaicBenchmark=()=>({});export const mosaicBenchmarkSteps={mosaicScreen:"screen",mosaicRefine:"refine",mosaicRedraw:"redraw"};'],
      [/gameMosaic\.ts$/,'export const readMosaicSettings=()=>({});'],
      [/trainingDatasets\.ts$/,'export const readDatasetCatalog=()=>[{workId:"set",path:"C:/fixture/manifest.json"}];'],
      [/jasnaTaskImport\.ts$/,'export const readJasnaSampleSelection=raw=>JSON.parse(raw).sampleSelection;export const resolveJasnaTaskSamples=async()=>({paths:["fixture.png"]});'],
      [/jasnaPresets\.ts$/,'export const readJasnaPresetFile=file=>file.presets;'],
      [/jasna\.ts$/,'export const loadJasnaConfig=async()=>({});'],
      [/gameMosaicCandidateInputs\.ts$/,'export const validateMosaicLocalModels=()=>{};'],
      [/gameMosaicScreening\.ts$/,'export const normalizeMosaicScreening=v=>v;'],
      [/runtimeLog\.ts$/,'export const redactRuntimeMessage=String;export const logRuntimeError=()=>{};'],
      [/appClose\.ts$/,'export const registerAppCloseGuard=async()=>()=>{};'],
      [/AppNotice\.tsx$/,'export const showAppNotice=()=>{};'],
      [/gameMosaicRefine\.ts$/,'export const clearMosaicReviews=()=>{};'],
      [/gameImageScreening\.ts$/,'export const clearGameImageRefinement=()=>{};'],
      [/imageBenchmarkHistory\.ts$/,'export const readImageBenchmarkDetails=()=>globalThis.imageDetails;'],
    ];
    for(const [filter,contents] of modules)b.onLoad({filter},()=>({contents,loader:"ts"}));
  }}],
});
const moduleUrl="data:text/javascript;base64,"+Buffer.from(binary.outputFiles[0].text).toString("base64");
const lib=await import(moduleUrl);
const {benchmarkRunner:runner,createBenchmarkQueueApi,controlBenchmarkQueue}=lib;
const scope="fixture",current={source:"ja",target:"zh-CN",prompts:{},wrap:"keep",modelIds:{}};
let input={scope,current,models:["local"],getWorkload:()=>({entries:[],selected:[]}),onMessage(){},
  images:{setup:{steps:{filter:"local",refine:"local",recognize:"local",imageTranslate:"local",review:"local",render:"local"},source:"ja",target:"zh-CN"},getWorkload:()=>({})},
  mosaicRoot:"fixture"};
let modelFailure=false;
const deps={runner,getInput:()=>input,validateModels:async()=>{if(modelFailure)throw new lib.QueueError("MODEL_UNAVAILABLE","model missing");},
  control:controlBenchmarkQueue,storage:localStorage,history:async()=>archives};
let api=createBenchmarkQueueApi(deps);
const cmd=(operation,args={})=>api({version:1,requestId:crypto.randomUUID(),operation,...args});
const textPlan=JSON.stringify({kind:"llmchat-text-test-plan",version:1,samples:["一"],tasks:Array.from({length:12},(_,i)=>({name:i===11?"failure":"task"+i,model:"local"}))});
assert.equal((await cmd("validate",{plan:"{}"})).error.code,"UNSUPPORTED_PLAN");
assert.equal((await cmd("validate",{scope:"wrong",plan:textPlan})).error.code,"PROJECT_CHANGED");
assert.equal((await cmd("validate",{plan:textPlan.replace('"version":1','"version":2')})).error.code,"UNSUPPORTED_PLAN_VERSION");
modelFailure=true;assert.equal((await cmd("import",{plan:textPlan})).error.code,"MODEL_UNAVAILABLE");modelFailure=false;
assert.equal((await cmd("validate",{plan:textPlan})).data.tasks,12);
const requestId=crypto.randomUUID();
const responses=await Promise.all([cmd("import",{plan:textPlan,requestId}),cmd("import",{plan:textPlan,requestId})]);
const ids=responses[0].data.taskIds;
assert.deepEqual(responses[1].data.taskIds,ids);assert.equal(ids.length,12);
assert.deepEqual(runner.savedTaskIds(),ids);assert.deepEqual(recorded,[]);
// A fresh main WebView sees only the saved snapshots until the project rebinds.
const recovered=(await import(moduleUrl+"#reopened")).benchmarkRunner;
recovered.bindProject({...input,scope:"other"});
assert.ok(recovered.snapshot().jobs.every(job=>job.needsProject));
assert.equal(recovered.startQueue(),null);
recovered.bindProject(input);
assert.deepEqual(recovered.snapshot().jobs.filter(job=>!job.needsProject).map(job=>job.id),ids);
api=createBenchmarkQueueApi(deps);
assert.equal((await cmd("import",{plan:textPlan,requestId})).data.replayed,true);
assert.equal((await cmd("import",{plan:textPlan+" ",requestId})).error.code,"REQUEST_ID_CONFLICT");
lib.setFormal("running");
await Promise.all([cmd("start-all"),cmd("start-all")]);assert.deepEqual(recorded,[]);
assert.equal((await cmd("status")).data.state,"waiting-formal");
lib.setFormal("unfinished");await delay(5);assert.deepEqual(recorded,[ids[0]]);
const pause=await cmd("pause-all");assert.ok(pause.ok);
await delay(10);
assert.equal(runner.snapshot().formalJobs[0].state,"unfinished");
assert.equal(runner.snapshot().jobs.find(j=>j.id===ids[0]).status,"已暂停");
await cmd("start-all");await delay(20);
// Paused jobs retain the runner's existing placement at the tail.
assert.deepEqual(recorded,[ids[0],...ids.slice(1),ids[0]]);
assert.equal(runner.snapshot().jobs.find(j=>j.id===ids[11]).status,"失败");
await cmd("start-all");assert.equal(recorded.length,13);
archives.push({label:"archived",round:1,status:"完成",performance:{elapsedMs:25,models:{},benchmark:{queueId:ids[0],config:{apiKey:"SECRET"}}}});
const exported=await cmd("results",{taskId:ids[0]});assert.ok(exported.ok);assert.ok(!JSON.stringify(exported).includes("SECRET"));
assert.equal((await cmd("results",{taskId:ids[0],runId:crypto.randomUUID()})).error.code,"RESULT_NOT_ARCHIVED");
assert.equal((await cmd("results",{taskId:"../outside"})).error.code,"INVALID_TASK_ID");
assert.equal((await cmd("start",{taskId:ids[11]})).error.code,"TASK_STATE_CONFLICT");
archives.push({label:"failed",round:1,status:"失败",performance:{elapsedMs:20,models:{},benchmark:{queueId:ids[11]}}});
assert.ok((await cmd("remove",{taskId:ids[11]})).ok);
assert.equal((await cmd("results",{taskId:ids[11]})).data.runs[0].status,"失败","removal retains the archive");
const single=JSON.stringify({kind:"llmchat-text-test-plan",version:1,samples:["一"],tasks:[{name:"first",model:"local"},{name:"second",model:"local"}]});
const extra=(await cmd("import",{plan:single})).data.taskIds;
modelFailure=true;
assert.equal((await cmd("start",{taskId:extra[1]})).error.code,"MODEL_UNAVAILABLE");
modelFailure=false;
blockFirst=true;
assert.ok((await cmd("start",{taskId:extra[1]})).ok);
assert.equal(recorded.at(-1),extra[1],"explicit single start gets priority");
assert.equal((await cmd("remove",{taskId:extra[1]})).error.code,"TASK_STATE_CONFLICT");
assert.ok((await cmd("stop",{taskId:extra[1]})).ok);await delay(10);
assert.equal(runner.snapshot().jobs.find(j=>j.id===extra[1]).status,"已暂停");
assert.ok((await cmd("start",{taskId:extra[1]})).ok);await delay(10);
await cmd("start-all");await delay(10);assert.equal(recorded.at(-1),extra[0]);
const mosaic={version:4,dataset:"set",tasks:[{step:"mosaicScreen",source:"dataset-all",configs:[{name:"local",screening:{modelConcurrency:1}}]}]};
assert.ok((await cmd("validate",{plan:JSON.stringify(mosaic)})).ok);
mosaic.tasks[0].configs[0].screening.localModels={eva:{modelPath:"C:/other.onnx"}};
assert.equal((await cmd("validate",{plan:JSON.stringify(mosaic)})).error.code,"UNSUPPORTED_OPTION");
assert.ok((await cmd("validate",{plan:JSON.stringify({kind:"llmchat-mosaic-redraw-test-plan",version:1,dataset:"set"})})).ok);
for(const step of Object.keys(input.images.setup.steps)) {
  const plan=JSON.stringify({kind:"llmchat-image-test-plan",version:1,tasks:[{step,name:step,source:"dataset",dataset:"set"}]});
  assert.ok((await cmd("validate",{plan})).ok,step);
  assert.equal((await cmd("validate",{plan:plan.replace('"set"','"C:/external"')})).error.code,"UNKNOWN_DATASET");
}
const ocrPlan = tasks => JSON.stringify({kind:"llmchat-image-test-plan",version:1,tasks:tasks.map(fields=>({
  step:"recognize",name:"视觉识字",source:"project",model:"local",...fields,
}))});
for (const fields of [{imageOcrBudget:["adaptive"]},{model:"",imageOcrBudget:"original"},{step:"refine",imageOcrBudget:"adaptive"}])
  assert.equal((await cmd("validate",{plan:ocrPlan([fields])})).error.code,"INVALID_PLAN");
input.images.setup.imageOcrBudget = "adaptive";
const budgetJobs = (await cmd("import",{plan:ocrPlan([{imageOcrBudget:"original"},{imageOcrBudget:"adaptive"},{}])})).data.taskIds;
input.images.setup.imageOcrBudget = "original";
const budgets = ["original","adaptive","adaptive"];
const restoredBudgets = (await import(moduleUrl+"#ocr-budget")).benchmarkRunner;
restoredBudgets.bindProject(input);
assert.deepEqual(budgetJobs.map(id=>restoredBudgets.requestFor(id).configs[0].imageOcrBudget),budgets);
const priorConfig = runner.requestFor(budgetJobs[0]).configs[0];
assert.ok(lib.sameBenchmarkConfig("recognize",priorConfig,{...priorConfig,imageOcrBudget:undefined}));
assert.ok(!lib.sameBenchmarkConfig("recognize",priorConfig,{...priorConfig,imageOcrBudget:"adaptive"}));
for (const [index,id] of budgetJobs.entries()) {
  assert.ok((await cmd("start",{taskId:id})).ok);
  await delay(10);
  assert.equal(executedBudgets.get(id),budgets[index]);
}
const ocrRun = crypto.randomUUID();
archives.push({label:"OCR archive",round:1,status:"完成",performance:{taskId:ocrRun,step:"recognize",elapsedMs:25,models:{},
  benchmark:{imageDetails:true,queueId:budgetJobs[1],config:{...priorConfig,imageOcrBudget:"adaptive"}}}});
assert.equal((await cmd("results",{taskId:budgetJobs[1]})).data.runs[0].imageOcrBudget,"adaptive");
globalThis.imageDetails = {samples:[{id:"x",file:"menu.png",width:80,height:40}],
  results:{0:{regions:[{text:"保存",confidence:90.39},{text:"低分",confidence:0},{text:"旧档"}]}}};
const ocrPage = await cmd("results",{taskId:budgetJobs[1],runId:ocrRun});
assert.deepEqual(ocrPage.data.items[0].regions.map(row=>row.confidence),[90.39,0,undefined]);
const jasna={format:"llmchat-jasna-presets",version:1,presets:[{name:"preset",options:{}}],sampleSelection:{dataset:"C:/fixture/manifest.json"}};
const plan=JSON.stringify(jasna);
assert.equal((await cmd("validate",{plan})).error.code,"SELECTION_REQUIRED");
assert.ok((await cmd("validate",{plan,selection:"replace"})).ok);
assert.equal((await cmd("validate",{plan,selection:"keep"})).error.code,"NO_SAMPLES");
localStorage.setItem("llmchat-game-benchmark:fixture:jasna",JSON.stringify({imagePaths:["selected.png"]}));
assert.ok((await cmd("validate",{plan,selection:"keep"})).ok);
jasna.presets[0].options.cli={"--post-export-command":"bad"};
assert.equal((await cmd("validate",{plan:JSON.stringify(jasna),selection:"replace"})).error.code,"UNSUPPORTED_OPTION");
input=undefined;assert.equal((await cmd("validate",{plan:textPlan})).error.code,"NO_PROJECT");
const dialog=readFileSync(new URL("../src/components/GameTextBenchmarkDialog.tsx",import.meta.url),"utf8");
const contents=dialog.slice(dialog.indexOf("function BenchmarkQueueContents("),dialog.indexOf("function GameBenchmarkPage("));
const view=await build({stdin:{resolveDir:src,loader:"tsx",contents:
  'import React from "react";import {renderToStaticMarkup} from "react-dom/server";'+
  'const BenchmarkQueueDetails=()=>null,StatusBadge=({children})=><span>{children}</span>;'+contents+
  'export const render=status=>renderToStaticMarkup(<BenchmarkQueueContents onShow={()=>{}} onControl={()=>{}} snapshot={{formalJobs:[],jobs:[{id:"sample",step:"translate",label:"正文",status,progress:{percent:100}}]}}/>);'},
  bundle:true,write:false,platform:"node",format:"cjs"});
const mod={exports:{}};
new Function("require","module","exports",view.outputFiles[0].text)(createRequire(import.meta.url),mod,mod.exports);
const failedRow=mod.exports.render("失败");
assert.match(failedRow,/>失败</);assert.doesNotMatch(failedRow,/100%/);
assert.match(failedRow,/>移除</);assert.match(failedRow,/>显示</);
assert.match(mod.exports.render("运行中"),/100%/);assert.match(mod.exports.render("已暂停"),/100%/);
console.log("PASS: idempotent imports, persisted snapshots, bulk FIFO/resume/pause, formal priority, failure retention, scoped archives and image/Jasna plans");
