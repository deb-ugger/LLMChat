import assert from "node:assert/strict";
import { build, transform } from "esbuild";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
Error.stackTraceLimit = 0;
globalThis.localStorage = { getItem:()=>null };
const bundle=await build({stdin:{contents:`export * from './gameTextScenes'; export {createGameTranslationContext,gameDialogueReuseKey,isGameDialogue} from './gameTranslationContext'; export * as display from './gameDisplayText'; export {gameTextProblem} from './gameTextProject'; export {translateUnitySession} from './unityTranslationSession'; export {reviewGameText,gameTextReviewPrompt} from './gameTextReview'; export {outstandingGameSemanticIssues} from './gameTextSemantics'; export {mergeGameGlossary} from './gameProjectGlossary'; export {gameSystemMessageContext} from './gameTextParameters'; export {createBenchmarkTextArchive} from './benchmark/benchmarkTextArchive';`,resolveDir:fileURLToPath(new URL("../src",import.meta.url)),loader:"ts"},bundle:true,write:false,platform:"browser",format:"esm",define:{"import.meta.env.VITE_API_BASE":'""'}});
const scenes=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].text).toString("base64"));
const source="大丈夫？", row={id:"1",source,translation:"没事吧？",error:"",selected:true,translationTarget:"zh-CN",dialoguePositions:[{page:0,line:1},{page:1,line:1}]};
const project={entries:[row],dialoguePages:[{file:"Map001.json",event:1,page:0,commands:[1,3],lines:["受傷した人",source]}, {file:"CommonEvents.json",event:5,page:0,commands:[0,2],lines:["準備が終わった",source]}]};
const plan=scenes.createGameScenePlan(project,[row],"zh-CN");
const multilingual = structuredClone(project);
multilingual.sceneTranslations.push({ ...multilingual.sceneTranslations[0], target: "en", translation: "Ready?" });
const multiPlan = scenes.createGameScenePlan(multilingual, multilingual.entries, "zh-CN");
multiPlan.takeChanges();
const snapshot = multilingual.sceneTranslations;
multiPlan.entries[0].translation = "可以开始吗？";
multiPlan.checkpoint([multiPlan.entries[0]]);
assert.equal(multiPlan.takeChanges().length, 1);
assert.equal(snapshot[0].translation, "没事吧？");
assert.equal(multilingual.sceneTranslations[0].translation, "可以开始吗？");
assert.equal(multilingual.sceneTranslations[2].translation, "Ready?");
const latest = multilingual.sceneTranslations;
multiPlan.checkpoint([]);
assert.equal(multilingual.sceneTranslations, latest);
const languageSwitch = structuredClone(project);
Object.assign(languageSwitch.entries[0], {
  layoutDraft: "旧排版", layoutDraftTarget: "zh-CN", rejectedTranslation: { text: "旧候选", target: "zh-CN" },
});
const switched = scenes.createGameScenePlan(languageSwitch, languageSwitch.entries, "en");
assert.ok(switched.entries.every(entry => !entry.translation && !entry.layoutDraft && !entry.rejectedTranslation && entry.translationTarget === "en"));
assert.ok(switched.takeChanges().every(scene => !scene.translation && scene.target === "en"));
assert.deepEqual(languageSwitch.sceneTranslations.filter(s => s.target === "zh-CN"), project.sceneTranslations);
const firstEnglish = { ...languageSwitch.sceneTranslations.find(s=>s.target === "en"), translation:"Are you alright?", contextKnown:true };
firstEnglish.semanticReview = { translation:firstEnglish.translation,target:"en",state:"checked",reason:"人工确认当前译文",issues:[] };
const edited = scenes.editGameScene(structuredClone(project), firstEnglish);
assert.deepEqual(edited.sceneTranslations.filter(s=>s.target === "en").map(s=>s.translation), ["Are you alright?",""]);
assert.throws(()=>scenes.editGameScene(edited,{...firstEnglish,command:999}), /场景位置/);
const disabled = structuredClone(edited);
scenes.createGameScenePlan(disabled,disabled.entries,"en",false);
assert.deepEqual(disabled.sceneTranslations,project.sceneTranslations);
const partialEdit = structuredClone(edited);
partialEdit.sceneTranslations.pop();
assert.equal(scenes.editGameScene(partialEdit,firstEnglish).sceneTranslations.at(-1).translation,"");
const secondEnglish = { ...languageSwitch.sceneTranslations.at(-1), translation:"Ready?", contextKnown:true };
const changed = scenes.editGameScene(partialEdit,secondEnglish);
assert.deepEqual(changed.sceneTranslations.filter(s=>s.target==="en").map(s=>s.translation), ["Are you alright?","Ready?"]);
const restarting = scenes.createGameScenePlan(edited, edited.entries, "en");
restarting.takeChanges();
const checkpointed = [];
const controller = new AbortController();
let queue;
await assert.rejects(scenes.translateUnitySession(restarting.entries,new Map(),{
  signal:controller.signal, targetLanguage:"en", key:scenes.gameDialogueReuseKey, validate:scenes.gameTextProblem,
  onQueue:value=>{queue=value;},
  translate:async (_text,entry)=>{assert.equal(entry.id,restarting.entries[1].id); controller.abort(); return "Late response";},
  persist:async entries=>{restarting.checkpoint(entries); checkpointed.push(...restarting.takeChanges());},
}),{name:"AbortError"});
assert.equal(queue,null);
assert.deepEqual(checkpointed,[]);
const recoveredProject = JSON.parse(JSON.stringify(edited));
const recoveredPlan = scenes.createGameScenePlan(recoveredProject,recoveredProject.entries,"en");
recoveredPlan.takeChanges();
const stale = { ...recoveredPlan.entries[1] };
const requested = [];
await scenes.translateUnitySession(recoveredPlan.entries,new Map(),{
  signal:new AbortController().signal, targetLanguage:"en", key:scenes.gameDialogueReuseKey, validate:scenes.gameTextProblem,
  translate:async (_text,entry)=>{requested.push(entry.id);return secondEnglish.translation;},
  persist:async entries=>{recoveredPlan.checkpoint(entries);checkpointed.push(...recoveredPlan.takeChanges());},
});
assert.deepEqual(requested,[recoveredPlan.entries[1].id]);
assert.deepEqual(checkpointed.map(s=>[s.file,s.translation]),[[secondEnglish.file,"Ready?"]]);
recoveredPlan.checkpoint([stale]);
assert.equal(recoveredPlan.takeChanges()[0].translation,"Ready?");
assert.deepEqual(recoveredPlan.entries[0].semanticReview,firstEnglish.semanticReview);
const recheck = await scenes.reviewGameText(recoveredPlan.entries,{target:"en",terms:[],recheckReviewed:true,
  signal:new AbortController().signal, request:async()=>assert.fail("人工定稿不应重审"),validate:scenes.gameTextProblem,persist:async()=>{}});
