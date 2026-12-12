import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";

function load(name, imports) {
  const path = new URL("../src/components/unity-offline/" + name + ".ts", import.meta.url);
  const js = transformSync(readFileSync(path,"utf8"), {loader:"ts",format:"cjs",target:"es2022"}).code;
  const module = {exports:{}};
  new Function("module","exports","require",js)(module,module.exports,key=>imports[key] ?? {});
  return module.exports;
}

// Keep local hook state across renders, without a DOM or model service.
const values = [];
let index = 0;
const react = {
  useRef: value => values[index++] ??= {current:value},
  useMemo: select => select(), useEffect: () => {},
  useState(initial) {
    const key = index++;
    if (!(key in values)) values[key] = initial;
    return [values[key], next => {values[key] = typeof next === "function" ? next(values[key]) : next;}];
  },
};
const {useTextResults} = load("useTextResults", {
  react,
  "../../gameDisplayText":{gameTextNeedsNoTranslation:()=>false},
  "../../unityOffline":{unityTranslationError:(_source,value)=>value ? "" : "缺少译文"},
  "../../unityTranslationQuality":{unityTranslationQuality:source=>source === "第 4 行"?["疑似漏译"]:[]},
  "../GameTextFilterMenu":{defaultGameTextFilters:{limit:""},matchesGameTextFilters:(filters,_selected,_done,_failed,quality)=>!filters.quality || quality,
    limitGameText:(rows,limit)=>limit?rows.slice(0,Number(limit)):rows},
});
const entries = Array.from({length:83},(_,i)=>({id:String(i),source:"第 "+i+" 行",selected:true,translation:i===2?"旧译":"",error:""}));
const input = {project:{entries,folder:"demo"},source:"ja",target:"zh-CN",onlySourceLanguage:true,
  importPreview:null,importIssues:[],scope:{ids:new Set(entries.slice(0,82).map(row=>row.id))},translationQueue:{current:null},busy:"",hasTextDraft:false};
const render=()=>{index=0;return useTextResults(input);};
assert.equal(render().rows.length,40);
render().setPage(2);
assert.equal(render().rows.length,2);
render().onSearch("旧译");
assert.equal(render().visiblePage,0);
assert.equal(render().filtered.length,1);
input.hasTextDraft=true;
input.project.entries=entries.map(row=>row.id==="2"?{...row,translation:"新译"}:row);
assert.equal(render().filtered[0].translation,"新译");
render().toggleQuality();
assert.deepEqual(render().rows.map(row=>row.id),["4"]);
render().locateTranslationFailure("82");
assert.equal(render().visiblePage,2);
assert.equal(render().rowJump.id,"82");
assert.equal(render().locateAcrossLanguages,true);

const noop=()=>{};
const {usePauseResume}=load("usePauseResume",{
  react:{useRef:current=>({current})},
  "../../benchmark/benchmarkRunner":{isBenchmarkRunning:()=>false},
  "../../unityWorkflow":{UNITY_STEPS:["scan","translate","generate","apply"]},
  "../../unityOffline":{UnityPaused:class extends Error{}},
  "../../unityTranslationJobs":{UnityTranslationStopped:class extends Error{}},
});
const checkpointRef={current:null}, applied=[];
const ports={project:{folder:"demo"},patch:{folder:"bundle"},checkpointRef,latest:{current:null},
  taskWrites:{current:Promise.resolve()},followProgress:{current:true},scanOptions:{includeCode:false},
  projectCheckpoint:()=>({source:"ja",target:"zh-CN",imageOcrBudget:"adaptive",projectFolder:"demo",llmModel:"first"}),
  remember:value=>{checkpointRef.current=structuredClone(value);},
  setActiveStep:noop,setBusy:noop,setMessage:noop,logAction:noop,applyPatch:async patch=>{applied.push(patch.folder);},
  importPreviewRef:{current:null},imageEditorWork:{current:null},running:{current:null},setPreparingRescan:noop,
  operation:async(_label,task)=>task()};
const workflow=usePauseResume(()=>ports);
await workflow.startWorkflow({startStep:4});
assert.deepEqual(applied,["bundle"]);
assert.equal(checkpointRef.current.imageOcrBudgetSnapshot,"adaptive");
assert.equal(checkpointRef.current.progress.state,"done");
ports.projectCheckpoint=()=>({llmModel:"other",projectFolder:"demo"});
ports.applyPatch=async()=>workflow.abort.current.abort();
await workflow.runWorkflow({startStep:4,resume:true});
assert.equal(checkpointRef.current.llmModel,"first");
assert.equal(checkpointRef.current.progress.state,"stopped");
assert.equal(workflow.abort.current,null);
console.log("PASS Unity text result paging, editing, quality and language filters, workspace checkpoint and cancellation");
