import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";

// Run without arguments for CPU canvas/replay. --paddle-cpu reads the local portable PP-OCRv6 cache for WASM.
// --output DIR exports PNG, truth and comparison JSON.
// --predictions FILE scores actual captures against --truth FILE. Structure: {baseline: {sampleId:
// {lines: [{text,x0,y0,x1,y1}], requests: [{width,height,pngBytes}], elapsedMs}}, adaptive: {...}}.
// Coordinates are original image pixels. Optional writtenRegions uses the same shape after reading the delivered artifact.
const { values } = parseArgs({ options: {
  browser: { type: "string" }, output: { type: "string" }, predictions: { type: "string" }, truth: { type: "string" },
  "paddle-cpu": { type: "boolean" },
} });
assert.equal(Boolean(values.predictions), Boolean(values.truth), "Pass --predictions and --truth together");
assert.ok(!(values.predictions && values["paddle-cpu"]), "Use --paddle-cpu or score --predictions");

async function exercise(recognizeGameImage, exportImages, paddleCpu) {
  const samples = [
    { id: "large-menu", mode: "compact", rows: [
      ["はじめから", 230, 230, 80], ["つづきから", 230, 420, 84], ["設定を開く", 230, 610, 76],
    ] },
    { id: "tiny-edge-label", mode: "detail", rows: [
      ["残り時間 08:32", 21, 49, 20], ["あと１回だけ", 250, 87, 19],
    ] },
    { id: "mixed-sizes", mode: "detail", rows: [["戦闘記録", 700, 435, 90], ["第１２章・城門前", 705, 473, 21]] },
    { id: "dense-text", mode: "detail", rows: [
      "敵が近づいている", "攻撃力が上がった", "魔法を選んでください", "次の目的地へ進む",
      "持ち物がいっぱいです", "発見した宝物を記録", "この場所でセーブする",
    ].map((text, index) => [text, 820, 360 + 48 * index, 30]) },
    { id: "vertical-with-numbers", mode: "detail", rows: [
      [["攻", "撃", "力", "12", "上", "昇"], 1480, 350, 42], [["東", "の", "門", "へ"], 1315, 305, 42],
    ] },
    { id: "transparent", mode: "alpha", rows: [["みつけた！", 960, 720, 38]] },
    { id: "transparent-outline", mode: "alpha", outline: true, rows: [["大成功だよ♡", 775, 410, 55]] },
    { id: "outlined-on-flat", mode: "detail", outline: true, rows: [["しばらくお待ちください", 730, 628, 23]] },
    { id: "framed-scene", mode: "whole", border: true, rows: [["月の神殿", 1360, 260, 32]] },
    { id: "lookalike-icons", mode: "whole", icons: true, rows: [] },
    { id: "interior-icon-strip", mode: "compact-then-whole", icons: true, rows: [] },
    { id: "blank", mode: "whole", rows: [] },
    { id: "empty-alpha", mode: "whole", transparent: true, rows: [] },
  ];
  const width = 2417, height = 1379;
  let runner, initializedMs;
  if (paddleCpu) {
    const started = performance.now();
    const { PaddleOCR } = await import("/paddle/index.mjs");
    const archives = await Promise.all(["detect", "recognize"].map(async role => {
      const response = await fetch("/paddle/model-bytes/" + role);
      if (!response.ok) throw Error("Unable to load the local " + role + " model (HTTP " + response.status + ")");
      const raw = atob(await response.text());
      const bytes = new Uint8Array(raw.length);
      for (let index = 0; index < raw.length; index++) bytes[index] = raw.charCodeAt(index);
      return new Blob([bytes]);
    }));
    const urls = archives.map(archive => URL.createObjectURL(archive));
    try {
      runner = await PaddleOCR.create({ initialize: true, worker: true,
        textDetectionModelName: "PP-OCRv6_small_det", textRecognitionModelName: "PP-OCRv6_small_rec",
        textDetectionModelAsset: { url: urls[0] }, textRecognitionModelAsset: { url: urls[1] },
        textDetMaxSideLimit: 4000, textDetBoxThresh: .3, textRecScoreThresh: 0,
        ortOptions: { backend: "wasm", wasmPaths: new URL("/ort/", location.href).href, numThreads: 1, simd: true } });
    } finally {
      for (const url of urls) URL.revokeObjectURL(url);
    }
    initializedMs = Math.round(performance.now() - started);
  }
  const toBlob = canvas => new Promise(resolveBlob => canvas.toBlob(resolveBlob, "image/png"));
  const captures = new WeakMap();
  const drawImage = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function (image, ...args) {
    const rect = args.length === 8 ? args.slice(0, 4) : [0, 0, image.width, image.height];
    captures.set(this.canvas, rect);
    return drawImage.call(this, image, ...args);
  };
  const toDataURL = HTMLCanvasElement.prototype.toDataURL;
  let transmitted;
  HTMLCanvasElement.prototype.toDataURL = function (...args) {
    const encoded = toDataURL.call(this, ...args);
    const { width: sendWidth, height: sendHeight } = this;
    const pngBytes = atob(encoded.split(",")[1]).length;
    transmitted = { width: sendWidth, height: sendHeight, pngBytes, rect: captures.get(this) };
    return encoded;
  };

  const truth = {}, images = {}, runs = { baseline: {}, adaptive: {} };
  const probes = {};
  for (const [sampleIndex, sample] of samples.entries()) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!(sample.mode === "alpha" || sample.transparent)) {
      ctx.fillStyle = "#25354b";
      ctx.fillRect(0, 0, width, height);
    }
    if (sample.border) {
      ctx.fillStyle = "#5b3d35";
      ctx.fillRect(0, 0, width, 127);
    }
    if (sample.icons) {
      for (let i = 0; i < 4; i++) {
        ctx.save();
        const x = sample.mode === "whole" ? i * (width - 48) / 3 + 24 : 855 + 110 * i;
        ctx.translate(x, 730);
        ctx.rotate(Math.PI / 4);
        ctx.fillStyle = "#d9ccb0";
        ctx.fillRect(-28, -28, 56, 56);
        ctx.fillStyle = "#25354b";
        ctx.fillRect(-9, -24, 18, 48);
        ctx.restore();
      }
    }
    const regions = sample.rows.map(([text, x, y, size]) => {
      ctx.font = size + "px 'Yu Gothic', 'MS Gothic', sans-serif";
      ctx.fillStyle = "#fff6ed";
      ctx.strokeStyle = "#000b16";
      ctx.lineWidth = Math.max(2, size / 9);
      const tokens = Array.isArray(text) ? text : [text];
      const boxes = tokens.map((token, index) => {
        const baseline = y + index * size * 1.32;
        const metrics = ctx.measureText(token);
        const padding = sample.outline ? ctx.lineWidth / 2 : 0;
        if (sample.outline) ctx.strokeText(token, x, baseline);
        ctx.fillText(token, x, baseline);
        return { x0: x - metrics.actualBoundingBoxLeft - padding, x1: x + metrics.actualBoundingBoxRight + padding,
          y0: baseline - metrics.actualBoundingBoxAscent - padding, y1: baseline + metrics.actualBoundingBoxDescent + padding };
      });
      return { text: tokens.join(""), x0: Math.min(...boxes.map(box => box.x0)), x1: Math.max(...boxes.map(box => box.x1)),
        y0: Math.min(...boxes.map(box => box.y0)), y1: Math.max(...boxes.map(box => box.y1)) };
    });
    truth[sample.id] = { width, height, expectedInput: sample.mode, regions };
    if (exportImages) images[sample.id] = toDataURL.call(canvas, "image/png").split(",")[1];
    const blob = await toBlob(canvas);
    const recognize = async (mode, probe, scene = "recognize") => {
      const requests = [];
      globalThis.ocrRequest = async image => {
        const { rect, ...stats } = transmitted;
        const [left, top, w, h] = rect;
        requests.push({ ...stats, rect });
        if (runner) {
          const blob = await (await fetch(image)).blob();
          const [recognized] = await runner.predict(blob);
          const regions = recognized.items.filter(item => item.text.trim() && item.poly.length).map(item => {
            const xs = item.poly.map(([x]) => Math.max(0, Math.min(1000, x * 1000 / stats.width)));
            const ys = item.poly.map(([, y]) => Math.max(0, Math.min(1000, y * 1000 / stats.height)));
            return { text: item.text, confidence: item.score * 100, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
          }).filter(row => row.x0 < row.x1 && row.y0 < row.y1);
          return { regions };
        }
        const isFirstProbe = requests.length === 1 && probe;
        if (isFirstProbe === "empty") return { regions: [] };
        const rows = regions.filter(row => row.x0 >= left && row.y0 >= top && row.x1 <= left + w && row.y1 <= top + h);
        return { regions: (isFirstProbe === "partial" ? rows.slice(0, 1) : rows).map(row => ({
          text: row.text, confidence: isFirstProbe === "low" ? 45 : 97,
          x0: isFirstProbe === "invalid" ? null : (row.x0 - left) * 1000 / w,
          y0: (row.y0 - top) * 1000 / h, x1: (row.x1 - left) * 1000 / w, y1: (row.y1 - top) * 1000 / h,
        })) };
      };
      const start = performance.now();
      const lines = await recognizeGameImage({}, "fixture", blob, new AbortController().signal, scene, undefined,
        { source: "ja", imageOcrBudget: mode === "legacy" ? undefined : mode === "adaptive" ? "adaptive" : "original" });
      return { lines, requests, elapsedMs: Math.round((performance.now() - start) * 100) / 100 };
    };
    if (runner && sampleIndex === 0) await recognize("baseline");
    const modes = runner && sampleIndex % 2 ? ["adaptive", "baseline"] : ["baseline", "adaptive"];
    for (const mode of modes) runs[mode][sample.id] = await recognize(mode);
    if (!runner && sample.id === "large-menu") {
      for (const probe of ["empty", "partial", "low", "invalid"]) probes[probe] = await recognize("adaptive", probe);
      probes.screen = await recognize("adaptive", undefined, "screen");
      const retiredKey = "llmchat-game-ocr-input-budget";
      localStorage.setItem(retiredKey, "adaptive");
      try { probes.legacy = await recognize("legacy"); }
      finally { localStorage.removeItem(retiredKey); }
    }
    if (!runner && sample.id === "tiny-edge-label") probes.detailEmpty = await recognize("adaptive", "empty");
  }
  await runner?.dispose();
  return { truth, images, runs, initializedMs, probes: paddleCpu ? undefined : probes };
}

