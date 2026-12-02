import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { createRequire } from "node:module";
import { stripTypeScriptTypes } from "node:module";
import { readFileSync } from "node:fs";

const source = fileURLToPath(new URL("../src", import.meta.url));
const { outputFiles } = await build({
  stdin: { contents: 'export { createFormalWorkflowApi } from "./benchmark/formalWorkflowApi"; export { registerFormalWorkflowTargets, readFormalWorkflowTargets } from "./benchmark/formalWorkflowTargets";',
    resolveDir: source }, platform: "browser", format: "esm", bundle: true, write: false,
  define: { "process.env.NODE_ENV": '"test"' },
});
const { createFormalWorkflowApi, registerFormalWorkflowTargets, readFormalWorkflowTargets } =
  await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
const root = "E:/Games/Fixture";
let scope = root + ":text";
let state = "ready", calls = 0, stopped = 0, testsRunning = false;
const runId = crypto.randomUUID();
const unregister = registerFormalWorkflowTargets(root, () => [{
  id: "text.translate", label: "翻译正文", state, taskId: state === "running" ? runId : undefined,
  performanceScope: scope + ":text",
  start: () => { calls++; state = "running"; }, pause: () => { stopped++; state = "paused"; },
  resume: () => { calls++; state = "running"; },
}, { id: "view.text", label: "文本翻译", state: "ready", open: () => {} }]);
const api = createFormalWorkflowApi({
  currentScope: () => scope, targets: readFormalWorkflowTargets,
  snapshot: () => ({ jobs: [{ id: "test", step: "translate", requestScope: scope, status: testsRunning ? "运行中" : "待开始" }] }),
  history: async () => [
    { scope: scope + ":text", taskId: runId, models: {}, reason: "completed" },
    { scope: scope + ":text", taskId: crypto.randomUUID(), benchmark: {}, models: {} },
    { scope: "another-project", taskId: crypto.randomUUID(), models: {} },
  ],
});
const request = (operation, fields = {}) => ({ version: 1, requestId: crypto.randomUUID(), operation: "formal-" + operation, ...fields });
const control = { scope, target: "text.translate" };
const status = await api(request("status"));
assert.equal(status.data.formal[0].state, "ready");
assert.equal(status.data.tests[0].id, "test");
assert.equal(status.data.tests[0].target, "text.translate");
assert.equal((await api(request("open", { scope, target: "view.text" }))).data.accepted, true);
await new Promise(resolve => setTimeout(resolve, 1));
assert.equal((await api(request("start", { ...control, scope: "old-project" }))).error.code, "PROJECT_CHANGED");
assert.equal((await api(request("start", { ...control, command: "unrestricted" }))).error.code, "INVALID_REQUEST");
testsRunning = true;
assert.equal((await api(request("start", control))).error.code, "TEST_RUNNING");
testsRunning = false;
const start = request("start", control);
assert.deepEqual(...await Promise.all([api(start), api(start)]));
assert.equal(calls, 1);
assert.equal((await api({ ...start, operation: "formal-pause", taskId: runId })).error.code, "REQUEST_ID_CONFLICT");
assert.equal((await api(request("pause", control))).error.code, "TASK_ID_REQUIRED");
assert.equal((await api(request("pause", { ...control, taskId: crypto.randomUUID() }))).error.code, "TASK_CHANGED");
assert.equal((await api(request("pause", { ...control, taskId: runId }))).ok, true);
assert.equal(stopped, 1);
await new Promise(resolve => setTimeout(resolve, 1));
assert.equal((await api(request("resume", control))).ok, true);
assert.equal(calls, 2);
assert.equal((await api(request("results", { scope }))).data.runs.length, 1);
assert.equal((await api(request("results", { scope, offset: 1, limit: 1 }))).data.runs.length, 0);
assert.equal((await api(request("results", { scope, limit: 101 }))).error.code, "INVALID_PAGE");
unregister();
assert.deepEqual((await api(request("status"))).data.formal, []);
scope = undefined;
assert.equal((await api(request("start", control))).error.code, "NO_PROJECT");
if (process.platform === "win32") {
  const run = promisify(execFile);
  const isolation = path.resolve("tmp", "formal-ipc-" + crypto.randomUUID());
  const user = await run("whoami.exe", ["/user", "/fo", "csv", "/nh"], { windowsHide: true });
  const sid = user.stdout.match(/S-1-[\d-]+/)?.[0];
  assert.ok(sid);
  let hash = 14695981039346656037n;
  for (const byte of Buffer.from(isolation.toLowerCase())) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 1099511628211n);
  const name = "\\\\.\\pipe\\LLMChat.TestQueue.v1." + sid + "." + hash.toString(16).padStart(16, "0");
  let receivedBytes = 0;
  const server = createServer(socket => socket.on("data", bytes => { receivedBytes += bytes.length; }));
  await new Promise((resolve, reject) => server.once("error", reject).listen(name, resolve));
  try {
    await assert.rejects(run(process.env.FORMAL_FLOW_TEST_PWSH || "powershell.exe", ["-NoProfile", "-File", "scripts/formal-workflow.ps1",
      "-Operation", "capabilities", "-ApplicationDirectory", isolation], { timeout: 12000, windowsHide: true }),
    cause => cause.code === 2 && JSON.parse(cause.stdout).error.code === "UNVERIFIED_SERVER");
    assert.equal(receivedBytes, 0, "the CLI must verify the desktop process before sending a command");
  } finally { await new Promise(resolve => server.close(resolve)); }
}
console.log("PASS formal workflow actions, scope isolation, idempotency, test status and formal-only archives");