assert.equal(recheck.total,0);
const pendingReview = {...recoveredPlan.entries[1],sceneContextPending:true};
const reviewAbort = new AbortController();
let reviewedSnapshot;
await assert.rejects(scenes.reviewGameText([pendingReview], {target:"en", terms:[], signal:reviewAbort.signal,
  request:async()=>[{id:0,verdict:"keep",reason:"第二处场景是准备确认"}],validate:scenes.gameTextProblem,
  persist:async entries=>{reviewedSnapshot=structuredClone(entries); reviewAbort.abort();},
  progress:done=>assert.equal(done,0,"取消时不再发布已完成进度"),
}), {name:"AbortError"});
assert.equal(reviewedSnapshot[0].semanticReview.state,"checked");
const lateDraft = {id:"draft",source:"上行\n下行",translation:"",error:""};
const abortDraft = new AbortController();
await assert.rejects(scenes.translateUnitySession([lateDraft],new Map(),{
  signal:abortDraft.signal, targetLanguage:"en",retainDraft:true,persistDraftBeforeFormat:true,
  translate:async()=>{abortDraft.abort();return "late\ndraft";},format:async()=>assert.fail("不排版迟到响应"),
  validate:()=>"",persist:async()=>assert.fail("不保存迟到草稿"),
}),{name:"AbortError"});
assert.equal(lateDraft.layoutDraft,undefined);
console.log("PASS target isolation, manual scene review, cancellation, late draft and delta recovery");
assert.equal(plan.entries.length,2); assert.equal(project.sceneTranslations.length,2); assert.ok(project.sceneTranslations.every(value=>!value.contextKnown),"materialize unresolved scene scopes before first request/checkpoint");
const partial=structuredClone(project);
partial.entries[0].error="1 处场景译文失败：控制符缺失";
partial.sceneTranslations=[{...partial.sceneTranslations[0],error:"控制符缺失"}];
const partialPlan=scenes.createGameScenePlan(partial,partial.entries,"zh-CN");
assert.deepEqual(partialPlan.entries.map(e=>e.error),["控制符缺失",""]);
assert.equal(partial.entries[0].error,"1 处场景译文失败：控制符缺失");
assert.notEqual(scenes.gameDialogueReuseKey(plan.entries[0]),scenes.gameDialogueReuseKey(plan.entries[1]));
const context=scenes.createGameTranslationContext(plan.entries,true,project.dialoguePages);
assert.ok(context(plan.entries[0]).some(value=>value.source.includes("受傷")));assert.ok(!context(plan.entries[0]).some(value=>value.source.includes("準備")));
Object.assign(plan.entries[0],{translation:"伤得重吗？",sceneContextPending:false});plan.merge([plan.entries[0]]);
assert.equal(project.sceneTranslations.find(value=>value.file==="Map001.json").translation,"伤得重吗？");assert.equal(project.sceneTranslations.find(value=>value.file==="CommonEvents.json").contextKnown,false);
const resumed=scenes.createGameScenePlan(project,[row],"zh-CN");assert.equal(resumed.entries[0].translation,"伤得重吗？");assert.equal(resumed.entries[0].sceneContextPending,false);assert.equal(resumed.entries[1].sceneContextPending,true);
Object.assign(resumed.entries[1],{translation:"准备好了吗？",sceneContextPending:false});resumed.merge([resumed.entries[1]]);resumed.finish();
assert.deepEqual(new Set(project.sceneTranslations.map(value=>value.translation)),new Set(["伤得重吗？","准备好了吗？"]));
const wrong={...project,dialoguePages:[{...project.dialoguePages[0],lines:["受傷", "別の原文"]},project.dialoguePages[1]]};assert.throws(()=>scenes.createGameScenePlan(wrong,[row],"zh-CN"),/不一致/);
scenes.createGameScenePlan(project,[row],"zh-CN",false);assert.equal(project.sceneTranslations.length,0);
console.log("PASS scene scopes, independent context/reuse keys, pending-safe checkpoint initialization, partial resume and per-position translations");

