import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {build} from "esbuild";
import {fileURLToPath} from "node:url";

const bundle=await build({stdin:{resolveDir:fileURLToPath(new URL("../src",import.meta.url)),loader:"ts",contents:'export {openJasnaAuxiliaryWindow} from "./jasnaHistoryWindow";export * from "./auxiliaryWindows";'},bundle:true,write:false,platform:"node",format:"esm",
  plugins:[{name:"window-contract",setup(b){
    b.onResolve({filter:/^@tauri-apps\/api\/(core|webviewWindow|window)$/},args=>({path:args.path,namespace:"window-mock"}));
    b.onLoad({filter:/.*/,namespace:"window-mock"},args=>({loader:"js",contents:args.path.endsWith("/core")
      ? "export const isTauri=()=>globalThis.native;"
      : args.path.endsWith("/window") ? "export const getCurrentWindow=()=>({outerPosition:async()=>({x:globalThis.parentBounds.x,y:globalThis.parentBounds.y}),outerSize:async()=>({width:globalThis.parentBounds.width,height:globalThis.parentBounds.height})});export class PhysicalPosition {constructor(x,y){this.x=x;this.y=y;}}"
      : "export class WebviewWindow {static async getByLabel(label){return globalThis.windows.get(label)||null;}constructor(label,options){this.label=label;globalThis.created.push({label,options});globalThis.windows.set(label,this);}async show(){globalThis.actions.push([this.label,'show']);}async unminimize(){globalThis.actions.push([this.label,'unminimize']);}async setFocus(){globalThis.actions.push([this.label,'focus']);}async setPosition(position){globalThis.positions.push({label:this.label,...position});}async outerSize(){return globalThis.childSize;}async once(event,callback){if(event==='tauri://created')globalThis.ready.set(this.label,callback);else globalThis.fail.set(this.label,callback);}}"}));
  }}]});
globalThis.window={location:{search:"",href:"http://localhost/index.html"},screenX:100,screenY:50,outerWidth:1920,outerHeight:1080,open:()=>{throw Error("unexpected browser open");}};
globalThis.native=true;globalThis.windows=new Map();globalThis.created=[];globalThis.actions=[];globalThis.ready=new Map();globalThis.fail=new Map();
globalThis.parentBounds={x:-1800,y:200,width:1600,height:1000};globalThis.childSize={width:940,height:760};globalThis.positions=[];
const {openJasnaAuxiliaryWindow:open,centeredAuxiliaryPosition:center,openBrowserAuxiliaryWindow:openBrowser}=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].text).toString("base64"));
const label="jasna-scheme-configuration";
windows.set(label,{show:async()=>actions.push("show"),unminimize:async()=>actions.push("unminimize"),setFocus:async()=>actions.push("focus")});
await open(label,"index.html?jasna-scheme=1","配置");assert.deepEqual(actions,["show","unminimize","focus"]);assert.equal(created.length,0);
actions.length=0;await open(label,"index.html?jasna-scheme=1","配置");assert.deepEqual(actions,["show","unminimize","focus"],"repeated clicks activate the same window");
windows.delete(label);actions.length=0;
const first=open(label,"index.html?jasna-scheme=1","配置"),second=open(label,"index.html?jasna-scheme=1","配置");
await new Promise(resolve=>setImmediate(resolve));assert.equal(created.length,1,"rapid clicks create one window");ready.get(label)();await Promise.all([first,second]);
assert.equal(created[0].options.visible,false,'new windows remain hidden until placed');
assert.deepEqual(positions,[{label,x:-1800,y:200},{label,x:-1470,y:320}],"new windows center on the invoking window, including negative monitor coordinates");
actions.length=0;
await open(label,"index.html?jasna-scheme=1","配置");assert.deepEqual(actions.map(item=>item[1]),["show","unminimize","focus"]);
assert.equal(positions.length,2,'focusing an existing window preserves its position');
windows.delete(label);globalThis.parentBounds={x:2400,y:100,width:1800,height:1200};globalThis.childSize={width:1200,height:900};
const reopened=open(label,"index.html?jasna-scheme=1","配置");await new Promise(resolve=>setImmediate(resolve));ready.get(label)();await reopened;
assert.deepEqual(positions.at(-1),{label,x:2700,y:250},'close and reopen uses the current parent position and actual scaled child size');
const failure=open("failure","index.html","配置");await new Promise(resolve=>setImmediate(resolve));fail.get("failure")({payload:"cannot create"});await assert.rejects(failure,/cannot create/);
windows.delete("failure");const retry=open("failure","index.html","配置");await new Promise(resolve=>setImmediate(resolve));ready.get("failure")();await retry;
globalThis.native=false;let opened=0,focused=0;const features=[];
const child={closed:false,unsaved:"keep",focus:()=>focused++};window.open=(url,label,options)=>{opened++;features.push(options);return child;};
await open("browser","index.html?jasna-scheme=1","配置");await open("browser","index.html?jasna-scheme=1","配置");
assert.equal(opened,1,"reactivation does not navigate or reload the existing browser window");assert.equal(focused,2);assert.equal(child.unsaved,"keep");
assert.match(features[0],/left=590,top=210/);
child.closed=true;await open("browser","index.html?jasna-scheme=1","配置");assert.equal(opened,2);
openBrowser('game-help','http://localhost/index.html?game-window=game-help',760,730);assert.match(features.at(-1),/width=760,height=730,left=680,top=225/);
assert.deepEqual(center({x:-2400,y:-200,width:1920,height:1080},{width:1180,height:800}),{x:-2030,y:-60});
const capability=JSON.parse(readFileSync(new URL("../src-tauri/capabilities/jasna-history-launcher.json",import.meta.url),"utf8"));
for(const permission of ["core:window:allow-show","core:window:allow-unminimize","core:window:allow-set-focus","core:window:allow-set-position"])assert.ok(capability.permissions.includes(permission));
assert.deepEqual(capability.windows,["main","game-benchmark"]);
console.log("Auxiliary window checks passed: parent-centered creation/reopening with physical sizes and negative coordinates, existing-window position and edit preservation, show/restore/focus, rapid-click deduplication, creation retries, shared browser centering, and scoped permissions.");
