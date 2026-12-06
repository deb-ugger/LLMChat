import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, readdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs, promisify } from "node:util";

// Preparation only. node scripts/formal-vlm-budget-e2e.mjs --prepare
// After exclusive GPU access and a merged build:
// node scripts/formal-vlm-budget-e2e.mjs --run --root <prepared-root> --app <merged-install> --frontend <matching-built-frontend>
// Review <root>/report.json, predictions.json, quality/comparison.json and placements/*.
const { values: args } = parseArgs({ options: {
  prepare: { type: "boolean" }, check: { type: "boolean" }, run: { type: "boolean" }, root: { type: "string" },
  app: { type: "string" }, frontend: { type: "string" }, ollama: { type: "string", default: "http://127.0.0.1:11434" },
  order: { type: "string", default: "baseline-first" }, python: { type: "string", default: "python" },
  model: { type: "string", default: "qwen3-vl:4b-instruct" },
  "llama-cpp": { type: "string" }, publish: { type: "boolean" },
} });
const repo = realpathSync(path.resolve(import.meta.dirname, ".."));
const workspace = path.join(repo, "tmp", "formal-e2e-20261202");
const holdout = path.join(workspace, "ocr-budget-holdout");
const model = args.model;
const modes = ["baseline", "adaptive"];
const budgetForMode = mode => mode === "adaptive" ? "adaptive" : "original";
const execute = promisify(execFile);
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const json = file => JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/u, ""));
const writeJson = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2));
const pngSignature = "89504e470d0a1a0a";
const targets = {
  "large-menu": ["开始新游戏", "继续游戏", "打开设置"],
  "tiny-edge-label": ["剩余时间 08:32", "只剩一次机会"],
  "mixed-sizes": ["战斗记录", "第１２章・城门前"],
  "dense-text": ["敌人正在靠近", "攻击力提升了", "请选择魔法", "前往下一个目的地", "背包已满", "记录发现的宝物", "在此处保存"],
  "vertical-with-numbers": ["攻击力提升12", "前往东门"],
  transparent: ["找到了！"],
  "transparent-outline": ["大获成功♡"],
  "outlined-on-flat": ["请稍等片刻"],
  "framed-scene": ["月亮神殿"],
  "lookalike-icons": [], "interior-icon-strip": [], blank: [], "empty-alpha": [],
};

const coordinates = row => [row.x0, row.y0, row.x1, row.y1];
function validBox(box, width, height) {
  const [x0, y0, x1, y1] = box;
  return box.length === 4 && box.every(Number.isFinite) &&
    x0 >= 0 && y0 >= 0 && x0 < x1 && y0 < y1 && x1 <= width && y1 <= height;
}

function checkCorpus() {
  const truth = json(path.join(holdout, "truth.json"));
  assert.deepEqual(Object.keys(truth).sort(), Object.keys(targets).sort());
  let regions = 0, negatives = 0;
  const hashes = {};
  for (const [id, sample] of Object.entries(truth)) {
    const bytes = readFileSync(path.join(holdout, id + ".png"));
    assert.equal(bytes.subarray(0, 8).toString("hex"), pngSignature, id);
    assert.equal(bytes.subarray(12, 16).toString("ascii"), "IHDR", id);
    assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [sample.width, sample.height], id);
    hashes[id] = sha(bytes);
    assert.equal(sample.regions.length, targets[id].length, id);
    assert.ok(new Set(sample.regions.map(row => normalize(row.text))).size === sample.regions.length, id);
    for (const [index, row] of sample.regions.entries()) {
      assert.ok(row.text.trim() && targets[id][index].trim() && validBox(coordinates(row), sample.width, sample.height), id);
    }
    regions += sample.regions.length;
    if (!sample.regions.length) negatives++;
  }
  assert.equal(new Set(Object.values(hashes)).size, 13);
  assert.equal(regions, 20);
  assert.equal(negatives, 4);
  return { truth, targets, hashes, model, lanes: 1, rounds: 1 };
}

function plan(mode) {
  return { kind: "llmchat-image-test-plan", version: 1, tasks: [
    { name: "视觉识字输入预算 " + mode, step: "recognize", source: "project", model, lanes: 1, rounds: 1, imageOcrBudget: budgetForMode(mode) },
  ] };
}

function prepare(corpus) {
  const root = mkdtempSync(path.join(workspace, "vlm-budget-desktop-"));
  writeJson(path.join(root, "manifest.json"), { kind: "llmchat-vlm-budget-holdout", version: 1, ...corpus });
  writeJson(path.join(root, "truth.json"), corpus.truth);
  for (const mode of modes) {
    const base = path.join(root, mode);
    const game = path.join(base, "game");
    for (const directory of ["data", "js", "img/pictures"]) mkdirSync(path.join(game, directory), { recursive: true });
    writeJson(path.join(game, "data/System.json"), { gameTitle: "視覚識字テスト", currencyUnit: "金貨", hasEncryptedImages: false });
    writeFileSync(path.join(game, "js/rmmz_core.js"), "// Isolated synthetic RPG Maker MZ fixture\n");
    for (const id of Object.keys(corpus.truth)) copyFileSync(path.join(holdout, id + ".png"), originalFile(root, mode, id));
    writeJson(path.join(base, "recognize-plan.json"), plan(mode));
  }
  verifyPrepared(root, corpus);
  console.log(root);
  return root;
}

