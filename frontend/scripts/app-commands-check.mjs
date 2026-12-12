import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const output = await build({ entryPoints:[fileURLToPath(new URL("../src/appCommands.ts",import.meta.url))],
  write:false, bundle:true, format:"esm", platform:"node", define:{"process.env.NODE_ENV":'"production"'} });
const {registerAppCommands, handleAppCommand, registerAppRouter, registerBenchmarkWindow, appCapabilities} =
  await import("data:text/javascript;base64,"+Buffer.from(output.outputFiles[0].text).toString("base64"));
let calls=0;
const remove=registerAppCommands("fixture",{
  status:()=>({apiKey:"secret", nested:{password:"secret"}, count:calls}),
  start:async args=>{calls++; await new Promise(r=>setTimeout(r,10)); return args;},
  broken:()=>{throw Error("Bearer secret");},
});
const req={version:1,requestId:crypto.randomUUID(),operation:"formal-app",module:"fixture",action:"start",args:{data:[1]}};
const send=delta=>handleAppCommand({...req,requestId:crypto.randomUUID(),...delta});
assert.deepEqual(appCapabilities().fixture,["broken","start","status"]);
const results=await Promise.all([handleAppCommand(req),handleAppCommand(req)]);
assert.equal(calls,1);
assert.deepEqual(results[0],results[1]);
assert.equal((await handleAppCommand({...req,args:{}})).error.code,"REQUEST_CONFLICT");
for (const bad of [{requestId:"1"},{args:[]},{version:2},{target:"other"},{action:"__proto__"}])
  assert.equal((await send(bad)).error.code,"INVALID_REQUEST");
assert.equal((await send({action:"constructor"})).error.code,"UNKNOWN_ACTION");
assert.equal(JSON.stringify(await send({action:"status"})).includes("secret"),false);
assert.equal(JSON.stringify(await send({action:"broken"})).includes("secret"),false);
remove();
assert.equal((await send({})).error.code,"UNKNOWN_MODULE");
let close;
const end=registerAppRouter(id=>{
  setTimeout(()=>{close=registerAppCommands(id,{status:()=>42});},10);return true;
});
assert.equal((await send({action:"status"})).data,42);
close();end();
assert.deepEqual(appCapabilities(),{});
let forwarded=0;
registerBenchmarkWindow(async raw=>{forwarded++;return {ok:true,data:raw.module};});
const remote={...req,module:"jasna",requestId:crypto.randomUUID()};
assert.equal((await handleAppCommand(remote)).data,"jasna");
assert.equal((await handleAppCommand(remote)).ok,true);
assert.equal(forwarded,1);
assert.equal((await send({module:"other"})).error.code,"UNKNOWN_MODULE");
console.log("PASS lazy registration, validation, redaction, idempotent dispatch, conflicts and cleanup");
