import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const mocks = {
  "./gameImageRecognitionInput": { prepareGameOcrCrop: () => ({ canvas: {}, crop: {} }), prepareWholeGameOcrInput: null,
    recognizeLocalGameImage: (blob, fallback) => fallback(blob) },
  "./gameImageCheckpoints": {
    gameImageDigest: async () => "sheet", readImageCheckpoint: async () => undefined,
    saveImageCheckpoint: async () => {}, removeImageCheckpoint: async () => {},
  },
  "./gameImagePlacement": { isGameLogoName: () => false, prepareGameOcrSheet: null, decodeGameOcrSheet: null, gameOcrMissingTile: null },
  "./gameModelRequest": { requestGameModelJson: null },
  "./unityImages": { renderUnityImage: (blob, regions) => { assert.ok(regions[0].translation); return blob; }, UnityImageLayoutError: Error },
};
globalThis.ocrMocks = mocks;
const bundle = await build({
  stdin: { contents: 'export {recognizeGameImage, renderGameImage} from "./gameImageModel";',
    resolveDir: fileURLToPath(new URL("../src/", import.meta.url)), loader: "ts" },
  bundle: true, platform: "browser", format: "esm", write: false, external: ["fs", "path"],
  define: { "import.meta.env.VITE_API_BASE": '""', "import.meta.env.DEV": "false" },
  plugins: [{ name: "ocr-fixtures", setup(plugin) {
    plugin.onResolve({ filter: /^\.\/(?:game|unityImages)/ }, args => {
      if (args.importer.endsWith("gameImageModel.ts") && args.path in mocks)
        return { path: args.path, namespace: "ocr-fixture" };
    });
    plugin.onLoad({ filter: /.*/, namespace: "ocr-fixture" }, args => ({
      contents: "module.exports = globalThis.ocrMocks[" + JSON.stringify(args.path) + "]",
    }));
  } }],
});
globalThis.localStorage = { getItem: () => null };
globalThis.window = { location: { hostname: "localhost" }, addEventListener() {}, removeEventListener() {} };
const { recognizeGameImage, renderGameImage } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));