const originalFile = (root, mode, id) => path.join(root, mode, "game", "img", "pictures", id + ".png");
function verifyPrepared(root, corpus) {
  const absolute = realpathSync(root);
  assert.equal(path.dirname(absolute).toLowerCase(), realpathSync(workspace).toLowerCase());
  assert.match(path.basename(absolute), /^vlm-budget-desktop-[\w-]+$/u);
  assert.deepEqual(json(path.join(absolute, "manifest.json")), { kind: "llmchat-vlm-budget-holdout", version: 1, ...corpus });
  assert.deepEqual(json(path.join(absolute, "truth.json")), corpus.truth);
  for (const mode of modes) {
    const game = path.join(absolute, mode, "game");
    assert.equal(realpathSync(game).toLowerCase(), game.toLowerCase());
    const files = readdirSync(path.join(game, "img", "pictures")).sort();
    assert.deepEqual(files, Object.keys(corpus.truth).map(id => id + ".png").sort());
    for (const [id, hash] of Object.entries(corpus.hashes)) assert.equal(sha(readFileSync(originalFile(absolute, mode, id))), hash, id);
    assert.deepEqual(json(path.join(absolute, mode, "recognize-plan.json")), plan(mode));
  }
  return absolute;
}

function normalize(text) {
  return text.normalize("NFC").replace(/\s+/gu, "");
}

function archiveRows(pages, catalog, truth) {
  const ids = new Map(catalog.map(row => [row.id, path.win32.basename(row.file, ".png")]));
  const rows = {};
  for (const page of pages) {
    assert.equal(page.offset, Object.keys(rows).length);
    assert.equal(page.total, Object.keys(truth).length);
    for (const row of page.items) {
      const id = ids.get(row.id);
      assert.ok(id && Object.hasOwn(truth, id) && !Object.hasOwn(rows, id), JSON.stringify(row.id));
      const sample = truth[id];
      assert.deepEqual([row.width, row.height], [sample.width, sample.height], id);
      assert.ok(["完成", "失败", "跳过"].includes(row.status), id + " archive is missing a terminal result");
      rows[id] = { status: row.status, reason: row.reason ?? "", lines: (row.regions ?? []).map(region => {
        assert.ok(typeof region.text === "string" && region.text.trim() && validBox(region.box, sample.width, sample.height), id);
        const [x0, y0, x1, y1] = region.box;
        return { text: region.text, x0, y0, x1, y1, reason: region.reason ?? "" };
      }) };
    }
  }
  assert.equal(Object.keys(rows).length, Object.keys(truth).length);
  return rows;
}

function screenState(row, selected) {
  return { version: 1, sourceHash: row.sourceHash, source: "ja", target: "zh-CN",
    state: selected ? "candidate" : "no-text", reason: "固定 OCR 留出样本", boxes: 0 };
}

function renderPlan(catalog, rows, corpus) {
  return catalog.map(row => {
    const id = path.win32.basename(row.file, ".png");
    const gold = corpus.truth[id].regions;
    const used = new Set();
    const placements = [];
    const regions = rows[id].lines.map(line => {
      const index = gold.findIndex((region, i) => !used.has(i) && normalize(region.text) === normalize(line.text));
      const selected = rows[id].status === "完成" && index >= 0;
      if (selected) {
        used.add(index);
        placements.push({ goldIndex: index, gold: gold[index], prediction: line, translation: corpus.targets[id][index] });
      }
      return { ...line, confidence: 100, selected, manualSelected: selected, ocrConfirmed: selected,
        translation: selected ? corpus.targets[id][index] : "", translationTarget: "zh-CN", error: "" };
    });
    const selected = placements.length > 0;
    return { id, placements, edit: { id: row.id, selected, selectionManual: true, ocrCompleted: true, completed: !selected,
      noTranslationNeeded: !selected, error: "", regions, screening: screenState(row, selected) } };
  });
}

async function waitFor(read, label, timeout = 45_000, interval = 500) {
  const deadline = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await delay(interval);
  } while (Date.now() < deadline);
  throw Error("Timeout: " + label);
}

function loopback(value) {
  const url = new URL(value);
  assert.equal(url.protocol, "http:");
  assert.equal(url.hostname, "127.0.0.1");
  assert.ok(!url.username && !url.password && !url.search && !url.hash && url.pathname === "/");
  return url.origin;
}

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}

async function freeBackendPort() {
  const server = createServer();
  const origin = await listen(server);
  await new Promise(resolve => server.close(resolve));
  return new URL(origin).port;
}

const allowGet = new Set(["/", "/api/version", "/api/tags", "/api/ps", "/v1/models", "/models"]);
const allowPost = new Set(["/api/show", "/api/chat", "/v1/chat/completions"]);
function allowedModelRequest(method, route, request) {
  if (method === "GET") return allowGet.has(route);
  return method === "POST" && allowPost.has(route) && (request?.model ?? request?.name) === model;
}

async function localModel(origin) {
  if (args["llama-cpp"]) {
    const response = await fetch(origin + "/models", { redirect: "error", signal: AbortSignal.timeout(5_000) });
    assert.ok(response.ok, "The local llama.cpp catalog could not be read");
    const found = (await response.json()).data?.find(row => row.id === model);
    assert.ok(found?.architecture?.input_modalities?.includes("image"), model + " lacks a registered vision projector");
    const provider = await fetch(origin + "/props", { redirect: "error", signal: AbortSignal.timeout(5_000) });
    assert.ok(provider.ok, "The llama.cpp status could not be read");
    return { name: model, provider: "llama.cpp", build: (await provider.json()).build_info ?? null };
  }
  const response = await fetch(origin + "/api/tags", { redirect: "error", signal: AbortSignal.timeout(5_000) });
  assert.ok(response.ok, "The local Ollama cache could not be read");
  const found = (await response.json()).models?.find(row => row.name === model || row.model === model);
  assert.ok(found && /^[0-9a-f]{64}$/iu.test(found.digest), model + " is not already cached with a digest");
  return { name: model, digest: found.digest };
}

