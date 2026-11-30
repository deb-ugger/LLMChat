import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const bundle=await build({stdin:{resolveDir:fileURLToPath(new URL('../src/',import.meta.url)),loader:'ts',contents:'export * from "./jasnaPresets";export {readJasnaTaskConfigs} from "./benchmark/benchmarkTaskPlan";'},bundle:true,write:false,platform:'node',format:'esm'});
const api=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const writes=[];
globalThis.localStorage={setItem:(key,value)=>writes.push({key,value})};
const file=JSON.parse(readFileSync(new URL('../../docs/presets/jasna-image-tests-v1.json',import.meta.url),'utf8'));
const empty={selected:'default',presets:[]};
const current={source:'ja',target:'zh-CN',modelIds:{text:'old-model',dialogue:'',names:''},prompts:{},wrap:'keep',includeContext:true,skipTarget:true};
const taskConfigs=api.readJasnaTaskConfigs(JSON.stringify(file),current);
assert.equal(taskConfigs.length,7);assert.deepEqual(taskConfigs.map(config=>config.label),file.presets.map(preset=>preset.name));
assert.equal(writes.length,0,'loading task configurations must not write saved Jasna presets');
assert.ok(taskConfigs.every(config=>config.models.text.id===''&&config.jasna.options.seed===111));
assert.equal(current.modelIds.text,'old-model');assert.equal('modelIds' in taskConfigs[0],false);
const imported=api.importJasnaPresets(file,empty);
assert.equal(imported.added,7);assert.equal(imported.skipped,0);assert.equal(writes.length,1);
assert.deepEqual(empty,{selected:'default',presets:[]});assert.equal(imported.store.selected,'default');
assert.equal(new Set(imported.store.presets.map(preset=>preset.id)).size,7);
for(const preset of imported.store.presets){assert.equal(preset.options.seed,111);assert.equal(preset.options.steps,35);assert.equal(preset.options.strength,.6);assert.equal(preset.options.cli['--sd15-variants'],'1');}
assert.deepEqual(imported.store.presets.map(preset=>preset.options.preprocess.mode),['none','none','none','regions','regions','regions','tiles']);
assert.equal(imported.store.presets[4].options.preprocess.minimumSize,512);assert.equal(imported.store.presets[5].options.preprocess.minimumSize,768);
assert.equal(imported.store.presets[6].options.preprocess.overlap,128);
const selected={...imported.store,selected:imported.store.presets[2].id};
const again=api.importJasnaPresets(file,selected);
assert.equal(again.added,0);assert.equal(again.skipped,7);assert.equal(writes.length,1);assert.equal(again.store.selected,selected.selected);
const changed=structuredClone(file);changed.presets[0].options.steps=40;
const conflict=api.importJasnaPresets(changed,selected);
assert.equal(conflict.added,1);assert.equal(conflict.skipped,6);assert.equal(conflict.store.presets.at(-1).name,file.presets[0].name+'（导入 2）');assert.equal(conflict.store.presets[0].options.steps,35);
assert.equal(api.importJasnaPresets(changed,conflict.store).added,0);
const validWrites=writes.length;
for(const change of [options=>options.seed=4294967296,options=>options.seed=-1,options=>options.steps=4,options=>options.strength=.8,
  options=>options.cli['--detection-score-threshold']='1.1',options=>options.cli['--sd15-freeu']='true',
  options=>options.cli['--sd15-variants']='9',options=>options.cli['--bad-flag']=true,
  options=>options.preprocess={mode:'tiles',tileSize:512,overlap:300},options=>options.preprocess={mode:'regions',minimumSize:0},options=>options.preprocess={mode:'regions',smallRegionRetry:"true"},options=>options.preprocess={mode:'regions',gridRetry:"true"},options=>options.preprocess={mode:'regions',context:'bad'},options=>options.preprocess={mode:'regions',remosaicFallback:true,gridRetry:true}]){
  const invalid=structuredClone(file);change(invalid.presets.at(-1).options);
  assert.throws(()=>api.importJasnaPresets(invalid,empty),/第 7 个预设/);assert.equal(writes.length,validWrites,'no partial import');
}
assert.throws(()=>api.importJasnaPresets({...file,version:2},empty),/版本 1/);
assert.throws(()=>api.importJasnaPresets({format:file.format,version:1,presets:[]},empty));
const numericChoice=structuredClone(file);numericChoice.presets[0].options.cli['--ltx-overlap']='17';
// The stored CLI values are strings, including numeric dropdown choices.
assert.doesNotThrow(()=>api.importJasnaPresets(numericChoice,empty));
const remosaic=structuredClone(file);remosaic.presets[0].options.preprocess={mode:'remosaic',mosaicBlockSize:8,mosaicRetryExpansion:16};
const importedMosaic=api.importJasnaPresets(remosaic,empty);assert.equal(importedMosaic.store.presets[0].options.preprocess.mode,'remosaic');
remosaic.presets[0].options.preprocess.mosaicBlockSize=129;assert.throws(()=>api.importJasnaPresets(remosaic,empty),/预处理参数无效/);
console.log('Jasna preset import checks passed: seven image/preprocessing presets, bounds, atomic validation, conflict rename, repeat import and preserved selection.');
