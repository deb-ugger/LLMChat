import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import ts from "typescript";

// Drive the workbench's real completion and review handoff with synthetic checkpoints.
const root = fileURLToPath(new URL("../src", import.meta.url));
const workbench = await readFile(new URL("../src/components/GameMosaicWorkbench.tsx", import.meta.url), "utf8");
const tree = ts.createSourceFile("GameMosaicWorkbench.tsx", workbench, ts.ScriptTarget.Latest, true);
let finish, continuation;
function visit(node) {
  if (ts.isPropertyAssignment(node) && node.name.getText(tree) === "finish" && node.getText(tree).includes("onCompleted")) finish = node.initializer;
  if (ts.isCallExpression(node) && node.expression.getText(tree) === "useLayoutEffect" &&
      node.arguments[0]?.getText(tree).includes("pendingDetectionReview")) continuation = node.arguments[0];
  ts.forEachChild(node, visit);
}
visit(tree);
const evaluate = (expression, context) => new Function(...Object.keys(context), "return (" + expression.getText(tree) + ")")(...Object.values(context));
for (const [state, aborted, change, expected] of [
  ["done", false, {}, 1], ["done", true, {}, 0], ["stopped", true, {}, 0], ["error", false, {}, 0],
  ["done", false, { pendingReview: [] }, 0], ["done", false, { gamePath: "other" }, 0],
  ["done", false, { sameScreen: false }, 0], ["done", false, { preferences: { refine: false } }, 0],
  ["done", false, { isBenchmarkRunning: () => true }, 0],
]) {
  const task = { current: { signal: { aborted } } };
  const pendingDetectionReview = { current: null };
  const noop = () => {};
  evaluate(finish, { task, onCompleted: () => { pendingDetectionReview.current = { gamePath: "A", session: "key" }; },
    activeOutput: {}, setBusy: noop, log: noop, title: "", reportedError: "", onBusy: noop })(state);
  let count = 0;
  const review = evaluate(continuation, { pendingDetectionReview, task, gamePath: "A", reviewSessionKey: "key", sameScreen: true,
    screenStatus: { state: "done" }, actionsDisabled: false, preferences: {}, pendingReview: ["selected"],
    isBenchmarkRunning: () => false, refine: () => count++, ...change });
  review();
  review();
  assert.equal(count, expected);
}
console.log("PASS review handoff consumes the committed selection once and respects stops, errors, scope and options");

