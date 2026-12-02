import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
const bundle=await build({stdin:{resolveDir:fileURLToPath(new URL('../src/',import.meta.url)),loader:'ts',contents:`export * from './jasnaResources';import{JasnaResourceSummary}from'./components/JasnaResourceSummary';import{createElement}from'react';import{renderToStaticMarkup}from'react-dom/server';export const render=runs=>renderToStaticMarkup(createElement(JasnaResourceSummary,{runs}));`},bundle:true,write:false,format:'cjs',platform:'node',loader:{'.css':'empty'}});
const module={exports:{}};new Function('module','exports','require',bundle.outputFiles[0].text)(module,module.exports,createRequire(import.meta.url));
const api=module.exports;
assert.equal(api.resourceBytes(null),'未采样');assert.equal(api.resourceBytes(0),'0 B');assert.equal(api.resourcePercent(0),'0.0%');
assert.equal(api.readJasnaResources(undefined),undefined);assert.equal(api.readJasnaResources({version:0}),undefined);
const stat=(value)=>({average:value,peak:value,minimum:value,samples:2,observedMs:1000});
const resources={version:1,status:'done',samples:2,intervalMs:1000,elapsedMs:1000,metrics:{processWorkingSetBytes:stat(2*1024**3),processDedicatedGpuBytes:stat(4*1024**3),processGpuPercent:stat(0),systemMemoryAvailableBytes:stat(8*1024**3)},gpus:[{index:0,name:'Test GPU',uuid:'test',totalBytes:16*1024**3,metrics:{utilizationPercent:stat(75),freeBytes:stat(10*1024**3),memoryControllerPercent:stat(50)}}],phases:{processing:{samples:2,metrics:{processWorkingSetBytes:stat(2*1024**3),'gpu:test:utilizationPercent':stat(75)}}}};
assert.equal(api.resourcePair(resources.metrics.processWorkingSetBytes),'2.00 GiB / 2.00 GiB');
assert.equal(api.resourcePair({...stat(0),samples:0}),'未采样');
const html=api.render([{id:'one',label:'配置1',resources},{id:'one',label:'配置1变体',resources},{id:'old',label:'旧配置'}]);
assert.ok(html.includes('1/2'));assert.ok(html.includes('历史记录未采样'));assert.ok(html.includes('75.0%'));assert.ok(html.includes('16.00 GiB'));
assert.ok(html.includes('任务共享GPU内存'));assert.ok(html.includes('整卡显存控制器利用率'));assert.ok(html.includes('图片处理'));
assert.ok(html.includes('0.0%'));assert.ok(!html.includes('NaN'));
assert.ok(!html.includes('实测阶段'));
const measured=api.render([{id:'timing',label:'实测',resources:{...resources,
  stageTimings:{officialProcess:{count:2,elapsedMs:1570},pasteback:{count:4,elapsedMs:200}},
  stageTimingsPath:'record/stage-timings.jsonl'}}]);
assert.match(measured,/<th>官方进程总时长<\/th><td>1\.57 秒<\/td><td>2<\/td>/);
assert.match(measured,/<th>启动至首个处理标记<\/th><td>未记录<\/td>/);
assert.match(measured,/<th>回贴与写出<\/th><td>0\.20 秒<\/td><td>4<\/td>/);
assert.ok(measured.includes('record/stage-timings.jsonl'));
console.log('Jasna resource checks passed: scoped metrics, missing vs zero, units, archive deduplication and phase rendering');

assert.equal(api.resourceThroughput({processedImagesPerSecond:2.5,firstOutputMs:1500}),'2.50 张/秒 · 首张 1.5 秒');
assert.equal(api.resourceThroughput(undefined),'未记录');