const rejectedProject = structuredClone(project);
rejectedProject.sceneTranslations = [];
const rejectedPlan = scenes.createGameScenePlan(rejectedProject, rejectedProject.entries, "zh-CN");
const rejectedResult = { text: "遗漏参数的译文", target: "zh-CN" };
rejectedPlan.merge([{ ...rejectedPlan.entries[1], error: "参数缺失", rejectedTranslation: rejectedResult }]);
const storedScenes = JSON.parse(JSON.stringify(rejectedProject.sceneTranslations));
assert.equal(storedScenes.filter(value => value.rejectedTranslation).length, 1);
assert.deepEqual(storedScenes.find(value => value.file === "CommonEvents.json").rejectedTranslation, rejectedResult);
assert.equal(rejectedProject.entries[0].rejectedTranslation, undefined, "an individual scene candidate is not attached to the shared parent");
const reopened = scenes.createGameScenePlan({ ...rejectedProject, sceneTranslations: storedScenes }, rejectedProject.entries, "zh-CN");
assert.deepEqual(reopened.entries[1].rejectedTranslation, rejectedResult);
assert.equal(reopened.entries[0].rejectedTranslation, undefined);
console.log("PASS rejected scene candidates survive checkpoint serialization and stay attached to their own scene");

const moduleCode=await readFile(new URL('../src/gameTextBenchmark.ts',import.meta.url),'utf8');
const code=(await transform(moduleCode.slice(moduleCode.indexOf('async function runSample('),moduleCode.indexOf('export type BenchmarkStepRunner')),{loader:'ts',target:'es2022'})).code;
let primary=0,reviewed=0;
const runtime={...scenes,...scenes.display,measureGameWork:(_scope,_metric,work)=>work(),rememberBenchmarkExecution(){},loadLocalModelProfiles:()=>({}),benchmarkRoles:['text','dialogue','names'],buildUnityTranslateOptions:(_settings,_provider,_src,_target,model)=>({model}),gameTaskPrompt:()=>"复核",prepareGameTerms:async()=>({terms:new Map(),issues:new Map()}),gameTermProblem:()=>'',prepareUnityTranslationRequest:text=>text,gameTranslationRetry:context=>({context}),canDisableOllamaNameThinking:()=>false,localTextRequestGroup:()=>undefined,
 translateGameWithOllama:async(_input,_init,config)=>{primary++;assert.ok(config.context.some(value=>value.source.includes('当前场景')));return{ok:true,translation:'没事吧？'};},requestGameModelJson:async(_settings,_model,prompt)=>{reviewed++;const data=JSON.parse(prompt.slice(prompt.indexOf('\n')+1));return data.entries.map(value=>({id:value.id,verdict:'keep',reason:'场景含义对应'}));}};
