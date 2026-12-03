import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

globalThis.routeFixture = { connections: [], requests: [], starts: 0 };
const mocks = new Map([
  ["./gameModelPerformance", `export const gameModelExecution=()=>({llmConcurrency:1,performanceScope:'fixture',performanceStep:'translate'});export const gameRequestTaskId=()=>"fixture";`],
  ["./llmRuntime", `export const loadLlmRuntime=()=>({maxOutputTokens:512});export const runModelRequest=async(connection,signal,request)=>{globalThis.routeFixture.connections.push(connection);return request(signal)};`],
  ["./gameOllama", `export const withGameOllama=async(connection,signal,report,request)=>{globalThis.routeFixture.starts++;return request()};export const gameOllamaNative=()=>true;export const prepareGameOllamaParallel=async()=>{};`],
  ["./api", `export const API_BASE="http://backend.fixture";`],
  ["./modelPresets", `export const loadLocalModelProfiles=()=>({model:{apiUrl:'http://127.0.0.1:11434/v1/chat/completions',apiKey:'saved-key'}});export const resolveFeatureLlm=()=>({model:'model',apiUrl:'http://127.0.0.1:11434/v1/chat/completions',apiKey:'saved-key'});`],
  ["./ollamaContext", `export const ollamaRequestContext=()=>({ollamaNative:true,ollamaContextLength:8192});`],
  ["./gameLlamaReview", `export const isLlamaCppProfile=()=>false;`],
  ["./gameHunyuanOcr", `export const isLocalHunyuanOcr=()=>false;`],
]);
const result = await build({
  stdin: { contents: await readFile(new URL("../src/gameModelRequest.ts", import.meta.url), "utf8"), loader: "ts",
    resolveDir: fileURLToPath(new URL("../src", import.meta.url)) },
  bundle: true, write: false, format: "esm", platform: "node",
  plugins: [{ name: "synthetic-model-route", setup(builder) {
    builder.onResolve({ filter: /.*/ }, ({ path }) => mocks.has(path) ? { path, namespace: "fixture" } : undefined);
    builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({ contents: mocks.get(path), loader: "ts" }));
  } }],
});
const { requestGameModelJson } = await import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].text).toString("base64"));
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  routeFixture.requests.push({ url, body: JSON.parse(init.body) });
  return Response.json({ content: JSON.stringify([{ id: 0, verdict: "keep", reason: "合成请求" }]) });
};
try {
  const signal = new AbortController().signal;
  for (const localApiUrl of ["http://127.0.0.1:19101/v1/chat/completions", "http://127.0.0.1:19102/v1/chat/completions"]) {
    await requestGameModelJson({}, "model", "相同复核输入", signal, undefined, "game-text", undefined,
      { selection: {}, role: "textReview", localApiUrl });
    const call = routeFixture.requests.at(-1);
    assert.equal(call.url, "http://backend.fixture/api/game-text/model");
    assert.equal(call.body.apiUrl, localApiUrl);
    assert.equal(call.body.apiKey, "");
    assert.equal(call.body.model, "model");
    assert.equal(call.body.textSemanticReview, true);
    assert.equal(call.body.llamaCpp, true);
    assert.equal(call.body.ollamaNative, false);
    assert.equal(call.body.ollamaContextLength, undefined);
    assert.equal(call.body.llmConcurrency, 1);
    assert.equal(routeFixture.connections.at(-1).apiUrl, localApiUrl);
  }
  assert.equal(routeFixture.starts, 0, "test endpoints bypass automatic Ollama service startup");
  await requestGameModelJson({}, "model", "正常复核输入", signal, undefined, "game-text", undefined,
    { selection: {}, role: "textReview" });
  assert.equal(routeFixture.starts, 1);
  assert.equal(routeFixture.requests.at(-1).body.apiKey, "saved-key");
  assert.equal(routeFixture.requests.at(-1).body.ollamaNative, true);
  assert.equal(routeFixture.requests.at(-1).body.llamaCpp, false);
} finally { globalThis.fetch = originalFetch; }
console.log("PASS actual JSON request builder uses task-only compatible endpoints without credentials or Ollama startup; default route retained");
