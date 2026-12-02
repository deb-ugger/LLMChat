import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
Error.stackTraceLimit = 0;

const storage = new Map();
globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
globalThis.window = { location: { hostname: "localhost" }, addEventListener() {}, removeEventListener() {} };
const result = await build({
  stdin: { contents: [
    'export * from "./gameHunyuanOcr";',
    'export {parseGameImageRegions, recognizeGameImage, mergeGameImageFieldLines} from "./gameImageModel";',
    'export {requestGameModelJson} from "./gameModelRequest";',
    'export {applyImageTextRules} from "./imageTextRules";',
    'export {processUnityImages, unityImageResultGroup, unityImageTranslationRegions} from "./unityImages";',
    'export {mapGameOcrCrop} from "./gameImageRecognitionInput";',
    'export {needsImageSemanticReview} from "./gameImageSemanticReview";',
    'export {skipGameImageOutsideSource} from "./gameImageScreening";',
    'export {runGameImageSample} from "./gameImageBenchmark";',
  ].join("\n"), resolveDir: fileURLToPath(new URL("../src/", import.meta.url)), loader: "ts" },
  bundle: true, write: false, format: "esm", platform: "browser", external: ["fs", "path"],
  define: { "import.meta.env.VITE_API_BASE": '""', "import.meta.env.DEV": "false" },
  plugins: [{ name: "offline-runtime", setup(plugin) {
    plugin.onLoad({ filter: /llmRuntime\.ts$/ }, () => ({ contents:
'export const loadLlmRuntime=()=>({maxOutputTokens:1536}); export const runModelRequest=(_connection,signal,request)=>request(signal);',
      loader: "ts" }));
  } }],
});
const api = await import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].text).toString("base64"));
const profile = { apiUrl: "http://127.0.0.1:17815/v1/chat/completions", apiKey: "", runtime: "llama.cpp" };
const model = "hunyuanocr-1.5-q8";
assert.ok(api.isLocalHunyuanOcr(model, profile));
assert.ok(api.isLocalHunyuanOcr("llama-local-HunyuanOCR-1.5-Q8_0", profile));
for (const [name, options] of [
  ["qwen3-vl:4b-instruct", profile], ["hunyuanocr-1.50", profile], ["hunyuanocr-1.5", undefined],
  [model, { ...profile, runtime: undefined }], [model, { ...profile, apiUrl: "https://example.com/v1/chat/completions" }],
]) assert.equal(api.isLocalHunyuanOcr(name, options), false);
const raw = [{ box: [100, 200, 400, 500], text: "魔法を選んでください" }];
const [line] = api.parseHunyuanOcrRegions(raw, 800, 600);
assert.deepEqual(line, { text: raw[0].text, confidence: null, x0: 80, y0: 120, x1: 320, y1: 300 });
assert.deepEqual(api.parseHunyuanOcrRegions([], 800, 600), []);
assert.equal(api.parseHunyuanOcrRegions([{ ...raw[0], confidence: 100 }], 800, 600)[0].confidence, null);
for (const value of [{ regions: raw }, null, [null], [{ text: "x", box: [1, 2, 2] }],
  [{ text: " ", box: [1, 2, 3, 4] }], [{ text: "x", box: ["1", 2, 3, 4] }],
  [{ text: "x", box: [-1, 2, 3, 4] }], [{ text: "x", box: [1, 2, 1001, 4] }],
  [{ text: "x", box: [4, 2, 1, 4] }], [{ text: "x", box: [1, 2, 1, 4] }]]) {
  assert.throws(() => api.parseHunyuanOcrRegions(value, 800, 600));
}
assert.throws(() => api.parseGameImageRegions(raw, 800, 600), /坐标/);
assert.throws(() => api.parseGameImageRegions([{ text: "x", x0: 0, y0: 0, x1: 10, y1: 10 }], 800, 600), /置信度/);
assert.equal(api.parseGameImageRegions([{ text: "x", x0: 0, y0: 0, x1: 10, y1: 10, confidence: 0 }], 800, 600)[0].confidence, 0);
const mapped = api.mapGameOcrCrop([line], { left: 30, top: 50, width: 160, height: 120 }, 800, 600)[0];
assert.deepEqual([mapped.x0, mapped.y0, mapped.x1, mapped.y1, mapped.confidence], [46, 74, 94, 110, null]);