const runSample=new Function('runtime','with(runtime){'+code+';return runSample;}')(runtime);
const benchmarkConfig={models:{text:{id:'fixture',lanes:1},dialogue:{id:'',lanes:1},names:{id:'',lanes:1}},source:'ja',target:'zh-CN',wrap:'keep',prompts:{},skipTarget:true,includeContext:true};
const archive=scenes.createBenchmarkTextArchive([{id:'scene',entryId:'1',source:'大丈夫ですか？'}]);
const benchmark=await runSample(benchmarkConfig,{entries:[{...row,source:'大丈夫ですか？'}],dialoguePages:project.dialoguePages.map(page=>({...page,lines:page.lines.map(line=>line===row.source?'大丈夫ですか？':line)})),selectedIds:new Set(['1'])},{},'fixture',new AbortController().signal,()=>{},()=>{},archive);
assert.equal(benchmark.failed,0);assert.equal(benchmark.translated,1);assert.equal(benchmark.textTiming.bodyPassed,1);assert.equal(primary,2);assert.equal(reviewed,1);console.log('PASS actual benchmark runner uses per-scene requests/review while counting the original selected sample once');
const termArchive=scenes.createBenchmarkTextArchive([{id:'term',entryId:'2',source:'回復薬'}]);
const termBenchmark=await runSample({...benchmarkConfig,glossary:[{src:'回復薬',dst:'恢复药',target:'zh-CN'}]},
  {entries:[{id:'2',source:'回復薬',translation:'',error:'',selected:true}],selectedIds:new Set(['2'])},
  {},'fixture',new AbortController().signal,()=>{},()=>{},termArchive);
assert.equal(termBenchmark.translated,1);assert.equal(termArchive.results(false)[0].finalTranslation,'恢复药');
assert.equal(primary,2);assert.equal(reviewed,1);
console.log('PASS exact project glossary entries in the translation benchmark resolve without a model request');

const blockedWorkload = { entries: [{ ...row, source: '大丈夫ですか？' }, { ...row, id: 'bad', source: '別の説明', dialoguePositions: undefined }],
  dialoguePages: project.dialoguePages.map(page => ({ ...page, lines: page.lines.map(line => line === row.source ? '大丈夫ですか？' : line) })),
  selectedIds: new Set(['1', 'bad']) };
const previousTranslate = runtime.translateGameWithOllama;
runtime.translateGameWithOllama = async (input, init, config) => input === '別の説明'
  ? { ok: false, error: '测试初译失败' } : previousTranslate(input, init, config);
const blockedArchive = scenes.createBenchmarkTextArchive(blockedWorkload.entries.map(entry => ({ id: entry.id, entryId: entry.id, source: entry.source })));
const blocked = await runSample(benchmarkConfig, blockedWorkload, {}, 'fixture', new AbortController().signal, () => {}, () => {}, blockedArchive);
assert.equal(blocked.failed, 1);
assert.ok(blocked.textTiming.reviewMs >= 0);
assert.equal(reviewed, 2, 'valid scenes still receive review when an unrelated row fails');
const [validArchive, failedArchive] = blockedArchive.results(false);
assert.ok(validArchive.variants.every(scene=>scene.attempts.some(attempt=>attempt.stage==="review")));
assert.equal(failedArchive.status,"failed");
assert.ok(failedArchive.variants.every(scene=>scene.attempts.every(attempt=>attempt.stage!=="review")));
console.log('PASS benchmark reviews valid scenes independently of body failures');
