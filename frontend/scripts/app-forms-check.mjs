import { createRequire } from "node:module";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
const { chromium } = createRequire(import.meta.url)(process.env.GAME_FLOW_TEST_PLAYWRIGHT || "playwright");
const bundle=await build({stdin:{resolveDir:fileURLToPath(new URL("../src",import.meta.url)),
  contents:'export * from "./appForms";export {open,save,withFileChoice} from "./appFileDialog";'},
  write:false, bundle:true, format:"iife", globalName:"forms", platform:"browser"});
const browser=await chromium.launch({headless:true,executablePath:process.env.GAME_FLOW_TEST_EXECUTABLE});
try {
  const page=await browser.newPage();
  await page.route("http://127.0.0.1/**",route=>route.fulfill({contentType:"text/html",body:"<!doctype html>"}));
  await page.goto("http://127.0.0.1/");
  await page.setContent('<button>回退</button><input aria-label="选择" type="checkbox"><input aria-label="密钥" type="password"><input type="text" aria-label="名称"><select aria-label="首选"><option value="one">第一</option><option value="two">第二</option></select><div inert><button>不可操作</button></div><dialog><button>放弃</button></dialog>');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const pathResult=await page.evaluate(async()=>{
    const {withFileChoice,open,save}=window.forms;
    let read, write, blocked=false;
    withFileChoice(["D:/files/demo.txt"],()=>{read=open({multiple:false,filters:[{name:"Text",extensions:["txt"]}]});});
    withFileChoice(["D:/files/out.json"],()=>{write=save({filters:[{name:"JSON",extensions:["json"]}]});});
    try { withFileChoice(["D:/files/app.exe"],()=>open({filters:[{name:"Text",extensions:["txt"]}]})); }
    catch { blocked=true; }
    return [await read,await write,blocked];
  });
  assert.deepEqual(pathResult,["D:/files/demo.txt","D:/files/out.json",true]);
  const result=await page.evaluate(()=>{
    const call=window.forms.formAction;
    const all=call("list",{}).items;
    const denied=work=>{try{work();return false;}catch{return true;}};
    const bad=denied(()=>call("invoke",{id:all[0].id}));
    for(const [index,value] of [[1,true],[2,"示例"],[3,"two"]])call("set",{id:all[index].id,value,confirm:true});
    const changed=call("list",{}).items;
    document.querySelector("dialog").showModal();
    const stale=denied(()=>call("invoke",{id:all[0].id,confirm:true}));
    const modal=call("list",{}).items;
    return [all.length,changed[1].checked,document.querySelector('[type=text]').value,
      changed[3].options[1].selected,modal.length,modal[0].label,bad,stale];
  });
  assert.deepEqual(result,[4,true,"示例",true,1,"放弃",true,true]);
  console.log("PASS form enumeration, modal isolation, fields, sensitive controls, stale IDs and confirmation");
} finally {await browser.close();}
