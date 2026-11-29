import assert from "node:assert/strict";
import {resolve} from "node:path";
import {createRequire} from "node:module";
import {build} from "esbuild";

const entry = [
  "import React,{useState}from'react';import{createRoot}from'react-dom/client';",
  "import{JasnaConfigurationPanel,numericError}from'./components/JasnaConfigurationPanel';",
  "import{defaultJasnaOptions,jasnaCliFields}from'./jasna';import{jasnaFieldPlacement}from'./jasnaLayout';",
  "import'./styles.css';import'./unityOffline.css';import'./styles/jasna.css';",
  "window.finished=[];window.otherFlags=jasnaCliFields.filter(f=>jasnaFieldPlacement(f).tab==='其他').map(f=>f.flag);",
  "function Fixture(){const[options,setOptions]=useState(defaultJasnaOptions),[tab,setTab]=useState('模型'),[view,setView]=useState('expert'),[readOnly,setReadOnly]=useState(false),[errors,setErrors]=useState({});",
  "const[drafts,setDrafts]=useState({steps:'25',strength:'0.6',seed:'0'});",
  "window.patch=p=>setOptions(o=>({...o,...p,cli:{...o.cli,...p.cli}}));window.options=options;window.setReadOnly=setReadOnly;",
  "return <main className='jasna-params'><JasnaConfigurationPanel options={options} setOptions={setOptions} tab={tab} setTab={setTab} view={view} setView={setView} readOnly={readOnly} loaded drafts={drafts} errors={errors}",
  "models={{directory:'E:/Jasna/model_weights',models:[{name:'SD 1.5',installed:true,missing:[]},{name:'BasicVSR++',installed:true,missing:[]},{name:'LTX',installed:false,missing:['ltx-restore-alpha1-distill2-int8.safetensors.enc']}]}}",
  "editNumber={(f,text)=>{setDrafts(d=>({...d,[f]:text}));setErrors(e=>({...e,[f]:''}));if(!numericError(f,text))setOptions(o=>({...o,[f]:Number(text)}));}}",
  "finishNumber={f=>setErrors(e=>({...e,[f]:numericError(f,drafts[f])}))}",
  "changeCli={(flag,value)=>setOptions(o=>({...o,cli:{...o.cli,[flag]:value}}))} finishCliNumber={f=>window.finished.push(f.flag)}",
  "/></main>;}createRoot(document.getElementById('root')).render(<Fixture/>);"
].join("\n");
const bundle = await build({stdin:{resolveDir:resolve("src"),loader:"tsx",contents:entry},
  bundle:true,write:false,format:"iife",platform:"browser",outfile:"fixture.js",
  plugins:[{name:"offline",setup(b){
    b.onLoad({filter:/[\\/]api\.ts$/},()=>({contents:"export const api={openPath:async()=>{}};",loader:"ts"}));
  }}],define:{"import.meta.env.DEV":"false","import.meta.env.VITE_API_BASE":'""'},logOverride:{"empty-import-meta":"silent"}});