const region = { ...line, selected: true, translation: "", error: "" };
for (const kind of ["texture", "hidc", "RPG PNG"]) {
  for (const text of ["魔法を選んでください", "攻撃", "あ", "123", "攻撃力12上昇"]) {
    const [checked] = api.applyImageTextRules([{ ...region, text }], 0, { width: 800, height: 600, kind });
    assert.equal(checked.confidence, null);
    assert.equal(checked.selected, false, kind + " " + text);
    assert.ok(checked.reviewReason);
  }
  const [manual] = api.applyImageTextRules([{ ...region, manualSelected: true }], 100, { width: 800, height: 600, kind });
  assert.equal(manual.selected, true);
  assert.equal(manual.confidence, null);
}
assert.equal(api.applyImageTextRules([{ ...region, confidence: 90 }], 50)[0].selected, true);
assert.equal(api.applyImageTextRules([{ ...region, confidence: 0 }], 50)[0].selected, false);
assert.equal(api.needsImageSemanticReview({ ...region, text: "保存", translation: "保存" }, "review", "zh-CN"), true);
assert.equal(api.mergeGameImageFieldLines([region, { ...region, text: "を選ぶ", y0: 305, y1: 485 }])[0].confidence, null);

let closed = 0;
let dimensions = { width: 800, height: 600 };
globalThis.createImageBitmap = async () => ({ ...dimensions, close() { closed++; } });
let transparent = false;
let compact = false;
globalThis.document = { createElement() {
  const canvas = { width: 0, height: 0, toDataURL: () => "data:image/png;base64,fixture", getContext: () => ({
    drawImage() {}, fillRect() {},
    getImageData(_x, _y, width, height) {
      const data = new Uint8ClampedArray(width * height * 4);
      if (transparent) {
        for (let y = 90; y < 115; y++) for (let x = 80; x < 140; x++) data[(y * width + x) * 4 + 3] = 255;
      } else {
        for (let i = 3; i < data.length; i += 4) data[i] = 255;
        if (compact) for (let y = 50; y < 80; y++) for (let x = 80; x < 220; x++) {
          const offset = (y * width + x) * 4;
          data[offset] = 255; data[offset + 1] = 255; data[offset + 2] = 255;
        }
      }
      return { data, width, height };
    },
  }) };
  return canvas;
} };
storage.set("llmchat-model-profiles", JSON.stringify({ [model]: profile, ordinary: profile }));
const calls = [];
let reply = raw;
const replyQueue = [];
globalThis.fetch = async (url, options) => {
  assert.equal(url, "/api/game-images/model", "Offline regression must only reach the mock API");
  calls.push(JSON.parse(options.body));
  return Response.json({ content: JSON.stringify(replyQueue.shift() ?? reply) });
};
const signal = new AbortController().signal;
const blobs = new Blob(["fixture"]);
assert.deepEqual(await api.recognizeGameImage({}, model, blobs, signal, "recognize", undefined, { assetName: "title.png" }), [line]);
const [request] = calls;
assert.equal(request.imageOcrProtocol, "hunyuan-1.5");
assert.equal(request.imageOcr, true);
assert.equal(request.groupedImageOcr, false);
assert.equal(request.llamaCpp, true);
assert.equal(request.prompt, api.hunyuanOcrPrompt);
assert.ok(!request.prompt.includes("confidence"));
assert.equal(closed, 1);
transparent = true;
const cropped = await api.recognizeGameImage({}, model, blobs, signal, "recognize", undefined, { assetName: "transparent.png" });
assert.equal(cropped[0].confidence, null);
assert.ok(cropped[0].x0 > 30 && cropped[0].x1 < 300);
transparent = false;
compact = true;
dimensions = { width: 1600, height: 1200 };
replyQueue.push([], raw);
const beforeAdaptive = calls.length;
const restoredInput = await api.recognizeGameImage({}, model, blobs, signal, "recognize", undefined, { imageOcrBudget: "adaptive" });
assert.equal(calls.length - beforeAdaptive, 2, "Empty adaptive input retries the original budget once");
assert.deepEqual(restoredInput, api.parseHunyuanOcrRegions(raw, 1600, 1200));
compact = false;
dimensions = { width: 800, height: 600 };
await assert.rejects(api.recognizeGameImage({}, model, blobs, signal, "screen"), /仅用于识字与定位/);
await assert.rejects(api.requestGameModelJson({}, model, "translate", signal, undefined, "game-text", undefined, { role: "text" }), /仅用于/);
const requestsBefore = calls.length;
reply = [];
assert.deepEqual(await api.recognizeGameImage({}, model, blobs, signal), []);
assert.equal(calls.length, requestsBefore + 1);
reply = raw;
await assert.rejects(api.recognizeGameImage({}, "ordinary", blobs, signal), /坐标/);
assert.ok(calls.slice(requestsBefore + 1).every(call => !call.imageOcrProtocol));
const aborted = new AbortController();
aborted.abort();
await assert.rejects(api.recognizeGameImage({}, model, blobs, aborted.signal), { name: "AbortError" });
const sample = { id: "fixture", file: "fixture.png", name: "fixture.png", kind: "RPG PNG", sourceFile: "fixture.png", sourceHash: "hash",
  width: 800, height: 600, selected: true, ocrCompleted: false, completed: false, renderedFile: "", renderedHash: "", error: "", regions: [],
  screening: { version: 1, sourceHash: "hash", state: "candidate", boxes: 0, source: "ja", target: "zh-CN", reason: "" } };
