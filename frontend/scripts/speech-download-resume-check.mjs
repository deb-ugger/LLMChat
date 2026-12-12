import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { downloadModelFile } from "../src/speech/download.ts";
import { planSpeechCommit } from "../src/speech/transcription.ts";

const source = "https://example.invalid/model.onnx";
const size = 8 * 1024 * 1024;
const data = new Map();
const cache = {
  async match(key) { return data.get(key)?.clone(); },
  async keys() { return Array.from(data.keys(), url => new Request(url)); },
  async delete(key) { return data.delete(key.url); },
  async put(key, response) {
    const bytes = await response.arrayBuffer().catch(() => {
      throw new DOMException("Cache.put encountered a network error", "NetworkError");
    });
    data.set(key, new Response(bytes, { headers: response.headers }));
  },
};
const signal = new AbortController().signal;
const originalFetch = globalThis.fetch;
const download = () => downloadModelFile(cache, source, signal, () => {});
const headers = { "content-length": String(size + 1), etag: '"one"' };
try {
  const partial = async () => {
    globalThis.fetch = async () => new Response(new Uint8Array(size).fill(7), { headers });
    await assert.rejects(download(), /不完整/);
    assert.equal(data.has(source), false);
    assert.equal(data.size, 1);
  };
  await partial();
  globalThis.fetch = async (_, options) => {
    assert.equal(options.headers.Range, "bytes=" + size + "-");
    return new Response(new Uint8Array([9]), { status: 206, headers: {
      etag: headers.etag, "content-range": "bytes " + size + "-" + size + "/" + (size + 1),
    } });
  };
  data.set(source + "?llmchat-block=" + (3 * size), new Response("orphan"));
  data.set(source + "?other=1", new Response("keep"));
  const resumed = [];
  await downloadModelFile(cache, source, signal, (loaded, total, cached) => {
    if (cached) resumed.push([loaded, total]);
  });
  assert.deepEqual(resumed, [[size, size + 1]]);
  const complete = new Uint8Array(await data.get(source).arrayBuffer());
  assert.deepEqual([complete.length, complete[0], complete[size]], [size + 1, 7, 9]);
  assert.equal(data.size, 2);
  assert.equal(data.has(source + "?other=1"), true);
  data.clear();
  await partial();
  globalThis.fetch = async (_, options) => options.headers.Range
    ? new Response("x", { status: 206, headers: { etag: '"two"' } })
    : new Response("new", { headers: { "content-length": "3" } });
  await download();
  assert.equal(await data.get(source).text(), "new");
  assert.equal(data.size, 1);
  data.clear();
  const originalTimer = globalThis.setTimeout;
  try {
    globalThis.setTimeout = (fn, ms) => originalTimer(fn, ms === 60000 ? 1 : ms);
    globalThis.fetch = async (_, options) => new Promise((_, reject) =>
      options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true }));
    await assert.rejects(download(), /60 秒未收到数据/);
    assert.equal(data.size, 0);
  } finally {
    globalThis.setTimeout = originalTimer;
  }
} finally {
  globalThis.fetch = originalFetch;
}
const result = { text: "test", cues: [{ start: 0, end: 7, text: "test" }] };
assert.equal(planSpeechCommit(result, 10, 30, false, 7).to, 40);
assert.equal(planSpeechCommit(result, 10, 30, false, 7.1).to, 17);
result.cues.push({ start: 27, end: 29, text: "tail" });
assert.equal(planSpeechCommit(result, 10, 30, false, 7).to, 17);
// Keep a real download pending while two subscribers leave independently.
const code = ts.transpileModule(readFileSync(new URL("../src/speech/models.ts", import.meta.url), "utf8"),
  { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } })
  .outputText.replace(/^import .*;\s*/gm, "").replace(/^export /gm, "");
const started = [];
const load = new Function("localStorage", "SPEECH_MODELS", "caches", "addDownload", "updateDownload", "downloadModelFile",
  code + "\nreturn downloadSpeechModel;")({ getItem: () => null }, [], { open: async () => cache },
  () => "test", () => {}, (_, url, signal) => new Promise((resolve, reject) => {
    started.push({ url, signal, resolve });
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  }));
const tick = () => new Promise(resolve => setImmediate(resolve));
const manual = load("base");
const first = new AbortController(), second = new AbortController();
const sharing = load("base", first.signal), waiting = load("tiny", second.signal);
await tick();
first.abort();
second.abort();
await Promise.all([sharing, waiting].map(p => assert.rejects(p, { name: "AbortError" })));
assert.equal(started.length, 1);
assert.equal(started[0].signal.aborted, false);
cache.match = async () => new Response("ready");
started[0].resolve();
await manual;
cache.match = async () => undefined;
const a = new AbortController(), b = new AbortController();
const jobs = [load("tiny", a.signal), load("tiny", b.signal)];
await tick();
assert.equal(started.length, 2);
a.abort();
await assert.rejects(jobs[0], { name: "AbortError" });
assert.equal(started[1].signal.aborted, false);
b.abort();
await assert.rejects(jobs[1], { name: "AbortError" });
assert.equal(started[1].signal.aborted, true);
console.log("PASS speech resume, orphan cleanup, job isolation, shared download cancellation and speech boundaries");
