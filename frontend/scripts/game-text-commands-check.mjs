import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

globalThis.localStorage={getItem:()=>null};
globalThis.window={location:{hostname:"localhost",search:""}};
const bundle=await build({stdin:{resolveDir:fileURLToPath(new URL("../src/",import.meta.url)),loader:"ts",contents:`
  export {registerGameTextSource} from "./gameTextCommands";
  export {handleAppCommand,appCapabilities} from "./appCommands";
  export {editGameScene} from "./gameTextScenes";
  export {gameTextProblem} from "./gameTextProject";
  export {unityTranslationProblem} from "./unityTokens";
`},bundle:true,write:false,format:"esm",platform:"browser",external:["fs","path"],
  define:{"import.meta.env.VITE_API_BASE":'""'}});
const lib=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].text).toString("base64"));
const command=(action,args={},requestId=crypto.randomUUID())=>lib.handleAppCommand({version:1,operation:"formal-app",module:"game-text",action,args,requestId});
const source="大丈夫？";
const entry=(id,source,translation="")=>({id,source,translation,translationTarget:"zh-CN",selected:true,error:""});
const embedded="embedded:fixture",unity="unity:fixture";
let data={entries:[{...entry("1",source,"没事吧？"),dialoguePositions:[{page:0,line:0},{page:1,line:0}]},
  {...entry("2","移動した。"),error:"连接失败 api_key=fixture-secret"},entry("3","{0}の本")],
  dialoguePages:[1,2].map(event=>({file:"Map.json",event,page:0,commands:[1],lines:[source]}))};
const history=[];
const project={scope:embedded,ready:false,busy:false,dirty:false,target:"zh-CN",project:()=>data,problem:e=>e.error,validate:lib.gameTextProblem,
  select:(ids,selected)=>data.entries.forEach(e=>{if(ids.has(e.id))e.selected=selected;}),
  edit:(id,patch)=>Object.assign(data.entries.find(e=>e.id===id),patch),editScene:scene=>{data=lib.editGameScene(data,scene);},
  retry:async e=>history.push("retry:"+e.id),save:async()=>{history.push("save");return "fixture.json";},
  import:async(path,mode)=>({path,mode,preview:false})};
const release=lib.registerGameTextSource(()=>project);
assert.equal((await command("status")).data.projects[0].ready,false);
assert.equal((await command("list")).ok,false);
project.ready=true;
const page=await command("list",{limit:1});
assert.equal(page.data.nextOffset,1);
assert.equal(page.data.total,3);
assert.equal(page.data.items[0].sceneCount,2);
assert.equal((await command("list",{offset:1,limit:1})).data.items[0].id,"2");
assert.equal((await command("list",{limit:201})).ok,false);
assert.equal((await command("list",{filter:"pending"})).data.total,2);
const failures=await command("list",{filter:"failed"});
assert.equal(failures.data.total,1);
assert.ok(!JSON.stringify(failures).includes("fixture-secret"));
assert.equal((await command("select",{ids:["1","missing"],selected:false})).ok,false);
assert.equal(data.entries[0].selected,true);
assert.equal((await command("select",{ids:["1"],selected:false})).ok,true);
assert.equal((await command("list",{filter:"selected"})).data.total,2);
assert.equal((await command("edit",{id:"1",translation:"改写"})).ok,false);
const sceneKey=(await command("scenes",{id:"1"})).data.items[1].key;
assert.equal((await command("confirm",{id:"1",sceneKey,translation:"准备好了吗？"})).ok,true);
const scenes=(await command("scenes",{id:"1"})).data.items;
assert.deepEqual(scenes.map(item=>item.translation),["没事吧？","准备好了吗？"]);
assert.deepEqual(scenes.map(item=>item.confirmed),[false,true]);
assert.equal((await command("confirm",{id:"1",sceneKey:"stale"})).ok,false);
for (const args of [{translation:"书"},{translation:"{0}的书",target:"en"},{translation:"{0}的书",source:"过期原文"}])
  assert.equal((await command("edit",{id:"3",...args})).ok,false);
assert.equal((await command("edit",{id:"3",translation:"{0}的书"})).ok,true);
assert.equal(data.entries[2].translation,"{0}的书");
assert.equal((await command("retry",{id:"3"})).ok,false);
const requestId=crypto.randomUUID();
await Promise.all([command("retry",{id:"2"},requestId),command("retry",{id:"2"},requestId)]);
assert.deepEqual(history,["retry:2"]);
project.busy=true;
assert.equal((await command("save")).ok,false);
project.busy=false;
assert.equal((await command("save")).data.path,"fixture.json");
assert.equal((await command("import",{path:"E:/translations.csv"})).data.mode,"fill");
assert.equal((await command("import",{path:"relative.json"})).ok,false);
const second={...project,scope:unity,editScene:undefined,validate:lib.unityTranslationProblem,
  import:async()=>{second.preview=true;return {preview:true};},
  applyImport:async()=>{second.preview=false;return true;},cancelImport:()=>{second.preview=false;}};
const releaseSecond=lib.registerGameTextSource(()=>second);
assert.equal((await command("list")).ok,false,"multiple projects require scope");
assert.equal((await command("list",{scope:unity})).ok,true);
assert.equal((await command("confirm",{scope:unity,id:"3"})).ok,false);
assert.equal((await command("import",{scope:unity,path:"E:/preview.json"})).data.preview,true);
assert.equal((await command("save",{scope:unity})).ok,false);
assert.equal((await command("apply-import",{scope:unity})).data.applied,true);
assert.equal((await command("apply-import",{scope:unity})).ok,false);
await command("import",{scope:unity,path:"E:/preview.json"});
assert.equal((await command("cancel-import",{scope:unity})).data.cancelled,true);
releaseSecond();
assert.equal((await command("list",{scope:unity})).ok,false);
assert.equal((await command("list")).data.scope,embedded);
release();
assert.equal(lib.appCapabilities()["game-text"],undefined);
console.log("PASS game text commands: readiness, paging, scope, scene edits, validation, retries, import preview and cleanup");
