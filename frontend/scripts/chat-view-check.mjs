import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const chrome = process.env.CHAT_VIEW_CHROME;
if (!chrome) throw new Error("Set CHAT_VIEW_CHROME to the Chromium executable.");
const src = fileURLToPath(new URL("../src", import.meta.url));
const directory = await mkdtemp(join(tmpdir(), "llmchat-chat-view-"));
const fixture = `
  import {createRoot} from "react-dom/client";
  import {useState} from "react";
  import {DshWorkbench} from "./components/DshWorkbench";
  const models = [
    {id:"local",label:"本机视觉模型",local:true,provider:"llama.cpp",configured:true,vision:true},
    {id:"pretends-local",label:"其他模型",local:true,provider:"测试",configured:true},
  ];
  const localUrl = "http://127.0.0.1:18847/v1/chat/completions";
  const resolve = model => ({model,apiKey:"",apiUrl:model==="local"?localUrl:"https://example.com/v1/chat/completions"});
  window.isTauri=true;
  window.fixture={calls:[]};
  window.__TAURI_INTERNALS__={invoke:async (command,args)=>{
    window.fixture.calls.push({command,args});
    if(command==="dsh_prepare_workbench") await new Promise(resolve=>{window.fixture.ready=resolve;});
  }};
  function Fixture() {
    const [active,setActive]=useState(true);
    window.fixture.active=setActive;
    return <div style={{width:"100%",height:"100%"}}>
      <DshWorkbench active={active} visible={active} models={models} selectedModel="local" resolveModel={resolve}/>
    </div>;
  }
  createRoot(document.getElementById("root")).render(<Fixture/>);
`;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let browser;
let webSocket;
try {
  await build({ stdin: { contents: fixture, resolveDir: src, loader: "tsx" }, jsx: "automatic", bundle: true,
    outfile: join(directory, "chat.js"), external: ["fs", "path", "crypto"], logLevel: "error",
    define: { "import.meta.env.VITE_API_BASE": '""', "import.meta.env.DEV": "false", "process.env.NODE_ENV": '"production"' } });
  const styles = await Promise.all(["foundation.css", "controls.css"].map(file => readFile(join(src, "styles", file), "utf8")));
  await writeFile(join(directory, "chat.css"), styles.join("\n"));
  const html = join(directory, "index.html");
  await writeFile(html, '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="chat.css"><style>#root{height:100dvh;display:flex}</style><div id="root"></div><script src="chat.js"></script></html>');
  const profile = join(directory, "profile");
  browser = spawn(chrome, ["--headless=new", "--disable-background-networking", "--no-first-run",
    "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0", "--user-data-dir=" + profile, "about:blank"],
  { windowsHide: true, stdio: "ignore" });
  let page;
  for (let retry = 0; retry < 80 && !page; retry++) {
    try {
      const port = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split(/\r?\n/)[0];
      const response = await fetch("http://127.0.0.1:" + port + "/json/list");
      page = (await response.json()).find(target => target.type === "page");
    } catch {}
    if (!page) await sleep(70);
  }
  assert.ok(page, "Chromium has a test page");
  webSocket = new WebSocket(page.webSocketDebuggerUrl);
  let serial = 0;
  const requests = new Map();
  webSocket.onmessage = ({ data }) => {
    const answer = JSON.parse(data);
    const request = requests.get(answer.id);
    if (!request) return;
    requests.delete(answer.id);
    if (answer.error) request.reject(Error(answer.error.message));
    else request.resolve(answer.result);
  };
  await new Promise((resolve, reject) => {
    webSocket.onopen = resolve;
    webSocket.onerror = reject;
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial;
    requests.set(id, { resolve, reject });
    webSocket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async expression => {
    const reply = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (reply.exceptionDetails) throw Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
    return reply.result.value;
  };
  const until = async expression => {
    for (let i = 0; i < 60; i++) {
      if (await evaluate(expression)) return;
      await sleep(26);
    }
    throw Error("Preview state was not reached: " + expression);
  };
  await send("Page.enable");
  await send("Page.navigate", { url: pathToFileURL(html).href });
  await until("typeof window.fixture?.ready === 'function'");
  assert.match(await evaluate("document.querySelector('.dsh-workbench').innerText"), /正在启动 DSH 本地工作区/);
  assert.deepEqual(await evaluate("window.fixture.calls[0]"), {
    command: "dsh_prepare_workbench",
    args: {models:[{model:"local",apiKey:"",apiUrl:"http://127.0.0.1:18847/v1/chat/completions",
      label:"本机视觉模型",vision:true,contextWindow:8192}]},
  });
  assert.equal(await evaluate("window.fixture.calls.some(row=>row.command==='dsh_layout_workbench' && row.args.bounds)"), false);
  await evaluate("window.fixture.ready()");
  await until("window.fixture.calls.some(row=>row.command==='dsh_layout_workbench' && row.args.bounds)");
  for (const width of [1200, 530]) {
    await send("Emulation.setDeviceMetricsOverride", {width,height:820,deviceScaleFactor:1,mobile:false});
    await until("Math.abs((window.fixture.calls.filter(row=>row.args.bounds).at(-1)?.args.bounds.width || 0) - " + width + ") <= 16");
    const bounds=await evaluate("window.fixture.calls.filter(row=>row.args.bounds).at(-1).args.bounds");
    assert.ok(bounds.height>780 && bounds.width<=width,JSON.stringify(bounds));
  }
  await evaluate("window.fixture.active(false)");
  await until("window.fixture.calls.some(row=>row.command==='dsh_layout_workbench' && row.args.bounds===null)");
  assert.equal(await evaluate("document.querySelectorAll('.chat-composer,.dsh-chat-mode').length"), 0);
  assert.equal(await evaluate("window.fixture.calls.some(row=>row.command==='dsh_open_workbench')"), false);
  console.log("DSH module checks passed: local model selection, image capability, main-panel bounds, no browser launcher.");
} finally {
  if (browser && browser.exitCode === null && browser.signalCode === null) {
    const exited = new Promise(resolve => browser.once("exit", resolve));
    if (webSocket?.readyState === WebSocket.OPEN) {
      webSocket.send(JSON.stringify({ id: 0, method: "Browser.close" }));
      await Promise.race([exited, sleep(3000)]);
    }
    if (browser.exitCode === null && browser.signalCode === null) browser.kill();
    await exited;
  }
  webSocket?.close();
  const dir = await realpath(directory);
  const parent = await realpath(tmpdir());
  assert.ok(dir.startsWith(join(parent, "llmchat-chat-view-")));
  await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
}
