import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { build } from "esbuild";
import ts from "typescript";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const workbench = await readFile(new URL("../src/components/GameImageWorkbench.tsx", import.meta.url), "utf8");
const sequence = await readFile(new URL("../src/components/GameFlowSequence.tsx", import.meta.url), "utf8");
assert.ok(!sequence.includes("编辑本步参数") && !sequence.includes("hideConfigurationShortcut"));
assert.match(workbench, /\.map\(flow => \(\{\s*\.\.\.flow,\s*groupedParameters: true/);
const factoryStart = workbench.indexOf("  const imageProcessingSettings =");
const factoryEnd = workbench.indexOf("  const operationContent=", factoryStart);
const formStart = workbench.indexOf('<div className="unity-translation-settings game-flow-parameter-layout game-image-parameters">');
const formEnd = workbench.indexOf("</div></GameFlowSequence>", formStart) + "</div>".length;
assert.ok(factoryStart > 0 && factoryEnd > factoryStart && formStart > 0 && formEnd > formStart);
const screening = ts.createSourceFile("screening.ts", await readFile(new URL("../src/gameImageScreening.ts", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
let localModels;
function visit(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(screening) === "LOCAL_REFINE_MODELS") localModels = node.initializer.getText(screening);
  ts.forEachChild(node, visit);
}
visit(screening);
assert.ok(localModels);
const fixture = await build({
  stdin: { resolveDir: src, loader: "tsx", contents: `
    import React,{useState} from 'react'; import {createRoot} from 'react-dom/client';
    import {GameFlowCard,GameFlowParameterGroup,GameFlowNumberChip} from './components/GameFlowCard';
    import {GameConcurrencyDraft} from './components/GameFlowSequence';
    import {GameModelSelect,GameProcessingTabs,GameProcessingMethod} from './components/GameTranslationTabs';
    import {GamePromptContext} from './gamePrompts';
    import {UnityDescriptionSelect} from './components/UnityDescriptionSelect';
    import {OCR_MODE_OPTIONS} from './ocr/modes';
    import './styles/foundation.css';import './styles/unity.css';import './unityOffline.css';import './styles/controls.css';
    const LOCAL_REFINE_MODELS=${localModels};
    function Fixture(){
      const [view,setView]=useState({step:'filter',llm:false,width:680,locked:false});window.setFixture=patch=>setView(v=>({...v,...patch}));
      const model='qwen3-vl:8b-instruct',models=[model,'qwen3.5:latest'];
      const [drafts,setStageModels]=useState({confidence:'50',refineConfidence:'50'});
      const stageModels={...drafts,[view.step]:view.llm?model:undefined};
      const configured=view.step,configLocked=view.locked,busy=false;
      const configurationLockedFor=()=>configLocked;
      const [strategy,setStrategy]=useState('full'),[mode,setMode]=useState('manga'),[concurrency,setConcurrency]=useState(4);
      const confidence=50,refineConcurrency=2,refineOcr=LOCAL_REFINE_MODELS[1],refineThresholdHint='用于判断文字存在概率';
      const refineMethod=view.llm?'llm':'local',refineModel=model,reviewModel='qwen3.5:latest';
      const setReviewModel=()=>{};
      ${workbench.slice(factoryStart, factoryEnd)}
      return <div className="unity-offline unity-step-panel" style={{width:view.width,maxWidth:'100%',display:'block'}}>
        <GamePromptContext.Provider value={{scope:'fixture',selection:{},select(){}}}>
        <GameConcurrencyDraft.Provider value={{value:()=>1,update(){},filter:()=>({excluded:[],local:true,online:true}),updateFilter(){}}}>
        <GameFlowCard title={{filter:'筛选图片',refine:'复筛图片',recognize:'识字与定位',review:'复核与重译',render:'生成译图'}[configured]}
          state="done" label="已完成" groupedParameters elapsed="00:00:41"
          disclosure={{expanded:true,toggle(){}}} onConfigure={()=>{}}
          saveConfiguration={{run(){},cancel(){},disabled:configLocked}}
          configuration={${workbench.slice(formStart, formEnd)}}/>
        </GameConcurrencyDraft.Provider></GamePromptContext.Provider>
      </div>;
    }
    createRoot(document.getElementById('root')).render(<Fixture/>);
  ` }, jsx: "automatic", bundle: true, write: false, platform: "browser", format: "iife", outfile: "fixture.js",
  external: ["fs", "path"],
  define: { "import.meta.env.VITE_API_BASE": '""', "import.meta.env.DEV": "false", "import.meta.url": '"http://fixture.invalid/"' },
  plugins: [{ name: "isolate-execution", setup(builder) {
    builder.onLoad({ filter: /components[\\/]GameFlowSequence\.tsx$/ }, () => ({
      contents: "import {createContext} from 'react';export const GameConcurrencyDraft=createContext(null);", loader: "tsx",
    }));
  } }],
});
const { chromium } = createRequire(import.meta.url)(process.env.GAME_FLOW_TEST_PLAYWRIGHT);
const browser = await chromium.launch({ executablePath: process.env.GAME_FLOW_TEST_EXECUTABLE, headless: true });
const output = process.env.GAME_IMAGE_PARAMETER_SCREENSHOTS;
if (output) await mkdir(output, { recursive: true });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 1000 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setContent('<style>' + fixture.outputFiles.find(f => f.path.endsWith('.css')).text + 'body{margin:16px}</style><div id="root"></div>');
  await page.evaluate(() => { const values=new Map();Object.defineProperty(window,'localStorage',{value:{getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,String(v))}}); });
  await page.addScriptTag({ content: fixture.outputFiles.find(f => f.path.endsWith('.js')).text });
  await page.waitForFunction(() => window.setFixture);
  for (const width of [360, 680]) for (const step of ['filter','refine','recognize','review','render']) for (const llm of [false,true]) {
    if ((step==='review' || step==='render') && !llm) continue;
    await page.evaluate(view=>window.setFixture(view),{width,step,llm});
    await page.waitForTimeout(50);
    const geometry=await page.locator('article').evaluate(card=>{
      const visible=e=>e.checkVisibility();
      const prompts=[...card.querySelectorAll('.game-model-prompt-row')].filter(visible).map(row=>{
        const model=row.querySelector('.game-model-filter .searchable-select'),prompt=row.querySelector(':scope > label .searchable-select');
        return model&&prompt?Math.abs(model.getBoundingClientRect().left-prompt.getBoundingClientRect().left):0;
      });
      const labels=[...card.querySelectorAll('.game-image-parameters label')].filter(e=>visible(e)&&!e.querySelector('input[type=checkbox]'));
      const controls=labels.map(e=>e.querySelector(':scope > select,:scope > input,:scope > .unity-description-select,:scope > .searchable-select')).filter(e=>e&&visible(e));
      return {overflow:card.scrollWidth-card.clientWidth,prompts,controls:controls.map(e=>e.getBoundingClientRect().left),actions:card.querySelector('[data-parameter-group=actions]').getBoundingClientRect().bottom,
        overflowing:[...card.querySelectorAll('*')].filter(e=>visible(e)&&e.getBoundingClientRect().right>card.getBoundingClientRect().right+1).slice(0,8).map(e=>({tag:e.tagName,cls:e.className,width:e.getBoundingClientRect().width,min:getComputedStyle(e).minWidth}))};
    });
    assert.ok(geometry.overflow<=1,`overflow ${step}/${llm}/${width}: ${JSON.stringify(geometry)}`);
    assert.ok(geometry.prompts.every(delta=>delta<1),`model/prompt alignment ${step}/${llm}/${width}`);
    if (geometry.controls.length>1) assert.ok(Math.max(...geometry.controls)-Math.min(...geometry.controls)<1,`field alignment ${step}/${llm}/${width}`);
    assert.equal(await page.getByRole('button',{name:'编辑本步参数',exact:true}).count(),0);
    if(output && width===680) await page.locator('article').screenshot({path:output+'/'+step+'-'+(llm?'model':'local')+'.png'});
  }
  assert.deepEqual(errors,[]);
  console.log('PASS actual image parameter forms: local/model modes, model/prompt and numeric alignment, 360/680px, no runtime errors');
} finally { await browser.close(); }
