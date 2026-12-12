import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { transformSync } from "esbuild";

const sourcePath = "frontend/src/textTranslationBatch.ts";
const source = new URL("../../" + sourcePath, import.meta.url);
const load = text => {
  const module = { exports: {} };
  new Function("module", "exports", transformSync(text, { loader: "ts", format: "cjs" }).code)(module, module.exports);
  return module.exports;
};
const current = load(readFileSync(source, "utf8"));
const baselineRef = process.argv[2];
const baseline = baselineRef ? load(execFileSync("git", ["show", baselineRef + ":" + sourcePath], {
  cwd: fileURLToPath(new URL("../../", import.meta.url)), encoding: "utf8",
})) : undefined;

const input = index => ({ id: String(index).padStart(3, "0"), text: "源行 {name}\n⟦LC01⟧", prompt: "preserve tokens", context: [] });
const expected = item => item.text.replace("源行", "译行") + " " + item.id;
const rows = items => items.map(item => ({ id: item.id, translation: expected(item) }));
const result = (items, completionTokens) => ({ translation: JSON.stringify(rows(items)), completionTokens });
const options = (outputTokens = 0) => ({ inputTokens: 2400, outputTokens, concurrency: 1, signal: new AbortController().signal });
const truncated = () => Object.assign(Error("fixture output limit"), {
  code: "LLM_OUTPUT_TRUNCATED", response: { completionTokens: 120 },
});

async function measure(engine, scenario, legacy = false) {
  const config = options();
  const sizes = [], requested = new Map();
  let formatFailures = 0, missingResponses = 0, truncations = 0;
  const request = async items => {
    sizes.push(items.length);
    items.forEach(item => requested.set(item.id, (requested.get(item.id) || 0) + 1));
    let response = result(items);
    if (items.length > 4 && scenario === "malformed") {
      formatFailures++;
      response = { translation: "{unfinished" };
    }
    if (items.length > 4 && scenario === "missing") {
      missingResponses++;
      response = result(items.slice(0, 4));
    }
    if (items.length > 4 && scenario === "truncated") {
      truncations++;
      throw truncated();
    }
    return legacy ? engine.decodeTextBatch(response.translation, items.map(item => item.id)) : response;
  };
  const translate = legacy ? engine.createTextBatchClient(request, config.inputTokens, config.concurrency, config.signal) :
    engine.createTextBatchClient(request, config);
  const items = Array.from({ length: 32 }, (_, index) => input(index));
  const attempts = await Promise.allSettled(items.map(item => translate(item)));
  const success = attempts.filter((row, index) => {
    if (row.status === "rejected") return false;
    assert.equal(row.value, expected(items[index]), "preserve the exact translation, placeholder, newline, and row ID");
    return true;
  }).length;
  if (scenario === "missing") {
    for (const item of items.slice(0, 4)) assert.equal(requested.get(item.id), 1, "keep the valid rows");
  }
  return { requests: sizes.length, formatFailures, missingResponses, truncations, success, sizes };
}

for (const scenario of ["healthy", "malformed", "missing", "truncated"]) {
  const after = await measure(current, scenario);
  assert.equal(after.success, 32);
  assert.equal(after.sizes[0], 8, "a new configuration starts with its own budget");
  if (scenario === "healthy") assert.deepEqual(after.sizes, [8, 8, 8, 8]);
  if (scenario === "malformed") assert.equal(after.formatFailures, 1);
  if (scenario === "missing") assert.equal(after.missingResponses, 1);
  if (scenario === "truncated") assert.equal(after.truncations, 1);
  const before = baseline && await measure(baseline, scenario, true);
  if (before && ["malformed", "missing"].includes(scenario)) {
    assert.ok(after.requests < before.requests);
    assert.equal(after.success, before.success);
  }
  const summary = ({ requests, formatFailures, missingResponses, truncations, success }) =>
    ({ requests, formatFailures, missingResponses, truncations, success });
  console.log(scenario, before ? JSON.stringify({ before: summary(before), after: summary(after) }) : JSON.stringify(summary(after)));
}

const measuredSizes = [];
const translateWithMeasuredOutput = current.createTextBatchClient(async items => {
  measuredSizes.push(items.length);
  return result(items, 46 * items.length);
}, options(400));
await Promise.all(Array.from({ length: 16 }, (_, index) => translateWithMeasuredOutput(input(index))));
assert.deepEqual(measuredSizes, [8, 7, 1], "actual generation tokens tighten subsequent output estimates");

