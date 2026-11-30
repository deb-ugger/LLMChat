import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const jasnaMock=[
  "import {jasnaCliFields as batchFields} from 'jasna-original';import {jasnaOptionsForInput} from './jasnaLayout';",
  "export async function processJasnaBatch(config,options,jobs,promptId,onItem,progress){window.batchCalls.push(jobs);const items=[];for(const job of jobs){if(window.cancelled.includes(promptId))break;onItem({id:job.id,running:true});let result;try{result=await processJasna(config,job.input,jasnaOptionsForInput(options,batchFields,job.input),promptId,progress,{jobId:job.id,staleDecision:job.staleDecision});}catch(error){result={error:String(error)};}items.push({id:job.id,...result});onItem({id:job.id,result});}return {items};}",
  "export const planJasna=async(config,input,options,jobId)=>window.stalePending&&input.includes('stale')?({path:'E:/output/stale.mkv',stale:true,reason:'输入或参数已变化'}):({path:'E:/output/planned',stale:false,skipped:window.skipNext===input});",
  "export const inspectJasnaModels=async()=>({directory:'E:/Jasna/model_weights',models:[{name:'SD 1.5',installed:true,missing:[]},{name:'BasicVSR++',installed:true,missing:[]},{name:'LTX',installed:false,missing:['model.enc']}]});",
  "export const finishJasnaQueue=async(config,action,command)=>{window.queueFinishes.push({action,command});return {path:'',log:'done'};};",
  "export async function jasnaOperation(config,operation,data,onProgress){if(operation==='list-folder')return {paths:window.fixtureFolderFiles};if(operation==='image-preview-batch'){const candidates=[];let generated=0;const count=Number(data.cli?.['--sd15-variants']??1);for(let offset=0;offset<count;offset++){const seed=Number(data.seed)+offset;const cacheId=data.input+':'+seed;if(!window.previewCache.has(cacheId)){generated++;window.previewCache.add(cacheId);}const result=await jasnaOperation(config,'image-preview',{...data,seed},onProgress);candidates.push({seed,path:result.path,cacheKey:result.cacheKey});}return {candidates,generated,log:'done'};}if(operation==='image-preview'){window.previews.push(data);const key=String(data.seed).padStart(64,'0');return {path:'E:/preview/'+key+'.png',paths:[],cacheKey:key,log:'done'};}if(operation==='delete-preview'){window.previewDeletes.push(data.cacheKey);for(const key of window.previewCache)if(key.endsWith(':'+Number(data.cacheKey)))window.previewCache.delete(key);return {path:'',log:'deleted'};}if(operation==='save-preview'){window.previewSaves.push(data);return {path:'E:/output/selected.png',log:'saved'};}throw Error(operation);}",
  "export {jasnaCliFields,jasnaFieldEnabled,jasnaFieldBounds,jasnaFieldValue,jasnaVideoModels,jasnaModelLabels,isJasnaImage,defaultJasnaOptions} from 'jasna-original';",
  "export const queryJasna=async(config,operation)=>({path:'',log:'官方 '+operation,paths:[]});",
  "export const loadJasnaConfig=async()=>JSON.parse(localStorage.getItem('fixture-jasna-config')||'null')??({executable:'E:/Jasna/jasna.exe',python:'D:/anaconda3/envs/llmchat-schemes-py313/python.exe',outputDirectory:'E:/output'});",
  "export const saveJasnaConfig=value=>localStorage.setItem('fixture-jasna-config',JSON.stringify(value));",
  "export const inspectJasna=async()=>({ready:true,missing:[],authorization:'已激活（由官方验证）'});",
  "export const cancelJasna=async id=>{window.cancelled.push(id);window.completeProcess?.();};",
  "export async function processJasna(config,input,options,promptId,progress,task={}){window.calls.push({config,input,options,promptId,task});progress('正在生成');if(input.includes('fail'))throw Error('模拟官方处理失败');const result={paths:options.cli?.['--sd15-variants']==='2'?['E:/output/v1.png','E:/output/v2.png']:undefined,path:options.cli?.['--sd15-variants']==='2'?'E:/output/v1.png':'E:/output/'+input.split('/').at(-1),log:'官方处理日志 '+input};if(window.holdProcessing)return new Promise(resolve=>window.completeProcess=()=>resolve(result));return result;}",
].join("\n");
const entry=[
  "import {JasnaHistoryWindow} from './components/JasnaOutputHistory';import{jasnaHistoryWindowId}from'./jasnaHistoryWindow';",
  "import React,{StrictMode}from'react';import{createRoot}from'react-dom/client';import{JasnaPage}from'./components/JasnaPage';import'./styles.css';import'./unityOffline.css';import{AppTooltip}from'./components/AppTooltip';import{jasnaFieldPlacement}from'./jasnaLayout';import{jasnaCliFields}from'./jasna';window.fieldPlacements=jasnaCliFields.map(field=>({flag:field.flag,...jasnaFieldPlacement(field),description:field.description}));",
  "window.calls=[];window.batchCalls=[];window.cancelled=[];window.opened=[];window.revealed=[];window.deleted=[];window.notices=[];window.guards=new Set();window.holdProcessing=false;window.queueFinishes=[];window.previews=[];window.previewSaves=[];window.previewDeletes=[];window.previewCache=new Set();window.stalePending=false;window.skipNext='';window.fixtureFolderFiles=[];",
  "window.closeSafely=async()=>{for(const guard of window.guards)await guard();};window.files=['E:/input/image.png','E:/input/fail.png','E:/input/movie.mp4'];",
  "window.addEventListener('llmchat:notice',event=>window.notices.push(event.detail));",
  "const canvas=document.createElement('canvas');canvas.width=800;canvas.height=600;canvas.getContext('2d').fillRect(0,0,800,600);window.png=()=>new Promise(resolve=>canvas.toBlob(resolve,'image/png'));",
  "window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:async(command,args)=>{if(command==='read_jasna_session')return window.nativeSessionRead?window.nativeSessionRead():JSON.parse(localStorage.getItem('fixture-jasna-native-session')||'null');if(command==='write_jasna_session'){if(window.nativeSessionWrite)return window.nativeSessionWrite(args.session);localStorage.setItem('fixture-jasna-native-session',JSON.stringify(args.session));return;}if(command==='delete_download_file'){window.deleted.push(args.path);return;}if(command==='run_style_redraw')return {environments:{jasna:{executable:'E:/Jasna/jasna.exe',python:'D:/anaconda3/envs/llmchat-schemes-py313/python.exe'},aletheia:{python:'D:/anaconda3/envs/llmchat-schemes-py313/python.exe'}},training:{python:'D:/anaconda3/envs/llmchat-training-py312/python.exe'},globalPython:'D:/anaconda3/python.exe'};if(command==='file_stat')return [100,1];if(command==='read_file_bytes')return (await window.png()).arrayBuffer();if(command==='plugin:dialog|open')return args.options.multiple?window.files:null;throw Error(command);}};",
  "createRoot(document.getElementById('root')).render(<StrictMode>{jasnaHistoryWindowId?<JasnaHistoryWindow/>:<JasnaPage active/>}<AppTooltip/></StrictMode>);",
].join("\n");
const bundle=await build({stdin:{resolveDir:fileURLToPath(new URL("../src",import.meta.url)),loader:"tsx",contents:entry},
  bundle:true,write:false,platform:"browser",format:"iife",outfile:"fixture.js",
  plugins:[{name:"offline-jasna",setup(builder){
    builder.onResolve({filter:/^jasna-original$/},()=>({path:fileURLToPath(new URL("../src/jasna.ts",import.meta.url)),namespace:"jasna-original"}));
    builder.onLoad({filter:/.*/,namespace:"jasna-original"},args=>({contents:readFileSync(args.path,"utf8"),loader:"ts",resolveDir:fileURLToPath(new URL("../src",import.meta.url))}));
    builder.onLoad({filter:/[\\/]jasna\.ts$/,namespace:"file"},()=>({contents:jasnaMock,loader:"ts"}));
    builder.onLoad({filter:/[\\/]api\.ts$/},()=>({contents:"export const API_BASE='';export const api={openPath:async path=>window.opened.push(path),revealPath:async path=>window.revealed.push(path)};",loader:"ts"}));
    builder.onLoad({filter:/[\\/]WindowControls\.tsx$/},()=>({contents:"export function AuxiliaryWindowChrome({title,children}){return <div className='game-aux-shell'><header className='window-bar'>{title}</header><div className='game-aux-content'>{children}</div></div>;}",loader:"tsx"}));
    builder.onLoad({filter:/[\\/]appClose\.ts$/},()=>({contents:"export async function registerAppCloseGuard(guard){window.guards.add(guard);return()=>window.guards.delete(guard);}",loader:"ts"}));
  }}],define:{"import.meta.env.DEV":"false","import.meta.env.VITE_API_BASE":'""'},logOverride:{"empty-import-meta":"silent"}});
