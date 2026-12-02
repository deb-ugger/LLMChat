import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

globalThis.window = new EventTarget();
const memory = new Map();
globalThis.localStorage = { getItem: key => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value) };
const mod = { exports: {} };
const bundle = await build({
  stdin: { resolveDir: fileURLToPath(new URL("../src", import.meta.url)), contents:
    'export * from "./llmTranslationScheduler"; export {beginGameStep,finishGameStep,startGameTiming,gameRequestTaskId,stepPerformance} from "./gameModelPerformance";' },
  bundle: true, write: false, platform: "node", format: "cjs",
  define: { "import.meta.env.VITE_API_BASE": "undefined" },
});
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), mod, mod.exports);
const { createLlmTranslationScheduler } = mod.exports;
const options = { provider: "llm", apiUrl: "http://127.0.0.1:12345", model: "fixture", llmBatch: false, llmConcurrency: 2 };
const failure = (status, code, retryAfterMs) => Object.assign(new Error(code), { status, code, response: { retryAfterMs } });
const success = { ok: true, translation: "done" };
const times = [];
const onceLimited = createLlmTranslationScheduler(async () => {
  times.push(Date.now());
  if (times.length === 1) throw failure(429, "RATE_LIMIT", 1300);
  return success;
});
assert.equal((await onceLimited("first", {}, options)).translation, "done");
assert.ok(times[1] - times[0] >= 1300, "wait at least the provider's retry delay");
for (const [status, code, localModel] of [[504, "TIMEOUT", true], [499, "CANCELLED", false], [401, "ERROR", false]]) {
  let calls = 0;
  const scheduler = createLlmTranslationScheduler(async () => { calls++; throw failure(status, code); });
  await assert.rejects(scheduler("x", {}, { ...options, localModel }), { code });
  assert.equal(calls, 1);
}
let calls = 0;
const unavailable = createLlmTranslationScheduler(async () => { calls++; throw failure(503, "SERVICE_UNAVAILABLE", 200000); });
await assert.rejects(unavailable("x", {}, options), /等待 200 秒/);
await assert.rejects(unavailable("y", {}, options), /等待 200 秒/);
assert.equal(calls, 1, "the next job respects an existing long cooldown");

const started = Date.now();
const attempts = new Map();
const concurrent = createLlmTranslationScheduler(async text => {
  if (attempts.has(text)) { attempts.set(text, Date.now() - started); return success; }
  attempts.set(text, 0);
  if (text === "later") await new Promise(resolve => setTimeout(resolve, 100));
  throw failure(429, "RATE_LIMIT", text === "later" ? 1800 : 1250);
});
await Promise.all(["first", "later"].map(text => concurrent(text, {}, options)));
assert.ok([...attempts.values()].every(elapsed => elapsed >= 1850), "a concurrent later limit extends an existing wait");
console.log("PASS upstream wait, shared cooldown extension, long delays, local deadline, cancellation and authorization errors");
const { beginGameStep, finishGameStep, startGameTiming, gameRequestTaskId, stepPerformance } = mod.exports;
const execution = { performanceScope: "fixture", performanceStep: "translate" };
beginGameStep("fixture", "translate", { queueId: "fixture" });
try {
  const snapshot = () => stepPerformance("fixture", "translate");
  assert.equal(gameRequestTaskId(execution), snapshot().taskId);
  const first = startGameTiming(execution, "saveMs");
  const second = startGameTiming(execution, "saveMs");
  await new Promise(resolve => setTimeout(resolve, 20));
  first();
  assert.equal(snapshot().longestWindows?.saveMs, undefined);
  second();
  const measured = snapshot().longestWindows.saveMs;
  assert.ok(measured.durationMs >= 15 && Math.abs(Date.now() - measured.beginUnixMs) < 5000);
  assert.equal(measured.durationMs, snapshot().wallTiming.saveMs);
  startGameTiming(execution, "saveMs")();
  assert.deepEqual(snapshot().longestWindows.saveMs, measured);
} finally { finishGameStep("fixture", true); }
assert.equal(gameRequestTaskId(execution), undefined);
console.log("PASS active task association and overlapping save interval persisted at actual timestamps");
