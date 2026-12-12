import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { setTimeout as delay } from "node:timers/promises";

function source(path: string) {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

function section(text: string, from: string, to: string) {
  const start = text.indexOf(from);
  const end = text.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start, "Production section must exist: " + from);
  return text.slice(start, end);
}

function production(text: string, names: string) {
  const body = text.replace(/^import .*;\r?$/gm, "").replace(/^export /gm, "");
  const code = stripTypeScriptTypes("function load(deps) { const {" + names + "} = deps;\n" + body + "\n}", { mode: "transform" });
  return new Function(code + "\nreturn load;")();
}

const dropSource = section(source("../src/unityLastGame.ts"),"export function gameSelectionDropPath", "export type RecentUnityGame");
const {gameSelectionDropPath,openDroppedGameDirectly} = production(dropSource + "\nreturn {gameSelectionDropPath,openDroppedGameDirectly};","")({});
assert.equal(gameSelectionDropPath([], "file:///E:/game%20test/main.exe"), "E:/game test/main.exe");
assert.equal(gameSelectionDropPath([], "file://server/games/main.exe"), "\\\\server\\games\\main.exe");
assert.equal(openDroppedGameDirectly("main.EXE"), true);
assert.throws(()=>gameSelectionDropPath([{},{}], ""), /一次/);
const patchSource = section(source("../src/unityWorkflow.ts"),"export type GamePatchWorkflow","export function isGameDeploymentComplete");
const { canGenerateTextPatch } = production(patchSource + "\nreturn { canGenerateTextPatch };", "")({});
const draft = { sourcePath: "fixture", ready: false, changed: 2 };
assert.equal(canGenerateTextPatch(draft, { textSkipped: false, imagesSkipped: true }), false);
assert.equal(canGenerateTextPatch({ ...draft, ready: true }, { textSkipped: false, imagesSkipped: false }), true);
assert.equal(canGenerateTextPatch(draft, { textSkipped: true, imagesSkipped: false }), true);
const planner = section(source("../src/components/UnityDeploymentPanel.tsx"), "export const deploymentPhases", "type CanvasNode =");
const { runDeploymentSteps, DeploymentBranchError, deploymentSequence } = await import(
  "data:text/javascript;base64," + Buffer.from(stripTypeScriptTypes(planner)).toString("base64"));
const view = source("../src/components/JsonEmbeddingView.tsx");
const targets = source("../src/benchmark/formalWorkflowTargets.ts");
const makeView = production([
  section(view, "const deploymentLabels =", "const backendStepLabels"),
  section(view, "  const automaticKey =", "  const artifactsKey"),
  section(view, "  const stopDeployment =", "  const runTextAction"),
  section(view, "  const runDeployment =", "  const applyImageArtifacts"),
  section(view, "  const runAutomatic =", "  useEffect(() => () => {"),
  section(view, "  const generateTextPatch =", "  const generateImages"),
  section(view, "  useFormalWorkflowTargets(game.path, () => {", "\n  });") + "\n  });",
].join("\n"), [
  "game", "useState", "localStorage", "deploymentAbort", "isBenchmarkRunning", "busyRef", "touched",
  "setError", "beginGameStep", "stepPerformance", "finishFormalGameStep", "appendLog",
  "followAutomatic", "setPart", "setTextStep", "loadPatch", "textHandle", "imageHandle",
  "textActionRunning", "requestBackendStop", "measureDeploymentStage", "runTextAction", "setArtifacts",
  "hasMosaicDrafts", "busy", "validation", "confirmInstalledPatch", "canUseTextResources", "imageProject",
  "runDeploymentSteps", "DeploymentBranchError", "restoringTextWorkflow", "restoringImageWorkflow",
  "plan", "latestWorkflow", "scanPath", "deploymentSequence", "workflowRef", "imageExport", "launchAfterApply",
  "setFile", "useFormalWorkflowTargets", "testing", "canvas", "applied", "formalTaskState", "formalViews",
  "workspaceViews", "deploymentMetricScope", "run", "canGenerate", "canWritePatch", "canApplyText",
  "applyTextPatch", "needsLooseLocres", "selfMosaic", "scanProgress", "scanning", "mosaicDirty", "status",
].join(","));

