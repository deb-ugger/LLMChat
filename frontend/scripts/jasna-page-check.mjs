import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const jasnaMock=[
  "export {jasnaCliFields,jasnaFieldEnabled,jasnaFieldBounds,jasnaVideoModels,jasnaModelLabels,isJasnaImage} from 'jasna-original';",
  "export const queryJasna=async(config,operation)=>({path:'',log:'官方 '+operation,paths:[]});",
  "export const loadJasnaConfig=async()=>JSON.parse(localStorage.getItem('fixture-jasna-config')||'null')??({executable:'E:/Jasna/jasna.exe',python:'D:/anaconda3/envs/llmchat-schemes-py313/python.exe',outputDirectory:'E:/output'});",
  "export const saveJasnaConfig=value=>localStorage.setItem('fixture-jasna-config',JSON.stringify(value));",
  "export const inspectJasna=async()=>({ready:true,missing:[],authorization:'已激活（由官方验证）'});",
  "export const cancelJasna=async id=>{window.cancelled.push(id);window.completeProcess?.();};",
  "export async function processJasna(config,input,options,promptId,progress){window.calls.push({config,input,options,promptId});progress('正在生成');if(input.includes('fail'))throw Error('模拟官方处理失败');const result={paths:options.cli?.['--sd15-variants']==='2'?['E:/output/v1.png','E:/output/v2.png']:undefined,path:options.cli?.['--sd15-variants']==='2'?'E:/output/v1.png':'E:/output/'+input.split('/').at(-1),log:'官方处理日志 '+input};if(window.holdProcessing)return new Promise(resolve=>window.completeProcess=()=>resolve(result));return result;}",
].join("\n");
const entry=[
  "import React,{StrictMode}from'react';import{createRoot}from'react-dom/client';import{JasnaPage}from'./components/JasnaPage';import'./styles.css';import'./unityOffline.css';import{AppTooltip}from'./components/AppTooltip';import{jasnaFieldPlacement}from'./jasnaLayout';import{jasnaCliFields}from'./jasna';window.fieldPlacements=jasnaCliFields.map(field=>({flag:field.flag,...jasnaFieldPlacement(field),description:field.description}));",
  "window.calls=[];window.cancelled=[];window.opened=[];window.notices=[];window.guards=new Set();window.holdProcessing=false;",
  "window.closeSafely=async()=>{for(const guard of window.guards)await guard();};window.files=['E:/input/image.png','E:/input/fail.png','E:/input/movie.mp4'];",
  "window.addEventListener('llmchat:notice',event=>window.notices.push(event.detail));",
  "const canvas=document.createElement('canvas');canvas.width=800;canvas.height=600;canvas.getContext('2d').fillRect(0,0,800,600);window.png=()=>new Promise(resolve=>canvas.toBlob(resolve,'image/png'));",
  "window.__TAURI_INTERNALS__={transformCallback:()=>1,invoke:async(command,args)=>{if(command==='run_style_redraw')return {environments:{jasna:{executable:'E:/Jasna/jasna.exe',python:'D:/anaconda3/envs/llmchat-schemes-py313/python.exe'},aletheia:{python:'D:/anaconda3/envs/llmchat-schemes-py313/python.exe'}},training:{python:'D:/anaconda3/envs/llmchat-training-py312/python.exe'}};if(command==='file_stat')return [100,1];if(command==='read_file_bytes')return (await window.png()).arrayBuffer();if(command==='plugin:dialog|open')return args.options.multiple?window.files:null;throw Error(command);}};",
  "createRoot(document.getElementById('root')).render(<StrictMode><JasnaPage active/><AppTooltip/></StrictMode>);",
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
  const tab=name=>page.getByRole("tab",{name,exact:true}).click();
  const rows=()=>page.locator(".jasna-queue-item");
  const numeric=[["采样步数","40"],["去噪强度","0.6"],["随机种子","7"]];
  assert.equal(await field('随机种子').inputValue(),'0','new sessions match the official image seed; restored records keep their value');
  const placements=await page.evaluate(()=>window.fieldPlacements);
  assert.equal(placements.length,71);assert.equal(new Set(placements.map(field=>field.flag)).size,71);
  assert.ok(placements.every(field=>field.description?.length>20));
  assert.equal(placements.find(field=>field.flag==='--sd15-seed').scope,'image');
  assert.equal(placements.find(field=>field.flag==='--ltx-seed').scope,'video');
  assert.equal(await page.getByText("全局随机种子",{exact:true}).count(),0);
  assert.deepEqual(await page.getByRole("tab").allTextContents(),['修复','检测','增强','输出','性能']);
  assert.match(await page.getByRole('combobox',{name:'FreeU 细节增强',exact:true}).locator('option').first().innerText(),/开启/);
  const helpButton=page.getByRole('button',{name:'采样步数说明',exact:true});
  await helpButton.hover();
  const help=page.getByRole('tooltip');await help.waitFor();
  assert.match(await help.innerText(),/采样.*迭代/);assert.match(await help.innerText(),/范围：1–100/);assert.match(await help.innerText(),/适用：图片/);
  if(process.env.JASNA_TEST_SCREENSHOT)await page.screenshot({path:process.env.JASNA_TEST_SCREENSHOT.replace(/\.png$/,'-help.png')});
  await page.mouse.move(0,0);await help.waitFor({state:'hidden'});
  await helpButton.focus();await help.waitFor();assert.match(await help.innerText(),/范围：1–100/);
  await page.keyboard.press('Escape');await help.waitFor({state:'hidden'});

  const divider=page.getByRole('separator',{name:'调整文件队列宽度',exact:true});
  await page.waitForFunction(()=>document.querySelector('.jasna-queue-divider').getAttribute('aria-valuenow')==='280');
  await divider.focus();await divider.press('ArrowRight');assert.equal(await divider.getAttribute('aria-valuenow'),'296');
  await divider.press('Home');assert.equal(await divider.getAttribute('aria-valuenow'),'220');
  await divider.press('End');
  assert.ok(await page.locator('.jasna-params').evaluate(el=>el.getBoundingClientRect().width>=360));
  await divider.dblclick();assert.equal(await divider.getAttribute('aria-valuenow'),'280');
  const drag=await divider.boundingBox();await page.mouse.move(drag.x+5,drag.y+20);await page.mouse.down();await page.mouse.move(drag.x+105,drag.y+20,{steps:5});await page.mouse.up();
  assert.equal(await divider.getAttribute('aria-valuenow'),'380');assert.equal(await page.evaluate(()=>localStorage.getItem('llmchat-jasna-queue-width')),'380');

  await page.getByRole("button",{name:"Jasna 设置",exact:true}).click();
  const python=page.getByRole("combobox",{name:"Python",exact:true});
  await page.waitForFunction(()=>document.querySelector(".jasna-python-select optgroup[label='llmchat-training-py312']"));
  assert.deepEqual(await python.locator("optgroup").evaluateAll(nodes=>nodes.map(node=>node.label)),["llmchat-schemes-py313","llmchat-training-py312"]);
  await page.getByRole("button",{name:"查询版本",exact:true}).click();
  assert.match(await page.getByRole('region',{name:'官方查询结果',exact:true}).innerText(),/官方 version/);
  assert.equal(await page.getByRole('textbox',{name:'Topaz FFmpeg 路径',exact:true}).isEnabled(),true);
  await page.getByRole("button",{name:"返回处理",exact:true}).click();
  for(const [name,value] of numeric){
    const input=field(name);await input.fill("");assert.equal(await input.inputValue(),"");
    assert.equal(await input.getAttribute("aria-invalid"),"false");await input.press("Tab");
    assert.equal(await input.inputValue(),"");assert.equal(await input.getAttribute("aria-invalid"),"true");
    assert.equal(await input.locator("..").getByRole("alert").innerText(),"请填写数字");
    assert.equal(await page.getByRole("dialog").count(),0);
    await input.fill(value);await input.press("Tab");assert.equal(await input.getAttribute("aria-invalid"),"false");
  }
  await field('采样步数').fill('1000');assert.equal(await field('采样步数').inputValue(),'1000');await field('采样步数').press('Tab');assert.equal(await field('采样步数').inputValue(),'100');
  await field('采样步数').fill('0');await field('采样步数').press('Tab');assert.equal(await field('采样步数').inputValue(),'1');
  await field('采样步数').fill('40');await field('采样步数').press('Tab');
  await field('去噪强度').fill('.8');assert.equal(await field('去噪强度').inputValue(),'.8');await field('去噪强度').press('Tab');assert.equal(await field('去噪强度').inputValue(),'0.7');
  await field('去噪强度').fill('.6');await field('去噪强度').press('Tab');
  await field('随机种子').fill('4294967296');await field('随机种子').press('Tab');assert.equal(await field('随机种子').inputValue(),'4294967295');
  await field('随机种子').fill('007');await field('随机种子').press('Tab');assert.equal(await field('随机种子').inputValue(),'7');
  await page.getByRole('radio',{name:/^LTX/}).click();
  await page.getByRole('combobox',{name:'LTX 质量',exact:true}).selectOption('ltx-8step');
  await page.getByRole('button',{name:'LTX 质量说明',exact:true}).hover();await page.getByRole('tooltip').waitFor();
  assert.match(await page.getByRole('tooltip').innerText(),/标准（ltx）/);await page.keyboard.press('Escape');
  await field('LTX 随机种子').fill('99');await field('LTX 随机种子').press('Tab');
  await page.getByRole('radio',{name:/^BasicVSR/}).click();await page.getByRole('radio',{name:/^LTX/}).click();
  assert.equal(await page.getByRole('combobox',{name:'LTX 质量',exact:true}).inputValue(),'ltx-8step');assert.equal(await field('随机种子').inputValue(),'7');
  await page.getByRole('combobox',{name:'FreeU 细节增强',exact:true}).selectOption('false');
  await field('图片候选数量').fill('2');await field('图片候选数量').press('Tab');

  await tab('检测');const common=page.locator('.jasna-block-common');assert.equal(await common.locator('h3').count(),0);
  assert.equal(await common.evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)');
  assert.equal(await common.evaluate(el=>getComputedStyle(el).borderTopWidth),'0px');
  await field('检测置信度阈值').fill('0.4');await field('检测置信度阈值').press('Tab');
  await tab('增强');await page.waitForFunction(()=>document.querySelector('select[aria-label="局部增强"] option[value="unet-4x"]').disabled);
  await page.getByRole('combobox',{name:'整幅视频放大模型',exact:true}).selectOption('span');
  assert.deepEqual(await page.getByRole('combobox',{name:'整幅视频目标高度',exact:true}).locator('option').evaluateAll(nodes=>nodes.map(node=>node.value)),['','1080','1440','2160']);
  await page.getByRole('combobox',{name:'整幅视频目标高度',exact:true}).selectOption('1440');
  await tab('修复');await page.getByRole('button',{name:'添加文件',exact:true}).click();
  await field('采样步数').fill('');await page.getByRole('button',{name:'开始处理',exact:true}).click();assert.equal(await page.evaluate(()=>window.calls.length),0);
  await field('采样步数').fill('40');await field('采样步数').press('Tab');
  await page.getByRole('button',{name:'开始处理',exact:true}).click();await page.getByRole('status').filter({hasText:'队列处理完成'}).waitFor();
  const calls=await page.evaluate(()=>window.calls);assert.equal(calls.length,3);
  const image=calls.find(call=>call.input.endsWith('/image.png')),video=calls.find(call=>call.input.endsWith('/movie.mp4'));
  assert.equal(image.options.seed,7);assert.equal(image.options.cli['--ltx-seed'],undefined);assert.equal(image.options.cli['--upscale'],undefined);
  assert.equal(image.options.cli['--sd15-freeu'],false);assert.equal(image.options.cli['--sd15-variants'],'2');
  assert.equal(video.options.model,'ltx-8step');assert.equal(video.options.cli['--ltx-seed'],'99');assert.equal(video.options.cli['--sd15-freeu'],undefined);
  assert.equal(image.options.cli['--detection-score-threshold'],'0.4');assert.equal(video.options.cli['--detection-score-threshold'],'0.4');
  assert.deepEqual(await rows().locator('.jasna-item-state').allTextContents(),['完成','失败','完成']);
  await rows().first().getByRole('button',{name:'image.png',exact:true}).click();
  await page.getByRole('region',{name:'处理详情',exact:true}).getByText('官方处理日志',{exact:true}).click();
  assert.match(await page.getByRole('region',{name:'处理详情',exact:true}).locator('pre').last().innerText(),/官方处理日志/);
  await page.getByRole('combobox',{name:'结果文件',exact:true}).selectOption('1');await page.getByRole('button',{name:'打开所选结果',exact:true}).click();
  assert.equal((await page.evaluate(()=>window.opened)).at(-1),'E:/output/v2.png');
  await rows().first().getByRole('button',{name:'对比',exact:true}).click();await page.getByRole('dialog').waitFor();await page.keyboard.press('Escape');
  if(process.env.JASNA_TEST_SCREENSHOT)await page.screenshot({path:process.env.JASNA_TEST_SCREENSHOT});
  await page.evaluate(()=>window.closeSafely());await page.close();page=await openPage();
  await rows().first().waitFor();assert.equal(await rows().count(),3);assert.equal(await field('随机种子').inputValue(),'7');assert.equal(await field('LTX 随机种子').inputValue(),'99');
  assert.equal(await page.getByRole('separator',{name:'调整文件队列宽度'}).getAttribute('aria-valuenow'),'380');assert.equal(await page.evaluate(()=>window.calls.length),0);

  await page.evaluate(()=>{window.files=['E:/input/interrupted.png'];window.holdProcessing=true;});
  await page.getByRole('button',{name:'添加文件',exact:true}).click();await page.getByRole('button',{name:'开始处理',exact:true}).click();
  await page.waitForFunction(()=>window.calls.some(call=>call.input.endsWith('interrupted.png')));await page.getByRole('button',{name:'停止',exact:true}).click();
  await page.getByRole('status').filter({hasText:'已停止'}).waitFor();await page.evaluate(()=>window.closeSafely());await page.close();page=await openPage();
  await rows().first().waitFor();assert.match(await rows().filter({hasText:'interrupted.png'}).innerText(),/已停止/);assert.equal(await page.evaluate(()=>window.calls.length),0);
  await page.getByRole('button',{name:'清空列表',exact:true}).click();await page.evaluate(()=>window.closeSafely());await page.reload();await page.addScriptTag({content:javascript});
  await page.getByRole('button',{name:'Jasna 设置',exact:true}).waitFor();assert.equal(await rows().count(),0);

  await page.getByRole('combobox',{name:'处理方式',exact:true}).selectOption('stream');await tab('播放');
  const port=field('流媒体端口');await port.fill('9000');await port.fill('');assert.equal(await port.inputValue(),'');assert.equal(await port.getAttribute('aria-invalid'),'false');
  await port.press('Tab');assert.equal(await port.inputValue(),'');assert.equal(await port.getAttribute('aria-invalid'),'true');
  await port.fill('99999');assert.equal(await port.inputValue(),'99999');await port.press('Tab');assert.equal(await port.inputValue(),'65535');
  await port.fill('0');await port.press('Tab');assert.equal(await port.inputValue(),'1');await port.fill('9000');await port.press('Tab');
  await tab('修复');assert.equal(await page.locator('.jasna-block-image').count(),0);assert.equal(await page.getByRole('radio',{name:/^LTX/}).isDisabled(),true);
  await page.getByRole('combobox',{name:'处理方式',exact:true}).selectOption('process');
  await page.getByRole('radio',{name:/^BasicVSR/}).click();
  await page.getByRole('checkbox',{name:'显示高级参数',exact:true}).check();
  await field('时间重叠帧数').fill('100');await field('时间重叠帧数').press('Tab');assert.equal(await field('时间重叠帧数').inputValue(),'44');await field('时间重叠帧数').fill('8');await field('时间重叠帧数').press('Tab');
  await page.getByRole('button',{name:'性能测试',exact:true}).click();await page.getByRole('button',{name:'开始性能测试',exact:true}).click();await page.getByRole('status').filter({hasText:'队列处理完成'}).waitFor();
  assert.equal((await page.evaluate(()=>window.calls)).at(-1).options.operation,'benchmark');await page.getByRole('button',{name:'性能测试',exact:true}).click();
  await page.getByRole('button',{name:'清空列表',exact:true}).click();await page.evaluate(()=>window.files=['E:/input/only-video.mp4']);await page.getByRole('button',{name:'添加文件',exact:true}).click();
  await field('采样步数').fill('');await page.getByRole('button',{name:'开始处理',exact:true}).click();await page.getByRole('status').filter({hasText:'队列处理完成'}).waitFor();
  assert.equal((await page.evaluate(()=>window.calls)).at(-1).input,'E:/input/only-video.mp4');

  await page.getByRole('button',{name:'清空列表',exact:true}).click();await page.evaluate(()=>window.files=Array.from({length:28},(_,i)=>'E:/input/queued-'+i+'.png'));
  await page.getByRole('button',{name:'添加文件',exact:true}).click();
  assert.ok(await page.locator('.jasna-queue-list').evaluate(el=>el.scrollHeight>el.clientHeight));
  const queueScroll=await page.locator('.jasna-queue-list').evaluate(el=>el.scrollTop);await page.locator('.jasna-params').evaluate(el=>el.scrollTop=el.scrollHeight);
  assert.equal(await page.locator('.jasna-queue-list').evaluate(el=>el.scrollTop),queueScroll);
  await page.locator('.jasna-params').evaluate(el=>el.scrollTop=0);
  for(const theme of ['paper','ink']){
    await page.evaluate(value=>document.documentElement.dataset.theme=value,theme);await page.waitForTimeout(120);
    for(const [name] of numeric){await field(name).fill('');await field(name).press('Tab');}
    const positions=await page.locator('.jasna-param-grid input').evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().y));assert.equal(new Set(positions).size,1);
    if(process.env.JASNA_TEST_SCREENSHOT)await page.screenshot({path:process.env.JASNA_TEST_SCREENSHOT.replace(/\.png$/,'-'+theme+'-errors.png')});
    for(const [name,value] of numeric){await field(name).fill(value);await field(name).press('Tab');}
  }
  for(const width of [640,390]){
    await page.setViewportSize({width,height:1080});await page.waitForTimeout(100);
    assert.equal(await page.getByRole('separator',{name:'调整文件队列宽度'}).isVisible(),false);
    assert.ok(await page.locator('.jasna-page').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await page.getByRole('button',{name:'采样步数说明',exact:true}).hover();await page.getByRole('tooltip').waitFor();
    const helpBox=await page.getByRole('tooltip').boundingBox();assert.ok(helpBox.x>=0 && helpBox.x+helpBox.width<=width);
    await page.keyboard.press('Escape');
    if(process.env.JASNA_TEST_SCREENSHOT)await page.screenshot({path:process.env.JASNA_TEST_SCREENSHOT.replace(/\.png$/,'-'+width+'.png')});
  }
  assert.deepEqual(await page.evaluate(()=>window.notices.filter(notice=>notice.kind==='error')),[]);assert.deepEqual(errors,[]);
  console.log('Jasna v4 checks passed: 71 field placements and descriptions; independent image/LTX seeds and typed dispatch; mixed queue, results and session restore; draggable/persistent keyboard splitter; transparent untitled common area; numeric drafts, blur limits, complete parameter help on hover/focus and dismissal without clicks; independent test/settings; light/dark and narrow layouts.');
}finally{await browser.close();}
