import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { build } from "esbuild";
import { createConnection } from "node:net";

const { chromium } = createRequire(import.meta.url)(process.env.GAME_FLOW_TEST_PLAYWRIGHT || "playwright");
const directory = fileURLToPath(new URL("../src/",import.meta.url));
const preset = JSON.parse(readFileSync(join(directory, "../../docs/presets/game-default-qwen4-20261208.json"),"utf8"));
const result = await build({
  stdin: { resolveDir:directory,loader:"tsx",contents:`
    import {createRoot} from "react-dom/client";
    import {GameTestConfigurations} from "./components/GameTestConfigurations";
    import "./styles.css";
    const current = window.fixture.value;
    const setup={kind:"configuration",scope:"fixture",current,initialPart:"text",models:["fixture-model"]};
    createRoot(document.getElementById("root")).render(<GameTestConfigurations setup={setup} capture={async()=>current}
      checkApply={async()=>({allowed:["images"],blocked:[{part:"text",reason:"文本任务执行中"}]})}
      onApply={async(row,part,parts)=>window.applied={row,part,parts}} onClose={()=>{}}/>);
  ` },
  jsx:"automatic",format:"iife",bundle:true,write:false,outfile:"fixture.js",platform:"browser",external:["fs","path","@techstark/opencv-js"],
  define:{"import.meta.env.VITE_API_BASE":'""',"import.meta.env.DEV":"false"},logOverride:{"empty-import-meta":"silent"},
  loader:{".woff2":"empty",".ttf":"empty",".svg":"empty",".png":"empty"},
});
const server = await chromium.launchServer({executablePath:process.env.GAME_FLOW_TEST_EXECUTABLE,headless:true,host:"127.0.0.1",port:0});
const endpoint = server.wsEndpoint(), port = Number(new URL(endpoint).port), child=server.process();
console.log("Edge",child.pid,new Date().toISOString(),port);
let browser;
try {
  browser=await chromium.connect(endpoint);
  const page=await browser.newPage({viewport:{width:980,height:740}});
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  await page.route("**/*", route=>route.fulfill({contentType:"text/html",body:'<!doctype html><meta charset="UTF-8"><div id="root"></div>'}));
  await page.goto("http://127.0.0.1/fixture");
  await page.evaluate(data=>{window.fixture=data;},preset);
  for(const file of result.outputFiles) {
    if(file.path.endsWith(".css")) await page.addStyleTag({content:file.text});
    if(file.path.endsWith(".js")) await page.addScriptTag({content:file.text});
  }
  const button=name=>page.getByRole("button",{name,exact:true});
  const check=async(name,steps)=>{
    await page.locator(".game-test-group").first().waitFor();
    assert.deepEqual(await page.locator(".game-test-group > legend").allTextContents(),steps);
    const overflow=await page.locator(".game-test-page,.game-test-toolbar,.game-test-scroll,.game-test-fields,.game-test-role,.game-test-actions")
      .evaluateAll(elements=>elements.filter(el=>el.scrollWidth>el.clientWidth+2).map(el=>[el.className,el.clientWidth,el.scrollWidth]));
    assert.deepEqual(overflow,[],name);
    if(process.env.PRESET_SHOTS && !name.endsWith("-compact")) await page.screenshot({path:join(process.env.PRESET_SHOTS,name+".png"),animations:"disabled"});
  };
  await check("text",["翻译正文","质量复核"]);
  await button("新增配置单").click();
  const audit = page.locator(".game-test-editor label").filter({hasText:"无风险译文抽检"}).locator("select");
  await audit.selectOption("10");
  await button("保存配置单").click();
  const saved = await page.evaluate(()=>JSON.parse(localStorage.getItem("llmchat-game-test-configurations:fixture"))[0]);
  assert.equal(saved.value.text.options.reviewSamplePercent,10);
  assert.deepEqual(saved.value.text.roles,preset.value.text.roles);
  assert.deepEqual(saved.value.images,preset.value.images);
  await button("图片翻译").click();
  await check("images",["识别图片文字","翻译图片文字","生成译图"]);
  await button("图片去码").click();
  await check("mosaic",["检测打码区域","重绘与确认"]);
  await page.setViewportSize({width:390,height:820});
  await check("narrow",["检测打码区域","重绘与确认"]);
  await button("图片翻译").click();
  await check("images-compact",["识别图片文字","翻译图片文字","生成译图"]);
  await button("文本翻译").click();
  await check("text-compact",["翻译正文","质量复核"]);
  assert.equal(await audit.inputValue(),"10");
  await button("全部应用").click();
  await button("确认应用").click();
  assert.deepEqual(await page.evaluate(()=>window.applied.parts),["images"]);
  assert.deepEqual(errors,[]);
  console.log("PASS grouped presets, sampling, custom models, partial apply and narrow view");
} finally {
  try { await browser?.close(); } finally { await server.close(); }
  assert.ok(child.exitCode !== null || child.signalCode !== null, "Edge still running");
  await new Promise((resolve,reject)=>{
    const socket=createConnection({host:"127.0.0.1",port});
    socket.once("error",resolve);
    socket.once("connect",()=>{socket.destroy();reject(Error("Edge port is still in use"));});
  });
  console.log("Edge closed", child.pid,port);
}
