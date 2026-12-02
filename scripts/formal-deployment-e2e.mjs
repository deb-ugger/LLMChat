import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";
import { pathToFileURL } from "node:url";

// The script generates a synthetic RPG Maker MZ game and saves all output under tmp/.
// node scripts/formal-deployment-e2e.mjs --check-fixture
// node scripts/formal-deployment-e2e.mjs --app dist-portable --frontend frontend/dist
// node scripts/formal-deployment-e2e.mjs --api-regression --check-fixture
// node scripts/formal-deployment-e2e.mjs --api-regression --app dist-portable --frontend frontend/dist
// Add --candidate-fixture <cross-module-evidence-directory> to reuse a verified translated PNG.
const main = !!process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
const { values: args } = parseArgs({ args: main ? process.argv.slice(2) : [], options: {
  app: { type: "string" }, frontend: { type: "string" }, "check-fixture": { type: "boolean" },
  "api-regression": { type: "boolean" }, "candidate-fixture": { type: "string" },
} });
const repo = path.resolve(import.meta.dirname, "..");
const target = "deployment.workflow";
const manual = "deployment.generate.text";
const execute = promisify(execFile);
const readJson = file => JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2));

export function createControlWriter(filename, { write = writeJson, rename = renameSync, wait = delay } = {}) {
  let writes = Promise.resolve();
  return (value = {}) => {
    const id = randomUUID();
    const publish = async () => {
      const temporary = filename + "." + id + ".tmp";
      write(temporary, { id, ...value });
      // WebView asset readers can briefly deny replacing the destination on Windows.
      for (let attempt = 0; ; attempt++) {
        try { rename(temporary, filename); return id; }
        catch (cause) {
          if (!["EPERM", "EACCES", "EBUSY"].includes(cause.code) || attempt === 39) throw cause;
          await wait(50);
        }
      }
    };
    const pending = writes.then(publish, publish);
    writes = pending;
    return pending;
  };
}

export async function runWithCleanup(work, cleanup, save, logError = console.error) {
  const errors = [];
  let result;
  try { result = await work(); } catch (error) { errors.push({ phase: "run", error }); }
  try { await cleanup(); } catch (error) { errors.push({ phase: "close", error }); }
  try { await save(errors); } catch (error) { errors.push({ phase: "report", error }); }
  for (const failure of errors.slice(1)) logError(failure.phase + " failed", failure.error);
  if (errors.length) throw errors[0].error;
  return result;
}

