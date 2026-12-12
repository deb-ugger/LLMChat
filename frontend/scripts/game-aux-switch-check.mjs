import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

let realResults=false;
const options={ stdin: { resolveDir: fileURLToPath(new URL("../src/", import.meta.url)), loader: "tsx", contents: `
import React from'react';import{createRoot}from'react-dom/client';
import{GameAuxiliaryHost,GameAuxiliaryWindow}from'./components/GameAuxWindows';
import{openBenchmarkReview,gameAuxChannel}from'./gameAuxWindows';
window.runtimeEvents=[];window.notices=[];window.events=[];window.activations=[];window.operations=[];window.seenResponses=[];window.auditRequests=[];
window.nativeInvoke=(command,args)=>{
  if(command==='write_runtime_log'){window.runtimeEvents.push(args);return Promise.resolve();}
  if(command==='open_game_aux_window')return window.activate(args.kind);
  if(command==='read_game_benchmark_image_details'){
    if(args.queueId==='queue-B'&&window.realFixture.holdB)return new Promise(resolve=>window.releaseB=()=>resolve(window.realFixture.details[args.runId]));
    return Promise.resolve(window.realFixture.details[args.runId]);
  }
  if(command==='read_file_bytes')return Promise.resolve(window.png);
  if(command==='compare_jasna_regions'){
    window.auditRequests.push(args.requests);
    const outcomes=args.requests.map(request=>({id:request.id,comparison:{wholeMean:1,regions:request.boxes.map(box=>({width:box[2]-box[0],height:box[3]-box[1],meanAbs:1,changedFrac:.1,changed:true}))}}));
    if(args.requests[0].source.includes('/A/'))return new Promise(resolve=>window.releaseAuditA=()=>resolve(outcomes));
    return Promise.resolve(outcomes);
  }
  throw Error(command);
};
window.activate=kind=>new Promise((resolve,reject)=>window.activations.push({kind,resolve,reject}));
window.startReview=setup=>{const operation={state:'pending'};window.operations.push(operation);void openBenchmarkReview(setup).then(()=>operation.state='done',error=>{operation.state='error';operation.error=String(error);});};
const params=new URLSearchParams(location.search);
if(params.has('broker')){
  const channel=new BroadcastChannel(gameAuxChannel);window.requests=[];
  channel.onmessage=event=>{if(event.data?.type==='request'&&event.data.request?.action==='setup')window.requests.push(event.data);};
  window.changed=session=>channel.postMessage({type:'setup-changed',kind:'benchmark-review',session});
  window.reply=(index,setup,error)=>channel.postMessage({type:'response',id:window.requests[index].id,value:setup,error});
}else{
  const observer=new BroadcastChannel(gameAuxChannel);observer.onmessage=event=>{if(event.data?.type==='response')window.seenResponses.push(event.data.id);};
  function ReadyHost(){React.useEffect(()=>{window.hostReady=true;},[]);return <GameAuxiliaryHost/>;}
  const view=params.has('viewer')?<GameAuxiliaryWindow kind='benchmark-review'/>:<ReadyHost/>;
  createRoot(document.getElementById('root')).render(params.has('strict')?<React.StrictMode>{view}</React.StrictMode>:view);
}
` }, bundle: true, write: false, platform: "browser", format: "iife", outfile:"fixture.js", define:{"import.meta.env.DEV":"false","import.meta.env.VITE_API_BASE":'""'},logOverride:{"empty-import-meta":"silent"}, plugins: [{ name: "aux-switch", setup(builder) {
  builder.onResolve({filter:/^@techstark\/opencv-js$/},()=>({path:"opencv",namespace:"opencv-fixture"}));
  builder.onLoad({filter:/.*/,namespace:"opencv-fixture"},()=>({contents:"export default {};"}));
  builder.onLoad({filter:/[\\/]api\.ts$/},()=>({contents:"export const API_BASE='';export const api={openPath:async()=>{},revealPath:async()=>{}};",loader:"ts"}));
  builder.onResolve({ filter: /^@tauri-apps\/api\/(core|window)$/ }, args => ({ path: args.path, namespace: "aux" }));
  builder.onLoad({ filter: /.*/, namespace: "aux" }, args => ({ contents: args.path.endsWith("/core")
    ? "export class Channel{};export const isTauri=()=>!window.browserMode;export const invoke=(command,args)=>window.nativeInvoke(command,args);"
    : "export const getCurrentWindow=()=>({label:'main',close:async()=>{}});" }));
  builder.onLoad({ filter: /[\\/]gamePresetCommands\.ts$/ }, () => ({ contents: "export const registerPresetCommands=()=>()=>{};", loader: "ts" }));
  builder.onLoad({ filter: /[\\/]gameModelPreset\.ts$/ }, () => realResults?undefined:({ contents: "export const prepareGameTestModels=async()=>{};export const gameTestPartLabels={};export const planGameTestApply=()=>({allowed:[],blocked:[]});export const fallbackGameTestLayoutModel=()=>'',fallbackGameTestReviewModel=()=>'',isBuiltinGameTestConfiguration=()=>false;", loader: "ts" }));
  builder.onLoad({ filter: /[\\/]AppNotice\.tsx$/ }, () => ({ contents: "export const showAppNotice=(message,kind)=>window.notices.push({message,kind});", loader: "tsx" }));
  builder.onLoad({ filter: /[\\/]WindowControls\.tsx$/ }, () => ({ contents: "export function AuxiliaryWindowChrome({title,children}){return <main style={{height:'100vh',display:'flex',flexDirection:'column'}}><header>{title}</header><div style={{flex:1,minHeight:0}}>{children}</div></main>;}", loader: "tsx" }));
  builder.onLoad({ filter: /[\\/]JasnaBenchmarkResultWindow\.tsx$/ }, () => realResults?undefined:({ loader: "tsx", contents: `import{useEffect,useState}from'react';
export function JasnaBenchmarkResultWindow({setup}){const[count,setCount]=useState(0);useEffect(()=>{window.events.push({type:'mount',queue:setup.queueId});return()=>{window.events.push({type:'unmount',queue:setup.queueId});};},[]);
return <section aria-label='结果内容' data-session={setup.session} data-queue={setup.queueId} data-time={setup.jasnaRuns[0].performance.elapsedMs}><h2>{setup.label}</h2><button onClick={()=>setCount(value=>value+1)}>验证交互 {count}</button></section>;}` }));
  for (const [file, name] of [["GameTestConfigurations", "GameTestConfigurations"], ["GameWorkflowHelp", "GameWorkflowHelpPage"], ["RunComparePanel", "BenchmarkReviewWindow"]])
    builder.onLoad({ filter: new RegExp("[\\\\/]" + file + "\\.tsx$") }, () => ({ contents: "export function " + name + "(){return null;}", loader: "tsx" }));
} }] };
const bundle=await build(options);
const { chromium } = createRequire(import.meta.url)(process.env.IMAGE_BROWSER_TEST_PLAYWRIGHT);
const browser = await chromium.launch({ executablePath: process.env.IMAGE_BROWSER_TEST_EXECUTABLE, headless: true });
const errors = [], script = bundle.outputFiles.find(file=>file.path.endsWith(".js")).text;
const setup = (id, elapsedMs = 10) => ({ kind: "benchmark-review", queueId: "queue-" + id, step: "jasna", label: "结果 " + id, itemUnit: "张",
  jasnaRuns: [{ label: "配置 " + id, round: 1, status: "完成", selected: 1, translated: 1, failed: 0, performance: { taskId: "run-" + id, elapsedMs } }] });
