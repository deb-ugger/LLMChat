import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const bundle=await build({stdin:{resolveDir:fileURLToPath(new URL('../src/',import.meta.url)),loader:'ts',
  contents:'export * from "./benchmark/jasnaTaskImport";export {readJasnaPresetFile} from "./jasnaPresets";'},bundle:true,write:false,format:'esm',platform:'node',plugins:[{name:'dataset-fixture',setup(b){
    b.onLoad({filter:/[\\/]imageSampleSet\.ts$/},()=>({contents:'export const loadAnnotatedSampleSet=async()=>{throw Error("Unexpected IPC")};',loader:'ts'}));
  }}]});
const {readJasnaSampleSelection,resolveJasnaTaskSamples,readJasnaPresetFile}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const plan=readFileSync(new URL('../../docs/presets/jasna-reference-girls-detection-tests.json',import.meta.url),'utf8');
const selection=readJasnaSampleSelection(plan);
const presets=readJasnaPresetFile(JSON.parse(plan));assert.equal(presets.length,3);assert.ok(presets.every(preset=>preset.name.includes('AI娘参考图')));
assert.deepEqual(presets.map(preset=>preset.options.cli['--detection-model']),['lada-yolo-v4','rfdetr-v6','rfdetr-v6-large']);
assert.equal(selection.nameFilter,'ref-detect-');assert.equal(selection.images,16);assert.equal(selection.regions,16);
const annotations=JSON.parse(readFileSync(selection.dataset.replace(/manifest\.json$/,'annotations.work.json'),'utf8')).samples;
const manifest=JSON.parse(readFileSync(selection.dataset,'utf8'));
const data={title:manifest.title,project:{root:selection.dataset.replace(/manifest\.json$/,'')},images:manifest.images.map(image=>({file:image.path,sourceHash:image.sha256,annotation:annotations[image.sha256]}))};
const selected=await resolveJasnaTaskSamples(selection,async()=>data);
assert.equal(selected.paths.length,16);assert.equal(selected.regions,16);assert.equal(new Set(selected.paths).size,16);
assert.ok(selected.paths.every(path=>path.includes('f19ebaa1-403e-559e-87cc-8483d39cf589/images/')));
assert.equal(selection.rounds,1);
const detailPlan=readFileSync(new URL('../../docs/presets/jasna-deepseek-detail-validation.json',import.meta.url),'utf8');
const detailPresets=readJasnaPresetFile(JSON.parse(detailPlan));assert.equal(detailPresets.length,3);
const detailSelection=readJasnaSampleSelection(detailPlan);assert.equal(detailSelection.images,4);assert.equal(detailSelection.regions,6);
const detailSamples=await resolveJasnaTaskSamples(detailSelection,async()=>data);assert.equal(detailSamples.paths.length,4);assert.equal(detailSamples.regions,6);
assert.deepEqual(detailPresets.map(preset=>preset.options.cli['--detection-model']),['lada-yolo-v4','rfdetr-v6','rfdetr-v6']);
assert.equal(detailPresets[1].options.preprocess.minimumSize,512);assert.equal(detailPresets[2].options.preprocess.minimumSize,256);
assert.deepEqual({...detailPresets[1].options,preprocess:{...detailPresets[1].options.preprocess,minimumSize:256}},detailPresets[2].options);
await assert.rejects(resolveJasnaTaskSamples({...selection,images:13},async()=>data),/不一致/);
await assert.rejects(resolveJasnaTaskSamples({...selection,nameFilter:'not-present'},async()=>data),/没有匹配/);
assert.equal(readJasnaSampleSelection('{"presets":[]}'),undefined);
for(const patch of [{rounds:0},{rounds:101},{images:1.5},{regions:-1},{nameFilter:''},{dataset:'E:/wrong.json'}])
  assert.throws(()=>readJasnaSampleSelection(JSON.stringify({sampleSelection:{...selection,...patch}})),/无效/);
console.log('Jasna task import checks passed: exact reference-character subset, 16 images/regions and invalid selection rejection');