function intersection(a, b) {
  return Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) *
    Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
}
const area = box => (box.x1 - box.x0) * (box.y1 - box.y0);
const overlaps = (a, b) => intersection(a, b) / Math.min(area(a), area(b)) >= .55;
const iou = (a, b) => intersection(a, b) / (area(a) + area(b) - intersection(a, b));
const characters = text => Array.from(text.normalize("NFC").replace(/\s+/gu, ""));
function editDistance(a, b) {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 0; i < a.length; i++) {
    const row = [i + 1];
    for (let j = 0; j < b.length; j++) row.push(Math.min(previous[j + 1] + 1, row[j] + 1, previous[j] + Number(a[i] !== b[j])));
    previous = row;
  }
  return previous[b.length];
}

function matchRegions(expected, actual) {
  const neighbors = expected.map(row => actual.map((candidate, index) => ({ index, overlap: iou(row, candidate) }))
    .filter(pair => pair.overlap >= .5).sort((a, b) => b.overlap - a.overlap));
  const assignments = new Map();
  function assign(expectedIndex, visited) {
    for (const { index } of neighbors[expectedIndex]) {
      if (visited.has(index)) continue;
      visited.add(index);
      if (!assignments.has(index) || assign(assignments.get(index), visited)) {
        assignments.set(index, expectedIndex);
        return true;
      }
    }
    return false;
  }
  expected.forEach((_, index) => assign(index, new Set()));
  return new Map([...assignments].map(([actualIndex, expectedIndex]) => [expectedIndex, actualIndex]));
}

