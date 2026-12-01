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
for(const path of ['jasna-auto-detect.py','jasna-detect-eval.py','jasna-query-refine.py','jasna-trt-parity.py'])assert.ok(rust.includes(`include_str!("../../../scripts/${path}")`));
assert.ok(rust.includes('--jasna-detection-test'));assert.ok(rust.includes('"jasnaDetectionSources"'));
const panel=readFileSync(new URL('../src/components/JasnaConfigurationPanel.tsx',import.meta.url),'utf8');
assert.ok(panel.includes('仅检测（标框预览）'));assert.ok(panel.includes('整图修复后补检'));assert.ok(panel.includes('小查询256补检'));
const bridge=readFileSync(new URL('../src/benchmark/schemeTests.ts',import.meta.url),'utf8');assert.ok(bridge.includes('detected?:MosaicBox[]'));
console.log('Integrated detection options, preset round-trip, source bundling, CLI and mask bridge checks passed.');
