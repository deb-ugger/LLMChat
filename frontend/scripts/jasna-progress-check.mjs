import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const bundle = await build({ stdin: { resolveDir: fileURLToPath(new URL("../src/", import.meta.url)), loader: "ts",
  contents: 'export {runJasnaBenchmark} from "./benchmark/jasnaBenchmark";export {updateJasnaImageProgress,parseJasnaStartupProgress} from "./jasnaImageProgress";' }, bundle: true, write: false,
  platform: "node", format: "esm", plugins: [{ name: "progress-contract", setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: "core", namespace: "progress" }));
    builder.onLoad({ filter: /.*/, namespace: "progress" }, () => ({ contents: "export const isTauri=()=>false;export const invoke=async()=>{};" }));
    builder.onLoad({ filter: /[\\/]jasna\.ts$/ }, () => ({ contents: "export const jasnaRepairSummary=()=>'';export const loadJasnaConfig=async()=>globalThis.progressFixture.config;export const cancelJasna=async()=>{};export const processJasnaBatch=(...args)=>globalThis.progressFixture.run(...args);", loader: "ts" }));
    builder.onLoad({ filter: /[\\/]benchmark[\\/]trainingDatasets\.ts$/ }, () => ({ contents: "export const readDatasetCatalog=()=>[];", loader: "ts" }));
    builder.onLoad({ filter: /[\\/]benchmark[\\/]imageSampleSet\.ts$/ }, () => ({ contents: "export const loadAnnotatedSampleSet=async()=>{throw Error('Unexpected dataset read')};", loader: "ts" }));
    builder.onLoad({ filter: /[\\/]jasnaPresets\.ts$/ }, () => ({ contents: "export const jasnaOptionsSignature=options=>JSON.stringify(options);", loader: "ts" }));
    builder.onLoad({ filter: /[\\/]gameModelPerformance\.ts$/ }, () => ({ contents: "export const measureGameAsync=async(_scope,_kind,run)=>run();export const recordBenchmarkMetadata=(...args)=>globalThis.progressFixture.metadata?.push(args);", loader: "ts" }));
    builder.onLoad({ filter: /[\\/]localDocFile\.ts$/ }, () => ({ contents: "export const readFileBytes=async()=>new ArrayBuffer(0);export const fileStat=async()=>({size:0,lastModified:0});", loader: "ts" }));
  } }] });
const { runJasnaBenchmark, updateJasnaImageProgress, parseJasnaStartupProgress } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));
const inputs = { images: [{ id: "one", name: "one.png" }, { id: "two", name: "two.png" }],
  paths: new Map([["one", "E:/one.png"], ["two", "E:/two.png"]]), regions: new Map(), read: async () => new Blob(["image"]) };
const configuration = { label: "local tiles", jasna: { config: { executable: "E:/Jasna/jasna.exe", python: "D:/python.exe", stateDirectory: "E:/state", outputDirectory: "E:/out" },
  options: { seed: 111, steps: 35, strength: .6, model: "basicvsrpp", secondary: "none", preprocess: { mode: "tiles" } } } };
let onItem, detail, release, started;
const ready = new Promise(resolve => started = resolve);
globalThis.progressFixture = { run: async (_runtime, _options, _jobs, _id, item, status) => {
  onItem = item; detail = status; started();
  return new Promise(resolve => release = resolve);
} };
const reports = [], records = [], imageProgress = [], startupProgress = [];
let settled = false;
const pending = runJasnaBenchmark(inputs, "queue", new AbortController().signal, value => reports.push({ ...value }), value => imageProgress.push({ ...value }), value => startupProgress.push(value))(
  configuration, {}, "scope", (id, value) => records.push({ id, ...value }), "run").then(value => { settled = true;return value; });
