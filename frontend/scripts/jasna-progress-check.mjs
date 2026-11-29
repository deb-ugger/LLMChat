import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const bundle = await build({ stdin: { resolveDir: fileURLToPath(new URL("../src/", import.meta.url)), loader: "ts",
  contents: 'export {runJasnaBenchmark} from "./benchmark/jasnaBenchmark";' }, bundle: true, write: false,
  platform: "node", format: "esm", plugins: [{ name: "progress-contract", setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: "core", namespace: "progress" }));
    builder.onLoad({ filter: /.*/, namespace: "progress" }, () => ({ contents: "export const isTauri=()=>false;export const invoke=async()=>{};" }));
    builder.onLoad({ filter: /[\\/]jasna\.ts$/ }, () => ({ contents: "export const loadJasnaConfig=async()=>globalThis.progressFixture.config;export const cancelJasna=async()=>{};export const processJasnaBatch=(...args)=>globalThis.progressFixture.run(...args);", loader: "ts" }));
    builder.onLoad({ filter: /[\\/]gameModelPerformance\.ts$/ }, () => ({ contents: "export const measureGameAsync=async(_scope,_kind,run)=>run();", loader: "ts" }));
    builder.onLoad({ filter: /[\\/]localDocFile\.ts$/ }, () => ({ contents: "export const readFileBytes=async()=>new ArrayBuffer(0);", loader: "ts" }));
  } }] });
const { runJasnaBenchmark } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));
const inputs = { images: [{ id: "one", name: "one.png" }, { id: "two", name: "two.png" }],
  paths: new Map([["one", "E:/one.png"], ["two", "E:/two.png"]]), regions: new Map(), read: async () => new Blob(["image"]) };
const configuration = { label: "local tiles", jasna: { config: { executable: "E:/Jasna/jasna.exe", python: "D:/python.exe", stateDirectory: "E:/state", outputDirectory: "E:/out" },
  options: { seed: 111, steps: 35, strength: .6, model: "basicvsrpp", secondary: "none", preprocess: { mode: "tiles" } } } };
let onItem, detail, release, started;
const ready = new Promise(resolve => started = resolve);
globalThis.progressFixture = { run: async (_runtime, _options, _jobs, _id, item, status) => {
  onItem = item; detail = status; started();
  return new Promise(resolve => release = resolve);
} };
const reports = [], records = [];
let settled = false;
const pending = runJasnaBenchmark(inputs, "queue", new AbortController().signal, value => reports.push({ ...value }))(
  configuration, {}, "scope", (id, value) => records.push({ id, ...value }), "run").then(value => { settled = true;return value; });
await ready;
onItem({ id: "one", running: true });
assert.equal(reports.at(-1).completed, 0);
const first = { path: "E:/out/one.png", paths: ["E:/out/one.png"], log: "one done" };
onItem({ id: "one", result: first });
assert.equal(reports.at(-1).completed, 1);assert.equal(reports.at(-1).total, 2);
assert.equal(settled, false, "the first original updates progress before the batch finishes");
detail("working on next image");
assert.equal(reports.at(-1).completed, 1, "status updates retain completed originals");
onItem({ id: "one", result: first });
assert.equal(reports.at(-1).completed, 1, "duplicate completion never counts an image twice");
const second = { error: "second failed" };
onItem({ id: "two", result: second });
assert.equal(reports.at(-1).completed, 2);
release({ items: [{ id: "one", ...first }, { id: "two", ...second }] });
const result = await pending;
assert.equal(result.translated, 1);assert.equal(result.failed, 1);assert.equal(records.length, 2);
assert.ok(reports.every(value => value.completed >= 0 && value.completed <= 2));

const summaryReports = [];
globalThis.progressFixture.run = async () => ({ items: [{ id: "one", ...first }, { id: "two", ...first }] });
await runJasnaBenchmark(inputs, "queue", new AbortController().signal, value => summaryReports.push(value))(
  configuration, {}, "scope", () => {}, "summary-only");
assert.deepEqual(summaryReports.map(value => value.completed), [1, 2], "final summaries also reconcile completed counts");
delete globalThis.progressFixture;
console.log("Jasna progress checks passed: intermediate originals, status updates, duplicate events, failures and summary reconciliation");
