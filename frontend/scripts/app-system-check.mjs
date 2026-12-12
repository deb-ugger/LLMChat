import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import ts from "typescript";
const source = readFileSync(new URL("../src/systemCommands.ts",import.meta.url),"utf8");
const body = ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}})
  .outputText.replace(/^import .*;\s*/gm,"").replace(/^export /gm,"");
const modules = {};
let writes=0, deletes=0, service=[];
const deps = { useAppCommands:(module,commands)=>modules[module]=commands,
  getTheme:()=>"paper", THEMES:[{id:"paper"}], getAppDownloads:()=>[], appCapabilities:()=>({}),
  invoke:async (name,args)=>{service.push([name,args]);}, loadLlamaCppUrl:()=>"http://localhost:17814",
  localLlamaCppUrl:value=>value,api:{clearUsage:()=>deletes++} };
const mount=new Function(...Object.keys(deps), body+";return useSystemCommands;")(...Object.values(deps));
mount({model:"local",apiKey:"private",translateEngineKeys:"secret",dataDir:"fixture"},()=>writes++,{},()=>false);
const {app, settings, stats, models, downloads}=modules;
assert.ok(app.capabilities().pages.includes("game"));
assert.equal(JSON.stringify(settings.status()).includes("private"),false);
await assert.rejects(settings.update({dataDir:"other"}));
await assert.rejects(settings.update({model:5}));
await settings.update({model:"another"});
assert.equal(writes,1);
assert.throws(()=>stats.clear({}));
stats.clear({confirm:true});
assert.equal(deletes,1);
assert.throws(()=>downloads.cancel({id:"absent"}));
await assert.rejects(models.stop({runtime:"llama.cpp"}));
await assert.rejects(models.idle({runtime:"llama.cpp",seconds:-1}));
await models.status({runtime:"llama.cpp"});
assert.deepEqual(service,[["llama_cpp_status",{port:17814}]]);
console.log("PASS system API settings validation, sensitive data, confirmations, service routing and stale download");
