import assert from "node:assert/strict";
import ts from "typescript";
import {readFileSync} from "node:fs";
const src=readFileSync(new URL("../src/trainingCommands.ts",import.meta.url),"utf8");
const js=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText
  .replace(/^import .*;\s*/gm,"").replace(/^export /gm,"");
const calls=[];
let api;
const deps={
  confirmChange:args=>assert.equal(args.confirm,true), useAppCommands:(name,handlers)=>{assert.equal(name,"training");api=handlers;},
  readDatasetCatalog:()=>[{workId:"one",path:"fixture"}],writeTrainingDatasetFile:()=>{},
  openTrainingDataset:async()=>({data:{images:[{sourceHash:"a"},{sourceHash:"b"}]}}),
  Channel:class{}, readTrainingPython:()=>"",readTrainingEnvironmentDirectory:()=>"",localStorage:{getItem:()=>null},
  invoke:async (name,args)=>calls.push([name,args]),
};
new Function(...Object.keys(deps),js+";useTrainingCommands();")(...Object.values(deps));
assert.equal((await api.data({id:"one",offset:1})).rows[0].hash,"b");
assert.throws(()=>api.start({id:"other"}));
assert.throws(()=>api.start({id:"one",strategy:"bogus"}));
await assert.rejects(api.label({id:"one",purpose:"text",verdict:"none",hashes:["absent"]}));
assert.equal(calls.length,0);
await api.start({id:"one",limit:4});
assert.equal(calls[0][0],"start_training");
assert.equal(calls[0][1].options.limit,4);
console.log("PASS training dataset scope, paging, invalid labels, strategy and run dispatch");