{
  const readSource = file => readFileSync(path.join(source, file), "utf8");
  function production(body, deps, exports) {
    const cleaned = body.replace(/^import .*;\r?$/gm, "").replace(/^export /gm, "");
    const code = stripTypeScriptTypes("function load(deps) { const {" + Object.keys(deps).join(",") + "} = deps;\n" +
      cleaned + "\nreturn {" + exports + "}; }", { mode: "transform" });
    return new Function(code + "\nreturn load;")()(deps);
  }
  function hooks() {
    let index = 0;
    const cells = [], effects = [];
    const changed = (previous, next) => !previous || previous.length !== next.length ||
      next.some((value, i) => !Object.is(value, previous[i]));
    return {
      begin() { index = 0; },
      flush() { for (const effect of effects.splice(0)) effect(); },
      close() { for (const cell of cells) cell.cleanup?.(); },
      useState(initial) {
        const current = index++;
        if (!cells[current]) cells[current] = { value: typeof initial === "function" ? initial() : initial };
        return [cells[current].value, value => {
          cells[current].value = typeof value === "function" ? value(cells[current].value) : value;
        }];
      },
      useRef(value) {
        const current = index++;
        return (cells[current] ??= { current: value });
      },
      useCallback(callback, deps) {
        const current = index++;
        if (changed(cells[current]?.deps, deps)) cells[current] = { deps, callback };
        return cells[current].callback;
      },
      useEffect(effect, deps) {
        const current = index++;
        if (!changed(cells[current]?.deps, deps)) return;
        const previous = cells[current];
        cells[current] = { deps };
        effects.push(() => {
          previous?.cleanup?.();
          cells[current].cleanup = effect();
        });
      },
    };
  }
  const memory = new Map();
  const storage = { getItem: key => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value),
    removeItem: key => memory.delete(key) };
  const noop = () => {};
  const jobs = new Map(), receipts = new Set(), notices = [];
  let latestJob;
  const queued = kind => {
    const operationId = crypto.randomUUID();
    latestJob = { operationId, kind, waiters: [] };
    jobs.set(operationId, latestJob);
    return { operationId };
  };
  function finishJob(state, result, error) {
    const job = latestJob;
    job.terminal = { operationId: job.operationId, state, result, error };
    if (state === "succeeded" && job.kind === "apply") receipts.add("fixture.llmchat-images");
    for (const waiter of job.waiters.splice(0)) waiter(job.terminal);
  }
  const exportsApi = {
    confirmationStatus: async () => ({ state: "confirmed", candidateVersion: "rendered", confirmationId: crypto.randomUUID() }),
    legacyStatus: async () => ({ installed: false }),
    generate: async () => queued("generate"),
    apply: async () => queued("apply"),
    cancel: async () => { finishJob("cancelled"); },
    queryReceipt: async () => ({ receipt: { state: receipts.has("fixture.llmchat-images") ? "applied" : undefined },
      canRestore: true, needsRecovery: false, layerRestoreSupported: false, layers: {} }),
  };
  const poll = async (id, { signal, onStatus }) => {
    const job = jobs.get(id);
    if (!job) throw Object.assign(new Error("missing operation"), { code: "OPERATION_NOT_FOUND" });
    onStatus({ operationId: id, state: "running", progress: { completed: 1, total: 3 } });
    if (job.terminal) return job.terminal;
    return new Promise((resolve, reject) => {
      const finish = value => { signal.removeEventListener("abort", abort); resolve(value); };
      const abort = () => { job.waiters = job.waiters.filter(waiter => waiter !== finish); reject(signal.reason); };
      job.waiters.push(finish);
      signal.addEventListener("abort", abort, { once: true });
    });
  };
  const options = { gamePath: "E:/Games/PackageFixture", active: true, scanLegacyOnEntry: false, locked: false,
    candidates: [{ imageId: "menu", sourceHash: "source", renderedHash: "rendered" }], mosaicIds: [],
    onBusyChange: noop, confirm: async () => true, legacyRevision: "" };
  const rawHook = readSource("hooks/useGameImageExportPackage.ts");
  const hookBody = rawHook.slice(rawHook.indexOf("export type ImageExportCandidate"));
  const panel = readSource("components/UnityDeploymentPanel.tsx");
  const sectionStart = panel.indexOf("  const ready = !locked && !activity && state.canUsePackage;");
  const section = panel.slice(sectionStart, panel.indexOf("  const button =", sectionStart));
  let runtime, meter, hook, current;
  function mount() {
    runtime = hooks();
    meter = production(readSource("gameModelPerformance.ts"), {
      localStorage: storage, isTauri: () => false, isGameBenchmarkWindow: false, window: new EventTarget(),
      startSystemPerformanceRun: async () => {}, stopSystemPerformanceRun: async () => {}, logRuntimeError: noop,
    }, "beginGameStep,finishGameStep,finishFormalGameStep,stepPerformance,pendingGameBenchmarkArchives");
    hook = production(hookBody, {
      ...runtime, ...meter, localStorage: storage, window: globalThis, resourceDir: async () => "E:/Packages", open: async () => "E:/Packages",
      api: { revealPath: async () => {} }, showAppNotice: message => notices.push(message),
      gameImageExportApi: exportsApi, pollGameImageExport: poll, sameGameImageExportInputs: () => true,
    }, "useGameImageExportPackage").useGameImageExportPackage;
  }
  function renderTargets() {
    runtime.begin();
    current = hook(options);
    runtime.flush();
    let targets;
    production(section, {
      state: current.model, actions: current.actions, scope: options.gamePath, locked: false,
      ...current.model, stepPerformance: meter.stepPerformance,
      useFormalWorkflowTargets: (_, read) => { targets = read(); },
    }, "");
    return targets;
  }
  mount();
  const packageApi = createFormalWorkflowApi({ currentScope: () => options.gamePath + ":text", targets: renderTargets,
    snapshot: () => ({ jobs: [] }), history: async () => meter.pendingGameBenchmarkArchives() });
  async function call(operation, fields = {}) {
    const reply = await packageApi(request(operation, { scope: options.gamePath + ":text", ...fields }));
    assert.ok(reply.ok, JSON.stringify(reply));
    return reply.data;
  }
  async function until(read, message) {
    for (let i = 0; i < 100; i++) {
      const result = await read();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 2));
    }
    assert.fail(message);
  }
  const target = (kind, state, action) => until(async () => {
    const row = (await call("status")).formal.find(row => row.target === "package." + kind);
    return row?.state === state && (!action || row.actions.includes(action)) && row;
  }, "package target did not reach " + kind + "/" + state + "/" + action);
  async function archive(taskId, status) {
    const result = await call("results", { taskId });
    const rows = result.runs.filter(row => row.status === status);
    assert.equal(rows.length, 1, "archive each terminal outcome once");
    assert.equal(rows[0].scope, options.gamePath + ":package");
    if (status === "失败") assert.ok(meter.pendingGameBenchmarkArchives().some(row =>
      row.taskId === taskId && row.formalRun?.status === status && row.formalRun.detail));
    return rows[0];
  }
  const generated = { packagePath: "fixture.llmchat-images", files: 1, bytes: 123, skipped: 0, manifestSha256: "manifest" };
  try {
    await target("generate", "ready", "start");
    await call("start", { target: "package.generate" });
    const running = await target("generate", "running", "pause");
    const id = running.taskId;
    assert.match(id, /^[\da-f-]{36}$/i);
    const firstOperation = latestJob.operationId;
    runtime.close();
    mount();
    const reopened = await target("generate", "running", "pause");
    assert.equal(reopened.taskId, id);
    assert.equal(latestJob.operationId, firstOperation, "reopen must poll the saved backend job");
    await call("pause", { target: "package.generate", taskId: id });
    assert.equal((await target("generate", "paused", "resume")).taskId, id);
    await archive(id, "已暂停");
    await call("resume", { target: "package.generate", taskId: id });
    await target("generate", "running", "pause");
    finishJob("failed", undefined, { code: "INPUT_STALE", message: "fixture input changed" });
    assert.equal((await target("generate", "failed", "resume")).taskId, id);
    assert.equal((await archive(id, "失败")).failed, 1);
    await call("resume", { target: "package.generate", taskId: id });
    await target("generate", "running", "pause");
    finishJob("succeeded", generated);
    assert.equal((await target("generate", "done")).taskId, id);
    await archive(id, "完成");
    await target("apply", "ready", "start");
    await call("start", { target: "package.apply" });
    const applying = await target("apply", "running", "pause");
    assert.notEqual(applying.taskId, id);
    finishJob("succeeded", { state: "applied", transactionId: crypto.randomUUID() });
    assert.equal((await target("apply", "done", "start")).taskId, applying.taskId);
    await archive(applying.taskId, "完成");
    runtime.close();
    mount();
    assert.equal((await target("apply", "done", "start")).taskId, applying.taskId);
    await archive(applying.taskId, "完成");
    await call("start", { target: "package.apply" });
    const lateCancel = await target("apply", "running", "pause");
    finishJob("cancelled", { state: "applied", transactionId: crypto.randomUUID() });
    assert.equal((await target("apply", "done", "start")).taskId, lateCancel.taskId);
    await archive(lateCancel.taskId, "完成");
    await call("start", { target: "package.apply" });
    const reapply = await target("apply", "running", "pause");
    assert.notEqual(reapply.taskId, applying.taskId);
    finishJob("failed", undefined, { code: "TARGET_CHANGED", message: "fixture target changed" });
    assert.equal((await target("apply", "failed")).taskId, reapply.taskId);
    await archive(reapply.taskId, "失败");
    assert.ok(notices.includes("fixture input changed"));
    console.log("PASS package formal IDs, pending-job reopen, cancel/resume, failure and successful archives");

    runtime.close();
    options.gamePath = "E:/Games/LegacyPendingPackage";
    const legacyJob = queued("generate");
    storage.setItem("llmchat-game-image-export:" + options.gamePath.toLowerCase(),
      JSON.stringify({ pending: { id: legacyJob.operationId, kind: "generate" }, outputDir: "E:/Packages" }));
    mount();
    const legacy = await target("generate", "running", "pause");
    assert.ok(legacy.taskId);
    assert.equal(latestJob.operationId, legacyJob.operationId);
    finishJob("succeeded", generated);
    assert.equal((await target("generate", "done")).taskId, legacy.taskId);
    await archive(legacy.taskId, "完成");

    runtime.close();
    options.gamePath = "E:/Games/MissingPackageOperation";
    storage.setItem("llmchat-game-image-export:" + options.gamePath.toLowerCase(),
      JSON.stringify({ pending: { id: crypto.randomUUID(), kind: "generate" } }));
    mount();
    const missing = await target("generate", "failed");
    await archive(missing.taskId, "失败");
    assert.ok(notices.includes("图片成品包任务已不存在，请重新执行"));

    runtime.close();
    options.gamePath = "E:/Games/AutomaticPackage";
    receipts.clear();
    mount();
    await target("generate", "ready", "start");
    const deployment = current.deploy(options.candidates, [], new AbortController().signal);
    const automaticGeneration = await target("generate", "running", "pause");
    finishJob("succeeded", generated);
    const automaticApply = await target("apply", "running", "pause");
    finishJob("succeeded", { state: "applied", transactionId: crypto.randomUUID() });
    assert.equal(await deployment, true);
    await archive(automaticGeneration.taskId, "完成");
    await archive(automaticApply.taskId, "完成");
    assert.equal((await target("generate", "done")).taskId, automaticGeneration.taskId);
    assert.equal((await target("apply", "done")).taskId, automaticApply.taskId);

    runtime.close();
    options.gamePath = "E:/Games/UnconfirmedPackage";
    options.candidates = [{ imageId: "menu", sourceHash: "source", renderedHash: "changed-render" }];
    mount();
    renderTargets();
    await assert.rejects(current.deploy(options.candidates, [], new AbortController().signal), /需要重新确认/);
    const unconfirmed = await target("generate", "failed");
    assert.equal((await archive(unconfirmed.taskId, "失败")).failed, 1);
    console.log("PASS legacy pending package recovery, automatic generate/apply and preflight failure archives");
  } finally { runtime.close(); }
}

