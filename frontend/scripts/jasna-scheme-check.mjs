import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const bundle=await build({stdin:{resolveDir:fileURLToPath(new URL('../src/',import.meta.url)),loader:'ts',contents:'export * from "./benchmark/schemeTests";'},bundle:true,write:false,platform:'node',format:'esm',
  plugins:[{name:'scheme-contract',setup(builder){
    builder.onLoad({filter:/[\\/]gameMosaic\.ts$/},()=>({loader:'ts',contents:'export const mosaicDefaultSteps={};export const mosaicModelChoices=[];export const redrawMosaic=async()=>{};export const cancelMosaicRedraw=async()=>{throw Error("unexpected ComfyUI cancellation")};'}));
    builder.onLoad({filter:/[\\/]jasna\.ts$/},()=>({loader:'ts',contents:'export const cancelJasna=async id=>globalThis.jasnaCancellation=id;'}));
  }}]});
let invocation;
globalThis.window={__TAURI_INTERNALS__:{transformCallback:()=>1,invoke:async(command,args)=>{invocation={command,args};return {image:'AQID'};}}};
const adapter=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'));
assert.ok(adapter.externalSchemes.some(choice=>choice.id==='jasna'));
const input={engine:'jasna',source:new Blob([new Uint8Array([1,2])]),boxes:[[2,3,8,9]],seed:111,promptId:'fixture',signal:new AbortController().signal,progress:()=>{},
  jasna:{config:{executable:'E:/Jasna/jasna.exe',python:'D:/python.exe',outputDirectory:'E:/output'},options:{steps:30,strength:.5,seed:7,model:'ltx',secondary:'none',cli:{'--sd15-freeu':false,'--sd15-seed':'7'}}}};
const result=await adapter.runScheme(input);
assert.equal(invocation.command,'run_style_redraw');assert.equal(invocation.args.profile.operation,'scheme-image');assert.equal(invocation.args.profile.seed,111);
assert.equal(invocation.args.profile.cli['--sd15-seed'],'111');assert.equal(invocation.args.profile.steps,30);assert.equal(invocation.args.profile.strength,.5);assert.equal(invocation.args.profile.cli['--sd15-freeu'],false);
assert.deepEqual(invocation.args.regions,[{box:[2,3,8,9]}]);assert.equal(invocation.args.directory,'E:/Jasna/');assert.equal(result.blob.type,'image/png');
await adapter.cancelScheme('fixture','jasna');assert.equal(globalThis.jasnaCancellation,'fixture');
await assert.rejects(()=>adapter.runScheme({...input,jasna:undefined}),/官方程序/);
console.log('Jasna scheme adapter checks passed: registry, official program routing, shared test seed, image parameters, mask data and cancellation.');
