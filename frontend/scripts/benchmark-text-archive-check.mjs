import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild";

const storage = new Map(), runs = [];
const reviewModels = [];
globalThis.window = globalThis;
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => storage.delete(key),
};
globalThis.profileForArchive = {
  "model-fixture": { apiUrl: "http://127.0.0.1:17001/v1/chat/completions", apiKey: "saved-body-key" },
  "review-fixture": { apiUrl: "http://[::1]:17002/v1/chat/completions", apiKey: "saved-review-key" },
  "remote-fixture": { apiUrl: "https://model.example.invalid/v1/chat/completions" },
};
globalThis.recordArchiveReviewModel = model => reviewModels.push(model);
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
  [/^(\.\/|\.\.\/)api$/, 'export const API_BASE="";export const api={getSettings:async()=>({}),listOllamaModels:async()=>["model-fixture"],translate:(text,init,options)=>globalThis.translateForArchive(text,options)};'],
  [/\/gameOllama$/, 'export const prepareGameOllamaModels=async()=>{};export const canDisableOllamaNameThinking=()=>false;export const translateGameWithOllama=text=>globalThis.translateForArchive(text);'],
  [/\/gameModelRequest$/, 'export const requestGameModelJson=(settings,model,prompt,signal,image,endpoint,report,execution)=>{globalThis.recordArchiveReviewModel(model);return globalThis.reviewForArchive(prompt,model,execution)};'],
  [/\/gameMosaicBenchmark$/, 'export const mosaicBenchmarkSteps={};export const mosaicBenchmarkScoreSummary=()=>"";export const archivedMosaicSamples=()=>{},captureMosaicBenchmark=()=>{},readEmbeddedBenchmarkImage=()=>{},runMosaicBenchmark=()=>{};'],
  [/\/gameMosaicRefine$/, 'export const clearMosaicReviews=()=>{};'],
  [/\/imageBenchmarkHistory$/, 'export const saveImageBenchmarkDetails=()=>{};export const readImageBenchmarkDetails=()=>({samples:[],results:{}});export const benchmarkImageInput=()=>{};'],
  [/\/gameImageBenchmark$/, 'export const imageBenchmarkSteps={};export const imageBenchmarkRows=()=>[],runGameImageSample=()=>{};'],
  [/\/jasnaRunHistory$/, 'export const latestJasnaRuns=()=>[];'],
  [/\/jasnaTaskImport$/, 'export const readJasnaSampleSelection=()=>{};export const resolveJasnaTaskSamples=()=>{};'],
  [/\/trainingDatasets$/, 'export const readDatasetCatalog=()=>[];'],
  [/\/gameMosaic$/, 'export const readMosaicSettings=()=>({});'],
  [/\/jasnaPresets$/, 'export const readJasnaPresetFile=()=>[];'],
  [/\/jasnaBenchmark$/, 'export const prepareJasnaBenchmarkInputs=()=>{},runJasnaBenchmark=()=>{};'],
  [/\/jasna$/, 'export const loadJasnaConfig=()=>{};'],
  [/\/appClose$/, 'export const registerAppCloseGuard=async()=>()=>{};'],
  [/\/benchmarkParameters$/, 'export const formatBenchmarkParameters=()=>[];'],
  [/\/gameBenchmarkWindow$/, 'export const readProjectBenchmarkInput=()=>undefined;'],
  [/\/gameImageScreening$/, 'export const clearGameImageRefinement=()=>{};'],
  [/\/gameMosaicCandidateInputs$/, 'export const validateMosaicLocalModels=()=>{};'],
  [/\/gameMosaicScreening$/, 'export const normalizeMosaicScreening=()=>({});'],
  [/\/gameTextScreening$/, 'export const screenGameText=()=>{};'],
  [/\/gamePrompts$/, 'export const gameTaskPrompt=()=>"";'],
  [/\/unityTranslation$/, 'export const buildUnityTranslateOptions=(settings,provider,source,target,model)=>({model});export const localTextRequestGroup=()=>undefined;export const prepareUnityTranslationRequest=text=>text;export const gameLocalModelConnection=model=>globalThis.profileForArchive[model];'],
  [/\/components\/AppNotice$/, 'export const showAppNotice=()=>{};'],
  [/\/gameModelPerformance$/, `
    const values=new Map(), history=[];
    const key=(scope,step)=>JSON.stringify([scope,step]);
    export const beginGameStep=(scope,step,benchmark)=>values.set(key(scope,step),{scope,step,taskId:crypto.randomUUID(),benchmark,models:{},elapsedMs:1});
    export const stepPerformance=(scope,step)=>values.get(key(scope,step))??{models:{},elapsedMs:0};
    export const clearGamePerformance=(scope,steps)=>steps.forEach(step=>values.delete(key(scope,step)));
    export const completeGameStep=(scope,step)=>history.push(structuredClone(stepPerformance(scope,step)));
    export const archivePausedGameStep=completeGameStep, finishGameStep=()=>{}, flushGamePerformanceArchive=()=>{}, gameDuration=String;
    export const rememberBenchmarkExecution=()=>{}, pendingGameBenchmarkArchives=()=>history, modelServiceTimingLines=()=>[];
    export const measureGameWork=(scope,key,fn)=>fn(), measureGameAsync=measureGameWork, startGameTiming=()=>()=>{};
  `],
]);
const binary = await build({
  stdin: { resolveDir: fileURLToPath(new URL("../src/", import.meta.url)), loader: "ts", contents: `
    export { readGameBenchmarkHistory, runGameTextBenchmarks } from "./gameTextBenchmark";
    export { benchmarkTextSamples, createBenchmarkTextArchive } from "./benchmark/benchmarkTextArchive";
    export { createBenchmarkQueueApi } from "./benchmark/benchmarkQueueApi";
    export { benchmarkRunner } from "./benchmark/benchmarkRunner";
    export { validateLocalModels } from "./benchmark/benchmarkQueueIpc";
    export { controlBenchmarkQueue } from "./benchmark/benchmarkQueueControl";
    export { saveLocalModelProfiles } from "./modelPresets";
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
await run(rows.slice(0,2), queueId);
const runId = runs[0].performance.taskId;
const api = lib.createBenchmarkQueueApi({ history: async () => runs, storage: localStorage });
const results = (taskId, args = {}) => api({ version: 1, requestId: id(), operation: "results", taskId, ...args });
const completedRun = (await results(queueId)).data.runs[0];
assert.equal(completedRun.textDetails, true);
assert.equal(completedRun.delivered, 2);
assert.equal(completedRun.completionRate, 1);
const first = (await results(queueId, { runId, limit: 1 })).data;
assert.equal(first.kind, "text");
assert.equal(first.total, 2);
assert.equal(first.nextOffset, 1);
const [one] = first.items;
const last = (await results(queueId, { runId, offset: first.nextOffset, limit: 2 })).data;
assert.equal(last.nextOffset, undefined);
const [two] = last.items;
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
const blockedQueue = id();
await run(rows,blockedQueue);
const blockedRun = (await results(blockedQueue)).data.runs[0];
assert.equal(blockedRun.delivered,2);
assert.equal(blockedRun.completionRate,2/3);
const [blocked,,three] = (await results(blockedQueue,{runId:blockedRun.runId})).data.items;
assert.equal(blocked.finalTranslation,"我不会去。");
assert.ok(blocked.variants[0].attempts.some(attempt=>attempt.stage === "review"));
assert.ok(three.variants[0].attempts.every(attempt=>attempt.stage !== "review"));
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
// More distinct inputs than can enter the first batch, so some remain unstarted.
const pauseRows = Array.from({length:32}, (_,i) => entry(String(i), `今すぐ行きます。${i}`));
await assert.rejects(run(pauseRows, pausedQueue, pause.signal, [{ ...config, semanticReview: false }]), /fixture pause/);
const pausedRun = runs.at(-1);
assert.equal(pausedRun.status, "已暂停");
const paused = (await results(pausedQueue, { runId: pausedRun.performance.taskId, limit:100 })).data.items;
assert.equal(pausedRun.performance.benchmark.delivered, 0);
assert.ok(paused.some(row => row.status === "cancelled"));
assert.ok(paused.some(row => row.status === "pending"));

// The real plan parser, local-model validator, worker and results API share this queue.
globalThis.translateForArchive = translate;
lib.saveLocalModelProfiles(globalThis.profileForArchive);
const { models: _models, ...current } = config;
const { benchmarkRunner: runner } = lib;
const queueInput = { scope: "queue-fixture", current: { ...current, modelIds: {}, semanticReview: true, reviewModel: "remote-fixture" },
  models: [...Object.keys(globalThis.profileForArchive), "missing-profile-fixture"], getWorkload: () => ({ entries: [], selected: [] }),
  onMessage() {} };
const queueApi = lib.createBenchmarkQueueApi({ runner, getInput: () => queueInput, validateModels: lib.validateLocalModels,
  control: lib.controlBenchmarkQueue, history: lib.readGameBenchmarkHistory, storage: localStorage });
const request = (operation, args = {}) => queueApi({ version: 1, requestId: id(), operation, ...args });
assert.equal((await request("capabilities")).data.textPlan.reviewSamples, true);
assert.equal((await request("capabilities")).data.textPlan.localApiUrl, true);
const fixturePlan = (...tasks) => ({ kind: "llmchat-text-test-plan", version: 1, step: "translate", samples: [rows[0].source], tasks });
const throughput = { name: "吞吐", model: model.id, ollama: true };
const quality = { name: "质量", model: model.id, semanticReview: true, reviewModel: "review-fixture" };
const validate = (task, step = "translate") => request("validate", { plan: JSON.stringify({ ...fixturePlan(task), step }) });
assert.equal((await validate(throughput)).ok, true);
assert.equal((await validate({ ...quality, semanticReview: undefined })).ok, true);
for (const [task, step, error] of [
  [{ ...quality, reviewModel: "unknown" }, "translate", /复核模型不可用/],
  [{ ...quality, reviewModel: "file:///tmp/review.json" }, "translate", /复核模型不可用/],
  [{ ...quality, reviewModel: { apiUrl: "http://127.0.0.1" } }, "translate", /模型名称/],
  [{ ...quality, reviewModel: undefined }, "translate", /明确指定 reviewModel/],
  [{ ...quality, semanticReview: false }, "translate", /关闭语义复核/],
  [{ ...quality, semanticReview: "true" }, "translate", /布尔值/],
  [{ ...quality, ollama: true }, "translate", /直接 Ollama/],
  [quality, "screen", /文本筛选/],
]) {
  const response = await validate(task, step);
  assert.equal(response.error?.code, "INVALID_PLAN");
  assert.match(response.error.message, error);
}
assert.equal((await validate({ ...quality, reviewModel: "remote-fixture" })).error.code, "LOCAL_MODEL_REQUIRED");
assert.equal((await validate({ ...quality, reviewModel: "missing-profile-fixture" })).error.code, "MODEL_UNAVAILABLE");

reviewModels.length = 0;
const imported = await request("import", { plan: JSON.stringify(fixturePlan(throughput, quality)) });
assert.equal(imported.ok, true, imported.error?.message);
const [throughputId, qualityId] = imported.data.taskIds;
assert.equal(runner.requestFor(throughputId).configs[0].semanticReview, false);
assert.equal(runner.requestFor(throughputId).configs[0].reviewModel, undefined);
assert.equal(runner.requestFor(qualityId).configs[0].reviewModel, "review-fixture");
assert.equal((await request("start-all")).ok, true);
const expires = Date.now() + 2_000;
while (runner.snapshot().running && Date.now() < expires) await delay(5);
assert.equal(runner.snapshot().running, false);
assert.deepEqual(reviewModels, ["review-fixture", "review-fixture"]);

async function archivedSample(taskId) {
  const summary = await request("results", { taskId });
  assert.equal(summary.ok, true, summary.error?.message);
  const [archived] = summary.data.runs;
  assert.equal(archived.textDetails, true);
  const detail = await request("results", { taskId, runId: archived.runId, offset: 0, limit: 1 });
  assert.equal(detail.ok, true, detail.error?.message);
  assert.doesNotMatch(JSON.stringify(detail.data), /saved-(?:review|body)-key|1700[12]/);
  return detail.data.items[0];
}
const throughputSample = await archivedSample(throughputId);
const qualitySample = await archivedSample(qualityId);
assert.equal(throughputSample.id, qualitySample.id);
assert.equal(throughputSample.finalTranslation, "我会去。");
assert.ok(throughputSample.variants[0].attempts.every(row => row.stage === "body"));
assert.equal(qualitySample.finalTranslation, "我不会去。");
const semanticAttempts = qualitySample.variants[0].attempts.filter(row => row.stage === "review");
assert.deepEqual(semanticAttempts.map(row => row.reviewKind), ["proposal", "comparison"]);
assert.ok(semanticAttempts.every(row => row.model === "review-fixture"));
assert.equal(semanticAttempts[1].candidate, qualitySample.finalTranslation);

console.log("正文归档与配置单队列通过：显式本机复核、提议和裁决、旧吞吐计划、稳定 ID、暂停、分页及旧档。");

const initialReviews = Array.from({ length: 7 }, (_, index) => ({
  source: `この道は利用できない。${index}`, translation: `这条路可以通行。${index}`,
  context: [{ source: "前文：旅人正打算进入森林。" }],
}));
initialReviews.push({ source: "長い道は利用できない。" + "森の奥へ進んだ。".repeat(900), translation: "这条很长的路可以通行。" });
initialReviews.push({ source: "保存しますか？", translation: "要保存吗？" });
const reviewOnlyPlan = (tasks, samples = initialReviews) => ({ kind: "llmchat-text-test-plan", version: 1, reviewSamples: samples, tasks });
const overrideTask = { name: "固定初译", model: model.id, localApiUrl: "http://localhost:19101/v1", lanes: 1 };
const validatePlan = plan => request("validate", { plan: JSON.stringify(plan) });
assert.equal((await validatePlan(reviewOnlyPlan([overrideTask]))).ok, true);
for (const changed of [
  { ...overrideTask, lanes: 2 }, { ...overrideTask, ollama: true }, { ...overrideTask, semanticReview: false },
  { ...overrideTask, model: "unknown-fixture" }, { ...overrideTask, localApiUrl: "https://localhost:19101" },
  { ...overrideTask, localApiUrl: "http://192.168.1.1:19101" }, { ...overrideTask, localApiUrl: "http://127.1:19101" },
  { ...overrideTask, localApiUrl: "http://user:password@localhost:19101" },
  { ...overrideTask, localApiUrl: "http://localhost:19101/v1?x=1" },
  { ...overrideTask, localApiUrl: "http://localhost:19101/#part" }, { ...overrideTask, localApiUrl: "http://localhost:19101/api/chat" },
]) assert.equal((await validatePlan(reviewOnlyPlan([changed]))).error?.code, "INVALID_PLAN", JSON.stringify(changed));
for (const samples of [[], [{ source: "原文", translation: "" }], [{ source: "原文", translation: "初译", context: [{source:""}] }]])
  assert.equal((await validatePlan(reviewOnlyPlan([overrideTask], samples))).error?.code, "INVALID_PLAN");
assert.equal((await validatePlan({ ...reviewOnlyPlan([overrideTask]), samples: ["原文"] })).error?.code, "INVALID_PLAN");
assert.equal((await validatePlan({ ...reviewOnlyPlan([overrideTask]), step: "screen" })).error?.code, "INVALID_PLAN");
const profileSnapshot = JSON.stringify(globalThis.profileForArchive);
const calls = [];
let activeReviews = 0, maxActiveReviews = 0;
globalThis.translateForArchive = () => { throw Error("fixed initial reviews must not generate body translations"); };
globalThis.reviewForArchive = async (prompt, model, execution) => {
  activeReviews++; maxActiveReviews = Math.max(maxActiveReviews, activeReviews);
  try {
    await delay(2);
    const data = JSON.parse(prompt.split("\n").at(-1));
    calls.push({ model, prompt, execution, count: data.entries.length });
    return data.entries.map(row => ({ id: row.id, verdict: "keep", reason: "合成队列判定" }));
  } finally { activeReviews--; }
};
const importedReviews = await request("import", { plan: JSON.stringify(reviewOnlyPlan([
  overrideTask, { ...overrideTask, name: "另一服务", model: "review-fixture", localApiUrl: "http://127.0.0.1:19102" },
])) });
assert.equal(importedReviews.ok, true, importedReviews.error?.message);
const [firstReviewId, secondReviewId] = importedReviews.data.taskIds;
assert.equal(runner.requestFor(firstReviewId).configs[0].localApiUrl, "http://127.0.0.1:19101/v1/chat/completions");
assert.equal(runner.requestFor(firstReviewId).configs[0].reviewModel, model.id);
assert.equal((await request("start-all")).ok, true);
const reviewDeadline = Date.now() + 3_000;
while (runner.snapshot().running && Date.now() < reviewDeadline) await delay(5);
assert.equal(runner.snapshot().running, false);
assert.equal(maxActiveReviews, 1);
const firstCalls = calls.filter(row => row.model === model.id), secondCalls = calls.filter(row => row.model === "review-fixture");
assert.deepEqual(firstCalls.map(row => row.prompt), secondCalls.map(row => row.prompt));
assert.deepEqual(firstCalls.map(row => row.count), [4, 3, 1]);
assert.ok(firstCalls.every(row => row.execution.localApiUrl === "http://127.0.0.1:19101/v1/chat/completions"));
assert.ok(secondCalls.every(row => row.execution.localApiUrl === "http://127.0.0.1:19102/v1/chat/completions"));
const firstSummary = (await request("results", { taskId: firstReviewId })).data.runs[0];
assert.equal(firstSummary.reviewOnly, true);
assert.equal(firstSummary.textTiming.bodyMs, 0);
const reviewedDetails = (await request("results", { taskId: firstReviewId, runId: firstSummary.runId, limit: 100 })).data.items;
assert.equal(reviewedDetails.length, initialReviews.length);
for (const [index, detail] of reviewedDetails.entries()) {
  assert.equal(detail.initialTranslation, initialReviews[index].translation);
  assert.ok(detail.variants[0].attempts.every(attempt => attempt.stage === "review"));
}
assert.equal(reviewedDetails.at(-1).variants[0].attempts.length, 0, "clean initial translations follow the existing risk filter");
assert.equal(reviewedDetails[0].context[0].translation, "");
assert.equal(JSON.stringify(globalThis.profileForArchive), profileSnapshot);
let bodyOverride;
globalThis.translateForArchive = (_text, options) => {
  bodyOverride = options;
  return { ok: true, translation: "请保存。" };
};
const bodyPlan = { kind: "llmchat-text-test-plan", version: 1, samples: ["保存してください。"],
  tasks: [{ name: "正文地址覆盖", model: model.id, lanes: 2, localApiUrl: "http://localhost:19103" }] };
const bodyImported = await request("import", { plan: JSON.stringify(bodyPlan) });
assert.equal(bodyImported.ok, true, bodyImported.error?.message);
assert.equal(runner.requestFor(bodyImported.data.taskIds[0]).localIpcOnly, true);
assert.equal((await request("start-all")).ok, true);
const bodyDeadline = Date.now() + 2_000;
while (runner.snapshot().running && Date.now() < bodyDeadline) await delay(5);
assert.equal(bodyOverride.apiUrl, "http://127.0.0.1:19103/v1/chat/completions");
assert.equal(bodyOverride.apiKey, "");
assert.equal(bodyOverride.ollamaNative, false);
assert.equal(bodyOverride.llmConcurrency, 2);
const pauseReview = new AbortController(), pausedReviewQueue = id();
globalThis.reviewForArchive = async () => { pauseReview.abort(new Error("pause fixed review")); throw pauseReview.signal.reason; };
const reviewEntries = initialReviews.map((row, index) => entry(String(index), row.source));
await assert.rejects(lib.runGameTextBenchmarks([{ ...config, semanticReview: true, reviewModel: model.id }], 1,
  { entries: reviewEntries, selectedIds: new Set(reviewEntries.map(row => row.id)), fixedTextSamples: true,
    reviewInputs: new Map(reviewEntries.map((row, index) => [row.id, { ...initialReviews[index], context: [] }])) },
  "review-paused-fixture", pausedReviewQueue, pauseReview.signal, () => {}, () => {}, () => {}, value => runs.push(value)), /pause fixed review/);
const pausedReviewRun = runs.at(-1);
const pausedReviewRows = (await results(pausedReviewQueue, { runId: pausedReviewRun.performance.taskId })).data.items;
assert.ok(pausedReviewRows.some(row => row.status === "cancelled"));
assert.ok(pausedReviewRows.some(row => row.status === "pending"));
console.log("PASS fixed initial reviews, identical serial risk batches, task-only loopback endpoints, raw initial/context archives and cancellation");
