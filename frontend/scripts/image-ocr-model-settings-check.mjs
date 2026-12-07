import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const chrome = process.env.CHAT_VIEW_CHROME;
if (!chrome) throw new Error("Set CHAT_VIEW_CHROME to the Chromium executable.");
const src = fileURLToPath(new URL("../src/", import.meta.url));
const dir = await mkdtemp(join(tmpdir(), "llmchat-image-vision-"));
const component = `
  import { createRoot } from "react-dom/client";
  import { useState } from "react";
  import { ImageOcrVisionSettings } from "./components/ImageOcrVisionSettings";
  import { loadImageRecognition, saveImageRecognition, imageVisionModels, useImageVisionCatalog } from "./ocr/imageRecognition";
  import "./styles/settings.css";
  const renamed = "hf.co/team/scan-reader:Q4_K_M";
  const textOnly = "qwen3-vl:2b-instruct";
  const local = "llama-local-HunyuanOCR-1.5-Q8";
  const profiles = {
    [renamed]: {apiUrl:"http://localhost:11434/v1/chat/completions",apiKey:""},
    [textOnly]: {apiUrl:"http://127.0.0.1:11434/v1/chat/completions",apiKey:""},
  };
  const options = [
    { id:renamed,label:renamed,provider:"Ollama",visionOcr:false,configured:true },
    { id:textOnly,label:textOnly,provider:"Ollama",visionOcr:true,configured:true },
    { id:local,label:"HunyuanOCR 1.5 Q8",provider:"llama.cpp",visionOcr:true,configured:true },
    { id:"gemma-unknown",label:"Gemma 未确认",provider:"自定义 API",visionOcr:false,configured:true },
    ...Array.from({length:6},(_,i) => ({id:"llama-local-qwen-vl-"+i,label:"Qwen VL "+i,provider:"llama.cpp",visionOcr:true,configured:true})),
  ];
  Object.defineProperty(window,"isTauri",{value:true});
  const requests = [];
  window.__TAURI_INTERNALS__ = { invoke(command,args) {
    requests.push([command,args]);
    return Promise.resolve({ [renamed]:true, [textOnly]:false });
  }};
  localStorage.clear();
  localStorage.setItem("llmchat-ocr-vision-model",local);
  function Fixture() {
    const [preference,setPreference] = useState(loadImageRecognition);
    const catalog = useImageVisionCatalog(options,profiles);
    return <ImageOcrVisionSettings active models={catalog.models} detect={catalog.detect} current={preference.model}
      onSave={model => { const next = {...preference,model}; saveImageRecognition(next); setPreference(next); }} />;
  }
  createRoot(document.getElementById("fixture")).render(<Fixture />);
  function test() {
    const q = s => document.querySelector(s);
    const check = (ok,message) => { if (!ok) throw Error(message); };
    const reactChange = (input,value) => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),"value").set.call(input,value);
      input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input",{bubbles:true}));
    };
    const next = fn => setTimeout(() => { try { fn(); } catch(e) { document.body.dataset.result=e.message; } }, 30);
    function run() {
      check(requests.length === 1 && requests[0][0] === "ollama_model_vision", "automatic metadata probe");
      check(requests[0][1].host === "127.0.0.1" && requests[0][1].models.length === 2, "group same local Ollama origin");
      check(loadImageRecognition().useVision && loadImageRecognition().model === local,"legacy OCR preference");
      const stored = imageVisionModels(options,profiles);
      check(stored.some(x => x.id === renamed && !x.needsDetection) && !stored.some(x => x.id === textOnly),"metadata overrides name guessing");
      check(q(".ocr-vision-current strong").textContent.includes("HunyuanOCR"),"current model visible");
      check(q(".ocr-vision-footer").textContent.includes("共 8 个模型"),"page count");
      const fixture = q("#fixture"), row = q(".ocr-vision-model");
      fixture.style.width = "320px";
      check(getComputedStyle(row).display === "grid" && getComputedStyle(q(".ocr-vision-search")).flexDirection === "row" &&
        row.querySelector("input").getBoundingClientRect().right < row.querySelector("strong").getBoundingClientRect().left &&
        fixture.scrollWidth <= fixture.clientWidth + 1, "compact layout at 320 pixels");
      fixture.style.width = "";
      reactChange(q("select"),"Ollama");
      reactChange(q("input[type=search]"),"team q4_k_m");
      next(() => {
        const radios = document.querySelectorAll("input[type=radio]");
        check(radios.length === 1 && q(".ocr-vision-model code").textContent === renamed,"source filter and full searchable ID");
        radios[0].click();
        next(() => {
          q(".settings-panel-save").click();
          next(() => {
            check(loadImageRecognition().model === renamed && loadImageRecognition().useVision,"save model preserves recognition mode");
            check(q(".ocr-vision-current strong").textContent.includes("scan-reader"),"saved choice visible");
            document.body.dataset.result = "passed";
          });
        });
      });
    }
    next(run);
  }
  if (location.hash === "#test") setTimeout(test,150);
`;

const args = ["--headless", "--disable-gpu", "--disable-background-networking", "--no-first-run", "--disable-extensions"];
async function runChrome(options) {
  const child = spawn(chrome, args.concat(options), { windowsHide: true });
  let output = "", errors = "";
  child.stdout.setEncoding("utf8").on("data", value => output += value);
  child.stderr.setEncoding("utf8").on("data", value => errors += value);
  const code = await new Promise((resolve, reject) => { child.on("error", reject); child.on("close", resolve); });
  assert.equal(code, 0, errors);
  return output;
}

try {
  await build({ stdin: { contents: component, loader: "tsx", resolveDir: src }, jsx: "automatic", bundle: true,
    outfile: join(dir, "fixture.js"), define: { "import.meta.env": "{}" } });
  const html = join(dir, "index.html");
  await writeFile(html, `<!doctype html><meta charset="utf-8">
    <link rel="stylesheet" href="fixture.css"><style>
      body{margin:20px;background:#efede4;font:15px/1.45 "Segoe UI","Microsoft YaHei UI",sans-serif;color:#242018}
      #fixture{max-width:872px;margin:auto}
      :root{--space-2:8px;--space-3:12px;--radius-sm:7px;--bg:#fbf9f2;--text-muted:#655e50;--fs-caption:13px;--border:#ddd5c2;--border-strong:#ac9c82;--accent-soft:#eae2d2;--accent:#765737;--action-primary-bg:#65472f}
      .settings-card{background:var(--bg);border:1px solid var(--border);border-radius:9px;padding:18px}
      button,select,input{font:inherit} button,select{padding:6px 11px;border-radius:6px;border:1px solid var(--border);background:var(--bg)}
      label:has(>input[type=search])>input{min-height:36px} .settings-panel-save:not(:disabled){background:var(--action-primary-bg);color:#fff9f0}
    </style><div id="fixture"></div><script src="fixture.js"></script>`);
  const address = pathToFileURL(html).href;
  const result = await runChrome(["--dump-dom", "--virtual-time-budget=2300", "--user-data-dir=" + join(dir, "test"), address + "#test"]);
  assert.equal(result.match(/<body data-result="([^"]+)"/)?.[1], "passed");
  if (process.env.OCR_VISION_SCREENSHOT) await runChrome(["--window-size=980,680", "--virtual-time-budget=1600",
    "--screenshot=" + process.env.OCR_VISION_SCREENSHOT, "--user-data-dir=" + join(dir, "preview"), address]);
  console.log("Image OCR model setup, detection and preference checks passed.");
} finally {
  await rm(dir, { recursive: true, force: true });
}
