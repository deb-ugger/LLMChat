import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { gameFlowGroups, gameFlowStages, gameImagePhaseOrder, gameMosaicPhaseOrder, stageAction, stageTarget } from "../src/gameFlowStages.ts";

const images = ["filter", "refine", "recognize", "translate", "review", "render", "redraw"];
const members = ids => ids.map(id => ({ id, title: id, state: "waiting" }));
const grouped = gameFlowStages(members(images), true);
assert.equal(grouped.length, 3);
assert.deepEqual(grouped.map(group=>group.target),["images.recognition","images.translation",null]);
assert.deepEqual(gameImagePhaseOrder, images);
assert.deepEqual(gameMosaicPhaseOrder, ["screen","refine","redraw"]);
assert.equal(gameFlowGroups.text.translate.target,"text.translation");
assert.equal(gameFlowGroups.mosaic.detect.target,"mosaic.detect");
const read=grouped[0].members;
read[0].runGroup=()=>{};
read[1].state="current";
read[1].run=()=>{};
assert.equal(stageAction(read,read[1],true),read[0].runGroup);
assert.deepEqual(gameFlowStages(members([...images].reverse()),true).flatMap(group=>group.members.map(member=>member.id)),images);
assert.deepEqual(grouped.flatMap(group => group.members.map(member => member.id)), images);
assert.equal(gameFlowStages(members(["screen", "translate", "review"]), false).length, 2);
assert.equal(gameFlowStages(members(["screen", "translate"]), false).length, 1);
const output = grouped[2].members;
output[1].state = "current";
assert.equal(stageTarget(output).id, "redraw");
assert.equal(stageTarget(output, "render").id, "render");
output[1].stop = () => {};
assert.equal(stageTarget(output, "render").id, "redraw");
console.log("PASS grouped steps preserve checkpoint IDs, independent redraw and active stop");

if (process.env.GAME_FLOW_TEST_PLAYWRIGHT) {
  const { chromium } = createRequire(import.meta.url)(process.env.GAME_FLOW_TEST_PLAYWRIGHT);
  const fixture = await build({
    stdin: { resolveDir: fileURLToPath(new URL("../src", import.meta.url)), loader: "tsx", contents: `
      import { createRoot } from "react-dom/client";
      import { GameFlowSequence } from "./components/GameFlowSequence";
      import "./styles/foundation.css";
      import "./styles/unity.css";
      import "./styles/controls.css";
      import "./unityOffline.css";
      const mount = createRoot(document.getElementById("root"));
      window.calls = [];
      window.show = (running, mode = "images") => {
        const ids = mode === "images" ? ${JSON.stringify(images)} : ["screen", "translate", "review"];
        const names = {screen:"筛选文本", filter:"筛选图片",refine:"复筛图片",recognize:"识字与定位",translate:"翻译正文",review:"语义复核",render:"生成译图",redraw:"AI 风格重绘"};
        const steps = ids.filter(id => mode !== "unity" || id !== "review").map((id,i) => ({
          id, title:names[id], groupedParameters:true, summary:"Qwen4-35B-A3B-UD-Q4-K-M",
          state: i === 0 || id === "refine" || id === "redraw" || id === "render" ? "current" : "waiting",
          run:()=>window.calls.push(id), runGroup:()=>window.calls.push("group:"+id),
          clear:()=>window.calls.push("clear:"+id), stop:running===id ? ()=>window.calls.push("stop:"+id) : undefined
        }));
        mount.render(<GameFlowSequence key={mode} configurationScope="fixture" steps={steps}
          qualitySummary={mode === "unity" ? { count:2, checked:6, active:false, toggle:()=>window.calls.push("quality") } : undefined}
          configuration={{}} restoreConfiguration={()=>{}} onRun={()=>window.calls.push("all")}
          renderConfiguration={id=><label>{names[id]}模型<select defaultValue="local"><option value="local">Qwen4-35B-A3B</option></select></label>}
          activity={running?{step:running,state:"running",progress:{current:2,total:7,sample:"example.png"}}:undefined}/>);
      };
      window.show();
    ` },
    jsx: "automatic", bundle: true, write: false, format: "iife", outfile: "fixture.js", external: ["fs", "path"],
    define: { "import.meta.env.DEV":"false", "import.meta.env.VITE_API_BASE":'""' }, logLevel: "silent",
  });
  const browser = await chromium.launch({ executablePath: process.env.GAME_FLOW_TEST_EXECUTABLE, headless: true });
  try {
    const page = await browser.newPage({ viewport: {width: 650, height: 820} });
    page.setDefaultTimeout(3500);
    const errors = [];
    page.on("pageerror", err => { errors.push(err.message); console.error(err.message); });
    await page.route("http://fixture.invalid/**", route => route.fulfill({contentType: "text/html", body:'<!doctype html><div id="root" class="unity-step-panel"></div>'}));
    await page.goto("http://fixture.invalid/");
    await page.addStyleTag({ content: fixture.outputFiles.find(f => f.path.endsWith(".css")).text +
      "body { margin:0; padding:12px; background:var(--bg-panel) } #root {max-width:100%; min-width:0; display:block;}" });
    await page.addScriptTag({ content: fixture.outputFiles.find(f => f.path.endsWith(".js")).text });
    const button = name => page.getByRole("button",{name, exact:true});
    await button("开始识别图片文字").click();
    assert.equal(await button("开始翻译图片文字").count(), 0);
    await button("仅初筛").click();
    await button("复筛").click();
    await button("仅复筛").click();
    await button("普通排版").click();
    await button("AI 重绘").click();
    for (const theme of ["paper","ink"]) for (const width of [640, 360]) {
      await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
      await page.setViewportSize({width, height:820});
      await page.waitForTimeout(100);
      assert.equal(await page.locator(".game-flow-item").count(),3);
      assert.equal(await page.locator(".game-flow-item").evaluateAll(cards => cards.every(card => card.scrollWidth <= card.clientWidth+1)),true);
      if (process.env.SHOW_FLOW && (theme==="paper")===(width===640))
        console.log("SHOT "+(await page.screenshot()).toString("base64"));
    }
    await page.evaluate(()=>window.show("recognize"));
    await button("中止识别图片文字").click();
    await page.evaluate(()=>window.show(null, "text"));
    await button("开始翻译正文").click();
    assert.equal(await page.locator(".game-flow-item").count(),2);
    await page.evaluate(()=>window.show(null, "unity"));
    await button("查看问题").click();
    assert.equal(await page.locator(".game-flow-item").count(),2);
    assert.deepEqual(await page.evaluate(()=>window.calls),["group:filter","filter","refine","render","redraw","stop:recognize","group:screen","quality"]);
    assert.deepEqual(errors,[]);
    console.log("PASS real grouped controls, narrow and wide layout, active stop, independent outputs, text group");
  } finally { await browser.close(); }
}