const { createFormalWorkflowApi } = production(
  source("../src/benchmark/formalWorkflowApi.ts") + "\nreturn { createFormalWorkflowApi };",
  "redactRuntimeMessage",
)({ redactRuntimeMessage: String });
const formalTaskState = production(
  section(targets, "export function formalTaskState", "\n}") + "\n}\nreturn formalTaskState;",
  "",
)({});

const game = { path: "E:/isolated/rpg-mz" };
const scope = game.path + ":text";
const automaticScope = game.path + ":deployment:workflow";
const target = "deployment.workflow";
const manual = "deployment.generate.text";
const store = new Map<string, string>();
const localStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => store.set(key, value),
  removeItem: (key: string) => store.delete(key),
};
const noop = () => {};
const meters = production(source("../src/gameModelPerformance.ts") + `
  return { beginGameStep, stepPerformance, finishFormalGameStep, pendingGameBenchmarkArchives };
`, "localStorage,isTauri,isGameBenchmarkWindow,window,startSystemPerformanceRun,stopSystemPerformanceRun,logRuntimeError")({
  localStorage, isTauri: () => false, isGameBenchmarkWindow: false, window: new EventTarget(),
  startSystemPerformanceRun: async () => {}, stopSystemPerformanceRun: async () => {}, logRuntimeError: noop,
});

let nextTranslation: "complete" | "pause" = "complete";
let nextInspection: "complete" | "pause" | "fail" = "complete";
let failApply = false;
let manualGenerations = 0;
const calls: string[] = [];
const backendStatus = { gamePath: game.path, action: "inspect", completed: 1, total: 3 };
const textHandle = { current: {
  leave: async () => true,
  prepare: async (forApplication?: boolean) => { assert.equal(forApplication, true); return "fixture-translations.json"; },
  stop: noop,
  async automatic(signal: AbortSignal) {
    calls.push("translate");
    if (nextTranslation === "pause") {
      nextTranslation = "complete";
      await new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    }
    return true;
  },
} };

