import assert from "node:assert/strict";
import {readFileSync,writeFileSync,mkdirSync} from "node:fs";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
import ts from "typescript";

process.env.TZ="Asia/Shanghai";
const sourceRoot=fileURLToPath(new URL("../src/",import.meta.url));
const history=readFileSync(new URL("../src/gameTextBenchmark.ts",import.meta.url),"utf8");
const dialog=readFileSync(new URL("../src/components/GameTextBenchmarkDialog.tsx",import.meta.url),"utf8");
const performance=readFileSync(new URL("../src/gameModelPerformance.ts",import.meta.url),"utf8");
function fn(source,name) {
  const ast=ts.createSourceFile("source.tsx",source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const node=ast.statements.find(node=>ts.isFunctionDeclaration(node)&&node.name?.text===name);
  assert.ok(node,name);return node.getText(ast);
}
const code=[
  'import React,{useMemo,useState,useEffect} from "react";import{renderToStaticMarkup}from"react-dom/server";',
  'import{latestJasnaRuns}from"./benchmark/jasnaRunHistory";import{GameProgressBar}from"./components/GameStepProgress";',
  'const useBenchmarkArchive=()=>({records:[]});const benchmarkHistoryForRecords=history=>history;',
  'const allBenchmarkRecordStatuses=new Set(["failed","complete","paused"]);',
  'const matchesBenchmarkRecordStatus=()=>true;const matchesBenchmarkRecordStep=()=>true;',
  'const BenchmarkRecordStepFilter=()=> <select aria-label="步骤"><option>全部步骤</option></select>;',
  'const BenchmarkRecordStatusFilter=()=> <select aria-label="状态"><option>全部状态</option></select>;',
  'const mosaicBenchmarkSteps={},imageBenchmarkSteps={};const isMosaicStep=()=>false;',
  'const benchmarkTargetLabel=step=>step==="jasna"?"Jasna":step;',
  'const filename=path=>path.split(/[\\\\/]/).at(-1);const GameFlowPerformance=()=>null;',
  fn(history,"groupBenchmarkTasks"),fn(history,"benchmarkHistoryResults"),fn(performance,"gameDuration"),
  fn(dialog,"BenchmarkDetailRows"),fn(dialog,"benchmarkSeconds"),fn(dialog,"BenchmarkQueueDetails"),
  fn(dialog,"BenchmarkSection"),fn(dialog,"archivedBenchmarkStep"),fn(dialog,"BenchmarkRunRecords"),
  'export const renderRecords=records=>renderToStaticMarkup(<BenchmarkRunRecords archive={{records,loading:false,refresh(){}}} snapshot={{jobs:[],historyRevision:0}}/>);',
  'export const renderQueue=progress=>renderToStaticMarkup(<BenchmarkQueueDetails progress={progress} position={1} unit="张"/>);',
].join("\n");
const bundle=await build({stdin:{resolveDir:sourceRoot,loader:"tsx",contents:code},bundle:true,write:false,platform:"node",format:"cjs"});
const module={exports:{}};
new Function("require","module","exports",bundle.outputFiles[0].text)(createRequire(import.meta.url),module,module.exports);
const {groupBenchmarkTasks,benchmarkHistoryResults,renderRecords,renderQueue}=module.exports;
function run(id,index,elapsedMs,beginTime,endedAt,status="完成",step="jasna") {
  return {round:1,label:"配置"+index,selected:3,translated:status==="完成"?3:0,failed:0,status,unobservedModels:[],
    performance:{taskId:id,step,elapsedMs,beginTime,endedAt,models:{},benchmark:{
      queueId:"fixture",round:1,rounds:1,configCount:2,batchIndex:index,config:{id:"config-"+index},
      label:"配置"+index,status,selected:3,translated:status==="完成"?3:0,failed:0,
    }}};
}
const a=run("a",0,90000,"2026-11-29T23:59:00+08:00","2026-11-30T00:00:30+08:00");
const stopped=run("b",1,6000,"2026-11-30T17:26:00+08:00","2026-11-30T17:26:06+08:00","已暂停");
const resumed=run("b2",1,40000,"2026-11-30T17:29:05+08:00","2026-11-30T17:29:45+08:00");
const task=groupBenchmarkTasks([resumed,a,stopped])[0];
assert.equal(task.runs.length,2,"configuration counts use the final attempt");
assert.equal(task.elapsedMs,136000,"total time includes all executed configurations and replaced attempts");
assert.equal(task.endedTime,resumed.performance.endedAt,"record time is the latest result, not first start");
assert.equal(task.firstTime,a.performance.beginTime,"first-start metadata stays available");
const completedSameId=structuredClone(resumed);completedSameId.performance.taskId=stopped.performance.taskId;
const consolidated=benchmarkHistoryResults([stopped.performance,completedSameId.performance,a.performance]);
assert.equal(groupBenchmarkTasks(consolidated)[0].elapsedMs,130000,"cumulative snapshots of one taskId are counted once");
const queue={current:3,total:9,percent:33,sampleCurrent:0,sampleTotal:3,elapsedMs:116000,configElapsedMs:6000,
  step:"jasna",phase:"execute",round:1,rounds:1,configIndex:2,configCount:3,failed:0,
  startupProgress:{stage:"加载图像修复模型",detail:"SD 1.5 权重初始化中"}};
const queueHtml=renderQueue(queue),recordHtml=renderRecords([resumed,a,stopped]);
assert.ok(queueHtml.includes("总用时 <b>00:01:56</b>"),"queue displays batch time");
assert.ok(!queueHtml.includes("00:00:06"),"configuration reset is not shown as total");
assert.ok(recordHtml.includes("总用时 00:02:16"),"collapsed record includes the total across attempts");
assert.match(recordHtml,/2026\/11\/30 17:29:45/,"record timestamp includes year, month, day, hour, minute and second");
assert.ok(!recordHtml.includes("昨天 · 11/29"),"cross-midnight records group by result date");
const missingEnd=structuredClone(a);delete missingEnd.performance.endedAt;
assert.ok(renderRecords([missingEnd]).includes("结果时间未记录"),"missing result time is not invented from the start time");
const root=new URL("../../tmp/jasna-task-time/",import.meta.url);mkdirSync(root,{recursive:true});
writeFileSync(new URL("queue.html",root),queueHtml);writeFileSync(new URL("records.html",root),recordHtml);
writeFileSync(new URL("verification.json",root),JSON.stringify({batchElapsedMs:queue.elapsedMs,currentConfigElapsedMs:queue.configElapsedMs,
  recordElapsedMs:task.elapsedMs,endedTime:task.endedTime,checks:["configuration change retains batch clock","all execution attempts included",
  "cumulative taskId snapshots counted once","latest result timestamp with seconds","cross-midnight grouping","unknown result time stays unknown"]},null,2));
console.log("PASS: batch 116000ms vs configuration 6000ms; record total 136000ms; result 2026/11/30 17:29:45; six timing/history checks.");