async function relay(upstream) {
  const blocked = [];
  const server = createServer(async (req, res) => {
    try {
      const route = new URL(req.url, "http://127.0.0.1").pathname;
      let body;
      if (req.method === "POST") {
        const chunks = [];
        let bytes = 0;
        for await (const chunk of req) {
          bytes += chunk.length;
          assert.ok(bytes <= 16 * 1024 * 1024, "Model request is too large");
          chunks.push(chunk);
        }
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      }
      if (!allowedModelRequest(req.method, route, body)) {
        blocked.push({ method: req.method, route });
        res.writeHead(403, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "Offline comparison only" }));
        return;
      }
      const response = await fetch(upstream + route, { method: req.method, headers: { "Content-Type": "application/json" },
        body: body && JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(360_000) });
      res.writeHead(response.status, { "Content-Type": response.headers.get("content-type") || "application/json" });
      if (response.body) for await (const chunk of response.body) res.write(chunk);
      res.end();
    } catch (error) {
      if (!res.headersSent) res.writeHead(502);
      res.end(JSON.stringify({ error: error.message }));
    }
  });
  return { origin: await listen(server), blocked, close() { server.close(); server.closeAllConnections(); } };
}

function bootstrap({ mode, config, backend, trace, reportPath }) {
  const archiveUrl = value => /\.tar(?:$|[./?#])/iu.test(decodeURIComponent(value)) || /\/api\/ocr\/model-files\//iu.test(value);
  for (const [key, value] of Object.entries(config)) localStorage.setItem(key, typeof value === "string" ? value : JSON.stringify(value));
  const nativeFetch = window.fetch.bind(window);
  const nativeOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    if (archiveUrl(String(url))) throw Error("Browser OCR archive access disabled in this run");
    return nativeOpen.call(this, method, url, ...rest);
  };
  const blobs = new WeakMap(), bitmaps = new WeakMap(), canvases = new WeakMap(), encoded = new Map();
  const createBitmap = window.createImageBitmap.bind(window);
  let activeImageId;
  window.createImageBitmap = async (blob, ...rest) => {
    const bitmap = await createBitmap(blob, ...rest);
    const id = blobs.get(blob);
    if (id) { bitmaps.set(bitmap, id); if (!rest.length) activeImageId = id; }
    return bitmap;
  };
  const draw = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function (bitmap, ...rest) {
    const id = bitmaps.get(bitmap);
    if (id) canvases.set(this.canvas, id);
    return draw.call(this, bitmap, ...rest);
  };
  const encode = HTMLCanvasElement.prototype.toDataURL;
  HTMLCanvasElement.prototype.toDataURL = function (...rest) {
    const data = encode.call(this, ...rest);
    const id = canvases.get(this);
    if (id) {
      if (encoded.size >= 4) encoded.delete(encoded.keys().next().value);
      encoded.set(data, id);
    }
    return data;
  };
  const invoke = (...args) => window.__TAURI_INTERNALS__.invoke(...args);
  const report = (file, entry) => invoke("write_file_bytes", {
    path: file, contents: [...new TextEncoder().encode(JSON.stringify(entry))],
  });
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    if (archiveUrl(url.href)) throw Error("Browser OCR archive access disabled in this run");
    if (url.hostname === "127.0.0.1" && url.port === "17800") {
      url.port = new URL(backend).port;
      input = input instanceof Request ? new Request(url, input) : url;
    }
    if (url.origin === backend && url.pathname === "/api/game-images/model" && typeof init?.body === "string") {
      const body = JSON.parse(init.body);
      if (!body.imageOcr || body.gameModelRole !== "recognize") throw Error("Unexpected model request in the OCR comparison");
      if (!/^data:image\/png;base64,/u.test(body.image) || !/^[0-9a-f-]{36}$/iu.test(body.taskId)) throw Error("Malformed VLM request");
      const imageId = encoded.get(body.image) ?? (body.groupedImageOcr ? activeImageId : undefined);
      const base64 = body.image.slice(body.image.indexOf(",") + 1);
      const prefix = Uint8Array.from(atob(base64.slice(0, 32)), char => char.charCodeAt(0));
      const view = new DataView(prefix.buffer);
      const pngBytes = Math.floor(base64.length * 3 / 4) - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);
      const startedAt = Date.now();
      let response;
      try {
        response = await nativeFetch(input, init);
        return response;
      } finally {
        // Grouped lettering uses one lane and may encode a fresh PNG from the local helper.
        await report(trace + "\\" + body.taskId + ".json", { imageId, width: view.getUint32(16), height: view.getUint32(20),
          model: body.model, pngBytes, startedAt, requestMs: Date.now() - startedAt, httpStatus: response?.status ?? 0,
          mode,
          grouped: Boolean(body.groupedImageOcr), performanceTaskId: body.performanceTaskId });
      }
    }
    const response = await nativeFetch(input, init);
    if (url.origin === backend && url.pathname === "/api/game-images/preview" && url.searchParams.get("translated") !== "1") {
      const blob = response.blob.bind(response);
      response.blob = async () => {
        const value = await blob();
        const id = url.searchParams.get("id");
        if (id) blobs.set(value, id);
        return value;
      };
    }
    return response;
  };
  let seen;
  setInterval(async () => {
    try {
      const control = await nativeFetch("./control.json?t=" + Date.now()).then(response => response.json());
      if (!control.id || control.id === seen) return;
      seen = control.id;
      if (control.close) await invoke("finish_app_close");
      else if (control.reload && sessionStorage.getItem("ocr-budget-reload") !== seen) {
        sessionStorage.setItem("ocr-budget-reload", seen);
        location.reload();
      } else await report(reportPath, { id: seen, mode });
    } catch { /* Control is checked again after startup. */ }
  }, 350);
}

