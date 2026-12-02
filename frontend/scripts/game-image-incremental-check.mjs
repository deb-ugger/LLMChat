import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

globalThis.localStorage = { getItem: () => null, setItem() {} };
globalThis.window = { addEventListener() {}, removeEventListener() {}, location: { hostname: "localhost" } };
const bundle = await build({
  stdin: { contents: "export {processUnityImages} from './unityImages'; export * from './gameImageArtifacts'; export {reconcileImageEdit} from './unityImageEdits'; export {sameGameImageExportInputs} from './gameImageExport';",
    resolveDir: fileURLToPath(new URL("../src", import.meta.url)), loader: "ts" },
  bundle: true, write: false, platform: "browser", format: "esm", external: ["fs", "path"],
  define: { "import.meta.env.VITE_API_BASE": '""', "import.meta.env.DEV": "false" },
});
const {
  processUnityImages, gameImageTranslationInputs, gameImageRenderInputs,
  hasStaleImageTranslation, imageRegionRenderInputs, reconcileImageEdit, sameGameImageExportInputs,
} = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));
const signal = new AbortController().signal;
const region = (text, x0) => ({ x0, y0: 0, x1: x0 + 30, y1: 20, text, translation: "", confidence: 99, selected: true, error: "" });
const image = { id: "sprite", name: "Sprite", file: "img/sprite.png", sourceFile: "source.png", sourceHash: "original content", width: 240,
  height: 60, selected: true, completed: false, ocrCompleted: true, renderedFile: "", renderedHash: "", error: "",
  regions: [region("Alice attacks", 0), region("Malice guards", 40), region("Bob moves", 80)] };
const memory = (alice, unused, bob = "鲍勃") => ({ terms: new Map([["Alice", alice], ["Unused", unused], ["Bob", bob]]), title: [] });
const makeInput = (names, model = "model-a") => gameImageTranslationInputs([model, "prompt"], "zh-CN", names);
const initialInput = makeInput(memory("爱丽丝", "旧"));
const unusedChanged = makeInput(memory("爱丽丝", "新"));
assert.equal(await initialInput("Malice guards"), await unusedChanged("Malice guards"));
assert.equal(await initialInput("Alice attacks"), await unusedChanged("Alice attacks"));
const newInput = makeInput(memory("艾丽丝", "新", "波布"));
assert.notEqual(await initialInput("Alice attacks"), await newInput("Alice attacks"));
assert.notEqual(await newInput("Alice attacks"), await makeInput(memory("艾丽丝", "新", "波布"), "model-b")("Alice attacks"));

const translations = [];
let renders = 0, reads = 0, exists = true;
const services = {
  targetLanguage: "zh-CN", read: async () => { reads++; return new Blob(["source"]); },
  recognize: async () => assert.fail("OCR should be reused"),
  translate: async text => { translations.push(text); return translations.length > 3 ? "新译文" : "有效译文"; },
  render: async () => { renders++; return new Blob(["rendered"]); },
  write: async () => ({ path: "rendered/sprite.png", hash: "output-" + renders }),
  validate: () => "", persist: async () => {}, checkRendered: async () => exists,
};
const process = (project, mode, config) => processUnityImages(project, signal, { ...services, ...config }, () => {}, 50, mode);
let project = await process({ folder: "fixture", images: [image] }, "translate-only", { translationInput: initialInput });
assert.equal(translations.length, 3);
const beforeEdit = project.images[0];
const manual = structuredClone(beforeEdit);
manual.regions[2].translation = "人工定稿";
project.images[0] = reconcileImageEdit(manual, beforeEdit, beforeEdit, 50);
assert.equal(await hasStaleImageTranslation(project.images, unusedChanged, () => true, signal), false);
assert.equal(await hasStaleImageTranslation(project.images, newInput, () => true, signal), true);
project = await process(project, "translate-only", { translationInput: newInput });
assert.deepEqual(translations.slice(3), ["Alice attacks"]);
assert.equal(project.images[0].regions[2].translation, "人工定稿");
assert.equal(project.images[0].regions[2].translationInput, undefined);

const renderInput = async (row, regions) => JSON.stringify([row.sourceHash, imageRegionRenderInputs(regions)]);
project = await process(project, "render", { renderInput });
assert.deepEqual([renders, reads, translations.length], [1, 1, 4]);
project = await process(project, "render", { renderInput });
assert.deepEqual([renders, reads, translations.length], [1, 1, 4]);
exists = false;
project = await process(project, "render", { renderInput });
assert.deepEqual([renders, reads, translations.length], [2, 2, 4]);
exists = true;
const previous = project.images[0], changed = structuredClone(previous);
changed.regions[0].x1 += 10;
project.images[0] = reconcileImageEdit(changed, previous, previous, 50);
assert.equal(project.images[0].completed, false);
project = await process(project, "render", { renderInput });
assert.deepEqual([renders, reads, translations.length], [3, 3, 4]);

const adopted = { ...project.images[0], renderedKind: "imported" };
await process({ ...project, images: [adopted] }, "render", { renderInput: async () => assert.fail("should keep adopted image") });
exists = false;
await assert.rejects(process({ ...project, images: [adopted] }, "render", { renderInput }), /人工采用的译图文件缺失/);
assert.equal(renders, 3);
const config = { model: "a", apiUrl: "http://fixture" };
const layoutInput = gameImageRenderInputs(config, "", {}, { target: "zh-CN" }, () => undefined);
assert.notEqual(await layoutInput(image, image.regions), await layoutInput({ ...image, sourceHash: "new" }, image.regions));
const sources = [{ imageId: "sprite", sourceHash: "10-20", renderedHash: "30-40", mosaic: true }];
const images = [{ imageId: "sprite", sourceHash: "10-20", translation: { renderedHash: "30-40", confirmationId: "t" },
  mosaic: { pngSha256: "m0", confirmationId: "m" } }];
assert.equal(sameGameImageExportInputs(sources, images), true);
for (const effect of [{ sourceHash: "10-21" }, { renderedHash: "31-40" }, { mosaic: false }])
  assert.equal(sameGameImageExportInputs([{ ...sources[0], ...effect }], images), false);
assert.equal(sameGameImageExportInputs([sources[0], sources[0]], images), false);
console.log("成品包选择一致性通过：范围、原图、译图或去码图层变化均拒绝复用。");
console.log("图像增量通过：3 区域仅重译 1，人工定稿保留；重复生成 0 次，缺失产物和布局更改各重排 1 次。");