const probes = [];
const recoverCapacity = current.createTextBatchClient(async items => {
  probes.push(items.length);
  return probes.length === 1 ? { translation: "{unfinished" } : result(items);
}, options());
await Promise.all(Array.from({ length: 48 }, (_, index) => recoverCapacity(input(index))));
assert.deepEqual(probes.slice(0, 3), [8, 4, 4]);
assert.deepEqual(probes.slice(3, 11), Array(8).fill(4));
assert.equal(probes[11], 5, "restore capacity gradually after successful primary batches");

const project = new AbortController();
const individual = new AbortController();
const queued = new AbortController();
let activeSignal, resolveActive;
const requestSizes = [];
const translate = current.createTextBatchClient((items, signal) => {
  requestSizes.push(items.map(item => item.id));
  activeSignal = signal;
  return new Promise((resolve, reject) => {
    resolveActive = () => resolve(result(items));
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}, { ...options(), signal: project.signal });
const rejected = assert.rejects(translate(input(0), individual.signal), { name: "AbortError" });
const unaffected = translate(input(1));
await setImmediate();
const neverStarted = assert.rejects(translate(input(2), queued.signal), { name: "AbortError" });
queued.abort();
individual.abort();
assert.equal(activeSignal.aborted, false);
resolveActive();
await Promise.all([rejected, neverStarted]);
assert.equal(await unaffected, expected(input(1)));
const stopped = assert.rejects(translate(input(3)), { name: "AbortError" });
await setImmediate();
project.abort();
assert.equal(activeSignal.aborted, true);
await stopped;
assert.deepEqual(requestSizes, [["000", "001"], ["003"]]);

const singleCalls = [];
const partialFailure = current.createTextBatchClient(async items => {
  singleCalls.push(items.map(item => item.id));
  return result(items.filter(item => item.id !== "006"));
}, options());
const bad = assert.rejects(partialFailure(input(6)), /缺少有效条目/);
assert.equal(await partialFailure(input(7)), expected(input(7)));
await bad;
assert.deepEqual(singleCalls, [["006", "007"], ["006"]]);

for (const model of ["Hy-MT2-7B", "Sakura-14B", "GalTransl", "hy-mt:latest"])
  assert.equal(current.usesPlainTextTranslation(model), true);
assert.equal(current.usesPlainTextTranslation("qwen3.5:9b"), false);
console.log("PASS output feedback, exact translations, partial failure, item cancellation, and specialized models");

const fresh = { src: "源行 {name}", dst: "", status: "pending" };
const other = { ...fresh, src: "源行 {other}" };
const duplicates = [fresh, fresh, other, other];
let requests = 0;
const charge = async item => { requests++; return expected(item); };
const reuse = current.createTextRunRequests(duplicates, charge);
const first = reuse(input(0), fresh, 1);
const same = reuse(input(1), fresh, 1);
assert.equal(same.response, first.response);
assert.equal(await same.response, expected(input(0)));
assert.equal(await reuse(input(2), fresh, 1).response, expected(input(0)));
assert.equal(requests, 1, "concurrent and completed matches incur one provider request");
for (const request of [
  reuse(input(3), fresh, 2),
  reuse(input(3), other, 1),
  reuse({ ...input(3), text: "不同保护符" }, fresh, 1),
  reuse({ ...input(3), prompt: "另一条提示" }, fresh, 1),
  reuse({ ...input(3), context: [{ source: "上一句", translation: "上文" }] }, fresh, 1),
  ...[{ status: "error" }, { dst: "人工译文" }, { previousDst: "旧译" }, { translateSeparately: true }]
    .map(change => reuse(input(3), { ...fresh, ...change }, 1)),
  reuse(input(3), undefined, 1),
  current.createTextRunRequests([], charge)(input(3), fresh, 1),
  current.createTextRunRequests(duplicates, charge)(input(3), fresh, 1),
]) assert.notEqual(request.response, first.response);
assert.equal(requests, 13, "different sources, settings, contexts, groups, reviews and retries stay independent");
first.discard();
const replacement = reuse(input(4), fresh, 1);
assert.notEqual(replacement.response, first.response);
same.discard();
assert.equal(await reuse(input(5), fresh, 1).response, expected(input(4)));
assert.equal(requests, 14, "late invalidation cannot evict a replacement");
let tries = 0;
const retry = current.createTextRunRequests(duplicates, async () => {
  if (++tries === 1) throw Error("请求失败");
  return "新译文";
});
await assert.rejects(retry(input(0), fresh, 1).response, /请求失败/);
assert.equal(await retry(input(1), fresh, 1).response, "新译文");
assert.equal(tries, 2);
console.log("PASS per-run reuse, billing, context and fragment isolation, validation discard and retries");