function install({ root, mode, appSource, frontend, backendPort, relayOrigin }) {
  const arm = path.join(root, mode);
  const app = path.join(arm, "app"), game = path.join(arm, "game");
  const preview = path.join(arm, "preview"), version = path.join(preview, "versions", "vlm-budget");
  const trace = path.join(arm, "requests"), reportPath = path.join(arm, "ready.json");
  const paths = Object.fromEntries(["data", "projects", "ocr", "unity", "temp", "webview"].map(key => [key, path.join(app, key)]));
  const packages = path.join(arm, "packages");
  assert.ok(!existsSync(app), "Use a newly prepared root for reruns");
  for (const directory of [paths.data, paths.temp, trace, version, packages]) mkdirSync(directory, { recursive: true });
  const exes = ["llmchat.exe", "llmchat-backend.exe"];
  for (const name of exes) copyFileSync(path.join(appSource, name), path.join(app, name));
  // The resources junction is read by the isolated copy. User data and caches use dedicated directories.
  const resources = path.join(appSource, "resources");
  if (existsSync(resources)) symlinkSync(resources, path.join(app, "resources"), "junction");
  writeJson(path.join(app, "storage-paths.json"), { active: paths });
  const modelEndpoint = relayOrigin + "/v1/chat/completions";
  writeFileSync(path.join(paths.data, "config.ini"), "[General]\nport=" + backendPort +
    "\napiUrl=" + modelEndpoint + "\napiKey=\nproxyMode=direct\n");
  cpSync(frontend, version, { recursive: true, dereference: true });
  writeFileSync(path.join(preview, "active-version"), "vlm-budget");
  const backend = "http://127.0.0.1:" + backendPort;
  const config = {
    "llmchat-main-view": { page: "unity" },
    "llmchat-game-workspace": { view: "detail", mode: "offline", game: { gameDir: game, engine: "RPG Maker MZ", name: "视觉识字留出集" } },
    "llmchat-model-profiles": { [model]: { apiUrl: modelEndpoint, apiKey: "", ...(args["llama-cpp"] ? { runtime: "llama.cpp", vision: true } : {}) } },
    "llmchat-ollama-url": modelEndpoint,
    "llmchat-ollama-context-length": 8192,
    ["llmchat-game-image-options:" + game]: { strategy: "full", source: "ja", target: "zh-CN", mode: "fast",
      concurrency: 1, translationKind: "llm", translationModel: model, reviewModel: "", onlySourceLanguage: false, skipTargetLanguage: false },
    ["llmchat-image-stage-models:" + game]: { recognize: model, refineMethod: "off", confidence: "0" },
    ["llmchat-game-image-export:" + game.replaceAll("\\", "/").toLowerCase()]: { outputDir: packages },
    ["llmchat-unity-deployment:" + game.replaceAll("\\", "/").toLowerCase()]: { disabled: ["scan", "text", "mosaic"] },
    ["llmchat-game-launch-after-apply:" + game]: false,
  };
  writeFileSync(path.join(version, "ocr-budget-bootstrap.js"), "(" + bootstrap.toString() + ")(" +
    JSON.stringify({ mode, config, backend, trace, reportPath }) + ");\n");
  const htmlPath = path.join(version, "index.html");
  const html = readFileSync(htmlPath, "utf8");
  assert.match(html, /<script\b[^>]*\btype="module"/u);
  writeFileSync(htmlPath, html.replace(/<script\b[^>]*\btype="module"/u, '<script src="./ocr-budget-bootstrap.js"></script>$&'));
  const controlPath = path.join(version, "control.json");
  const control = options => {
    const id = randomUUID();
    writeJson(controlPath + ".tmp", { ...options, id });
    renameSync(controlPath + ".tmp", controlPath);
    return id;
  };
  control({});
  return { arm, app, game, preview, paths, trace, reportPath, backend, control };
}

async function queue(app, operation, fields = {}, tolerate = []) {
  const request = { version: 1, requestId: randomUUID(), operation, ...fields };
  const script = "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); & $env:LLMCHAT_VLM_PROBE_CLI -ApplicationDirectory $env:LLMCHAT_VLM_PROBE_APP -RequestJson $env:LLMCHAT_VLM_PROBE_REQUEST; exit $LASTEXITCODE";
  const call = await execute("pwsh.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    cwd: repo, windowsHide: true, timeout: 52_000, maxBuffer: 10 * 1024 * 1024,
    env: { ...process.env, LLMCHAT_VLM_PROBE_CLI: path.join(repo, "scripts", "test-queue.ps1"),
      LLMCHAT_VLM_PROBE_APP: app, LLMCHAT_VLM_PROBE_REQUEST: JSON.stringify(request) },
  }).catch(error => { if (error.stdout?.trim()) return error; throw error; });
  const reply = JSON.parse(call.stdout);
  assert.equal(reply.requestId, request.requestId);
  if (!reply.ok && tolerate.includes(reply.error.code)) return;
  assert.ok(reply.ok, operation + " " + JSON.stringify(reply.error));
  return reply.data;
}

