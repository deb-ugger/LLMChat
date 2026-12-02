import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
globalThis.localStorage = { getItem: () => null };
const bundle = await build({
  stdin: {
    contents: 'export {labelForModelId,compareModelLabels,setVendorModelsOverrideCache,resolveFeatureLlm,vendorOfModel} from "./modelPresets";',
    resolveDir: fileURLToPath(new URL('../src/', import.meta.url)), loader: 'ts',
  },
  bundle: true, write: false, platform: 'node', format: 'esm',
});
const { labelForModelId, compareModelLabels, setVendorModelsOverrideCache, resolveFeatureLlm, vendorOfModel } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'));
const source = [
  'qwen3.5:latest', 'qwen3-vl:8b-instruct', 'qwen3-vl:2b-instruct', 'qwen3-vl:4b-instruct',
  'hf.co/tencent/Hy-MT2-7B-GGUF:Q8_0', 'hf.co/SakuraLLM/Sakura-7B-Qwen2.5-v1.0-GGUF:latest',
];
function routerId(id) {
  if (id === 'qwen3.5:latest') return 'qwen3.5-llama-review';
  return 'llama-local-' + Array.from(new TextEncoder().encode(id), byte => {
    const character = String.fromCharCode(byte);
    return /[a-z0-9.-]/i.test(character) ? character : '_' + byte.toString(16).padStart(2, '0');
  }).join('');
}
assert.deepEqual(
  source.map(routerId).sort(compareModelLabels).map(id => labelForModelId(id)),
  source.toSorted(compareModelLabels).map(id => labelForModelId(id)),
);
assert.deepEqual(source.filter(id => id.startsWith('qwen3-vl:')).sort(compareModelLabels),
  ['qwen3-vl:2b-instruct', 'qwen3-vl:4b-instruct', 'qwen3-vl:8b-instruct']);
assert.equal(labelForModelId('qwen3.5-llama-review'), labelForModelId('qwen3.5:latest'));
assert.equal(labelForModelId(routerId('库/翻译模型:latest')), '翻译模型');
const settingsForTest = { model: 'gpt-4o', apiUrl: 'https://fixture.invalid/chat', apiKey: 'fixture' };
setVendorModelsOverrideCache({ OpenAI: [{model:'new-alias',label:'新模型'}] });
assert.equal(vendorOfModel('new-alias'), 'OpenAI');
assert.deepEqual(resolveFeatureLlm(settingsForTest,'new-alias'), {...settingsForTest,model:'new-alias'});
assert.equal(vendorOfModel('gpt-4o'), 'OpenAI');
setVendorModelsOverrideCache({});
assert.equal(vendorOfModel('new-alias'), null);
assert.deepEqual(resolveFeatureLlm(settingsForTest,'local',{local:{apiUrl:'http://localhost',apiKey:''}}),
  {model:'local',apiUrl:'http://localhost',apiKey:''});
const settings = await readFile(new URL('../src/components/SettingsView.tsx', import.meta.url), 'utf8');
assert.match(settings, /const llamaEntries =[\s\S]*?\.sort\(compareModelLabels\)/);
assert.match(settings, /const ollamaEntries =[\s\S]*?\.sort\(compareModelLabels\)/);
console.log('PASS local runtime labels and natural ordering match across Ollama/llama.cpp IDs');
