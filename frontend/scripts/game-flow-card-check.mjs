import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";

const src = fileURLToPath(new URL("../src", import.meta.url));
// Isolate card rendering from performance persistence and model services.
const performance = { name: "card-performance-format", setup(builder) {
  builder.onLoad({ filter: /gameModelPerformance\.ts$/ }, async args => ({
    contents: (await readFile(args.path, "utf8")).split("\n").find(line => line.startsWith("export function gameDuration")), loader: "ts",
  }));
} };
const output = await build({
  stdin: { contents: "export {GameFlowCard} from './components/GameFlowCard'; export {UnityTranslationProgress} from './components/UnityTranslationProgress'; export {createRedrawSamplingTracker} from './gameRedrawSampling';", resolveDir: src, loader: "tsx" },
  jsx: "automatic", bundle: true, write: false, platform: "node", format: "esm", packages: "external", plugins: [performance],
  loader: { ".css": "empty" },
});
const code = output.outputFiles[0].text.replace(/from "(react(?:\/[^" ]+)?|react-dom(?:\/[^" ]+)?)"/g,
  (_, name) => `from ${JSON.stringify(import.meta.resolve(name))}`);
const { GameFlowCard, UnityTranslationProgress, createRedrawSamplingTracker } = await import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
const first = "qwen3-vl:2b-instruct", second = "qwen3.5:4b", file = "Dungeon_C.png";
const meter = model => ({ model, concurrency: 2, tokens: 100, requestMs: 1000, generationTokens: 100, generationMs: 500, requests: 1 });
const measured = { elapsedMs: 10000, models: { first: meter(first), second: meter(second) } };
const base = { title: "复筛打码图片", state: "running", groupedParameters: true, label: "正在处理", elapsed: "00:02:00",
  disclosure: { expanded: false, toggle() {} }, progress: { sample: file, current: 18, total: 663, remainingMs: 60000, configuration: { current: 1, total: 1 } },
  statusLine: second + " · " + file + " · 合并复核 · 3 个候选 · 等待模型返回",
  foldedSummary: { models: [first, second] }, stepMeasurement: measured };
const render = patch => renderToStaticMarkup(createElement(GameFlowCard, { ...base, ...patch }));
const failures = [];
const check = (condition, message) => { if (!condition) failures.push(message); };
for (const expanded of [false, true]) {
  const notice = "筛选配置已修改，下次运行使用新配置。";
  const html = render({ state: "done", headerSummary: "按语言规则筛选", configurationNotice: notice,
    disclosure: { expanded, toggle() {} } });
  check(html.includes(notice), "configuration notice renders its complete text");
  check(!html.split("</header>")[0].includes(notice), "notice does not compete with header actions");
  check(html.indexOf(notice) < html.indexOf('<div id='), "notice stays visible outside collapsed details");
  check(html.split("按语言规则筛选").length === 2, "the summary is rendered once");
}
const active = html => html.match(/game-flow-fold-lane is-active[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? "";
check(active(render({})).includes(second), "waiting refinement must show the current model, not the sample filename");
check(active(render({})).includes("200.0"), "the current model retains its pure-generation rate");
check(active(render({ statusLine: first + " · " + file })).includes(first), "model changes follow the status line");
check(active(render({ statusLine: "候选区域准备 · 18/663 张", progress: { ...base.progress, sample: "准备图片" } })).includes(first),
  "preparation status must not create a fake model lane");
check(active(render({ stepMeasurement: { ...measured, models: { first: meter(first) } } })).includes(second),
  "configured models remain available before their first completed request");
for (const state of ["done", "stopped", "error"]) for (const expanded of [false, true]) {
  check(render({ state, disclosure: { expanded, toggle() {} } }).includes("game-flow-elapsed"), `${state} retains elapsed time when expanded=${expanded}`);
}
const stageDetails = createElement(UnityTranslationProgress, {
  progress: { detail: "内部步骤样本", translation: { last: { id: "4528@809:0", failed: true },
    active: [{ id: "1", phase: "translating" }, { id: "2", phase: "translating" }, { id: "3", phase: "saving" }] } },
  running: true, overview: "stages", onLocate() {},
});
const bodyCard = (expanded, patch = {}) => render({ title: "翻译正文", textTranslation: true,
  progress: { current: 10, total: 22, unit: "条", sample: "内部步骤样本", details: stageDetails }, statusLine: "内部步骤样本",
  foldedSummary: { completed: 8, failed: 2, models: [first, second], concurrency: 2 },
  configuration: "正文配置样本", performance: "模型性能样本", disclosure: { expanded, toggle() {} }, ...patch });
for (const expanded of [false, true]) {
  const body = bodyCard(expanded);
  const start = body.indexOf('class="game-flow-inline-progress"');
  const detail = body.indexOf("<div id=", body.indexOf("</header>"));
  const stages = body.indexOf('<ul class="game-text-progress-stages is-inline"');
  check(start >= 0 && body.lastIndexOf('class="game-flow-inline-progress"') === start &&
    body.includes('role="progressbar"') && body.includes("45.5%") && body.includes("10 / 22") && body.includes("失败 2 条"),
    `translation renders one progress bar with processed and failed counts when expanded=${expanded}`);
  check(!body.includes("内部步骤样本") && !body.includes("game-flow-fold-model-row") && !body.includes('class="game-flow-progress"'),
    `translation hides raw status and avoids duplicate progress layouts when expanded=${expanded}`);
  check(stages > detail && (body.match(/<li data-active="/g)?.length === 4) &&
    body.includes('aria-label="2 项">2</b>') && body.includes('aria-label="1 项">1</b>') && !body.includes("最近已处理"),
    "the details contain four live stages with counts for the active stages only");
  if (expanded) check(detail < start && start < stages && stages < body.indexOf("模型性能样本") &&
    body.indexOf("模型性能样本") < body.indexOf("正文配置样本") && body.indexOf("正文配置样本") < body.indexOf("</article>"),
    "expanded progress, performance and configuration stay together in that order");
  else check(start < detail && /<div id="[^"]+" hidden="">/.test(body) && !body.includes("正文配置样本"),
    "folded progress stays visible above the hidden details");
}
for (const state of ["error", "stopped", "done"]) {
  const body = bodyCard(false, { state, progress: { current: 19, total: 22, unit: "条" },
    foldedSummary: { completed: 2, failed: 17, models: [first, second], concurrency: 2 } });
  check(body.includes("已处理 19 / 22 条") && body.includes("失败 17 条") && !body.includes("并发") &&
    !body.includes("game-flow-inline-progress") && !body.includes(first) && !body.includes(second),
    `${state} translation keeps only the processed and failed counts in the folded summary`);
}
const engineDetail = renderToStaticMarkup(createElement(UnityTranslationProgress, {
  progress: { detail: "内部步骤样本", translation: { last: { id: "4528@809:0", failed: true } },
    engineStats: [{ id: "bing", characters: 27 }] },
  running: true, failure: "正文翻译错误样本", overview: "none", onLocate() {},
}));
check(engineDetail.includes("27 字符") && engineDetail.includes("正文翻译错误样本") &&
  !/最近已处理|正文处理步骤|内部步骤样本/.test(engineDetail),
  "body progress still exposes engine statistics and errors");
const scan = render({ title: "扫描资源", groupedParameters: false, state: "running",
  progress: { current: 45, total: 80, unit: "个", remainingMs: 40000, sample: "assets.bundle" },
  disclosure: { expanded: true, toggle() {} } });
check(scan.includes('class="game-flow-inline-progress"') && scan.includes("45 / 80") && scan.includes("assets.bundle") &&
  scan.includes("预计剩余") && !scan.includes('class="game-flow-progress"'),
  "non-translation cards reuse the compact bar and retain the sample and remaining time");

const redrawProgress = { percent: 43, count: "已完成 14 / 34 张 · 失败 3 张", sample: "marker01.png · 区域 2 / 8 · 纹理面板" };
const redrawCard = (expanded, sampling) => render({ title: "AI 风格重绘", statusLine: undefined, liveModelRates: new Map([[second, 56.9]]),
  progress: { ...redrawProgress, sampling }, disclosure: { expanded, toggle() {} } });
for (const expanded of [false, true]) {
  const sampling = redrawCard(expanded, { current: 4, total: 16, stepsPerSecond: .0625 });
  check((sampling.match(/class="game-flow-sampling"/g)?.length === 1) && sampling.includes("4 / 16") &&
    sampling.includes("0.0625 步/s") && sampling.includes(redrawProgress.sample) && !sampling.includes("tok/s"),
    `redraw replaces live tokens with sampling metrics when expanded=${expanded}`);
}
check(redrawCard(false).includes("56.9 tok/s"), "folded redraw shows the active text model's live rate");
check(redrawCard(true, { current: 1, total: 16 }).includes("实时速度 <b>—</b>"), "one sampling event does not give a rate");

let clock = 12_000;
const samplingTracker = createRedrawSamplingTracker(() => clock);
const sample = (current, region = 2) => samplingTracker(`区域 ${region} / 8 · 纹理面板 · 采样 ${current} / 16`)?.sampling;
assert.deepEqual(sample(1), { current: 1, total: 16, stepsPerSecond: undefined });
clock += 400;
assert.equal(sample(2).stepsPerSecond, 2.5);
clock += 200;
assert.equal(sample(2).stepsPerSecond, 2.5);
clock += 600;
assert.equal(sample(4).stepsPerSecond, 2.5);
assert.equal(sample(1, 3).stepsPerSecond, undefined);
assert.equal(samplingTracker("区域 3 / 8 · 纹理面板 · 正在解码重绘结果"), undefined);
assert.equal(sample(3, 3).stepsPerSecond, undefined);

const meterBundle = await build({
  stdin: { contents: 'export * from "./gameModelPerformance"; export { runModelRequest } from "./llmRuntime";', resolveDir: src, loader: "ts" },
  bundle: true, write: false, format: "esm", platform: "node",
  define: { "import.meta.env.VITE_API_BASE": '""' },
  plugins: [{ name: "isolated-live-rate", setup(builder) {
    builder.onLoad({ filter: /gameModelPerformance\.ts$/ }, async args => ({
      contents: await readFile(args.path, "utf8") + "\nexport const activeOrigins = () => gates.size;", loader: "ts",
    }));
    const replacements = {
      "@tauri-apps/api/core": 'export const isTauri=()=>false;export const invoke=async()=>{};',
      "./gameBenchmarkWindow": 'export const isGameBenchmarkWindow=false;',
      "./runtimeLog": 'export const logRuntimeError=()=>{};',
      "./systemPerformance": 'export const startSystemPerformanceRun=async()=>{};export const stopSystemPerformanceRun=async()=>{};',
    };
    builder.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(replacements, path) ? { path, namespace: "live-rate-fixture" } : undefined);
    builder.onLoad({ filter: /.*/, namespace: "live-rate-fixture" }, ({ path }) => ({ contents: replacements[path] }));
  } }],
});
const history = new Map();
globalThis.localStorage = { getItem: key => history.get(key) ?? null, setItem: (key, value) => history.set(key, value),
  removeItem: key => history.delete(key), key: i => [...history.keys()][i], get length() { return history.size; } };
globalThis.window = new EventTarget();
const tracker = await import("data:text/javascript;base64," + Buffer.from(meterBundle.outputFiles[0].text).toString("base64"));
const cancelled = AbortSignal.abort();
for (let id = 0; id < 100; id++) {
  await assert.rejects(tracker.acquireLocalModel("cancelled-" + id, first, 1, cancelled), { name: "AbortError" });
}
assert.equal(tracker.activeOrigins(), 0);
const releaseFirst = await tracker.acquireLocalModel("server", first, 1);
const waiting = new AbortController();
const cancelledWait = tracker.acquireLocalModel("server", first, 1, waiting.signal);
waiting.abort();
await assert.rejects(cancelledWait, { name: "AbortError" });
const nextLease = tracker.acquireLocalModel("server", second, 1);
releaseFirst();
const releaseSecond = await nextLease;
releaseFirst();
assert.equal(tracker.activeOrigins(), 1, "old releases cannot remove the next active request");
releaseSecond();
assert.equal(tracker.activeOrigins(), 0);
console.log("PASS pre-cancelled model origins, queued cancellation, handoff and final release");
const scope = "live-rate-fixture", step = "translate";
const request = { performanceScope: scope, performanceStep: step, llmConcurrency: 2 };
tracker.beginGameStep(scope, step, {});
try {
  const finishFirst = tracker.trackGameModel(request, first);
  const finishSecond = tracker.trackGameModel(request, first);
  const finishOther = tracker.trackGameModel(request, second);
  const rates = () => tracker.liveGameModelRates(scope, step);
  assert.equal(rates()?.get(first), undefined);
  tracker.recordGameRequest(request, first, 80, 2000);
  finishFirst("succeeded");
  assert.equal(rates()?.get(first), 40);
  assert.equal(rates()?.get(second), undefined);
  tracker.recordGameRequest(request, first, 20, 2000, undefined, undefined, undefined, false);
  assert.equal(rates()?.get(first), 40);
  finishSecond("failed");
  assert.equal(rates()?.get(first), undefined);
  finishOther("cancelled");
} finally { tracker.finishGameStep(scope, true); }
assert.equal(tracker.liveGameModelRates(scope, step), undefined);

for (const redrawScope of ["rpg-fixture:images", "unity-fixture:unity:images"]) {
  const selection = {};
  tracker.rememberPromptSelection(selection, redrawScope.replace(/:images$/, ""));
  tracker.beginGameStep(redrawScope, "redraw", {});
  try {
    const classify = tracker.gameModelExecution(selection, "redrawClassify", first);
    for (const role of ["recognize", "image", "review"]) {
      const model = role === "recognize" ? first : second;
      const context = tracker.gameModelExecution(selection, role, model);
      assert.equal(tracker.gameRequestTaskId(context), tracker.gameRequestTaskId(classify));
      const finish = tracker.trackGameModel(context, model);
      assert.equal(tracker.isGameModelRoleActive(redrawScope, "redraw", role, model), true);
      tracker.recordGameRequest(context, model, 114, 2000);
      assert.equal(tracker.liveGameModelRates(redrawScope, "redraw").get(model), 57);
      finish("succeeded");
      assert.equal(tracker.liveGameModelRates(redrawScope, "redraw").has(model), false);
      const finishNext = tracker.trackGameModel(context, model);
      assert.equal(tracker.liveGameModelRates(redrawScope, "redraw").get(model), 57);
      finishNext("cancelled");
    }
    assert.equal(Object.keys(tracker.stepPerformance(redrawScope, "redraw").models).length, 2);
    assert.deepEqual(tracker.stepPerformance(redrawScope, "recognize").models, {});
    assert.deepEqual(tracker.stepPerformance(redrawScope, "translate").models, {});
  } finally { tracker.finishGameStep(redrawScope, true); }
}

const roleScope = "role-fixture:unity:images";
const modelFor = (gameRole, performanceStep = "translate") => ({
  performanceScope: roleScope, performanceStep, gameRole, model: first, llmConcurrency: 1, apiUrl: "http://127.0.0.1:11521",
});
const roleActive = role => tracker.isGameModelRoleActive(roleScope, "translate", role, first);
tracker.beginGameStep(roleScope, "translate", {});
try {
  let resolveFirst, enterFirst, enterSecond;
  const firstEntered = new Promise(resolve => { enterFirst = resolve; });
  const secondEntered = new Promise(resolve => { enterSecond = resolve; });
  const firstResult = new Promise(resolve => { resolveFirst = resolve; });
  const firstRequest = tracker.runModelRequest(modelFor("image"), undefined, () => {
    enterFirst();
    return firstResult;
  });
  await firstEntered;
  const secondRequest = tracker.runModelRequest(modelFor("layout", "render"), undefined, async () => {
    enterSecond();
    assert.equal(roleActive("image"), false);
    assert.equal(roleActive("layout"), true);
    assert.equal(tracker.isGameModelRoleActive(roleScope, "render", "layout", first), false);
    return { ok: false };
  });
  assert.equal(roleActive("image"), true);
  assert.equal(roleActive("layout"), false, "a queued request must not activate its model controls");
  resolveFirst({ ok: true });
  await firstRequest;
  await secondEntered;
  await secondRequest;
  assert.equal(roleActive("layout"), false, "a failed request must clear its model controls");

  let events = 0;
  const countEvent = () => { events++; };
  window.addEventListener("llmchat-game-performance", countEvent);
  const finishImage = tracker.trackGameModel(modelFor("image"), first);
  const finishLayout = tracker.trackGameModel(modelFor("layout", "render"), first);
  assert.equal(events, 2, "a second role using the same model and concurrency must still publish its start");
  finishImage("succeeded");
  assert.equal(events, 3, "a role must publish its end while another role uses the same model");
  assert.equal(roleActive("image"), false);
  assert.equal(roleActive("layout"), true);
  window.removeEventListener("llmchat-game-performance", countEvent);

  tracker.finishGameStep(roleScope);
  assert.equal(roleActive("layout"), false);
  tracker.beginGameStep(roleScope, "translate", {});
  const finishNewLayout = tracker.trackGameModel(modelFor("layout", "render"), first);
  finishLayout("cancelled");
  assert.equal(roleActive("layout"), true, "a completion from before a stop must not clear a resumed request");
  finishNewLayout("cancelled");
  assert.equal(roleActive("layout"), false);
} finally { tracker.finishGameStep(roleScope, true); }

check(!render({ state: "pending", benchmark: { state: "paused", elapsedMs: 120000, sample: file, sampleCurrent: 18, sampleTotal: 663 } })
  .includes("game-flow-folded-compact"), "paused tests must not retain a running compact progress display");
check(!active(render({ stepMeasurement: { elapsedMs: 10000, models: { second: { model: second, tokens: 100, requestMs: 1000 } } } }))
  .includes("纯生成"), "request-average throughput must not be labelled pure generation");
const compact = html => html.split('class="game-flow-folded-compact"')[1]?.split("<div id=")[0] ?? "";
const preparedHtml = compact(render({ progress: { ...base.progress, phase: "prepare", prepared: 407 }, statusLine: "扫描复筛候选区域…" }));
check(preparedHtml.includes("game-flow-fold-prep-label") && preparedHtml.includes("407"), "prepare phase shows its own count");
check(!preparedHtml.includes("game-flow-progress-pct") && !preparedHtml.includes("game-flow-fold-model-row"), "prepare phase has neither percent text nor model row");
check(!preparedHtml.includes(first) && !preparedHtml.includes(second), "prepare phase does not announce a model lane");
check(!render({ progress: { ...base.progress, phase: "prepare", prepared: 407 } }).includes("game-flow-timing-sep"), "prepare phase omits remaining time");
const runHtml = compact(render({ progress: { ...base.progress, phase: "run", prepared: 407 } }));
check(runHtml.indexOf("game-flow-fold-model-row") < runHtml.indexOf("game-flow-fold-primary"), "formal model row precedes the progress bar");
check(!runHtml.split('class="game-flow-fold-secondary"')[1]?.includes('class="game-flow-fold-model"'), "bottom row no longer contains the model");
const statusText = runHtml.match(/class="game-flow-fold-status"[^>]*>(.*?)<\/span>/)?.[1];
check(statusText?.startsWith(file) && !statusText.includes(second), "bottom status strips only the current model prefix");
check(compact(render({ statusLine: "等待模型资源", progress: { ...base.progress, phase: "run" } })).includes("等待模型资源"), "non-model status prefixes remain intact");

// Exercise the caller's actual phase/field mapping without starting a model or a workbench.
const caller = ts.createSourceFile("MosaicStepCards.tsx", await readFile(new URL("../src/components/game-mosaic/MosaicStepCards.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
let prepareDeclaration, progressAttribute, summaryDeclaration;
function visit(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(caller) === "preparing") prepareDeclaration = node;
  if (ts.isVariableDeclaration(node) && node.name.getText(caller) === "headerSummary") summaryDeclaration = node;
  if (ts.isJsxAttribute(node) && node.name.getText(caller) === "progress") progressAttribute = node;
  ts.forEachChild(node, visit);
}
visit(caller);
const compile = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None, jsx: ts.JsxEmit.React } }).outputText;
const callerProgress = new Function("id", "running", "status", "sample", "processed", "percent", "remainingMs", "successRate",
  compile("const " + prepareDeclaration.getText(caller) + "; return " + progressAttribute.initializer.expression.getText(caller) + ";"));
const status = { prepared: 407, total: 663, completed: 18, processed: 18, parameters: [{}] };
const preparing = callerProgress("refine", true, status, file, 18, 18 / 663 * 100, 60000, 0);
check(preparing.phase === "prepare" && preparing.current === 407 && preparing.prepared === 407 && preparing.completed === 18,
  "refine caller switches progress to preparation without changing inference completion count");
check(preparing.remainingMs === undefined, "refine caller omits preparation ETA");
const inference = callerProgress("refine", true, { ...status, prepared: 663 }, file, 18, 18 / 663 * 100, 60000, 0);
check(inference.phase === "run" && inference.current === 18 && inference.remainingMs === 60000, "prepared=total switches back to inference progress");
for (const id of ["screen", "redraw"]) {
  const other = callerProgress(id, true, status, file, 18, 18 / 663 * 100, 60000, 0);
  check(other.phase === undefined && other.prepared === undefined && other.current === 18, id + " cannot enter refine preparation");
}
const summary = new Function("id", "running", "benchmark", "refineSelection", compile("return " + summaryDeclaration.initializer.getText(caller) + ";"));
check(summary("refine", true, undefined, "已勾选 663 张") === undefined, "running refinement has no preparation header summary");
check(summary("refine", false, undefined, "已勾选 663 张") === "已勾选 663 张", "idle refinement retains the selection summary");

const sequence = ts.createSourceFile("GameFlowSequence.tsx", await readFile(new URL("../src/components/GameFlowSequence.tsx", import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
const declarations = new Map();
function visitSequence(node) {
  if (ts.isVariableDeclaration(node) && ["stepConfiguration", "toggle"].includes(node.name.getText(sequence))) {
    declarations.set(node.name.getText(sequence), node.initializer.getText(sequence));
  }
  ts.forEachChild(node, visitSequence);
}
visitSequence(sequence);
const configurationFor = new Function("expanded", "renderConfiguration", "step",
  compile("return " + declarations.get("stepConfiguration") + ";"));
const toggleCard = new Function("expanded", "expansion", "expansionId", "step",
  compile("return " + declarations.get("toggle") + ";"));
for (const forms of [{ translate: "正文配置", review: "语义复核配置" }, { filter: "筛选设置", refine: "复筛设置" }]) {
  const [firstStep, secondStep] = Object.keys(forms);
  const expandedSteps = { [firstStep]: true, [secondStep]: false };
  const expansion = { setExpanded: (id, value) => { expandedSteps[id] = value; } };
  const toggle = id => toggleCard(expandedSteps[id], expansion, step => step.id, { id })();
  const contents = id => configurationFor(expandedSteps[id], step => forms[step], { id });
  toggle(secondStep);
  assert.deepEqual([contents(firstStep), contents(secondStep)], [forms[firstStep], forms[secondStep]]);
  toggle(secondStep);
  assert.deepEqual([contents(firstStep), contents(secondStep)], [forms[firstStep], false]);
  toggle(secondStep);
  toggle(firstStep);
  assert.deepEqual([contents(firstStep), contents(secondStep)], [false, forms[secondStep]]);
}

if (process.env.GAME_FLOW_TEST_PLAYWRIGHT) {
  const { createRequire } = await import("node:module");
  const { chromium } = createRequire(import.meta.url)(process.env.GAME_FLOW_TEST_PLAYWRIGHT);
  const fixture = await build({
    stdin: { resolveDir: src, loader: "tsx", contents: `
      import React,{useState} from 'react'; import{createRoot}from'react-dom/client';
      import{GameFlowCard,GameFlowNumberChip}from'./components/GameFlowCard';
      import './styles/foundation.css'; import './styles/unity.css'; import './unityOffline.css';
      const first=${JSON.stringify(first)},second=${JSON.stringify(second)},file=${JSON.stringify(file)};
      const meter=model=>({model,concurrency:2,tokens:100,requestMs:1000,generationTokens:100,generationMs:500,requests:1});
      window.edits=[];
      function Fixture(){
        const [options,setOptions]=useState({expanded:false,model:second,width:600,single:false,unknown:false,state:'running',phase:'run'});
        window.setCard=patch=>setOptions(value=>({...value,...patch}));
        const models=options.single?{second:meter(second)}:{first:meter(first),second:meter(second)};
        return <div style={{width:options.width,maxWidth:'100%'}}><GameFlowCard title={options.noticeTitle || "复筛打码图片"} state={options.state}
          label={options.notice ? "已完成" : "正在处理"} current groupedParameters elapsed="00:02:00" stepMeasurement={{elapsedMs:10000,models}}
          headerSummary={options.notice ? '按语言规则筛选' : undefined}
          configurationNotice={options.notice ? options.noticeText : undefined}
          disclosure={{expanded:options.expanded,toggle:()=>setOptions(value=>({...value,expanded:!value.expanded}))}}
          progress={options.notice ? undefined : {phase:options.phase,prepared:options.phase==='prepare'?407:663,sample:file,current:options.unknown?undefined:18,total:options.unknown?undefined:663,remainingMs:60000,configuration:{current:1,total:1}}}
          foldedSummary={{models:Object.values(models).map(value=>value.model)}}
          statusLine={options.phase==='prepare'?'扫描复筛候选区域…':options.model+' · '+file+' · 合并复核 · 3 个候选 · 等待模型返回'}
          performance={<table aria-label="模型性能"><tbody><tr><td>模型性能</td></tr></tbody></table>}
          actions={options.notice ? <><button type="button" className="unity-btn">重新筛选</button><button type="button" className="unity-btn">清理</button></>
            : <button type="button" className="unity-btn">中止</button>} />
          {options.controls&&<div>
            <GameFlowNumberChip label="置信度" ariaLabel="数字置信度" value={options.number??50} min={0} max={100} disabled={options.disabled}
              onChange={value=>{window.edits.push(['number',value]);setOptions(previous=>({...previous,number:value}));}}/>
            <GameFlowNumberChip label="并发" ariaLabel="测试并发" choices={[1,2,4]} unit="路" value={options.lanes??1} disabled={options.disabled}
              onChange={value=>{window.edits.push(['lanes',value]);setOptions(previous=>({...previous,lanes:value}));}}/>
          </div>}
        </div>;
      }
      createRoot(document.getElementById('root')).render(<Fixture/>);
    ` }, jsx: "automatic", bundle: true, write: false, platform: "browser", format: "iife", outfile: "card.js", plugins: [performance],
  });
  const browser = await chromium.launch({ executablePath: process.env.GAME_FLOW_TEST_EXECUTABLE, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.setContent(`<style>${fixture.outputFiles.find(file => file.path.endsWith(".css")).text}
      body{margin:20px;font-family:Arial,sans-serif} .game-flow-item{margin:0}
    </style><div id="root"></div>`);
    await page.addScriptTag({ content: fixture.outputFiles.find(file => file.path.endsWith(".js")).text });
    await page.waitForFunction(() => window.setCard);
    const headerHeights = new Map();
    for (const theme of ["paper", "ink"]) for (const width of [320, 480, 760]) for (const single of [false, true]) for (const phase of ["prepare", "run"]) {
      await page.evaluate(({ theme, width, single, phase }) => {
        document.documentElement.dataset.theme = theme; window.setCard({ width, single, phase, expanded: false, unknown: false });
      }, { theme, width, single, phase });
      await page.locator(phase === "prepare" ? ".game-flow-fold-prep-label" : ".game-flow-fold-model-row").waitFor({ state: "visible" });
      const layout = await page.locator(".game-flow-folded-compact").evaluate(element => {
        const bar=element.querySelector('.game-flow-progress-bar'),fill=bar.querySelector('i'),stats=element.querySelector('.game-flow-fold-stats');
        const row=element.querySelector('.game-flow-fold-secondary'),modelRow=element.querySelector('.game-flow-fold-model-row'),lane=modelRow?.querySelector('.is-active'),model=lane?.querySelector('.game-flow-fold-model'),speed=lane?.querySelector('.game-flow-fold-speed');
        const b=bar.getBoundingClientRect(),s=stats.getBoundingClientRect(),m=model?.getBoundingClientRect(),v=speed?.getBoundingClientRect(),l=lane?.getBoundingClientRect();
        return {barWidth:b.width,barHeight:b.height,barColor:getComputedStyle(bar).backgroundColor,fillImage:getComputedStyle(fill).backgroundImage,
          fillWidth:fill.getBoundingClientRect().width,barRight:b.right,statsLeft:s.left,modelCenter:m&&m.y+m.height/2,speedCenter:v&&v.y+v.height/2,
          speedRight:v?.right,laneRight:l?.right,overflow:element.scrollWidth-element.clientWidth,model:model?.textContent,
          cardOverflow:element.closest('article').scrollWidth-element.closest('article').clientWidth,
          modelBottom:modelRow?.getBoundingClientRect().bottom,barTop:b.top,bottomModels:row.querySelectorAll('.game-flow-fold-model').length,
          hasPercent:!!stats.querySelector('.game-flow-progress-pct'),hasPreparation:!!stats.querySelector('.game-flow-fold-prep-label'),counts:stats.textContent,
          progressPercent:Number(bar.getAttribute('aria-valuenow')),speedFontSize:speed&&parseFloat(getComputedStyle(speed).fontSize),
          status:row.querySelector('.game-flow-fold-status')?.textContent,headerHeight:element.previousElementSibling.getBoundingClientRect().height};
      });
      const label = `${theme}, ${width}px, ${single ? "single" : "dual"}`;
      check(layout.barWidth >= 48 && layout.barHeight === 7, "visible progress geometry: " + label);
      check(layout.barColor !== "rgba(0, 0, 0, 0)" && layout.fillImage !== "none", "progress track and fill have visible paint: " + label);
      check(layout.fillWidth > 0 && layout.barRight <= layout.statsLeft, "progress fill and stats remain separate: " + label);
      check(layout.overflow <= 1 && layout.cardOverflow <= 1 && layout.bottomModels === 0, "card and bottom status row fit without model duplication: " + label);
      if (phase === "prepare") {
        check(layout.hasPreparation && !layout.hasPercent && !layout.model && layout.counts.includes("407"), "preparation has count only: " + label);
        check(Math.abs(layout.progressPercent-407/663*100) < .01, "prepare bar uses prepared count: " + label);
        headerHeights.set(label, layout.headerHeight);
      } else {
        check(Math.abs(layout.modelCenter-layout.speedCenter) < 1 && Math.abs(layout.speedRight-layout.laneRight) < 1, "model/rate alignment: " + label);
        check(layout.model === second && layout.modelBottom <= layout.barTop, "model row is above progress: " + label);
        check(layout.speedFontSize === 10.5 && Math.abs(layout.progressPercent-18/663*100) < .01, "model row retains compact type and inference progress: " + label);
        check(layout.status.startsWith(file) && !layout.status.includes(second), "bottom status has no repeated model: " + label);
        check(Math.abs(layout.headerHeight-headerHeights.get(label)) <= 1 && layout.headerHeight <= 38,
          "both phases share a compact header height: " + label + ` (${headerHeights.get(label)} / ${layout.headerHeight})`);
      }
    }
    await page.evaluate(model => window.setCard({ width: 600, single: false, model }), first);
    await page.waitForTimeout(400);
    check((await page.locator(".game-flow-fold-lane.is-active").textContent()).includes(first), "browser model lane switches correctly");
    check(await page.locator('.game-flow-fold-lane:not(.is-active)[aria-hidden="true"]').count() === 1, "inactive lanes are hidden from assistive technology");
    await page.emulateMedia({ reducedMotion: "reduce" });
    check(await page.locator(".game-flow-fold-lane.is-active").evaluate(element => getComputedStyle(element).transitionDuration) === "0s", "reduced motion disables model transitions");
    await page.getByRole("button", { name: "展开复筛打码图片详情", exact: true }).click();
    check(await page.locator(".game-flow-inline-progress").isVisible(), "expanded progress remains visible");
    check(await page.getByRole("table", { name: "模型性能" }).isVisible(), "expanded performance remains visible");
    check(!(await page.locator(".game-flow-inline-progress-stats").textContent()).includes("预计剩余"), "remaining time is not duplicated in expanded progress");
    await page.evaluate(() => window.setCard({ expanded: false, unknown: true }));
    await page.locator(".game-flow-fold-bar .is-indeterminate").waitFor({ state: "visible" });
    check(await page.locator(".game-flow-fold-bar .is-indeterminate").count() === 1, "unknown totals retain indeterminate progress");
    for (const theme of ["light", "ink"]) for (const width of [320, 650]) for (const expanded of [false, true]) {
      const noticeText = "筛选配置已修改，下次运行使用新配置。";
      await page.evaluate(({ theme, width, expanded, noticeText }) => {
        document.documentElement.dataset.theme = theme;
        window.setCard({ notice: true, noticeTitle: "筛选文本", noticeText, state: "done", width, expanded });
      }, { theme, width, expanded, noticeText });
      await page.waitForTimeout(60);
      const note = page.locator(".game-flow-configuration-note-text");
      check(await note.isVisible() && await note.textContent() === noticeText, `notice text visible: ${theme}, ${width}px, expanded=${expanded}`);
      const geometry = await page.locator(".game-flow-configuration-row").evaluate(row => {
        const card = row.closest("article"), note = row.querySelector(".game-flow-configuration-note");
        return { overflow: card.scrollWidth - card.clientWidth, clipped: note.scrollWidth - note.clientWidth,
          rowTop: row.getBoundingClientRect().top, headerBottom: card.querySelector("header").getBoundingClientRect().bottom };
      });
      check(geometry.overflow <= 1 && geometry.clipped <= 1 && geometry.rowTop >= geometry.headerBottom,
        `notice wraps below header without clipping: ${theme}, ${width}px, expanded=${expanded}`);
    }
    if (process.env.GAME_FLOW_NOTICE_SCREENSHOT) {
      await page.evaluate(() => {
        document.documentElement.dataset.theme = "light";
        window.setCard({ width: 650, expanded: false, notice: true, state: "done" });
      });
      await page.waitForTimeout(60);
      await page.locator("article").screenshot({ path: process.env.GAME_FLOW_NOTICE_SCREENSHOT });
    }
    await page.evaluate(() => window.setCard({ notice: false, state: "running" }));
    await page.evaluate(() => window.setCard({ controls: true }));
    const number = page.getByRole('spinbutton', {name:'数字置信度',exact:true});
    await number.waitFor({state:'visible'});
    await number.fill('75'); await number.press('Tab');
    check(JSON.stringify(await page.evaluate(()=>window.edits))===JSON.stringify([['number',75]]),'numeric input commits valid value on blur');
    for(const invalid of ['150','']){
      await number.fill(invalid);await number.press('Tab');
      await page.waitForFunction(()=>document.querySelector('input[aria-label="数字置信度"]').value==='75');
      check((await page.evaluate(()=>window.edits)).length===1,'invalid numeric drafts keep the committed value');
    }
    await number.fill('12');await number.press('Escape');
    check(await number.inputValue()==='75','Escape restores numeric value');
    const lanes=page.getByRole('combobox',{name:'测试并发',exact:true});
    check(await lanes.locator('option').count()===3&&await lanes.locator('option').last().textContent()==='4 路','discrete numeric choices show every option with its unit');
    await lanes.selectOption('4');
    check(JSON.stringify(await page.evaluate(()=>window.edits.at(-1)))===JSON.stringify(['lanes',4]),'discrete numeric control preserves change binding');
    check(await page.locator('datalist').count()===0,'numeric controls have no filtered suggestion popup');
    await page.evaluate(()=>window.setCard({disabled:true}));
    check(await number.isDisabled()&&await lanes.isDisabled(),'numeric controls preserve disabled state');
    await page.evaluate(()=>window.setCard({controls:false}));
    check(errors.length === 0, "browser has no runtime errors: " + errors.join(", "));
    if (process.env.GAME_FLOW_SCREENSHOT) {
      await page.evaluate(() => window.setCard({ unknown: false, model: "qwen3.5:4b" }));
      await page.locator(".game-flow-fold-bar [aria-valuenow]").waitFor({ state: "visible" });
      await page.waitForTimeout(450);
      await page.screenshot({ path: process.env.GAME_FLOW_SCREENSHOT });
      await page.evaluate(() => window.setCard({ phase: "prepare" }));
      await page.locator(".game-flow-fold-prep-label").waitFor({ state: "visible" });
      await page.waitForTimeout(450);
      await page.screenshot({ path: process.env.GAME_FLOW_SCREENSHOT.replace(/\.png$/, ".prepare.png") });
    }
  } finally { await browser.close(); }
}
assert.deepEqual(failures, [], "Game flow card regressions:\n" + failures.join("\n"));
console.log("Game flow card checks passed: compact layout, model/rate display, timing and expanded/paused states.");
