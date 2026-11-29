import assert from "node:assert/strict";
import {build} from "esbuild";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";

const sourceRoot=fileURLToPath(new URL("../src",import.meta.url));
const {chromium}=createRequire(import.meta.url)(process.env.IMAGE_BROWSER_TEST_PLAYWRIGHT);
const browser=await chromium.launch({executablePath:process.env.IMAGE_BROWSER_TEST_EXECUTABLE,headless:true});
const errors=[];
async function openFixture(bundle,settings={}){
  const context=await browser.newContext({viewport:{width:1920,height:1080}});
  const css=bundle.outputFiles.find(file=>file.path.endsWith('.css'))?.text||'';
  const html='<style>'+css+'\n*{box-sizing:border-box}body{margin:0;background:var(--bg-app);color:var(--text)}#root{height:100vh}</style><div id="root"></div>';
  await context.route('http://localhost:14283/**',route=>route.fulfill({contentType:'text/html',body:html}));
  await context.route('**/api/**',route=>route.fulfill({contentType:'application/json',headers:{'access-control-allow-origin':'*'},body:'{}'}));
  const page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));await page.goto('http://localhost:14283/');
  await page.evaluate(settings=>{window.fixtureSettings=settings;localStorage.setItem('llmchat-game-benchmark-mosaic-step:fixture-game','jasna');},settings);
  const javascript=bundle.outputFiles.find(file=>file.path.endsWith('.js')).text;
  await page.addScriptTag({content:javascript});return {page,context,javascript};
}
try{
  const unit=await build({stdin:{resolveDir:sourceRoot,loader:'ts',contents:'import * as tasks from "./benchmark/jasnaBenchmark";window.tasks=tasks;'},bundle:true,write:false,platform:'browser',format:'iife',outfile:'fixture.js',plugins:[{name:'native-task',setup(b){
    b.onResolve({filter:/^@techstark\/opencv-js$/},()=>({path:"opencv",namespace:"opencv-fixture"}));
    b.onLoad({filter:/.*/,namespace:"opencv-fixture"},()=>({loader:"js",contents:"export default {};"}));
    b.onLoad({filter:/[\\/]localDocFile\.ts$/},()=>({loader:'ts',contents:'export async function readFileBytes(path){const bytes=window.files.get(path);if(!bytes)throw Error("missing "+path);return bytes;}' }));
    b.onLoad({filter:/[\\/]gameModelPerformance\.ts$/},()=>({loader:'ts',contents:'export const measureGameAsync=async(scope,kind,run)=>run();'}));
    b.onLoad({filter:/[\\/]jasna\.ts$/},()=>({loader:'ts',contents:`export const loadJasnaConfig=async()=>window.nativeConfig;export const cancelJasna=async id=>window.cancelled.push(id);
      export async function processJasnaBatch(config,options,jobs,promptId,onItem,progress){window.calls.push({config,options,jobs,promptId});if(window.failNative)throw Error('native failed');const items=[];
      for(const [index,job]of jobs.entries()){onItem({id:job.id,running:true});const paths=Array.from({length:Number(options.cli?.['--sd15-variants']??1)},(_,i)=>config.outputDirectory+'/'+index+'-'+i+'.png');const result=window.failSecond&&index===1?{error:'bad image'}:{path:paths[0],paths,log:'done'};items.push({id:job.id,...result});onItem({id:job.id,result});if(window.abortNative){window.controller.abort();break;}}return {items};}` }));
  }}]});
  let {page,context}=await openFixture(unit);
  const core=await page.evaluate(async()=>{
    const canvas=document.createElement('canvas');canvas.width=8;canvas.height=6;canvas.getContext('2d').fillRect(0,0,8,6);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png')),bytes=await blob.arrayBuffer(),hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))).map(v=>v.toString(16).padStart(2,'0')).join('');
    window.files=new Map([['E:/set/images/'+hash+'.png',bytes],['E:/extra.png',bytes]]);window.calls=[];window.cancelled=[];
    const image={id:hash,file:'dataset.png',name:'dataset.png',sourceHash:hash,width:8,height:6,selected:true,regions:[]};
    const dataset={images:[image],project:{root:'E:/set/'},read:async()=>blob};
    const input=await window.tasks.prepareJasnaBenchmarkInputs(dataset,['E:/set/images/'+hash+'.png','E:/extra.png'],0);
    const limited=await window.tasks.prepareJasnaBenchmarkInputs(dataset,['E:/extra.png'],1);
    let changed=false;window.files.set('E:/extra.png',new Uint8Array([1,2]).buffer);try{await input.read(input.images[1],new AbortController().signal);}catch(error){changed=error.message.includes('内容已更换');}window.files.set('E:/extra.png',bytes);
    window.nativeConfig={executable:'E:/Jasna/jasna.exe',python:'D:/python.exe',stateDirectory:'E:/state',outputDirectory:'E:/user-output'};
    const config={id:'one',label:'A',jasna:{options:{steps:30,strength:.5,seed:111,model:'basicvsrpp',secondary:'none',sameAsInput:true,cli:{'--sd15-variants':'2','--sd15-seed':'7','--working-directory':'D:/shared'}}}};
    const outcomes=[];window.controller=new AbortController();const run=window.tasks.runJasnaBenchmark(input,'queue-one',window.controller.signal,()=>{});
    const first=await run(config,{},'scope',(id,result)=>outcomes.push({id,...result}),'run-one');
    await run({...config,jasna:{options:{...config.jasna.options,seed:222}}},{},'scope',()=>{},'run-two');
    window.failSecond=true;const failures=await run(config,{},'scope',()=>{},'run-three');window.failSecond=false;
    window.abortNative=true;window.controller=new AbortController();const partial=[];let aborted=false;try{await window.tasks.runJasnaBenchmark(input,'queue-one',window.controller.signal,()=>{})(config,{},'scope',(id,row)=>partial.push(row),'run-four');}catch(error){aborted=error.name==='AbortError';}
    const standalone=window.tasks.createStandaloneJasnaBenchmark(()=>{});
    return {count:input.images.length,limited:limited.images.length,changed,first,failures,outcomes,calls:window.calls,unchanged:config.jasna.options,aborted,partial:partial.length,cancelled:window.cancelled.length,standalone:{scope:standalone.scope,part:standalone.initialPart,selected:standalone.getWorkload().selected.length},pixels:Array.from(new Uint8Array(bytes))};
  });
  assert.equal(core.count,2);assert.equal(core.limited,1);assert.ok(core.changed);assert.equal(core.first.translated,2);assert.equal(core.first.failed,0);
  assert.equal(core.outcomes[0].outputs.length,2);assert.equal(core.calls[0].options.sameAsInput,false);assert.equal(core.calls[0].options.cli['--working-directory'],undefined);
  assert.equal(core.calls[0].options.cli['--sd15-seed'],undefined);assert.equal(core.calls[0].options.seed,111,'the edited task seed overrides stale CLI seed values');
  assert.equal(core.unchanged.sameAsInput,true);assert.equal(core.unchanged.cli['--working-directory'],'D:/shared');
  assert.notEqual(core.calls[0].config.stateDirectory,core.calls[1].config.stateDirectory);assert.match(core.calls[0].config.outputDirectory,/test-tasks\/queue-one\/run-one\/results$/);
  assert.equal(core.calls[1].options.seed,222);assert.equal(core.failures.failed,1);assert.ok(core.aborted);assert.equal(core.partial,1);assert.equal(core.cancelled,1);assert.equal(core.standalone.selected,0);await context.close();

  const entry=`import React,{useEffect}from'react';import{createRoot}from'react-dom/client';import{GameTextBenchmarkHost,openGameTextBenchmark}from'./components/GameTextBenchmarkDialog';
    import{isJasnaSchemeWindow,useJasnaSchemeHost}from'./jasnaSchemeConfiguration';import{JasnaSchemeConfigurationWindow}from'./components/JasnaSchemeConfigurationWindow';import{defaultJasnaOptions}from'./jasna';import{benchmarkRunner}from'./benchmark/benchmarkRunner';import{readGameBenchmarkHistory}from'./gameTextBenchmark';import{readImageBenchmarkDetails}from'./benchmark/imageBenchmarkHistory';window.readTaskDetails=readImageBenchmarkDetails;window.getTaskSnapshot=benchmarkRunner.snapshot;window.startTaskQueue=()=>benchmarkRunner.startQueue();window.readTaskHistory=readGameBenchmarkHistory;import'./styles.css';import'./unityOffline.css';
    window.enqueued=[];window.defaultSaved=false;window.fileChoices=window.fixtureSettings?.fileChoices||['E:/extra.png'];window.nativeBatches=[];window.notices=[];window.addEventListener('llmchat:notice',e=>window.notices.push(e.detail));
    window.nativeInvoke=async(cmd,args)=>{if(cmd==='read_file_bytes')return new Uint8Array(window.fixtureSettings.pixels).buffer;if(cmd==='run_style_redraw'&&args.profile?.operation==='models')return {directory:'E:/models',models:[{name:'SD 1.5',installed:true,missing:[]}],detectionModels:[]};if(cmd==='run_style_redraw'&&args.profile?.operation==='batch'){const p=args.profile;window.nativeBatches.push(p);const items=[];for(const job of p.jobs){args.progress.onmessage('JASNA_ITEM '+JSON.stringify({id:job.id,running:true}));const result={path:p.outputDirectory+'/'+job.id+'.png',paths:[p.outputDirectory+'/'+job.id+'.png'],log:'done'};items.push({id:job.id,...result});args.progress.onmessage('JASNA_ITEM '+JSON.stringify({id:job.id,result}));}return {items};}if(cmd==='run_style_redraw')return {softwareDirectory:'E:/software',environments:{jasna:{executable:'E:/Jasna/jasna.exe',python:'D:/python.exe'}}};if(cmd==='file_stat')return [100,1];return null;};
    function DefaultHost(){useJasnaSchemeHost({load:async()=>({options:{...defaultJasnaOptions,seed:999},config:{executable:'E:/wrong.exe',python:'D:/wrong.exe',outputDirectory:'E:/wrong'}}),save:()=>window.defaultSaved=true});return null;}
    const current={source:'ja',target:'zh-CN',modelIds:{text:'',dialogue:'',names:''},prompts:{},wrap:'keep',includeContext:true,skipTarget:true};
    function App(){useEffect(()=>{openGameTextBenchmark(window.fixtureSettings?.standalone?undefined:{scope:'fixture-game',current,models:[],mosaicRoot:'fixture-game',initialPart:'mosaic',getWorkload:()=>({entries:[],selected:[]}),onMessage:()=>{}});},[]);return <><GameTextBenchmarkHost/><DefaultHost/></>;}
    createRoot(document.getElementById('root')).render(isJasnaSchemeWindow?<JasnaSchemeConfigurationWindow/>:<App/>);`;
  let realQueue=false;
  const uiOptions={stdin:{resolveDir:sourceRoot,loader:'tsx',contents:entry},bundle:true,write:false,platform:'browser',format:'iife',outfile:'fixture.js',define:{'import.meta.env.DEV':'false','import.meta.env.VITE_API_BASE':'""'},logOverride:{'empty-import-meta':'silent'},plugins:[{name:'task-ui',setup(b){
    b.onResolve({filter:/^@techstark\/opencv-js$/},()=>({path:"opencv",namespace:"opencv-fixture"}));
    b.onLoad({filter:/.*/,namespace:"opencv-fixture"},()=>({loader:"js",contents:"export default {};"}));
    b.onResolve({filter:/^@tauri-apps\/api\/core$/},()=>({path:'core',namespace:'task-ui'}));
    b.onResolve({filter:/^@tauri-apps\/plugin-dialog$/},()=>({path:'dialog',namespace:'task-ui'}));
    b.onLoad({filter:/.*/,namespace:'task-ui'},args=>({loader:'js',contents:args.path==='core'?'export class Channel{};export const isTauri=()=>false;export const invoke=(...args)=>window.nativeInvoke(...args);':'export const open=async()=>window.fileChoices;export const save=async()=>null;'}));
    for(const [file,name]of [['JasnaPage','JasnaPage'],['SchemeTestPage','SchemeTestPage'],['TrainingDatasetsPage','TrainingDatasetsPage'],['BuildSpeedTest','BuildSpeedTest']])b.onLoad({filter:new RegExp('[\\\\/]'+file+'\\.tsx$')},()=>({loader:'tsx',contents:'export function '+name+'(){return null;}'}));
    b.onLoad({filter:/[\\/]WindowControls\.tsx$/},()=>({loader:'tsx',contents:'export function AuxiliaryWindowChrome({title,children}){return <div><header>{title}</header>{children}</div>;}export const positionWindowPopover=()=>{};'}));
    b.onLoad({filter:/[\\/]appClose\.ts$/},()=>({loader:'ts',contents:'export const registerAppCloseGuard=async()=>()=>{};'}));
    b.onLoad({filter:/[\\/]benchmark[\\/]trainingDatasets\.ts$/},()=>({loader:'ts',contents:"export const datasetParts={other:'其他'};export const readDatasetCatalog=()=>[{path:'fixture-dataset',title:'测试集',count:2}];export const writeTrainingDatasetFile=async()=>{};"}));
    b.onLoad({filter:/[\\/]gameTextBenchmark\.ts$/},()=>realQueue?undefined:({loader:'ts',contents:"export const benchmarkRoles=['text','dialogue','names'];export const groupBenchmarkTasks=()=>[];export const readGameBenchmarkHistory=async()=>[];export const readGameFormalHistory=async()=>[];export const inspectBenchmarkSample=async()=>({selected:0,text:0,dialogue:0,retained:0});"}));
    b.onLoad({filter:/[\\/]benchmark[\\/]benchmarkRunner\.ts$/},()=>realQueue?undefined:({loader:'ts',contents:`export const emptyBenchmarkSnapshot={version:0,jobs:[],running:false,stopping:false,formalBusy:false,formalJobs:[],historyRevision:0};export const benchmarkRunner={subscribe:()=>()=>{},snapshot:()=>emptyBenchmarkSnapshot,bindProject:()=>{},releaseTask:()=>{},enqueue:async(input,request)=>{window.enqueued.push(request);return 'job';}};export const benchmarkSampleCounts=()=>({});export const isMosaicBenchmarkStep=step=>['mosaicScreen','mosaicRefine','mosaicRedraw'].includes(step);export const benchmarkTargetLabel=step=>step==='jasna'?'Jasna':step;export const formalBlockingReason=()=>'';export const canEditBenchmarkTask=()=>true;export const benchmarkBlockingReason=()=>undefined,isBenchmarkRunning=()=>false,resumeBenchmarkJob=async()=>{},useBenchmarkProgress=()=>undefined,useBenchmarkRunning=()=>false,usePausedBenchmarkProgress=()=>undefined;` }));
  }}]};
  const ui=await build(uiOptions);
  let opened=await openFixture(ui);page=opened.page;context=opened.context;const javascript=opened.javascript;
  await page.getByRole('tab',{name:'测试任务',exact:true}).waitFor();assert.equal(await page.getByRole('tab',{name:'游戏翻译',exact:true}).count(),0);
  const steps=page.getByRole('combobox',{name:'步骤',exact:true});assert.deepEqual(await steps.locator('option').evaluateAll(nodes=>nodes.map(n=>n.value)),['mosaicScreen','mosaicRefine','mosaicRedraw','jasna']);
  await steps.selectOption('jasna');await page.getByRole('combobox',{name:'数据集',exact:true}).selectOption('fixture-dataset');
  assert.equal(await page.getByRole('combobox',{name:'原文语言',exact:true}).count(),0,'Jasna tasks hide unrelated translation settings');
  await page.getByRole('button',{name:'添加图片',exact:true}).click();await page.getByText('extra.png',{exact:true}).waitFor();
  async function configWindow(){const ready=page.waitForEvent('popup');await page.getByRole('button',{name:'配置 Jasna',exact:true}).click();const child=await ready;child.on('pageerror',error=>errors.push(error.message));await child.waitForLoadState();await child.addScriptTag({content:javascript});await child.getByRole('textbox',{name:'种子',exact:true}).waitFor();return child;}
  const first=await configWindow();assert.equal(await first.getByRole('textbox',{name:'种子',exact:true}).inputValue(),'0');
  await page.getByRole('button',{name:'添加任务',exact:true}).click();const second=await configWindow();
  await first.getByRole('textbox',{name:'种子',exact:true}).fill('111');await first.getByRole('textbox',{name:'种子',exact:true}).press('Tab');await first.getByRole('button',{name:'保存配置',exact:true}).click();
  await second.getByRole('textbox',{name:'种子',exact:true}).fill('222');await second.getByRole('textbox',{name:'种子',exact:true}).press('Tab');
  await second.getByRole('slider',{name:'变体数量',exact:true}).evaluate(input=>{input.value='2';input.dispatchEvent(new Event('input',{bubbles:true}));});await second.getByRole('slider',{name:'变体数量',exact:true}).press('Tab');
  await second.getByRole('button',{name:'保存配置',exact:true}).click();
  await page.getByText(/种子 222/).waitFor();assert.equal(await page.evaluate(()=>window.defaultSaved),false,'task configuration never modifies the scheme-test host');
  await page.getByRole('spinbutton',{name:'循环轮次',exact:true}).fill('2');await page.getByRole('button',{name:'加入队列',exact:true}).click();
  const queued=await page.evaluate(()=>window.enqueued[0]);assert.equal(queued.step,'jasna');assert.equal(queued.rounds,2);assert.equal(queued.sampleSetPath,'fixture-dataset');assert.deepEqual(queued.imagePaths,['E:/extra.png']);assert.deepEqual(queued.configs.map(c=>c.jasna.options.seed),[111,222]);
  assert.equal(queued.configs[1].jasna.options.cli['--sd15-variants'],'2','task configuration supports multiple variants without changing scheme-test restrictions');
  if(process.env.JASNA_TASK_VISUAL)console.log('IMAGE:'+(await page.screenshot({type:'jpeg',quality:45})).toString('base64'));
  await first.close();await second.close();await context.close();
  ({page,context}=await openFixture(ui,{standalone:true}));await page.getByRole('button',{name:'配置 Jasna',exact:true}).waitFor();assert.equal(await page.getByRole('combobox',{name:'步骤',exact:true}).inputValue(),'jasna');
  await page.getByRole('button',{name:'添加图片',exact:true}).click();await page.getByRole('button',{name:'加入队列',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.enqueued[0].scope),'jasna-test-tasks');assert.deepEqual(errors,[]);await context.close();
  realQueue=true;
  const queuedUi=await build(uiOptions);
  ({page,context}=await openFixture(queuedUi,{standalone:true,fileChoices:['E:/first.png','E:/second.png'],pixels:core.pixels}));
  await page.getByRole('button',{name:'添加图片',exact:true}).click();await page.getByRole('button',{name:'添加任务',exact:true}).click();
  await page.getByRole('spinbutton',{name:'循环轮次',exact:true}).fill('2');
  await page.locator('.game-benchmark-config-list li').first().getByRole('button').click();
  await page.getByRole('button',{name:'加入队列',exact:true}).click();
  const draftWindow=await configWindow();await draftWindow.getByRole('textbox',{name:'种子',exact:true}).fill('111');await draftWindow.getByRole('textbox',{name:'种子',exact:true}).press('Tab');
  await page.getByRole('button',{name:'显示',exact:true}).click();const taskWindow=await configWindow();
  assert.notEqual(new URL(draftWindow.url()).searchParams.get('jasna-scope'),new URL(taskWindow.url()).searchParams.get('jasna-scope'),'draft and queued task editors have separate configuration windows');
  assert.equal(await taskWindow.getByRole('textbox',{name:'种子',exact:true}).inputValue(),'0');
  await taskWindow.getByRole('textbox',{name:'种子',exact:true}).fill('222');await taskWindow.getByRole('textbox',{name:'种子',exact:true}).press('Tab');await taskWindow.getByRole('button',{name:'保存配置',exact:true}).click();
  await page.locator('.game-benchmark-show-section').getByRole('button',{name:'保存',exact:true}).click();await page.getByRole('button',{name:'退出显示',exact:true}).click();
  await draftWindow.getByRole('button',{name:'保存配置',exact:true}).click();await draftWindow.close();await taskWindow.close();
  await page.evaluate(()=>window.startTaskQueue());
  await page.waitForFunction(()=>window.nativeBatches.length===4&&!window.getTaskSnapshot().running,undefined,{timeout:10000}).catch(async error=>{console.error(JSON.stringify(await page.evaluate(()=>({snapshot:window.getTaskSnapshot(),notices:window.notices.filter(item=>item.kind==='error'),batches:window.nativeBatches.length})),null,2));throw error;});
  assert.deepEqual(await page.evaluate(()=>window.nativeBatches.map(batch=>batch.seed)),[222,0,222,0],'editing the draft never changes a queued task snapshot');
  assert.equal(await page.evaluate(()=>window.nativeBatches.length),4,'real task runner executes both configurations in both rounds');
  assert.ok(await page.evaluate(()=>window.nativeBatches.every(batch=>batch.jobs.length===2)));
  const archived=await page.evaluate(async()=> (await window.readTaskHistory()).filter(run=>run.performance.step==='jasna'));
  assert.equal(archived.length,4);assert.ok(archived.every(run=>run.status==='完成'&&run.translated===2&&run.failed===0&&run.performance.benchmark.imageDetails));
  const artifacts=await page.evaluate(run=>window.readTaskDetails(run.performance.benchmark.queueId,run.performance.taskId),archived[0]);
  assert.equal(artifacts.samples.length,2);assert.ok(Object.values(artifacts.results).every(row=>row.outputs.length===1&&row.outputs[0].includes('/test-tasks/')),'per-image generated artifacts remain accessible through archived details');
  assert.equal(new Set(archived.map(run=>run.performance.benchmark.batchIndex)).size,4,'each round/configuration has its own archive slot');
  assert.equal(await page.evaluate(()=>new Set(window.nativeBatches.map(batch=>batch.stateDirectory)).size),4);
  const record=page.locator('.game-benchmark-record-task').filter({hasText:'Jasna'}).first();
  await record.locator(':scope > summary').click();
  const archivedRun=record.locator('.game-benchmark-record-runs > details').first();
  await archivedRun.locator(':scope > summary').click();
  await archivedRun.getByRole('button',{name:/结果 1$/}).first().click();
  await page.getByRole('dialog').locator('img').first().waitFor({state:'visible'});
  assert.deepEqual(errors,[]);await context.close();
  console.log('Jasna task checks passed: dataset/manual inputs, immutable snapshots, private per-run output directories, variants, failures/cancellation, task UI naming and steps, isolated multi-window configuration, queue payloads, and standalone task creation.');
}finally{await browser.close();}
