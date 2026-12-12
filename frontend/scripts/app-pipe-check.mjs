// Exercise the current frontend and real named pipe on an isolated Windows desktop profile.
import {build} from "esbuild";
import {execFileSync,spawn} from "node:child_process";
import {once} from "node:events";
import {createServer} from "node:net";
import {copyFileSync,mkdirSync,mkdtempSync,writeFileSync,readFileSync} from "node:fs";
import path from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";

const repo=path.resolve(import.meta.dirname,"../..");
const source=path.join(repo,"frontend/src");
const parent=path.join(repo,"tmp");
mkdirSync(parent,{recursive:true});
const tmp=mkdtempSync(path.join(parent,"app-api-check-"));
const app=path.join(tmp,"app"), version=path.join(tmp,"versions","check");
const cfg=Object.fromEntries(["data","temp","ocr","projects","unity","webview"].map(k=>[k,path.join(app,k)]));
for(const dir of [...Object.values(cfg),version]) mkdirSync(dir,{recursive:true});
const portProbe=createServer();
await new Promise(r=>portProbe.listen(0,"127.0.0.1",r));
const port=portProbe.address().port;
await new Promise(r=>portProbe.close(r));
const compiled=await build({entryPoints:[path.join(source,"main.tsx")],bundle:true,platform:"browser",format:"esm",
  outfile:path.join(version,"main.js"),write:false,jsx:"automatic",external:["fs","path"],loader:{".css":"empty",".wasm":"empty"},
  alias:{"@tauri-apps/plugin-dialog":path.join(source,"appFileDialog.ts")},
  define:{"import.meta.env.DEV":"false","import.meta.env.BASE_URL":'"./"', "import.meta.env.VITE_API_BASE":JSON.stringify("http://127.0.0.1:"+port)},
  logLevel:"silent"});
for (const file of compiled.outputFiles)writeFileSync(file.path,file.contents);
for(const file of ["llmchat.exe","llmchat-backend.exe"])copyFileSync(path.join(repo,"dist-portable",file),path.join(app,file));
writeFileSync(path.join(app,"storage-paths.json"),JSON.stringify({active:cfg}));
writeFileSync(path.join(cfg.data,"config.ini"),"[General]\nport="+port+"\nproxyMode=direct\napiUrl=http://127.0.0.1:1/v1/chat/completions\napiKey=\n");
writeFileSync(path.join(tmp,"active-version"),"check");
writeFileSync(path.join(version,"index.html"),'<!doctype html><div id="root"></div><script src="./control.js"></script><script type="module" src="./main.js"></script>');
writeFileSync(path.join(version,"stop.json"),"false");
writeFileSync(path.join(version,"control.js"),`
  localStorage.setItem("llmchat-main-view",JSON.stringify({page:"stats"}));
  setInterval(async()=>{if(await (await fetch("./stop.json?t="+Date.now())).json())await window.__TAURI_INTERNALS__.invoke("finish_app_close")},300);`);
const child=spawn(path.join(app,"llmchat.exe"),[],{cwd:app,windowsHide:true,stdio:"ignore",env:{...process.env,
  TEMP:cfg.temp,TMP:cfg.temp, LLMCHAT_FRONTEND_PREVIEW:tmp}});