async function images(instance, operation, fields = {}) {
  const response = await fetch(instance.backend + "/api/game-images/" + operation, { method: "POST",
    headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(45_000),
    body: JSON.stringify({ gamePath: instance.game, ...fields }) });
  const result = await response.json();
  assert.ok(response.ok, operation + " " + JSON.stringify(result));
  return result;
}

function capturedRequests(trace, mode, catalog, run) {
  const sampleIds = new Map(catalog.map(row => [row.id, path.win32.basename(row.file, ".png")]));
  const requests = Object.fromEntries([...sampleIds.values()].map(id => [id, []]));
  for (const name of readdirSync(trace)) {
    const request = json(path.join(trace, name));
    const id = sampleIds.get(request.imageId);
    assert.ok(id && request.mode === mode && request.model === model, "Unattributed or mismatched VLM request: " + name);
    if (request.performanceTaskId) assert.equal(request.performanceTaskId, run.runId);
    assert.ok(request.width > 0 && request.height > 0 && request.pngBytes > 0 && request.requestMs >= 0, name);
    requests[id].push(request);
  }
  for (const [id, entries] of Object.entries(requests)) {
    assert.ok(entries.length, id + " did not reach the VLM");
    entries.sort((a, b) => a.startedAt - b.startedAt);
  }
  const first = requests["large-menu"][0];
  assert.equal(Math.max(first.width, first.height), mode === "adaptive" ? 1024 : 1600, "The built frontend did not switch budgets");
  return requests;
}

async function readArchive(app, taskId, scope) {
  const archived = await waitFor(() => queue(app, "results", { taskId }, ["RESULT_NOT_ARCHIVED"]), "OCR archive", 900_000, 1400);
  const [run] = archived.runs;
  assert.equal(archived.runs.length, 1);
  assert.ok(run.imageDetails && run.selected === 13 && run.status !== "已暂停", JSON.stringify(run));
  const pages = [];
  for (let offset = 0; offset < 13; offset += 5) pages.push(await queue(app, "results", { taskId, runId: run.runId, offset, limit: 5 }));
  await waitFor(async () => {
    const final = await queue(app, "formal-status", { scope });
    return !final.testRunning && !final.formalBusy;
  }, "Queue idle after archive");
  return { run, pages };
}

const placementCheck = String.raw`
import json, math, sys
from PIL import Image, ImageChops, ImageDraw
spec = json.load(sys.stdin)

def bounds(row, w, h, pad=0):
    return (max(0, math.floor(row["x0"]) - pad), max(0, math.floor(row["y0"]) - pad),
            min(w, math.ceil(row["x1"]) + pad), min(h, math.ceil(row["y1"]) + pad))

def overlap(a, b):
    common = max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))
    area = lambda box: (box[2] - box[0]) * (box[3] - box[1])
    return common / (area(a) + area(b) - common)

def visible_channels(image):
    r, g, b, alpha = image.convert("RGBA").split()
    return [ImageChops.multiply(channel, alpha) for channel in (r, g, b)] + [alpha]

def compare(original, rendered, spec):
    w, h = original.size
    assert rendered.size == original.size
    mask = Image.new("L", original.size)
    for before, after in zip(visible_channels(original), visible_channels(rendered)):
        delta = ImageChops.difference(before, after)
        mask = ImageChops.lighter(mask, delta.point(lambda value: 255 if value > 3 else 0))
    allowed = Image.new("L", original.size)
    allowed_draw = ImageDraw.Draw(allowed)
    for row in spec["gold"]:
        x0, y0, x1, y1 = bounds(row, w, h, 12)
        allowed_draw.rectangle((x0, y0, x1 - 1, y1 - 1), fill=255)
    check = []
    for region in spec["placements"]:
        gold = bounds(region["gold"], w, h)
        prediction = bounds(region["prediction"], w, h)
        intersect = (max(gold[0], prediction[0]), max(gold[1], prediction[1]),
                     min(gold[2], prediction[2]), min(gold[3], prediction[3]))
        common = mask.crop(intersect).histogram()[255] if intersect[2] > intersect[0] and intersect[3] > intersect[1] else 0
        iou = overlap(gold, prediction)
        check.append(dict(region, iou=iou, changedInside=common,
                          changedInPrediction=mask.crop(prediction).histogram()[255], placed=iou >= 0.5 and common > 0))
    return {"changedPixels": mask.histogram()[255],
            "changedOutsideGold": ImageChops.subtract(mask, allowed).histogram()[255], "regions": check}

if spec.get("selfCheck"):
    original = Image.new("RGBA", (32, 32))
    rendered = original.copy()
    rendered.putpixel((3, 3), (255, 255, 255, 255))
    rendered.putpixel((30, 30), (255, 255, 255, 255))
    rendered.putpixel((31, 31), (255, 255, 255, 0))
    gold = dict(x0=2, y0=2, x1=6, y1=6)
    print(json.dumps(compare(original, rendered, {"gold": [gold], "placements": [{"gold": gold, "prediction": gold}]})))
else:
    with Image.open(spec["source"]) as original, Image.open(spec["rendered"]) as rendered:
        print(json.dumps(compare(original, rendered, spec), ensure_ascii=True))
`;

