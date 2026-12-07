import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

globalThis.localStorage = { getItem: () => null };
const { outputFiles } = await build({
  stdin: {
    contents: `
      export { createGameScenePlan } from "./gameTextScenes";
      export { batchFailureType } from "./components/GameBatchResults";
      export { translateGameDisplayText } from "./gameDisplayText";
      export { createGameTextValidator } from "./gameTextProject";
      export { recoverGameTextCandidate, repairGameNaturalLines } from "./gameTextLayout";
      export { gameDialogueReuseKey, gameTranslationRetry } from "./gameTranslationContext";
      export { translateUnitySession } from "./unityTranslationSession";
      export { prepareGameTerms } from "./gameTermMemory";
      export { RejectedTranslationError, unwrapGameTranslation } from "./translationCandidate";
    `,
    resolveDir: fileURLToPath(new URL("../src/", import.meta.url)),
  },
  bundle: true, write: false, platform: "node", format: "esm", jsx: "automatic",
  define: { "import.meta.env": "{}" }, loader: { ".css": "empty" },
});
const {
  createGameScenePlan, batchFailureType, translateGameDisplayText, createGameTextValidator,
  recoverGameTextCandidate, repairGameNaturalLines, gameTranslationRetry, prepareGameTerms,
  gameDialogueReuseKey, translateUnitySession, RejectedTranslationError, unwrapGameTranslation,
} = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));

const source = "一行目です。\n二行目です。";
const parent = { id: "1", source, translation: "", error: "", dialoguePositions: [{ page: 0, line: 0 }, { page: 0, line: 1 }] };
const project = { entries: [parent], dialoguePages: [{ file: "CommonEvents.json", event: 1, page: 0, commands: [1, 2], lines: [source, source] }] };
const plan = createGameScenePlan(project, [parent], "zh-CN");
const [first, second] = plan.entries;
const draft = { ...first, layoutDraft: "第一行。\n第二行。" };
Object.assign(first, { translation: draft.layoutDraft });
Object.assign(second, { translation: "另一种译文。" });
plan.checkpoint([draft]);
assert.equal(project.sceneTranslations[0].translation, first.translation);
plan.finish();
assert.equal(parent.error, "");
const partial = { ...project, entries: [{ ...parent }], sceneTranslations: [project.sceneTranslations[0]] };
const resumed = createGameScenePlan(partial, partial.entries, "zh-CN");
assert.equal(resumed.entries[1].translation, "", "a canonical translation is not a missing scene's result");
resumed.finish();
assert.equal(partial.entries[0].error, "1 处场景尚未翻译");
assert.equal(batchFailureType(partial.entries[0].error), "场景待补译");
assert.equal(batchFailureType("译文仍含日文，请检查正文和说话人姓名"), "译文残留原文");
const queued = [];
await translateUnitySession(resumed.entries, new Map(), {
  signal: new AbortController().signal,
  key: gameDialogueReuseKey,
  validate: () => "",
  translate: async (_source, entry) => { queued.push(entry.id); return "本场景补译。"; },
  persist: async rows => { resumed.checkpoint(rows); },
});
resumed.finish();
assert.deepEqual(queued, [resumed.entries[1].id]);
assert.deepEqual(partial.sceneTranslations.map(scene => scene.translation), [draft.layoutDraft, "本场景补译。"]);
assert.equal(partial.entries[0].error, "");

const validate = createGameTextValidator(false, "zh-CN");
assert.equal(unwrapGameTranslation("お知らせ", "reasoning</think>通知"), "通知");
assert.equal(unwrapGameTranslation("お知らせ", "<think>reason</think>\n通知"), "通知");
assert.equal(unwrapGameTranslation("原文含 <think> 示例", "译文里有 <think>此处</think>"), "译文里有 <think>此处</think>");
assert.equal(unwrapGameTranslation("お知らせ", "reasoning</think>"), "reasoning</think>");
assert.equal(unwrapGameTranslation("お知らせ", '{"original_text":"お知らせ","translation":"通知"}'), "通知");
assert.equal(recoverGameTextCandidate("お知らせ", "reasoning</think>通知", "natural", validate), "通知");
assert.equal(recoverGameTextCandidate("%1 入手した", "reasoning</think>已获得道具", "natural", validate), undefined);
assert.equal(repairGameNaturalLines("短い通知", "一条过长\n但只有一行的提示"), "一条过长但只有一行的提示");
assert.throws(() => repairGameNaturalLines("短い通知", "第一种。\n另一种。"), /单行/);
assert.throws(() => repairGameNaturalLines("短い通知", "第一段\n\n第二段"), /单行/);
assert.throws(() => repairGameNaturalLines("短い通知", "正式译文\n说明：这是解释"), /单行/);

const scope = [{ source: "前文", translation: "" }];
const retryContext = [];
const translated = await translateGameDisplayText("お知らせ", async (_text, _reference, reason, instruction, omit) => {
  const options = gameTranslationRetry(scope, reason, "指定的提示词", instruction, omit);
  retryContext.push(options);
  return omit ? "通知" : "お知らせ";
}, "zh-CN", "ja", new Map(), true, false, true, undefined, true);
assert.equal(translated, "通知");
assert.equal(retryContext.length, 3, "one bounded additional request after the original and correction");
assert.ok(retryContext[0].context?.length);
assert.equal(retryContext[2].context, undefined);
assert.equal(retryContext[2].llmBatch, false);
await assert.rejects(translateGameDisplayText("お知らせ", async () => "お知らせ", "zh-CN", "ja",
  new Map(), true, false, true, undefined, true), /仍含日文/);
const leakAttempts = [];
assert.equal(await translateGameDisplayText("お知らせ", async (_input, _ref, _reason, _instruction, omit) => {
  leakAttempts.push(omit);
  return omit ? "通知" : "<reference_context>参考内容</reference_context>通知";
}, "zh-CN", "ja"), "通知");
assert.deepEqual(leakAttempts, [undefined, true]);

const term = { id: "term", source: "ハーブ", rpgTextKind: "item" };
let termAttempts = 0;
const terms = await prepareGameTerms([term], [term], "zh-CN", [], async (_source, _context, instruction) => {
  if (++termAttempts === 1) throw new RejectedTranslationError('占位符、转义或富文本标签发生变化：新增 "</think>"', "</think>");
  assert.match(instruction, /音译/);
  return "thinking</think>药草";
}, new AbortController().signal);
assert.equal(termAttempts, 2);
assert.equal(terms.terms.get("ハーブ"), "药草");
assert.equal(terms.issues.size, 0);
console.log("PASS scene checkpoint ordering, pending classification, output boundaries, layout, isolated retry and name recovery.");

if (process.env.GAME_TEXT_FAILURE_ARCHIVE) {
  const archive = JSON.parse((await readFile(process.env.GAME_TEXT_FAILURE_ARCHIVE, "utf8")).replace(/^\uFEFF/, ""));
  const categories = new Map();
  for (const item of archive.entries.filter(row => row.error)) {
    const group = batchFailureType(item.error);
    categories.set(group, (categories.get(group) || 0) + 1);
  }
  console.log("Saved archive categories:", Object.fromEntries(categories));
  const rows = [...archive.entries, ...(archive.sceneTranslations || [])].filter(row => row.error && row.rejectedTranslation?.text);
  const recovered = rows.filter(row => recoverGameTextCandidate(row.source, row.rejectedTranslation.text, "natural", validate));
  console.log("Saved candidates repaired and revalidated without a model request:",
    recovered.map(row => row.id || [row.file, row.event, row.command].join(":")));
}
