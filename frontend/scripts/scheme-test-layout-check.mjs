import assert from "node:assert/strict";
import {build} from "esbuild";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {createRequire} from "node:module";
import ts from "typescript";
import JSZip from "jszip";

// Real page/shared controls; no model execution, desktop process or user dataset.
const schemeMock = `
export const schemeChoices=[{id:'illustrious-line-refine',label:'内置轮廓'}, {id:'aletheia',label:'Aletheia'}, {id:'codeformer',label:'CodeFormer'}, {id:'hentai',label:'检测'}];
export const isExternalScheme=id=>id!=='illustrious-line-refine';
export const readSchemeEnvironments=()=>({aletheia:{project:'a',python:'python'},codeformer:{project:'c',python:'python'}});
export const discoverSchemeEnvironments=async()=>({});
export const mergeSchemeEnvironments=(saved)=>saved;
export const saveSchemeEnvironments=()=>{};
export const inspectScheme=(id,env)=>{window.inspections.push(id);return new Promise((resolve,reject)=>{window.inspectResolvers[id]={resolve,reject};});};
export const cancelScheme=async()=>{};
export async function runScheme(input){window.runs.push({engine:input.engine,seed:input.seed,boxes:input.boxes,promptId:input.promptId});
  if(input.engine==='codeformer'||input.engine==='hentai')throw new Error('模拟失败');
  return {blob:await window.imageBlob()};}
`;
const datasetMock = `
export const datasetParts={male_external:'男',female_external:'女',other:'其他'};
export const readDatasetCatalog=()=>[{path:'fixture',title:'测试集',count:54}];
export async function openTrainingDataset(){return {data:{images:Array.from({length:54},(_,i)=>({id:'image-'+i,name:i<2?'same.png':'sample-'+i+'.png',file:'image-'+i+'.png',width:800,height:600,sourceHash:'hash-'+i,annotation:{mosaic:{boxes:[[40,50,120,130]]}}})),read:()=>window.imageBlob()}};}
`;
const bundle = await build({
  stdin:{resolveDir:fileURLToPath(new URL("../src",import.meta.url)),loader:"tsx",contents:`
    import React from 'react'; import {createRoot} from 'react-dom/client'; import {SchemeTestPage} from './components/SchemeTestPage';
    import {getAppDownloads} from './appDownloads';
    import './styles/foundation.css'; import './styles/unity.css'; import './styles/controls.css'; import './unityOffline.css';
    window.inspections=[];window.inspectResolvers={};window.runs=[];window.comfyChecks=0;window.isTauri=true;
    window.getDownloads=getAppDownloads;window.saveCalls=[];
    if(!crypto.randomUUID){let id=0;crypto.randomUUID=()=> 'fixture-'+(++id);}
    window.__TAURI_INTERNALS__={invoke:async (cmd,args)=>{if(cmd==='read_redraw_queue'){window.comfyChecks++;return new Promise(resolve=>window.comfyResolve=resolve);}if(cmd==='plugin:dialog|save'){window.saveCalls.push(args);return 'D:/fixture/scheme.png';}if(cmd==='write_file_bytes')return;throw Error(cmd);}};
    const canvas=document.createElement('canvas');canvas.width=800;canvas.height=600;const ctx=canvas.getContext('2d');ctx.fillStyle='#356787';ctx.fillRect(0,0,800,600);
    window.imageBlob=()=>new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    window.notices=[];window.addEventListener('llmchat:notice',e=>window.notices.push(e.detail));
    window.downloads=[];HTMLAnchorElement.prototype.click=function(){window.downloads.push(fetch(this.href).then(r=>r.arrayBuffer()));};
    createRoot(document.getElementById('root')).render(<SchemeTestPage/>);
  `},bundle:true,write:false,platform:"browser",format:"iife",outfile:"fixture.js",
  logOverride:{"empty-import-meta":"silent"},plugins:[{name:"offline-scheme-fixture",setup(builder){
    builder.onLoad({filter:/[\\/]benchmark[\\/]schemeTests\.ts$/},()=>({contents:schemeMock,loader:"ts"}));
    builder.onLoad({filter:/[\\/]benchmark[\\/]trainingDatasets\.ts$/},()=>({contents:datasetMock,loader:"ts"}));
  }}],define:{"import.meta.env.DEV":"false","import.meta.env.VITE_API_BASE":'""'},
});
const layoutSource=await readFile(new URL("../src/benchmark/schemeResultLayout.ts",import.meta.url),"utf8");
const compiled=ts.transpileModule(layoutSource,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;
const rowsFor=new Function("exports",compiled+";return exports.schemeResultBalancedRows;")({});
for(const [count,expected] of [[0,[]],[1,[1]],[5,[5]],[6,[3,3]],[7,[4,3]],[8,[5,3]],[9,[5,4]],[10,[5,5]],[11,[5,3,3]],[12,[5,4,3]],[13,[5,5,3]],[16,[5,5,3,3]]]) assert.deepEqual(rowsFor(count),expected);
assert.deepEqual(rowsFor(11,4),[4,4,3]);
assert.deepEqual(rowsFor(11,10),[6,5]);
const playwright = process.env.IMAGE_BROWSER_TEST_PLAYWRIGHT;
assert.ok(playwright,"Set IMAGE_BROWSER_TEST_PLAYWRIGHT to a Playwright module path");
const {chromium}=createRequire(import.meta.url)(playwright);
const browser=await chromium.launch({executablePath:process.env.IMAGE_BROWSER_TEST_EXECUTABLE,headless:true});
try {
  const page=await browser.newPage({viewport:{width:1920,height:1080}}), errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  const css=bundle.outputFiles.find(file=>file.path.endsWith('.css')).text;
  await page.setContent(`<style>${css}
    :root{--bg:#faf9f6;--bg-panel:#faf9f6;--bg-muted:#eeebe2;--bg-hover:#e7e3d8;--text:#222;--border:#ccc6b5;--border-strong:#aca693;--accent:#2773aa;--space-1:4px;--space-2:8px;--radius-md:6px;--radius-sm:4px;--fs-body:14px;--fs-caption:12px}
    *{box-sizing:border-box}body{margin:0}#root{height:100vh}button{cursor:pointer}
    </style><div id="root"></div>`);
  // Storage uses a normal origin in the desktop webview. A fixture page has no origin.
  await page.evaluate(()=>{const values=new Map();Object.defineProperty(window,'localStorage',{value:{getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,String(value)),removeItem:key=>values.delete(key)}});});
  await page.addScriptTag({content:bundle.outputFiles.find(file=>file.path.endsWith('.js')).text});
  await page.getByRole('combobox',{name:'数据集',exact:true}).selectOption('fixture');
  await page.locator('.scheme-test-tile').first().locator('.training-dataset-sample').click();
  await page.locator('.training-dataset-canvas img').waitFor();
  const grid=page.locator('.scheme-test-results');
  await page.waitForFunction(()=>document.querySelectorAll('.scheme-result').length===1);
  const sizes=async()=>page.locator('.scheme-test-results-row').evaluateAll(rows=>rows.map(row=>row.children.length));
  const toolbar=page.getByRole('toolbar',{name:'数据来源',exact:true});
  async function checkToolbar(){const measured=await toolbar.evaluate(element=>{const button=element.querySelector('.scheme-test-scheme-panel-toggle'),bar=element.getBoundingClientRect(),rect=button.getBoundingClientRect(),style=getComputedStyle(element);return{height:rect.height,barHeight:element.clientHeight,left:rect.left,barLeft:bar.left,leftBorder:style.borderLeftWidth,rightBorder:style.borderRightWidth,radius:style.borderRadius};});assert.ok(Math.abs(measured.height-measured.barHeight)<=1,JSON.stringify(measured));assert.ok(Math.abs(measured.left-measured.barLeft)<=1);assert.equal(measured.leftBorder,'0px');assert.equal(measured.rightBorder,'0px');assert.equal(measured.radius,'0px');}
  await checkToolbar();
  await page.getByRole('button',{name:/添加蒙版/}).click();
  const picture=await page.locator('.training-dataset-canvas-image').boundingBox();
  await page.mouse.move(picture.x+picture.width*.4,picture.y+picture.height*.35);await page.mouse.down();
  await page.mouse.move(picture.x+picture.width*.6,picture.y+picture.height*.5,{steps:5});await page.mouse.up();
  await page.waitForFunction(()=>document.querySelectorAll('.training-dataset-canvas [data-mosaic-box]').length===2);
  await page.getByRole('menu',{name:'选择部位',exact:true}).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.training-dataset-canvas').focus();
  await page.keyboard.press('Control+z');
  await page.waitForFunction(()=>document.querySelectorAll('.training-dataset-canvas [data-mosaic-box]').length===1);
  const original=await page.locator('.scheme-result-original').boundingBox(),frame=await grid.boundingBox();
  assert.ok(Math.abs(original.width-frame.width)<=1,'one original fills preview width');
  await page.getByRole('button',{name:'收起测试方案',exact:true}).click();
  await page.getByRole('button',{name:'展开测试方案',exact:true}).waitFor();await checkToolbar();
  await page.getByRole('button',{name:'展开测试方案',exact:true}).click();await checkToolbar();
  assert.equal(await page.locator('.scheme-test-scheme-rail-toggle').count(),0);
  const expected={2:[2],3:[3],4:[4],5:[5],6:[3,3],7:[4,3],8:[5,3],9:[5,4],10:[5,5],11:[5,3,3],12:[5,4,3]};
  let visual;
  for(let count=2;count<=12;count++){
    await page.getByRole('button',{name:'测试当前图',exact:true}).click();
    await page.waitForFunction(n=>document.querySelectorAll('.scheme-result').length===n,count);
    assert.deepEqual(await sizes(),expected[count],String(count));
    const bounds=await page.locator('.scheme-test-results-row').evaluateAll(rows=>rows.map(row=>Array.from(row.children,card=>({width:card.getBoundingClientRect().width,height:card.getBoundingClientRect().height}))));
    for(const row of bounds)for(const card of row){assert.ok(Math.abs(card.width-row[0].width)<1);assert.ok(Math.abs(card.height-row[0].height)<1);}
    assert.equal(await page.locator('.scheme-result-original .training-dataset-canvas').count(),1,'original remains editable and appears once');
    assert.equal(await page.locator('.scheme-result-canvas').count(),count-1,'each result uses an interactive canvas');
    assert.equal(await page.locator('.scheme-result-canvas .game-mosaic-image-tools').count(),0,'results have no editing toolbar');
    assert.equal(await page.locator('.scheme-result footer').count(),0,'no bottom action buttons');
    assert.equal(await page.locator('.scheme-result>header').count(),0,'no card header strips');
    if(count===8 && process.env.SCHEME_TEST_SCREENSHOT === 'inline') visual=await page.screenshot();
  }
  await page.getByRole('spinbutton',{name:'每行最多图片数',exact:true}).fill('3');
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('.scheme-test-results-row')).every(row=>row.children.length===3));
  assert.equal(await page.evaluate(()=>localStorage.getItem('llmchat-scheme-test-max-columns')),'3');
  assert.equal(await page.evaluate(()=>window.runs.length),11,'layout choice does not rerun models');
  await page.getByRole('spinbutton',{name:'每行最多图片数',exact:true}).fill('5');
  await page.waitForFunction(()=>document.querySelector('.scheme-test-results-row').children.length===5);
  for(const width of [960,600]){
    await page.setViewportSize({width,height:900});await page.waitForTimeout(100);await checkToolbar();
    const widths=await page.locator('.scheme-test-results-row').evaluateAll(rows=>rows.flatMap(row=>Array.from(row.children,card=>card.getBoundingClientRect().width)));
    assert.ok(widths.every(value=>value>=179),'wrap before images become narrower than 180px');
  }
  await page.setViewportSize({width:1920,height:1080});await page.waitForTimeout(100);
  await page.getByRole('spinbutton',{name:'每行最多图片数',exact:true}).focus();
  const media=await page.locator('.scheme-test-results-row').first().locator('.scheme-result-media').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().height));
  assert.ok(media.every(height=>Math.abs(height-media[0])<1),'original and result media areas have equal height');
  const result=page.locator('.scheme-result:not(.scheme-result-original)').first();
  const canvas=result.locator('.training-dataset-canvas'),bitmap=result.locator('.image-canvas-stage');
  const initialWidth=await bitmap.evaluate(element=>element.getBoundingClientRect().width);
  await canvas.hover();await page.mouse.wheel(0,-100);
  await page.waitForFunction(width=>document.querySelector('.scheme-result-canvas .image-canvas-stage').getBoundingClientRect().width>width,initialWidth);
  const otherWidth=await page.locator('.scheme-result-canvas .image-canvas-stage').nth(1).evaluate(element=>element.getBoundingClientRect().width);
  assert.ok(Math.abs(otherWidth-initialWidth)<1,'result canvases zoom independently');
  const scroll=await canvas.evaluate(element=>element.scrollLeft),area=await canvas.boundingBox();
  await page.mouse.move(area.x+area.width*.5,area.y+area.height*.5);await page.mouse.down();
  await page.mouse.move(area.x+area.width*.5+30,area.y+area.height*.5,{steps:5});await page.mouse.up();
  assert.ok(Math.abs(await canvas.evaluate(element=>element.scrollLeft)-scroll)>10,'results can be dragged');
  await canvas.dblclick();
  await page.getByRole('button',{name:'关闭图片',exact:true}).click();
  const bulk=page.getByRole('toolbar',{name:'方案测试操作',exact:true}).getByRole('button',{name:'下载全部结果',exact:true});
  await bulk.click();await page.waitForFunction(()=>window.downloads.length===1);
  const archive=await JSZip.loadAsync(Buffer.from(await page.evaluate(async()=>Array.from(new Uint8Array(await window.downloads[0])))));
  assert.equal(Object.values(archive.files).filter(file=>!file.dir).length,11,'bulk download contains every successful candidate');
  await canvas.click({button:'right'});
  await page.getByRole('menuitem',{name:'删除',exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll('.scheme-result').length===11);
  assert.deepEqual(await sizes(),[5,3,3],'delete reflows rows');
  await page.getByRole('checkbox',{name:'CodeFormer',exact:false}).check();
  await page.getByRole('checkbox',{name:'内置轮廓',exact:false}).uncheck();
  await page.getByRole('button',{name:'测试当前图',exact:true}).click();
  const failed=page.locator('.scheme-result.is-error');await failed.waitFor();
  await failed.click({button:'right'});
  assert.equal(await page.getByRole('menuitem',{name:'图片另存为',exact:true}).count(),0,'failed result only offers available actions');
  await page.getByRole('menuitem',{name:'删除',exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll('.scheme-result.is-error').length===0);
  assert.deepEqual(errors,[]);
  if(process.env.SCHEME_TEST_SCREENSHOT === 'inline') console.log(JSON.stringify({screenshot:(visual ?? await page.screenshot()).toString('base64')}));
  else if(process.env.SCHEME_TEST_SCREENSHOT)await page.screenshot({path:process.env.SCHEME_TEST_SCREENSHOT});
  console.log('Scheme checks passed: balanced rows, editable original, result zoom/pan/large view, toolbar-free results, bulk ZIP, context deletion (success/error), responsive layout and row limit.');
}finally{await browser.close();}