const exit=once(child,"exit");
console.log("START",tmp,child.pid,port,new Date().toISOString());
const results=[];
function call(module,action,args={},id=randomUUID(),expect=true) {
  let raw;
  try {
    const file=path.join(tmp,"args.json");
    const input=module==="literature" && action==="start" ? ["-ArgumentsFile",file] : ["-ArgumentsJson",JSON.stringify(args)];
    if (input[0]==="-ArgumentsFile") writeFileSync(file,JSON.stringify(args));
    raw=execFileSync("pwsh.exe",["-NoProfile","-NonInteractive","-File",path.join(repo,"scripts","app-api.ps1"),
      "-ApplicationDirectory",app,"-Module",module,"-Action",action,...input,"-RequestId",id],
      {windowsHide:true,encoding:"utf8",timeout:50000,maxBuffer:9*1024*1024});
  } catch(error) { if(!error.stdout)throw error;raw=error.stdout; }
  const r=JSON.parse(raw.trim());
  if(r.ok!==expect)throw Error(module+"."+action+" "+JSON.stringify(r.error));
  assert.equal(r.requestId,id);
  results.push([module,action,r.ok,r.error?.code]);
  return r.ok?r.data:r.error;
}
try {
  let ready=false;
  for(let i=0;i<12 && !ready;i++){
    await delay(500);
    if(child.exitCode!==null)throw Error("Test desktop exited "+child.exitCode);
    try{ready=call("app","status").ready}catch(e){if(i===11)throw e;}
  }
  assert.ok(ready);
  const caps=call("app","capabilities");
  assert.ok(caps.pages.includes("game"));
  for(const name of ["settings","storage","output","stats","training","downloads","benchmark","presets","forms","game"])
    call(name,"status");
  call("models","list");
  const id=randomUUID();
  assert.deepEqual(call("settings","theme",{id:"mist"},id),call("settings","theme",{id:"mist"},id));
  assert.equal(call("settings","theme",{id:"ink"},id,false).code,"REQUEST_CONFLICT");
  assert.equal(call("app","status").theme,"mist");
  assert.equal(call("stats","clear",{},randomUUID(),false).code,"ACTION_FAILED");
  for(const name of ["text","image","redraw","speech","literature"]) {
    const actions=call(name,"actions");assert.ok(actions.includes("status") && actions.includes("describe"),name);
    call(name,"describe");
  }
  const sample=path.join(tmp,"sample.txt");
  writeFileSync(sample,"北の村で待っている。");
  const media=call("literature","start",{text:"sample section 日本語",translate:false});
  assert.equal(call("literature","status",{taskId:media.taskId}).state,"done");
  assert.ok(JSON.stringify(call("literature","result",{taskId:media.taskId})).includes("sample section 日本語"));
  call("literature","export",{taskId:media.taskId,path:path.join(tmp,"extracted.json")});
  assert.ok(readFileSync(path.join(tmp,"extracted.json"),"utf8").includes("sample section"));
  call("text","import",{path:sample,sourceLang:"ja",targetLang:"zh-CN"});
  assert.ok(call("text","result").total>0);
  call("text","save");
  const game=path.join(tmp,"game");
  for(const dir of ["js","data","img/pictures"]) mkdirSync(path.join(game,dir),{recursive:true});
  writeFileSync(path.join(game,"img/pictures","menu.png"),
    Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=","base64"));
  writeFileSync(path.join(game,"js","rmmz_core.js"),"// test");
  writeFileSync(path.join(game,"data","System.json"),JSON.stringify({gameTitle:"機能確認",hasEncryptedImages:false}));
  writeFileSync(path.join(game,"data","Items.json"),JSON.stringify([null,{id:1,name:"薬草",description:"回復",note:""}]));
  assert.equal(call("game","open",{path:game}).accepted,true);
  for(let n=0;n<8;n++){
    await delay(200);
    if(call("game","status").project)break;
  }
  const project = call("project","status");
  assert.equal(path.normalize(project.path).toLowerCase(),game.toLowerCase());
  assert.ok(call("presets","status").scopes.length);
  const presets=call("presets","list");
  assert.ok(presets.items.filter(row=>row.builtin).length>=3);
  const current=call("presets","read",{scope:presets.scope});
  const custom=call("presets","save",{scope:current.scope,name:"fixture"});
  assert.equal(call("presets","read",{scope:current.scope,id:custom.id}).name,"fixture");
  const plan=call("project","plan");
  assert.equal(plan.validation.issues.length,0);
  const form=call("forms","list");
  assert.ok(form.total>0);
  const formal=(name,fields={})=>{
    const body={version:1,operation:"formal-"+name,requestId:randomUUID(),...fields};
    const value=JSON.parse(execFileSync("pwsh.exe",["-NoProfile","-File",path.join(repo,"scripts/test-queue.ps1"),
      "-ApplicationDirectory",app,"-RequestJson",JSON.stringify(body)],{windowsHide:true,encoding:"utf8",timeout:50000}));
    assert.ok(value.ok);
    results.push(["formal",name,value.ok]);
    return value.data;
  };
  const scope=formal("status").project.scope;
  formal("start",{scope,target:"scan"});
  for(let n=0;n<10;n++){
    await delay(200);
    const state=call("project","status");
    if(!state.busy && state.text.count>0)break;
  }
  const rows=call("game-text","list");
  assert.ok(rows.items.length);
  call("game-text","select",{scope:rows.scope,ids:[rows.items[0].id],selected:true});
  call("game-text","save",{scope:rows.scope});
  assert.ok(formal("status").formal.some(row=>row.target==="text.translation"));
  const images=call("game-images","list");
  assert.equal(images.total,1);
  const pic={project:images.project,id:images.items[0].id};
  assert.equal(call("game-images","select",{...pic,project:"stale",selected:false},randomUUID(),false).code,"ACTION_FAILED");
  call("game-images","redraw",{...pic,queued:true});
  assert.equal(call("game-images","get",pic).redraw,true);
  call("game-images","redraw",{...pic,queued:false});
  assert.equal(call("game-images","get",pic).redraw,false);
  call("game-images","save",{project:images.project});
  assert.ok(formal("status").formal.some(row=>row.target==="images.recognition"));
  assert.equal(call("mosaic","status").total,1);
  assert.ok(formal("status").formal.some(row=>row.target==="mosaic.detect"));
  if(process.env.CHECK_BENCHMARK_WINDOW) {
    assert.ok(call("jasna","actions").includes("status"));
    assert.ok(call("forms","status").windows.includes("game-benchmark"));
    assert.ok(call("forms","list",{window:"game-benchmark"}).total>0);
  }
  const log=readFileSync(path.join(cfg.data,"logs/runtime.log"),"utf8");
  assert.ok(!log.includes('"kind":"frontend-error"'), "frontend error in "+tmp);
  console.log("PASS",results.length,"pipe requests",caps.pages);
} finally {
  writeFileSync(path.join(tmp,"report.json"),JSON.stringify({port,pid:child.pid,results},null,2));
  writeFileSync(path.join(version,"stop.json"),"true");
  const closed=await Promise.race([exit,delay(16000,null,{ref:false})]);
  if(!closed && child.exitCode===null) {
    child.kill();await exit;
    throw Error("Test application failed normal close");
  }
  assert.equal(closed[0],0);
  const check=createServer();
  await new Promise((resolve,reject)=>check.once("error",reject).listen(port,"127.0.0.1",resolve));
  await new Promise(r=>check.close(r));
  console.log("CLOSED",child.pid,"PORT FREE",port);
}
