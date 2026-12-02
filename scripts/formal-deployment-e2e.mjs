import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";

// The script generates a synthetic RPG Maker MZ game and saves all output under tmp/.
// node scripts/formal-deployment-e2e.mjs --check-fixture
// node scripts/formal-deployment-e2e.mjs --app dist-portable --frontend frontend/dist
const { values: args } = parseArgs({ options: {
  app: { type: "string" }, frontend: { type: "string" }, "check-fixture": { type: "boolean" },
} });
const repo = path.resolve(import.meta.dirname, "..");
const target = "deployment.workflow";
const manual = "deployment.generate.text";
const execute = promisify(execFile);
const readJson = file => JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2));

function createFixture() {
  const text = {
    title: ["星見の旅", "观星之旅"],
    currency: ["金貨", "金币"],
    victory: ["%1は勝利した！", "%1获得了胜利！"],
    village: ["北の村", "北方之村"],
    dialogue: ["薬草を\\V[2]個持ってきてください。", "请带上\\V[2]个药草过来。"],
    medicine: ["回復薬", "回复药"],
    effect: ["体力を30回復する。", "恢复30点体力。"],
  };
  const command = (code, ...parameters) => ({ code, indent: 0, parameters });
  const scriptMarker = "const safetyMarker = 42;";
  const files = {
    "data/System.json": JSON.stringify({
      gameTitle: text.title[0], currencyUnit: text.currency[0], hasEncryptedImages: false,
      terms: { messages: { victory: text.victory[0] } },
    }),
    "data/Map001.json": JSON.stringify({
      displayName: text.village[0], events: [null, { id: 1, pages: [{ list: [
        command(101, "", 0, 0, 2, ""), command(401, text.dialogue[0]), command(355, scriptMarker), command(0),
      ] }] }],
    }),
    "data/Items.json": JSON.stringify([null, { id: 1, name: text.medicine[0], description: text.effect[0], note: "<editor>" }]),
    "js/rmmz_core.js": "// Synthetic RPG Maker MZ engine marker\n",
    "save/file1.rmmzsave": "synthetic save marker\0\n",
  };
  const options = { kind: "llm", source: "ja", target: "zh-CN", semanticReview: false, sceneAware: false };
  const dictionary = Object.fromEntries(Object.values(text));
  // The backend assigns row IDs in sorted MTool key order.
  const entries = Object.keys(dictionary).sort().map((source, index) => ({
    id: String(index + 1), source, translation: dictionary[source], selected: true, error: "", translationTarget: options.target,
  }));
  const source = Object.fromEntries(entries.map(row => [row.source, ""]));
  const workflow = { version: 2, screened: true, screenedIds: entries.map(row => row.id), skippedIds: [] };
  return { files, text, scriptMarker, dictionary, source, entries, options, workflow };
}

function checkFixture(fixture) {
  const system = JSON.parse(fixture.files["data/System.json"]);
  const map = JSON.parse(fixture.files["data/Map001.json"]);
  const commands = map.events[1].pages[0].list;
  const [, item] = JSON.parse(fixture.files["data/Items.json"]);
  const uses = [
    system.gameTitle, system.currencyUnit, system.terms.messages.victory,
    map.displayName, commands.find(command => command.code === 401).parameters[0], item.name, item.description,
  ];
  assert.deepEqual(Object.keys(fixture.source), uses.sort());
  assert.deepEqual(fixture.entries.map(row => row.id), fixture.workflow.screenedIds);
  for (const { source, translation } of fixture.entries) {
    const controls = /%\d+|\\[A-Z]+\[\d+\]/g;
    assert.ok(translation && translation !== source, source);
    assert.deepEqual(source.match(controls), translation.match(controls), source);
  }
}

async function waitFor(read, message, timeout = 30_000) {
  const until = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await delay(250);
  } while (Date.now() < until);
  assert.fail(message);
}

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

