import assert from "node:assert/strict";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const store = new Map();
globalThis.localStorage = {getItem:key=>store.get(key)??null,setItem:(key,value)=>store.set(key,value)};
globalThis.window = {location:{hostname:"localhost",search:""}};
globalThis.sources = new Map();
const bundle = await build({
  stdin:{resolveDir:fileURLToPath(new URL("../src/",import.meta.url)), loader:"ts", contents:`
    export {registerPresetCommands} from "./gamePresetCommands";
    export {handleAppCommand,appCapabilities} from "./appCommands";`},
  bundle:true,write:false,format:"esm",platform:"browser",external:["fs","path","@techstark/opencv-js"],
  define:{"import.meta.env.VITE_API_BASE":'""'},plugins:[{name:"project-fixture",setup(builder){
    builder.onLoad({filter:/gameAuxWindows\.ts$/},()=>({loader:"ts",contents:`
      export const gameTestScopes=()=>[...globalThis.sources.keys()];
      export const gameTestSource=scope=>globalThis.sources.get(scope);`}));
  }}],
});
const lib=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].text).toString("base64"));
const calls=[];
const dispose=lib.registerPresetCommands(async(scope,row,parts)=>{calls.push({scope,row,parts});return [];});
const request=(action,args={})=>lib.handleAppCommand({operation:"formal-app",version:1,requestId:crypto.randomUUID(),module:"presets",action,args});
const current=JSON.parse(readFileSync(new URL("../../docs/presets/game-default-qwen4-20261208.json",import.meta.url),"utf8")).value;
const scope="embedded:fixture";
assert.deepEqual((await request("status")).data.scopes,[]);
assert.equal((await request("list")).ok,false);
sources.set(scope,{scope,models:[],capture:()=>current,blockedParts:()=>({images:"图片任务进行中"})});
assert.equal((await request("list")).data.items.length,3);
assert.deepEqual((await request("read")).data.value,current);
assert.equal((await request("read",{id:"builtin:default"})).data.value.text.options.reviewSamplePercent,0);
const custom=structuredClone(current);
custom.text.options.reviewSamplePercent=5;
custom.text.roles.text.model="existing-model";
const saved=await request("save",{name:"自定义",value:custom});
assert.ok(saved.ok,JSON.stringify(saved.error));
const id=saved.data.id;
assert.deepEqual((await request("read",{id})).data.value,custom);
assert.equal((await request("save",{id:"builtin:default",name:"覆盖"})).ok,false);
assert.equal((await request("save",{name:"自定义"})).ok,false);
assert.equal((await request("save",{name:"旧档",value:{...custom,service:{apiKey:"sensitive"}}})).ok,false);
assert.equal((await request("save",{name:"无效",value:{...custom,text:{...custom.text,options:{...custom.text.options,reviewSamplePercent:999}}}})).ok,false);
const preview=(await request("check-apply",{id})).data;
assert.deepEqual(preview.allowed,["text","mosaic"]);
assert.equal(preview.blocked[0].part,"images");
for (const args of [{id},{id,parts:[]},{id,parts:null},{id,parts:["text","text"]},{id,part:"x"},{id,part:"text",parts:["text"]},{id,part:"images"},{id,partt:"images"}])
  assert.equal((await request("apply",args)).ok,false);
assert.equal(calls.length,0);
assert.deepEqual((await request("apply",{id,allowPartial:true})).data.applied,["text","mosaic"]);
assert.deepEqual((await request("apply",{id,part:"text"})).data.applied,["text"]);
assert.equal(calls[0].row.value.text.roles.text.model,"existing-model");
sources.set("unity:other",{scope:"unity:other",models:[],capture:()=>current});
assert.equal((await request("read")).ok,false);
assert.equal((await request("read",{scope:"unity:other",id})).ok,false);
assert.equal((await request("read",{scope,id})).ok,true);
dispose();
assert.equal(lib.appCapabilities().presets,undefined);
console.log("PASS presets registration, scope, capture, built-ins, updates, credentials, preflight, partial apply and cleanup");
