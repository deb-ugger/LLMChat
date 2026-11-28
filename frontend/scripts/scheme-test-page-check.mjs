import assert from "node:assert/strict";
import {build} from "esbuild";
import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {createRequire} from "node:module";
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
    import './styles/foundation.css'; import './unityOffline.css';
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
  const rows=page.locator('.scheme-test-tile'); await rows.first().waitFor();
  assert.equal(await rows.count(),48);
  await rows.first().locator('.training-dataset-sample').click();
  const stage=page.locator('.training-dataset-canvas');
  await stage.locator('img').waitFor();
  await page.getByRole('button',{name:'缩略图',exact:true}).click();
  assert.equal(await page.locator('.scheme-test-images').getAttribute('data-layout'),'thumbnails');
  assert.equal(await page.evaluate(()=>localStorage.getItem('llmchat-scheme-test-image-layout')),'thumbnails');
  for(const target of [rows.first().locator('.training-dataset-sample'),stage.locator('.image-canvas-stage')]){
    await target.dblclick();await page.getByRole('dialog',{name:'查看原图',exact:true}).waitFor();await page.keyboard.press('Escape');
  }
  await page.getByRole('button',{name:'列表',exact:true}).click();
  assert.equal(await page.locator('.scheme-test-images').getAttribute('data-layout'),'list');
  const scheme=page.getByRole('listbox',{name:'测试方案',exact:true});
  await scheme.selectOption(['illustrious-line-refine','aletheia','codeformer','hentai']);
  assert.equal(await page.getByRole('button',{name:'检查接口',exact:true}).count(),1);
  await page.getByRole('button',{name:'检查接口',exact:true}).click();
  await page.waitForFunction(()=>window.inspections.length===2&&window.comfyChecks===1);
  assert.equal(await scheme.isDisabled(),true);
  assert.equal(await page.getByRole('button',{name:'测试当前图',exact:true}).isDisabled(),true);
  assert.equal(await page.evaluate(()=>window.runs.length),0,'inspection never executes a scheme');
  await page.evaluate(()=>{window.inspectResolvers.aletheia.resolve({ready:true,missing:[]});window.inspectResolvers.codeformer.reject(Error('接口故障'));window.comfyResolve({online:true});});
  await page.getByRole('status').filter({hasText:'接口检查完成：2 个通过，2 个待处理'}).waitFor();
  assert.match(await page.locator('.scheme-test-controls').innerText(),/接口故障/);
  assert.match(await page.locator('.scheme-test-controls').innerText(),/请配置源码目录和 Python 程序/);
  assert.match(await page.locator('.scheme-test-controls').innerText(),/ComfyUI 接口就绪/);

  const controls=page.getByRole('separator',{name:'调整方案栏宽度',exact:true});
  const listDivider=page.getByRole('separator',{name:'调整图片列表宽度',exact:true});
  async function resize(divider,delta){const b=await divider.boundingBox();await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();await page.mouse.move(b.x+b.width/2+delta,b.y+b.height/2);await page.mouse.up();}
  await resize(controls,64);await resize(listDivider,48);
  assert.equal(Number(await controls.getAttribute('aria-valuenow')),304);
  assert.equal(Number(await listDivider.getAttribute('aria-valuenow')),308);
  assert.deepEqual(await page.evaluate(()=>[localStorage.getItem('llmchat-scheme-test-controls-width'),localStorage.getItem('llmchat-scheme-test-list-width'),localStorage.getItem('llmchat-training-dataset-list-width')]),['304','308',null]);
  await controls.dblclick();await listDivider.dblclick();
  assert.equal(await controls.getAttribute('aria-valuenow'),'240');assert.equal(await listDivider.getAttribute('aria-valuenow'),'260');
  await controls.focus();await page.keyboard.press('Home');assert.equal(await controls.getAttribute('aria-valuenow'),'180');
  await controls.dblclick();
  await page.getByRole('button',{name:'隐藏',exact:true}).click();assert.equal(await page.getByRole('separator').count(),1);
  await page.getByRole('button',{name:'显示方案',exact:true}).click();assert.equal(await page.getByRole('separator').count(),2);
  await rows.first().getByRole('checkbox').check();await rows.nth(1).getByRole('checkbox').check();
  await stage.focus();await page.keyboard.press('PageDown');
  await page.locator('[data-image-id="image-48"][data-active=true]').waitFor();
  await stage.focus();await page.keyboard.press('PageUp');
  await page.locator('[data-image-id="image-0"][data-active=true]').waitFor();
  assert.equal(await page.locator('.scheme-test-tile-check input:checked').count(),2,'paging preserves batch selection');
  await page.getByRole('button',{name:'测试已选图片',exact:true}).click();
  await page.getByRole('status').filter({hasText:'测试完成'}).waitFor();
  assert.deepEqual(await page.evaluate(()=>window.notices.filter(n=>n.kind==='error')),[]);
  assert.equal(await page.evaluate(()=>window.runs.length),8);
  assert.ok((await page.evaluate(()=>window.runs)).every(run=>run.seed===1&&run.boxes.length===1&&run.promptId));
  assert.equal(await page.locator('.scheme-result').count(),4);
  assert.equal(await page.locator('.scheme-result.is-error img').count(),0,'failed schemes have compact messages, not empty comparison frames');
  const panes=page.locator('.scheme-result:not(.is-error)').first().locator('.scheme-result-pane');
  const paneBounds=await Promise.all([panes.nth(0).boundingBox(),panes.nth(1).boundingBox()]);
  assert.ok(Math.abs(paneBounds[0].width-paneBounds[1].width)<1,'original and result have equal columns');
  const errorHeight=(await page.locator('.scheme-result.is-error').first().boundingBox()).height;
  assert.ok(errorHeight<130,'failed result cards stay compact');
  await page.getByRole('button',{name:'测试当前图',exact:true}).click();
  await page.waitForFunction(()=>window.runs.length===12);
  await page.getByRole('status').filter({hasText:'测试完成'}).waitFor();
  assert.equal(await page.evaluate(()=>window.runs.length),12);
  await page.getByRole('button',{name:'下载已选',exact:true}).click();
  await page.waitForFunction(()=>window.downloads.length===1||window.notices.some(n=>n.kind==='error'));
  assert.deepEqual(await page.evaluate(()=>window.notices.filter(n=>n.kind==='error')),[]);
  const bytes=await page.evaluate(async()=>Array.from(new Uint8Array(await window.downloads[0])));
  const zip=await JSZip.loadAsync(Buffer.from(bytes));
  const files=Object.keys(zip.files).filter(name=>!zip.files[name].dir);
  assert.equal(files.length,8,'two originals, four first-image results and two second-image results survive filename collisions');
  assert.ok(files.includes('same/same-aletheia-2.png'));assert.ok(files.includes('same-2/same.png'));
  await stage.locator('.image-canvas-stage').click({button:'right'});await page.getByRole('menuitem',{name:'图片另存为',exact:true}).click();
  await page.waitForFunction(()=>window.getDownloads()[0]?.status==='completed');
  assert.equal(await page.evaluate(()=>window.saveCalls[0].options.defaultPath),'same.png');
  await page.locator('.scheme-result:not(.is-error) img').last().click({button:'right'});await page.getByRole('menuitem',{name:'图片另存为',exact:true}).click();
  await page.waitForFunction(()=>window.getDownloads().length===2&&window.getDownloads()[0].status==='completed');
  await page.locator('.scheme-result-zoom').first().click();
  await page.getByRole('dialog').waitFor();await page.keyboard.press('Escape');
  if(process.env.SCHEME_TEST_SCREENSHOT)await page.screenshot({path:process.env.SCHEME_TEST_SCREENSHOT});

  for(const width of [760,600]){
    await page.setViewportSize({width,height:900});
    await page.waitForTimeout(50);
    const layout=await page.evaluate(()=>{const list=document.querySelector('.scheme-test-browser>.training-dataset-image-list'),detail=document.querySelector('.scheme-test-detail');return {list:list.getBoundingClientRect().toJSON(),detail:detail.getBoundingClientRect().toJSON(),display:getComputedStyle(detail).display,position:getComputedStyle(list).position};});
    assert.equal(layout.display,'flex');assert.equal(layout.position,'relative');
    if(width>650)assert.ok(layout.detail.x>=layout.list.right,'medium windows retain side-by-side columns');
    else assert.ok(layout.detail.y>=layout.list.bottom,'narrow windows stack without overlaying the viewer');
  }
  assert.deepEqual(errors,[]);
  console.log('Scheme page checks passed: shared thumbnail/list modes, original double-click, tracked original/result Save As, concurrent interface checks, splitters, paging, comparison and selected ZIP.');
}finally{await browser.close();}
