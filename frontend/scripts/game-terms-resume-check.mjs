import assert from "node:assert/strict";
import { build, transform } from "esbuild";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const storage = new Map();
let writes = 0;
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => { writes++; storage.set(key, String(value)); },
};
globalThis.window = { addEventListener() {}, removeEventListener() {}, location: { hostname: "localhost" } };
// React's browser renderer keeps a scheduling channel open after synchronous rendering.
const rendererChannels = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    rendererChannels.push(this);
  }
};
const bundle = await build({
  stdin: { contents: `
    import {createElement} from 'react'; import {renderToStaticMarkup} from 'react-dom/server';
    import {GameBatchResults} from './components/GameBatchResults';
    export * as terms from './gameTermMemory'; export * as project from './gameTextProject';
    export {translateGameDisplayText} from './gameDisplayText'; export {batchFailureType} from './components/GameBatchResults';
    export const renderFailures = errors => renderToStaticMarkup(createElement(GameBatchResults, {errors, onLocate() {}}));
  `, resolveDir: fileURLToPath(new URL("../src", import.meta.url)), loader: "ts" },
  bundle: true, write: false, jsx: "automatic", platform: "browser", format: "esm", external: ["fs", "path"],
  loader: { ".css": "empty" }, define: { "import.meta.env.VITE_API_BASE": '""' },
});
const { terms, project, batchFailureType, renderFailures, translateGameDisplayText } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));

const partial = {
  id: "769", source: "\\P[1]は盃に『\\V[342]』を注いだ", translation: "\\P[1]は盃に『\\V[342]把』倒了进去", error: "", selected: true,
};
partial.importPartial = { translation: partial.translation, unmatched: ["は盃に"] };
const workspace = await readFile(new URL("../src/components/GameTextWorkspace.tsx", import.meta.url), "utf8");
const begin = workspace.indexOf("const failureReasons = useMemo"), end = workspace.indexOf("const stats = useMemo", begin);
assert.ok(begin >= 0 && end > begin);
const callback = (await transform(workspace.slice(begin, end), { loader: "ts", target: "es2022" })).code;
const review = new Function("useMemo", "entries", "importIssues", "gameTextProblem", "gameTextImportPartial", "validateGameText", "messageCore", callback + ";return failureReasons;");
const failures = review(fn => fn(), [partial], [], project.createGameTextValidator(false, "zh-CN"), project.gameTextImportPartial, project.gameTextProblem, false);
assert.match(failures.get("769"), /仍含日文/);
assert.equal(batchFailureType(failures.get("769")), "译文残留原文");
assert.ok(project.gameTextImportPartial(partial));
assert.equal(project.gameTextDictionary([partial])[partial.source], partial.translation, "partial output remains writable despite a visible residue warning");

const names = ["アリス", "炎の剣", "氷の盾"];
const canonical = new Map([[names[0], "爱丽丝"], [names[1], "炎之剑"], [names[2], "冰之盾"]]);
const row = { id: "dialogue", source: "\\nc<アリス>炎の剣と氷の盾を使う", translation: "", error: "", selected: true };
const references = [
  ...names.map((source, index) => ({ id: "term" + index, source, translation: "", error: "", selected: true, rpgTextKind: index ? "item" : "character" })), row,
];
const scope = "E:/games/terms-resume";
const aborted = new AbortController();
const firstCalls = [];
const firstProgress = [];
await assert.rejects(terms.prepareGameTerms([row], references, "zh-CN", [], async name => {
  firstCalls.push(name);
  if (name === names[0]) return canonical.get(name);
  return new Promise((_, reject) => aborted.signal.addEventListener("abort", () => reject(aborted.signal.reason), { once: true }));
}, aborted.signal, (detail, completed, total) => {
  firstProgress.push({ detail, completed, total });
  if (detail.startsWith("术语已确定：" + names[0])) aborted.abort();
}, scope), error => error.name === "AbortError");
assert.equal(firstCalls.length, 3);
assert.deepEqual([...new Set(firstProgress.filter(point => point.total).map(point => point.total))], [3]);
assert.ok([...storage.values()].some(raw => JSON.parse(raw)[names[0]] === canonical.get(names[0])), "successful term is saved before aborting the stage");

const resumedCalls = [];
const resumedProgress = [];
const resumed = await terms.prepareGameTerms([row], structuredClone(references), "zh-CN", [], async name => { resumedCalls.push(name); return canonical.get(name); }, new AbortController().signal,
  (detail, completed, total) => resumedProgress.push({ detail, completed, total }), "e:\\games\\terms-resume\\");
