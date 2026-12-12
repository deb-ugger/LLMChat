import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

Error.stackTraceLimit = 0;
globalThis.localStorage = { getItem: () => null, setItem() {} };
globalThis.window = { location: { hostname: "localhost" }, addEventListener() {}, removeEventListener() {} };
const bundle = await build({
  stdin: { contents: 'export * from "./gameImageFlow"; export {runImageTranslation} from "./components/unity-offline/useImageOrchestration";',
    resolveDir: fileURLToPath(new URL("../src/", import.meta.url)), loader: "ts" },
  bundle: true, write: false, platform: "browser", format: "esm", external: ["fs", "path"], loader: { ".css": "empty" },
  define: { "import.meta.env.VITE_API_BASE": '""', "import.meta.env.DEV": "false" },
});
const { imagePhases, runImagePasses, fastImageRecognition, runImageTranslation } =
  await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));

assert.deepEqual(imagePhases("filter"), ["filter", "refine", "recognize"]);
assert.deepEqual(imagePhases("filter", "refine"), ["refine", "recognize"]);
assert.deepEqual(imagePhases("translate"), ["translate", "review"]);
assert.deepEqual(imagePhases("translate", "review"), ["review"]);
assert.deepEqual(imagePhases(undefined, "redraw"), ["redraw"]);
for (const failed of imagePhases().slice(0, -1)) {
  const calls = [];
  let checkpoint;
  await assert.rejects(runImagePasses(imagePhases(), new AbortController().signal, {
    pending: () => true,
    execute: async phase => {
      checkpoint = phase;
      calls.push(phase);
      if (phase === failed) throw Error("ordinary failure");
    },
    captureFailure: phase => () => { checkpoint = phase; },
  }), /ordinary failure/);
  assert.equal(checkpoint, failed);
  assert.deepEqual(calls, [...imagePhases().slice(0, imagePhases().indexOf(failed) + 1), "redraw"]);
}
const abort = new AbortController();
const attempted = [];
await assert.rejects(runImagePasses(imagePhases(), abort.signal, {
  pending: () => true,
  execute: async phase => { attempted.push(phase); abort.abort(); },
  captureFailure: () => assert.fail("cancel is not failure"),
}), { name: "AbortError" });
assert.deepEqual(attempted, ["filter"]);
await assert.rejects(runImagePasses(imagePhases(), new AbortController().signal, {
  pending: phase => ["translate", "redraw"].includes(phase),
  execute: async phase => { throw Error(phase); },
  captureFailure: () => () => {},
}), /translate\n.*redraw/);
const selected = new Set(["recognize", "redraw"]);
const calls = [];
await runImagePasses(imagePhases("filter"), new AbortController().signal, {
  pending: phase => selected.has(phase), execute: async phase => { calls.push(phase); },
  captureFailure: () => assert.fail(),
});
assert.deepEqual(calls, ["recognize"]);

const image = { sourceHash: "old", sourceFile: "file", selected: true, regions: [], kind: "texture",
  screening: { sourceHash: "old", recognition: { profile: "fast:1280:0.3:false", lines: [{ text: "开始" }] } } };
assert.equal(fastImageRecognition(image)[0].text, "开始");
assert.equal(fastImageRecognition({ ...image, sourceHash: "new" }), undefined);
assert.equal(fastImageRecognition({ ...image, screening: { ...image.screening, recognition: { profile: "unity-vision-screen" } } }), undefined);
const project = { scanRevision: 5, images: [{ ...image, screening: { redrawOnly: true, redrawSelected: true } }] };
for (const phase of imagePhases().slice(0, -1)) {
  const progress = [];
  const returned = await runImageTranslation(project, new AbortController(), {
    imageTask: phase, imageVisionModel: "", imageLayoutModel: "", imageReviewModel: "reviewer",
  }, item => progress.push(item), {
    picture: { source: "ja", target: "zh-CN", kind: "local" },
    prepareGameOllamaModels: () => assert.fail("redraw-only selection must not load ordinary models"),
    translationOptions: () => assert.fail("redraw-only selection must not prepare ordinary translation"),
  });
  assert.equal(returned, project);
  assert.equal(progress[0].total, 0);
}
const clean = { ...image, ocrCompleted: true, regions: [
  { text: "開始", translation: "开始", selected: true, confidence: 98, error: "", x0: 0, y0: 0, x1: 100, y1: 30 },
] };
const cleanProject = { scanRevision: 5, images: [clean] };
const reviewed = await runImageTranslation(cleanProject, new AbortController(), {
  imageTask: "review", imageReviewModel: "reviewer",
}, () => {}, {
  promptState: { selection: {} }, imageConfidenceThreshold: 50,
  picture: { source: "ja", target: "zh-CN", kind: "local" },
  translationOptions: () => assert.fail("no pending review should not load a translation model"),
});
assert.equal(reviewed, cleanProject);
console.log("PASS image groups, six independent redraw paths, cancellation, first-failure recovery, empty ordinary stages and OCR identity");