await ready;
assert.equal(startupProgress[0].stage,'读取 Jasna 配置');assert.equal(startupProgress.at(-1).stage,'启动官方 Jasna');
detail('Jasna: checking the installation...');assert.equal(startupProgress.at(-1).stage,'校验官方程序文件');
detail('Jasna: checked 10107/17972 files (56.2%)');
assert.equal(startupProgress.at(-1).current,10107);assert.equal(startupProgress.at(-1).total,17972);
detail('官方 Jasna 处理中 · 40 秒');assert.equal(startupProgress.at(-1).current,10107,'heartbeat keeps real preparation progress');
assert.equal(reports.at(-1).completed,0,'initialization never counts as a completed image');
detail('17:03:40 jasna.mosaic.rfdetr INFO: RF-DETR detection model loaded: E:/models/large.engine');
assert.equal(startupProgress.at(-1).stage,'检测模型已就绪');
detail('17:03:50 INFO: Loaded EMA weights into SD15 UNet');assert.equal(startupProgress.at(-1).stage,'加载图像修复模型');
const loading = startupProgress.at(-1), loadingEvents = startupProgress.length;
detail('There are modules in UNet2DConditionModel that should be kept in float32: []. Casting directly with to() can lead to inconsistent results; set torch_dtype in from_pretrained() instead.');
assert.equal(startupProgress.length,loadingEvents,'library diagnostics do not replace the startup status');
assert.deepEqual(startupProgress.at(-1),loading);
assert.match(reports.at(-1).detail,/UNet2DConditionModel/,'the original diagnostic remains available in raw progress/log output');
onItem({ id: "one", running: true });
assert.equal(startupProgress.at(-1),undefined,'first image replaces startup state');
assert.equal(reports.at(-1).completed, 0);
assert.equal(imageProgress.at(-1).name, 'one.png');assert.equal(imageProgress.at(-1).index, 1);
onItem({ id: 'one', running: true, progress: { phase: '逐框补检', part: 1, parts: 2, detail: 'Sampling: 20%|##        | 7/35 [00:01<00:04, 6.0it/s]' } });
assert.equal(imageProgress.at(-1).step, 7);assert.equal(imageProgress.at(-1).steps, 35);
assert.equal(imageProgress.at(-1).phase, '逐框补检');assert.equal(imageProgress.at(-1).parts, 2);
detail('官方 Jasna 处理中 · 5 秒');assert.equal(imageProgress.at(-1).step, 7, 'heartbeat does not erase sampling');
onItem({ id: 'two', running: true, progress: { phase: '整图处理', detail: '[2/2] Processing 00000001.png -> 00000001.png' } });
assert.equal(imageProgress.at(-1).name, 'two.png');assert.equal(imageProgress.at(-1).step, undefined);
assert.equal(imageProgress.at(-1).part, undefined, 'new image clears crop counters');
onItem({ id: 'one', running: true, progress: { phase: '逐框补检', part: 2, parts: 2, detail: '[2/2] Processing crop.png -> crop.png' } });
assert.equal(imageProgress.at(-1).step, undefined, 'batch image counters are not sampling counts');
const first = { path: "E:/out/one.png", paths: ["E:/out/one.png"], log: "one done" };
onItem({ id: "one", result: first });
assert.equal(reports.at(-1).completed, 1);assert.equal(reports.at(-1).total, 2);
assert.equal(settled, false, "the first original updates progress before the batch finishes");
detail("working on next image");
assert.equal(reports.at(-1).completed, 1, "status updates retain completed originals");
onItem({ id: "one", result: first });
assert.equal(reports.at(-1).completed, 1, "duplicate completion never counts an image twice");
const second = { error: "second failed" };
onItem({ id: "two", result: second });
assert.equal(reports.at(-1).completed, 2);
release({ items: [{ id: "one", ...first }, { id: "two", ...second }] });
const result = await pending;
assert.equal(result.translated, 1);assert.equal(result.failed, 1);assert.equal(records.length, 2);
assert.ok(reports.every(value => value.completed >= 0 && value.completed <= 2));
let parsed = updateJasnaImageProgress({ id:'one',name:'one.png',index:1,total:2,stage:'采样',detail:'',step:35,steps:35,phase:'整图处理',part:1,parts:1 },
  { phase:'逐框补检',detail:'正在准备图片' });
assert.equal(parsed.step,undefined);assert.equal(parsed.parts,undefined);assert.equal(parsed.stage,'准备图片');
parsed=updateJasnaImageProgress(parsed,{detail:'No mosaics detected; writing input unchanged'});
assert.equal(parsed.stage,'未检出，保存原图');assert.equal(parsed.steps,undefined);
detail('Sampling: 50%|#####     | 5/10');
assert.notEqual(imageProgress.at(-1).step,5,'late logs after settlement do not advance image progress');
const settledStartupCount=startupProgress.length;detail('Jasna: checking the installation...');
assert.equal(startupProgress.length,settledStartupCount,'late initialization logs are ignored');
assert.equal(parseJasnaStartupProgress('Jasna: installation verified.').stage,'安装校验完成');
assert.equal(parseJasnaStartupProgress('Sd15InpaintRestorer loaded from E:/model').stage,'图像修复模型已就绪');
assert.equal(parseJasnaStartupProgress('[1/12] Processing input.png -> output.png'),undefined);
assert.equal(parseJasnaStartupProgress('checked 2/0 files'),undefined);

const summaryReports = [];
globalThis.progressFixture.run = async () => ({ items: [{ id: "one", ...first }, { id: "two", ...first }] });
await runJasnaBenchmark(inputs, "queue", new AbortController().signal, value => summaryReports.push(value))(
  configuration, {}, "scope", () => {}, "summary-only");
