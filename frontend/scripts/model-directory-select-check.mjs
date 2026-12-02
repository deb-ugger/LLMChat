import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const settings = await readFile(new URL("../src/components/SettingsView.tsx", import.meta.url), "utf8");
const discover = settings.match(/const discoverModelDirectories = async \(\) => \{[\s\S]*?\n  \};/)?.[0];
const selectors = [...settings.matchAll(/<ModelDirectorySelect label="(?:Ollama|llama\.cpp) 模型目录"[\s\S]*?\/>/g)].map(match => match[0]);
assert.equal(selectors.length, 2);
assert.ok(discover);
assert.ok(!settings.includes("自动搜索"));

const fixture = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL("../src", import.meta.url)),
    loader: "tsx",
    contents: `
      import { useRef, useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { ModelDirectorySelect, uniqueModelDirectories } from './components/ModelDirectorySelect';
      import './styles/foundation.css';
      const existing = 'E:/Existing/models', manual = 'D:/Local GGUF';
      window.searches = 0;
      window.picked = [];
      window.errors = [];
      window.__TAURI_INTERNALS__ = { invoke: async (command, { options }) => {
        if (command !== 'plugin:dialog|open') throw new Error(command);
        window.picked.push(options);
        return manual;
      }};
      const api = { ollamaDirectories: () => {
        window.searches += 1;
        return new Promise(resolve => { window.finishSearch = directories => resolve({ directories }); });
      }};
      function App() {
        const [ollamaDirectory, selectOllamaDirectory] = useState(existing);
        const [llamaDirectory, setLlamaDirectory] = useState('');
        const [ollamaDirectories, setOllamaDirectories] = useState([]);
        const [searchingModelDirectories, setSearchingModelDirectories] = useState(false);
        const directorySearchInFlight = useRef(false);
        const llamaBusy = false, ollamaPathBusy = false, ollamaBusy = false;
        const updateOllamaDirectories = paths => setOllamaDirectories(previous => uniqueModelDirectories([...previous, ...paths]));
        const notify = error => window.errors.push(error);
        ${discover}
        return <>${selectors.join("\n")}</>;
      }
      createRoot(document.getElementById('root')).render(<App />);
    `,
  },
  bundle: true, write: false, jsx: "automatic", platform: "browser", format: "iife", outfile: "directory-fixture.js",
});

const { chromium } = createRequire(import.meta.url)(process.env.GAME_FLOW_TEST_PLAYWRIGHT || "playwright");
const browser = await chromium.launch({ executablePath: process.env.GAME_FLOW_TEST_EXECUTABLE, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 420, height: 640 } });
  await page.setContent("<div id='root'></div>");
  await page.addStyleTag({ content: fixture.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: fixture.outputFiles.find(file => file.path.endsWith(".js")).text });

  const ollama = page.getByRole("combobox", { name: "Ollama 模型目录" });
  const llama = page.getByRole("combobox", { name: "llama.cpp 模型目录" });
  const visibleNames = menu => menu.getByRole("option").locator("strong").allTextContents();
  assert.equal(await page.evaluate(() => window.searches), 0);
  await ollama.click();
  const ollamaMenu = page.getByRole("listbox", { name: "Ollama 模型目录" });
  assert.equal(await ollamaMenu.getByRole("option", { name: "正在搜索目录…" }).isDisabled(), true);
  await page.evaluate(() => window.finishSearch(["E:/Detected/models", "e:/existing/models/"]));
  await ollamaMenu.getByRole("option", { name: "E:/Detected/models", exact: true }).waitFor();
  assert.deepEqual(await visibleNames(ollamaMenu), ["E:/Detected/models", "E:/Existing/models", "从服务读取", "手动选择目录…"]);
  await page.keyboard.press("Escape");
  await ollama.press("ArrowDown");
  assert.equal(await page.evaluate(() => window.searches), 2);
  await page.evaluate(() => window.finishSearch(["E:/Another/models"]));
  await ollamaMenu.getByRole("option", { name: "E:/Another/models", exact: true }).click();
  assert.match(await ollama.textContent(), /Another\/models/);

  await llama.click();
  const llamaMenu = page.getByRole("listbox", { name: "llama.cpp 模型目录" });
  assert.equal(await page.evaluate(() => window.searches), 3);
  await page.evaluate(() => window.finishSearch([]));
  await llamaMenu.getByRole("option", { name: "正在搜索目录…" }).waitFor({ state: "hidden" });
  assert.equal((await visibleNames(llamaMenu)).at(-1), "手动选择目录…");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector('[aria-label="llama.cpp 模型目录"]').textContent.includes("D:/Local GGUF"));
  assert.equal(await page.evaluate(() => window.picked[0].directory), true);
  assert.deepEqual(await page.evaluate(() => window.errors), []);
  console.log("PASS automatic directory search on opening both dropdowns, live results, deduplication, and manual folder last");
} finally {
  await browser.close();
}