assert.deepEqual(new Set(resumedCalls), new Set(names.slice(1)));
assert.equal(resumed.terms.get(names[0]), canonical.get(names[0]));
assert.equal(resumed.issues.size, 0);
assert.deepEqual([...new Set(resumedProgress.filter(point => point.total).map(point => point.total))], [3], "cached terms remain in the resumed total");
assert.equal(resumedProgress.find(point => point.detail.startsWith("术语共")).completed, 1);
assert.equal(resumedProgress.at(-1).completed, 3);
const savedWrites = writes;
let reopenedCalls = 0;
const reopenedProgress = [];
await terms.prepareGameTerms([{ ...row, translation: "\\nc<爱丽丝>使用炎之剑和冰之盾", translationTarget: "zh-CN" }], structuredClone(references), "zh-CN", [], async () => { reopenedCalls++; throw new Error("must reuse saved term"); }, new AbortController().signal,
  (detail, completed, total) => reopenedProgress.push({ detail, completed, total }), scope);
assert.equal(reopenedCalls, 0);
assert.equal(reopenedProgress.at(-1).completed, 3);
assert.equal(reopenedProgress.at(-1).total, 3, "fully reused and translated input still reports the complete term scope");
assert.equal(writes, savedWrites, "unchanged cached terms do not rewrite storage");

const repeatedScope = "E:/games/repeated-pauses";
for (let index = 0; index < 2; index++) {
  const controller = new AbortController();
  const points = [];
  await assert.rejects(terms.prepareGameTerms([row], references, "zh-CN", [], async name => {
    if (name === names[index]) return canonical.get(name);
    return new Promise((_, reject) => controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true }));
  }, controller.signal, (detail, completed, total) => {
    points.push({ detail, completed, total });
    if (detail.startsWith("术语已确定：" + names[index])) controller.abort();
  }, repeatedScope), error => error.name === "AbortError");
  assert.deepEqual([...new Set(points.filter(point => point.total).map(point => point.total))], [3]);
  assert.equal(points.find(point => point.detail.startsWith("术语共")).completed, index);
}
const finalCalls = [], finalPoints = [];
await terms.prepareGameTerms([row], references, "zh-CN", [], async name => {
  finalCalls.push(name); return canonical.get(name);
}, new AbortController().signal, (detail, completed, total) => finalPoints.push({ detail, completed, total }), repeatedScope);
assert.deepEqual(finalCalls, [names[2]], "two resumes request only the final unprocessed term");
assert.equal(finalPoints.find(point => point.detail.startsWith("术语共")).completed, 2);
assert.equal(finalPoints.at(-1).completed, 3);
assert.equal(finalPoints.at(-1).total, 3);

let otherGameCalls = 0;
await terms.prepareGameTerms([row], references, "zh-CN", [], async name => { otherGameCalls++; return canonical.get(name); }, new AbortController().signal, undefined, "E:/games/another-game");
assert.equal(otherGameCalls, 3);
let otherTargetCalls = 0;
await terms.prepareGameTerms([row], references, "en", [], async name => { otherTargetCalls++; return new Map([[names[0], "Alice"], [names[1], "Fire Sword"], [names[2], "Ice Shield"]]).get(name); }, new AbortController().signal, undefined, scope);
assert.equal(otherTargetCalls, 3);

const custom = await terms.prepareGameTerms([row], references, "zh-CN", [{ src: names[0], dst: "指定译名" }], async () => { throw new Error("glossary and cache should suffice"); }, new AbortController().signal, undefined, scope);
assert.equal(custom.terms.get(names[0]), "指定译名");
const edited = structuredClone(references); edited[1].translation = "手工确认译名"; edited[1].translationTarget = "zh-CN";
const existing = await terms.prepareGameTerms([row], edited, "zh-CN", [], async () => { throw new Error("existing translation should suffice"); }, new AbortController().signal, undefined, scope);
assert.equal(existing.terms.get(names[1]), "手工确认译名");

const failedScope = "E:/games/failed-term";
const invalid = await terms.prepareGameTerms([row], references, "zh-CN", [], async name => name === names[1] ? "未翻訳のまま" : canonical.get(name), new AbortController().signal, undefined, failedScope);
assert.ok(invalid.issues.has(names[1]));
const retryCalls = [];
await terms.prepareGameTerms([row], references, "zh-CN", [], async name => { retryCalls.push(name); return canonical.get(name); }, new AbortController().signal, undefined, failedScope);
assert.deepEqual(retryCalls, [names[1]], "only failed terms are requested again");
const badFormat = await terms.prepareGameTerms([row], references, "zh-CN", [], async name => name === names[1] ? "『炎之剑" : canonical.get(name), new AbortController().signal, undefined, "E:/games/bad-format-term");
assert.ok(badFormat.issues.has(names[1]));

let uncachedCalls = 0;
for (let run = 0; run < 2; run++) await terms.prepareGameTerms([row], references, "zh-CN", [], async name => { uncachedCalls++; return canonical.get(name); }, new AbortController().signal);
assert.equal(uncachedCalls, 6, "benchmark callers without a project scope keep independent model runs");
const originalSet = localStorage.setItem;
localStorage.setItem = () => { throw new Error("quota exceeded"); };
await assert.rejects(terms.prepareGameTerms([row], references, "zh-CN", [], async name => canonical.get(name), new AbortController().signal, undefined, "E:/games/cannot-save"), /保存工程术语缓存失败/);
localStorage.setItem = originalSet;
console.log("PASS stable totals across repeated term pauses, cached progress, completed input reuse, game/target isolation, failed-only retries, visible persistence errors and partial output warnings");

