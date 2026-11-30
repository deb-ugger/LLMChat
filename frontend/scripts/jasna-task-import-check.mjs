import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const bundle=await build({stdin:{resolveDir:fileURLToPath(new URL('../src/',import.meta.url)),loader:'ts',
  contents:'export * from "./benchmark/jasnaTaskImport";export {readJasnaPresetFile} from "./jasnaPresets";'},bundle:true,write:false,format:'esm',platform:'node',plugins:[{name:'dataset-fixture',setup(b){
    b.onLoad({filter:/[\\/]imageSampleSet\.ts$/},()=>({contents:'export const loadAnnotatedSampleSet=async()=>{throw Error("Unexpected IPC")};',loader:'ts'}));
  }}]});
const {readJasnaSampleSelection,resolveJasnaTaskSamples,readJasnaPresetFile}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const plan=readFileSync(new URL('../../docs/presets/jasna-safe-anime-tests.json',import.meta.url),'utf8');
const selection=readJasnaSampleSelection(plan);
const presets=readJasnaPresetFile(JSON.parse(plan));assert.equal(presets.length,2);assert.ok(presets.every(preset=>preset.name.includes('二次元特写')));
assert.equal(selection.nameFilter,'anime-core-');assert.equal(selection.images,3);assert.equal(selection.regions,6);
const annotations=JSON.parse(readFileSync(selection.dataset.replace(/manifest\.json$/,'annotations.work.json'),'utf8')).samples;
const manifest=JSON.parse(readFileSync(selection.dataset,'utf8'));
const data={title:manifest.title,project:{root:selection.dataset.replace(/manifest\.json$/,'')},images:manifest.images.map(image=>({file:image.path,sourceHash:image.sha256,annotation:annotations[image.sha256]}))};
const selected=await resolveJasnaTaskSamples(selection,async()=>data);
assert.equal(selected.paths.length,3);assert.equal(selected.regions,6);assert.equal(new Set(selected.paths).size,3);
assert.ok(selected.paths.every(path=>path.includes('f19ebaa1-403e-559e-87cc-8483d39cf589/images/')));
const strengthPlan=readFileSync(new URL('../../docs/presets/jasna-anime-strength-tests.json',import.meta.url),'utf8');
const strengths=readJasnaPresetFile(JSON.parse(strengthPlan));assert.deepEqual(strengths.map(preset=>preset.options.strength),[.4,.5,.6]);
const strengthSelection=readJasnaSampleSelection(strengthPlan);assert.equal(strengthSelection.rounds,1);
assert.deepEqual((await resolveJasnaTaskSamples(strengthSelection,async()=>data)).paths,selected.paths);
const fixedOptions=options=>({...options,strength:undefined});
for(const preset of strengths){assert.deepEqual(fixedOptions(preset.options),fixedOptions(strengths[0].options));
  assert.equal(preset.options.steps,35);assert.equal(preset.options.seed,111);assert.equal(preset.options.preprocess.mode,'hybrid');
  assert.equal(preset.options.preprocess.minimumSize,512);assert.equal(preset.options.cli['--detection-score-threshold'],'0.25');}
await assert.rejects(resolveJasnaTaskSamples({...selection,images:13},async()=>data),/不一致/);
await assert.rejects(resolveJasnaTaskSamples({...selection,nameFilter:'not-present'},async()=>data),/没有匹配/);
assert.equal(readJasnaSampleSelection('{"presets":[]}'),undefined);
for(const patch of [{rounds:0},{rounds:101},{images:1.5},{regions:-1},{nameFilter:''},{dataset:'E:/wrong.json'}])
  assert.throws(()=>readJasnaSampleSelection(JSON.stringify({sampleSelection:{...selection,...patch}})),/无效/);
console.log('Jasna task import checks passed: anime close-up subset, exact image/mask counts and invalid selection rejection');