if (process.env.GAME_FLOW_TEST_PLAYWRIGHT) {
  const { chromium } = createRequire(import.meta.url)(process.env.GAME_FLOW_TEST_PLAYWRIGHT);
  const fixture = await build({
    stdin: { resolveDir: root, loader: "tsx", contents: `
      import { createRoot } from "react-dom/client";
      import { MosaicStepCards } from "./components/game-mosaic/MosaicStepCards";
      import "./styles/foundation.css"; import "./styles/unity.css"; import "./styles/controls.css"; import "./unityOffline.css"; import "./gameMosaic.css";
      const root = createRoot(document.getElementById("root"));
      const measured = {elapsedMs:0,models:{}};
      const meter = { measured, formalMeasurement:measured };
      const record = name => (...args) => window.calls.push([name,...args]);
      window.calls=[];
      window.draw = ({remaining=3,pending=0,review=true,active,paused=false}={}) => {
        const status = (stage,total,left) => ({state:active===stage?"running":left||!total?"pending":"done",completed:total-left,total});
        root.render(<MosaicStepCards configurationKey="example" paneVisible actionsDisabled={!!active} onStop={record("stop")}
          preferences={{scope:"scenes",detector:"grid",refine:review,model:"turbo"}} detectorLabels={{grid:"网格检测",anime:"模型检测"}}
          reviewModels={[]} measurements={{screen:meter,refine:meter,redraw:meter}} now={1}
          screen={{status:status("screen",3,remaining),summary:"网格检测",action:remaining?"开始":"重新",
            targetCount:3,screenedCount:3-remaining,remainingCount:remaining,canClear:true,start:record("screen"),clear:record("clear-all")}}
          refine={{status:status("refine",pending,pending),targetCount:pending,pendingCount:pending,reviewedCount:0,
            canClear:true,start:record("refine"),clear:record("clear-refine")}}
          redraw={{targetCount:2,remainingCount:1,paused,start:record("redraw"),cancel:record("cancel")}}/>);
      };
      window.draw();
    ` }, jsx: "automatic", bundle: true, write: false, platform: "browser", format: "iife", outfile: "fixture.js",
    plugins: [{ name: "offline-mosaic", setup(builder) {
      const replacements = {
        formalWorkflowTargets: "export const formalTaskState=x=>x,useFormalWorkflowTargets=()=>{}",
        gameModelPerformance: "export const gameDuration=()=>'',liveGameModelRates=()=>[]",
        GameFlowSequence: "export const GameFlowPerformance=()=>null",
        gameMosaic: "export const mosaicDefaultSteps={},mosaicEdgeRefineSteps=0,mosaicModelChoices=[],mosaicModelLabels={},mosaicRefineConcurrencyChoices=[1,2],mosaicUsesFixedSteps=()=>false",
        MosaicJasnaConfiguration: "export const MosaicJasnaConfiguration=()=>null",
        ModelFilterSelect: "export const ModelFilterSelect=({value})=><button>{value}</button>",
      };
      for (const [name,contents] of Object.entries(replacements)) {
        builder.onLoad({filter:new RegExp(name + "\\.tsx?$")},()=>({contents,loader:"tsx"}));
      }
    }}],
  });
  const server = await chromium.launchServer({ executablePath: process.env.GAME_FLOW_TEST_EXECUTABLE, headless: true });
  const child = server.process();
  const endpoint = new URL(server.wsEndpoint());
  console.log("Edge", child.pid, "started", new Date().toISOString(), "local port", endpoint.port);
  try {
    const browser = await chromium.connect(server.wsEndpoint());
    const page = await browser.newPage({ viewport: { width: 540, height: 860 } });
    page.setDefaultTimeout(4000);
    page.on("pageerror", error => console.error(error));
    await page.setContent('<style>' + fixture.outputFiles.find(f=>f.path.endsWith(".css")).text +
      'body{margin:0;font-family:Arial,sans-serif}</style><div id="root"></div>');
    await page.addScriptTag({content:fixture.outputFiles.find(f=>f.path.endsWith(".js")).text});
    const click = label => page.getByRole("button",{name:label}).click();
    const call = () => page.evaluate(()=>window.calls.at(-1));
    const draw = async options => page.evaluate(async options => {
      window.draw(options);
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    },options);
    await page.locator(".game-flow-stage-switch").waitFor();
    assert.equal(await page.locator(".game-flow-list > ol > li").count(),2);
    for (const width of [320,540]) {
      await page.setViewportSize({width,height:860});
      assert.ok(await page.locator(".game-mosaic-controls").evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    }
    if (process.env.MOSAIC_PREVIEW) console.log("PREVIEW=" + (await page.screenshot({type:"jpeg",quality:80})).toString("base64"));
    await click(/开始检测/);
    assert.deepEqual(await call(), ["screen",false,true]);
    await click("仅初筛");
    assert.deepEqual(await call(), ["screen"]);
    await click("清理全部");
    assert.deepEqual(await call(), ["clear-all"]);
    await draw({review:false});
    await click(/开始检测/);
    assert.deepEqual(await call(), ["screen",false,false]);
    await draw({remaining:0,pending:2});
    await click(/继续检测/);
    assert.deepEqual(await call(), ["refine"]);
    await click("仅复筛");
    assert.deepEqual(await call(), ["refine",false]);
    await click("清理复筛");
    assert.deepEqual(await call(), ["clear-refine"]);
    await draw({active:"refine",remaining:0,pending:2});
    await click("中止");
    assert.deepEqual(await call(), ["stop","refine"]);
    await draw({active:"screen"});
    await click("中止");
    assert.deepEqual(await call(), ["stop","screen"]);
    await draw({paused:true});
    await click("取消任务");
    assert.deepEqual(await call(), ["cancel"]);
    await page.close();
    await browser.close();
    console.log("PASS detection, single-stage controls, direct review resume, stops and redraw cancellation");
  } finally {
    await server.close();
    assert.ok(child.exitCode !== null || child.signalCode !== null, "browser process did not exit");
    const { createServer } = await import("node:net");
    const socket = createServer();
    await new Promise((resolve,reject) => socket.once("error",reject).listen(Number(endpoint.port),endpoint.hostname,resolve));
    await new Promise(resolve=>socket.close(resolve));
    console.log("Browser exited, temporary port released");
  }
}
