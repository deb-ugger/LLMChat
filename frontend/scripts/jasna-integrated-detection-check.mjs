import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
const bundle=await build({stdin:{resolveDir:fileURLToPath(new URL('../src/',import.meta.url)),loader:'ts',contents:'export {readJasnaPresetFile,jasnaOptionsSignature} from "./jasnaPresets";'},bundle:true,write:false,platform:'node',format:'esm'});
const api=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const file=JSON.parse(readFileSync(new URL('../../docs/presets/jasna-auto-query-live.json',import.meta.url),'utf8'));
const presets=api.readJasnaPresetFile(file);assert.equal(presets.length,2);
assert.deepEqual(presets.map(p=>p.options.detectionMode),['detect','detect']);
assert.deepEqual(presets.map(p=>p.options.queryRefine),[false,true]);
assert.notEqual(api.jasnaOptionsSignature(presets[0].options),api.jasnaOptionsSignature(presets[1].options));
for(const patch of [{detectionMode:'unknown'},{queryRefine:'true'}]){
  const invalid=structuredClone(file);Object.assign(invalid.presets[0].options,patch);assert.throws(()=>api.readJasnaPresetFile(invalid));
}
const rust=readFileSync(new URL('../src-tauri/src/style_redraw.rs',import.meta.url),'utf8');
const workers=readFileSync(new URL('../src-tauri/src/worker_bundle.rs',import.meta.url),'utf8');
const publish=readFileSync(new URL('../../scripts/prepare-workers.ps1',import.meta.url),'utf8');
for(const path of ['jasna-auto-detect.py','jasna-detect-eval.py','jasna-query-refine.py','jasna-trt-parity.py']){
  assert.ok(workers.includes('scripts/'+path));
  assert.ok(publish.includes('scripts/'+path));
}
assert.ok(rust.includes('--jasna-detection-test'));assert.ok(workers.includes('"jasnaDetectionSources"'));
const panel=readFileSync(new URL('../src/components/JasnaConfigurationPanel.tsx',import.meta.url),'utf8');
assert.ok(panel.includes('蒙版优先：仅检测'));assert.ok(panel.includes('蒙版优先：检测并修复'));assert.ok(panel.includes('小查询256补检'));
const maskFile=JSON.parse(readFileSync(new URL('../../docs/presets/jasna-mask-guided.json',import.meta.url),'utf8'));
assert.deepEqual(api.readJasnaPresetFile(maskFile).map(p=>p.options.detectionMode),['mask-detect','mask-repair']);
for(const value of [0,129,'']){const invalid=structuredClone(maskFile);invalid.presets[0].options.preprocess.mosaicRetryExpansion=value;assert.throws(()=>api.readJasnaPresetFile(invalid));}
const bridge=readFileSync(new URL('../src/benchmark/schemeTestSession.ts',import.meta.url),'utf8');assert.match(bridge,/detected\?:\s*MosaicBox\[\]/);
console.log('Integrated detection options, preset round-trip, source bundling, CLI and mask bridge checks passed.');
