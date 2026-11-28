import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const jasnaMock=[
  "export {jasnaCliFields,jasnaFieldEnabled,jasnaFieldBounds,jasnaVideoModels,jasnaModelLabels} from 'jasna-original';",
  "export const queryJasna=async(config,operation)=>({path:'',log:'官方 '+operation,paths:[]});",
  "export const loadJasnaConfig=async()=>JSON.parse(localStorage.getItem('fixture-jasna-config')||'null')??({executable:'E:/Jasna/jasna.exe',python:'D:/anaconda3/envs/llmchat-schemes-py313/python.exe',outputDirectory:'E:/output'});",
  "export const saveJasnaConfig=value=>localStorage.setItem('fixture-jasna-config',JSON.stringify(value));",
  "export const inspectJasna=async()=>({ready:true,missing:[],authorization:'已激活（由官方验证）'});",
  "export const isJasnaImage=path=>path.endsWith('.png');",
  "export const cancelJasna=async id=>{window.cancelled.push(id);window.completeProcess?.();};",
  "export async function processJasna(config,input,options,promptId,progress){window.calls.push({config,input,options,promptId});progress('正在生成');if(input.includes('fail'))throw Error('模拟官方处理失败');const result={paths:options.cli?.['--sd15-variants']==='2'?['E:/output/v1.png','E:/output/v2.png']:undefined,path:'E:/output/'+input.split('/').at(-1),log:'官方处理日志 '+input};if(window.holdProcessing)return new Promise(resolve=>window.completeProcess=()=>resolve(result));return result;}",
].join("\n");
const entry=[
  "import React,{StrictMode}from'react';import{createRoot}from'react-dom/client';import{JasnaPage}from'./components/JasnaPage';import'./styles.css';import'./unityOffline.css';",
  "window.calls=[];window.cancelled=[];window.opened=[];window.notices=[];window.guards=new Set();window.holdProcessing=false;",
  "window.closeSafely=async()=>{for(const guard of window.guards)await guard();};window.files=['E:/input/image.png','E:/input/fail.png','E:/input/movie.mp4'];",
  "window.addEventListener('llmchat:notice',event=>window.notices.push(event.detail));",
  "const canvas=document.createElement('canvas');canvas.width=800;canvas.height=600;canvas.getContext('2d').fillRect(0,0,800,600);window.png=()=>new Promise(resolve=>canvas.toBlob(resolve,'image/png'));",
  "window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:async(command,args)=>{if(command==='run_style_redraw')return {environments:{jasna:{executable:'E:/Jasna/jasna.exe',python:'D:/anaconda3/envs/llmchat-schemes-py313/python.exe'},aletheia:{python:'D:/anaconda3/envs/llmchat-schemes-py313/python.exe'}},training:{python:'D:/anaconda3/envs/llmchat-training-py312/python.exe'}};if(command==='file_stat')return [100,1];if(command==='read_file_bytes')return (await window.png()).arrayBuffer();if(command==='plugin:dialog|open')return args.options.multiple?window.files:null;throw Error(command);}};",
  "createRoot(document.getElementById('root')).render(<StrictMode><JasnaPage active/></StrictMode>);",
].join("\n");
const bundle=await build({stdin:{resolveDir:fileURLToPath(new URL("../src",import.meta.url)),loader:"tsx",contents:entry},
  bundle:true,write:false,platform:"browser",format:"iife",outfile:"fixture.js",
  plugins:[{name:"offline-jasna",setup(builder){
    builder.onResolve({filter:/^jasna-original$/},()=>({path:fileURLToPath(new URL("../src/jasna.ts",import.meta.url)),namespace:"jasna-original"}));
    builder.onLoad({filter:/.*/,namespace:"jasna-original"},args=>({contents:readFileSync(args.path,"utf8"),loader:"ts",resolveDir:fileURLToPath(new URL("../src",import.meta.url))}));
    builder.onLoad({filter:/[\\/]jasna\.ts$/,namespace:"file"},()=>({contents:jasnaMock,loader:"ts"}));
    builder.onLoad({filter:/[\\/]api\.ts$/},()=>({contents:"export const API_BASE='';export const api={openPath:async path=>window.opened.push(path)};",loader:"ts"}));
    builder.onLoad({filter:/[\\/]appClose\.ts$/},()=>({contents:"export async function registerAppCloseGuard(guard){window.guards.add(guard);return()=>window.guards.delete(guard);}",loader:"ts"}));
  }}],define:{"import.meta.env.DEV":"false","import.meta.env.VITE_API_BASE":'""'},logOverride:{"empty-import-meta":"silent"}});
