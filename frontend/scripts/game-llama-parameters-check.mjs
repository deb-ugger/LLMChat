import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { build } from "esbuild";

const store = new Map();
globalThis.localStorage = {
  getItem: key => store.get(key) ?? null, setItem: (key, item) => store.set(key, String(item)),
  removeItem: key => store.delete(key),
};
globalThis.window = { location: { hostname: "localhost" }, setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {}, dispatchEvent() {} };
const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await build({
  stdin: { contents: `export * as params from './gameLlamaParameters'; export {gameOutputBudget} from './gameOutputBudget';
    export {api} from './api'; export {requestGameModelJson} from './gameModelRequest';
    export {captureGameTestRoles,applyGameTestRoles} from './gameModelPreset';
    export {rememberPromptSelection,gameModelExecution} from './gameModelPerformance';
    export {saveLocalModelProfiles} from './modelPresets';`, resolveDir: src, loader: "ts" },
  bundle: true, write: false, platform: "node", format: "esm", external: ["fs", "path"], define: { "import.meta.env.VITE_API_BASE": '""' },
});
const { params, gameOutputBudget, captureGameTestRoles, applyGameTestRoles, saveLocalModelProfiles, rememberPromptSelection, gameModelExecution,
  api, requestGameModelJson } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));

const header = await readFile(new URL("../../backend/src/http/GameLlamaParameters.h", import.meta.url), "utf8");
const appKeys = new Set([...params.llamaPrimaryFields, ...params.llamaAdvancedFields, ...params.llamaSwitchFields, params.llamaThinkingBudget]
  .map(field => field.key).concat(params.llamaJsonFields, "reasoning_effort"));
assert.deepEqual(new Set([...header.matchAll(/key == "(\w+)"/g)].map(match => match[1])), appKeys);
assert.deepEqual(params.normalizeGameLlamaParameters({ model: "ignored", stream: true, temperature: 0, top_p: 2, cache_prompt: false }), {
  cache_prompt: false, temperature: 0,
});
assert.throws(() => params.readAdvancedLlamaJson('{"messages":[]}'), /messages/);
assert.throws(() => params.readAdvancedLlamaJson('{"dry_sequence_breakers":[]}'), /dry_sequence_breakers/);
assert.deepEqual(params.readAdvancedLlamaJson('{"lora":[{"id":0,"scale":0.75}]}'), { lora: [{ id: 0, scale: 0.75 }] });
assert.deepEqual(params.readAdvancedLlamaJson('{"stop":["END"],"samplers":["top_k","temperature"]}'), {
  stop: ["END"], samplers: ["top_k", "temperature"],
});

const model = "llama-local-qwen3.5_3a4b";
const endpoint = "http://127.0.0.1:17814/v1/chat/completions";
const settings = { apiUrl: endpoint, apiKey: "", model };
saveLocalModelProfiles({ [model]: { apiUrl: endpoint, apiKey: "", runtime: "llama.cpp" } });
const scope = "fixture";
const selection = {};
const values = { reasoning_budget_tokens: 192, max_tokens: 768, temperature: 0, cache_prompt: false };
rememberPromptSelection(selection, scope);
applyGameTestRoles({ review: { model, prompt: "review", concurrency: 1, llamaParameters: values } }, { scope, select() {} });
const restored = captureGameTestRoles({ review: model, layout: model }, { scope, selection });
assert.deepEqual(restored.review.llamaParameters, values);
assert.deepEqual(restored.layout.llamaParameters, { reasoning_effort: "none" }, "other roles keep their own parameters");
assert.deepEqual(params.gameLlamaInputKey("layout", model, restored.layout.llamaParameters), [], "unchanged built-in settings reuse old results");
assert.deepEqual(params.gameLlamaInputKey("layout", model, { reasoning_effort: "none", seed: 50 }), [{ reasoning_effort: "none", seed: 50 }]);
assert.deepEqual(params.gameLlamaInputKey("image", model, values), [values]);
assert.deepEqual(gameOutputBudget("textReview", 0, { reasoning_budget_tokens: 128 }), { limit: 1152, retry: 4224 });
assert.deepEqual(gameOutputBudget("recognize", 0, undefined, { grouped: true }), { limit: 256, retry: 1024 });
assert.deepEqual(gameOutputBudget("layout", 0, undefined, { items: 14 }), { limit: 560, retry: 2240 });
assert.deepEqual(gameOutputBudget("textScreen", 256), { limit: 256 }, "a manually set global limit is explicit");
assert.deepEqual(gameOutputBudget("textScreen", 256, values), { limit: 768 }, "role setting takes precedence");

