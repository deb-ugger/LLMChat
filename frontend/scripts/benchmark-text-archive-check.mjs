import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const storage = new Map(), runs = [];
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
};
const translate = text => {
  if (text.includes("壊れ")) return { ok: false, error: "连接失败 api_key=fixture-secret" };
  if (text.includes("きます") && !globalThis.archiveRetried) {
    globalThis.archiveRetried = true;
    return { ok: false, error: "token repeat limit reached" };
  }
  if (text.includes("きます")) return { ok: true, translation: "我会去。" };
  return { ok: true, translation: "好。" };
};
globalThis.translateForArchive = translate;
globalThis.reviewForArchive = async prompt => {
  const data = JSON.parse(prompt.split("\n").at(-1));
  return data.entries.map(row => ({
    id: row.id, verdict: "revise", reason: "补回否定",
    translation: row.candidates?.find(candidate => candidate.translation === "我不会去。")?.label ?? "我不会去。",
  }));
};
const modules = new Map([
  [/^@tauri-apps\/api\/core$/, 'export const isTauri=()=>false;export const invoke=()=>{throw Error("Unexpected Tauri invoke")};export class Channel{}'],
  [/^\.\/api$/, 'export const API_BASE="";export const api={getSettings:async()=>({})};'],
  [/\/gameOllama$/, 'export const prepareGameOllamaModels=async()=>{};export const canDisableOllamaNameThinking=()=>false;export const translateGameWithOllama=text=>globalThis.translateForArchive(text);'],
  [/\/gameModelRequest$/, 'export const requestGameModelJson=(settings,model,prompt)=>globalThis.reviewForArchive(prompt);'],
  [/\/gameMosaicBenchmark$/, 'export const mosaicBenchmarkSteps={};export const mosaicBenchmarkScoreSummary=()=>"";'],
  [/\/gameMosaicRefine$/, 'export const clearMosaicReviews=()=>{};'],
  [/\/imageBenchmarkHistory$/, 'export const saveImageBenchmarkDetails=()=>{};export const readImageBenchmarkDetails=()=>({samples:[],results:{}});'],
  [/\/gameImageBenchmark$/, 'export const imageBenchmarkSteps={};'],
  [/\/jasnaRunHistory$/, 'export const latestJasnaRuns=()=>[];'],
  [/\/jasnaTaskImport$/, 'export const readJasnaSampleSelection=()=>{};export const resolveJasnaTaskSamples=()=>{};'],
  [/\/trainingDatasets$/, 'export const readDatasetCatalog=()=>[];'],
  [/\/gameMosaic$/, 'export const readMosaicSettings=()=>({});'],
  [/\/benchmarkTaskPlan$/, 'export const readTextTaskPlan=()=>{};export const readJasnaTaskConfigs=()=>{};export const readMosaicTaskPlan=()=>{};'],
  [/\/gameTextScreening$/, 'export const screenGameText=()=>{};'],
  [/\/gamePrompts$/, 'export const gameTaskPrompt=()=>"";'],
  [/\/unityTranslation$/, 'export const buildUnityTranslateOptions=(settings,provider,source,target,model)=>({model});export const localTextRequestGroup=()=>undefined;export const prepareUnityTranslationRequest=text=>text;'],
  [/\/components\/AppNotice$/, 'export const showAppNotice=()=>{};'],
  [/\/gameModelPerformance$/, `
    let value;
    export const beginGameStep=(scope,step,benchmark)=>{value={taskId:crypto.randomUUID(),benchmark,models:{},elapsedMs:1}};
    export const stepPerformance=()=>value??{models:{}};
    export const clearGamePerformance=()=>{value=undefined};
    export const completeGameStep=()=>{}, archivePausedGameStep=()=>{}, finishGameStep=()=>{}, flushGamePerformanceArchive=()=>{};
    export const rememberBenchmarkExecution=()=>{}, pendingGameBenchmarkArchives=()=>[], modelServiceTimingLines=()=>[];
    export const measureGameWork=(scope,key,fn)=>fn(), measureGameAsync=measureGameWork, startGameTiming=()=>()=>{};
  `],
]);
const binary = await build({
  stdin: { resolveDir: fileURLToPath(new URL("../src/", import.meta.url)), loader: "ts", contents: `
    export { runGameTextBenchmarks } from "./gameTextBenchmark";
    export { benchmarkTextSamples, createBenchmarkTextArchive } from "./benchmark/benchmarkTextArchive";
    export { createBenchmarkQueueApi } from "./benchmark/benchmarkQueueApi";
    export { createUnityEnginePool } from "./unityEnginePool";
  ` },
  write: false, bundle: true, format: "esm", platform: "node",
  plugins: [{ name: "isolated-text-archive", setup(builder) {
    builder.onResolve({ filter: /.*/ }, ({ path }) => {
      const mock = [...modules.keys()].find(pattern => pattern.test(path));
      if (mock) return { path: String(mock), namespace: "archive-mock" };
    });
    builder.onLoad({ filter: /.*/, namespace: "archive-mock" }, ({ path }) => ({
      loader: "ts", contents: [...modules].find(([pattern]) => String(pattern) === path)[1],
    }));
  } }],
});
const lib = await import("data:text/javascript;base64," + Buffer.from(binary.outputFiles[0].text).toString("base64"));
const id = () => crypto.randomUUID();
const entry = (id, source) => ({ id, source, selected: true, file: "data.json", container: "", objectId: "", locator: id, kind: "text", translation: "", error: "" });
const model = { id: "model-fixture", lanes: 1 };
const config = { id: "cfg", label: "fixture", source: "ja", target: "zh-CN", wrap: "keep", prompts: {},
  includeContext: false, skipTarget: false, models: { text: model, dialogue: model, names: model } };
