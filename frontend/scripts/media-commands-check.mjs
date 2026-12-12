import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

function load(name, deps = {}, globals = {}) {
  const file = new URL("../src/" + name, import.meta.url);
  const source = readFileSync(file, "utf8").replaceAll("import.meta.env.BASE_URL", '"/"');
  const code = ts.transpileModule(source, { fileName: file.pathname, compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText;
  const out = {};
  new Function("exports", "require", ...Object.keys(globals), code)(out, id => deps[id] ?? {}, ...Object.values(globals));
  return out;
}
const noop = () => {};
const hooks = { useRef: current => ({ current }), useState: arg => [typeof arg === "function" ? arg() : arg, noop],
  useCallback: callback => callback, useEffect: noop, useMemo: create => create() };
const commands = {};
const registered = Error("registered");
const writes = new Map();
const fs = { fileStat: async path => {
  if (writes.has(path)) return { size: 1 };
  throw Error("not found (os error 2)");
}, readFileBytes: async () => Uint8Array.of(1, 2).buffer,
detectDocKind: path => path.endsWith(".epub") ? "epub" : "pdf" };
const media = load("mediaCommands.ts", {
  react: hooks,
  "./appCommands": { useAppCommands(module, handlers) { commands[module] = handlers; throw registered; } },
  "./localDocFile": fs, "./outputFiles": { writeDownloadedFile: async (path, bytes) => writes.set(path, bytes) },
  "./runtimeLog": load("runtimeLog.ts"),
});
const taskScope = load("ocr/taskScope.ts");
const paddle = { normalizeOcrMode: () => "fast", OCR_MODE_LABELS: { fast: "快速" } };
const passive = {
  react: hooks, "react/jsx-runtime": { jsx: noop, jsxs: noop },
  "../mediaCommands": media, "../localDocFile": fs, "../ocr/taskScope": taskScope,
  "../ocr/paddleOcr": paddle, "../appOutput": { useOutputMessage: noop, writeOutput: noop },
  "../hooks/usePersistedWidth": { usePersistedWidth: () => ({ width: 210 }) },
  "../ocr/useOcrModels": { useOcrModels: () => ({}) }, "../translateEngines": { translationEngineLabel: () => "fixture" },
  "../api": { api: { translate: async (text, _opts, params) => ({ translation: params.target + " " + text }) } },
  "../friendlyError": { toFriendlyError: String },
};
const localStorage = { getItem: () => null };
const globals = { localStorage, window: { setTimeout: noop, clearTimeout: noop }, URL: { createObjectURL: () => "blob:test" } };
const pdf = load("pdfPageExtraction.ts", {
  "./ocr/paddleOcr": paddle, "./pdfImages": { collectPageImageRects: async () => [] },
  "./pdfOcr": load("pdfOcr.ts", { "./ocr/pdfOcrLayout": load("ocr/pdfOcrLayout.ts") }),
});
let closed = 0;
const docs = load("documentCommands.ts", {
  "./mediaCommands": media, "./localDocFile": fs, "./pdfPageExtraction": pdf,
  "./pdfjsBootstrap": { getDocument: () => ({ destroy: async () => { closed++; }, promise: Promise.resolve({
    numPages: 2, getPage: async n => ({
      getViewport: () => ({ width: 600, height: 800, convertToViewportPoint: (x, y) => [x, y] }),
      getTextContent: async () => ({ items: [{ str: "page " + n, transform: [1, 0, 0, 10, 20, 50] }] }),
    }),
  }) }) },
  "@likecoin/epub-ts": { default: () => ({ opened: Promise.resolve(), destroy() { closed++; },
    spine: { length: 1, get: () => ({ href: "one.xhtml", load: async () => ({
      textContent: "chapter", querySelector: noop, querySelectorAll: () => [],
    }), unload: noop }) }, load: noop }) },
});
const literature = load("components/LiteratureView.tsx", { ...passive, "../documentCommands": docs,
  "./PdfSelection": { normalizePdfExtractedText: text => text },
  "../textTranslate": { parseJsonArray: () => [] },
  "../literaturePrompt": { resolveLiteraturePromptState: () => ({ catalog: [] }) },
}, globals);
assert.throws(() => literature.LiteratureView({ translateProvider: "bing" }), error => error === registered);
const image = load("components/ImageOcrView.tsx", { ...passive,
  "../ocr/modelImageOcr": { ...load("ocr/modelImageOcr.ts"), recognizeImageWithModel: async () =>
    ({ width: 200, height: 70, lines: [{ text: "原文", x0: 20, y0: 7, x1: 60, y1: 21 }] }) },
}, globals);
assert.throws(() => image.ImageOcrView({ visionModel: { id: "vision", label: "vision" }, translateProvider: "bing",
  translateTarget: "zh-CN", translateSource: "auto" }), error => error === registered);

const invoked = [];
let running = false;
const redraw = load("redrawCommands.ts", { "./mediaCommands": media, "./localDocFile": fs,
  "./comfyWorkflowFields": load("comfyWorkflowFields.ts"),
  "./gameImagePlacement": { loadStyleRedrawProfiles: () => ({ turbo: {} }) },
  "@tauri-apps/api/core": { Channel: class {}, invoke: async (name, args) => {
    invoked.push([name, args]);
    if (name === "run_style_redraw") return args.mode === "workflow-input" ? { name: "uploaded.png" } : { image: "AQI=" };
    if (name === "read_redraw_workflow") return { revision: "abc", workflow: {
      7: { class_type: "LoadImage", inputs: { image: "test.png" } }, 8: { class_type: "KSampler", inputs: { steps: 8 } },
    } };
    if (name === "submit_redraw_workflow") return { prompt_id: "own" };
    if (name === "cancel_mosaic_redraw") return;
    if (name === "read_redraw_queue" && running) return { online: true, running: [{ id: "own" }] };
    if (name === "read_redraw_queue") return { online: true, history: [
      { id: "unrelated", state: "done", image: { filename: "wrong.png" } },
      { id: "own", state: "done", image: { filename: "output.png", subfolder: "", type: "output" } },
    ] };
    if (name === "read_redraw_thumbnail") { assert.equal(args.original, true); assert.equal(args.filename, "output.png"); return Uint8Array.of(137, 80, 78, 71).buffer; }
    assert.fail(name);
  } },
}, { localStorage, FileReader: class { readAsDataURL() { this.result = "data:image/png;base64,AQI="; this.onload(); } } });
assert.throws(() => redraw.useRedrawCommands(), error => error === registered);

async function run(module, args, expected = "done") {
  const handlers = commands[module];
  const { taskId, accepted } = handlers.start(args);
  assert.ok(accepted);
  assert.throws(() => handlers.start(args), /已有任务/);
  await new Promise(resolve => setImmediate(resolve));
  const status = handlers.status({ taskId });
  assert.equal(status.state, expected, status.detail);
  if (expected !== "done") return;
  assert.throws(() => handlers.result({ taskId: "stale" }), /任务编号/);
  const result = handlers.result({ taskId });
  assert.equal(handlers.result({ taskId, offset: 0, limit: 3 }).json, JSON.stringify(result).slice(0, 3));
  return result;
}
const book = await run("literature", { path: "C:/fixture.pdf", method: "native", endPage: "last", target: "ko" });
assert.deepEqual(book.pages.map(row => row.translation), ["ko page 1", "ko page 2"]);
assert.equal((await run("literature", { path: "C:/demo.epub", translate: false })).pages[0].text, "chapter");
assert.equal(closed, 2);
const text = await run("literature", { text: "Sentence", target: "fr" });
assert.equal(text.pages[0].translation, "fr Sentence");
const out = "C:/fixture.txt";
await commands.literature.export({ path: out });
assert.equal(new TextDecoder().decode(writes.get(out)), "fr Sentence");
await assert.rejects(commands.literature.export({ path: out }), /已存在/);
await commands.literature.export({ path: out, overwrite: true });
await assert.rejects(commands.literature.export({ path: "relative.txt" }), /绝对/);
await assert.rejects(commands.literature.export({ path: "C:/file.exe" }), /扩展/);
const item = await run("image", { path: "C:/picture.png", mode: "vision", translate: true, target: "en" });
assert.equal(item.blocks[0].translation, "en 原文");
assert.equal(item.blocks[0].x, .1);
await run("redraw", { path: "C:/a.png", directory: "C:/Comfy", translation: "译文", box: [0, 0, 60, 40] });
await commands.redraw.export({ path: "C:/result.png" });
assert.deepEqual([...writes.get("C:/result.png")], [1, 2]);
await assert.rejects(commands.redraw.export({ path: "C:/a.png", overwrite: true }), /原文件/);
const workflow = "test.json";
const controls = await commands.redraw.controls({ workflow });
const steps = controls.find(field => field.kind === "steps");
const result = await run("redraw", { mode: "workflow", workflow, directory: "C:/Comfy", path: "C:/input.png", values: { [steps.pointer]: 12 } });
assert.equal(result.promptId, "own");
assert.ok(invoked.find(([name]) => name === "submit_redraw_workflow")[1].edits.some(edit => edit.value === 12));
running = true;
const wf = commands.redraw.start({ mode: "workflow", workflow, directory: "C:/Comfy", path: "C:/input.png" });
await new Promise(resolve => setImmediate(resolve));
assert.equal(commands.redraw.status(wf).state, "running");
commands.redraw.stop(wf);
await new Promise(resolve => setImmediate(resolve));
assert.equal(commands.redraw.status(wf).state, "stopped");
assert.equal(invoked.at(-1)[0], "cancel_mosaic_redraw");
assert.equal(invoked.at(-1)[1].comfyJobId, "own");
await run("redraw", { path: "C:/a.png", directory: "C:/Comfy", translation: "", box: [0, 0, 60, 40] }, "failed");
const { taskId } = commands.image.start({ path: "C:/input.png" });
assert.equal(commands.image.stop({ taskId }).accepted, true);
await new Promise(resolve => setImmediate(resolve));
assert.equal(commands.image.status({ taskId }).state, "stopped");
console.log("PASS literature PDF, EPUB and text, image OCR translation, redraw workflow and owned output, cancellation, paging and export guards");
