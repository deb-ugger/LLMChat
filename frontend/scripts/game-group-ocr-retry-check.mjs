import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const mocks = {
  "./gameImageRecognitionInput": { prepareGameOcrCrop: () => ({ canvas: {}, crop: {} }) },
  "./gameImageCheckpoints": {
    gameImageDigest: async () => "sheet", readImageCheckpoint: async () => undefined,
    saveImageCheckpoint: async () => {}, removeImageCheckpoint: async () => {},
  },
  "./gameImagePlacement": { isGameLogoName: () => false, prepareGameOcrSheet: null, decodeGameOcrSheet: null, gameOcrMissingTile: null },
  "./gameModelRequest": { requestGameModelJson: null },
};
globalThis.ocrMocks = mocks;
const bundle = await build({
  stdin: { contents: 'export {recognizeGameImage} from "./gameImageModel";',
    resolveDir: fileURLToPath(new URL("../src/", import.meta.url)), loader: "ts" },
  bundle: true, platform: "browser", format: "esm", write: false, external: ["fs", "path"],
  define: { "import.meta.env.VITE_API_BASE": '""', "import.meta.env.DEV": "false" },
  plugins: [{ name: "ocr-fixtures", setup(plugin) {
    plugin.onResolve({ filter: /^\.\/game/ }, args => {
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
const { recognizeGameImage } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));

async function run(mode) {
  const controller = new AbortController();
  const ids = [1, 2, 3];
  const regions = ids.map(id => ({ tile: [id, 0, id + 1, 1], box: [id, 0, id + 1, 1] }));
  const row = index => ({ index, text: String(index), confidence: 95 });
  let decoded = 0, released = 0, sourceClosed = 0;
  const crops = [];
  globalThis.createImageBitmap = async () => ({ close() { sourceClosed++; } });
  const bitmap = { close() { released++; } };
  Object.assign(mocks["./gameImagePlacement"], {
    prepareGameOcrSheet: async () => ({ image: "abc", regions, kind: mode === "mixedLabels" ? "lettering" : "annotated" }),
    decodeGameOcrSheet: async data => { assert.equal(data, "abc"); decoded++; return bitmap; },
    gameOcrMissingTile(sheet, [id]) { assert.equal(sheet, bitmap); crops.push(id); return "tile-" + id; },
  });
  mocks["./gameModelRequest"].requestGameModelJson = async (_settings, _model, prompt, signal, image) => {
    if (image === "data:image/png;base64,abc") return { regions: mode === "mixedLabels"
      ? [{...row(1),text:"1\n2"},row(2)] : (mode === "complete" ? ids : [1]).map(row) };
    const id = Number(image.slice(5));
    assert.ok(prompt.includes("编号 " + id + " "));
    if (mode === "abort") { controller.abort(); signal.throwIfAborted(); }
    if (mode === "failure") throw Error("tile failed");
    return { regions: [row(id)] };
  };
  const result = recognizeGameImage({}, "vision", new Blob(), controller.signal, "recognize", undefined, { assetName: "page.png" });
  if (mode === "failure") await assert.rejects(result, /tile failed/);
  else if (mode === "abort") await assert.rejects(result, { name: "AbortError" });
  else assert.deepEqual((await result).map(line => line.text), ids.map(String));
  assert.deepEqual(crops, mode === "complete" ? [] : mode === "abort" ? [2] : mode === "mixedLabels" ? [1, 2, 3] : [2, 3]);
  assert.equal(decoded, mode === "complete" ? 0 : 1);
  assert.equal(released, decoded);
  assert.equal(sourceClosed, 1);
}
for (const mode of ["complete", "recover", "mixedLabels", "failure", "abort"]) await run(mode);
console.log("PASS grouped OCR skips, shares and releases the sheet on success, failure and abort");