const queueId = id();
const rows = [entry("1", "今すぐ行きますが、利用できないのです。"), entry("2", "今すぐ行きますが、利用できないのです。"),
  entry("3", "壊れたのです。")];
const selectedIds = new Set(rows.map(row => row.id));
async function run(entries, taskId, signal = new AbortController().signal, configs = [config]) {
  await lib.runGameTextBenchmarks(configs, 1, { entries, selectedIds: new Set(entries.map(row => row.id)), fixedTextSamples: true },
    "archive-fixture", taskId, signal, () => {}, () => {}, () => {}, result => runs.push(result));
}
await run(rows, queueId);
const runId = runs[0].performance.taskId;
const api = lib.createBenchmarkQueueApi({ history: async () => runs, storage: localStorage });
const results = (taskId, args = {}) => api({ version: 1, requestId: id(), operation: "results", taskId, ...args });
assert.equal((await results(queueId)).data.runs[0].textDetails, true);
const first = (await results(queueId, { runId, limit: 1 })).data;
assert.equal(first.kind, "text");
assert.equal(first.total, 3);
assert.equal(first.nextOffset, 1);
const [one] = first.items;
const last = (await results(queueId, { runId, offset: first.nextOffset, limit: 2 })).data;
assert.equal(last.nextOffset, undefined);
const [two, three] = last.items;
assert.equal(one.source, rows[0].source);
assert.notEqual(one.id, two.id);
assert.equal(one.finalTranslation, "我不会去。", JSON.stringify(one.variants[0].attempts));
assert.deepEqual(one.variants[0].attempts.slice(0, 3).map(attempt => attempt.stage), ["body", "body", "review"]);
assert.match(one.variants[0].attempts[0].error, /repeat limit/);
assert.match(one.variants[0].attempts[1].retryReason, /重复/);
assert.equal(one.variants[0].attempts[1].candidate, "我会去。");
assert.ok(one.variants[0].bodyMs >= 0 && one.variants[0].attempts.every(attempt => attempt.requestMs >= 0));
const comparison = one.variants[0].attempts.find(attempt => attempt.reviewKind === "comparison");
if (comparison) {
  assert.deepEqual(comparison.candidateOptions, ["我会去。", "我不会去。"]);
  assert.equal(comparison.chosenLabel, "B");
  assert.equal(comparison.candidate, "我不会去。");
}
assert.equal(two.variants[0].sharedBodyWith, one.variants[0].id);
assert.equal(two.variants[0].reused, true);
assert.ok(two.variants[0].attempts.every(attempt => attempt.stage !== "body"));
assert.equal(three.status, "failed");
assert.equal(three.error, "连接失败 api_key=[redacted]");

