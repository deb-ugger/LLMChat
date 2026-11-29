import assert from "node:assert/strict";
import {build} from "esbuild";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";

const fixture=await build({stdin:{resolveDir:fileURLToPath(new URL("../src",import.meta.url)),loader:"tsx",contents:[
  "import React,{useState}from'react';import{createRoot}from'react-dom/client';import{PythonEnvironmentSelect}from'./components/PythonEnvironmentSelect';import{SearchableSelect}from'./components/SearchableSelect';import'./styles.css';",
  "window.changed=[];window.browsed=0;window.refreshed=0;",
  "function Fixture(){const[value,setValue]=useState('D:\\\\ENV\\\\team\\\\python.exe'),[global,setGlobal]=useState('D:/Python313/python.exe'),[disabled,setDisabled]=useState(false),[plain,setPlain]=useState('z');window.setGlobal=setGlobal;window.setDisabled=setDisabled;return <><div style={{width:320,padding:16}}><PythonEnvironmentSelect aria-label='Python 环境' value={value} paths={['D:/env/team/python.exe','D:/env/train/python.exe']} globalPython={global} disabled={disabled} onRefresh={()=>window.refreshed++} onBrowse={()=>window.browsed++} onChange={path=>{window.changed.push(path);setValue(path)}}/></div><div style={{width:240,padding:16}}><SearchableSelect aria-label='普通选择' value={plain} optionTags={{z:['标签']}} onChange={e=>setPlain(e.target.value)}><option value='z'>Zeta</option><option value='a'>Alpha</option></SearchableSelect></div></>;}createRoot(document.getElementById('root')).render(<Fixture/>);",
].join("\n")},bundle:true,write:false,platform:"browser",format:"iife",outfile:"fixture.js"});
const{chromium}=createRequire(import.meta.url)(process.env.IMAGE_BROWSER_TEST_PLAYWRIGHT);
const browser=await chromium.launch({executablePath:process.env.IMAGE_BROWSER_TEST_EXECUTABLE,headless:true});
try{
  const page=await browser.newPage({viewport:{width:1000,height:740}}),errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.setContent("<style>"+fixture.outputFiles.find(file=>file.path.endsWith(".css")).text+"body{background:var(--bg-app);color:var(--text)}</style><div id='root'></div>");
  await page.addScriptTag({content:fixture.outputFiles.find(file=>file.path.endsWith(".js")).text});
  const input=page.getByRole("combobox",{name:"Python 环境",exact:true});
  await input.waitFor();
  assert.equal(await input.inputValue(),"team","closed selector shows the environment name");
  assert.equal(await page.locator(".searchable-select-caption.is-described .searchable-select-description").innerText(),"D:\\ENV\\team\\python.exe");
  assert.deepEqual(await page.evaluate(()=>window.changed),[],"detecting global Python does not change selection");
  await input.click();
  const options=page.getByRole("listbox",{name:"Python 环境",exact:true}).getByRole("option");
  assert.deepEqual(await options.allTextContents(),["本地全局配置D:/Python313/python.exe","teamD:\\ENV\\team\\python.exe","trainD:/env/train/python.exe","手动选择 Python…"]);
  assert.equal(await page.evaluate(()=>window.refreshed),1);
  const train=page.getByRole("option",{name:"train",exact:true});
  await train.locator("strong").hover();
  const titleHover=await train.evaluate(element=>getComputedStyle(element).backgroundColor);
  await train.locator(".searchable-select-description").hover();
  assert.equal(await train.evaluate(element=>getComputedStyle(element).backgroundColor),titleHover,"title and path highlight the same full row");
  await train.locator(".searchable-select-description").click();
  assert.equal(await input.inputValue(),"train");
  assert.equal((await page.evaluate(()=>window.changed)).at(-1),"D:/env/train/python.exe");
  await input.click();await page.getByRole("option",{name:"本地全局配置",exact:true}).locator("strong").click();
  assert.equal(await input.inputValue(),"本地全局配置");
  assert.equal((await page.evaluate(()=>window.changed)).at(-1),"D:/Python313/python.exe");
  await input.click();await page.keyboard.press("ArrowDown");await page.keyboard.press("Enter");
  assert.equal(await input.inputValue(),"team","keyboard selection remains available");
  await input.click();await input.fill("env/train");assert.equal(await page.getByRole("listbox",{name:"Python 环境",exact:true}).getByRole("option").count(),1);
  await page.getByRole("option",{name:"train",exact:true}).click();
  await input.click();await page.getByRole("option",{name:"手动选择 Python…",exact:true}).click();assert.equal(await page.evaluate(()=>window.browsed),1);
  assert.equal(await input.inputValue(),"train");
  await page.evaluate(()=>window.setGlobal(undefined));await input.click();
  assert.equal(await page.getByRole("option",{name:"本地全局配置",exact:true}).isDisabled(),true);
  await page.keyboard.press("Escape");
  await page.evaluate(()=>window.setGlobal('d:\\env\\TRAIN\\python.exe'));
  await page.waitForFunction(()=>document.querySelector('input[aria-label="Python 环境"]').value==="本地全局配置");
  assert.equal(await input.inputValue(),"本地全局配置","Windows path aliases retain the global label");
  await input.click();assert.equal(await page.getByRole("listbox",{name:"Python 环境",exact:true}).getByRole("option").count(),3,"global/current aliases are deduplicated");
  await page.keyboard.press("Escape");
  const plain=page.getByRole("combobox",{name:"普通选择",exact:true});await plain.click();
  assert.deepEqual(await page.getByRole("listbox",{name:"普通选择",exact:true}).getByRole("option").allTextContents(),["Alpha","Zeta标签"],"other select sorting and tags remain unchanged");
  await page.keyboard.press("Escape");await input.click();await page.evaluate(()=>window.setDisabled(true));
  await page.waitForFunction(()=>{const input=document.querySelector('input[aria-label="Python 环境"]');return input.disabled&&input.getAttribute("aria-expanded")==="false";});
  assert.equal(await input.isDisabled(),true);assert.equal(await input.getAttribute("aria-expanded"),"false");
  await page.evaluate(()=>{window.setDisabled(false);window.setGlobal('D:/Python313/python.exe');document.documentElement.dataset.theme='ink';});
  await input.click();
  if(process.env.PYTHON_SELECT_SCREENSHOT)await page.screenshot({path:process.env.PYTHON_SELECT_SCREENSHOT});
  assert.deepEqual(errors,[]);
  console.log("Python selector checks passed: full-row name/path highlighting and clicks, selected environment name, global label and path alias deduplication, manual action, keyboard/search/disabled behavior, and unchanged ordinary select sorting/tags.");
}finally{await browser.close();}