if (process.env.GAME_FLOW_TEST_PLAYWRIGHT) {
  const { chromium } = createRequire(import.meta.url)(process.env.GAME_FLOW_TEST_PLAYWRIGHT);
  const fixture = await build({ stdin: { resolveDir: source, loader: "tsx", contents: `
    import {useState} from "react";
    import {createRoot} from "react-dom/client";
    import {GameFlowSequence} from "./components/GameFlowSequence";
    import {createFormalWorkflowApi} from "./benchmark/formalWorkflowApi";
    import {readFormalWorkflowTargets} from "./benchmark/formalWorkflowTargets";
    const scope="fixture:text";
    window.call=createFormalWorkflowApi({currentScope:()=>scope,targets:readFormalWorkflowTargets,history:async()=>[],
      snapshot:()=>({jobs:[],formalBusy:false})});
    function App(){
      const [running,setRunning]=useState(false),[configured,configure]=useState(null);
      return <GameFlowSequence formalScope="fixture" configurationScope="fixture" configured={configured} onConfigure={configure}
        configuration={{}} restoreConfiguration={()=>{}} steps={[{id:"translate",title:"翻译正文",state:"current",
          run:()=>setRunning(true),stop:running?()=>setRunning(false):undefined}]}
        activity={{step:"translate",state:running?"running":"pending",progress:{current:3,total:8}}}/>;
    }
    createRoot(document.getElementById("root")).render(<App/>);
  ` }, jsx:"automatic", write:false, bundle:true, format:"iife", external:["fs","path"], loader:{".css":"empty"}, logLevel:"silent",
    define:{"import.meta.env.DEV":"false","import.meta.env.VITE_API_BASE":'""'} });
  const browser = await chromium.launch({ executablePath:process.env.GAME_FLOW_TEST_EXECUTABLE, headless:true });
  try {
    const page = await browser.newPage();
    await page.route("http://127.0.0.1:18978/", route=>route.fulfill({contentType:"text/html",body:'<div id="root"></div>'}));
    await page.goto("http://127.0.0.1:18978/");
    await page.addScriptTag({content:fixture.outputFiles[0].text});
    await page.getByRole("button",{name:"开始翻译正文",exact:true}).waitFor();
    const send = req=>page.evaluate(req=>window.call(req),req);
    const props = {scope:"fixture:text",target:"text.translate"};
    assert.ok((await send(request("start",props))).ok);
    await page.getByRole("button",{name:"中止翻译正文",exact:true}).waitFor();
    const live = (await send(request("status"))).data.formal.find(row=>row.target===props.target);
    assert.equal(live.progress.completed,3);
    assert.ok((await send(request("pause",{...props,taskId:live.taskId}))).ok);
    await page.getByRole("button",{name:"开始翻译正文",exact:true}).waitFor();
    console.log("PASS mounted formal step: API start and pause are reflected by the normal page controls");
  } finally { await browser.close(); }
}