const retryPlan=readFileSync(new URL('../../docs/presets/jasna-small-region-retry-validation.json',import.meta.url),'utf8');
const retryPresets=readJasnaPresetFile(JSON.parse(retryPlan));assert.equal(retryPresets.length,2);
const retrySelection=readJasnaSampleSelection(retryPlan);const retrySamples=await resolveJasnaTaskSamples(retrySelection,async()=>data);
assert.equal(retrySamples.paths.length,16);assert.equal(retrySamples.regions,16);assert.equal(retrySelection.rounds,1);
assert.deepEqual({...retryPresets[0].options,preprocess:{...retryPresets[0].options.preprocess,smallRegionRetry:true}},retryPresets[1].options);
assert.equal(retryPresets[0].options.preprocess.minimumSize,512);assert.equal(retryPresets[0].options.preprocess.smallRegionRetry,false);

const gridPlan=readFileSync(new URL('../../docs/presets/jasna-grid-retry-validation.json',import.meta.url),'utf8');
const gridPresets=readJasnaPresetFile(JSON.parse(gridPlan));assert.equal(gridPresets.length,2);
const gridSelection=readJasnaSampleSelection(gridPlan);const gridSamples=await resolveJasnaTaskSamples(gridSelection,async()=>data);
assert.equal(gridSamples.paths.length,16);assert.equal(gridSamples.regions,16);assert.equal(gridSelection.rounds,1);
assert.ok(gridPresets.every(p=>p.options.preprocess.smallRegionRetry===true));
assert.deepEqual({...gridPresets[0].options,preprocess:{...gridPresets[0].options.preprocess,gridRetry:true}},gridPresets[1].options);

const combinedPlan=readFileSync(new URL('../../docs/presets/jasna-grid-remosaic-validation.json',import.meta.url),'utf8');
const combinedPresets=readJasnaPresetFile(JSON.parse(combinedPlan));assert.equal(combinedPresets.length,3);
const combinedSelection=readJasnaSampleSelection(combinedPlan);
const combinedSamples=await resolveJasnaTaskSamples(combinedSelection,async()=>data);
assert.equal(combinedSamples.paths.length,8);assert.equal(combinedSamples.regions,16);assert.equal(combinedSelection.rounds,1);
const combinedIds=new Set(combinedSamples.paths.map(path=>path.split('/').at(-1).slice(0,-4)));
assert.equal(data.images.filter(image=>combinedIds.has(image.sourceHash)).length,8);
assert.ok(data.images.filter(image=>combinedIds.has(image.sourceHash)).every(image=>image.annotation.mosaic.boxes.length>0),'Every remosaic input must have a real mask; clean controls are not assigned invented masks');
assert.deepEqual(combinedPresets.slice(0,2).map(p=>p.options),gridPresets.map(p=>p.options));
assert.deepEqual(combinedPresets[2].options,{...combinedPresets[0].options,preprocess:{mode:'remosaic',mosaicBlockSize:8,mosaicRetryExpansion:16}});
console.log('Combined Jasna validation plan: three comparable configurations, eight genuinely annotated inputs, sixteen regions, one round');

const fixedPlan=readFileSync(new URL('../../docs/presets/jasna-fixed-context-remosaic-validation.json',import.meta.url),'utf8');
const fixedPresets=readJasnaPresetFile(JSON.parse(fixedPlan));assert.equal(fixedPresets.length,4);
const fixedSelection=readJasnaSampleSelection(fixedPlan);const fixedSamples=await resolveJasnaTaskSamples(fixedSelection,async()=>data);
assert.equal(fixedSamples.paths.length,8);assert.equal(fixedSamples.regions,16);assert.equal(fixedSelection.rounds,1);
assert.deepEqual(fixedSamples.paths,combinedSamples.paths);
assert.deepEqual(fixedPresets[2].options,{...fixedPresets[1].options,preprocess:{...fixedPresets[1].options.preprocess,mode:'remosaic',mosaicBlockSize:8,mosaicRetryExpansion:0}});
assert.deepEqual(fixedPresets[3].options,{...fixedPresets[2].options,preprocess:{...fixedPresets[2].options.preprocess,mosaicRetryExpansion:16}});
assert.ok(fixedPresets.slice(1).every(p=>p.options.preprocess.context==='grid'&&p.options.preprocess.feather===32));
assert.ok(fixedPresets.every(p=>p.options.steps===5&&p.options.strength===.4&&p.options.seed===111&&p.options.cli['--detection-model']==='rfdetr-v6'&&p.options.cli['--detection-score-threshold']==='0.25'));
console.log('Fixed-context plan: four configurations, eight masked inputs; input pixelation and retry isolated');