function score(sample, run) {
  const { regions } = sample;
  const { lines, requests, elapsedMs, writtenRegions } = run;
  const matches = matchRegions(regions, lines);
  const unmatched = new Set(lines.keys());
  const order = [];
  let characterErrors = 0, expectedCharacters = 0;
  for (const [index, row] of regions.entries()) {
    const gold = characters(row.text);
    const matched = matches.get(index);
    if (matched === undefined) characterErrors += gold.length;
    else {
      characterErrors += editDistance(gold, characters(lines[matched].text));
      unmatched.delete(matched);
      order.push(matched);
    }
    expectedCharacters += gold.length;
  }
  for (const index of unmatched) characterErrors += characters(lines[index].text).length;
  return {
    regions: regions.length, hits: matches.size, missed: regions.length - matches.size, extra: unmatched.size,
    characterErrors, expectedCharacters, cer: expectedCharacters ? characterErrors / expectedCharacters : null,
    merged: lines.filter(line => regions.filter(row => overlaps(row, line)).length > 1).length,
    split: regions.filter(row => lines.filter(line => overlaps(row, line)).length > 1).length,
    orderErrors: order.reduce((sum, index, at) => sum + order.slice(0, at).filter(previous => previous > index).length, 0),
    falsePositiveNoText: !regions.length && lines.length > 0,
    placedWrites: writtenRegions ? matchRegions(regions, writtenRegions.filter(row => row.text.trim())).size : null,
    calls: requests.length, pixels: requests.reduce((sum, req) => sum + req.width * req.height, 0),
    pngBytes: requests.reduce((sum, req) => sum + req.pngBytes, 0), elapsedMs,
  };
}