// Runs before the app mounts. Only deployment's inspect/apply requests can be
// interrupted, and all real backend requests use the isolated loopback port.
function bootstrap({ backend, config }) {
  if (!localStorage.getItem("llmchat-formal-e2e-configured")) {
    for (const [key, value] of Object.entries(config)) localStorage.setItem(key, JSON.stringify(value));
    localStorage.setItem("llmchat-formal-e2e-configured", "1");
  }
  const nativeFetch = window.fetch.bind(window);
  const control = () => nativeFetch("./e2e-control.json?t=" + Date.now()).then(response => response.json());
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (url.hostname === "127.0.0.1" && url.port === "17800") {
      url.port = new URL(backend).port;
      input = input instanceof Request ? new Request(url, input) : url;
    }
    if (url.origin === backend && url.pathname === "/api/json-embedding/start" && typeof init?.body === "string") {
      const { action } = JSON.parse(init.body);
      const { fault } = await control();
      if (fault === "pause" && action === "inspect") {
        while ((await control()).fault === "pause") await new Promise(resolve => setTimeout(resolve, 100));
        return Response.json({ error: "E2E: inspect interrupted for pause" }, { status: 409 });
      }
      if (fault === "fail" && action === "apply")
        return Response.json({ error: "E2E: apply failed" }, { status: 503 });
    }
    return nativeFetch(input, init);
  };
  setInterval(async () => {
    const { close } = await control();
    if (close) {
      await window.__TAURI_INTERNALS__.invoke("finish_app_close");
      return;
    }
    const dialogs = [...document.querySelectorAll('[role="dialog"], dialog[open]')].filter(node => node.getClientRects().length);
    const update = dialogs.flatMap(dialog => [...dialog.querySelectorAll("button")])
      .find(button => !button.disabled && button.textContent.trim() === "继续更新");
    update?.click();
  }, 250);
}

