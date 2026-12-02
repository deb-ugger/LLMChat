import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { createRequire } from "node:module";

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