// Recreate the render closure while keeping the same hooks until the project is closed.
function mount() {
  const state: unknown[] = [];
  const deploymentAbort = { current: null as AbortController | null };
  const plan = { disabled: ["scan", "image", "mosaic"], edges: [{ from: "scan", to: "text" }, { from: "text", to: "apply" }] };
  return () => {
    let next = 0;
    let readTargets: () => unknown[];
    const busy = deploymentAbort.current !== null;
    makeView({
      game, localStorage, deploymentAbort, textHandle, ...meters, busy, plan, formalTaskState, status: backendStatus,
      useState(initial: unknown) {
        const index = next++;
        if (!(index in state)) state[index] = typeof initial === "function" ? initial() : initial;
        return [state[index], (value: unknown) => { state[index] = value; }];
      },
      useFormalWorkflowTargets: (_: string, read: typeof readTargets) => { readTargets = read; },
      isBenchmarkRunning: () => false, busyRef: { current: busy }, touched: { current: false }, setError: noop,
      appendLog: noop, followAutomatic: { current: true }, setPart: noop, setTextStep: noop, loadPatch: noop,
      imageHandle: { current: null }, textActionRunning: { current: false }, requestBackendStop: noop,
      measureDeploymentStage: (_: string, __: string, work: () => Promise<unknown>) => work(),
      async runTextAction(action: string, signal: AbortSignal) {
        calls.push(action);
        signal.throwIfAborted();
        if (action === "inspect") {
          const outcome = nextInspection;
          nextInspection = "complete";
          if (outcome === "fail") throw new Error("模拟译文检查失败");
          if (outcome === "pause") await new Promise<never>((_, reject) =>
            signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
        }
        if (action === "apply" && failApply) throw new Error("模拟补丁应用失败");
        return { matched: 1, patchPath: "fixture-patch" };
      },
      setArtifacts: noop, hasMosaicDrafts: () => false, validation: { issues: [] }, confirmInstalledPatch: async () => true,
      canUseTextResources: true, imageProject: false, latestWorkflow: { current: { text: { changed: 1 } } },
      runDeploymentSteps, DeploymentBranchError, deploymentSequence, restoringTextWorkflow: false, restoringImageWorkflow: false,
      workflowRef: { current: { textSkipped: false } },
      imageExport: false, launchAfterApply: false, setFile(value: string) {
        assert.equal(value, "fixture-translations.json");
        manualGenerations++;
      },
      testing: false, canvas: { locked: busy }, applied: false, formalViews: () => [], workspaceViews: [],
      deploymentMetricScope: (path: string, step: string) => path + ":deployment:" + step,
      run: null, canGenerate: true, canWritePatch: false, canApplyText: false, applyTextPatch: noop,
      needsLooseLocres: false, selfMosaic: false, scanProgress: undefined, scanning: false, mosaicDirty: false,
    });
    return readTargets!();
  };
}

let render: ReturnType<typeof mount> | undefined = mount();
const dispatch = createFormalWorkflowApi({
  currentScope: () => render ? scope : undefined,
  targets: () => render?.() ?? [],
  snapshot: () => ({ jobs: [], running: false, stopping: false, formalBusy: false }),
  history: async () => meters.pendingGameBenchmarkArchives(),
});

async function request(operation: string, options = {}) {
  const reply = await dispatch({ version: 1, requestId: crypto.randomUUID(), operation: "formal-" + operation, scope, ...options });
  assert.ok(reply.ok, JSON.stringify(reply));
  return reply.data;
}

async function status() {
  return request("status");
}

async function waitFor(read: () => Promise<unknown>, message: string) {
  for (let count = 0; count < 100; count++) {
    const result = await read();
    if (result) return result;
    await delay(5);
  }
  assert.fail(message);
}

async function workflow(state: string, action: string) {
  return waitFor(async () => {
    const row = (await status()).formal.find(row => row.target === target);
    return row?.state === state && row.actions.includes(action) && row;
  }, `未出现 ${state} / ${action}`);
}

async function archive(taskId: string, outcome: string, expected: { completed: number; failed: number }) {
  const { runs } = await request("results", { taskId });
  const row = runs.find(row => row.status === outcome);
  assert.ok(row, JSON.stringify(runs));
  assert.equal(row.taskId, taskId);
  assert.equal(row.scope, automaticScope);
  assert.equal(row.step, "workflow");
  assert.equal(row.completed, expected.completed);
  assert.equal(row.failed, expected.failed);
}

await workflow("ready", "start");
assert.equal((await request("start", { target })).accepted, true);
const completed = await workflow("done", "start");
assert.match(completed.taskId, /^[\da-f-]{36}$/i);
assert.deepEqual(calls, ["translate", "inspect", "embed", "apply"]);
await archive(completed.taskId, "完成", { completed: 1, failed: 0 });

render = undefined;
const closed = await dispatch({ version: 1, requestId: crypto.randomUUID(), operation: "formal-status" });
assert.equal(closed.data.project, null);
render = mount();
assert.equal((await workflow("done", "start")).taskId, completed.taskId);
await archive(completed.taskId, "完成", { completed: 1, failed: 0 });

assert.equal((await request("start", { target: manual })).accepted, true);
await waitFor(async () => manualGenerations === 1 && (await status()).formal.some(row => row.target === manual && row.actions.includes("start")),
  "单步补丁生成未结束");
assert.deepEqual(calls.slice(-2), ["inspect", "embed"]);
assert.equal((await workflow("done", "start")).taskId, completed.taskId);
render = mount();
assert.equal((await workflow("done", "start")).taskId, completed.taskId);
await archive(completed.taskId, "完成", { completed: 1, failed: 0 });
console.log("PASS 一键完成可再次执行，重新打开与单步生成后仍可按原 taskId 查询归档");

nextTranslation = "pause";
assert.equal((await request("start", { target })).accepted, true);
const running = await workflow("running", "pause");
assert.notEqual(running.taskId, completed.taskId);
assert.equal((await request("pause", { target, taskId: running.taskId })).accepted, true);
const paused = await workflow("paused", "resume");
assert.equal(paused.taskId, running.taskId);
await archive(paused.taskId, "已暂停", { completed: 0, failed: 0 });
render = mount();
assert.equal((await workflow("paused", "resume")).taskId, paused.taskId);
assert.equal((await request("resume", { target, taskId: paused.taskId })).accepted, true);
const resumed = await workflow("done", "start");
assert.equal(resumed.taskId, paused.taskId);
await archive(resumed.taskId, "完成", { completed: 1, failed: 0 });
console.log("PASS 正式暂停、重新打开后恢复与整次归档沿用 taskId");

failApply = true;
assert.equal((await request("start", { target })).accepted, true);
const failed = await workflow("failed", "resume");
assert.notEqual(failed.taskId, resumed.taskId);
await archive(failed.taskId, "失败", { completed: 0, failed: 1 });
render = mount();
assert.equal((await workflow("failed", "resume")).taskId, failed.taskId);
await archive(completed.taskId, "完成", { completed: 1, failed: 0 });
console.log("PASS 补丁应用失败按整次一键运行归档，并保留既有成功归档");

async function manualState(state: string, action: string) {
  return waitFor(async () => {
    const row = (await status()).formal.find(row => row.target === manual);
    return row?.state === state && row.actions.includes(action) && row;
  }, `单步生成未出现 ${state} / ${action}`);
}

async function manualArchive(taskId: string, outcome: string) {
  const { runs } = await request("results", { taskId });
  const row = runs.find(row => row.status === outcome);
  assert.ok(row, JSON.stringify(runs));
  assert.equal(row.scope, game.path + ":deployment:generateText");
  assert.equal(row.step, "generateText");
  assert.equal(row.completed, outcome === "完成" ? 1 : 0);
  assert.equal(row.failed, outcome === "失败" ? 1 : 0);
}

nextInspection = "pause";
const beforeInspect = calls.length;
await request("start", { target: manual });
const inspecting = await manualState("running", "pause");
assert.match(inspecting.taskId, /^[\da-f-]{36}$/i);
assert.deepEqual(inspecting.progress, { completed: 1, total: 3 });
assert.deepEqual(calls.slice(beforeInspect), ["inspect"]);
await request("pause", { target: manual, taskId: inspecting.taskId });
const inspectionPaused = await manualState("paused", "resume");
assert.equal(inspectionPaused.taskId, inspecting.taskId);
await manualArchive(inspecting.taskId, "已暂停");
assert.deepEqual(calls.slice(beforeInspect), ["inspect"], "cancelled inspection must not generate a patch");
await request("resume", { target: manual, taskId: inspecting.taskId });
const inspectionDone = await manualState("done", "start");
assert.equal(inspectionDone.taskId, inspecting.taskId);
await manualArchive(inspecting.taskId, "完成");
assert.deepEqual(calls.slice(beforeInspect), ["inspect", "inspect", "embed"]);

nextInspection = "fail";
const beforeFailure = calls.length;
await request("start", { target: manual });
const inspectionFailed = await manualState("failed", "resume");
assert.notEqual(inspectionFailed.taskId, inspecting.taskId);
await manualArchive(inspectionFailed.taskId, "失败");
assert.deepEqual(calls.slice(beforeFailure), ["inspect"]);
assert.equal((await workflow("failed", "resume")).taskId, failed.taskId, "manual inspection must retain the last automatic run");
console.log("PASS 单步生成在译文检查阶段报告运行、中止、恢复和失败，并按稳定编号归档");