export function adaptDirectoryDialog(source) {
  if (!source.includes("plugin:dialog|open")) return { script: source, calls: 0 };
  let calls = 0;
  const script = source.replace(/(?<![\w$])([\w$]+)\(\s*(["'])plugin:dialog\|open\2\s*,\s*\{\s*options:\s*([\w$]+)\s*\}\s*\)/gu,
    (nativeCall, _invoke, _quote, options) => {
      calls++;
      return "window.__LLMCHAT_FORMAL_E2E_OPEN__(" + options + ",()=>" + nativeCall + ")";
    });
  return { script, calls };
}

function packageFixture(directory) {
  let original, candidate, provenance;
  if (directory) {
    const fixtureRoot = realpathSync(path.resolve(directory));
    const evidence = readJson(path.join(fixtureRoot, "acceptance.json"));
    const packageDir = path.join(fixtureRoot, "packages", path.win32.basename(evidence.checked.packageDir));
    const manifest = readJson(path.join(packageDir, "manifest.json"));
    const row = manifest.files.find(file => file.kind === "translated");
    assert.ok(row, "The fixture must contain a verified translated PNG");
    const receipt = evidence.checked.receiptState.receipt.files.find(file => file.relativePath === row.relativePath);
    assert.ok(receipt?.state === "applied");
    const withinPackage = relative => {
      const filename = path.resolve(packageDir, relative);
      const inside = path.relative(packageDir, filename);
      assert.ok(inside && !inside.startsWith("..") && !path.isAbsolute(inside), relative);
      return filename;
    };
    original = readFileSync(withinPackage(receipt.backupPath));
    candidate = readFileSync(withinPackage(path.join("payload", row.relativePath)));
    assert.equal(sha(original), row.original.sha256);
    assert.equal(sha(original), receipt.before.sha256);
    assert.equal(sha(candidate), row.sha256);
    assert.equal(sha(candidate), receipt.after.sha256);
    provenance = { kind: "verified-historical-translation", packageId: evidence.checked.receiptState.receipt.packageId,
      relativePath: row.relativePath };
  } else {
    original = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAACAAAAAQCAYAAAB3AH1ZAAAAKElEQVR4nO3OMQEAAAiEQLR/3N81xi9QgJskR7FtzgUIECBAgAABAA+W3QP7ttDswwAAAABJRU5ErkJggg==", "base64");
    candidate = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAACAAAAAQCAYAAAB3AH1ZAAAAKUlEQVR4nGOs2HLpP8MAAqaBtHzUAaMOGHXAqANGHTDqgFEHMDAwMAAAmfYDHcRW00UAAAAASUVORK5CYII=", "base64");
    provenance = { kind: "synthetic-imported-candidate" };
  }
  for (const png of [original, candidate]) assert.equal(png.subarray(0, 16).toString("hex"), "89504e470d0a1a0a0000000d49484452");
  assert.equal(original.readUInt32BE(16), candidate.readUInt32BE(16));
  assert.equal(original.readUInt32BE(20), candidate.readUInt32BE(20));
  assert.notEqual(sha(original), sha(candidate));
  return { original, candidate, provenance, relativePath: "img/pictures/api-menu.png" };
}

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
  if (fixture.image) {
    assert.deepEqual(fixture.files[fixture.image.relativePath], fixture.image.original);
    console.log("PASS package input " + JSON.stringify({ ...fixture.image.provenance,
      originalSha256: sha(fixture.image.original), candidateSha256: sha(fixture.image.candidate) }));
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
function bootstrap({ backend, config, reportPath, packageDirectory }) {
  if (!localStorage.getItem("llmchat-formal-e2e-configured")) {
    for (const [key, value] of Object.entries(config)) localStorage.setItem(key, JSON.stringify(value));
    localStorage.setItem("llmchat-formal-e2e-configured", "1");
  }
  const nativeFetch = window.fetch.bind(window);
  const control = () => nativeFetch("./e2e-control.json?t=" + Date.now()).then(response => response.json());
  const probe = JSON.parse(localStorage.getItem("llmchat-formal-e2e-probe") || '{"requests":{},"operations":[],"inferenceRequests":0}');
  const saveProbe = () => localStorage.setItem("llmchat-formal-e2e-probe", JSON.stringify(probe));
  if (reportPath) {
    const descriptor = Object.getOwnPropertyDescriptor(window.__TAURI_INTERNALS__, "invoke");
    probe.invokeDescriptor = { writable: descriptor?.writable, configurable: descriptor?.configurable };
    window.__LLMCHAT_FORMAL_E2E_OPEN__ = (options, nativeOpen) => {
      if (options?.directory && options.title === "选择成品包输出目录") {
        probe.directorySelections = (probe.directorySelections || 0) + 1;
        saveProbe();
        return Promise.resolve(packageDirectory);
      }
      return nativeOpen();
    };
    probe.directoryAdapterReady = true;
    saveProbe();
  }
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (url.hostname === "127.0.0.1" && url.port === "17800") {
      url.port = new URL(backend).port;
      input = input instanceof Request ? new Request(url, input) : url;
    }
    if (reportPath && url.origin === backend && /\/(?:game-images\/model|game-text\/model|translate|chat)(?:\/|$)/u.test(url.pathname)) {
      probe.inferenceRequests++;
      saveProbe();
      throw new Error("API regression requested unexpected model inference");
    }
    const tracked = reportPath && url.origin === backend && init?.method === "POST" &&
      ["/api/json-embedding/start", "/api/game-image-exports/generate", "/api/game-image-exports/apply"].includes(url.pathname);
    const action = url.pathname === "/api/json-embedding/start" && typeof init?.body === "string" ? JSON.parse(init.body).action : undefined;
    const key = action || url.pathname;
    if (tracked) {
      probe.requests[key] = (probe.requests[key] || 0) + 1;
      saveProbe();
      const { fault } = await control();
      if ((fault === "hold-package-generate" && url.pathname.endsWith("/generate")) ||
          (fault === "hold-package-apply" && url.pathname.endsWith("/apply"))) {
        while ((await control()).fault === fault) await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    if (url.origin === backend && url.pathname === "/api/json-embedding/start" && typeof init?.body === "string") {
      const { fault } = await control();
      if (fault === "pause" && action === "inspect") {
        while ((await control()).fault === "pause") await new Promise(resolve => setTimeout(resolve, 100));
        return Response.json({ error: "E2E: inspect interrupted for pause" }, { status: 409 });
      }
      if (fault === "fail" && action === "apply")
        return Response.json({ error: "E2E: apply failed" }, { status: 503 });
      if (fault === "inspect-fail" && action === "inspect")
        return Response.json({ error: "E2E: inspection failed" }, { status: 503 });
    }
    const response = await nativeFetch(input, init);
    if (reportPath && url.origin === backend && url.pathname === "/api/game-image-exports/confirmation-status") {
      const lookup = JSON.parse(init.body);
      const result = await response.clone().json();
      probe.lastConfirmation = { imageId: lookup.imageId, layer: lookup.layer, state: result.state,
        reason: result.reason, candidateVersion: result.candidateVersion, pngSha256: result.pngSha256 };
      saveProbe();
    }
    if (tracked && url.pathname.startsWith("/api/game-image-exports/")) {
      const body = await response.clone().json();
      if (body.operationId) { probe.operations.push({ path: url.pathname, operationId: body.operationId }); saveProbe(); }
    }
    return response;
  };
  let polling = false;
  setInterval(async () => {
    if (polling) return;
    polling = true;
    try {
      const command = await control();
      if (command.close) {
        await window.__TAURI_INTERNALS__.invoke("finish_app_close");
        return;
      }
      if (command.reload && sessionStorage.getItem("formal-e2e-reload") !== command.id) {
        sessionStorage.setItem("formal-e2e-reload", command.id);
        location.reload();
        return;
      }
      if (command.reload) { probe.reloaded = command.id; saveProbe(); }
      const dialogs = [...document.querySelectorAll('[role="dialog"], dialog[open]')].filter(node => node.getClientRects().length);
      const update = dialogs.flatMap(dialog => [...dialog.querySelectorAll("button")])
        .find(button => !button.disabled && ["继续更新", ...(reportPath ? ["应用成品包", "重新应用"] : [])].includes(button.textContent.trim()));
      update?.click();
      if (reportPath) await window.__TAURI_INTERNALS__.invoke("write_file_bytes", {
        path: reportPath, contents: Array.from(new TextEncoder().encode(JSON.stringify({ ...probe,
          page: { dialogs: dialogs.map(node => node.innerText.slice(0, 1200)),
            text: document.body?.innerText.slice(0, 4000) ?? "" },
        }))),
      });
    } finally { polling = false; }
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
  const packages = path.join(root, "packages");
  mkdirSync(active.data, { recursive: true });
  mkdirSync(active.temp);
  mkdirSync(packages);
  for (const exe of executables) copyFileSync(path.join(sourceApp, exe), path.join(app, exe));
  writeJson(path.join(app, "storage-paths.json"), { active });
  writeFileSync(path.join(active.data, "config.ini"), `[General]\nport=${backendPort}\napiUrl=http://127.0.0.1:1/v1/chat/completions\napiKey=\nproxyMode=direct\n`);
  cpSync(sourceFrontend, version, { recursive: true, dereference: true });
  if (args["api-regression"]) {
    const assets = path.join(version, "assets");
    let patchedCalls = 0;
    for (const file of readdirSync(assets).filter(name => name.endsWith(".js"))) {
      const filename = path.join(assets, file);
      const adapted = adaptDirectoryDialog(readFileSync(filename, "utf8"));
      if (adapted.calls) { writeFileSync(filename, adapted.script); patchedCalls += adapted.calls; }
    }
    assert.ok(patchedCalls > 0, "Copied preview has no matching directory-dialog call for the fixture adapter");
    report.push({ kind: "preview-directory-adapter", patchedCalls });
  }
  writeFileSync(path.join(preview, "active-version"), "test");
  const config = {
    "llmchat-main-view": { page: "unity" },
    "llmchat-game-workspace": { view: "detail", mode: "offline", game: { gameDir: game, engine: "RPG Maker MZ", name: "合成验证工程" } },
    ["llmchat-unity-deployment:" + game.replaceAll("\\", "/").toLowerCase()]: {
      edges: [{ from: "scan", to: "text" }, { from: "text", to: "apply" }], disabled: ["scan", "image", "mosaic"],
    },
    ["llmchat-game-launch-after-apply:" + game]: false,
    ["llmchat-game-image-export:" + game.replaceAll("\\", "/").toLowerCase()]: { outputDir: packages },
  };
  const reportPath = args["api-regression"] ? path.join(root, "webview-probe.json") : undefined;
  writeFileSync(path.join(version, "e2e-bootstrap.js"), "(" + bootstrap.toString() + ")(" +
    JSON.stringify({ backend, config, reportPath, packageDirectory: packages }) + ");");
  writeFileSync(path.join(version, "index.html"), entry.replace(/<script\b[^>]*\btype="module"/, '<script src="./e2e-bootstrap.js"></script>$&'));
  const setControl = createControlWriter(path.join(version, "e2e-control.json"));

  let child, exited;
  async function start() {
    await setControl();
    child = spawn(path.join(app, "llmchat.exe"), [], {
      cwd: app, windowsHide: true, stdio: "ignore", env: {
        ...process.env, LLMCHAT_FRONTEND_PREVIEW: preview,
        TEMP: active.temp, TMP: active.temp,
      },
    });
    exited = once(child, "exit");
    void exited.catch(() => {});
    report.push({ kind: "desktop-start", pid: child.pid });
  }

  async function close() {
    if (!child?.pid || child.exitCode !== null) return;
    await setControl({ close: true });
    const result = await Promise.race([exited, delay(15_000, null, { ref: false })]);
    assert.ok(result, "Isolated desktop did not close normally. PID " + child.pid);
    assert.equal(result[0], 0, "Isolated desktop exit code");
    report.push({ kind: "desktop-closed", pid: child.pid, exitCode: result[0] });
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

  async function apiRegression() {
    const image = fixture.image;
    const generateTarget = "package.generate", applyTarget = "package.apply";
    report.push({ kind: "api-regression-input", ...image.provenance, originalSha256: sha(image.original),
      candidateSha256: sha(image.candidate), injectedFaults: ["held inspection followed by pause", "HTTP inspection failure"],
      directorySelection: "copied preview dialog call returns the isolated package directory" });
    async function probe() {
      return waitFor(async () => existsSync(reportPath) && readJson(reportPath), "WebView probe was not written");
    }
    async function count(key, expected) {
      let latest;
      try {
        return await waitFor(async () => {
          latest = await probe();
          return latest.requests[key] === expected;
        }, key + " request count did not reach " + expected);
      } catch (cause) {
        report.push({ kind: "request-wait-diagnostics", key, expected, probe: latest });
        throw cause;
      }
    }
    async function once(operation, id, taskId) {
      const fields = { scope, target: id, taskId, requestId: randomUUID() };
      const first = await cli(operation, fields);
      const repeated = await cli(operation, fields);
      assert.equal(first.accepted, true);
      assert.deepEqual(repeated, first, "idempotent request returned a different receipt");
      report.push({ kind: "idempotent-operation", operation, ...fields });
    }
    async function archived(taskId, outcome, step) {
      const run = await waitFor(async () => {
        const result = await cli("results", { scope, taskId }, ["RESULT_NOT_ARCHIVED"]);
        const matches = result?.runs.filter(row => row.status === outcome);
        if (!matches?.length) return;
        assert.equal(matches.length, 1, "same operation was archived more than once");
        return matches[0];
      }, "Missing " + step + " archive for " + taskId + "/" + outcome);
      const expected = game + (step === "generateText" ? ":deployment:generateText" : ":package");
      assert.equal(path.win32.normalize(run.scope).toLowerCase(), expected.toLowerCase());
      assert.equal(run.step, step);
      assert.equal(run.completed, outcome === "完成" ? 1 : 0);
      assert.equal(run.failed, outcome === "失败" ? 1 : 0);
      report.push(run);
    }
    async function http(endpoint, body, png = false) {
      const response = await fetch(backend + endpoint, {
        method: "POST", headers: { "Content-Type": png ? "image/png" : "application/json" },
        body: png ? body : JSON.stringify(body),
      });
      const value = await response.json();
      assert.ok(response.ok, endpoint + " " + JSON.stringify(value));
      return value;
    }

    await setControl({ fault: "pause" });
    await once("start", manual);
    const inspecting = await status(manual, "running", "pause");
    assert.match(inspecting.taskId, /^[\da-f-]{36}$/i);
    await count("inspect", 1);
    await once("pause", manual, inspecting.taskId);
    await setControl();
    assert.equal((await status(manual, "paused", "resume")).taskId, inspecting.taskId);
    await archived(inspecting.taskId, "已暂停", "generateText");
    assert.deepEqual(gameHashes(), originalHashes);
    await once("resume", manual, inspecting.taskId);
    assert.equal((await status(manual, "done", "start")).taskId, inspecting.taskId);
    await archived(inspecting.taskId, "完成", "generateText");
    await count("inspect", 2);
    await count("embed", 1);
    assert.deepEqual(gameHashes(), originalHashes);

    await setControl({ fault: "inspect-fail" });
    await once("start", manual);
    const failed = await status(manual, "failed", "resume");
    assert.notEqual(failed.taskId, inspecting.taskId);
    await archived(failed.taskId, "失败", "generateText");
    await count("inspect", 3);
    assert.equal((await probe()).requests.embed, 1, "failed inspection dispatched patch generation");
    assert.deepEqual(gameHashes(), originalHashes);
    await setControl();
    console.log("PASS manual inspect state, pause/resume, failure archive and request replay");

    const project = await http("/api/game-images/scan", { gamePath: game });
    assert.equal(project.images.length, 1);
    const [source] = project.images;
    const query = new URLSearchParams({ gamePath: game, id: source.id });
    const rendered = await http("/api/game-images/render?" + query, image.candidate, true);
    await http("/api/game-images/save", { gamePath: game, image: { ...source, selected: true, selectionManual: true,
      ocrCompleted: true, completed: true, renderedKind: "imported", renderedTarget: "zh-CN", regions: [], error: "",
      screening: { state: "candidate", sourceHash: source.sourceHash, manualGroup: true, reason: "API regression fixture" } } });
    const confirmation = await http("/api/game-image-exports/confirm", { gamePath: game, imageId: source.id,
      sourceHash: source.sourceHash, layer: "translation", renderedKind: "imported", targetLanguage: "zh-CN",
      maskMode: "whole-image", boxes: [], candidateVersion: rendered.hash, pngSha256: sha(image.candidate) });
    assert.equal(confirmation.state, "confirmed");
    report.push({ kind: "fixture-candidate-confirmed", confirmationId: confirmation.confirmationId,
      candidateVersion: rendered.hash, pngSha256: confirmation.pngSha256, importedForApiTest: true });
    const reloadId = await setControl({ reload: true });
    await waitFor(async () => (await probe()).reloaded === reloadId, "Candidate fixture reload did not complete");
    await ready();
    await status(generateTarget, "ready", "start");
    await archived(failed.taskId, "失败", "generateText");
    assert.equal((await probe()).directoryAdapterReady, true, "directory fixture adapter is not installed");

    await setControl({ fault: "hold-package-generate" });
    await once("start", generateTarget);
    const generating = await status(generateTarget, "running");
    assert.match(generating.taskId, /^[\da-f-]{36}$/i);
    await count("/api/game-image-exports/generate", 1);
    await setControl();
    assert.equal((await status(generateTarget, "done")).taskId, generating.taskId);
    await archived(generating.taskId, "完成", "generate");
    assert.deepEqual(gameHashes(), originalHashes, "package generation modified the game");
    const directories = readdirSync(packages, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && entry.name.endsWith(".llmchat-images"));
    assert.equal(directories.length, 1, "idempotent start created more than one package");
    const packageDir = path.join(packages, directories[0].name);
    const manifest = readJson(path.join(packageDir, "manifest.json"));
    assert.equal(manifest.files.length, 1);
    const [file] = manifest.files;
    assert.equal(file.relativePath, image.relativePath);
    assert.equal(file.original.sha256, sha(image.original));
    assert.equal(file.sha256, sha(image.candidate));
    assert.equal(file.sourceImage.layers[0].confirmationId, confirmation.confirmationId);

    await close();
    await start();
    await ready();
    assert.equal((await status(generateTarget, "done")).taskId, generating.taskId);
    await archived(generating.taskId, "完成", "generate");
    await status(applyTarget, "ready", "start");
    await setControl({ fault: "hold-package-apply" });
    await once("start", applyTarget);
    const applying = await status(applyTarget, "running");
    assert.match(applying.taskId, /^[\da-f-]{36}$/i);
    assert.notEqual(applying.taskId, generating.taskId);
    await count("/api/game-image-exports/apply", 1);
    await setControl();
    assert.equal((await status(applyTarget, "done", "start")).taskId, applying.taskId);
    await archived(applying.taskId, "完成", "apply");
    const receipt = await http("/api/game-image-exports/receipts/query", { gamePath: game, packagePath: packageDir });
    assert.equal(receipt.applied, true);
    assert.equal(receipt.receipt.files.length, 1);
    const [applied] = receipt.receipt.files;
    assert.equal(applied.state, "applied");
    assert.equal(applied.before.sha256, sha(image.original));
    assert.equal(applied.after.sha256, sha(image.candidate));
    const backup = path.resolve(packageDir, applied.backupPath);
    const relativeBackup = path.relative(packageDir, backup);
    assert.ok(relativeBackup && !relativeBackup.startsWith("..") && !path.isAbsolute(relativeBackup));
    assert.equal(sha(readFileSync(backup)), applied.before.sha256);
    const expectedHashes = { ...originalHashes, [image.relativePath]: sha(image.candidate) };
    assert.deepEqual(gameHashes(), expectedHashes, "application changed unrelated text, script or save files");
    await close();
    await start();
    await ready();
    assert.equal((await status(generateTarget, "done")).taskId, generating.taskId);
    assert.equal((await status(applyTarget, "done", "start")).taskId, applying.taskId);
    await archived(generating.taskId, "完成", "generate");
    await archived(applying.taskId, "完成", "apply");
    const finalProbe = await probe();
    assert.equal(finalProbe.requests["/api/game-image-exports/generate"], 1);
    assert.equal(finalProbe.requests["/api/game-image-exports/apply"], 1);
    assert.equal(finalProbe.directorySelections, 1);
    assert.equal(finalProbe.inferenceRequests, 0);
    report.push({ kind: "api-regression-completed", packageDir, manifest, receipt, originalHashes, finalHashes: gameHashes(),
      taskIds: { manual: inspecting.taskId, failedInspection: failed.taskId, generate: generating.taskId, apply: applying.taskId },
      probe: finalProbe });
    console.log("PASS independent package generation/application, stable IDs, reopen, archives, receipt and file hashes");
  }

  await runWithCleanup(async () => {
    await start();
    await ready();
    if (args["api-regression"]) { await apiRegression(); return; }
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
    await start();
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

    await setControl({ fault: "pause" });
    await dispatch("start");
    const running = await status(target, "running", "pause");
    assert.notEqual(running.taskId, completed.taskId);
    await dispatch("pause", target, running.taskId);
    await setControl();
    assert.equal((await status(target, "paused", "resume")).taskId, running.taskId);
    await archive(running.taskId, "已暂停");
    assert.deepEqual(gameHashes(), appliedHashes, "Pausing changed live game files");
    await close();
    await start();
    await ready();
    assert.equal((await status(target, "paused", "resume")).taskId, running.taskId);
    await archive(running.taskId, "已暂停");
    await dispatch("resume", target, running.taskId);
    assert.equal((await status(target, "done", "start")).taskId, running.taskId);
    await archive(running.taskId, "完成");

    const beforeFailure = gameHashes();
    await setControl({ fault: "fail" });
    await dispatch("start");
    const failed = await status(target, "failed", "resume");
    assert.notEqual(failed.taskId, running.taskId);
    await archive(failed.taskId, "失败");
    await archive(completed.taskId, "完成");
    assert.deepEqual(gameHashes(), beforeFailure, "Failed application changed live game files");
    console.log("PASS Windows formal IPC deployment lifecycle and RPG Maker MZ patch");
  }, close, errors => {
    for (const { phase, error } of errors) report.push({
      kind: phase + "-error", message: error.message, code: error.code, path: error.path, dest: error.dest, stack: error.stack,
    });
    writeJson(path.join(root, "formal-deployment-results.json"), report);
  });
}

if (main) {
  const fixture = createFixture();
  assert.ok(!args["candidate-fixture"] || args["api-regression"], "--candidate-fixture requires --api-regression");
  if (args["api-regression"]) {
    fixture.image = packageFixture(args["candidate-fixture"]);
    fixture.files[fixture.image.relativePath] = fixture.image.original;
  }
  checkFixture(fixture);
  if (args["check-fixture"]) console.log(`PASS ${Object.keys(fixture.files).length} synthetic game files and ${fixture.entries.length} saved translations`);
  else await run(fixture);
}