async function checkPixels(input) {
  const child = spawn(args.python, ["-B", "-c", placementCheck], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const stdout = [], stderr = [];
  child.stdout.on("data", bytes => stdout.push(bytes));
  child.stderr.on("data", bytes => stderr.push(bytes));
  const exited = once(child, "close");
  child.stdin.on("error", () => {});
  child.stdin.end(JSON.stringify(input));
  const [code] = await exited;
  assert.equal(code, 0, Buffer.concat(stderr).toString("utf8"));
  return JSON.parse(Buffer.concat(stdout).toString("utf8"));
}

async function inspectPlacement({ root, instance, mode, corpus, plans }) {
  const saved = (await images(instance, "load")).images;
  const output = path.join(root, "placements", mode);
  mkdirSync(output, { recursive: true });
  const details = {};
  for (const row of saved) {
    const item = plans.find(plan => plan.edit.id === row.id);
    assert.ok(item, "Unexpected saved render row");
    const { id, placements } = item;
    const render = row.renderedFile && row.renderedHash && row.renderedKind === "generated";
    if (!placements.length) assert.ok(!render, id + " rendered without a recognized source match");
    if (!render) {
      details[id] = { artifact: null, reason: row.error || (placements.length ? "未生成译图" : "无精确原文匹配"),
        regions: placements.map(region => ({ ...region, placed: false })) };
      continue;
    }
    const params = new URLSearchParams({ gamePath: instance.game, id: row.id, translated: "1" });
    const response = await fetch(instance.backend + "/api/game-images/preview?" + params, { signal: AbortSignal.timeout(30_000) });
    assert.ok(response.ok, id + " could not read the real saved render");
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(bytes.subarray(0, 8).toString("hex"), pngSignature, id);
    const artifact = path.join(output, id + ".png");
    writeFileSync(artifact, bytes);
    details[id] = { artifact, sha256: sha(bytes), renderedHash: row.renderedHash, ...await checkPixels({
      source: originalFile(root, mode, id), rendered: artifact, placements, gold: corpus.truth[id].regions,
    }) };
  }
  assert.equal(Object.keys(details).length, 13);
  writeJson(path.join(output, "placement.json"), details);
  return details;
}

async function workbench(instance, mode, reload) {
  const { app, game } = instance;
  const token = instance.control({ reload });
  await waitFor(() => {
    try { const value = json(instance.reportPath); return value.id === token && value.mode === mode; }
    catch { return false; }
  }, mode + " desktop bootstrap");
  const expected = path.win32.normalize(game + ":text").toLowerCase();
  const { project } = await waitFor(async () => {
    const state = await queue(app, "formal-status", {}, ["APP_NOT_RUNNING", "APP_STARTING", "ENDPOINT_UNAVAILABLE"]);
    return state?.project && state;
  }, mode + " project");
  assert.equal(path.win32.normalize(project.scope).toLowerCase(), expected, "The pipe belongs to the wrong project");
  await queue(app, "formal-open", { scope: project.scope, target: "view.images" });
  return project.scope;
}

async function queueRun(instance, scope, mode) {
  const { app, arm } = instance;
  const plan = readFileSync(path.join(arm, "recognize-plan.json"), "utf8");
  await waitFor(() => queue(app, "validate", { scope, plan }, ["NO_PROJECT", "PROJECT_REQUIRED"]), "Image queue input");
  const queueReceipt = await queue(app, "import", { scope, plan });
  assert.equal(queueReceipt.taskIds.length, 1);
  const [taskId] = queueReceipt.taskIds;
  const state = await queue(app, "status");
  assert.equal(state.project?.scope, scope);
  assert.ok(state.jobs.some(job => job.id === taskId && job.status === "待开始"));
  writeJson(path.join(arm, "queue-receipt.json"), queueReceipt);
  await queue(app, "start", { scope, taskId });
  console.log(mode + " VLM queued " + taskId);
  const { run, pages } = await readArchive(app, taskId, scope);
  writeJson(path.join(arm, "ocr-archive.json"), { taskId, run, pages });
  assert.ok(run.performance.models.length === 1 && run.performance.models[0].model === model, "Unexpected archived VLM");
  assert.equal(run.imageOcrBudget, budgetForMode(mode), "The desktop queue did not archive the requested budget");
  return { taskId, run, pages };
}

async function render(instance, scope) {
  const { app } = instance;
  const target = "images.render";
  await waitFor(async () => {
    const state = await queue(app, "formal-status", { scope });
    return state.formal.some(row => row.target === target && row.actions.includes("start"));
  }, "Formal render readiness");
  const { runs } = await queue(app, "formal-results", { scope, limit: 30 });
  const prior = new Set(runs.map(run => run.taskId));
  const start = await queue(app, "formal-start", { scope, target });
  assert.equal(start.accepted, true);
  return waitFor(async () => {
    const status = await queue(app, "formal-status", { scope });
    if (status.lastError?.target === target) throw Error(status.lastError.message);
    const row = status.formal.find(entry => entry.target === target);
    if (row?.pending || row?.state === "running" || status.formalBusy) return;
    const { runs } = await queue(app, "formal-results", { scope, limit: 30 });
    return runs.find(run => !prior.has(run.taskId) && run.step === "render");
  }, "Formal render archive", 300_000, 900);
}

function canPublish(result, expectedRegions) {
  return result.artifact && result.changedOutsideGold === 0 && result.regions.length === expectedRegions &&
    result.regions.every(row => row.placed);
}

async function publish(instance, scope, mode, corpus, placements) {
  const { app, arm, game } = instance;
  const saved = (await images(instance, "load")).images;
  const approved = new Set(Object.entries(placements).filter(([id, result]) =>
    canPublish(result, corpus.truth[id].regions.length)).map(([id]) => id));
  if (!approved.size) return { applied: [], skipped: "没有同时通过识字、排字和范围外像素校验的图片" };
  await images(instance, "save-many", { images: saved.map(row => ({
    id: row.id, selected: approved.has(path.win32.basename(row.file, ".png")), selectionManual: true,
  })) });
  await workbench(instance, mode, true);
  await queue(app, "formal-open", { scope, target: "view.deployment" });
  const target = "deployment.workflow";
  await waitFor(async () => {
    const status = await queue(app, "formal-status", { scope });
    return !status.formalBusy && status.formal.some(row => row.target === target && row.actions.includes("start"));
  }, "Deployment readiness");
  assert.equal((await queue(app, "formal-start", { scope, target })).accepted, true);
  await waitFor(async () => {
    const status = await queue(app, "formal-status", { scope });
    if (status.lastError?.target === target) throw Error(status.lastError.message);
    return !status.formalBusy && status.formal.some(row => row.target === target && row.state === "done");
  }, "Real generate and apply completion", 300_000, 900);
  const packages = path.join(arm, "packages");
  const candidates = readdirSync(packages).filter(name => name.endsWith(".llmchat-images"));
  assert.equal(candidates.length, 1);
  const pack = path.join(packages, candidates[0]);
  const receipt = json(path.join(pack, "receipts", "receipt.json"));
  const applied = [];
  for (const row of saved) {
    const id = path.win32.basename(row.file, ".png");
    const actual = sha(readFileSync(path.join(game, row.file)));
    if (!approved.has(id)) {
      assert.equal(actual, corpus.hashes[id], id + " was selected for no write");
      continue;
    }
    const written = receipt.files.find(file => file.relativePath.replaceAll("\\", "/") === row.file.replaceAll("\\", "/"));
    assert.equal(written?.state, "applied");
    assert.equal(written.before.sha256, corpus.hashes[id]);
    assert.equal(actual, placements[id].sha256);
    assert.equal(actual, written.after.sha256);
    applied.push(id);
  }
  assert.equal(applied.length, approved.size);
  return { applied, pack };
}

async function runMode({ root, mode, appSource, frontend, relayOrigin, corpus }) {
  const instance = install({ root, mode, appSource, frontend, backendPort: await freeBackendPort(), relayOrigin });
  const { app, arm, game, preview, paths, trace } = instance;
  const child = spawn(path.join(app, "llmchat.exe"), [], { cwd: app, stdio: "ignore", windowsHide: true, env: {
    ...process.env, LLMCHAT_FRONTEND_PREVIEW: preview, APPDATA: path.join(arm, "roaming"), LOCALAPPDATA: path.join(arm, "local"),
    TEMP: paths.temp, TMP: paths.temp,
  } });
  const exited = once(child, "exit");
  void exited.catch(() => {});
  try {
    await workbench(instance, mode, false);
    const scanned = await images(instance, "scan");
    assert.equal(path.win32.normalize(scanned.root).toLowerCase(), game.toLowerCase());
    const catalog = scanned.images;
    assert.deepEqual(catalog.map(image => path.win32.basename(image.file)).sort(), Object.keys(corpus.truth).map(id => id + ".png").sort());
    assert.ok(catalog.every(row => row.sourceFile && row.sourceHash && !row.renderedFile && !row.ocrCompleted && !row.error));
    await images(instance, "save-many", { images: catalog.map(row => ({ id: row.id, selected: true, selectionManual: true, screening: screenState(row, true) })) });
    const scope = await workbench(instance, mode, true);
    const { taskId, run, pages } = await queueRun(instance, scope, mode);
    const rows = archiveRows(pages, catalog, corpus.truth);
    const requests = capturedRequests(trace, mode, catalog, run);
    const renders = renderPlan(catalog, rows, corpus);
    writeJson(path.join(arm, "render-input.json"), renders);
    await images(instance, "save-many", { images: renders.map(item => item.edit) });
    let renderArchive = null;
    if (renders.some(item => item.edit.selected)) {
      const renderScope = await workbench(instance, mode, true);
      renderArchive = await render(instance, renderScope);
      writeJson(path.join(arm, "render-archive.json"), renderArchive);
    }
    const placements = await inspectPlacement({ root, instance, mode, corpus, plans: renders });
    for (const [id, row] of Object.entries(rows)) {
      row.requests = requests[id];
      row.requestMs = row.requests.reduce((sum, request) => sum + request.requestMs, 0);
      row.elapsedMs = Math.max(...row.requests.map(request => request.startedAt + request.requestMs)) - row.requests[0].startedAt;
      row.writtenRegions = placements[id].regions.filter(region => region.placed)
        .map(region => ({ ...region.prediction, text: region.translation }));
    }
    const deployment = args.publish ? await publish(instance, scope, mode, corpus, placements) : undefined;
    return { scope, taskId, run, renderArchive, rows, placements, deployment };
  } finally {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      instance.control({ close: true });
      const result = await Promise.race([exited, delay(15_000, null, { ref: false })]);
      assert.ok(result, "The isolated desktop is still running. PID " + child.pid);
    }
  }
}