const originalFetch = globalThis.fetch;
const calls = [];
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  calls.push({ url, body });
  if (body.gameModelRole === "textScreen" && body.maxOutputTokens === 512)
    return Response.json({ error: "截断", code: "LLM_OUTPUT_TRUNCATED" }, { status: 502 });
  return Response.json(url === "/api/translate" ? { ok: true, translation: "译文" } : { content: "{}" });
};
try {
  await requestGameModelJson(settings, model, "核对译文", new AbortController().signal, undefined, "game-images",
    undefined, { selection, role: "review" });
  assert.equal(calls.at(-1).body.llamaCpp, true);
  assert.deepEqual(calls.at(-1).body.llamaParameters, values);
  assert.equal(calls.at(-1).body.maxOutputTokens, 768);
  await requestGameModelJson(settings, model, "判定筛选", new AbortController().signal, undefined, "game-text",
    undefined, { selection, role: "textScreen" });
  assert.deepEqual(calls.slice(-2).map(call => call.body.maxOutputTokens), [512, 2048]);
  assert.notEqual(calls.at(-1).body.taskId, calls.at(-2).body.taskId);
  await api.translate("入力", {}, { ...settings, ...gameModelExecution(selection, "review", model),
    provider: "llm", feature: "unity", llmBatch: false });
  assert.deepEqual(calls.at(-1).body.llamaParameters, values);
  assert.equal(calls.at(-1).body.localModel, true);
  assert.equal(calls.at(-1).body.maxOutputTokens, 768);
} finally { globalThis.fetch = originalFetch; }

const chrome = process.env.GAME_LLAMA_TEST_BROWSER;
if (chrome) {
  const fixture = await build({
    stdin: { contents: `import React, { useState } from 'react'; import { createRoot } from 'react-dom/client';
      import { GameLlamaParametersEditor } from './components/GameLlamaParameters';
      import './styles/foundation.css'; import './styles/unity.css'; import './styles/controls.css';
      function Fixture() {
        const [value, change] = useState({ reasoning_budget_tokens:128, max_tokens:1024 });
        return <section className="game-test-role"><label>重译模型<select><option>llama.cpp · Qwen 3.5</option></select></label>
          <label>提示词<select><option>校验失败重译</option></select></label><label>并发<select><option>1</option></select></label>
          <GameLlamaParametersEditor modelLabel="重译模型" value={value} onChange={change} /></section>;
      }
      createRoot(document.getElementById("root")).render(<><div className="fixture narrow"><Fixture /></div><div className="fixture wide"><Fixture /></div></>);
      setTimeout(() => {
        document.querySelectorAll('details').forEach(node => node.open = true);
        const fits = [...document.querySelectorAll(".fixture")].every(container => {
          const right = container.getBoundingClientRect().right + 1;
          return [...container.querySelectorAll("label,input,select,textarea,summary")].every(node => node.getBoundingClientRect().right <= right);
        });
        document.body.dataset.layout = fits ? "pass" : "overflow";
      }, 100);`, resolveDir: src, loader: "tsx" },
    jsx: "automatic", bundle: true, write: false, platform: "browser", format: "iife", outfile: "fixture.js",
    define: { "import.meta.env.VITE_API_BASE": '""', "import.meta.env.DEV": "false" },
  });
  const folder = resolve(process.env.GAME_LLAMA_TEST_ARTIFACTS);
  await mkdir(folder, { recursive: true });
  const outputs = Object.fromEntries(fixture.outputFiles.map(file => [file.path.slice(-4).replace(/^\./, ""), file.text]));
  const file = join(folder, "layout.html");
  await writeFile(file, `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>${outputs.css}
    body {padding:12px} .fixture {margin-bottom:16px} .narrow {width:340px} .wide {width:680px}</style>
    <div id="root"></div><script src="fixture.js"></script></html>`);
  await writeFile(join(folder, "fixture.js"), fixture.outputFiles.find(file => file.path.endsWith(".js")).text);
  const run = promisify(execFile);
  const args = ["--headless", "--disable-gpu", "--no-first-run", "--disable-default-apps",
    `--user-data-dir=${join(folder, "webview")}`, "--virtual-time-budget=1200", "--dump-dom", pathToFileURL(file).href];
  const { stdout } = await run(chrome, args, { windowsHide: true, timeout: 35000, maxBuffer: 8 * 1024 * 1024 });
  assert.match(stdout, /data-layout="pass"/);
}
console.log("PASS llama.cpp parameters persist through presets and route to both APIs, role limits and one truncation retry");
