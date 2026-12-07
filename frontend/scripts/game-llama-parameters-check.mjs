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
assert.deepEqual(params.llamaAdvancedGroups.flatMap(group => group.sections.flatMap(section => section.fields)).sort(),
  [...params.llamaAdvancedFields, ...params.llamaSwitchFields].map(field => field.key).sort(), "every advanced parameter appears in one purpose group");
assert.equal(params.llamaDefaultLabel("temperature", { temperature: 0.800000011920929 }), "0.8");
assert.equal(params.llamaDefaultLabel("seed", { seed: 4294967295 }), "随机");
assert.equal(params.llamaDefaultLabel("max_tokens", { n_predict: -1 }), "不限");
assert.equal(params.llamaDefaultLabel("min_p", { min_p: 0 }), "0");
assert.equal(params.llamaDefaultLabel("top_k", {}), undefined);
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
const qwen4 = "llama-local-Qwen4-35B-A3B-GSQ-RCO-Q2-K-XL";
const endpoint = "http://127.0.0.1:17814/v1/chat/completions";
const settings = { apiUrl: endpoint, apiKey: "", model };
const llamaProfile = { apiUrl: endpoint, apiKey: "", runtime: "llama.cpp" };
saveLocalModelProfiles({ [model]: llamaProfile, [qwen4]: llamaProfile });
const scope = "fixture";
const selection = {};
const values = { reasoning_budget_tokens: 192, max_tokens: 768, temperature: 0, cache_prompt: false };
const qwen4Off = { reasoning_effort: "none", chat_template_kwargs: { custom: true } };
params.saveGameLlamaParameters(scope, "recognize", qwen4, qwen4Off);
params.saveGameLlamaParameters(scope, "dialogue", qwen4, { reasoning_budget_tokens: 64 });
assert.deepEqual(params.gameLlamaExecution(scope, "dialogue", qwen4).llamaParameters, { reasoning_budget_tokens: 64 });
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
assert.deepEqual(gameOutputBudget("recognize", 0, undefined, { localRedraw: true }), { limit: 2048 });
assert.deepEqual(gameOutputBudget("recognize", 0, undefined, { localRedraw: true, grouped: true }), { limit: 256, retry: 1024 });
assert.deepEqual(gameOutputBudget("recognize", 640, undefined, { localRedraw: true }), { limit: 640 });
assert.deepEqual(gameOutputBudget("recognize", 640, { max_tokens: 768 }, { localRedraw: true }), { limit: 768 });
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
  assert.equal(calls.at(-1).body.redrawImageOcr, false);
  assert.deepEqual(calls.at(-1).body.llamaParameters, values);
  assert.equal(calls.at(-1).body.maxOutputTokens, 768);
  await requestGameModelJson(settings, model, "识别原图文字", new AbortController().signal, "data:image/png;base64,AA==",
    "game-images", undefined, { selection, role: "recognize", redrawImageOcr: true });
  assert.equal(calls.at(-1).body.imageOcr, true);
  assert.equal(calls.at(-1).body.redrawImageOcr, true);
  assert.equal(calls.at(-1).body.maxOutputTokens, 2048);
  await requestGameModelJson(settings, qwen4, "识别原图文字", new AbortController().signal, "data:image/png;base64,AA==",
    "game-images", undefined, { selection, role: "recognize" });
  assert.deepEqual(calls.at(-1).body.llamaParameters, { reasoning_effort: "none", chat_template_kwargs: { custom: true, enable_thinking: false } });
  assert.deepEqual(params.loadGameLlamaParameters(scope, "recognize", qwen4), qwen4Off);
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
      import { GameFlowNumberChip } from './components/GameFlowCard';
      import { ModelFilterSelect, defaultModelFilter } from './components/ModelFilterSelect';
      import './styles/foundation.css'; import './styles/unity.css'; import './styles/controls.css';
      window.isTauri = true;
      window.__TAURI_INTERNALS__ = { invoke: async (name, args) => name === 'llama_cpp_status' && args.port === 17814 ? {
        runtime:{model:'loaded',generationDefaults:{temperature:0.800000011920929,top_p:0.95,cache_prompt:true,seed:4294967295}},
      } : null };
      function Fixture({ model }) {
        const [value, change] = useState({ reasoning_effort:'none' });
        const [modelFilter, setFilter] = useState(defaultModelFilter);
        return <section className="game-flow-item has-grouped-parameters"><div className="game-flow-grouped-fields"><div className="game-step-parameters">
          <ModelFilterSelect label="重译模型" models={['loaded','unloaded']} value={model} filter={modelFilter} setFilter={setFilter} onChange={()=>{}} />
          <GameLlamaParametersEditor modelLabel="重译模型" modelId={model} apiUrl="http://127.0.0.1:17814" role="layout" value={value} onChange={change} />
          <div className="game-step-field-pair"><label>原文语言<select><option>日语</option></select></label><label>目标语言<select><option>简体中文</option></select></label></div>
          <GameFlowNumberChip aligned label="翻译置信度阈值" unit="%" value={50} min={0} max={100} onChange={()=>{}} />
        </div></div></section>;
      }
      createRoot(document.getElementById("root")).render(<><div className="fixture narrow"><Fixture model="unloaded" /></div><div className="fixture wide"><Fixture model="loaded" /></div></>);
      const wait = () => new Promise(resolve => setTimeout(resolve, 75));
      setTimeout(async () => {
        const ensure = (ok, reason) => { if (!ok) throw new Error(reason); };
        try {
        const wide = document.querySelector('.wide'), narrow = document.querySelector('.narrow');
        const primary = wide.querySelector('.game-llama-parameters');
        const advanced = wide.querySelector('.game-llama-advanced');
        ensure(!primary.open && !advanced.open, 'initial folding');
        document.querySelectorAll('.game-llama-parameters').forEach(node => node.open = true);
        await wait();
        const temperature = block => block.querySelector('input[aria-label="温度"]');
        ensure(temperature(wide).value === '' && temperature(wide).placeholder === '0.8', 'loaded model default is only a placeholder');
        ensure(temperature(narrow).placeholder === '未读取', 'do not reuse another model defaults');
        ensure(wide.querySelector('input[aria-label="最大输出 Token"]').placeholder === '128 起', 'application output budget wins');
        const temp = temperature(wide);
        const setNumber = value => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(temp, value); temp.dispatchEvent(new Event('input', { bubbles:true })); };
        setNumber('0.6');
        await wait();
        setNumber('');
        await wait();
        temp.dispatchEvent(new FocusEvent('focusout', { bubbles:true }));
        await wait();
        ensure(temp.value === '' && temp.placeholder === '0.8', 'clearing restores the default');
        const [a,b] = advanced.querySelectorAll('.game-llama-subgroup');
        advanced.open = true; a.open = true; b.open = true; advanced.open = false; advanced.open = true;
        ensure(a.open && b.open, 'advanced groups fold independently');
        ensure(wide.querySelector('.game-flow-number-unit-field').textContent.trim() === '%', 'unit is inside the threshold control');
        const trigger = wide.querySelector('.model-filter-trigger'), dropdown = wide.querySelector('[role=combobox]');
        const box = dropdown.getBoundingClientRect(), hit = trigger.getBoundingClientRect();
        ensure(hit.left >= box.left && hit.right < box.right && hit.top >= box.top && hit.bottom <= box.bottom, 'filter shares the dropdown boundary');
        trigger.click();
        await wait();
        ensure(trigger.getAttribute('aria-expanded') === 'true' && dropdown.getAttribute('aria-expanded') === 'false', 'filter click does not open the model list');
        trigger.click();
        await wait();
        const number = wide.querySelector('input[aria-label="最大输出 Token"]').parentElement;
        const language = wide.querySelector('.game-step-field-pair > label:nth-child(2) select');
        ensure(Math.abs(number.getBoundingClientRect().left-language.getBoundingClientRect().left) <= 1,
          'right controls share the same column: ' + [number.getBoundingClientRect().left, language.getBoundingClientRect().left].join(', '));
        ensure(Math.abs(number.offsetHeight-wide.querySelector('.game-llama-select').offsetHeight) <= 1 &&
          Math.abs(number.offsetHeight-wide.querySelector('.game-flow-number-unit-field').offsetHeight) <= 1, 'numeric and select controls share the same height');
        document.querySelectorAll('details').forEach(node => node.open = true);
        ensure([...document.querySelectorAll('.fixture')].every(container => {
          const right = container.getBoundingClientRect().right + 1;
          return [...container.querySelectorAll('label,input,select,textarea,summary')].every(node => node.getBoundingClientRect().right <= right);
        }), 'narrow and wide forms must fit');
        document.body.dataset.layout = 'pass';
        } catch (error) { document.body.dataset.layout = error.message; }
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
  assert.equal(stdout.match(/data-layout="([^"]*)"/)?.[1], "pass");
}
console.log("PASS llama.cpp parameters persist through presets and route to both APIs, role limits and one truncation retry");
