import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build, transform } from "esbuild";

globalThis.localStorage = { getItem: () => null };
globalThis.window = { location: { hostname: "localhost" } };
const bundled = await build({
  stdin: { contents: 'export * from "./gameTextProject";', loader: "ts", resolveDir: fileURLToPath(new URL("../src/", import.meta.url)) },
  bundle: true, write: false, platform: "browser", format: "esm", define: { "import.meta.env.VITE_API_BASE": '""' },
});
const project = await import("data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].text).toString("base64"));
const workspace = readFileSync(new URL("../src/components/GameTextWorkspace.tsx", import.meta.url), "utf8");
const start = workspace.indexOf("  const editEntries =");
const end = workspace.indexOf("  const edit =", start);
assert.ok(start > 0 && end > start);
const code = (await transform(workspace.slice(start, end), { loader: "ts" })).code;
const makeRow = (id, selected = false) => ({ id, source: "説明" + id, translation: "说明" + id, selected, error: "", translationTarget: "zh-CN" });
function fixture(workflow, selected = false) {
  const saved = { entries: [makeRow("a", selected), makeRow("b")], options: {}, sourcePath: "fixture", workflow };
  const context = {
    ...project, current: { current: structuredClone(saved) }, baseline: { current: structuredClone(saved) },
    options: { target: "zh-CN" }, messageCore: false, dirty: false,
    setConfigurationChanges() {}, setImportIssues() {}, setScreened() {},
    setDirty(value) { context.dirty = value; }, publish(value) { context.current.current = value; },
  };
  context.edit = new Function("context", "with(context) {" + code + ";return editEntries;}")(context);
  return context;
}
const workflows = [undefined, { screened: false }, {
  screened: true, version: project.gameTextScreeningVersion, screenedIds: ["a", "b"], skippedIds: ["a", "b"], supplementalIds: [],
}];
for (const workflow of workflows) {
  const single = fixture(workflow);
  single.edit(new Set(["a"]), { selected: true });
  assert.equal(single.dirty, true);
  single.edit(new Set(["a"]), { selected: false });
  assert.equal(single.dirty, false, "restoring a single checkbox clears save state");
  assert.deepEqual(single.current.current.workflow, single.baseline.current.workflow);
  const batch = fixture(workflow);
  batch.edit(new Set(["a", "b"]), { selected: true });
  assert.equal(batch.dirty, true);
  batch.edit(new Set(["a", "b"]), { selected: false });
  assert.equal(batch.dirty, false, "restoring batch checkboxes clears save state");
  const changed = fixture(workflow);
  changed.edit(new Set(["b"]), { translation: "另一份译文" });
  changed.edit(new Set(["a"]), { selected: true });
  changed.edit(new Set(["a"]), { selected: false });
  assert.equal(changed.dirty, true, "a separate translation edit still needs saving");
  assert.equal(changed.current.current.entries[1].translation, "另一份译文");
}
const selected = fixture(workflows[2], true);
selected.edit(new Set(["a"]), { selected: false });
selected.edit(new Set(["a"]), { selected: true });
assert.equal(selected.dirty, false, "restores a checkbox that was initially selected");
selected.edit(new Set(["b"]), { selected: true });
selected.baseline.current = structuredClone(selected.current.current);
selected.dirty = false;
selected.edit(new Set(["b"]), { selected: false });
selected.edit(new Set(["b"]), { selected: true });
assert.equal(selected.dirty, false, "compares against the latest saved baseline");
const scene = fixture(workflows[2]);
scene.current.current.sceneTranslations = [{ source: "説明a", translation: "场景译文" }];
scene.edit(new Set(["a"]), { selected: true });
scene.edit(new Set(["a"]), { selected: false });
assert.equal(scene.dirty, true, "scene edits continue to need saving");
console.log("PASS single/batch selection restore, latest save baseline, translation and scene edits");