async function cpuReplay() {
  const browser = values.browser ?? [
    join(process.env.ProgramFiles ?? "C:/Program Files", "Google/Chrome/Application/chrome.exe"),
    join(process.env["ProgramFiles(x86)"] ?? "C:/Program Files (x86)", "Microsoft/Edge/Application/msedge.exe"),
  ].find(existsSync);
  assert.ok(browser, "Pass --browser with a Chromium executable");
  const paddleCpu = Boolean(values["paddle-cpu"]);
  const portableOcr = new URL("../../dist-portable/resources/web-assets/ocr/", import.meta.url);
  const modelBytes = paddleCpu ? new Map(await Promise.all([["detect", "det"], ["recognize", "rec"]].map(async ([role, suffix]) => {
    const file = new URL("PP-OCRv6_small_" + suffix + "_onnx_infer.tar", portableOcr);
    const bytes = await readFile(file);
    return ["/paddle/model-bytes/" + role, bytes.toString("base64")];
  }))) : new Map();
  const bundle = await build({
    stdin: { contents: "import { recognizeGameImage } from './gameImageModel';\n" +
      "(" + exercise.toString() + ")(recognizeGameImage," + Boolean(values.output) + "," + paddleCpu +
      ").catch(error => ({error: error.stack})).then(data => fetch('/results', {method: 'POST', body: JSON.stringify(data)}));",
      resolveDir: fileURLToPath(new URL("../src/", import.meta.url)), loader: "ts" },
    bundle: true, platform: "browser", format: "esm", write: false, external: ["fs", "path", "/paddle/index.mjs"],
    define: { "import.meta.env.VITE_API_BASE": '""', "import.meta.env.DEV": "false" },
    plugins: [{ name: "ocr-replay", setup(plugin) {
      plugin.onResolve({ filter: /^\.\/gameModelRequest$/ }, args =>
        args.importer.endsWith("gameImageModel.ts") ? { path: args.path, namespace: "ocr-replay" } : undefined);
      plugin.onLoad({ filter: /.*/, namespace: "ocr-replay" }, () => ({
        contents: "export const requestGameModelJson = (_settings, _model, _prompt, _signal, image) => globalThis.ocrRequest(image);",
      }));
    } }],
  });
  const result = Promise.withResolvers();
  const paddleAssets = {
    paddle: new URL("../node_modules/@paddleocr/paddleocr-js/dist/", import.meta.url),
    ort: new URL("../public/ort/", import.meta.url),
  };
  const paddleModule = paddleCpu ? (await build({
    entryPoints: [fileURLToPath(new URL("index.mjs", paddleAssets.paddle))], bundle: true, write: false,
    platform: "browser", format: "esm", external: ["fs", "path"],
  })).outputFiles[0].text : undefined;
  const directory = await mkdtemp(join(tmpdir(), "llmchat-game-ocr-budget-"));
  const server = createServer(async (request, reply) => {
    if (request.method === "GET" && request.url === "/") {
      reply.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      reply.end('<!doctype html><script type="module" src="/replay.js"></script>');
    } else if (request.method === "GET" && request.url === "/replay.js") {
      reply.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      reply.end(bundle.outputFiles[0].text);
    } else if (paddleModule && request.method === "GET" && request.url === "/paddle/index.mjs") {
      reply.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      reply.end(paddleModule);
    } else if (request.method === "GET" && modelBytes.has(request.url)) {
      reply.writeHead(200, { "Content-Type": "text/plain; charset=us-ascii", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      reply.end(modelBytes.get(request.url));
    } else if (request.method === "POST" && request.url === "/results") {
      try {
        const chunks = [];
        const cap = 8 * 1024 * 1024;
        let bytes = 0;
        for await (const chunk of request) {
          bytes += chunk.length;
          assert.ok(bytes <= cap, "Browser result exceeds size limit");
          chunks.push(chunk);
        }
        const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (data.error) throw Error(data.error);
        result.resolve(data);
      } catch (error) { result.reject(error); }
      reply.writeHead(204).end();
    } else {
      const asset = paddleCpu && request.method === "GET" && request.url.match(/^\/(paddle|ort)\/((?:assets\/)?[\w.-]+\.(?:js|mjs|wasm))$/u);
      if (!asset) { reply.writeHead(404).end(); return; }
      const file = new URL(asset[2], paddleAssets[asset[1]]);
      if (!existsSync(file)) { reply.writeHead(404).end(); return; }
      const bytes = await readFile(file);
      const contentType = asset[2].endsWith(".wasm") ? "application/wasm" : "application/javascript";
      reply.writeHead(200, { "Content-Length": bytes.length, "Content-Type": contentType });
      reply.end(bytes);
    }
  });
  let child, timer;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    child = spawn(browser, ["--headless=new", "--disable-gpu", "--disable-extensions", "--disable-background-networking", "--no-proxy-server",
      "--disable-gpu-compositing", "--disable-component-update", "--no-first-run", "--user-data-dir=" + directory,
      "http://127.0.0.1:" + server.address().port], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    let errors = "";
    child.stderr.on("data", chunk => { errors = (errors + chunk).slice(-4000); });
    child.once("error", result.reject);
    child.once("exit", code => result.reject(Error("Headless browser exited with " + code + "\n" + errors)));
    timer = setTimeout(() => result.reject(Error("Timed out waiting for headless OCR evaluation\n" + errors)), paddleCpu ? 300000 : 45000);
    return await result.promise;
  } finally {
    clearTimeout(timer);
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, "exit");
      child.kill();
      await closed;
    }
    server.close();
    server.closeAllConnections();
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  }
}