const {chromium}=createRequire(import.meta.url)(process.env.IMAGE_BROWSER_TEST_PLAYWRIGHT);
const browser=await chromium.launch({executablePath:process.env.IMAGE_BROWSER_TEST_EXECUTABLE,headless:true});
try{
  const context=await browser.newContext({viewport:{width:1440,height:1080}}),errors=[];
  const html="<style>"+bundle.outputFiles.find(file=>file.path.endsWith(".css")).text+"\n*{box-sizing:border-box}body{margin:0;background:var(--bg-app);color:var(--text)}#root{height:100vh}</style><div id='root'></div>";
  const javascript=bundle.outputFiles.find(file=>file.path.endsWith(".js")).text;
  await context.route('http://localhost:14278/**',route=>route.fulfill({contentType:'text/html',body:html}));
  async function openPage(){const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));await page.goto('http://localhost:14278/');await page.addScriptTag({content:javascript});await page.getByRole('button',{name:'Jasna 设置',exact:true}).waitFor();return page;}
  let page=await openPage();
  const field=name=>page.getByRole('textbox',{name,exact:true});
  const tab=name=>page.getByRole('tab',{name,exact:true}).click();
  const rows=()=>page.locator('.jasna-queue-item');
  assert.deepEqual(await page.getByRole('tab').allTextContents(),['预处理','模型','检测','放大','输出','图片','其他']);
  assert.equal((await page.evaluate(()=>window.fieldPlacements)).length,71);
  await page.getByRole('button',{name:'简洁',exact:true}).click();assert.equal(await page.getByRole('tab',{name:'检测',exact:true}).count(),0);
  await tab('图片');
  assert.deepEqual(await page.locator('.jasna-image-list [data-cli]').evaluateAll(nodes=>nodes.map(node=>node.dataset.cli)),['--sd15-steps','--sd15-variants','--sd15-strength','--sd15-seed']);
  await field('种子').fill('123');await field('种子').press('Tab');
  await page.getByRole('button',{name:'高级',exact:true}).click();
  assert.equal(await field('种子').inputValue(),'123');
  assert.equal(await page.getByRole('combobox',{name:'FreeU',exact:true}).count(),0);
  await page.getByRole('button',{name:'专家',exact:true}).click();
  assert.equal(await page.getByRole('combobox',{name:'FreeU',exact:true}).isVisible(),true);
  await page.getByRole('button',{name:'简洁',exact:true}).click();
  assert.equal(await field('种子').inputValue(),'123');
  await field('种子').fill('0');await field('种子').press('Tab');
  await page.getByRole('button',{name:'专家',exact:true}).click();await tab('模型');
  const divider=page.getByRole('separator',{name:'调整文件队列宽度'});await page.waitForFunction(()=>document.querySelector('.jasna-queue-divider').getAttribute('aria-valuenow')==='280');
  await divider.focus();await divider.press('ArrowRight');assert.equal(await divider.getAttribute('aria-valuenow'),'296');await divider.press('End');assert.ok(await page.locator('.jasna-params').evaluate(el=>el.getBoundingClientRect().width>=360));await divider.dblclick();
  await divider.press('ArrowRight');assert.equal(await page.evaluate(()=>localStorage.getItem('llmchat-jasna-queue-width')),'296');
  const modelFields=await page.getByRole('tabpanel').locator('[data-cli]').evaluateAll(nodes=>nodes.map(node=>node.dataset.cli));
  assert.deepEqual(modelFields,['--fp16','--temporal-overlap','--denoise','--max-clip-size','--compile-basicvsrpp']);
  assert.equal(await page.getByRole('combobox',{name:'FP16 模式',exact:true}).locator('xpath=ancestor::*[contains(@class,"jasna-type-block")]').count(),0);
  assert.equal(await page.getByRole('region',{name:'视频参数',exact:true}).getByRole('combobox',{name:'降噪强度',exact:true}).inputValue(),'none');
  assert.deepEqual(await page.getByRole('combobox',{name:'降噪强度',exact:true}).locator('option').allTextContents(),['关闭','低','中','高']);
  for(const name of ['GPU 设备','日志级别','检测批量大小','隐藏官方进度条'])assert.equal(await page.getByLabel(name,{exact:true}).count(),0);
  await page.getByRole('button',{name:'最大片段大小说明',exact:true}).hover();await page.getByRole('tooltip').waitFor();
  const clipHint=await page.getByRole('tooltip').innerText();assert.match(clipHint,/90 约需 4 GB/);assert.match(clipHint,/180 约需 5 GB/);assert.match(clipHint,/4K 约需 1.5 倍/);assert.match(clipHint,/显存不足/);assert.doesNotMatch(clipHint,/默认|适用：/);await page.mouse.move(0,0);
  await field('最大片段大小').fill('999');assert.equal(await field('最大片段大小').inputValue(),'999');await field('最大片段大小').press('Tab');assert.equal(await field('最大片段大小').inputValue(),'720');await field('最大片段大小').fill('90');await field('最大片段大小').press('Tab');
  if(process.env.JASNA_TEST_SCREENSHOT)await page.screenshot({path:process.env.JASNA_TEST_SCREENSHOT.replace(/\.png$/,'-basic-model.png')});
  await tab('其他');for(const name of ['GPU 设备','日志级别','检测批量大小','隐藏官方进度条'])assert.equal(await page.getByLabel(name,{exact:true}).isVisible(),true);
  assert.equal(await page.getByRole('combobox',{name:'日志级别',exact:true}).inputValue(),'info');
  await tab('图片');assert.equal(await field('种子').inputValue(),'0');assert.match(await page.getByRole('tabpanel').innerText(),/已安装/);
  const helpButton=page.getByRole('button',{name:'步数说明',exact:true});await helpButton.hover();const help=page.getByRole('tooltip');await help.waitFor();assert.match(await help.innerText(),/范围：5–60/);await page.mouse.move(0,0);await help.waitFor({state:'hidden'});await helpButton.focus();await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');await help.waitFor();await page.keyboard.press('Escape');
  for(const [name,value] of [['强度','0.6'],['种子','7']]){const input=field(name);await input.fill('');assert.equal(await input.getAttribute('aria-invalid'),'false');await input.press('Tab');assert.equal(await input.inputValue(),'');assert.equal(await input.getAttribute('aria-invalid'),'true');await input.fill(value);await input.press('Tab');}
  const steps=page.getByRole('slider',{name:'步数',exact:true});await steps.press('End');assert.equal(await steps.inputValue(),'60');await steps.evaluate(input=>{input.value='40';input.dispatchEvent(new Event('input',{bubbles:true}));});await steps.press('Tab');
  await page.getByRole('slider',{name:'变体数量',exact:true}).press('Home');await page.getByRole('slider',{name:'变体数量',exact:true}).press('ArrowRight');
  await field('新预设名称').fill('图片与视频预设');await page.getByRole('button',{name:'另存预设',exact:true}).click();
  const presetId=await page.getByRole('combobox',{name:'预设',exact:true}).inputValue();assert.notEqual(presetId,'default');
  await field('种子').fill('9');await field('种子').press('Tab');await page.getByRole('button',{name:'恢复预设',exact:true}).click();assert.equal(await field('种子').inputValue(),'7');
  await page.getByRole('button',{name:'添加文件',exact:true}).click();
  assert.equal(await rows().first().getByRole('button',{name:'查看',exact:true}).isVisible(),true);assert.equal(await rows().first().getByRole('button',{name:'对比',exact:true}).count(),0);
  await page.getByRole('button',{name:'交互式处理图片',exact:true}).click();
  const workbench=page.getByRole('dialog',{name:'交互式处理图片',exact:true});assert.equal(await workbench.getByRole('textbox',{name:'交互变体数量',exact:true}).inputValue(),'2');await workbench.getByRole('textbox',{name:'交互变体数量',exact:true}).fill('1');await workbench.getByRole('textbox',{name:'交互变体数量',exact:true}).press('Tab');await workbench.getByRole('button',{name:'生成候选',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[aria-label="候选结果"]')?.selectedOptions[0]?.textContent==='7');assert.equal(await page.evaluate(()=>window.previewSaves.length),0);
  assert.equal(await page.locator('.jasna-history-item').count(),1,'generated candidate is recorded before export');
  await workbench.getByRole('button',{name:'生成候选',exact:true}).click();await page.waitForFunction(()=>window.notices.some(notice=>notice.message.includes('未重复生成')));assert.equal(await page.evaluate(()=>window.previews.length),1);assert.equal(await page.locator('.jasna-history-item').count(),1);
  await workbench.getByRole('button',{name:'下一个种子',exact:true}).click();await page.waitForFunction(()=>document.querySelector('[aria-label="候选结果"]')?.selectedOptions[0]?.textContent==='8');
  assert.equal(await page.locator('.jasna-history-item').count(),2);
  await workbench.getByRole('button',{name:'放大所选候选',exact:true}).click({button:'right'});await page.getByRole('menuitem',{name:'删除候选',exact:true}).click();await page.waitForFunction(()=>document.querySelectorAll('.jasna-history-item').length===1);
  await workbench.getByRole('button',{name:'下一个种子',exact:true}).click();await page.waitForFunction(()=>document.querySelectorAll('.jasna-history-item').length===2);
  await workbench.getByRole('combobox',{name:'候选结果',exact:true}).selectOption({label:'7'});await workbench.getByRole('button',{name:'保存所选候选',exact:true}).click();
  await page.waitForFunction(()=>window.previewSaves.length===1);assert.equal((await page.evaluate(()=>window.previewSaves))[0].seed,7);
  assert.equal(await page.locator('.jasna-history-item').count(),2,'saving updates the existing candidate record');
  await workbench.getByRole('button',{name:'放大所选候选',exact:true}).click({button:'right'});await page.getByRole('menuitem',{name:'删除候选',exact:true}).click();await page.waitForFunction(()=>window.previewDeletes.length===2);assert.equal(await page.locator('.jasna-history-item').count(),2,'exported result remains after cache deletion');
  if(process.env.JASNA_TEST_SCREENSHOT)await page.screenshot({path:process.env.JASNA_TEST_SCREENSHOT.replace(/\.png$/,'-workbench.png')});
  await workbench.getByRole('button',{name:'关闭工作台',exact:true}).click();
  await tab('模型');await page.getByRole('radio',{name:/^LTX/}).click();await page.getByRole('combobox',{name:'模型',exact:true}).selectOption('ltx-8step');await field('种子').fill('99');await field('种子').press('Tab');
  assert.equal(await page.getByRole('checkbox',{name:'仅大马赛克用 LTX',exact:true}).isChecked(),false);
  assert.equal(await field('仅大马赛克用 LTX 比例').inputValue(),'12');
  await page.getByRole('checkbox',{name:'仅大马赛克用 LTX',exact:true}).check();await field('仅大马赛克用 LTX 比例').fill('20');await field('仅大马赛克用 LTX 比例').press('Tab');
  await page.getByRole('checkbox',{name:'仅大马赛克用 LTX',exact:true}).uncheck();assert.equal(await field('仅大马赛克用 LTX 比例').inputValue(),'20');
  if(process.env.JASNA_TEST_SCREENSHOT)await page.screenshot({path:process.env.JASNA_TEST_SCREENSHOT.replace(/\.png$/,'-ltx-model.png')});
  const imageSeedBeforeRandom='7';
  await page.evaluate(()=>{window.originalRandom=crypto.getRandomValues;crypto.getRandomValues=array=>{array[0]=123456789;return array;};});
  await page.getByRole('button',{name:'随机种子',exact:true}).click();assert.equal(await field('种子').inputValue(),'123456789');
  await page.evaluate(()=>{crypto.getRandomValues=array=>{array[0]=4294967295;return array;};});
  await page.getByRole('button',{name:'随机种子',exact:true}).click();assert.equal(await field('种子').inputValue(),'4294967295');
  await page.evaluate(()=>{crypto.getRandomValues=array=>{array[0]=0;return array;};});
  await page.getByRole('button',{name:'随机种子',exact:true}).click();assert.equal(await field('种子').inputValue(),'0');
  await page.evaluate(()=>{crypto.getRandomValues=window.originalRandom;});
  await tab('图片');assert.equal(await field('种子').inputValue(),imageSeedBeforeRandom);await tab('模型');await field('种子').fill('99');await field('种子').press('Tab');
  await tab('图片');await page.evaluate(()=>{window.originalRandom=crypto.getRandomValues;crypto.getRandomValues=array=>{array[0]=4294967295;return array;};});
  await page.getByRole('button',{name:'随机种子',exact:true}).click();assert.equal(await field('种子').inputValue(),'4294967295');
  await page.evaluate(()=>{crypto.getRandomValues=array=>{array[0]=0;return array;};});await page.getByRole('button',{name:'随机种子',exact:true}).click();assert.equal(await field('种子').inputValue(),'0');
  await page.evaluate(()=>{crypto.getRandomValues=window.originalRandom;});await field('种子').fill('7');await field('种子').press('Tab');await tab('模型');assert.equal(await field('种子').inputValue(),'99');
  await page.getByRole('combobox',{name:'视频解码器',exact:true}).selectOption('pyav-sw');
  await page.getByRole('button',{name:'保存预设',exact:true}).click();
  await tab('检测');assert.equal(await page.getByRole('combobox',{name:'检测模型',exact:true}).locator('xpath=ancestor::*[contains(@class,"jasna-type-block")]').count(),0);assert.equal(await page.getByRole('region',{name:'视频参数',exact:true}).getByRole('combobox',{name:'VR180 模式',exact:true}).count(),1);
  assert.deepEqual(await page.getByRole('tabpanel').locator('[data-cli]').evaluateAll(nodes=>nodes.map(node=>node.dataset.cli)),['--detection-model','--detection-score-threshold','--vr-mode','--max-detection-gap','--min-detection-duration','--scene-detection']);
  assert.equal(await page.getByRole('combobox',{name:'镜头切换检测',exact:true}).isDisabled(),true);
  await tab('模型');await page.getByRole('radio',{name:/^BasicVSR/}).click();await tab('检测');
  assert.equal(await page.getByRole('combobox',{name:'镜头切换检测',exact:true}).isEnabled(),true);
  await page.getByRole('combobox',{name:'镜头切换检测',exact:true}).selectOption('false');
  await tab('模型');await page.getByRole('radio',{name:/^LTX/}).click();await tab('检测');assert.equal(await page.getByRole('combobox',{name:'镜头切换检测',exact:true}).isDisabled(),true);
  await field('检测阈值').fill('0.4');await field('检测阈值').press('Tab');
  await tab('放大');await page.getByRole('combobox',{name:'放大视频',exact:true}).selectOption('span');await page.getByRole('combobox',{name:'输出高度',exact:true}).selectOption('1440');
  await tab('输出');assert.deepEqual(await page.getByRole('combobox',{name:'文件冲突',exact:true}).locator('option').evaluateAll(nodes=>nodes.map(node=>node.value)),['auto_rename','overwrite','skip']);
  await page.getByRole('combobox',{name:'队列完成后',exact:true}).selectOption('command');await field('自定义命令').fill('fixture-command');
  await page.getByRole('button',{name:'开始处理',exact:true}).click();await page.getByRole('status').filter({hasText:'队列处理完成'}).waitFor();
  const calls=await page.evaluate(()=>window.calls);assert.equal(calls.length,3);
  assert.equal(await page.evaluate(()=>window.batchCalls.length),1);assert.equal(await page.evaluate(()=>window.batchCalls[0].length),3);
  const image=calls.find(call=>call.input.endsWith('/image.png')),video=calls.find(call=>call.input.endsWith('/movie.mp4'));
  assert.equal(image.options.cli['--output-pattern'],'{original}_restored.mp4');assert.equal(video.options.cli['--output-pattern'],'{original}_restored.mp4');assert.equal(image.options.seed,7);assert.equal(image.options.cli['--ltx-seed'],undefined);assert.equal(video.options.cli['--ltx-seed'],'99');assert.equal(video.options.cli['--sd15-variants'],undefined);assert.equal(video.options.cli['--scene-detection'],undefined);
  assert.ok(calls.every(call=>!('--post-export-action' in call.options.cli)&&!('--post-export-command' in call.options.cli)));
  assert.deepEqual(await page.evaluate(()=>window.queueFinishes),[{action:'command',command:'fixture-command'}]);
  assert.deepEqual(await rows().locator('.jasna-item-state').allTextContents(),['完成','失败','完成']);
  const historyRows=()=>page.locator('.jasna-history-item');
  assert.equal(await historyRows().count(),5);
  await historyRows().first().getByRole('button',{name:'movie.mp4',exact:true}).click();assert.equal((await page.evaluate(()=>window.opened)).at(-1),'E:/output/movie.mp4');
  await historyRows().nth(1).click({button:'right'});await page.getByRole('menuitem',{name:'在文件夹中打开',exact:true}).click();assert.equal((await page.evaluate(()=>window.revealed)).at(-1),'E:/output/v1.png');
  await tab('图片');await field('种子').fill('123');await field('种子').press('Tab');
  await historyRows().nth(1).click({button:'right'});const popupReady=page.waitForEvent('popup');await page.getByRole('menuitem',{name:'查看详细配置',exact:true}).click();
  const configurationWindow=await popupReady;configurationWindow.on('pageerror',error=>errors.push(error.message));await configurationWindow.waitForLoadState();await configurationWindow.addScriptTag({content:javascript});
  await configurationWindow.getByRole('region',{name:'历史参数',exact:true}).waitFor();
  const readonlyForm=configurationWindow.locator('.jasna-configuration');assert.equal(await readonlyForm.getAttribute('data-readonly'),'true');
  assert.equal(await readonlyForm.getByRole('textbox',{name:'种子',exact:true}).inputValue(),'7');assert.equal(await readonlyForm.getByRole('slider',{name:'步数',exact:true}).inputValue(),'40');
  assert.deepEqual(await readonlyForm.locator('[data-cli]').evaluateAll(nodes=>nodes.map(node=>node.dataset.cli)),await page.getByRole('tabpanel').locator('[data-cli]').evaluateAll(nodes=>nodes.map(node=>node.dataset.cli)));
  assert.ok(await readonlyForm.locator('input,select,textarea').evaluateAll(nodes=>nodes.every(node=>node.disabled)));
  assert.equal(await readonlyForm.getByRole('button',{name:'随机种子',exact:true}).isDisabled(),true);
  await configurationWindow.getByRole('tab',{name:'输出',exact:true}).click();assert.equal(await readonlyForm.getByRole('combobox',{name:'队列完成后',exact:true}).isDisabled(),true);
  await configurationWindow.getByRole('tab',{name:'图片',exact:true}).click();
  if(process.env.JASNA_TEST_SCREENSHOT)await configurationWindow.screenshot({path:process.env.JASNA_TEST_SCREENSHOT.replace(/\.png$/,'-configuration-window.png')});
  await configurationWindow.getByRole('textbox',{name:'历史配置新预设名称',exact:true}).fill('历史参数');await configurationWindow.getByRole('button',{name:'另存为新预设',exact:true}).click();
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem('llmchat-jasna-presets')).presets.some(preset=>preset.name==='历史参数'));
  assert.equal(await field('种子').inputValue(),'123');
  await configurationWindow.getByRole('button',{name:'将配置应用到当前页面',exact:true}).click();await page.waitForFunction(()=>document.querySelector('[aria-label="种子"]')?.value==='7');assert.equal(await page.evaluate(()=>window.calls.length),3);
  await configurationWindow.close();
  await historyRows().nth(2).click({button:'right'});const variantPopupReady=page.waitForEvent('popup');await page.getByRole('menuitem',{name:'查看详细配置',exact:true}).click();const variantWindow=await variantPopupReady;await variantWindow.waitForLoadState();await variantWindow.addScriptTag({content:javascript});await variantWindow.getByRole('region',{name:'历史参数',exact:true}).waitFor();assert.equal(await variantWindow.getByRole('textbox',{name:'种子',exact:true}).inputValue(),'8');await variantWindow.close();
  if(process.env.JASNA_TEST_SCREENSHOT)await page.screenshot({path:process.env.JASNA_TEST_SCREENSHOT.replace(/\.png$/,'-output-history.png')});
  await historyRows().first().click({button:'right'});await page.getByRole('menuitem',{name:'移除历史记录',exact:true}).click();assert.equal(await historyRows().count(),4);assert.equal(await page.evaluate(()=>window.deleted.length),0);
  await historyRows().first().click({button:'right'});await page.getByRole('menuitem',{name:'删除结果文件',exact:true}).click();await page.getByRole('dialog',{name:'删除结果文件',exact:true}).getByRole('button',{name:'取消',exact:true}).click();assert.equal(await historyRows().count(),4);
  await historyRows().first().click({button:'right'});await page.getByRole('menuitem',{name:'删除结果文件',exact:true}).click();await page.getByRole('dialog',{name:'删除结果文件',exact:true}).getByRole('button',{name:'确认删除',exact:true}).click();await page.waitForFunction(()=>document.querySelectorAll('.jasna-history-item').length===3);assert.deepEqual(await page.evaluate(()=>window.deleted),['E:/output/v1.png']);
  await rows().first().getByRole('button',{name:'image.png',exact:true}).click();await page.getByRole('combobox',{name:'结果文件',exact:true}).selectOption('1');await page.getByRole('button',{name:'打开所选结果',exact:true}).click();assert.equal((await page.evaluate(()=>window.opened)).at(-1),'E:/output/v2.png');
  await page.evaluate(()=>window.closeSafely());await page.close();page=await openPage();await rows().first().waitFor();assert.equal(await rows().count(),3);assert.equal(await historyRows().count(),3);assert.equal(await page.getByRole('combobox',{name:'预设',exact:true}).inputValue(),presetId);assert.equal(await page.evaluate(()=>window.calls.length),0);
  assert.equal(await page.getByRole('separator',{name:'调整文件队列宽度'}).getAttribute('aria-valuenow'),'296');
  await tab('图片');assert.equal(await field('种子').inputValue(),'7');await tab('模型');assert.equal(await field('种子').inputValue(),'99');
  await page.getByRole('button',{name:'清空列表',exact:true}).click();await page.evaluate(()=>{window.files=['E:/input/stale.mp4'];window.stalePending=true;});await page.getByRole('button',{name:'添加文件',exact:true}).click();
  await page.getByRole('button',{name:'开始处理',exact:true}).click();const stale=page.getByRole('dialog',{name:'过时的进度',exact:true});await stale.waitFor();assert.equal(await page.evaluate(()=>window.calls.length),0);await stale.getByRole('button',{name:'跳过',exact:true}).click();await page.getByRole('status').filter({hasText:'队列处理完成'}).waitFor();assert.match(await rows().first().innerText(),/已跳过/);assert.equal(await page.evaluate(()=>window.queueFinishes.length),0);
  await page.getByRole('button',{name:'开始处理',exact:true}).click();await page.getByRole('dialog',{name:'过时的进度',exact:true}).getByRole('button',{name:'重新开始',exact:true}).click();await page.getByRole('status').filter({hasText:'队列处理完成'}).waitFor();assert.equal((await page.evaluate(()=>window.calls))[0].task.staleDecision,'start_over');
  await page.getByRole('button',{name:'清空列表',exact:true}).click();await page.evaluate(()=>{window.calls=[];window.queueFinishes=[];window.files=['E:/input/stop.mp4'];window.holdProcessing=true;window.stalePending=false;});await page.getByRole('button',{name:'添加文件',exact:true}).click();await page.getByRole('button',{name:'开始处理',exact:true}).click();await page.waitForFunction(()=>window.calls.length===1);await page.getByRole('button',{name:'停止',exact:true}).click();await page.getByRole('status').filter({hasText:'已停止'}).waitFor();assert.equal(await page.evaluate(()=>window.queueFinishes.length),0);
  const historyBeforeRemove=await historyRows().count();await rows().first().click({button:'right'});if(process.env.JASNA_TEST_SCREENSHOT)await page.screenshot({path:process.env.JASNA_TEST_SCREENSHOT.replace(/\.png$/,'-queue-menu.png')});await page.getByRole('menuitem',{name:'移除',exact:true}).click();assert.equal(await rows().count(),0);assert.equal(await historyRows().count(),historyBeforeRemove);assert.equal(await page.evaluate(()=>window.deleted.length),0);
  await page.evaluate(()=>{window.calls=[];window.files=['E:/input/stop-a.png','E:/input/stop-b.png'];window.holdProcessing=true;});await page.getByRole('button',{name:'添加文件',exact:true}).click();await page.getByRole('button',{name:'开始处理',exact:true}).click();await page.waitForFunction(()=>window.calls.length===1);await page.getByRole('button',{name:'停止',exact:true}).click();await page.getByRole('status').filter({hasText:'已停止'}).waitFor();assert.deepEqual(await rows().locator('.jasna-item-state').allTextContents(),['已停止','已停止']);assert.equal(await page.evaluate(()=>window.calls.length),1);assert.equal(await page.evaluate(()=>window.queueFinishes.length),0);
  await page.getByRole('button',{name:'清空列表',exact:true}).click();await page.evaluate(()=>{window.holdProcessing=false;window.files=['E:/input/folder'];window.fixtureFolderFiles=['E:/input/folder/a.png','E:/input/folder/b.mp4'];});await page.getByRole('button',{name:'文件夹',exact:true}).click();await page.waitForFunction(()=>document.querySelectorAll('.jasna-queue-item').length===2);
  await page.getByRole('button',{name:'Jasna 设置',exact:true}).click();await page.getByRole('combobox',{name:'Python',exact:true}).waitFor();await page.waitForFunction(()=>document.querySelector('.jasna-python-select select option[value="D:/anaconda3/python.exe"]'));const pythonChoice=page.getByRole('combobox',{name:'Python',exact:true});assert.equal(await pythonChoice.inputValue(),'llmchat-schemes-py313');await pythonChoice.click();await page.getByRole('option',{name:'本地全局配置',exact:true}).locator('strong').click();assert.equal(await pythonChoice.inputValue(),'本地全局配置');await pythonChoice.click();await page.getByRole('option',{name:'llmchat-schemes-py313',exact:true}).locator('.searchable-select-description').click();assert.equal(await pythonChoice.inputValue(),'llmchat-schemes-py313');await page.getByRole('button',{name:'查询版本',exact:true}).click();assert.match(await page.getByRole('region',{name:'官方查询结果',exact:true}).innerText(),/官方 version/);await page.getByRole('button',{name:'返回处理',exact:true}).click();
  await page.getByRole('button',{name:'性能测试',exact:true}).click();await page.getByRole('button',{name:'开始性能测试',exact:true}).click();await page.getByRole('status').filter({hasText:'队列处理完成'}).waitFor();assert.equal((await page.evaluate(()=>window.calls)).at(-1).options.operation,'benchmark');assert.equal(await page.evaluate(()=>window.queueFinishes.length),0);await page.getByRole('button',{name:'性能测试',exact:true}).click();
  await page.getByRole('combobox',{name:'处理方式',exact:true}).selectOption('stream');await tab('模型');assert.equal(await page.getByRole('radio',{name:/^LTX/}).isDisabled(),true);await page.getByRole('combobox',{name:'处理方式',exact:true}).selectOption('process');
  for(const theme of ['paper','ink']){await page.evaluate(value=>document.documentElement.dataset.theme=value,theme);await tab('输出');if(process.env.JASNA_TEST_SCREENSHOT)await page.screenshot({path:process.env.JASNA_TEST_SCREENSHOT.replace(/\.png$/,'-'+theme+'.png')});}
  await page.getByRole('button',{name:'清空列表',exact:true}).click();await page.evaluate(()=>{window.files=['E:/input/countdown.mp4'];window.calls=[];window.queueFinishes=[];window.stalePending=false;window.holdProcessing=false;});
  await page.getByRole('button',{name:'添加文件',exact:true}).click();await tab('输出');await page.getByRole('combobox',{name:'队列完成后',exact:true}).selectOption('shutdown');
  await page.getByRole('button',{name:'开始处理',exact:true}).click();await page.getByRole('status').filter({hasText:'秒后关闭电脑'}).waitFor();
  assert.equal(await page.getByRole('combobox',{name:'队列完成后',exact:true}).isEnabled(),true);assert.equal(await page.evaluate(()=>window.queueFinishes.length),0);
  await page.getByRole('button',{name:'停止',exact:true}).click();await page.getByRole('status').filter({hasText:'已停止'}).waitFor();assert.equal(await page.evaluate(()=>window.queueFinishes.length),0);
  await page.clock.install();await page.getByRole('button',{name:/^(开始处理|重新处理全部)$/}).click();await page.getByRole('status').filter({hasText:'秒后关闭电脑'}).waitFor();
  await page.clock.fastForward(60000);await page.waitForFunction(()=>window.queueFinishes.length===1);assert.equal((await page.evaluate(()=>window.queueFinishes))[0].action,'shutdown');
  await page.getByRole('status').filter({hasText:'队列处理完成'}).waitFor();await page.getByRole('combobox',{name:'队列完成后',exact:true}).selectOption('none');
  const freshContext=await browser.newContext({storageState:await context.storageState(),viewport:{width:1440,height:1080}});
  await freshContext.route('http://localhost:14278/**',route=>route.fulfill({contentType:'text/html',body:html}));
  const freshPage=await freshContext.newPage();freshPage.on('pageerror',error=>errors.push(error.message));await freshPage.goto('http://localhost:14278/');await freshPage.addScriptTag({content:javascript});
  await freshPage.getByRole('combobox',{name:'预设',exact:true}).waitFor();assert.equal(await freshPage.getByRole('combobox',{name:'预设',exact:true}).inputValue(),presetId);assert.equal(await freshPage.getByRole('textbox',{name:'种子',exact:true}).inputValue(),'99');
  await freshPage.getByRole('tab',{name:'图片',exact:true}).click();assert.equal(await freshPage.getByRole('textbox',{name:'种子',exact:true}).inputValue(),'7');await freshContext.close();
  for(const name of ['预处理','模型','检测','放大','输出','图片','其他']){
    await tab(name);const options=await page.getByRole('tabpanel').locator('select option').evaluateAll(nodes=>nodes.map(node=>({value:node.value,text:node.textContent})));
    assert.ok(options.every(option=>option.value!==''&&!option.text.includes('默认')),'no inherited options in '+name);
    const hints=await page.getByRole('tabpanel').locator('[data-tooltip]').evaluateAll(nodes=>nodes.map(node=>node.dataset.tooltip));assert.ok(hints.every(text=>!text.includes('默认')&&!/^适用[:：]/m.test(text)),'no redundant default or scope declarations in '+name);
    assert.equal(await page.getByText('共用',{exact:true}).count(),0);
    for(const block of await page.locator('.jasna-type-block').all())assert.notEqual(await block.evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)');
  }
  await page.getByRole('button',{name:'删除预设',exact:true}).click();assert.equal(await page.getByRole('combobox',{name:'预设',exact:true}).inputValue(),'default');
  await page.setViewportSize({width:1024,height:640});await page.waitForTimeout(100);assert.ok(await page.locator('.jasna-output-history').evaluate(el=>el.getBoundingClientRect().bottom<=document.querySelector('.jasna-workspace').getBoundingClientRect().bottom+1));
  for(const width of [640,390]){await page.setViewportSize({width,height:1080});await page.waitForTimeout(100);assert.equal(await page.getByRole('separator',{name:'调整文件队列宽度'}).isVisible(),false);assert.ok(await page.locator('.jasna-page').evaluate(el=>el.scrollWidth<=el.clientWidth+1));}
  await page.setViewportSize({width:1440,height:1080});
  if(await rows().count())await page.getByRole('button',{name:'清空列表',exact:true}).click();
  await page.evaluate(()=>window.files=['E:/input/first.png','E:/input/second.png','E:/input/third.png']);await page.getByRole('button',{name:'添加文件',exact:true}).click();await tab('图片');await page.getByRole('button',{name:'交互式处理图片',exact:true}).click();
  const bulk=page.getByRole('dialog',{name:'交互式处理图片',exact:true}),position=bulk.getByRole('textbox',{name:'图片序号',exact:true}),seedInput=bulk.getByRole('textbox',{name:'交互图片种子',exact:true}),variantCount=bulk.getByRole('textbox',{name:'交互变体数量',exact:true});
  assert.equal(await position.inputValue(),'1');assert.equal(await bulk.getByRole('button',{name:'上一张',exact:true}).isDisabled(),true);
  await bulk.getByRole('button',{name:'下一张',exact:true}).click();assert.equal(await position.inputValue(),'2');assert.equal(await bulk.locator('.jasna-image-header>span').innerText(),'second.png');
  await position.fill('3');await position.press('Enter');assert.equal(await bulk.locator('.jasna-image-header>span').innerText(),'third.png');assert.equal(await bulk.getByRole('button',{name:'下一张',exact:true}).isDisabled(),true);
  await position.fill('');await position.press('Tab');assert.equal(await position.inputValue(),'');assert.equal(await position.getAttribute('aria-invalid'),'true');
  await position.fill('999');await position.press('Enter');assert.equal(await position.inputValue(),'3');await position.fill('1');await position.press('Enter');
  await variantCount.fill('');await variantCount.press('Tab');assert.equal(await variantCount.inputValue(),'');assert.equal(await variantCount.getAttribute('aria-invalid'),'true');await variantCount.fill('99');await variantCount.press('Tab');assert.equal(await variantCount.inputValue(),'8');await variantCount.fill('3');await variantCount.press('Tab');
  const previewCallsBefore=await page.evaluate(()=>window.previews.length),historyBeforeBulk=await historyRows().count();
  await seedInput.fill('4294967295');await bulk.getByRole('button',{name:'生成候选',exact:true}).click();assert.equal(await seedInput.getAttribute('aria-invalid'),'true');assert.equal(await page.evaluate(()=>window.previews.length),previewCallsBefore);
  await page.evaluate(()=>{window.previousBulkRandom=crypto.getRandomValues;crypto.getRandomValues=array=>{array[0]=4294967295;return array;};});await bulk.getByRole('button',{name:'随机种子',exact:true}).click();assert.equal(await seedInput.inputValue(),'4294967293');
  await page.evaluate(()=>{crypto.getRandomValues=array=>{array[0]=0;return array;};});await bulk.getByRole('button',{name:'随机种子',exact:true}).click();assert.equal(await seedInput.inputValue(),'0');assert.equal(await bulk.getByRole('button',{name:'上一个种子',exact:true}).isDisabled(),true);await page.evaluate(()=>{crypto.getRandomValues=window.previousBulkRandom;});
  await seedInput.fill('111');await seedInput.press('Enter');await page.waitForFunction(()=>document.querySelector('[aria-label="候选结果"]')?.options.length===3);
  assert.deepEqual(await bulk.getByRole('combobox',{name:'候选结果',exact:true}).locator('option').allTextContents(),['111','112','113']);
  assert.equal(await historyRows().count(),historyBeforeBulk+3);assert.deepEqual((await page.evaluate(()=>window.previews)).slice(-3).map(call=>call.seed),[111,112,113]);
  await position.focus();await position.press('Enter');assert.equal(await seedInput.inputValue(),'111','confirming the current image keeps the selected seed');
  await bulk.getByRole('combobox',{name:'候选结果',exact:true}).selectOption({label:'112'});assert.equal(await seedInput.inputValue(),'112');const callsBeforeDuplicate=await page.evaluate(()=>window.previews.length);await bulk.getByRole('button',{name:'上一个种子',exact:true}).click();await page.waitForFunction(()=>document.querySelector('[aria-label="候选结果"]')?.selectedOptions[0]?.textContent==='111');assert.equal(await historyRows().count(),historyBeforeBulk+3);assert.equal(await page.evaluate(()=>window.previews.length),callsBeforeDuplicate);
  if(process.env.JASNA_TEST_SCREENSHOT)await page.screenshot({path:process.env.JASNA_TEST_SCREENSHOT.replace(/\.png$/,'-toolbar-variants.png')});
  for(const width of [640,390]){await page.setViewportSize({width,height:1080});assert.ok(await bulk.evaluate(element=>element.scrollWidth<=element.clientWidth+1));}
  if(process.env.JASNA_TEST_SCREENSHOT)await page.screenshot({path:process.env.JASNA_TEST_SCREENSHOT.replace(/\.png$/,'-toolbar-narrow.png')});
  await bulk.getByRole('button',{name:'关闭工作台',exact:true}).click();
  await page.setViewportSize({width:1440,height:1080});const noticesBeforeReopen=await page.evaluate(()=>window.notices.length);await page.getByRole('button',{name:'交互式处理图片',exact:true}).click();
  const reopened=page.getByRole('dialog',{name:'交互式处理图片',exact:true});await reopened.getByRole('textbox',{name:'交互变体数量',exact:true}).fill('3');await reopened.getByRole('textbox',{name:'交互图片种子',exact:true}).fill('111');await reopened.getByRole('textbox',{name:'交互图片种子',exact:true}).press('Enter');
  await page.waitForFunction(before=>window.notices.slice(before).some(notice=>notice.message.includes('未重复生成')),noticesBeforeReopen);assert.equal(await reopened.getByRole('combobox',{name:'候选结果',exact:true}).locator('option').count(),3);assert.equal(await historyRows().count(),historyBeforeBulk+3);await reopened.getByRole('button',{name:'关闭工作台',exact:true}).click();
  const beforeImport=await page.getByRole('combobox',{name:'预设',exact:true}).inputValue();
  const seedBeforeImport=await field('种子').inputValue();
  const importFile=readFileSync(new URL('../../docs/presets/jasna-image-tests-v1.json',import.meta.url));
  assert.equal(await page.getByRole('button',{name:'导入预设',exact:true}).isEnabled(),true);
  await page.locator('input[aria-label="选择预设文件"]').setInputFiles({name:'jasna-image-tests-v1.json',mimeType:'application/json',buffer:importFile});
  await page.waitForFunction(()=>JSON.parse(localStorage.getItem('llmchat-jasna-presets')).presets.some(preset=>preset.name==='07-分块1024-Large025'));
  assert.equal(await page.getByRole('combobox',{name:'预设',exact:true}).inputValue(),beforeImport);assert.equal(await field('种子').inputValue(),seedBeforeImport);
  const presetCount=await page.getByRole('combobox',{name:'预设',exact:true}).locator('option').count();
  await page.getByRole('button',{name:'导入预设',exact:true}).waitFor({state:'visible'});
  await page.locator('input[aria-label="选择预设文件"]').setInputFiles({name:'jasna-image-tests-v1.json',mimeType:'application/json',buffer:importFile});
  await page.waitForFunction(()=>window.notices.some(notice=>notice.message.includes('跳过 7 个重复预设')));
  assert.equal(await page.getByRole('combobox',{name:'预设',exact:true}).locator('option').count(),presetCount);
  await page.getByRole('combobox',{name:'预设',exact:true}).selectOption({label:'07-分块1024-Large025'});
  await tab('预处理');assert.equal(await page.getByRole('combobox',{name:'预处理方式',exact:true}).inputValue(),'tiles');
  assert.equal(await field('分块尺寸').inputValue(),'1024');assert.equal(await field('重叠宽度').inputValue(),'128');
  await tab('图片');assert.equal(await field('种子').inputValue(),'111');
  await tab('预处理');await page.getByRole('combobox',{name:'预处理方式',exact:true}).selectOption('remosaic');
  assert.equal(await field('马赛克块大小').inputValue(),'8');assert.equal(await field('补检外扩').inputValue(),'16');
  await field('马赛克块大小').fill('');await field('马赛克块大小').press('Tab');assert.equal(await field('马赛克块大小').inputValue(),'');assert.equal(await field('马赛克块大小').getAttribute('aria-invalid'),'true');
  await field('马赛克块大小').fill('999');assert.equal(await field('马赛克块大小').inputValue(),'999');await field('马赛克块大小').press('Tab');assert.equal(await field('马赛克块大小').inputValue(),'128');
  await field('补检外扩').fill('0');await field('补检外扩').press('Tab');assert.equal(await field('补检外扩').inputValue(),'1');
  await field('马赛克块大小').fill('8');await field('马赛克块大小').press('Tab');await field('补检外扩').fill('16');await field('补检外扩').press('Tab');
  assert.deepEqual(errors,[]);assert.deepEqual(await page.evaluate(()=>window.notices.filter(notice=>notice.kind==='error')),[]);
  console.log('Jasna checks passed: shared editable/read-only parameter forms; independent configuration windows and cross-window apply/preset actions; persistent output history with per-variant seeds and file menus; official tabs and detail levels; presets; hover hints and numeric limits; splitter; typed batch dispatch; candidates; stale decisions; cancellation; themes and narrow layouts.');
}finally{await browser.close();}