async function environment() {
  const context = await browser.newContext();
  await context.route("http://localhost:14286/**", route => route.fulfill({ contentType: "text/html", body: "<div id='root'></div>" }));
  return context;
}
async function pageIn(context, query = "", javascript=script, fixture) {
  const page = await context.newPage();page.on("pageerror", error => errors.push(error.message));
  await page.goto("http://localhost:14286/" + query);
  if(fixture)await page.evaluate(async fixture=>{window.realFixture=fixture;const canvas=document.createElement('canvas');canvas.width=640;canvas.height=480;const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));window.png=await blob.arrayBuffer();},fixture);
  await page.addScriptTag({ content: javascript });return page;
}
async function deliver(broker, viewer, index, value, error) {
  const id = await broker.evaluate(({ index, value, error }) => { window.reply(index, value, error);return window.requests[index].id; }, { index, value, error });
  await viewer.waitForFunction(id => window.seenResponses.includes(id), id);
  await viewer.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
try {
  let context = await environment();
  const host = await pageIn(context, "?strict=1");await host.waitForFunction(()=>window.hostReady);
  await host.evaluate(value => window.startReview(value), setup("A"));
  await host.waitForFunction(() => window.activations.length === 1);
  const viewer = await pageIn(context, "?viewer=1&strict=1");
  await viewer.getByText("结果 A", { exact: true }).waitFor();
  await host.evaluate(value => window.startReview(value), setup("B"));
  await viewer.getByText("结果 B", { exact: true }).waitFor({ timeout: 3000 });
  assert.equal(await host.evaluate(() => window.activations.length), 1, "rapid clicks activate one native window while retaining the newest setup");
  await host.evaluate(() => window.activations[0].resolve(true));
  await host.waitForFunction(() => window.operations.every(operation => operation.state === "done"));
  await viewer.getByRole("button", { name: "验证交互 0", exact: true }).click();
  await host.evaluate(value => window.startReview(value), setup("B"));
  await host.waitForFunction(() => window.activations.length === 2);
  await host.evaluate(() => window.activations[1].resolve(true));
  await host.waitForFunction(() => window.operations.length === 3 && window.operations[2].state === "done");
  assert.equal(await viewer.getByRole("button", { name: "验证交互 1", exact: true }).count(), 1, "reopening unchanged results preserves the current view");
  const session = await viewer.getByRole("region", { name: "结果内容", exact: true }).getAttribute("data-session");
  await host.evaluate(value => window.startReview(value), setup("B", 99));
  await viewer.waitForFunction(() => document.querySelector('[aria-label="结果内容"]')?.dataset.time === "99");
  assert.notEqual(await viewer.getByRole("region", { name: "结果内容", exact: true }).getAttribute("data-session"), session, "updated snapshots refresh even when task IDs are unchanged");
  await host.evaluate(() => window.activations[2].resolve(true));
  await host.waitForFunction(() => window.operations[3].state === "done");
  await host.evaluate(value => window.startReview(value), setup("D"));
  await host.waitForFunction(() => window.activations.length === 4);
  await host.evaluate(value => window.startReview(value), setup("E"));
  await viewer.getByText("结果 E", { exact: true }).waitFor();
  await host.evaluate(() => window.activations[3].reject(Error("focus failed")));
  await host.waitForFunction(() => window.operations[4].state === "error" && window.operations[5].state === "error");
  assert.equal(await viewer.getByText("结果 E", { exact: true }).count(), 1, "an older activation failure never rolls back the newest result");
  await host.evaluate(value => window.startReview(value), setup("E"));
  await host.waitForFunction(() => window.activations.length === 5);
  await host.evaluate(() => window.activations[4].resolve(true));
  await host.waitForFunction(() => window.operations[6].state === "done");
  assert.ok(await host.evaluate(()=>window.runtimeEvents.some(event=>event.kind==='benchmark-review-open-error')));
  assert.ok(await viewer.evaluate(()=>window.runtimeEvents.some(event=>event.kind==='game-aux-read-complete')));
  await host.evaluate(()=>{window.browserMode=true;window.popupCreates=0;window.popupFocus=0;window.open=()=>{window.popupCreates++;window.popup={closed:false,focus:()=>window.popupFocus++};return window.popup;};});
  await host.evaluate(value=>window.startReview(value),setup("browser-one"));await host.waitForFunction(()=>window.popupCreates===1);
  await viewer.getByText("结果 browser-one",{exact:true}).waitFor();
  await host.evaluate(()=>window.popup.closed=true);
  await host.evaluate(value=>window.startReview(value),setup("browser-two"));await host.waitForFunction(()=>window.popupCreates===2);
  await viewer.getByText("结果 browser-two",{exact:true}).waitFor();
  await host.evaluate(value=>window.startReview(value),setup("browser-two"));await host.waitForFunction(()=>window.popupFocus===3);
  assert.equal(await host.evaluate(()=>window.popupCreates),2,"synchronous browser activation clears its pending marker and reuses live windows");
  await host.evaluate(value=>{window.mutableReview=value;window.startReview(window.mutableReview);},setup("browser-two"));
  await host.evaluate(()=>{window.mutableReview.jasnaRuns[0].performance.elapsedMs=123;window.startReview(window.mutableReview);});
  await viewer.waitForFunction(()=>document.querySelector('[aria-label="结果内容"]')?.dataset.time==="123");
  await context.close();

  context = await environment();
  const broker = await pageIn(context, "?broker=1"), controlled = await pageIn(context, "?viewer=1");
  const value = (id, session = id) => ({ ...setup(id), session });
  await broker.waitForFunction(() => window.requests.length === 1);await deliver(broker, controlled, 0, value("A"));
  await controlled.getByText("结果 A", { exact: true }).waitFor();
  const before = await controlled.evaluate(() => window.events.filter(event => event.type === "unmount").length);
  await broker.evaluate(() => window.changed("B"));await broker.waitForFunction(() => window.requests.length === 2);
  await controlled.getByRole("status").waitFor();
  assert.ok(await controlled.evaluate(before => window.events.filter(event => event.type === "unmount").length > before, before), "switching immediately disposes the old result and its audit effects");
  await broker.evaluate(() => window.changed("C"));await broker.waitForFunction(() => window.requests.length === 3);
  await deliver(broker, controlled, 2, value("C"));await controlled.getByText("结果 C", { exact: true }).waitFor();
  await deliver(broker, controlled, 1, value("B"));
  assert.equal(await controlled.getByText("结果 C", { exact: true }).count(), 1, "late setup replies cannot replace a newer result");
  await controlled.getByRole("button", { name: "验证交互 0", exact: true }).click();
  await broker.evaluate(() => window.changed("D"));await broker.waitForFunction(() => window.requests.length === 4);
  await broker.evaluate(() => window.changed("E"));await broker.waitForFunction(() => window.requests.length === 5);
  await deliver(broker, controlled, 4, value("E"));
  await deliver(broker, controlled, 3, undefined, "old error");
  assert.equal(await controlled.getByRole("alert").count(), 0, "late errors cannot cover a newer result");
  await broker.evaluate(() => window.changed("F"));await broker.waitForFunction(() => window.requests.length === 6);
  await deliver(broker, controlled, 5, undefined, "read failed");await controlled.getByRole("alert").waitFor();
  await broker.evaluate(() => window.changed("E"));await broker.waitForFunction(() => window.requests.length === 7);
  await deliver(broker, controlled, 6, value("E"));await controlled.getByText("结果 E", { exact: true }).waitFor();
  await broker.evaluate(() => window.changed("G"));await broker.waitForFunction(() => window.requests.length === 8);
  await deliver(broker, controlled, 7, undefined, "retry read");await controlled.getByRole("alert").waitFor();
  await controlled.getByRole("button", { name: "重试", exact: true }).click();await broker.waitForFunction(() => window.requests.length === 9);
  await deliver(broker, controlled, 8, value("G"));await controlled.getByText("结果 G", { exact: true }).waitFor();
  await controlled.getByRole("button", { name: "验证交互 0", exact: true }).click();
  await controlled.getByRole("button", { name: "验证交互 1", exact: true }).waitFor();
  await context.close();

  realResults=true;const actual=await build(options);
  const actualHtml="<style>"+actual.outputFiles.find(file=>file.path.endsWith('.css')).text+"\n*{box-sizing:border-box}body{margin:0}#root{height:100vh}</style><div id='root'></div>";
  const details={};
  for(const [id,count] of [['A',8],['B',2]]){
    const samples=Array.from({length:count},(_,index)=>({id:id+index,sourceHash:id+index,file:id+'-'+index+'.png',width:640,height:480,category:'测试',checked:true,boxes:[[10,10,50,50]]}));
    details['run-'+id]={samples,results:Object.fromEntries(samples.map((sample,index)=>[index,{status:'完成',category:'待复核',inputPath:'E:/source/'+id+'/'+sample.file,outputs:['E:/result/'+id+'/'+sample.file],seed:111,
      ...(id==='B'?{repair:{metricVersion:'rgb-diff8-v1',state:'changed',changed:1,total:1,variants:[{index:0,outsideChangedPixels:0,regions:[{index:0,box:sample.boxes[0],pixels:1600,changedPixels:1,changedRatio:.1,meanAbsoluteDifference:1,meanAbs:1,changedFrac:.1,state:'changed'}]}]}}:{})}]))};
  }
  context=await environment();await context.route('http://localhost:14286/**',route=>route.fulfill({contentType:'text/html',body:actualHtml}));
  const realHost=await pageIn(context,'?strict=1');await realHost.waitForFunction(()=>window.hostReady);
  await realHost.evaluate(value=>window.startReview(value),setup('A'));await realHost.waitForFunction(()=>window.activations.length===1);
  await realHost.evaluate(()=>window.activations[0].resolve(true));
  const actualViewer=await pageIn(context,'?viewer=1',actual.outputFiles.find(file=>file.path.endsWith('.js')).text,{details,holdB:true});
  await actualViewer.waitForFunction(()=>window.auditRequests.length===1);
  await realHost.evaluate(value=>window.startReview(value),setup('B'));
  await actualViewer.getByRole('status').filter({hasText:'正在读取结果'}).waitFor();
  assert.equal(await actualViewer.getByText('结果 A',{exact:true}).count(),0);
  await actualViewer.evaluate(()=>window.releaseB());await actualViewer.getByText('结果 B',{exact:true}).waitFor();await actualViewer.getByRole('region',{name:'配置覆盖总览',exact:true}).waitFor();
  await actualViewer.evaluate(()=>window.releaseAuditA());await actualViewer.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await actualViewer.evaluate(()=>window.auditRequests.filter(requests=>requests[0].source.includes('/A/')).length),1,'unmounted A never starts the remaining seven comparisons');
  assert.equal(await actualViewer.locator('[data-image-header]').count(),2);
  await actualViewer.getByRole('listbox',{name:'结果列表',exact:true}).getByRole('option').nth(1).getByRole('button').click();
  await actualViewer.getByRole('article',{name:'原图',exact:true}).locator('img').waitFor();
  await actualViewer.getByRole('listbox',{name:'结果列表',exact:true}).getByRole('option').first().getByRole('button').click();
  await actualViewer.getByRole('region',{name:'配置覆盖总览',exact:true}).waitFor();
  await realHost.evaluate(()=>window.activations[1].resolve(true));
  await context.close();assert.deepEqual(errors, []);
  console.log("Auxiliary result switching passed: latest click, one native window, snapshot refresh, stale reply/error rejection, old-view cleanup and retry");
} finally { await browser.close(); }
