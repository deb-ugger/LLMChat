import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const fixture = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL("../src", import.meta.url)),
    loader: "tsx",
    contents: `
      import { StrictMode, useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { ConfirmDialogHost, confirmAction } from './components/ConfirmDialog';
      import { GameDialog } from './components/GameActionConfirm';
      import { LlamaCppServiceControl } from './components/LlamaCppServiceControl';
      import { OllamaServiceControl } from './components/OllamaServiceControl';
      import './styles.css';
      window.answers = [];
      window.commands = [];
      window.isTauri = true;
      window.__TAURI_INTERNALS__ = {
        invoke: async (command, args) => {
          if (command === 'ollama_service_status') return true;
          if (command === 'llama_cpp_status') return { running: true, managed: true };
          window.commands.push([command, args]);
          if (command === 'ollama_service_stop') {
            await new Promise(resolve => { window.completeStop = resolve; });
          }
        },
      };
      function App() {
        const [open, setOpen] = useState(false);
        return <>
          <button onClick={() => {
            void confirmAction({ title: '第一项', description: '删除后无法恢复。', tone: 'danger' }).then(value => window.answers.push(value));
            void confirmAction({ title: '第二项' }).then(value => window.answers.push(value));
          }}>连续确认</button>
          <button onClick={() => setOpen(true)}>应用配置</button>
          {open && <GameDialog className="game-test-apply-confirm" title="部分配置无法应用" description="两个步骤正在运行。" onCancel={() => setOpen(false)}>
            <button className="game-confirm-cancel" autoFocus onClick={() => setOpen(false)}>取消</button>
            <button className="game-confirm-primary" onClick={() => setOpen(false)}>确认应用</button>
          </GameDialog>}
          <OllamaServiceControl apiUrl="http://127.0.0.1:11434" directory="E:/models" notify={() => {}} />
          <LlamaCppServiceControl apiUrl="http://127.0.0.1:17814" directory="E:/models" contextSize={8192} active notify={() => {}} />
          <ConfirmDialogHost />
        </>;
      }
      createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>);
    `,
  },
  bundle: true,
  platform: "browser",
  format: "iife",
  jsx: "automatic",
  outfile: "confirm-fixture.js",
  write: false,
  plugins: [{
    name: "test-service-settings",
    setup(builder) {
      builder.onLoad({ filter: /gameModelPerformance\.ts$/ }, () => ({ contents: "export const maximumModelConcurrency = () => 4;" }));
      builder.onLoad({ filter: /gameLlamaReview\.ts$/ }, () => ({ contents: "export const localLlamaCppUrl = url => url;" }));
    },
  }],
});

const { chromium } = createRequire(import.meta.url)(process.env.GAME_FLOW_TEST_PLAYWRIGHT || "playwright");
const browser = await chromium.launch({ executablePath: process.env.GAME_FLOW_TEST_EXECUTABLE, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  await page.route("http://confirm-dialog.test/", route => route.fulfill({
    contentType: "text/html",
    body: "<div id='root'></div>",
  }));
  await page.goto("http://confirm-dialog.test/");
  await page.addStyleTag({ content: fixture.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: fixture.outputFiles.find(file => file.path.endsWith(".js")).text });

  const lastAction = dialog => dialog.locator("footer button").last();
  const queueButton = page.getByRole("button", { name: "连续确认" });
  await queueButton.click();
  const first = page.getByRole("dialog", { name: "第一项" });
  await first.waitFor();
  assert.equal(await lastAction(first).textContent(), "取消");
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "取消");
  await page.keyboard.press("Escape");
  const second = page.getByRole("dialog", { name: "第二项" });
  await second.waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "取消");
  await second.getByRole("button", { name: "确认", exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.answers), [false, true]);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "连续确认");

  await page.getByRole("button", { name: "应用配置", exact: true }).click();
  const apply = page.getByRole("dialog", { name: "部分配置无法应用" });
  await apply.waitFor();
  assert.equal(await lastAction(apply).textContent(), "取消");
  assert.ok((await lastAction(apply).boundingBox()).x > (await apply.getByRole("button", { name: "确认应用" }).boundingBox()).x);
  await apply.getByRole("button", { name: "关闭确认窗口" }).click();

  await page.getByRole("button", { name: "关闭 Ollama 服务" }).click();
  const ollama = page.getByRole("dialog", { name: "关闭 Ollama 服务" });
  await ollama.getByRole("checkbox", { name: "启用代理" }).check();
  await ollama.getByRole("textbox", { name: "代理地址（HTTP / HTTPS）" }).fill("http://127.0.0.1:8080");
  const palettes = new Set();
  for (const theme of ["paper", "mist", "forest", "ink"]) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    const palette = await ollama.evaluate(dialog => {
      const colors = getComputedStyle(dialog);
      const primary = getComputedStyle(dialog.querySelector(".game-confirm-primary"));
      const danger = getComputedStyle(dialog.querySelector(".game-confirm-accept"));
      return [colors.backgroundColor, primary.backgroundColor, primary.color, danger.color];
    });
    assert.notEqual(palette[1], palette[2]);
    assert.notEqual(palette[1], palette[0]);
    palettes.add(JSON.stringify(palette));
  }
  assert.equal(palettes.size, 4);
  for (const width of [900, 320]) {
    await page.setViewportSize({ width, height: 700 });
    const shell = await ollama.boundingBox();
    assert.ok(shell.x >= 0 && shell.x + shell.width <= width);
    assert.equal(await lastAction(ollama).textContent(), "取消");
    assert.ok(Math.abs(shell.x + shell.width - await lastAction(ollama).evaluate(el => el.getBoundingClientRect().right) - 25) < 2);
  }
  await ollama.getByRole("button", { name: "关闭服务", exact: true }).click();
  await page.waitForFunction(() => typeof window.completeStop === "function");
  assert.equal(await lastAction(ollama).isDisabled(), true);
  await page.keyboard.press("Escape");
  assert.equal(await ollama.isVisible(), true);
  await page.evaluate(() => window.completeStop());
  await ollama.waitFor({ state: "hidden" });

  const manageLlama = page.getByRole("button", { name: "管理 llama.cpp 服务", exact: true });
  await manageLlama.click();
  const llama = page.getByRole("dialog", { name: "管理 llama.cpp 服务" });
  await lastAction(llama).click();
  assert.deepEqual(await page.evaluate(() => window.commands.map(([command]) => command)), ["ollama_service_stop"]);
  await manageLlama.click();
  await llama.getByRole("button", { name: "重启服务" }).click();
  await llama.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.commands[1][1].restart), true);
  console.log("PASS confirmation queue, keyboard and focus, service actions, four themes, 320px and 900px layouts");
} finally {
  await browser.close();
}