async function run(fixture) {
  assert.ok(args.app && args.frontend, "Supply --app and --frontend from the merged build, or use --check-fixture.");
  const sourceApp = path.resolve(args.app);
  const sourceFrontend = path.resolve(args.frontend);
  const executables = ["llmchat.exe", "llmchat-backend.exe"];
  for (const exe of executables) assert.ok(existsSync(path.join(sourceApp, exe)), "Missing " + exe);
  const entry = readFileSync(path.join(sourceFrontend, "index.html"), "utf8");
  assert.match(entry, /<script\b[^>]*\btype="module"/);
  const tmp = path.join(realpathSync(repo), "tmp");
  mkdirSync(tmp, { recursive: true });
  assert.equal(realpathSync(tmp).toLowerCase(), tmp.toLowerCase());
  const root = mkdtempSync(path.join(tmp, "formal-deployment-e2e-"));
  const game = path.join(root, "rpg-mz");
  const app = path.join(root, "app");
  const preview = path.join(root, "preview");
  const version = path.join(preview, "versions/test");
  const backendPort = await freePort();
  const backend = `http://127.0.0.1:${backendPort}`;
  const expectedScope = game + ":text";
  let scope;
  const report = [];
  console.log("Isolated test directory: " + root);

  for (const [relative, contents] of Object.entries(fixture.files)) {
    const out = path.join(game, relative);
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, contents);
  }
  const gameHashes = () => Object.fromEntries(Object.keys(fixture.files)
    .map(relative => [relative, sha(readFileSync(path.join(game, relative)))]));
  const originalHashes = gameHashes();
  const project = path.join(game, "LLMChat-JSON");
  const sourcePath = path.join(project, "work", "fixture", "MTool.json");
  mkdirSync(path.dirname(sourcePath), { recursive: true });
  writeJson(sourcePath, fixture.source);
  writeJson(path.join(project, "text-project.json"), {
    sourcePath, entries: fixture.entries, workflow: fixture.workflow, options: fixture.options,
  });
  writeJson(path.join(project, "text-translation.json"), fixture.dictionary);
  writeJson(path.join(project, "workflow.json"), { sourcePath, textSkipped: false, imagesSkipped: true });

  const active = Object.fromEntries(["data", "projects", "ocr", "unity", "temp", "webview"].map(key => [key, path.join(app, key)]));
  mkdirSync(active.data, { recursive: true });
  mkdirSync(active.temp);
  for (const exe of executables) copyFileSync(path.join(sourceApp, exe), path.join(app, exe));
  writeJson(path.join(app, "storage-paths.json"), { active });
  writeFileSync(path.join(active.data, "config.ini"), `[General]\nport=${backendPort}\napiUrl=http://127.0.0.1:1/v1/chat/completions\napiKey=\nproxyMode=direct\n`);
  cpSync(sourceFrontend, version, { recursive: true, dereference: true });
  writeFileSync(path.join(preview, "active-version"), "test");
  const config = {
    "llmchat-main-view": { page: "unity" },
    "llmchat-game-workspace": { view: "detail", mode: "offline", game: { gameDir: game, engine: "RPG Maker MZ", name: "合成验证工程" } },
    ["llmchat-unity-deployment:" + game.replaceAll("\\", "/").toLowerCase()]: {
      edges: [{ from: "scan", to: "text" }, { from: "text", to: "apply" }], disabled: ["scan", "image", "mosaic"],
    },
    ["llmchat-game-launch-after-apply:" + game]: false,
  };
  writeFileSync(path.join(version, "e2e-bootstrap.js"), "(" + bootstrap.toString() + ")(" + JSON.stringify({ backend, config }) + ");");
  writeFileSync(path.join(version, "index.html"), entry.replace(/<script\b[^>]*\btype="module"/, '<script src="./e2e-bootstrap.js"></script>$&'));
  const setControl = (value = {}) => {
    const controlPath = path.join(version, "e2e-control.json");
    writeJson(controlPath + ".tmp", value);
    renameSync(controlPath + ".tmp", controlPath);
  };

  let child, exited;
  function start() {
    setControl();
    child = spawn(path.join(app, "llmchat.exe"), [], {
      cwd: app, windowsHide: true, stdio: "ignore", env: {
        ...process.env, LLMCHAT_FRONTEND_PREVIEW: preview,
        APPDATA: path.join(root, "roaming"), LOCALAPPDATA: path.join(root, "local"), TEMP: active.temp, TMP: active.temp,
      },
    });
    exited = once(child, "exit");
    void exited.catch(() => {});
  }

  async function close() {
    if (!child?.pid || child.exitCode !== null) return;
    setControl({ close: true });
    const result = await Promise.race([exited, delay(15_000, null, { ref: false })]);
    assert.ok(result, "Isolated desktop did not close normally. PID " + child.pid);
    assert.equal(result[0], 0, "Isolated desktop exit code");
  }

  async function cli(operation, fields = {}, expectedErrors = []) {
    const request = { version: 1, requestId: randomUUID(), operation: "formal-" + operation, ...fields };
    const script = "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); & $env:LLMCHAT_FORMAL_E2E_CLI -ApplicationDirectory $env:LLMCHAT_FORMAL_E2E_APP -RequestJson $env:LLMCHAT_FORMAL_E2E_REQUEST; exit $LASTEXITCODE";
    const result = await execute("pwsh.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
      cwd: repo, windowsHide: true, timeout: 52_000,
      env: { ...process.env, LLMCHAT_FORMAL_E2E_CLI: path.join(repo, "scripts/test-queue.ps1"), LLMCHAT_FORMAL_E2E_APP: app,
        LLMCHAT_FORMAL_E2E_REQUEST: JSON.stringify(request) },
    }).catch(error => { if (error.stdout?.trim()) return error; throw error; });
    const reply = JSON.parse(result.stdout);
    if (!reply.ok && expectedErrors.includes(reply.error.code)) return;
    assert.ok(reply.ok, JSON.stringify(reply.error));
    if (operation === "status" && reply.data.project)
      assert.equal(path.win32.normalize(reply.data.project.scope).toLowerCase(), expectedScope.toLowerCase());
    return reply.data;
  }

  async function ready() {
    const startingErrors = ["APP_NOT_RUNNING", "ENDPOINT_UNAVAILABLE", "APP_STARTING"];
    const project = await waitFor(async () => (await cli("status", {}, startingErrors))?.project, "Isolated project did not open", 50_000);
    scope = project.scope;
    await cli("open", { scope, target: "view.deployment" });
    await status(manual, "ready", "start");
  }
  async function status(id, state, action) {
    let last;
    await waitFor(async () => {
      const current = await cli("status", { scope });
      last = current.formal.find(row => row.target === id);
      return last?.state === state && (!action || last.actions.includes(action));
    }, id + " did not reach " + state).catch(error => { throw new Error(error.message + " " + JSON.stringify(last)); });
    report.push(last);
    return last;
  }
  async function dispatch(operation, id = target, taskId) {
    assert.equal((await cli(operation, { scope, target: id, taskId })).accepted, true);
  }
  async function archive(taskId, outcome) {
    const run = await waitFor(async () => {
      const data = await cli("results", { scope, taskId }, ["RESULT_NOT_ARCHIVED"]);
      return data?.runs.find(row => row.status === outcome);
    }, "Missing whole-deployment archive for " + taskId + " / " + outcome);
    assert.equal(path.win32.normalize(run.scope).toLowerCase(), (game + ":deployment:workflow").toLowerCase());
    assert.equal(run.step, "workflow");
    report.push(run);
  }

  try {
    start();
    await ready();
    await status(target, "ready", "start");
    await dispatch("start");
    const completed = await status(target, "done", "start");
    await archive(completed.taskId, "完成");
    const system = readJson(path.join(game, "data/System.json"));
    assert.equal(system.currencyUnit, fixture.text.currency[1]);
    assert.equal(system.terms.messages.victory, fixture.text.victory[1]);
    const map = readJson(path.join(game, "data/Map001.json"));
    const commands = map.events[1].pages[0].list;
    assert.equal(commands.find(command => command.code === 401).parameters[0], fixture.text.dialogue[1]);
    assert.equal(commands.find(command => command.code === 355).parameters[0], fixture.scriptMarker);
    const appliedHashes = gameHashes();
    for (const [relative, original] of Object.entries(originalHashes)) {
      if (relative.startsWith("data/")) assert.notEqual(appliedHashes[relative], original, relative);
      else assert.equal(appliedHashes[relative], original, relative);
    }

    await close();
    start();
    await ready();
    assert.equal((await status(target, "done", "start")).taskId, completed.taskId);
    await archive(completed.taskId, "完成");
    const previous = await cli("results", { scope, limit: 100 });
    await dispatch("start", manual);
    await waitFor(async () => {
      const { runs } = await cli("results", { scope, limit: 100 });
      return runs.some(row => row.scope.endsWith(":deployment:generate") && !previous.runs.some(old => old.taskId === row.taskId));
    }, "Manual text patch generation was not archived");
    assert.equal((await status(target, "done", "start")).taskId, completed.taskId);
    assert.deepEqual(gameHashes(), appliedHashes, "Manual generation changed live game files");

    setControl({ fault: "pause" });
    await dispatch("start");
    const running = await status(target, "running", "pause");
    assert.notEqual(running.taskId, completed.taskId);
    await dispatch("pause", target, running.taskId);
    setControl();
    assert.equal((await status(target, "paused", "resume")).taskId, running.taskId);
    await archive(running.taskId, "已暂停");
    assert.deepEqual(gameHashes(), appliedHashes, "Pausing changed live game files");
    await close();
    start();
    await ready();
    assert.equal((await status(target, "paused", "resume")).taskId, running.taskId);
    await archive(running.taskId, "已暂停");
    await dispatch("resume", target, running.taskId);
    assert.equal((await status(target, "done", "start")).taskId, running.taskId);
    await archive(running.taskId, "完成");

    const beforeFailure = gameHashes();
    setControl({ fault: "fail" });
    await dispatch("start");
    const failed = await status(target, "failed", "resume");
    assert.notEqual(failed.taskId, running.taskId);
    await archive(failed.taskId, "失败");
    await archive(completed.taskId, "完成");
    assert.deepEqual(gameHashes(), beforeFailure, "Failed application changed live game files");
    console.log("PASS Windows formal IPC deployment lifecycle and RPG Maker MZ patch");
  } finally {
    writeJson(path.join(root, "formal-deployment-results.json"), report);
    await close();
  }
}

const fixture = createFixture();
checkFixture(fixture);
if (args["check-fixture"]) console.log(`PASS ${Object.keys(fixture.files).length} synthetic game files and ${fixture.entries.length} saved translations`);
else await run(fixture);
