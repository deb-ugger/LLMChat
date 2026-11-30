import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
const bundled=await build({stdin:{resolveDir:fileURLToPath(new URL('../src/',import.meta.url)),loader:'ts',contents:'export * from "./benchmark/jasnaImageComparisons";export {jasnaRepairSummary} from "./jasna";export {validateJasnaPreprocess,jasnaEffectivePreprocess} from "./jasnaPreprocess";export * from "./components/jasnaComparisonLayout";'},bundle:true,write:false,platform:'node',format:'esm'});
const {buildJasnaImageComparisons,jasnaComparisonLayout,jasnaRepairSummary,validateJasnaPreprocess,jasnaEffectivePreprocess}=await import('data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].text).toString('base64'));
const image=id=>({id,file:id+'.png',sourceHash:'hash-'+id,width:800,height:600,category:'测试',checked:true});
const run=(id,slot,round=1)=>({round,label:id,status:'完成',performance:{taskId:id,benchmark:{batchIndex:slot}}});
const a={run:run('A',0),details:{samples:[image('one'),image('two')],results:{0:{inputPath:'E:/one.png',outputs:['A-one.png'],seed:111},1:{inputPath:'E:/two.png',outputs:['A-two.png'],seed:111}}}};
const b={run:run('B',1),details:{samples:[image('two'),image('one')],results:{0:{outputs:['B-two.png'],seed:222},1:{outputs:['B-one-1.png','B-one-2.png'],seed:222}}}};
const c={run:run('C',2),error:'归档无法读取'};
const before=JSON.stringify([a,b,c]);
const result=buildJasnaImageComparisons([b,c,a]);
assert.deepEqual(result.map(item=>item.sample.id),['one','two']);assert.equal(result[0].source,'E:/one.png');
assert.deepEqual(result[0].results.map(item=>item.path),['A-one.png','B-one-1.png','B-one-2.png',undefined]);
assert.deepEqual(result[0].results.map(item=>item.seed),[111,222,223,undefined]);assert.equal(result[0].results.at(-1).error,'归档无法读取');
assert.deepEqual(result[1].results.map(item=>item.path),['A-two.png','B-two.png',undefined]);
assert.equal(JSON.stringify([a,b,c]),before,'grouping does not change archived records');
const later={...a,run:run('A-next',3,2)};
assert.deepEqual(buildJasnaImageComparisons([later,b,a])[0].results.map(item=>item.run.label),['A','B','B','A-next']);
const failed={run:run('failed',3),details:{samples:[image('one')],results:{0:{status:'失败',reason:'推理失败'}}}};
assert.equal(buildJasnaImageComparisons([a,failed])[0].results.at(-1).error,'推理失败');
assert.equal(buildJasnaImageComparisons([a,failed])[1].results.at(-1).error,'本次配置没有这张图片的结果');
const expanded=jasnaComparisonLayout(2200,1100,8,4/3);
assert.equal(expanded.columns,3);assert.ok(expanded.height>600);
assert.equal(jasnaComparisonLayout(2200,1100,8,4/3,2).columns,2);
assert.ok(jasnaComparisonLayout(2200,1100,8,4/3,2).height>expanded.height,'fewer columns enlarge each image');
const compact=jasnaComparisonLayout(850,600,8,4/3,5);assert.ok(compact.height>=472);assert.equal(compact.columns,2,'minimum card width caps manual columns');
const portrait=jasnaComparisonLayout(2200,650,14,.35,5);
assert.equal(portrait.columns,5);assert.ok(portrait.height>800,'portrait cards scroll instead of shrinking the subject to fit every row');
assert.equal(jasnaComparisonLayout(300,600,8,1).columns,1);
console.log('Jasna image comparison checks passed: image identity, reordered archives, rounds/configuration order, variants/seeds, failure placeholders and immutable metadata.');

assert.match(jasnaRepairSummary({state:'unchanged',changed:0,total:2,variants:[]}),/未改动 2\/2.*待复核/);
assert.match(jasnaRepairSummary({state:'partial',changed:1,total:2,variants:[]}),/部分改动 1\/2.*待复核/);
assert.match(jasnaRepairSummary({state:'changed',changed:2,total:2,variants:[]}),/有改动 2\/2.*待复核/);

const variants={state:'partial',changed:1,total:2,variants:[{index:0,regions:[{changedPixels:0}]},{index:1,regions:[{changedPixels:1}]}]};
assert.match(jasnaRepairSummary(variants,0),/未改动 1\/1/);assert.match(jasnaRepairSummary(variants,1),/有改动 1\/1/);
const nextPresets=JSON.parse(readFileSync(new URL('../../docs/presets/jasna-image-tests-v2.json',import.meta.url),'utf8')).presets;
assert.deepEqual(nextPresets.map(item=>item.options.preprocess.mode),['none','regions']);
for(const {options}of nextPresets){assert.equal(options.steps,35);assert.equal(options.strength,.6);assert.equal(options.seed,111);assert.equal(options.cli['--sd15-variants'],'1');assert.equal(options.cli['--sd15-freeu'],true);assert.equal(options.cli['--detection-model'],'rfdetr-v6-large');assert.equal(options.cli['--detection-score-threshold'],'0.25');}
assert.equal(nextPresets[1].options.preprocess.minimumSize,512);

const hybrid=JSON.parse(readFileSync(new URL('../../docs/presets/jasna-image-tests-v3.json',import.meta.url),'utf8')).presets;
assert.equal(hybrid.length,1);assert.equal(hybrid[0].options.preprocess.mode,'hybrid');assert.equal(hybrid[0].options.preprocess.minimumSize,512);
assert.equal(validateJasnaPreprocess(hybrid[0].options.preprocess),undefined);assert.equal(jasnaEffectivePreprocess(hybrid[0].options.preprocess).mode,'hybrid');
for(const field of ['steps','strength','seed'])assert.equal(hybrid[0].options[field],nextPresets[1].options[field]);
assert.deepEqual(hybrid[0].options.cli,nextPresets[1].options.cli);

assert.match(jasnaRepairSummary({state:'changed',changed:1,total:1,variants:[{index:0,regions:[{changedPixels:0,meanAbs:.1,changedFrac:0}]}]},0),/有改动 1\/1/);
assert.equal(jasnaEffectivePreprocess({mode:'hybrid'}).version,3);

const currentPresets=JSON.parse(readFileSync(new URL('../../docs/presets/jasna-image-tests-v4.json',import.meta.url),'utf8')).presets;
assert.equal(currentPresets.length,1);assert.equal(currentPresets[0].options.preprocess.mode,'hybrid');
assert.equal(currentPresets[0].options.cli['--detection-score-threshold'],'0.25');assert.equal(currentPresets[0].options.steps,35);assert.equal(currentPresets[0].options.strength,.6);
assert.ok(!currentPresets[0].name.includes('015'));
