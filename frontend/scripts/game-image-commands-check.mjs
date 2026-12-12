import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

Error.stackTraceLimit = 0;
globalThis.localStorage = { getItem: () => null, setItem() {} };
globalThis.window = { location: { hostname: "localhost" }, addEventListener() {}, removeEventListener() {} };
const bundle = await build({
  stdin: { contents: 'export * from "./gameImageCommands"; export * from "./appCommands";',
    resolveDir: fileURLToPath(new URL("../src/", import.meta.url)), loader: "ts" },
  bundle: true, write: false, platform: "browser", format: "esm", external: ["fs", "path"], loader: { ".css": "empty" },
  define: { "import.meta.env.VITE_API_BASE": '""', "import.meta.env.DEV": "false" },
  plugins: [{ name: "formal-fixture", setup(plugin) {
    plugin.onLoad({ filter: /formalWorkflowTargets\.ts$/ }, () => ({ contents:
      "export const currentFormalProject=()=>globalThis.activeScope; export const readFormalWorkflowTargets=()=>globalThis.tasks;" }));
  } }],
});
const api = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));
const project = "D:/test/project";
const region = { text: "開始", translation: "开始", selected: true, manualSelected: true, ocrConfirmed: true,
  confidence: 99, error: "", x0: 2, y0: 4, x1: 64, y1: 22 };
const base = { sourceFile: "source.png", sourceHash: "first", selected: true, ocrCompleted: true, completed: false,
  width: 100, height: 50, regions: [region], error: "", screening: { state: "candidate" } };
const images = ["a", "b", "c"].map(id => ({ ...base, id, name: id + ".png", file: "img/" + id + ".png" }));
const statuses = new Map([["a", { group: "failed", stage: "translate" }], ["b", { group: "failed", stage: "redraw" }],
  ["c", { group: "pending", stage: "translate" }]]);
const changed = [], invoked = [];
const ports = {
  project: { root: "D:/test", folder: project }, images, index: new Map(images.map(row => [row.id, row])),
  statuses, failures: new Map([["a", "翻译失败"]]), dirty: false, busy: false, automaticRedraw: true, confidence: 50,
  mode: "fast", checked: row => row.selected, selectable: () => true,
  setChecked: (row, selected) => ({ ...row, selected }), setRedraw: (row, redraw) => ({ ...row, redraw }),
  change: rows => changed.push(rows), save: async () => { invoked.push("saved"); return true; },
  translate: (row, index) => invoked.push(["translated", row.id, index]),
  replace: async (row, path) => { invoked.push(["replaced", row.id, path]); return true; },
};
const commands = api.gameImageCommands(ports);
const args = { project, id: "a" };
assert.equal(commands.status({}).counts.failed, 2);
assert.deepEqual(commands.list({ group: "failed", limit: 1, offset: 1 }).items.map(row => row.id), ["b"]);
assert.equal(commands.list({ search: "开始" }).total, 3);
assert.equal(commands.get(args).items[0].translation, "开始");
assert.throws(() => commands.select({ id: "a", selected: true }), /工程不匹配/);
assert.throws(() => commands.select({ ...args, sourceHash: "other", selected: true }), /版本已变化/);
assert.throws(() => commands.select({ project, ids: ["a", "missing"], selected: false }), /不存在/);
assert.throws(() => commands["set-region"]({ ...args, index: 0, box: [0, 0, 101, 30] }), /box/);
assert.throws(() => commands["set-region"]({ ...args, index: 1, text: "outside" }), /index/);
assert.equal(changed.length, 0);
commands["set-region"]({ ...args, index: 0, text: "再開", box: [4, 6, 80, 40], selected: false, redrawWorkflow: "ui" });
const edited = changed[0][0].regions[0];
assert.deepEqual([edited.text, edited.translation, edited.manualSelected, edited.x1, edited.redrawWorkflow], ["再開", "", false, 80, "ui"]);
assert.equal(region.translation, "开始");
commands.select({ project, ids: ["a", "b"], selected: false });
assert.ok(changed[1].every(row => row.selected === false));
commands.redraw({ ...args, queued: true });
assert.equal(changed[2][0].redraw, true);
ports.dirty = true;
assert.throws(() => commands.retry(args), /先保存/);
assert.equal((await commands.save(args)).saved, true);
ports.dirty = false;
commands.retry({ ...args, index: 0 });
assert.deepEqual(invoked.at(-1), ["translated", "a", 0]);
assert.throws(() => commands.retry({ ...args, id: "b" }), /batch/);
globalThis.tasks = [{ id: "images.redraw", state: "failed", resume: () => { invoked.push("resumed"); return true; } }];
for (const kind of ["text", "unity"]) {
  globalThis.activeScope = "D:/test:" + kind;
  const result = await commands.retry({ ...args, id: "b", batch: true });
  assert.equal(result.accepted, true);
  assert.equal(invoked.at(-1), "resumed");
}
globalThis.activeScope = "D:/other:text";
assert.throws(() => commands.retry({ ...args, id: "b", batch: true }), /不匹配/);
await assert.rejects(commands.import({ ...args }), /绝对文件路径/);
await commands.import({ ...args, path: "D:/input.png" });
assert.deepEqual(invoked.at(-1), ["replaced", "a", "D:/input.png"]);
ports.busy = true;
assert.throws(() => commands.run({ ...args, stage: "translate" }), /工程忙/);
const unregister = api.registerGameImageCommands(ports);
assert.ok(api.appCapabilities()["game-images"].includes("retry"));
const second = api.registerGameImageCommands({ ...ports, project: { folder: "another", root: "D:/second" } });
const call = (action, args) => api.handleAppCommand({ version: 1, operation: "formal-app", requestId: crypto.randomUUID(),
  module: "game-images", action, args });
assert.deepEqual((await call("status", {})).data.projects, [project, "another"]);
assert.equal((await call("list", {})).ok, false);
assert.equal((await call("list", { project })).data.project, project);
second();
assert.equal((await call("list", { project: "another" })).ok, false);
unregister();
assert.equal(api.appCapabilities()["game-images"], undefined);
const next = api.gameImageCommands({ ...ports, busy: false, project: { root: "D:/other", folder: "D:/other/project" } });
assert.throws(() => next["set-region"]({ ...args, index: 0, text: "stale" }), /工程不匹配/);
console.log("PASS game image paging, validated edits, project and hash isolation, save, retry, explicit batch and direct image replacement");