assert.deepEqual(summaryReports.map(value => value.completed), [1, 2], "final summaries also reconcile completed counts");
const reusableInputs={...inputs,cleanIds:new Set(['two'])};
const cacheRunner=runJasnaBenchmark(reusableInputs,'same-task',new AbortController().signal,()=>{});
const batches=[];const reuseRecords=[];
globalThis.progressFixture.run=async(_runtime,_options,jobs)=>{
  batches.push(jobs);
  return {items:jobs.map(job=>({id:job.id,path:'E:/whole/'+job.id+'.png',paths:['E:/whole/'+job.id+'.png'],log:'done',unchanged:true,baselineReused:!!job.baseline}))};
};
const whole=structuredClone(configuration);whole.jasna.options.preprocess={mode:'none'};
const hybrid=structuredClone(configuration);hybrid.jasna.options.preprocess={mode:'hybrid',minimumSize:512,padding:96,feather:32};
await cacheRunner(whole,{},'scope',()=>{},'whole');
const reuseResult=await cacheRunner(hybrid,{},'scope',(id,value)=>reuseRecords.push({id,...value}),'reuse');
assert.ok(batches[1].every(job=>job.baseline?.paths.length===1));assert.match(reuseResult.summary,/整图复用 2 张/);
assert.match(reuseResult.summary,/执行完成 2 张/);assert.match(reuseResult.summary,/原样输出 2 张/);
assert.match(reuseResult.summary,/待复核 1 张/);assert.equal(reuseRecords.find(row=>row.id==='two').category,'无码对照保持');
await cacheRunner({...hybrid,jasna:{...hybrid.jasna,reuseBaseline:false}},{},'scope',()=>{},'independent');
assert.ok(batches[2].every(job=>!job.baseline),'independent comparison bypasses reuse');
const changedSeed=structuredClone(hybrid);changedSeed.jasna.options.seed++;
await cacheRunner(changedSeed,{},'scope',()=>{},'changed-seed');
assert.ok(batches[3].every(job=>!job.baseline),'parameter changes never reuse an old baseline');
await runJasnaBenchmark(inputs,'another-task',new AbortController().signal,()=>{})(hybrid,{},'scope',()=>{},'isolated');
assert.ok(batches[4].every(job=>!job.baseline),'reuse is scoped to one task');
const regionRunner=runJasnaBenchmark(inputs,'region-task',new AbortController().signal,()=>{});
const regional=structuredClone(configuration);regional.jasna.options.preprocess={mode:'regions',context:'regions',padding:96,minimumSize:256,feather:32};
const fallback=structuredClone(regional);fallback.jasna.options.preprocess.remosaicFallback=true;
fallback.jasna.options.preprocess.mosaicBlockSize=8;fallback.jasna.options.preprocess.fallbackExpansion=0;
const regionBatches=[];
globalThis.progressFixture.run=async(_runtime,_options,jobs)=>{
  regionBatches.push(jobs);
  return {items:jobs.map(job=>({id:job.id,path:'E:/final.png',paths:['E:/final.png'],contextCrops:[],log:'done',
    regionBaselineReused:!!job.baseline,regionBaseline:{path:'E:/immutable.png',paths:['E:/immutable.png'],contextCrops:[],log:'first'}}))};
};
await regionRunner(regional,{},'scope',()=>{},'region-raw');
await regionRunner(fallback,{},'scope',()=>{},'region-fallback');
assert.ok(regionBatches[1].every(job=>job.baseline?.path==='E:/immutable.png'),'only immutable first pass is reused, never merged results');
const expanded=structuredClone(fallback);expanded.jasna.options.preprocess.fallbackExpansion=32;expanded.jasna.options.preprocess.mosaicBlockSize=12;
await regionRunner(expanded,{},'scope',()=>{},'region-expanded');
assert.ok(regionBatches[2].every(job=>job.baseline),'retry-only settings share the same original pass');
for(const change of [{steps:25},{strength:.4},{seed:112},{preprocess:{...fallback.jasna.options.preprocess,minimumSize:512}},{cli:{'--sd15-freeu':false}}]) {
  await regionRunner({...fallback,jasna:{...fallback.jasna,options:{...fallback.jasna.options,...change}}},{},'scope',()=>{},'region-changed');
  assert.ok(regionBatches.at(-1).every(job=>!job.baseline),'sampling/context/model options cannot reuse a different first pass');
}
await regionRunner({...fallback,jasna:{...fallback.jasna,reuseBaseline:false}},{},'scope',()=>{},'region-independent');
assert.ok(regionBatches.at(-1).every(job=>!job.baseline));

