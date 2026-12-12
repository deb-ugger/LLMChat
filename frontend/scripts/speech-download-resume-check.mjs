import assert from "node:assert/strict";
import { downloadModelFile } from "../src/speech/download.ts";
import { planSpeechCommit } from "../src/speech/transcription.ts";

const source = "https://example.invalid/model.onnx";
const size = 8 * 1024 * 1024;
const data = new Map();
const cache = {
  async match(key) { return data.get(key)?.clone(); },
  async delete(key) { return data.delete(key); },
  async put(key, response) {
    const bytes = await response.arrayBuffer();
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
  const resumed = [];
  await downloadModelFile(cache, source, signal, (loaded, total, cached) => {
    if (cached) resumed.push([loaded, total]);
  });
  assert.deepEqual(resumed, [[size, size + 1]]);
  const complete = new Uint8Array(await data.get(source).arrayBuffer());
  assert.deepEqual([complete.length, complete[0], complete[size]], [size + 1, 7, 9]);
  assert.equal(data.size, 1);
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
console.log("PASS interrupted ONNX, byte-range resume, revision changes and speech boundaries");