const {chromium}=createRequire(import.meta.url)(process.env.IMAGE_BROWSER_TEST_PLAYWRIGHT);
const browser=await chromium.launch({executablePath:process.env.IMAGE_BROWSER_TEST_EXECUTABLE,headless:true});
try {
  const page=await browser.newPage({viewport:{width:1280,height:1120}}),errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  const css=bundle.outputFiles.find(f=>f.path.endsWith(".css")).text;
  await page.route("http://localhost:14279/**",r=>r.fulfill({contentType:"text/html",body:"<style>"+css+"\n*{box-sizing:border-box}html,body{height:auto;overflow:visible}body{margin:0;background:var(--bg-app);color:var(--text)}.jasna-params{max-width:1100px;margin:12px auto;overflow:visible}</style><div id='root'></div>"}));
  await page.goto("http://localhost:14279/");await page.addScriptTag({content:bundle.outputFiles.find(f=>f.path.endsWith(".js")).text});
  const tab=name=>page.getByRole("tab",{name,exact:true}).click();
  const cli=flag=>page.locator('[data-cli="'+flag+'"]');
  const snap=async name=>{if(process.env.JASNA_LAYOUT_SCREENSHOTS)await page.locator(".jasna-configuration").screenshot({path:resolve("../tmp/jasna-unified-"+name+".png")});};
  const patch=async value=>{await page.evaluate(value=>window.patch(value),value);await page.waitForTimeout(30);};
  const field=name=>page.getByRole("textbox",{name,exact:true});
  await tab("其他");
  assert.deepEqual((await page.evaluate(()=>window.otherFlags)).sort(),(await page.locator("[data-cli]").evaluateAll(nodes=>nodes.map(n=>n.dataset.cli))).sort());
  assert.equal(await page.locator('a[href^="#"]').count(),0);
  assert.deepEqual(await page.locator(".jasna-official-section>section>h3").allTextContents(),["文件输出","设备与性能","模型管理","视频模型与处理范围","视频流媒体","日志与显示"]);
  assert.equal(await field("流媒体端口").isDisabled(),true);
  await patch({operation:"stream"});assert.equal(await field("流媒体端口").isEnabled(),true);
  await field("流媒体分段秒数").fill("4.123");await field("流媒体分段秒数").press("Tab");
  assert.equal(await page.evaluate(()=>window.options.cli["--stream-segment-duration"]),"4.123");
  await patch({operation:"process"});assert.ok(await field("视频模型路径").evaluate(n=>n.getBoundingClientRect().width>=500));await snap("other");
  for(const name of ["模型","检测","放大","输出","图片","其他"]){
    await tab(name);
    const rows=await page.locator(".jasna-official-section .jasna-field").evaluateAll(nodes=>nodes.map(n=>({
      display:getComputedStyle(n).display,columns:getComputedStyle(n).gridTemplateColumns,
      help:!!n.querySelector(".jasna-help-button"),rect:n.getBoundingClientRect().toJSON()
    })));
    assert.ok(rows.length && rows.every(r=>r.display==="grid"&&r.columns.startsWith("176px ")&&r.help),name+" uses shared label columns/help");
    assert.equal(await page.locator(".jasna-tabs").count(),1);
    assert.equal(await page.locator(".jasna-type-block-video").count()>0,name!=="图片");
  }
  await tab("模型");await snap("model");
  const overlap=page.getByRole("slider",{name:"时间重叠",exact:true});await overlap.focus();await overlap.press("ArrowRight");await overlap.press("Tab");
  assert.equal(await page.evaluate(()=>window.options.cli["--temporal-overlap"]),"9");assert.ok(await page.evaluate(()=>window.finished.includes("--temporal-overlap")));
  await patch({cli:{"--max-clip-size":"10"}});assert.equal(await overlap.getAttribute("max"),"4");
  assert.equal(await field("最大片段大小").count(),1);
  await page.getByRole("radio",{name:/^LTX/}).click();assert.equal(await field("种子").count(),1);
  assert.equal(await field("仅大马赛克用 LTX 比例").count(),1);
  await tab("检测");
  await field("检测阈值").fill("0.3571");await field("检测阈值").press("Tab");
  assert.equal(await page.evaluate(()=>window.options.cli["--detection-score-threshold"]),"0.3571");
  assert.equal(await page.getByRole("slider",{name:"最大检测间隙",exact:true}).getAttribute("step"),"1");await snap("detection");
  await tab("放大");await patch({model:"basicvsrpp",secondary:"tvai",cli:{"--upscale":"span"}});
  const workers=page.getByRole("slider",{name:"工作线程数",exact:true});assert.equal(await workers.getAttribute("max"),"8");assert.equal(await workers.getAttribute("step"),"1");
  assert.equal(await field("强度").count(),1);await snap("upscale");
  await tab("输出");assert.equal(await field("质量 (CQ)").count(),1);assert.equal(await field("锐化").count(),1);await snap("output");
  await page.getByRole("combobox",{name:"队列完成后",exact:true}).selectOption("command");
  await field("自定义命令").fill("echo fixture");
  assert.equal(await page.evaluate(()=>window.options.cli["--post-export-command"]),"echo fixture");
  await tab("图片");await snap("image");
  assert.deepEqual(await page.locator(".jasna-image-list [data-cli]").evaluateAll(ns=>ns.map(n=>n.dataset.cli)),["--sd15-steps","--sd15-variants","--sd15-strength","--sd15-freeu","--sd15-seed"]);
  const steps=page.getByRole("slider",{name:"步数",exact:true});await steps.focus();await steps.press("ArrowRight");
  assert.equal(await page.evaluate(()=>window.options.steps),26);
  const variants=page.getByRole("slider",{name:"变体数量",exact:true});await variants.focus();await variants.press("ArrowRight");
  assert.equal(await page.evaluate(()=>window.options.cli["--sd15-variants"]),"2");
  const strength=field("强度");await strength.fill("");assert.equal(await strength.getAttribute("aria-invalid"),"false");await strength.press("Tab");assert.equal(await strength.getAttribute("aria-invalid"),"true");await strength.fill("0.5321");await strength.press("Tab");
  assert.equal(await page.evaluate(()=>window.options.strength),0.5321);
  await page.evaluate(()=>window.setReadOnly(true));await page.waitForFunction(()=>document.querySelector(".jasna-configuration").dataset.readonly==="true");
  for(const name of ["模型","检测","放大","输出","图片","其他"]){await tab(name);assert.ok(await page.locator(".jasna-official-section input,.jasna-official-section select,.jasna-official-section textarea").evaluateAll(ns=>ns.length&&ns.every(n=>n.disabled)));}
  await page.evaluate(()=>window.setReadOnly(false));await page.waitForFunction(()=>document.querySelector(".jasna-configuration").dataset.readonly==="false");
  await tab("其他");const paper=await page.locator(".jasna-type-block-video").first().evaluate(n=>getComputedStyle(n).backgroundColor);
  await page.evaluate(()=>document.documentElement.dataset.theme="ink");await page.waitForTimeout(200);
  assert.notEqual(await page.locator(".jasna-type-block-video").first().evaluate(n=>getComputedStyle(n).backgroundColor),paper);await snap("ink");
  await page.evaluate(()=>document.documentElement.dataset.theme="paper");
  for(const width of [650,390]){
    await page.setViewportSize({width,height:1120});
    for(const name of ["模型","检测","放大","输出","图片","其他"]){await tab(name);assert.ok(await page.locator(".jasna-configuration").evaluate(n=>n.scrollWidth<=n.clientWidth+1),name+" fits "+width);}
  }
  await snap("narrow");
  assert.deepEqual(errors,[]);
  console.log("Jasna parameter layout: six consistent tabs; complete Other fields; scoped colors; integer sliders/dynamic bounds; continuous and optional numeric inputs; callbacks, validation, read-only, stream, themes and narrow layouts passed.");
} finally {await browser.close();}
