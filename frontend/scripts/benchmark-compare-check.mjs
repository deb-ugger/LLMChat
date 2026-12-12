import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";

const source = readFileSync(new URL("../src/benchmark/benchmarkCompare.ts", import.meta.url), "utf8");
const module = { exports: {} };
new Function("module", "exports", transformSync(source, {loader:"ts", format:"cjs"}).code)(module,module.exports);
const { imageDeliveryCount, summarizeRun, summarizeDelivery, buildConcurrencyHeatmap, buildQualityScatter } = module.exports;
assert.equal(imageDeliveryCount([{status:"完成"},{status:"失败"},{status:"跳过"},{status:"待核对"},{category:"已检测"}]), 2);
const meter = {model:"本地模型", concurrency:2, requests:1, tokens:100};
const run = (selected, delivered, elapsedMs, scoreTiming) => ({
  selected, translated:selected, failed:0, label:"测试", performance:{elapsedMs,models:{text:meter},benchmark:{delivered,scoreTiming}},
});
const first = run(10, 3, 2000), second = run(20, 12, 8000);
const paused = {...run(10, 2, 1000), status:"已暂停"};
const failed = {...run(10, 0, 2000), status:"失败",failed:10};
const segment = run(100, 100, 200, "segment-only"), reused = run(100, 100, 200, "reused-output");
const noTime = run(10, 5, 0);
assert.equal(summarizeRun(first).successRate, .3);
assert.equal(summarizeRun(first).f1, null);
assert.equal(summarizeRun(first).deliveredPerSecond, 1.5);
assert.equal(summarizeRun(paused).deliveredPerSecond, 2);
assert.equal(summarizeRun(failed).deliveredPerSecond, 0);
assert.equal(summarizeRun(run(0,0,1000)).successRate, null);
assert.equal(summarizeRun({...first,translated:4,performance:{elapsedMs:2000,models:{}}}).deliveredPerSecond,2);
for (const row of [segment,reused,noTime]) assert.equal(summarizeRun(row).deliveredPerSecond,null);
const all = [first,second,paused,failed,segment,reused,noTime];
assert.deepEqual(summarizeDelivery(all.map(summarizeRun)), {samples:260,delivered:222,successRate:222/260,deliveredPerSecond:17/13});
assert.deepEqual(buildConcurrencyHeatmap(all), [{x:2,y:meter.model,value:17/13,runs:4}]);
assert.deepEqual(buildConcurrencyHeatmap([{...first, performance:{...first.performance,models:{text:meter,review:{...meter,concurrency:3}}}}]),[]);
const labeled = {...first,quality:{tp:3,tn:4,fp:1,fn:2}};
assert.equal(buildQualityScatter([labeled])[0].y, 6/9);
assert.equal(summarizeRun(labeled).successRate, .3);
console.log("PASS delivery, quality, resumed timing, mixed concurrency and weighted throughput");
