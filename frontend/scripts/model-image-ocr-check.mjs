import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

Error.stackTraceLimit = 0;
const storage = new Map();
globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
globalThis.window = { location: { hostname: "localhost" }, addEventListener() {}, removeEventListener() {} };
const bundle = await build({
  stdin: { contents: 'export {recognizeImageWithModel, imageOcrBounds, isJunkText} from "./ocr/modelImageOcr"; export {rereadGameRedrawRows} from "./gameImageModel"; export {saveLocalModelProfiles} from "./modelPresets";',
    resolveDir: fileURLToPath(new URL("../src/", import.meta.url)), loader: "ts" },
  bundle: true, write: false, platform: "browser", format: "esm", external: ["fs", "path"],
  define: { "import.meta.env.VITE_API_BASE": '""', "import.meta.env.DEV": "false" },
  plugins: [{ name: "mock-vision", setup(plugin) {
    plugin.onLoad({ filter: /gameModelRequest\.ts$/ }, () => ({ contents:
      'export const requestGameModelJson = (...args) => globalThis.visionRequest(...args); export const prepareMosaicReviewModel=async()=>{};' }));
    plugin.onLoad({ filter: /localModelService\.ts$/ }, () => ({ contents:
      'export const prepareLocalModelService=async()=>{}; export const localModelConnectionError=()=>undefined;' }));
  } }],
});
const api = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));
const hunyuan = "hunyuanocr-1.5-q8";
api.saveLocalModelProfiles({ [hunyuan]: { runtime: "llama.cpp", apiUrl: "http://127.0.0.1:17815/v1/chat/completions", apiKey: "" } });
let closed = 0, calls = 0;
globalThis.createImageBitmap = async input => ({ ...input, close() { closed++; } });
globalThis.document = { createElement() {
  const crops = [];
  return { getContext: () => ({
    drawImage(_bitmap, ...args) { crops.push(args); }, fillRect() {},
    fillText() { assert.fail("Generated images must not contain labels"); },
  }), toDataURL() { return { width: this.width, height: this.height, crops: crops.splice(0) }; } };
} };
const signal = new AbortController().signal;
const recognize = async (width, height, model = "vision", abort = signal) => {
  const result = await api.recognizeImageWithModel({}, model, { width, height }, abort, () => {});
  assert.deepEqual([result.width, result.height], [width, height]);
  return result.lines;
};
globalThis.visionRequest = async (_settings, model, _prompt, _signal, tile) => {
  calls++;
  const [[x, y, width, height, , , dw, dh]] = tile.crops;
  assert.equal(width, dw);
  assert.equal(height, dh);
  assert.ok(width <= 1600 && height <= 1600);
  if (model === hunyuan) return [{ text: "标题", box: [100, 100, 600, 300] }];
  const row = (text, left, top, right) => ({ text, confidence: 90, x0: (left-x)*1000/width,
    x1: (right-x)*1000/width, y0: (top-y)*1000/height, y1: (top+15-y)*1000/height });
  return { regions: x === 0 ? [row("同名", 50, 10, 110), row("同名", 1320, 20, 1380),
    row("跨区", 1410, 50, width), row("仅一次", 1400, 90, 1450), row("测试长行跨越", 800, 100, width),
    row("第2章", 1350, 150, 1450)] :
    [row("同名", 1322, 20, 1382), row("跨区文字", 1410, 50, 1590), row("跨越边界", x, 100, 1800),
    row("尾", 1900, 120, 1930), row("第3章", 1351, 150, 1451)] };
};
assert.deepEqual(await recognize(800, 500, hunyuan), [{ text: "标题", confidence: null, x0: 80, x1: 480, y0: 50, y1: 150 }]);
assert.equal(calls, 1);
const result = await recognize(2000, 400);
assert.deepEqual(result.map(row => row.text), ["同名", "同名", "跨区文字", "仅一次", "测试长行跨越边界", "尾", "第3章"]);
assert.ok(Math.abs(result[4].x0 - 800) < 1e-6 && Math.abs(result[4].x1 - 1800) < 1e-6);
assert.equal(result[5].x0, 1900);
assert.equal(calls, 3);
assert.equal(closed, 2);
const tall = await recognize(900, 2100, hunyuan);
assert.equal(tall.length, 2);
assert.ok(tall[1].y0 > 1000);
assert.equal(tall[1].confidence, null);
const abort = new AbortController();
globalThis.visionRequest = async () => { abort.abort(); return []; };
await assert.rejects(recognize(4000, 4000, "vision", abort.signal), { name: "AbortError" });
assert.equal(closed, 4);

const rows = [0, 1, 2].map(i => ({ text: "原文保密", translation: "答案保密", x0: i*50, y0: 0, x1: i*50+45, y1: 10 }));
globalThis.visionRequest = async (_settings, _model, prompt, _signal, tile) => {
  assert.doesNotMatch(prompt, /原文保密|答案保密/);
  const { width, height, crops } = tile;
  const regions = crops.map(([, , , , x, y, w, h], i) => ({ text: i ? "低置信" : "道具+10", confidence: i ? 25 : 98,
    x0: x*1000/width, y0: y*1000/height, x1: (x+w)*1000/width, y1: (y+h)*1000/height }));
  return { regions: regions.slice(0, 2) };
};
const readings = await api.rereadGameRedrawRows({}, "vision", { width: 160, height: 30 }, rows, [], signal, {}, () => {}, true);
assert.deepEqual(readings.map(row => row?.text), ["道具+10", undefined, undefined]);
assert.equal(closed, 5);
const edge = api.imageOcrBounds({ x0: 3970, y0: 2980, x1: 4020, y1: 2990 }, 4000, 3000);
for (const label of ["はい", "いいえ", "セーブ", "취소", "É", "→A", "{}", "::"]) assert.equal(api.isJunkText(label), false);
for (const junk of ["双击查看图片", "。", " "]) assert.equal(api.isJunkText(junk), true);
assert.ok(edge.x > .98 && edge.y > .98);
assert.ok(Math.abs(edge.w * 4000 - 30) < 1e-6 && Math.abs(edge.h * 3000 - 10) < 1e-6);
assert.equal(edge.x + edge.w, 1);

const file = { width: 3000, height: 700 };
const rerun = (url = "fixture", abort = signal) =>
  api.recognizeImageWithModel({ model: "vision", apiUrl: url }, "vision", file, abort, () => {});
const attempts = [];
let fail = true;
globalThis.visionRequest = async (_settings, _model, _prompt, _signal, tile) => {
  const [[x]] = tile.crops;
  attempts.push(x);
  if (fail && x > 0) throw Error("failed tile");
  return [{ text: "原字", x0: 300, y0: 100, x1: 350, y1: 150, confidence: 95 }];
};
await assert.rejects(rerun(), /failed tile/);
fail = false;
assert.equal((await rerun()).lines.length, 3);
assert.equal(attempts.length, 4, "only the failed second and unprocessed third tile are resubmitted");
assert.equal(attempts[1], attempts[2]);
await rerun();
assert.equal(attempts.length, 7, "a successful run clears progress for explicit fresh recognition");
fail = true;
await assert.rejects(rerun(), /failed tile/);
fail = false;
await rerun("other-endpoint");
assert.equal(attempts.length, 12, "switching the model endpoint invalidates partial results");
assert.equal(closed, 10);
console.log("PASS tiled vision OCR, Hunyuan coordinates, seam overlap, cancellation and blind redraw checks");