async function readCaptures() {
  const [truth, predictions] = await Promise.all([values.truth, values.predictions].map(async path => JSON.parse(await readFile(resolve(path), "utf8"))));
  return { truth, runs: predictions.runs ?? predictions };
}
const result = values.predictions ? await readCaptures() : await cpuReplay();
const comparison = Object.fromEntries(Object.entries(result.truth).map(([id, sample]) => {
  const baseline = score(sample, result.runs.baseline[id]);
  const adaptive = score(sample, result.runs.adaptive[id]);
  if (result.probes) {
    const original = result.runs.baseline[id];
    const changed = result.runs.adaptive[id];
    assert.equal(baseline.hits, sample.regions.length, id);
    assert.equal(adaptive.hits, sample.regions.length, id);
    assert.equal(adaptive.characterErrors, 0, id);
    assert.equal(adaptive.orderErrors, id === "vertical-with-numbers" ? 1 : 0, id);
    assert.equal(adaptive.falsePositiveNoText, false, id);
    assert.equal(adaptive.calls, sample.expectedInput === "compact-then-whole" ? 2 : 1, id);
    for (const [index, line] of changed.lines.entries()) {
      for (const edge of ["x0", "x1", "y0", "y1"]) assert.ok(Math.abs(line[edge] - original.lines[index][edge]) < .01, id + " " + edge);
    }
    const [sent] = changed.requests;
    if (sample.expectedInput === "compact-then-whole") {
      assert.equal(Math.max(sent.width, sent.height), 1024, id);
      assert.deepEqual(changed.requests[1], original.requests[0], id);
    } else if (sample.expectedInput === "compact") assert.equal(Math.max(sent.width, sent.height), 1024, id);
    else if (sample.expectedInput === "detail") {
      assert.ok(sent.rect[2] < sample.width && sent.rect[3] < sample.height, id);
      assert.ok(sent.width / sent.rect[2] > 1600 / sample.width, id);
    } else assert.deepEqual(changed.requests, original.requests, id);
  }
  return [id, { baseline, adaptive }];
}));
if (result.probes) {
  for (const [probe, run] of Object.entries(result.probes)) {
    const wholeOnly = probe === "screen" || probe === "legacy";
    assert.deepEqual(run.requests.map(request => Math.max(request.width, request.height)).slice(wholeOnly ? 0 : 1), [1600], probe);
    const expected = result.truth[probe === "detailEmpty" ? "tiny-edge-label" : "large-menu"];
    assert.equal(score(expected, run).hits, expected.regions.length, probe);
    assert.equal(run.requests.length, wholeOnly ? 1 : 2, probe);
  }
  // Make sure the scorer detects OCR regressions independently of the perfect-response replay.
  const gold = { regions: [{ text: "防御力", x0: 0, y0: 0, x1: 90, y1: 30 }, { text: "強化", x0: 0, y0: 30, x1: 90, y1: 60 }] };
  const metrics = lines => score(gold, { lines, requests: [] });
  assert.equal(metrics([{ ...gold.regions[0], text: "防禦力" }]).characterErrors, 3);
  assert.equal(metrics([{ ...gold.regions[0], y1: 60, text: "防御力強化" }]).merged, 1);
  assert.equal(metrics([{ ...gold.regions[0], x1: 45 }, { ...gold.regions[0], x0: 45 }]).split, 1);
  assert.equal(score({ regions: [] }, { lines: [gold.regions[0]], requests: [] }).falsePositiveNoText, true);
}
const source = result.probes ? "CPU canvas and deterministic OCR-response replay" :
  values["paddle-cpu"] ? "PP-OCRv6 small, WASM CPU, one thread" : "supplied OCR captures";
