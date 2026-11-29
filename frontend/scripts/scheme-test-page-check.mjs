import assert from "node:assert/strict";
import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import JSZip from "jszip";

// Exercise the current page with real browser storage and image blobs, without running models.
const schemeMock = [
  "export async function clearJasnaSchemeCache(config,removed,retained){(window.cacheClears??=[]).push({removed:removed.map(r=>r.id),retained:retained.map(r=>r.id)});if(window.cacheClearFail)throw Error('模拟缓存清理失败');}",
  "export const schemeChoices=[{id:'illustrious-line-refine',label:'Illustrious · 轮廓重绘'},{id:'illustrious',label:'Illustrious · 动漫局部修复'},{id:'aletheia',label:'Aletheia',description:'ONNX 马赛克修复，使用手动蒙版。需要项目源码和 mosaic.onnx。'},{id:'codeformer',label:'CodeFormer',description:'人脸补全实验，需要对齐的人脸及模型权重。'},{id:'hentai',label:'hent-AI · ONNX 检测',description:'检测框可用于其他修复方案。'}];",
  "export const isExternalScheme=id=>id!=='illustrious-line-refine'&&id!=='illustrious';",
  "schemeChoices.push({id:'jasna',label:'Jasna',description:'SD 1.5 自动检测修复，按测试蒙版回贴。'});",
  "export const readSchemeEnvironments=()=>JSON.parse(localStorage.getItem('fixture-environments')||'null')??({aletheia:{project:'a',python:'python'},codeformer:{project:'c',python:'python'},hentai:{project:'h',python:'python'}});",
  "export const discoverSchemeEnvironments=async()=>({});export const mergeSchemeEnvironments=saved=>saved;export const saveSchemeEnvironments=value=>localStorage.setItem('fixture-environments',JSON.stringify(value));",
  "export const inspectScheme=id=>{window.inspections.push(id);if(window.activeInspections)return Promise.reject(Error('已有 AI 风格重绘任务正在运行'));window.activeInspections++;window.peakInspections=Math.max(window.peakInspections,window.activeInspections);return new Promise((resolve,reject)=>window.inspectResolvers[id]={resolve,reject}).finally(()=>window.activeInspections--);};",
  "export const cancelScheme=async(id,engine)=>{(window.schemeCancellations??=[]).push({id,engine});window.finishScheme?.();};",
  "export async function runJasnaSchemeBatch(input){(window.schemeBatches??=[]).push(input);const summaries=[];for(const job of input.jobs){input.signal.throwIfAborted();input.onItem({id:job.id,running:true});try{const value=await runScheme({...job,engine:'jasna',seed:input.seed,promptId:input.promptId,signal:input.signal,progress:input.progress,jasna:{config:input.config,options:{...input.options,seed:input.seed}}});input.signal.throwIfAborted();const cacheKey=job.id.replaceAll('-','').padEnd(64,'0'),cached=!!window.schemeCacheHit;input.onItem({id:job.id,result:{...value,cacheKey,cached}});summaries.push({id:job.id,result:{cacheKey,cached,...(!cached?{seconds:37.6,...(input.jobs.length>1?{timingScope:'batch'}:{})}:{})}});}catch(error){input.signal.throwIfAborted();input.onItem({id:job.id,result:{error:String(error)}});}}for(const event of summaries)input.onItem(event);}",
  "export async function runScheme(input){window.runs.push({engine:input.engine,seed:input.seed,boxes:input.boxes,promptId:input.promptId,jasna:input.jasna});if(window.holdScheme){window.schemeProgress=input.progress;await new Promise(resolve=>window.finishScheme=resolve);}if(input.engine==='codeformer'||input.engine==='hentai')throw Error('模拟失败');return {blob:await window.imageBlob()};}",
].join("\n");
const datasetMock = [
  "export const datasetParts={male_external:'男',female_external:'女',other:'其他'};",
  "export const readDatasetCatalog=()=>[{path:'fixture',title:'测试集',count:54}];",
  "export async function openTrainingDataset(){return {reference:{path:'E:/datasets/set/manifest.json',title:'测试集'},data:{images:Array.from({length:54},(_,i)=>({id:'image-'+i,name:i<2?'same.png':'sample-'+i+'.png',file:'image-'+i+'.png',width:800,height:600,sourceHash:'hash-'+i,annotation:{mosaic:{boxes:[[40,50,120,130]]}}})),read:()=>window.imageBlob()}};}",
].join("\n");
const entry = [
  "import{JasnaSchemeConfigurationWindow}from'./components/JasnaSchemeConfigurationWindow';import{isJasnaSchemeWindow}from'./jasnaSchemeConfiguration';",
  "import React,{StrictMode} from 'react';import{createRoot}from'react-dom/client';",
  "import{JasnaPage}from'./components/JasnaPage';import{SchemeTestPage}from'./components/SchemeTestPage';import{getAppDownloads}from'./appDownloads';",
  "import'./styles.css';import'./unityOffline.css';",
  "window.inspections=[];window.inspectResolvers={};window.activeInspections=0;window.peakInspections=0;window.runs=[];window.comfyChecks=0;window.isTauri=true;window.getDownloads=getAppDownloads;window.saveCalls=[];window.revealed=[];window.modelInspections=[];window.pendingModels=[];window.failModels=false;window.holdModels=false;",
  "window.appGuards=new Set();window.closeSafely=async()=>{for(const guard of window.appGuards)await guard();};",
  "window.chosenProject='E:/chosen/project';window.chosenPython='D:/manual/python.exe';window.fileDialogs=[];",
  "window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:async(cmd,args)=>{if(cmd==='read_jasna_session')return JSON.parse(localStorage.getItem('fixture-native-jasna-session')||'null');if(cmd==='write_jasna_session'){localStorage.setItem('fixture-native-jasna-session',JSON.stringify(args.session));return;}if(cmd==='run_style_redraw'&&args.profile?.engine==='jasna'&&args.profile.inspect)return {ready:true,missing:[],authorization:'Active offline'};if(cmd==='run_style_redraw'&&args.profile?.operation==='models'){window.modelInspections.push(args.profile);if(window.failModels)throw Error('模拟模型检查失败');const installed=!args.profile.executable.includes('missing');const result={directory:'E:/Jasna/models',models:[{name:'SD 1.5',installed,missing:installed?[]:['model.enc']}],detectionModels:['rfdetr-v6'],detectionCatalog:[{name:'rfdetr-v6',installed:true,path:'E:/Jasna/models/rfdetr.pt'},{name:'rfdetr-v6-large',installed:false,path:'E:/Jasna/models/large.pt'}]};if(window.holdModels)return new Promise(resolve=>window.pendingModels.push({executable:args.profile.executable,resolve:()=>resolve(result)}));return result;}if(cmd==='run_style_redraw')return {softwareDirectory:'E:/software',environments:{jasna:{executable:'E:/Jasna/jasna.exe',python:'D:/conda/envs/detected/python.exe'},aletheia:{project:'installed-a',python:'D:/conda/envs/detected/python.exe',weights:''}},training:{python:'D:/conda/envs/training/python.exe'},globalPython:'D:/global/python.exe'};if(cmd==='read_file_bytes')return (await window.imageBlob()).arrayBuffer();if(cmd==='file_stat')return [100,1];if(cmd==='plugin:dialog|open'){window.fileDialogs.push(args.options);return args.options.directory?window.chosenProject:window.chosenPython;}if(cmd==='read_redraw_queue'){window.comfyChecks++;return new Promise(resolve=>window.comfyResolve=resolve);}if(cmd==='plugin:dialog|save'){window.saveCalls.push(args);return 'D:/fixture/result.png';}if(cmd==='write_file_bytes')return;throw Error(cmd);}};",
  "const canvas=document.createElement('canvas');canvas.width=800;canvas.height=600;const ctx=canvas.getContext('2d');ctx.fillStyle='#356787';ctx.fillRect(0,0,800,600);window.imageBlob=()=>new Promise(resolve=>canvas.toBlob(resolve,'image/png'));",
  "window.notices=[];window.addEventListener('llmchat:notice',e=>window.notices.push(e.detail));",
  "window.downloads=[];HTMLAnchorElement.prototype.click=function(){window.downloads.push(fetch(this.href).then(r=>r.arrayBuffer()));};",
  "window.fixtureRoot=createRoot(document.getElementById('root'));window.fixtureRoot.render(<StrictMode>{isJasnaSchemeWindow?<JasnaSchemeConfigurationWindow/>:localStorage.getItem('fixture-page')==='jasna'?<JasnaPage active/>:<SchemeTestPage/>}</StrictMode>);",
].join("\n");
const bundle=await build({stdin:{resolveDir:fileURLToPath(new URL("../src",import.meta.url)),loader:"tsx",contents:entry},
  bundle:true,write:false,platform:"browser",format:"iife",outfile:"fixture.js",
  plugins:[{name:"offline-scheme-fixture",setup(builder){
    builder.onLoad({filter:/[\\/]api\.ts$/},()=>({contents:"export const API_BASE='';export const api={revealPath:async path=>window.revealed.push(path),openPath:async()=>{}};",loader:"ts"}));
    builder.onLoad({filter:/[\\/]WindowControls\.tsx$/},()=>({contents:"export function AuxiliaryWindowChrome({title,children}){return <div className='game-aux-shell'><header className='window-bar'>{title}</header><div className='game-aux-content'>{children}</div></div>;}",loader:"tsx"}));
    builder.onLoad({filter:/[\\/]benchmark[\\/]schemeTests\.ts$/},()=>({contents:schemeMock,loader:"ts"}));
    builder.onLoad({filter:/[\\/]benchmark[\\/]trainingDatasets\.ts$/},()=>({contents:datasetMock,loader:"ts"}));
    builder.onLoad({filter:/[\\/]appClose\.ts$/},()=>({contents:"export async function registerAppCloseGuard(guard){window.appGuards.add(guard);return()=>window.appGuards.delete(guard);}",loader:"ts"}));
  }}],define:{"import.meta.env.DEV":"false","import.meta.env.VITE_API_BASE":'""'},logOverride:{"empty-import-meta":"silent"},
});
const {chromium}=createRequire(import.meta.url)(process.env.IMAGE_BROWSER_TEST_PLAYWRIGHT);
const browser=await chromium.launch({executablePath:process.env.IMAGE_BROWSER_TEST_EXECUTABLE,headless:true});
try {
  const context=await browser.newContext({viewport:{width:1920,height:1080}});
  const css=bundle.outputFiles.find(file=>file.path.endsWith(".css")).text;
  const html="<style>"+css+"\n*{box-sizing:border-box}body{margin:0;background:var(--bg-app);color:var(--text)}#root{height:100vh}</style><div id='root'></div>";
  const javascript=bundle.outputFiles.find(file=>file.path.endsWith(".js")).text;
  await context.route("http://localhost:14277/**",route=>route.fulfill({contentType:"text/html",body:html}));
  const errors=[];
  async function openPage(failRead=false){
    const page=await context.newPage();page.on("pageerror",error=>errors.push(error.message));
    await page.goto("http://localhost:14277/");
    if(failRead)await page.evaluate(()=>{const open=indexedDB.open.bind(indexedDB);let fail=true;indexedDB.open=(...args)=>{if(fail){fail=false;throw Error("模拟读取失败");}return open(...args);};});
    await page.addScriptTag({content:javascript});
    if(failRead){await page.getByRole("alert").filter({hasText:"模拟读取失败"}).waitFor();await page.getByRole("button",{name:"重试",exact:true}).click();}
    await page.getByRole("combobox",{name:"数据集",exact:true}).waitFor();return page;
  }
  if(process.env.SCHEME_QUEUE_CHECK){const {checkSchemeQueue}=await import("./scheme-test-queue-check.mjs");await checkSchemeQueue({context,openPage,javascript,errors});}else{
  let page=await openPage();
  const rows=()=>page.locator(".scheme-test-browser .scheme-test-tile"), stage=()=>page.locator(".training-dataset-canvas").first();
  const source=page.getByRole("toolbar",{name:"数据来源"});
  assert.equal(await source.locator(".scheme-test-source-field").innerText(),"选择已有数据集\n测试集 · 54 张");
  assert.equal(await source.locator(".scheme-test-scheme-panel-toggle").evaluate(element=>getComputedStyle(element).borderRightWidth),"0px");
  await page.getByRole("combobox",{name:"数据集",exact:true}).selectOption("fixture");
  await rows().first().waitFor();assert.equal(await rows().count(),48);
  await rows().first().locator(".training-dataset-sample").click();await stage().locator("img").waitFor();
  const view=page.locator(".scheme-test-browser").getByRole("group",{name:"图片列表展示方式",exact:true});
  assert.equal(await view.locator("svg").count(),2);
  assert.equal(await view.locator("button.unity-btn").count(),0,"view switch differs from action buttons");
  await view.getByRole("button",{name:"缩略图",exact:true}).focus();await page.keyboard.press("Space");
  assert.equal(await page.locator(".scheme-test-browser .scheme-test-images").getAttribute("data-layout"),"thumbnails");
  assert.equal(await page.locator(".dataset-picker-check input:checked").count(),0,"view-switch keys do not change image selection");
  await view.getByRole("button",{name:"列表",exact:true}).click();
  const controls=page.locator(".scheme-test-controls"),internal=page.getByRole("region",{name:"内置方案",exact:true}),external=page.getByRole("region",{name:"外部方案",exact:true});
  assert.equal(await controls.locator(".scheme-test-controls-head input[aria-label='测试种子']").count(),1);
  assert.equal(await controls.locator(".scheme-test-scheme-options,.scheme-test-engine-env,.scheme-test-parameters,.scheme-test-scheme-summary,.scheme-test-common-inspection,details").count(),0);
  assert.equal(await page.locator(".scheme-test-actions").getByRole("button",{name:"检查接口",exact:true}).count(),0);
  assert.deepEqual(await controls.locator(".scheme-test-scheme-stack").evaluateAll(nodes=>nodes.map(node=>getComputedStyle(node).overflowY)),["visible","visible"]);
  assert.equal(await internal.locator(".scheme-test-scheme-hint").evaluate(element=>getComputedStyle(element).paddingInlineStart),"0px");
  const unselectedConfig=external.locator("[data-scheme-id='aletheia']");
  assert.equal(await unselectedConfig.getByRole("checkbox").isChecked(),false);
  await unselectedConfig.getByRole("button",{name:"展开 Aletheia 配置",exact:true}).click();
  assert.equal(await unselectedConfig.locator(".scheme-test-scheme-env").isVisible(),true);
  assert.equal(await unselectedConfig.getByRole("checkbox").isChecked(),false,"opening configuration never selects the scheme");
  const rowBounds=await unselectedConfig.locator(".scheme-test-scheme-row").boundingBox(),toggleBounds=await unselectedConfig.locator(".scheme-test-env-toggle").boundingBox();
  assert.ok(Math.abs(rowBounds.y-toggleBounds.y)<1&&Math.abs(rowBounds.height-toggleBounds.height)<1,"expand button fills the complete item height");
  await unselectedConfig.getByRole("button",{name:"选择 Aletheia 源码目录",exact:true}).click();
  assert.equal(await unselectedConfig.getByRole("textbox",{name:"源码目录",exact:true}).inputValue(),"E:/chosen/project");
  const python=unselectedConfig.getByRole("combobox",{name:"Python 程序",exact:true});
  await python.click();await page.getByRole("option",{name:"本地全局配置",exact:true}).click();
  assert.equal(await python.inputValue(),"本地全局配置");
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem("fixture-environments")).aletheia.python),"D:/global/python.exe");
  await python.click();await page.getByRole("option",{name:"training",exact:true}).locator("strong").click();
  assert.equal(await python.inputValue(),"training");
  assert.equal(await unselectedConfig.locator(".scheme-test-python-select select").inputValue(),"D:/conda/envs/training/python.exe");
  await python.click();await page.getByRole("option",{name:"手动选择 Python…",exact:true}).click();await page.waitForFunction(()=>JSON.parse(localStorage.getItem("fixture-environments")).aletheia.python==="D:/manual/python.exe");
  await page.evaluate(()=>window.chosenPython=null);await python.click();await page.getByRole("option",{name:"手动选择 Python…",exact:true}).click();
  await page.waitForFunction(()=>window.fileDialogs.length===3);assert.equal(await python.inputValue(),"manual");
  assert.equal(await page.evaluate(()=>window.fileDialogs[0].directory),true);
  assert.equal(await unselectedConfig.getByRole("checkbox").isChecked(),false,"directory and Python selection never select the scheme");
  await unselectedConfig.getByRole("button",{name:"收起 Aletheia 配置",exact:true}).click();
  await controls.getByRole("button",{name:"全选",exact:true}).click();
  assert.equal(await controls.getByRole("button",{name:"取消全选",exact:true}).count(),1);
  await controls.getByRole("button",{name:"取消全选",exact:true}).click();
  assert.equal(await controls.locator("input[type=checkbox]:checked").count(),0);
  assert.equal(await page.getByRole("button",{name:"接口检测",exact:true}).isDisabled(),true);
  assert.equal(await page.getByRole("button",{name:"环境检测",exact:true}).isDisabled(),true);
  await controls.getByRole("button",{name:"全选",exact:true}).click();
  assert.equal(await internal.locator(".scheme-test-scheme-section-head .scheme-test-scheme-badge").count(),1);
  await external.locator("[data-scheme-id='jasna'] input[type=checkbox]").uncheck();
  assert.equal(await external.locator(".scheme-test-scheme-row .scheme-test-scheme-badge").count(),3);
  await page.getByRole("button",{name:"接口检测",exact:true}).click();
  await page.waitForFunction(()=>window.comfyChecks===1);
  assert.equal(await page.evaluate(()=>window.inspections.length),0,"internal detection never inspects external environments");
  await page.evaluate(()=>window.comfyResolve({online:true}));
  await page.getByRole("status").filter({hasText:"接口检测完成：2 个通过，0 个待处理"}).waitFor();
  assert.equal(await internal.locator(".scheme-test-scheme-badge").getAttribute("data-tone"),"ok");
  await page.getByRole("button",{name:"环境检测",exact:true}).click();
  await page.waitForFunction(()=>window.activeInspections===1);
  assert.deepEqual(await page.evaluate(()=>window.inspections),["aletheia"],"exclusive native worker receives one probe at a time");
  await page.evaluate(()=>window.inspectResolvers.aletheia.resolve({ready:true,missing:[]}));
  await page.waitForFunction(()=>window.inspections.length===2);
  await page.evaluate(()=>window.inspectResolvers.codeformer.resolve({ready:true,missing:[]}));
  await page.waitForFunction(()=>window.inspections.length===3);
  await page.evaluate(()=>window.inspectResolvers.hentai.resolve({ready:true,missing:[]}));
  await page.getByRole("status").filter({hasText:"环境检测完成：3 个通过，0 个待处理"}).waitFor();
  assert.deepEqual(await external.locator(".scheme-test-scheme-badge").evaluateAll(nodes=>nodes.map(node=>node.dataset.tone)),["ok","ok","ok"]);
  assert.equal(await page.evaluate(()=>window.peakInspections),1);
  assert.equal(await page.evaluate(()=>window.comfyChecks),1,"two selected internal schemes share one ComfyUI call; external detection does not repeat it");
  await page.getByRole("button",{name:"环境检测",exact:true}).click();await page.waitForFunction(()=>window.inspections.length===4);
  await page.evaluate(()=>window.inspectResolvers.aletheia.reject(Error("接口故障")));
  await page.waitForFunction(()=>window.inspections.length===5);await page.evaluate(()=>window.inspectResolvers.codeformer.resolve({ready:true,missing:[]}));
  await page.waitForFunction(()=>window.inspections.length===6);await page.evaluate(()=>window.inspectResolvers.hentai.resolve({ready:true,missing:[]}));
  await page.getByRole("status").filter({hasText:"环境检测完成：2 个通过，1 个待处理"}).waitFor();
  assert.deepEqual((await page.evaluate(()=>window.inspections)).slice(3),["aletheia","codeformer","hentai"],"failed first probe does not skip later schemes");
  const aletheia=external.locator("[data-scheme-id='aletheia']");
  assert.equal(await aletheia.locator(".scheme-test-scheme-badge").getAttribute("title"),"接口故障");
  assert.equal(await external.locator("[data-scheme-id='codeformer'] .scheme-test-scheme-badge").getAttribute("data-tone"),"ok");
  assert.equal(await aletheia.locator(".scheme-test-scheme-env").isVisible(),false,"selecting a scheme does not expand configuration");
  await aletheia.getByRole("button",{name:"展开 Aletheia 配置",exact:true}).click();
  await aletheia.getByRole("textbox",{name:"源码目录",exact:true}).fill("configured-a");
  assert.equal(await aletheia.locator(".scheme-test-scheme-badge").getAttribute("title"),"待检查");
  await aletheia.locator(".scheme-test-scheme-badge").click();assert.equal(await aletheia.getByRole("checkbox").isChecked(),true);
  await aletheia.getByRole("button",{name:"收起 Aletheia 配置",exact:true}).click();
  assert.equal(await aletheia.locator(".scheme-test-scheme-env").isVisible(),false);assert.equal(await aletheia.getByRole("checkbox").isChecked(),true);
  await page.keyboard.press("Space");assert.equal(await aletheia.locator(".scheme-test-scheme-env").isVisible(),true);
  assert.equal(await aletheia.getByRole("textbox",{name:"源码目录",exact:true}).inputValue(),"configured-a");
  await aletheia.getByRole("button",{name:"收起 Aletheia 配置",exact:true}).click();
  const detector=external.locator("[data-scheme-id='hentai']");
  await detector.getByRole("checkbox").uncheck();assert.equal(await detector.locator(".scheme-test-scheme-badge").count(),0);
  await detector.getByRole("button",{name:/^展开 .* 配置$/}).click();
  assert.equal(await detector.locator(".scheme-test-scheme-env").isVisible(),true);assert.equal(await detector.getByRole("checkbox").isChecked(),false);
  await detector.getByRole("textbox",{name:"源码目录",exact:true}).fill("E:/unchecked/source");
  assert.equal(await detector.getByRole("checkbox").isChecked(),false,"editing an unselected scheme does not select it");
  await detector.getByRole("checkbox").check();assert.equal(await detector.locator(".scheme-test-scheme-env").isVisible(),true);
  const divider=page.getByRole("separator",{name:"调整方案栏宽度",exact:true});
  const seed=page.getByRole("textbox",{name:"测试种子",exact:true});
  assert.equal(await seed.getAttribute("type"),"text");assert.match(await seed.getAttribute("title"),/复现.*4294967295/);
  await seed.fill("111");await seed.fill("0111");assert.equal(await seed.inputValue(),"111");
  await seed.fill("4294967296");assert.equal(await seed.inputValue(),"4294967295");
  await seed.fill("-1");assert.equal(await seed.inputValue(),"4294967295");await seed.fill("1.5");assert.equal(await seed.inputValue(),"4294967295");
  await seed.fill("");assert.equal(await seed.inputValue(),"0");
  await divider.focus();await page.keyboard.press("End");assert.ok((await seed.boundingBox()).width<=89,"seed field remains short even in a wide sidebar");
  await divider.focus();await page.keyboard.press("Home");
  assert.ok(await controls.evaluate(element=>element.scrollWidth<=element.clientWidth+1),"minimum-width sidebar does not overflow horizontally");
  await divider.dblclick();
  await rows().first().getByRole("checkbox").check();await rows().nth(1).getByRole("checkbox").check();
  await page.getByRole("button",{name:"加入任务队列",exact:true}).click();
  await page.locator(".scheme-test-task-queue .scheme-test-queue-item").first().waitFor();
  await seed.fill("42");
  await stage().locator("img").waitFor();
  await stage().focus();await page.keyboard.press("v");
  await stage().locator("rect[data-mosaic-box]").click();
  await page.keyboard.press("ArrowRight");
  await page.getByRole("button",{name:"测试已选图片",exact:true}).click();
  await page.waitForFunction(()=>window.runs.length===10);
  await page.getByRole("status").filter({hasText:"测试完成"}).waitFor();
  assert.ok((await page.evaluate(()=>window.runs)).every(run=>run.seed===42&&run.promptId));
  assert.deepEqual((await page.evaluate(()=>window.runs))[0].boxes,[[41,50,121,130]],"edited masks are used by tests");
  assert.equal(await page.locator(".scheme-result:not(.scheme-result-original)").count(),5);
  await page.getByRole("button",{name:"下载已选",exact:true}).click();
  await page.waitForFunction(()=>window.downloads.length===1);
  const bytes=await page.evaluate(async()=>Array.from(new Uint8Array(await window.downloads[0])));
  const zip=await JSZip.loadAsync(Buffer.from(bytes));
  assert.equal(Object.values(zip.files).filter(file=>!file.dir).length,8);
  await page.getByRole("button",{name:"下载全部结果",exact:true}).click();
  await page.waitForFunction(()=>window.downloads.length===2);
  await page.getByRole("spinbutton",{name:"每行最多",exact:false}).fill("3");
  await page.locator(".scheme-test-browser").getByRole("button",{name:"缩略图",exact:true}).click();
  await page.getByRole("searchbox",{name:"查找测试图片",exact:true}).fill("same");
  await detector.getByRole("checkbox").uncheck();
  assert.equal(await detector.locator(".scheme-test-scheme-env").isVisible(),true,"unchecking does not collapse an open configuration");
  if(process.env.SCHEME_TEST_SCREENSHOT){
    await page.screenshot({path:process.env.SCHEME_TEST_SCREENSHOT});
    const color=await internal.locator(".scheme-test-scheme-badge").evaluate(element=>getComputedStyle(element).color);
    await page.evaluate(()=>document.documentElement.dataset.theme="ink");await page.waitForTimeout(180);
    assert.notEqual(await internal.locator(".scheme-test-scheme-badge").evaluate(element=>getComputedStyle(element).color),color);
    await page.screenshot({path:process.env.SCHEME_TEST_SCREENSHOT.replace(/\.png$/,"-ink.png")});
    await page.evaluate(()=>document.documentElement.dataset.theme="paper");
  }
  await page.getByRole("button",{name:"收起测试方案",exact:true}).click();
  await page.evaluate(()=>window.closeSafely());await page.close();

  page=await openPage(true);
  assert.equal(await page.getByRole("combobox",{name:"数据集",exact:true}).inputValue(),"fixture");
  await rows().first().waitFor();assert.equal(await rows().count(),2);
  assert.equal(await page.getByRole("searchbox",{name:"查找测试图片",exact:true}).inputValue(),"same");
  assert.equal(await page.locator(".dataset-picker-check input:checked").count(),2);
  assert.equal(await page.locator(".scheme-test-browser [data-image-id='image-0']").getAttribute("data-active"),"true");
  assert.equal(await page.locator(".scheme-test-browser .scheme-test-images").getAttribute("data-layout"),"thumbnails");
  assert.equal(await page.getByRole("spinbutton",{name:"每行最多",exact:false}).inputValue(),"3");
  assert.equal(await page.locator(".scheme-result:not(.scheme-result-original)").count(),5,"results including errors survive closing the window");
  await page.waitForFunction(()=>[...document.querySelectorAll(".scheme-result:not(.scheme-result-original) .image-canvas-stage img")].filter(image=>image.naturalWidth===800).length===3);
  assert.equal(await page.evaluate(()=>window.runs.length),0,"restoring results never restarts model work");
  await page.getByRole("button",{name:"展开测试方案",exact:true}).click();
  assert.equal(await page.getByRole("textbox",{name:"测试种子",exact:true}).inputValue(),"42");
  assert.equal(await page.locator(".scheme-test-scheme-stack input:checked").count(),4);
  const restoredEnvironment=page.locator("[data-scheme-id='aletheia']");
  assert.equal(await restoredEnvironment.getByRole("button",{name:"展开 Aletheia 配置",exact:true}).getAttribute("aria-expanded"),"false");
  assert.equal(await restoredEnvironment.locator(".scheme-test-scheme-env").isVisible(),false);
  await restoredEnvironment.getByRole("button",{name:"展开 Aletheia 配置",exact:true}).click();
  assert.equal(await restoredEnvironment.getByRole("textbox",{name:"源码目录",exact:true}).inputValue(),"configured-a");
  const restoredUnselected=page.locator("[data-scheme-id='hentai']");
  assert.equal(await restoredUnselected.getByRole("checkbox").isChecked(),false);
  assert.equal(await restoredUnselected.locator(".scheme-test-scheme-env").isVisible(),true,"expanded state restores independently of selection");
  assert.equal(await restoredUnselected.getByRole("textbox",{name:"源码目录",exact:true}).inputValue(),"E:/unchecked/source");
  assert.equal(await stage().locator("rect[data-mosaic-box]").getAttribute("x"),"41");
  await page.getByRole("searchbox",{name:"查找测试图片",exact:true}).fill("");
  await page.getByRole("button",{name:"下一页",exact:true}).click();
  await page.locator(".scheme-test-browser [data-image-id='image-48'] .training-dataset-sample").click();
  await page.evaluate(()=>window.closeSafely());await page.reload();await page.addScriptTag({content:javascript});
  await page.locator(".scheme-test-browser [data-image-id='image-48'][data-active=true]").waitFor();
  assert.equal(await rows().count(),6,"the list page survives reload");

  const upload=await page.evaluate(async()=>Array.from(new Uint8Array(await (await window.imageBlob()).arrayBuffer())));
  await page.locator("input[type=file]").setInputFiles({name:"uploaded.png",mimeType:"image/png",buffer:Buffer.from(upload)});
  await page.waitForFunction(()=>document.querySelector(".training-dataset-editor-identity strong")?.textContent==="uploaded.png");
  await page.getByRole("combobox",{name:"数据集",exact:true}).selectOption("__local_uploads__");
  await page.locator(".scheme-test-browser .scheme-test-tile .training-dataset-sample").click();
  await rows().first().getByRole("checkbox").check();
  await page.getByRole("button",{name:"加入任务队列",exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll(".scheme-test-queue-item").length===3);
  await page.getByRole("button",{name:"测试当前图",exact:true}).click();
  await page.getByRole("status").filter({hasText:"测试完成"}).waitFor();
  await page.evaluate(()=>window.closeSafely());await page.close();page=await openPage();
  await page.waitForFunction(()=>document.querySelector(".training-dataset-editor-identity strong")?.textContent==="uploaded.png");
  await page.waitForFunction(()=>document.querySelector(".training-dataset-canvas img")?.naturalWidth===800);
  assert.equal(await rows().count(),1,"uploaded file bytes survive a new window");

  const jasnaRow=page.locator("[data-scheme-id='jasna']");
  assert.equal(await jasnaRow.locator('.scheme-test-scheme-env').count(),0);
  assert.equal(await jasnaRow.getByRole('button',{name:'配置 Jasna',exact:true}).getAttribute('aria-expanded'),null);
  await page.evaluate(()=>window.isTauri=false);const jasnaPopupReady=page.waitForEvent('popup');await jasnaRow.getByRole('button',{name:'配置 Jasna',exact:true}).click();
  const jasnaPopup=await jasnaPopupReady;await page.evaluate(()=>window.isTauri=true);jasnaPopup.on('pageerror',error=>errors.push(error.message));await jasnaPopup.waitForLoadState();await jasnaPopup.addScriptTag({content:javascript});
  await jasnaPopup.getByRole('region',{name:'Jasna 测试参数',exact:true}).getByRole('textbox',{name:'种子',exact:true}).waitFor();
  await jasnaPopup.getByText('SD 1.5 文件已安装',{exact:true}).waitFor();
  assert.equal(await jasnaPopup.getByRole('button',{name:'交互式处理图片',exact:true}).count(),0,'configuration-only windows do not show an unwired processing action');
  await jasnaPopup.getByRole('tab',{name:'检测',exact:true}).click();
  assert.equal(await jasnaPopup.locator('.jasna-detector-select option[value="rfdetr-v6"]').getAttribute('data-install'),'已安装');
  assert.equal(await jasnaPopup.locator('.jasna-detector-select option[value="rfdetr-v6-large"]').getAttribute('data-install'),'未下载');
  await jasnaPopup.getByRole('tab',{name:'其他',exact:true}).click();
  const modelRefresh=jasnaPopup.getByRole('button',{name:'检查模型',exact:true});assert.equal(await modelRefresh.isEnabled(),true);
  const inspectionsBefore=await jasnaPopup.evaluate(()=>window.modelInspections.length);await modelRefresh.click();
  await jasnaPopup.waitForFunction(before=>window.modelInspections.length===before+1,inspectionsBefore);
  await jasnaPopup.getByRole('tab',{name:'图片',exact:true}).click();
  assert.equal(await jasnaPopup.getByRole('button',{name:'保存配置',exact:true}).isDisabled(),true);
  assert.equal(await jasnaPopup.locator('.jasna-runtime-fields').isVisible(),true);
  assert.deepEqual(await jasnaPopup.getByRole('tab').allTextContents(),['预处理','模型','检测','放大','输出','图片','其他']);
  const program=jasnaPopup.getByRole('combobox',{name:'Jasna 测试程序',exact:true});
  async function chooseProgram(path){await jasnaPopup.evaluate(path=>window.chosenPython=path,path);await program.click();await jasnaPopup.getByRole('option',{name:'手动选择程序…',exact:true}).click();}
  await chooseProgram('E:/missing/jasna.exe');await jasnaPopup.getByText('SD 1.5 需下载或更新',{exact:true}).waitFor();
  await jasnaPopup.evaluate(()=>{window.failModels=true;});await chooseProgram('E:/failed/jasna.exe');
  await jasnaPopup.getByRole('alert').filter({hasText:'模拟模型检查失败'}).waitFor();
  await jasnaPopup.evaluate(()=>{window.failModels=false;window.holdModels=true;});await chooseProgram('E:/missing-slow/jasna.exe');
  await jasnaPopup.waitForFunction(()=>window.pendingModels.some(item=>item.executable==='E:/missing-slow/jasna.exe'));
  await chooseProgram('E:/Jasna/jasna.exe');await jasnaPopup.waitForFunction(()=>window.pendingModels.some(item=>item.executable==='E:/Jasna/jasna.exe'));
  await jasnaPopup.evaluate(()=>window.pendingModels.find(item=>item.executable==='E:/Jasna/jasna.exe').resolve());
  await jasnaPopup.getByText('SD 1.5 文件已安装',{exact:true}).waitFor();
  await jasnaPopup.evaluate(()=>{window.pendingModels.find(item=>item.executable==='E:/missing-slow/jasna.exe').resolve();window.holdModels=false;});
  await jasnaPopup.waitForTimeout(50);assert.equal(await jasnaPopup.getByText('SD 1.5 文件已安装',{exact:true}).count(),1,'late checks from a previous program cannot replace current installation status');
  assert.match(await jasnaPopup.locator('.jasna-history-metadata').innerText(),/测试种子.*同步更新/);
  assert.match(await jasnaPopup.locator('.jasna-history-metadata').innerText(),/无需预先添加蒙版.*现有区域补修/);
  assert.equal(await jasnaRow.getByRole('checkbox').isChecked(),false);
  await jasnaPopup.getByRole('slider',{name:'步数',exact:true}).evaluate(input=>{input.value='33';input.dispatchEvent(new Event('input',{bubbles:true}));});await jasnaPopup.getByRole('slider',{name:'步数',exact:true}).press('Tab');
  assert.equal(await jasnaPopup.getByRole('button',{name:'保存配置',exact:true}).isDisabled(),false);
  for(const [label,value]of [['强度','0.5'],['种子','111']]){const input=jasnaPopup.getByRole('textbox',{name:label,exact:true});await input.fill(value);await input.press('Tab');}
  await jasnaPopup.getByRole('combobox',{name:'FreeU',exact:true}).selectOption('false');
  await jasnaPopup.getByRole('tab',{name:'预处理',exact:true}).click();await jasnaPopup.getByRole('combobox',{name:'预处理方式',exact:true}).selectOption('tiles');
  const tileSize=jasnaPopup.getByRole('textbox',{name:'分块尺寸',exact:true});await tileSize.fill('');await tileSize.press('Tab');assert.equal(await tileSize.inputValue(),'');assert.equal(await tileSize.getAttribute('aria-invalid'),'true');await tileSize.fill('9999');await tileSize.press('Tab');assert.equal(await tileSize.inputValue(),'2048');await tileSize.fill('512');await tileSize.press('Tab');
  for(const [label,value]of [['重叠宽度','64'],['融合宽度','16']]){const input=jasnaPopup.getByRole('textbox',{name:label,exact:true});await input.fill(value);await input.press('Tab');}
  assert.ok(await jasnaPopup.locator('.jasna-tabbar .jasna-view-bar').count());
  assert.equal(await jasnaPopup.getByRole('button',{name:'保存预设',exact:true}).evaluate(element=>getComputedStyle(element).borderWidth),'0px');
  if(process.env.SCHEME_TEST_SCREENSHOT)await jasnaPopup.screenshot({path:process.env.SCHEME_TEST_SCREENSHOT.replace(/\.png$/,'-jasna-configuration.png')});
  await jasnaPopup.getByRole('button',{name:'保存配置',exact:true}).click();await page.waitForFunction(()=>document.querySelector('[aria-label="测试种子"]')?.value==='111');assert.equal(await jasnaRow.getByRole('checkbox').isChecked(),false);
  await jasnaPopup.waitForFunction(()=>[...document.querySelectorAll('button')].find(button=>button.textContent==='保存配置')?.disabled);assert.equal(await jasnaPopup.getByRole('button',{name:'保存配置',exact:true}).isDisabled(),true);
  await jasnaPopup.close();
  for(const checkbox of await page.locator('.scheme-test-scheme-select input[type=checkbox]').all())await checkbox.uncheck();
  await jasnaRow.getByRole('checkbox').check();assert.equal(await stage().locator('rect[data-mosaic-box]').count(),0,'uploaded image starts without a manual mask');
  await page.getByRole('button',{name:'环境检测',exact:true}).click();await page.getByRole('status').filter({hasText:'环境检测完成：1 个通过，0 个待处理'}).waitFor();
  assert.equal(await jasnaRow.locator('.scheme-test-scheme-badge').innerText(),'就绪');assert.equal(await jasnaRow.locator('.scheme-test-scheme-badge').getAttribute('data-tone'),'ok');assert.equal(await jasnaRow.locator('.scheme-test-scheme-badge').getAttribute('title'),'官方程序与授权就绪');
  await page.evaluate(()=>window.holdScheme=true);
  await page.getByRole("button",{name:"测试当前图",exact:true}).click();
  await page.waitForFunction(()=>!!window.schemeProgress);
  await page.evaluate(()=>window.schemeProgress('测试中'));
  const settleStatus=()=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await settleStatus();
  await stage().evaluate(element=>{element.scrollLeft+=35;element.scrollTop+=25;});await settleStatus();
  const statusLayout=()=>page.evaluate(()=>{
    const toolbar=document.querySelector('.scheme-test-actions'),canvas=document.querySelector('.training-dataset-canvas');
    const picture=canvas.querySelector('img').getBoundingClientRect();
    return [toolbar.getBoundingClientRect().height,canvas.clientWidth,canvas.clientHeight,canvas.scrollLeft,canvas.scrollTop,picture.x,picture.y,picture.width];
  });
  const beforeStatus=await statusLayout();
  await page.evaluate(()=>window.schemeProgress('当前正在运行图片修复模型，保留图像细节与颜色。'.repeat(100)));await settleStatus();
  assert.deepEqual(await statusLayout(),beforeStatus,'long progress messages keep toolbar size, image zoom and panning unchanged');
  const statusText=page.locator('.scheme-test-actions-status');
  assert.equal(await statusText.getAttribute('data-tooltip'),await statusText.innerText());
  assert.ok(await statusText.evaluate(element=>element.clientWidth>0&&element.scrollWidth>element.clientWidth),'long status is truncated visually');
  await page.evaluate(()=>window.schemeProgress(''));await settleStatus();
  assert.deepEqual(await statusLayout(),beforeStatus,'clearing status keeps the image position');
  await page.evaluate(()=>{window.holdScheme=false;window.finishScheme();});
  await page.getByRole("status").filter({hasText:"测试完成"}).waitFor();
  const jasnaRun=(await page.evaluate(()=>window.runs)).at(-1);assert.ok(jasnaRun,JSON.stringify(await page.locator('.scheme-result.is-error').allTextContents()));assert.equal(jasnaRun.engine,'jasna');assert.deepEqual(jasnaRun.boxes,[],'Jasna receives images without requiring a separate mask');assert.equal(jasnaRun.seed,111);assert.equal(jasnaRun.jasna.options.steps,33);assert.equal(jasnaRun.jasna.options.preprocess.mode,'tiles');assert.equal(jasnaRun.jasna.options.strength,.5);assert.equal(jasnaRun.jasna.options.cli['--sd15-freeu'],false);
  if(process.env.SCHEME_TEST_SCREENSHOT)await page.screenshot({path:process.env.SCHEME_TEST_SCREENSHOT.replace(/\.png$/,'-jasna-scheme.png')});

  assert.deepEqual(await page.evaluate(()=>window.notices.filter(notice=>notice.kind==="error")),[]);
  await page.evaluate(()=>window.closeSafely());await page.close();
  const migration=await context.newPage();await migration.goto("http://localhost:14277/");
  await migration.evaluate(()=>new Promise((resolve,reject)=>{
    const opening=indexedDB.open("llmchat-scheme-test-session",1);
    opening.onsuccess=()=>{const db=opening.result,tx=db.transaction("session","readwrite"),store=tx.objectStore("session"),get=store.get("current");
      get.onsuccess=()=>{const value=get.result;delete value.expandedEnvironments;value.engines=["aletheia"];value.collapsedEnvironments=[];store.put(value,"current");};
      tx.oncomplete=()=>{db.close();resolve();};tx.onabort=()=>reject(tx.error);};opening.onerror=()=>reject(opening.error);
  }));await migration.close();page=await openPage();
  await page.locator("[data-scheme-id='aletheia'] .scheme-test-scheme-env").waitFor();
  assert.equal(await page.locator("[data-scheme-id='codeformer'] .scheme-test-scheme-env").isVisible(),false,"legacy sessions retain their original visible configurations");
  assert.equal(await page.getByRole("textbox",{name:"测试种子",exact:true}).inputValue(),"111");
  assert.deepEqual(errors,[]);
  console.log("Scheme page checks passed: Jasna settings icon and independent editable shared form, saved parameters and synchronized test seed, official inspection and image execution; configuration viewing/editing independent of selection, folder picker and detected/manual Python with cancellation, independent view-state persistence and legacy restore; sequential probes, seed validation, ZIP and image/result persistence retained.");
  }
} finally {await browser.close();}