delete globalThis.progressFixture;
const dialog = readFileSync(new URL('../src/components/GameTextBenchmarkDialog.tsx', import.meta.url), 'utf8');
const view = dialog.slice(dialog.indexOf('type BenchmarkDetailRow ='), dialog.indexOf('function BenchmarkRunMeasurements('));
const ui = await build({stdin:{resolveDir:fileURLToPath(new URL('../src/',import.meta.url)),loader:'tsx',contents:
  `import React from 'react';import{renderToStaticMarkup}from'react-dom/server';import{GameProgressBar}from'./components/GameStepProgress';
   const gameDuration=value=>String(value);const GameFlowPerformance=()=>React.createElement('div',null,'模型请求占用');${view}
   export const render=progress=>renderToStaticMarkup(<BenchmarkQueueDetails progress={progress} position={1} unit="张"/>);`},
  bundle:true,write:false,platform:'node',format:'cjs'});
const renderedModule={exports:{}};
new Function('require','module','exports',ui.outputFiles[0].text)(createRequire(import.meta.url),renderedModule,renderedModule.exports);
const {render}=renderedModule.exports;
const queue={current:57,total:96,percent:59,sampleCurrent:9,sampleTotal:48,elapsedMs:91000,phase:'execute',failed:0};
let totalTime=render({...queue,configElapsedMs:6000});
assert.ok(totalTime.includes('总用时 <b>91000</b>'),'the batch elapsed time is shown, not the current configuration clock');
totalTime=render({...queue,current:96,elapsedMs:102000,configElapsedMs:0});
assert.ok(totalTime.includes('总用时 <b>102000</b>'),'switching configuration does not reset displayed total elapsed time');
const current={id:'one',name:'safe-01.png',index:10,total:48,phase:'逐框补检',stage:'采样',part:1,parts:2,step:7,steps:35,detail:''};
let html=render({...queue,imageProgress:current});
assert.match(html,/safe-01\.png/);assert.match(html,/当前图片 10 \/ 48/);assert.match(html,/7 \/ 35/);
assert.match(html,/aria-label="单张采样进度"[^>]*aria-valuenow="20"/);
html=render({...queue,imageProgress:{...current,stage:'检测',step:undefined,steps:undefined}});
assert.match(html,/逐框补检 · 检测/);assert.doesNotMatch(html,/aria-label="单张采样进度"/,'no invented percent without official steps');
assert.doesNotMatch(render(queue),/aria-label="单张图片进度"/,'other task types keep their existing layout');
const preparing={...queue,step:'jasna',current:0,percent:0,imageProgress:current,
  startupProgress:{stage:'校验官方程序文件',detail:'正在检查安装完整性',current:100,total:200,unit:'文件'},
  performance:{models:{},idleMs:41000,elapsedMs:41000}};
html=render(preparing);assert.match(html,/校验官方程序文件/);assert.match(html,/100 \/ 200 文件/);
assert.match(html,/aria-label="Jasna 准备进度"[^>]*aria-valuenow="50"/);
assert.doesNotMatch(html,/单张图片进度|无在途模型请求|模型请求占用/,'native startup is not shown as LLM idle time');
assert.match(render({...preparing,step:'translate',startupProgress:undefined}),/无在途模型请求/,'text task request timings stay visible');
console.log("Jasna progress checks passed: image identity, crop phases, real sampling, counters, late events and queue rendering");

const resourceSample={version:1,status:'done',samples:3,metrics:{},gpus:[]};
globalThis.progressFixture={metadata:[],run:async(_runtime,_options,_jobs,_id,_item,_status,onResources)=>{onResources(resourceSample);return {items:[{id:'one',path:'E:/one-result.png'},{id:'two',path:'E:/two-result.png'}],resources:resourceSample};}};
const measured=await runJasnaBenchmark(inputs,'resource-queue',new AbortController().signal,()=>{})(configuration,{},'resource-scope',()=>{},'resource-run');
assert.equal(measured.resources,resourceSample);assert.ok(globalThis.progressFixture.metadata.some(args=>args[2].resources===resourceSample));
const failureResource={...resourceSample,status:'failed'};
globalThis.progressFixture={metadata:[],run:async(_runtime,_options,_jobs,_id,_item,_status,onResources)=>{onResources(failureResource);throw Error('native failure');}};
const failedResource=await runJasnaBenchmark(inputs,'failed-resource-queue',new AbortController().signal,()=>{})(configuration,{},'failed-resource-scope',()=>{},'failed-resource-run');
assert.equal(failedResource.resources,failureResource);assert.equal(failedResource.failed,2);
assert.ok(globalThis.progressFixture.metadata.some(args=>args[2].resources===failureResource));
console.log('Jasna resource metadata is archived for completed and failed configurations');

assert.ok(globalThis.progressFixture.metadata.every(args=>args[3]==='failed-resource-run'),'resource metadata is bound to the exact configuration run');