async function run(root, corpus) {
  assert.ok(args.root && args.app && args.frontend, "--run requires --root, --app and --frontend built from the same merged version");
  assert.ok(["baseline-first", "adaptive-first"].includes(args.order));
  const appSource = realpathSync(args.app);
  const frontend = realpathSync(args.frontend);
  const upstream = loopback(args["llama-cpp"] || args.ollama);
  const runOrder = args.order === "adaptive-first" ? [...modes].reverse() : modes;
  for (const mode of modes) assert.ok(!existsSync(path.join(root, mode, "app")), "Use a fresh --prepare directory");
  const modelBefore = await localModel(upstream);
  const proxy = await relay(upstream);
  const report = { model: modelBefore, build: { appSource, frontend }, runOrder, cases: 13, regions: 20, noText: 4, runs: {},
    timingMethod: "逐图 elapsedMs 从首个视觉请求发出算到最后一个视觉响应，整轮耗时取桌面队列归档。两轮按所选顺序测试同一模型，后跑模式可能复用已驻留权重。",
    placementMethod: "固定译文只填入同图精确原文匹配的识别框。正式出图后核对交叠和实际像素变化。可见字形及译文语义需人工核对。" };
  const reportFile = path.join(root, "report.json");
  try {
    for (const mode of runOrder) {
      assert.deepEqual(await localModel(upstream), modelBefore);
      report.runs[mode] = await runMode({ root, mode, appSource, frontend, relayOrigin: proxy.origin, corpus });
      writeJson(reportFile, report);
    }
    assert.deepEqual(await localModel(upstream), modelBefore);
    assert.deepEqual(proxy.blocked, []);
    if (!args.publish) verifyPrepared(root, corpus);
    const predictions = Object.fromEntries(modes.map(mode => [mode, report.runs[mode].rows]));
    const predictionsFile = path.join(root, "predictions.json");
    writeJson(predictionsFile, predictions);
    const score = await execute(process.execPath, [path.join(repo, "frontend/scripts/game-image-ocr-budget-check.mjs"),
      "--predictions", predictionsFile, "--truth", path.join(root, "truth.json"), "--output", path.join(root, "quality")]);
    console.log(score.stdout);
    report.quality = path.join(root, "quality", "comparison.json");
    writeJson(reportFile, report);
  } catch (error) {
    report.error = String(error);
    report.blockedRequests = proxy.blocked;
    writeJson(reportFile, report);
    throw error;
  } finally {
    proxy.close();
  }
}