async function run(mode) {
  const controller = new AbortController();
  const ids = [1, 2, 3];
  const regions = ids.map(id => ({ tile: [id, 0, id + 1, 1], box: [id, 0, id + 1, 1] }));
  const row = index => ({ index, text: String(index), confidence: 95 });
  let decoded = 0, released = 0, sourceClosed = 0, modelCalls = 0, fallbackCalls = 0;
  const crops = [];
  globalThis.createImageBitmap = async () => ({ close() { sourceClosed++; } });
  const bitmap = { close() { released++; } };
  Object.assign(mocks["./gameImagePlacement"], {
    prepareGameOcrSheet: async () => ({ image: "abc", regions, kind: mode === "mixedLabels" ? "lettering" : "annotated" }),
    decodeGameOcrSheet: async data => { assert.equal(data, "abc"); decoded++; return bitmap; },
    gameOcrMissingTile(sheet, [id]) { assert.equal(sheet, bitmap); crops.push(id); return "tile-" + id; },
  });
  mocks["./gameModelRequest"].requestGameModelJson = async (_settings, _model, prompt, signal, image) => {
    modelCalls++;
    if (mode === "group-timeout" || mode === "timeout-no-text")
      throw Object.assign(Error("model timed out"), { code: "TIMEOUT" });
    if (image === "data:image/png;base64,abc") return { regions: mode === "mixedLabels"
      ? [{...row(1),text:"1\n2"},row(2)] : (mode === "complete" ? ids : [1]).map(row) };
    const id = Number(image.slice(5));
    assert.ok(prompt.includes("编号 " + id + " "));
    if (mode === "abort") { controller.abort(); signal.throwIfAborted(); }
    if (mode === "failure") throw Error("tile failed");
    if (mode === "tile-timeout") throw Object.assign(Error("model timed out"), { code: "TIMEOUT" });
    return { regions: [row(id)] };
  };
  const fallback = mode.includes("timeout") ? async () => {
    fallbackCalls++;
    return mode === "timeout-no-text" ? [] : [{ text:"recovered", confidence:97,x0:0,y0:0,x1:10,y1:10 }];
  } : undefined;
  const result = recognizeGameImage({}, "vision", new Blob(), controller.signal, "recognize", undefined, { assetName: "page.png" }, undefined, fallback);
  if (mode === "failure") await assert.rejects(result, /tile failed/);
  else if (mode === "abort") await assert.rejects(result, { name: "AbortError" });
  else if (mode === "timeout-no-text") await assert.rejects(result, /本地 OCR 未找到文字/);
  else if (fallback) assert.deepEqual((await result).map(line => line.text), ["recovered"]);
  else assert.deepEqual((await result).map(line => line.text), ids.map(String));
  if (fallback) {
    assert.equal(fallbackCalls, 1);
    assert.equal(modelCalls, mode === "tile-timeout" ? 2 : 1, "do not retry the timed-out model on the same image");
  }
  assert.deepEqual(crops, ["complete","group-timeout","timeout-no-text"].includes(mode) ? [] :
    ["abort","tile-timeout"].includes(mode) ? [2] : mode === "mixedLabels" ? [1, 2, 3] : [2, 3]);
  assert.equal(decoded, crops.length ? 1 : 0);
  assert.equal(released, decoded);
  assert.equal(sourceClosed, 1);
}
for (const mode of ["complete", "recover", "mixedLabels", "failure", "abort", "group-timeout", "tile-timeout", "timeout-no-text"]) await run(mode);
{
  let calls = 0, bitmapClosed = false;
  globalThis.createImageBitmap = async () => ({ width: 600, height: 210, close() { bitmapClosed = true; } });
  mocks["./gameImageRecognitionInput"].prepareWholeGameOcrInput = (bitmap, maxSide, maxScale) => {
    assert.equal(bitmap.width, 600);
    assert.equal(maxSide, 1200);
    assert.equal(maxScale, 2);
    return { canvas: { width: 1200, height: 420, toDataURL: () => "larger-original" } };
  };
  mocks["./gameImagePlacement"].prepareGameOcrSheet = () => { assert.fail("the second pass reads the complete image"); };
  mocks["./gameModelRequest"].requestGameModelJson = async (_settings, _model, prompt, _signal, input, _endpoint, _report, execution) => {
    calls++;
    assert.equal(input, "larger-original");
    assert.equal(execution.redrawImageOcr, true);
    assert.match(prompt, /检查菜单、按钮和低对比度的小字/);
    await Promise.resolve();
    assert.equal(bitmapClosed, false);
    return { regions: [{ text: "開始", confidence: 95, x0: 100, y0: 200, x1: 200, y1: 400 }] };
  };
  const result = await recognizeGameImage({}, "vision", new Blob(), new AbortController().signal, "recognize", undefined,
    { assetName: "command.png", imageOcrBudget: "adaptive", redrawRead: "verify" });
  assert.deepEqual(result.map(({ x0, y0, x1, y1 }) => [x0, y0, x1, y1]), [[60, 42, 120, 84]]);
  assert.equal(calls, 1);
  assert.equal(bitmapClosed, true);
}
const image = new Blob(["image"]);
mocks["./gameModelRequest"].requestGameModelJson = async () => { throw Object.assign(Error("model timed out"), { code:"TIMEOUT" }); };
const reports = [];
const result = await renderGameImage({}, "layout", image, [{ selected:true, text:"つづきから\n再開する", translation:"从上次存档继续游玩", confidence:99,
  x0:0,y0:0,x1:40,y1:40 }], new AbortController().signal, undefined, { target:"zh-CN" }, message => reports.push(message));
assert.equal(result, image);
assert.match(reports.join("\n"), /model timed out.*自动换行/);
console.log("PASS grouped OCR retry, timeout fallback, abort, resource cleanup and layout timeout fallback");
