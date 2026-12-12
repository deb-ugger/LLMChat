import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

function loadModule(name, dependencies = {}, globals = {}) {
  const file = new URL("../src/" + name + ".ts", import.meta.url);
  const code = ts.transpileModule(readFileSync(file, "utf8").replaceAll("import.meta.url", JSON.stringify(file.href)), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  new Function("exports", "require", ...Object.keys(globals), code)(exports, id => dependencies[id] ?? {}, ...Object.values(globals));
  return exports;
}

const active = new Set();
let cleanup, preview, previous, sequence = 0;
const { useImageBlobUrl } = loadModule("hooks/useImageBlobUrl", {
  react: {
    useState: () => [preview, value => { preview = value; }],
    useEffect(effect, [blob]) {
      if (blob === previous) return;
      cleanup?.();
      previous = blob;
      cleanup = effect();
    },
  },
}, {
  URL: {
    createObjectURL() {
      const url = "blob:preview-" + ++sequence;
      active.add(url);
      return url;
    },
    revokeObjectURL(url) {
      assert.ok(active.delete(url), "a preview URL must be released exactly once");
    },
  },
});

for (let index = 0; index < 100; index++) {
  const original = new Blob(["image-" + index]);
  const replacement = new Blob(["replacement-" + index]);
  assert.equal(useImageBlobUrl(original), "");
  assert.ok(active.has(useImageBlobUrl(original)));
  assert.equal(useImageBlobUrl(replacement), "", "the previous image cannot be shown while switching");
  assert.ok(active.has(useImageBlobUrl(replacement)));
  assert.equal(active.size, 1);
  assert.equal(useImageBlobUrl(undefined), "");
  assert.equal(preview, undefined, "hidden viewer must not retain the previous Blob");
  assert.equal(active.size, 0);
}
useImageBlobUrl(new Blob(["unmount"]));
cleanup();
assert.equal(active.size, 0);
console.log("PASS 100 preview switches and clears plus unmount, 201 URLs released");

const workers = new Set();
class Worker {
  constructor() { workers.add(this); }
  postMessage(data) {
    if (data.type === "init") queueMicrotask(() => this.onmessage?.({ data: { type: "ready" } }));
    else if (data.type === "scan" || typeof data.text === "string") throw new DOMException("invalid message", "DataCloneError");
    else if (data.kind === "parse") queueMicrotask(() => this.onmessageerror?.());
    // A grid scan intentionally never responds until cancellation.
  }
  terminate() { assert.ok(workers.delete(this)); }
}
const { openMosaicDetectorPool } = loadModule("gameMosaicDetectorPool");
const prepared = { bytes: new ArrayBuffer(1), presenceBytes: new ArrayBuffer(1) };
const pool = await openMosaicDetectorPool(prepared, { concurrency: 2, createWorker: () => new Worker() });
await assert.rejects(pool.scan(new Blob(["invalid"])), /invalid message/);
assert.equal(workers.size, 0);
const unreadable = new Worker();
unreadable.postMessage = () => queueMicrotask(() => unreadable.onmessageerror?.());
await assert.rejects(openMosaicDetectorPool(prepared, { concurrency: 1, createWorker: () => unreadable }), /无法读取/);
assert.equal(workers.size, 0);

const { createMosaicGridScanner } = loadModule("gameMosaic", {}, { Worker });
const controller = new AbortController();
const scanner = createMosaicGridScanner(controller.signal);
const scan = scanner.scan(new Blob(["in-flight"]));
controller.abort();
await assert.rejects(scan, { name: "AbortError" });
scanner.release();
assert.equal(workers.size, 0);
const { runTextJob } = loadModule("textProcessing", {}, { Worker });
const { UnitySegmentation } = loadModule("unitySegmentation", {
  "./runtimeAssets": { runtimeAssetBase: () => "https://fixture.invalid/" },
}, { Worker });
for (let index = 0; index < 40; index++) {
  const signal = new AbortController().signal;
  await assert.rejects(new UnitySegmentation().sentenceEnds("example", signal), /invalid message/);
  await assert.rejects(runTextJob({ kind: "parse", input: "test" }, signal), /无法读取/);
  assert.equal(workers.size, 0);
}
console.log("PASS cancellation during grid work and failed detector, text and segmentation messages release all workers");

const { acquireUnityImagePreview, peekUnityImagePreview, unityImagePreviewKey } = loadModule("unityImagePreview", {}, {
  URL: { createObjectURL: blob => "blob:" + blob.type, revokeObjectURL() {} },
});
const project = { folder: "gameA" };
const asset = { id: "item", sourceFile: "img.png", sourceHash: "first", width: 800, height: 400 };
const reads = [];
const reader = async (image, translated, thumbnail, signal) => {
  assert.equal(translated, false);
  signal.throwIfAborted();
  reads.push([image.sourceHash, thumbnail]);
  return new Blob(["fixture"], { type: thumbnail ? "image/thumb" : "image/full" });
};
for (const [folder, sourceHash, thumbnail] of [
  ["gameA", "first", true], ["gameA", "first", false], ["gameA", "first", true],
  ["gameB", "first", true], ["gameB", "replacement", true],
]) {
  const handle = acquireUnityImagePreview({ folder }, { ...asset, sourceHash }, false, thumbnail, reader);
  try {
    const preview = await handle.ready;
    assert.equal(preview.url, thumbnail ? "blob:image/thumb" : "blob:image/full");
  } finally { handle.release(); }
}
assert.deepEqual(reads, [["first", true], ["first", false], ["first", true], ["replacement", true]]);
const stale = { ...asset, sourceHash: "obsolete" };
let finishRead;
const pending = acquireUnityImagePreview(project, stale, false, true, () => new Promise(resolve => { finishRead = resolve; }));
pending.release();
finishRead(new Blob(["stale"]));
await assert.rejects(pending.ready, { name: "AbortError" });
assert.equal(peekUnityImagePreview(unityImagePreviewKey(project, stale, false, true)), undefined);
console.log("PASS thumbnail and original isolation, project and source changes, late preview cancellation");