const totals = Object.fromEntries(["baseline", "adaptive"].map(mode => {
  const rows = Object.values(comparison).map(row => row[mode]);
  const keys = ["regions", "hits", "missed", "extra", "characterErrors", "expectedCharacters", "merged", "split",
    "orderErrors", "falsePositiveNoText", "placedWrites", "calls", "pixels", "pngBytes", "elapsedMs"];
  const sums = Object.fromEntries(keys.map(key => [key,
    rows.every(row => row[key] != null) ? rows.reduce((sum, row) => sum + Number(row[key]), 0) : null]));
  return [mode, { ...sums, cer: sums.expectedCharacters ? sums.characterErrors / sums.expectedCharacters : null }];
}));
if (values.output) {
  await mkdir(values.output, { recursive: true });
  for (const [id, image] of Object.entries(result.images ?? {})) await writeFile(join(values.output, id + ".png"), Buffer.from(image, "base64"));
  await writeFile(join(values.output, "truth.json"), JSON.stringify(result.truth, null, 2));
  await writeFile(join(values.output, "comparison.json"), JSON.stringify({ source, totals, comparison, initializedMs: result.initializedMs,
    runs: result.runs, probes: result.probes }, null, 2));
}
console.log(source);
console.table(Object.fromEntries(Object.entries(comparison).map(([id, { baseline, adaptive }]) => [id, {
  regions: adaptive.regions, hits: baseline.hits + "/" + adaptive.hits, CER: baseline.cer + "/" + adaptive.cer,
  orderErrors: baseline.orderErrors + "/" + adaptive.orderErrors, pixels: baseline.pixels + "/" + adaptive.pixels,
  pngBytes: baseline.pngBytes + "/" + adaptive.pngBytes,
  elapsedMs: baseline.elapsedMs + "/" + adaptive.elapsedMs,
}])));
console.log(JSON.stringify(totals));
if (result.probes) console.log("PASS " + Object.keys(comparison).length + " holdouts and " + Object.keys(result.probes).length + " route/retry probes");