const project = { root: "fixture", folder: "fixture", entries: [], images: [sample] };
let persisted;
const recognized = await api.processUnityImages(project, signal, {
  read: async () => blobs, recognize: async () => [line], persist: async (_p, image) => { persisted = structuredClone(image); },
}, () => {}, 0, "recognize");
assert.equal(persisted.regions.length, 1);
assert.equal(persisted.regions[0].confidence, null);
assert.equal(persisted.regions[0].selected, false);
assert.match(persisted.regions[0].reviewReason, /未提供置信度/);
assert.equal(api.unityImageResultGroup(recognized.images[0]), "manual-review");
const stored = JSON.parse(JSON.stringify(persisted));
assert.equal(api.unityImageResultGroup(stored), "manual-review");
assert.equal(api.skipGameImageOutsideSource(stored, () => false, "ja", "zh-CN"), stored);
let combined;
await assert.rejects(api.processUnityImages(project, signal, { read: async () => blobs, recognize: async () => [line],
  translate: async () => { throw Error("Unscored text must wait for confirmation"); },
  render: async () => { throw Error("Unscored text must wait for confirmation"); },
  persist: async (_p, image) => { combined = structuredClone(image); } }, () => {}, 0, "all"), /模型未提供置信度/);
assert.equal(combined.completed, false);
assert.equal(combined.noTranslationNeeded, false);
assert.equal(api.unityImageResultGroup(combined), "manual-review");
stored.regions[0].selected = true;
stored.regions[0].manualSelected = true;
assert.equal(api.unityImageResultGroup(stored), "text");
assert.equal(api.unityImageTranslationRegions(stored.regions, 100, stored)[0].selected, true);
stored.regions.push({ ...region, selected: false, text: "攻撃" });
assert.equal(api.unityImageResultGroup(stored), "text", "Manual approval can process one region while the rest stay unselected");
assert.equal(api.unityImageTranslationRegions(stored.regions, 0, stored)[1].selected, false);
assert.equal(api.unityImageResultGroup({ ...stored, screening: { ...stored.screening, state: "failed" } }), "failed");
let noText;
await api.processUnityImages(project, signal, { read: async () => blobs, recognize: async () => [],
  persist: async (_p, image) => { noText = structuredClone(image); } }, () => {}, 0, "recognize");
assert.deepEqual(noText.regions, []);
assert.equal(noText.screening.state, "no-text");
const records = [];
await api.runGameImageSample("recognize", [sample], { project, selected: [sample], embedded: false }, {
  source: "ja", target: "zh-CN", prompts: {}, models: { text: { id: model, lanes: 1 } }, imageMode: "fast",
}, { mode: "fast", concurrency: 1 }, {}, "hunyuan-regression", signal, async () => blobs, () => {}, () => {}, undefined, undefined,
(id, outcome) => records.push({ id, outcome }));
assert.equal(records.length, 1);
assert.equal(records[0].outcome.regions[0].confidence, undefined);
assert.match(records[0].outcome.regions[0].reason, /未提供置信度/);
assert.equal(records[0].outcome.status, "完成");

const source = await readFile(new URL("../../backend/src/http/ImageRoutes.cpp", import.meta.url), "utf8");
const branch = source.match(/if \(hunyuanOcr\) \{[\s\S]*?R"schema\(([\s\S]*?)\)schema"/u);
const schema = JSON.parse(branch[1]);
assert.equal(schema.type, "array");
assert.deepEqual(schema.items.required, ["box", "text"]);
assert.equal(schema.items.properties.confidence, undefined);
assert.match(source, /!hunyuanOcr \|\| !llamaReview/u);
const cppOrdinary = source.match(/setReviewFormat\("game_image_ocr",[\s\S]*?R"schema\(([\s\S]*?)\)schema"/u);
assert.ok(JSON.parse(cppOrdinary[1]).properties.regions.items.required.includes("confidence"));
console.log("PASS Hunyuan-only local protocol, strict boxes, unknown scores, crop mapping, ordinary-model errors, manual review, persist/reload and benchmark archive");

if (process.env.HUNYUAN_OCR_CAPTURE) {
  const captured = JSON.parse(await readFile(process.env.HUNYUAN_OCR_CAPTURE, "utf8"));
  const lines = captured.journal.flatMap(row => api.parseHunyuanOcrRegions(JSON.parse(row.raw), 2417, 1379));
  assert.equal(captured.journal.length, 6);
  assert.equal(lines.length, 14);
  assert.ok(lines.every(row => row.confidence === null));
  assert.equal(captured.journal.filter(row => JSON.parse(row.raw).length === 0).length, 2);
  console.log("PASS 6 captured replies, 14 unscored regions, 2 no-text replies");
}