const labels = ["MP", "TP", "MP★★★★★", "Cストリング"].map((source, index) =>
  ({ id: String(index), source, translation: "", error: "", selected: true, rpgTextKind: "item" }));
const requests = [];
const retried = await terms.prepareGameTerms(labels, labels, "zh-CN", [], async (name, context, instruction) => {
  assert.equal(name, "Cストリング");
  if (requests.length === 1) assert.match(instruction, /没有通行译名时，用中文意译或音译.*只输出一行译名/u);
  requests.push(context);
  return requests.length === 1 ? "C-string" : "C字裤";
}, new AbortController().signal);
assert.equal(requests.length, 2);
assert.match(requests[1], /未完整译为目标语言/);
assert.equal(retried.terms.get("Cストリング"), "C字裤");
assert.equal(retried.issues.size, 0);
for (const { source } of labels.slice(0, 3))
  assert.equal(await translateGameDisplayText(source, async () => assert.fail("stat label should remain literal"), "zh-CN", "auto", new Map(), false), source);
const breeze = { id: "state-breeze", source: "そよ風", translation: "微風", translationTarget: "zh-CN", error: "", selected: true, rpgTextKind: "skill" };
const breezeLine = { id: "line-breeze", source: "そよ風が花粉を防いでいる！\nなんとか花粉の影響を受けずに抜けられそうだ", translation: "", error: "", selected: true };
const reusedBreeze = await terms.prepareGameTerms([breezeLine], [breeze], "zh-CN", [], async () => assert.fail("reuse the existing term"), new AbortController().signal);
assert.equal(reusedBreeze.terms.get("そよ風"), "微风");
let breezeCalls = 0;
assert.equal(await translateGameDisplayText(breezeLine.source, async () => {
  breezeCalls++;
  return "微風正在阻擋花粉！\n看樣子可以避開花粉的影響。";
}, "zh-CN", "ja", reusedBreeze.terms, false, false, true, new Map()), "微风正在阻挡花粉！\n看样子可以避开花粉的影响。");
assert.equal(breezeCalls, 1, "a glyph variant in a reused term cannot trigger a false control-character retry");
assert.equal(await translateGameDisplayText("MP", async () => assert.fail(), "zh-CN", "auto", new Map([["MP", "魔力值"]])), "魔力值", "a confirmed glossary entry wins");

const failure = "模型返回的译名无效、括号引用不匹配或未完整译为目标语言";
const oldControlError = "完整括号或引用组重译未保留控制符标记，请更换模型或提示词；此条译文未保存";
assert.equal(batchFailureType(`确定译名「Cストリング」失败：${failure}`), "姓名或术语问题");
assert.equal(batchFailureType(oldControlError), "译文格式校验失败");
const rawRows = [
  { id: "119", label: "#119", detail: `确定译名「Cストリング」失败：${failure}`, kind: "text" },
  { id: "134", label: "#134", detail: `确定译名「MP」失败：${failure}`, kind: "text" },
  { id: "30", label: "#30", detail: oldControlError, kind: "text" },
  { id: "57", label: "#57", detail: oldControlError, kind: "text" },
  { id: "60", label: "#60", detail: `1 处场景译文失败：${oldControlError}`, kind: "text" },
  { id: "79", label: "#79", detail: `4 处场景译文失败：${oldControlError}`, kind: "text" },
  { id: "993", label: "#993", detail: "译文括号或引用类型、数量或嵌套与原文不一致：应为「{}『{}』」，当前为「【】{}『{}』」", kind: "text" },
  { id: "validation-1", label: "Map001.json", detail: "生成前校验未通过", kind: "resource", paths: ["Map001.json"],
    text: { source: "獲得：%1", translation: "获得道具" } },
];
const html = renderFailures(rawRows);
assert.match(html, /确定译名失败<\/span><span[^>]*aria-label="2 条">2<\/span>/u);
assert.match(html, /aria-label="确定译名失败".*详情 #119.*详情 #134/u);
assert.match(html, /<ul class="game-batch-index-list">.*详情 #30.*详情 #57/u);
assert.doesNotMatch(html, /game-failure-heading">确定译名「/u);
assert.match(html, /场景译文失败<\/span><span[^>]*aria-label="2 条">2<\/span>/u);
assert.match(html, /aria-label="场景译文失败".*1 处场景失败.*4 处场景失败/u);
assert.match(html, /aria-label="括号与引用结构错误".*详情 #993/u);
assert.match(html, /aria-label="生成前译文检查".*Map001\.json.*详情 Map001\.json/u);
assert.doesNotMatch(html, /Cストリング|完整括号或引用组重译|<mark>|獲得：%1|获得道具|生成前校验未通过/u);
for (const { port1, port2 } of rendererChannels) { port1.close(); port2.close(); }
console.log("PASS stable RPG abbreviations, corrective term requests, grouped term failures and compact numbered entries");
