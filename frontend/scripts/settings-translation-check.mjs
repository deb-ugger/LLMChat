import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";

const read = name => readFileSync(new URL("../src/components/" + name, import.meta.url), "utf8");
const compile = (source,loader="tsx") => transformSync(source,{loader,jsx:"automatic",format:"cjs",target:"es2022"}).code;
const noop=()=>{};
const jsx=(type,props)=>({type,props});
const requests=[], saved=[], edits=[];
const modules={
  react:{useMemo:f=>f(),useEffect:noop,useState:v=>[typeof v==="function"?v():v,noop],useRef:current=>({current})},
  "react/jsx-runtime":{jsx,jsxs:jsx},
  "../../settingsTestSession":{readCardTestResults:()=>({}),readSectionTestResults:()=>({})},
  "../../api":{api:{translate:async (_text,_init,options)=>{requests.push(options);return {translation:"ok"};}}},
  "../../translateEngines":{getEngineInfo:()=>({supportsChunk:true}),sortedClassicEngines:()=>[{id:"bing",label:"Bing"}]},
  "../../modelPresets":{resolveFeatureLlm:(_settings,model)=>({model,apiUrl:"http://fixture.invalid",apiKey:""})},
  "../SettingsModelSelectors":{StatusSelect:"engine",FeatureModelSelect:"model"},
  "../../textTranslate":{parseJsonArray:JSON.parse,stringifyRules:JSON.stringify},
};
function load(name) {
  const module={exports:{}};
  new Function("module","exports","require",compile(read("settings/"+name)))(module,module.exports,id=>modules[id]??{});
  return module.exports;
}
function nodes(root) {
  if (Array.isArray(root)) return root.flatMap(nodes);
  if (!root?.props) return [];
  return [root,...nodes(root.props.children)];
}
const form={translateProvider:"llm",ocrTranslateProvider:"llm",textTranslateProvider:"llm",translateModel:"books",
  ocrTranslateModel:"images",textTranslateModel:"documents",translateSource:"en",ocrTranslateSource:"ko",textTranslateSource:"ja",
  translateTarget:"zh-CN",ocrTranslateTarget:"zh-TW",textTranslateTarget:"en",textTranslatePrompt:"fixture prompt",
  textGlossary:"[]",textPreReplace:"[]",textPostReplace:"[]"};
const env={form,litClassicProvider:"bing",ocrClassicProvider:"bing",textClassicProvider:"bing",
  setLitClassicProvider:noop,setOcrClassicProvider:noop,setTextClassicProvider:noop};
const view=read("SettingsView.tsx");
const configSource=view.slice(view.indexOf("  const channels ="),view.indexOf("  const tests = useConnectionTests("));
const configs=new Function(...Object.keys(env),compile(configSource)+";return channels;")(...Object.values(env));
globalThis.window={setTimeout,clearTimeout};
const tests=load("useConnectionTests.ts").useConnectionTests({form,configs,setForm:noop,onSave:value=>saved.push(value),
  vendorsWithCurrent:()=>({}),profilesWithCurrent:()=>({})});
const {TranslationSettings}=load("TranslationSettings.tsx");
for (const [feature,prefix] of [["lit","translate"],["ocr","ocrTranslate"],["text","textTranslate"]]) {
  const channel=configs[feature];
  const tree=nodes(TranslationSettings({form,channel,feature,tests,engineStatus:()=>({}),commitForm:next=>edits.push(next)}));
  tree.find(node=>node.type==="engine").props.onChange("bing");
  assert.deepEqual(edits.pop(),{...form,[prefix+"Provider"]:"bing"});
  tree.find(node=>node.type==="model").props.onChange("replacement");
  assert.deepEqual(edits.pop(),{...form,[prefix+"Model"]:"replacement"});
  await Promise.all([tests.runTest(feature),tests.runTest(feature)]);
  assert.equal(saved.pop()[prefix+"Provider"],"bing");
  assert.equal(requests.pop().source,form[prefix+"Source"]);
  await tests.runTest(feature+"Llm");
  const probe=requests.pop();
  assert.equal(probe.model,form[prefix+"Model"]);
  assert.equal(probe.target,form[prefix+"Target"]);
  assert.equal(probe.feature,"settings_test");
  assert.equal(saved.pop()[prefix+"Provider"],"llm");
}
assert.equal(requests.length,0,"same feature test cannot start twice");
const {TextRules}=load("TranslationRules.tsx");
const ruleNodes=nodes(TextRules({form,commitForm:(next,save)=>edits.push({next,save})}));
ruleNodes.find(node=>node.props.title==="译前替换").props.onChange([{src:"a",dst:"b"}]);
assert.equal(edits[0].save,true);
assert.equal(edits[0].next.textPreReplace,'[{"src":"a","dst":"b"}]');
assert.equal(edits[0].next.textPostReplace,"[]");
console.log("PASS translation tabs preserve per-feature models, engines, test attribution and replacement edits");
