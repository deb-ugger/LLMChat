import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const chrome = process.env.CHAT_VIEW_CHROME;
if (!chrome) throw Error("Set CHAT_VIEW_CHROME to the Chromium executable.");
const picker = await readFile(new URL("../src-tauri/src/dsh_model_picker.js", import.meta.url), "utf8");
const directory = await mkdtemp(join(tmpdir(), "llmchat-dsh-picker-"));
const fixture = `
  <meta charset="utf-8">
  <div data-shortcut-modal="settings" style="width:min(100%,650px)">
    <section aria-labelledby="test-interaction"><h3 id="test-interaction">交互与快捷键</h3><div></div></section>
  </div>
  <div data-model-menu>
    <input role="searchbox">
    <div data-menu-group><button role="menuitemradio" id="enabled"><span data-provider-id="p0">Hy-MT2 7B · Q4_K_M · Ollama</span></button></div>
    <div data-menu-group><button role="menuitemradio" id="disabled"><span data-provider-id="p1">Hy-MT2 7B · Q4_K_M · llama.cpp</span></button></div>
  </div>
  <script>
    window.__llmchatDshConfig = {
      selectionPath: "/picker-save",
      picker: {
        entries: Array.from({ length: 15 }, (_, i) => ({
          id: i < 2 ? ["hf.co/tencent/Hy-MT2-7B-GGUF:Q4_K_M", "llama-local-Hy-MT2-7B_3aQ4_5fK_5fM"][i] :
            i === 14 ? "long-model-" + "variant".repeat(30) : "model-" + i,
          label: i < 2 ? "Hy-MT2 7B · Q4_K_M" : "Model " + i,
          source: i % 2 ? "llama.cpp" : "Ollama",
          provider: "p" + i,
        })),
        enabled: ["hf.co/tencent/Hy-MT2-7B-GGUF:Q4_K_M"],
      },
    };
    let savedModels, fail = true, keyboard = [];
    document.querySelector("#enabled").onclick = () => keyboard.push("enabled");
    document.querySelector("#disabled").onclick = () => keyboard.push("disabled");
    navigation.addEventListener("navigate", event => {
      if (!event.canIntercept) return;
      event.preventDefault();
      savedModels = new URL(event.destination.url).searchParams.getAll("model");
      window.__llmchatDshModelPickerSaved(fail ? "模拟保存失败" : null);
    });
  </script>
  <script src="picker.js"></script>
  <script>
    document.addEventListener("DOMContentLoaded", () => {
      try {
        const q = s => document.querySelector(s);
        const count = () => document.querySelectorAll(".llmchat-picker-row").length;
        const check = (condition, label) => { if (!condition) throw Error(label); };
        const save = q("[data-save]");
        const search = q(".llmchat-picker-search");
        const query = text => { search.value = text; search.dispatchEvent(new Event("input")); };
        check(count() === 6 && q("[data-page]").textContent === "1 / 3", "initial page");
        q("[data-next]").click();
        check(q("[data-range]").textContent.includes("7–12"), "page range");
        q("[data-expand]").click();
        check(count() === 15 && q("[data-expand]").textContent === "恢复分页", "show every result");
        const settings = q('[data-shortcut-modal="settings"]');
        settings.style.width = "320px";
        const longId = [...document.querySelectorAll(".llmchat-picker-id")].find(node => node.textContent.startsWith("long-model-"));
        check(longId.scrollWidth <= longId.clientWidth + 1 && settings.scrollWidth <= settings.clientWidth + 1, "long IDs wrap at 320px");
        q("[data-expand]").click();
        query("q4_k_m hy-mt2");
        check(count() === 2, "unordered name and quantization terms");
        query("hf.co/tencent");
        check(count() === 1, "raw repository ID is searchable");
        query("hy-mt2 llama.cpp");
        check(count() === 1 && q(".llmchat-picker-id").textContent.startsWith("llama-local-"), "source search");
        query("");
        [...document.querySelectorAll(".llmchat-picker-sources button")].find(b => b.textContent.startsWith("llama.cpp")).click();
        q('[data-status="unselected"]').click();
        query("q4_k_m");
        check(count() === 1, "source and selection filters compose");
        q(".llmchat-picker-row input").click();
        check(count() === 0 && !save.disabled, "selected model leaves unselected search");
        check(q("#disabled").closest("[data-menu-group]").getClientRects().length === 0, "unsaved changes not applied");
        q("[data-undo]").click();
        check(count() === 1 && save.disabled, "undo restores saved selection");
        q(".llmchat-picker-row input").click();
        save.click();
        check(savedModels.length === 2 && savedModels[1].startsWith("llama-local-"), "native save uses stable IDs");
        check(!save.disabled && q("[data-feedback]").textContent === "模拟保存失败", "failed save keeps draft");
        fail = false;
        save.click();
        check(save.disabled && q("[data-feedback]").textContent === "已保存选择。", "successful save acknowledged");
        check(q("#disabled").closest("[data-menu-group]").getClientRects().length > 0, "saved model appears in menu");
        const menu = q("[data-model-menu]");
        const hiddenGroup = document.createElement("div");
        hiddenGroup.dataset.menuGroup = "";
        hiddenGroup.innerHTML = '<button type="button" role="menuitemradio" data-highlighted><span data-provider-id="p2">Never choose</span></button>';
        hiddenGroup.firstElementChild.onclick = () => keyboard.push("hidden");
        menu.append(hiddenGroup);
        q('[role="searchbox"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        check(keyboard.join() === "enabled", "keyboard excludes disabled matches");
        q('[role="searchbox"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
        check(keyboard.join() === "enabled,enabled", "Tab excludes disabled matches");
        q("#enabled").closest("[data-menu-group]").remove();
        q("#disabled").closest("[data-menu-group]").remove();
        queueMicrotask(() => {
          document.body.dataset.result = q(".llmchat-model-search-empty")?.textContent === "没有匹配的已启用模型" ? "passed" : "empty menu hint";
        });
      } catch (error) { document.body.dataset.result = "failed: " + error.message; }
    });
  </script>`;

try {
  // Give the real save code a resolvable origin without changing its navigation behavior.
  const server = createServer((req, res) => {
    res.setHeader("Content-Type", req.url === "/picker.js" ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8");
    res.end(req.url === "/picker.js" ? picker : "<!doctype html>" + fixture);
  });
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const child = spawn(chrome, [
      "--headless", "--disable-gpu", "--disable-background-networking", "--no-first-run", "--disable-extensions",
      "--dump-dom", "--virtual-time-budget=2000", "--user-data-dir=" + join(directory, "chrome"),
      "http://127.0.0.1:" + server.address().port + "/",
    ], { windowsHide: true });
    let dom = "", errorLog = "";
    child.stdout.setEncoding("utf8").on("data", data => dom += data);
    child.stderr.setEncoding("utf8").on("data", data => errorLog += data);
    const exit = await new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("close", resolve);
    });
    assert.equal(exit, 0, errorLog);
    assert.equal(dom.match(/<body data-result="([^"]+)"/)?.[1], "passed");
    console.log("DSH model catalog and picker checks passed.");
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
} finally {
  await rm(directory, { recursive: true, force: true });
}
