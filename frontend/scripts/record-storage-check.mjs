import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";

const {chromium}=createRequire(import.meta.url)(process.env.IMAGE_BROWSER_TEST_PLAYWRIGHT);
const {outputFiles}=await build({stdin:{resolveDir:fileURLToPath(new URL("../src/",import.meta.url)),loader:"tsx",contents:`
  import * as session from "./benchmark/schemeTestSession";
  import {benchmarkRunner,attachBenchmarkRunner} from "./benchmark/benchmarkRunner";
  import {jasnaCoverageCell} from "./benchmark/jasnaOverview";
  import {BuildSpeedTest} from "./components/BuildSpeedTest";
  import React from "react";import {createRoot} from "react-dom/client";
  Object.assign(window,{session,benchmarkRunner,attachBenchmarkRunner,jasnaCoverageCell,renderSpeed:()=>createRoot(document.querySelector("main")).render(<BuildSpeedTest/>)});
`},define:{"import.meta.env.DEV":"false","import.meta.env.VITE_API_BASE":'""'},logOverride:{"empty-import-meta":"silent"},external:["@techstark/opencv-js"],loader:{".css":"empty"},bundle:true,write:false,
plugins:[{name:"native-fixture",setup(b){
  b.onLoad({filter:/[\\/]appClose\.ts$/},()=>({contents:"export async function registerAppCloseGuard(fn){window.closeGuard=fn;return ()=>{};}"}));
  b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:"core",namespace:"native"}));
  b.onLoad({filter:/.*/,namespace:"native"},()=>({contents:"export class Channel{};export const isTauri=()=>true;export const invoke=async cmd=>cmd==='run_build_speed_test'?[{test:'frontend-preview',scenario:'cached',seconds:3}]:undefined;export const convertFileSrc=s=>s;"}));
}}]});
const browser=await chromium.launch({executablePath:process.env.IMAGE_BROWSER_TEST_EXECUTABLE,headless:true});
try{
  const page=await browser.newPage();
  page.on("pageerror",error=>console.error(error.message));
  await page.route("http://localhost:14198/**",route=>route.fulfill({contentType:"text/html",body:"<main></main>"}));
  await page.goto("http://localhost:14198/");
  await page.evaluate(()=>{window.__TAURI_INTERNALS__={metadata:{currentWindow:{label:"main"},currentWebview:{label:"main"}}};});
  await page.addScriptTag({content:outputFiles[0].text});
  const sessionResult=await page.evaluate(async()=>{
    const blob=new Blob(["pixels"]),output=new Blob(["output"]);
    const upload={image:{id:"i"},blob}, result={id:"r",image:upload.image,source:new Blob(["pixels"]),blob:output};
    const legacy={uploads:[upload],queue:[upload],results:[result],history:{},page:0};
    await new Promise((resolve,reject)=>{
      const request=indexedDB.open("llmchat-scheme-test-session",1);
      request.onupgradeneeded=()=>request.result.createObjectStore("session");
      request.onsuccess=()=>{const db=request.result,tx=db.transaction("session","readwrite");tx.objectStore("session").put(legacy,"current");tx.oncomplete=()=>{db.close();resolve()};tx.onabort=()=>reject(tx.error);};
    });
    const saved=await session.readSchemeTestSession();
    await session.saveSchemeTestSession(saved);
    await Promise.all([1,2,3].map(page=>session.saveSchemeTestSession({...saved,page})));
    const read=await session.readSchemeTestSession();
    const db=await new Promise(resolve=>{const request=indexedDB.open("llmchat-scheme-test-session");request.onsuccess=()=>resolve(request.result);});
    const count=()=>new Promise(resolve=>{const request=db.transaction("blobs").objectStore("blobs").count();request.onsuccess=()=>resolve(request.result);});
    const assets=await count();
    await session.saveSchemeTestSession({...read,results:[]});
    const retained=await count();db.close();
    return {assets,retained,page:read.page,source:await read.results[0].source.text(),result:await read.results[0].blob.text(),same:read.queue[0].blob===read.results[0].source};
  });
  assert.deepEqual(sessionResult,{assets:2,retained:1,page:3,source:"pixels",result:"output",same:true});
  const queue=await page.evaluate(async()=>{
    const key="llmchat-benchmark-paused-tasks";
    localStorage.setItem(key,JSON.stringify(["A","B","C"].map((id,index)=>({job:{id,requestScope:"game",status:index?"待开始":"已暂停",startedTime:index?undefined:"2026-12-01",startedConfigIds:[],completedConfigIds:[]},request:{scope:"game",configs:[],rounds:1}}))));
    attachBenchmarkRunner();
    const input={scope:"game",current:{},models:[],onMessage:()=>{},getWorkload:()=>({entries:[{id:"1",source:"abc"}],selected:[{id:"1",source:"abc"}]})};
    const cfg={id:"fourth",label:"新任务",models:{text:{id:"model",lanes:1},dialogue:{id:"",lanes:1},names:{id:"",lanes:1}},source:"ja",target:"zh-CN",prompts:{}};
    const fourth=await benchmarkRunner.enqueue(input,{scope:"game",step:"translate",configs:[cfg],rounds:1});
    const restored=benchmarkRunner.snapshot().jobs.map(job=>[job.id===fourth?"D":job.id,job.status]);
    const set=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k===key)throw Error("quota");return set.call(this,k,v);};
    let rejected=false;
    try{await window.closeGuard();}catch{rejected=true;}finally{Storage.prototype.setItem=set;}
    await window.closeGuard();
    return {restored,rejected,ids:JSON.parse(localStorage.getItem(key)).map(entry=>entry.job.id===fourth?"D":entry.job.id)};
  });
  assert.deepEqual(queue,{restored:[["B","待开始"],["C","待开始"],["D","待开始"],["A","已暂停"]],rejected:true,ids:["B","C","D","A"]});
  const cells=await page.evaluate(()=>{
    const input={sample:{boxes:[[0,0,2,2]]},path:"preview.png"};
    const pixels={comparison:{regions:[{changed:true}]}};
    return [{category:"Jasna 蒙版检测",reason:"旧检测记录"},{detectionOnly:true,detection:{maskGuided:true,targetTotal:1,matchedTargets:0,unresolved:1}}]
      .map(outcome=>jasnaCoverageCell("i",{...input,outcome},pixels));
  });
  assert.ok(cells.every(cell=>cell.state==="detection"&&cell.covered===0&&cell.total===0));
  assert.match(cells[1].issue,/命中 0\/1.*漏检 1/);
  await page.evaluate(()=>{localStorage.setItem("llmchat-build-speed-test",JSON.stringify([{test:"frontend-preview",scenario:"cached",seconds:5}]));renderSpeed();});
  await page.getByRole("button",{name:"开始测速"}).click();
  await page.getByText("快 2 秒",{exact:true}).waitFor();
  await page.getByLabel("查看记录").selectOption("1");
  await page.getByRole("cell",{name:"5 秒",exact:true}).waitFor();
  console.log("Passed: legacy session migration, content deduplication, final view state, asset reclamation, queue ordering and failed close, detector-only metrics, speed history comparison.");
}finally{await browser.close();}