const {chromium}=createRequire(import.meta.url)(process.env.IMAGE_BROWSER_TEST_PLAYWRIGHT);
const browser=await chromium.launch({executablePath:process.env.IMAGE_BROWSER_TEST_EXECUTABLE,headless:true});
try{
  const context=await browser.newContext({viewport:{width:1440,height:1080}}),errors=[];
  const html="<style>"+bundle.outputFiles.find(file=>file.path.endsWith(".css")).text+"\n*{box-sizing:border-box}body{margin:0;background:var(--bg-app);color:var(--text)}#root{height:100vh}</style><div id='root'></div>";
  const javascript=bundle.outputFiles.find(file=>file.path.endsWith(".js")).text;
  await context.route("http://localhost:14278/**",route=>route.fulfill({contentType:"text/html",body:html}));
  async function openPage(){
    const page=await context.newPage();page.on("pageerror",error=>errors.push(error.message));
    await page.goto("http://localhost:14278/");await page.addScriptTag({content:javascript});
    await page.getByRole("button",{name:"Jasna 设置",exact:true}).waitFor();return page;
  }
  let page=await openPage();
  const field=name=>page.getByRole("textbox",{name,exact:true});
  const numeric=[["采样步数","40"],["去噪强度","0.6"],["随机种子","7"]];
  await page.getByRole("button",{name:"Jasna 设置",exact:true}).click();
  const python=page.getByRole("combobox",{name:"Python",exact:true});
  await page.waitForFunction(()=>document.querySelector(".jasna-python-select optgroup[label='llmchat-training-py312']"));
  assert.deepEqual(await python.locator("optgroup").evaluateAll(nodes=>nodes.map(node=>node.label)),["llmchat-schemes-py313","llmchat-training-py312"]);
  assert.deepEqual(await python.locator("optgroup option").allTextContents(),["D:/anaconda3/envs/llmchat-schemes-py313/python.exe","D:/anaconda3/envs/llmchat-training-py312/python.exe"]);
  assert.equal(await python.locator(":scope>option").last().getAttribute("value"),"__manual__");
  if(process.env.JASNA_TEST_SCREENSHOT){
    await python.click();await page.screenshot({path:process.env.JASNA_TEST_SCREENSHOT.replace(/\.png$/,"-environments.png")});await page.keyboard.press("Escape");
  }

  await page.getByRole("button",{name:"查询版本",exact:true}).click();
  assert.match(await page.locator(".jasna-detail").innerText(),/官方 version/);
  await page.getByRole("button",{name:"返回处理",exact:true}).click();

  for(const [name,value] of numeric){
    const input=field(name);
    assert.match(await input.getAttribute("title"),/范围/);
    await input.fill("");assert.equal(await input.inputValue(),"");
    assert.equal(await input.getAttribute("aria-invalid"),"false","clearing does not immediately show an error");
    assert.equal(await input.locator("..").locator(".jasna-field-error").count(),0);
    await input.press("Tab");
    assert.equal(await input.getAttribute("aria-invalid"),"true");
    assert.equal(await input.locator("..").getByRole("alert").innerText(),"请填写数字");
    assert.equal(await page.getByRole("dialog").count(),0,"validation is inline, never a modal");
    assert.equal(await input.evaluate(element=>getComputedStyle(element).borderTopColor),await input.locator("..").getByRole("alert").evaluate(element=>getComputedStyle(element).color));
    await input.fill(value);await input.press("Tab");assert.equal(await input.getAttribute("aria-invalid"),"false");
  }
  assert.match(await field("采样步数").getAttribute("title"),/采样.*耗时/);
  assert.match(await field("去噪强度").getAttribute("title"),/改动幅度/);
  assert.match(await field("随机种子").getAttribute("title"),/复现.*4294967295/);
  await field("采样步数").fill("101");assert.equal(await field("采样步数").inputValue(),"101");await field("采样步数").press("Tab");assert.equal(await field("采样步数").inputValue(),"100");
  await field("采样步数").fill("40");await field("采样步数").press("Tab");
  await field("去噪强度").fill(".8");assert.equal(await field("去噪强度").inputValue(),".8");await field("去噪强度").press("Tab");assert.equal(await field("去噪强度").inputValue(),"0.7");
  await field("去噪强度").fill(".6");await field("去噪强度").press("Tab");assert.equal(await field("去噪强度").inputValue(),"0.6");
  await field("随机种子").fill("4294967296");await field("随机种子").press("Tab");assert.equal(await field("随机种子").inputValue(),"4294967295");
  await field("随机种子").fill("007");await field("随机种子").press("Tab");assert.equal(await field("随机种子").inputValue(),"7");
  await page.getByRole("button",{name:"添加图片或视频",exact:true}).click();
  await field("采样步数").fill("");await page.getByRole("button",{name:"开始处理",exact:true}).click();
  assert.equal(await page.evaluate(()=>window.calls.length),0,"empty draft never runs with a stale valid value");
  await field("采样步数").fill("40");await field("采样步数").press("Tab");
  await page.getByRole("button",{name:"开始处理",exact:true}).click();
  await page.getByRole("status").filter({hasText:"队列处理完成"}).waitFor();
  assert.equal(await page.evaluate(()=>window.calls.length),3);
  assert.ok((await page.evaluate(()=>window.calls)).every(call=>call.options.steps===40&&call.options.strength===.6&&call.options.seed===7));
  const rows=()=>page.locator(".jasna-queue tbody tr");
  assert.deepEqual(await rows().locator("td:nth-child(3)").allTextContents(),["完成","失败","完成"]);
  await rows().first().getByRole("button",{name:"image.png",exact:true}).click();
  assert.match(await page.getByRole("region",{name:"处理详情",exact:true}).locator("pre").last().textContent(),/官方处理日志 E:\/input\/image.png/);
  await rows().first().getByRole("button",{name:"打开结果",exact:true}).click();assert.deepEqual(await page.evaluate(()=>window.opened),["E:/output/image.png"]);
  await rows().first().getByRole("button",{name:"对比",exact:true}).click();await page.getByRole("dialog").waitFor();await page.keyboard.press("Escape");
  if(process.env.JASNA_TEST_SCREENSHOT)await page.screenshot({path:process.env.JASNA_TEST_SCREENSHOT});
  await page.evaluate(()=>window.closeSafely());await page.close();

  page=await openPage();await rows().first().waitFor();
  assert.equal(await rows().count(),3,"finished and failed records survive a new window");
  assert.deepEqual(await rows().locator("td:nth-child(3)").allTextContents(),["完成","失败","完成"]);
  assert.match(await page.getByRole("region",{name:"处理详情",exact:true}).locator("pre").last().textContent(),/官方处理日志 E:\/input\/image.png/);
  assert.equal(await field("采样步数").inputValue(),"40");assert.equal(await field("去噪强度").inputValue(),"0.6");assert.equal(await field("随机种子").inputValue(),"7");
  assert.equal(await page.evaluate(()=>window.calls.length),0,"restoring history never reruns jobs");
  await page.evaluate(()=>{window.files=["E:/input/interrupted.png"];window.holdProcessing=true;});
  await page.getByRole("button",{name:"添加图片或视频",exact:true}).click();await page.getByRole("button",{name:"开始处理",exact:true}).click();
  await page.waitForFunction(()=>window.calls.some(call=>call.input.endsWith("interrupted.png")));
  await page.evaluate(()=>window.closeSafely());await page.close();page=await openPage();
  await rows().first().waitFor();assert.equal(await rows().count(),4);
  const interrupted=rows().filter({hasText:"interrupted.png"});assert.match(await interrupted.innerText(),/已停止/);
  await interrupted.getByRole("button",{name:"interrupted.png",exact:true}).click();assert.match(await page.getByRole("region",{name:"处理详情",exact:true}).innerText(),/上次处理未完成/);
  assert.equal(await page.evaluate(()=>window.calls.length),0);
  await page.getByRole("button",{name:"清空列表",exact:true}).click();await page.evaluate(()=>window.closeSafely());await page.reload();await page.addScriptTag({content:javascript});
  await page.getByRole("button",{name:"Jasna 设置",exact:true}).waitFor();assert.equal(await rows().count(),0,"explicitly clearing the list remains cleared");


  await field("采样步数").fill("0");assert.equal(await field("采样步数").inputValue(),"0");await field("采样步数").press("Tab");assert.equal(await field("采样步数").inputValue(),"1");
  const search=page.getByRole("textbox",{name:"查找 Jasna 参数",exact:true});
  await search.fill("stream-port");const port=field("流媒体端口");
  await port.fill("9000");await port.fill("");assert.equal(await port.inputValue(),"");assert.equal(await port.getAttribute("aria-invalid"),"false");
  await port.press("Tab");assert.equal(await port.inputValue(),"");assert.equal(await port.getAttribute("aria-invalid"),"true");
  await port.fill("99999");assert.equal(await port.inputValue(),"99999");await port.press("Tab");assert.equal(await port.inputValue(),"65535");
  await port.fill("0");assert.equal(await port.inputValue(),"0");await port.press("Tab");assert.equal(await port.inputValue(),"1");
  await port.fill("9000");await port.press("Tab");
  await search.fill("cq");const cq=field("编码质量 CQ");await cq.fill("100");await cq.press("Tab");assert.equal(await cq.inputValue(),"51");
  await cq.fill("28");await cq.press("Tab");await search.fill("");
  await page.getByRole("combobox",{name:"修复模型",exact:true}).selectOption("ltx-8step");
  await page.waitForFunction(()=>document.querySelector("select[aria-label='局部增强'] option[value='unet-4x']").disabled);
  await search.fill("temporal-overlap");const overlap=field("时间重叠帧数");
  await overlap.fill("100");assert.equal(await overlap.inputValue(),"100");await overlap.press("Tab");assert.equal(await overlap.inputValue(),"44");
  await overlap.fill("8");await overlap.press("Tab");
  await search.fill("ltx-auto-split");await field("LTX 自动分流阈值（画面高度百分比）").fill("12");await field("LTX 自动分流阈值（画面高度百分比）").press("Tab");
  await page.waitForFunction(()=>!document.querySelector("select[aria-label='局部增强'] option[value='unet-4x']").disabled);
  await page.getByRole("combobox",{name:"修复模型",exact:true}).selectOption("basicvsrpp");await search.fill("");
  await page.getByRole("combobox",{name:"处理方式",exact:true}).selectOption("benchmark");
  await page.getByRole("button",{name:"开始性能测试",exact:true}).click();await page.getByRole("status").filter({hasText:"队列处理完成"}).waitFor();
  assert.equal((await page.evaluate(()=>window.calls)).at(-1).options.operation,"benchmark");
  await page.getByRole("button",{name:"清空列表",exact:true}).click();
  await page.getByRole("combobox",{name:"处理方式",exact:true}).selectOption("process");
  await page.evaluate(()=>window.files=["E:/input/only-video.mp4"]);
  await page.getByRole("button",{name:"添加图片或视频",exact:true}).click();await field("采样步数").fill("");
  await page.getByRole("button",{name:"开始处理",exact:true}).click();await page.getByRole("status").filter({hasText:"队列处理完成"}).waitFor();
  assert.equal((await page.evaluate(()=>window.calls)).at(-1).input,"E:/input/only-video.mp4");
  await page.getByRole("button",{name:"清空列表",exact:true}).click();

  for(const theme of ["paper","ink"]){
    await page.evaluate(value=>document.documentElement.dataset.theme=value,theme);await page.waitForTimeout(180);
    for(const [name] of numeric){await field(name).fill("");await field(name).press("Tab");}
    const positions=await page.locator(".jasna-param-grid input").evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().y));assert.equal(new Set(positions).size,1);
    if(process.env.JASNA_TEST_SCREENSHOT)await page.screenshot({path:process.env.JASNA_TEST_SCREENSHOT.replace(/\.png$/,"-"+theme+"-errors.png")});
    for(const [name,value] of numeric){await field(name).fill(value);await field(name).press("Tab");}
  }
  assert.deepEqual(await page.evaluate(()=>window.notices.filter(notice=>notice.kind==="error")),[]);
  assert.deepEqual(errors,[]);
  console.log("Jasna checks passed: environment-name/path groups; all CLI groups, settings queries, six LTX models and compatible enhancement, benchmark and video-only validation; clearable numeric drafts with blur-only empty errors, blur clamping, normalization and tooltips; safe run validation; durable completed/failed/interrupted history, logs and output paths; no automatic reruns; clear-history persistence; themes and aligned error layout.");
}finally{await browser.close();}