async function checkLogic(corpus) {
  assert.deepEqual(modes.map(mode => plan(mode).tasks[0].imageOcrBudget), ["original", "adaptive"]);
  assert.ok(allowedModelRequest("POST", "/api/chat", { model }));
  assert.ok(!allowedModelRequest("POST", "/api/pull", { model }));
  assert.ok(!allowedModelRequest("POST", "/api/chat", { model: model + "-other" }));
  assert.throws(() => loopback("https://example.com"));
  const catalog = Object.keys(corpus.truth).map(id => ({ id, file: id + ".png", sourceHash: corpus.hashes[id] }));
  const items = catalog.map(({ id }) => ({ id, width: corpus.truth[id].width, height: corpus.truth[id].height, status: "完成",
    regions: corpus.truth[id].regions.map(row => ({ text: row.text, box: coordinates(row) })) }));
  const pages = [0, 5, 10].map(offset => ({ offset, total: 13, items: items.slice(offset, offset + 5) }));
  const rows = archiveRows(pages, catalog, corpus.truth);
  assert.throws(() => archiveRows(pages.slice(1), catalog, corpus.truth));
  const renders = renderPlan(catalog, rows, corpus);
  assert.equal(renders.filter(item => item.edit.selected).length, 9);
  assert.equal(renders.reduce((sum, item) => sum + item.placements.length, 0), 20);
  rows["large-menu"].lines[0].text = "未匹配";
  assert.equal(renderPlan(catalog, rows, corpus)[0].placements.length, 2);
  const pixels = await checkPixels({ selfCheck: true });
  assert.deepEqual([pixels.changedPixels, pixels.changedOutsideGold, pixels.regions[0].changedInside, pixels.regions[0].placed], [2, 1, 1, true]);
  const output = { ...pixels, artifact: true };
  assert.equal(canPublish(output, 1), false);
  assert.equal(canPublish({ ...output, changedOutsideGold: 0 }, 1), true);
  assert.equal(canPublish({ ...output, changedOutsideGold: 0 }, 2), false);
  console.log("PASS 13 frozen PNGs, 20 regions, 4 no-text samples, paged archive, fixed render inputs, pixel placement and local model guards");
}

assert.equal([args.prepare, args.check, args.run].filter(Boolean).length, 1, "Use exactly one of --prepare, --check or --run");
const corpus = checkCorpus();
if (args.prepare) prepare(corpus);
else if (args.check) {
  if (args.root) verifyPrepared(args.root, corpus);
  await checkLogic(corpus);
} else {
  assert.ok(args.root, "--root is the prepared corpus directory");
  await run(verifyPrepared(args.root, corpus), corpus);
}
