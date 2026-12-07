import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { transform } from "esbuild";

const source = readFileSync(new URL("../src/components/GameTextWorkspace.tsx", import.meta.url), "utf8");
async function readFunction(start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from > 0 && to > from);
  return (await transform(source.slice(from, to), { loader: "ts" })).code;
}
const reset = await readFunction("  const resetTranslation = async", "  const run = async");
const restart = await readFunction("  const retranslate = async", "  const importFile = async");
function fixture({ confirm = true, saveFailure = false, selected = true, screened = true, screeningSucceeds = true, translationBlockedReason } = {}) {
  const saved = {
    entries: [{ id: "a", source: "説明", translation: "旧译文", selected, error: "旧错误", layoutDraft: "草稿" },
      { id: "b", source: "別の説明", translation: "保留译文", selected: false, error: "" }],
    sceneTranslations: [{ source: "説明", target: "zh-CN" }, { source: "別の説明", target: "zh-CN" }],
    workflow: { screened },
  };
  const context = {
    busy: false, current: { current: saved }, options: { kind: "engine", target: "zh-CN" }, translationBlockedReason,
    gamePath: "fixture", promptState: { scope: "fixture" }, sourceFilter: "ja", confirmations: 0, runs: 0, screens: 0,
    isGameTextScreened: value => value.workflow.screened,
    screen: async () => { context.screens++; if (screeningSucceeds) saved.workflow.screened = true; return screeningSucceeds; },
    confirmation: { ask: async () => { context.confirmations++; return confirm; } },
    setConfigurationChanges() {}, setSaving() {}, setState() {}, setProgress() {}, setDirty() {}, setScreened() {}, setScreenStarted() {},
    clearGameTermMemory() {}, clearGamePerformance() {}, preserveTargetGameText() {}, report() {},
    persist: async value => { if (saveFailure) throw Error("save failed"); context.saved = structuredClone(value); },
    publish: value => { context.current.current = value; },
    runAndReview: async automatic => { assert.equal(automatic, true); context.runs++; },
  };
  context.restart = new Function("context", "with(context) {" + reset + restart + ";return retranslate;}")(context);
  return context;
}
const accepted = fixture();
await accepted.restart();
assert.equal(accepted.confirmations, 1);
assert.equal(accepted.runs, 1);
assert.equal(accepted.saved.entries[0].translation, "");
assert.equal(accepted.saved.entries[0].layoutDraft, undefined);
assert.equal(accepted.saved.entries[1].translation, "保留译文");
assert.deepEqual(accepted.saved.sceneTranslations, [{ source: "別の説明", target: "zh-CN" }]);
for (const options of [{ confirm: false, screened: false }, { saveFailure: true }, { selected: false }, { translationBlockedReason: "模型未配置" }]) {
  const stopped = fixture(options);
  await stopped.restart();
  assert.equal(stopped.runs, 0);
  assert.equal(stopped.screens, 0);
  assert.equal(stopped.current.current.entries[0].translation, "旧译文");
}
const legacy = fixture({ screened: false });
await legacy.restart();
assert.equal(legacy.confirmations, 1);
assert.equal(legacy.screens, 1);
assert.equal(legacy.runs, 1);
const screeningFailed = fixture({ screened: false, screeningSucceeds: false });
await screeningFailed.restart();
assert.equal(screeningFailed.runs, 0);
assert.equal(screeningFailed.current.current.entries[0].translation, "旧译文");
const from = source.indexOf('{ id: "translate", title: "翻译正文"');
const to = source.indexOf('...(options.kind !== "engine" ? [{ id: "review"', from);
assert.ok(from > 0 && to > from);
const stepCode = (await transform("const step = " + source.slice(from, to).trim().replace(/,$/, ""), { loader: "ts" })).code;
function step(selected, ready) {
  const context = {
    configurationChanges: {}, options: { kind: "engine", model: "fixture" }, bodyComplete: ready, screenComplete: true,
    running: false, state: "idle", textPhase: "translate", translationBlockedReason: selected.length ? undefined : "正文翻译需要至少勾选一条文本",
    busy: false, textCleanupAvailable: true, retranslate() { context.restarted = true; }, runAndReview() { context.started = true; },
  };
  return { context, value: new Function("context", "with(context) {" + stepCode + ";return step;}")(context) };
}
const completed = step([{}], true);
assert.equal(completed.value.runLabel, "重新翻译");
assert.equal(completed.value.runDisabled, false);
completed.value.run();
assert.equal(completed.context.restarted, true);
assert.equal(step([], true).value.runDisabled, true);
const pending = step([{}], false);
assert.equal(pending.value.runLabel, "开始");
pending.value.run();
assert.equal(pending.context.started, true);
console.log("PASS completed restart button, empty selection, confirmation, scoped clearing and save failure");