const reindexed = [...rows].reverse().map((row, i) => ({ ...row, id: String(i + 20) }));
const identities = await lib.benchmarkTextSamples(rows, selectedIds, true);
const reordered = await lib.benchmarkTextSamples(reindexed, new Set(reindexed.map(row => row.id)), true);
assert.deepEqual(identities.map(row => row.id).sort(), reordered.map(row => row.id).sort());
const scenes = lib.createBenchmarkTextArchive(identities.slice(0, 1));
const parent = rows[0];
const page = index => ({ file: "map.json", event: 3, page: 0, commands: [index], lines: [parent.source] });
const sceneRow = index => ({ ...parent, id: `1@${index}:0`, dialoguePosition: { page: index, line: 0 }, translation: "场景译文" + index });
scenes.attach([parent], [sceneRow(0), sceneRow(1)], [page(6), page(9)]);
const [sceneSample] = scenes.results(false);
assert.deepEqual(sceneSample.variants.map(value => value.scene.command), [6, 9]);
assert.notEqual(sceneSample.variants[0].id, sceneSample.variants[1].id);
assert.equal(sceneSample.finalTranslation, "场景译文0");

const pool = lib.createUnityEnginePool([{ id: "bing", enabled: true }, { id: "google", enabled: true }],
  new AbortController().signal, async provider => {
    if (provider === "bing") throw new Error("fixture provider failure");
    return "替代译文";
  });
const providerCalls = [];
try {
  assert.equal(await pool.translate("試し", undefined, (provider, ms, candidate, error) => providerCalls.push({ provider, ms, candidate, error })),
    "替代译文");
} finally {
  pool.dispose();
}
assert.deepEqual(providerCalls.map(row => row.provider), ["bing", "google"]);
assert.match(providerCalls[0].error.message, /fixture provider failure/);
assert.equal(providerCalls[1].candidate, "替代译文");
assert.ok(providerCalls.every(row => row.ms >= 0));

const reviewArchive = lib.createBenchmarkTextArchive(identities.slice(0, 1));
const reviewEntry = { ...parent, translation: "原译文" };
const reviewItem = { id: 0, entry: reviewEntry, issues: [{ code: "negative", detail: "漏了否定" }] };
reviewArchive.attach([reviewEntry], [reviewEntry]);
const reviewSignal = new AbortController().signal;
await assert.rejects(reviewArchive.review([reviewItem], "review", async () => { throw new Error("模型未返回有效 JSON"); }, reviewSignal));
await reviewArchive.review([{ ...reviewItem, repair: { code: "invalid", detail: "模型未返回有效 JSON" } }], "review",
  async () => [{ id: 0, verdict: "revise", translation: "修订译文", reason: "补回否定" }], reviewSignal);
await reviewArchive.review([{ ...reviewItem, candidates: ["修订译文", "原译文"] }], "review",
  async () => [{ id: 0, verdict: "revise", translation: "A", reason: "修订表达更准确" }], reviewSignal);
const reviewAttempts = reviewArchive.results(false)[0].variants[0].attempts;
assert.equal(reviewAttempts[1].retryReason, reviewAttempts[0].error);
assert.equal(reviewAttempts[2].reviewKind, "comparison");
assert.equal(reviewAttempts[2].candidate, "修订译文");
assert.equal(reviewAttempts[2].chosenLabel, "A");
assert.equal(reviewAttempts[2].retryReason, undefined);

const legacyId = id(), legacyRun = id();
runs.push({ ...runs[0], performance: { taskId: legacyRun, benchmark: { queueId: legacyId }, models: {}, elapsedMs: 1 } });
assert.equal((await results(legacyId)).data.runs[0].textDetails, false);
assert.equal((await results(legacyId, { runId: legacyRun })).error.code, "RESULT_NOT_ARCHIVED");
assert.equal((await results(legacyId, { runId })).error.code, "RESULT_NOT_ARCHIVED");
assert.equal((await results(queueId, { runId, limit: 101 })).error.code, "INVALID_PAGE");

const pause = new AbortController(), pausedQueue = id();
globalThis.translateForArchive = () => {
  pause.abort(new Error("fixture pause"));
  throw pause.signal.reason;
};
await assert.rejects(run(rows, pausedQueue, pause.signal, [{ ...config, semanticReview: false }]), /fixture pause/);
const pausedRun = runs.at(-1);
assert.equal(pausedRun.status, "已暂停");
const paused = (await results(pausedQueue, { runId: pausedRun.performance.taskId })).data.items;
assert.ok(paused.some(row => row.status === "cancelled"));
assert.ok(paused.some(row => row.status === "pending"));

console.log("正文归档通过：稳定 ID、场景、重试与复核、复用、失败脱敏、暂停、分页和旧档。");
