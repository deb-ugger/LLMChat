import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const storage = new Map();
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: key => storage.delete(key),
};
const starts = [];
globalThis.window = {
  setTimeout, clearTimeout,
  __TAURI_INTERNALS__: { invoke: async (command, args) => starts.push({ command, args }) },
};
const requests = [];
globalThis.fetch = async (url, options) => {
  requests.push({ path: new URL(url).pathname, data: JSON.parse(options.body) });
  return Response.json({ ok: true, reply: "模型回复", translation: "译文", content: "测试成功" });
};
const { outputFiles } = await build({
  stdin: {
    contents: `
      export * from "./ollamaContext";
      export * from "./gameLlamaReview";
      export { api } from "./api";
    `,
    resolveDir: fileURLToPath(new URL("../src/", import.meta.url)),
  },
  bundle: true, write: false, platform: "node", format: "esm",
  define: { "import.meta.env": "{}" },
});
const {
  api, loadLlamaCppModelOverrides, ollamaRequestContext, saveOllamaContext,
  saveOllamaModelContext, saveLlamaCppModelOverride, startLlamaCppService,
} = await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));

const apiUrl = "http://127.0.0.1:11434/v1/chat/completions";
const connection = { apiUrl, apiKey: "", model: "vision:4b" };
saveOllamaContext(8192);
assert.equal(ollamaRequestContext(apiUrl, connection.model).ollamaContextLength, 8192);
saveOllamaModelContext(connection.model, 16384);
assert.equal(ollamaRequestContext(apiUrl, "other").ollamaContextLength, 8192);
assert.deepEqual(ollamaRequestContext("http://127.0.0.1:17814/v1/chat/completions", connection.model), {});
await api.chat("local-model-test", "测试", connection);
await api.translate("原文", undefined, { ...connection, provider: "llm" });
assert.deepEqual(requests.map(({ path, data }) => [path, data.ollamaContextLength]), [
  ["/api/chat", 16384], ["/api/translate", 16384],
]);
saveOllamaModelContext(connection.model, 0);
await api.testOllamaModel(apiUrl, connection.model, new AbortController().signal);
assert.equal(requests.at(-1).data.ollamaContextLength, 0);
assert.equal(ollamaRequestContext(apiUrl, connection.model).ollamaContextLength, 0);
saveOllamaModelContext(connection.model, undefined);
assert.equal(ollamaRequestContext(apiUrl, connection.model).ollamaContextLength, 8192);

const args = { port: 17814, directory: "E:/Models", contextSize: 8192, slots: 2 };
await startLlamaCppService(args);
assert.deepEqual(starts.at(-1), { command: "llama_cpp_start", args });
saveLlamaCppModelOverride("context-only", { contextPerSlot: 0 });
saveLlamaCppModelOverride("slots-only", { slots: 1 });
await startLlamaCppService({ ...args, restart: true });
const { modelOverrides, ...startArgs } = starts.at(-1).args;
assert.deepEqual(startArgs, { ...args, restart: true });
assert.deepEqual({ ...modelOverrides }, { "context-only": { contextPerSlot: 0 }, "slots-only": { slots: 1 } });
saveLlamaCppModelOverride("context-only", {});
assert.deepEqual({ ...loadLlamaCppModelOverrides() }, { "slots-only": { slots: 1 } });
console.log("Local model override checks passed.");
