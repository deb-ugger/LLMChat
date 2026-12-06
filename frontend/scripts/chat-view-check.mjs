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
  import {ChatView} from "./components/ChatView";
  import {chatModelSelection} from "./chatModels";
  import {conversationMetrics} from "./components/ChatConversationMetrics";
  import {api} from "./api";
  const catalog = [
    {id:"alpha",label:"Alpha",local:false,provider:"API A",configured:true},
    {id:"beta",label:"Beta",local:true,provider:"Ollama",configured:true},
    {id:"excluded",label:"Excluded",local:false,provider:"API C",configured:true},
  ];
  const settings = {model:"alpha",chatModelChoices:'["alpha","beta"]'};
  const statistics = {turns:12,steps:18,totalTokens:531800,usageSteps:17,cacheInputTokens:500000,
    cacheReadTokens:468800,outputTokens:31800,generationTokens:864,generationMs:10000,
    modelTimeMs:399000,context:{model:"alpha",used:33280,limit:64000,inputTokens:31280,outputTokens:2000}};
  const conversation={id:"fixture",title:"对话界面验收",messages:[
    {role:"user",content:"整理一份交付前的检查清单。"}, {role:"assistant",content:"先核对文件版本、关键内容和输出位置。"},
  ],statistics};
  window.fixture = {
    selection:chatModelSelection(settings,"excluded",catalog),
    legacy:chatModelSelection({model:"alpha"},"",catalog),
    metrics:conversationMetrics(statistics,"alpha"),
    otherContext:conversationMetrics(statistics,"beta").context,
    managed:0,
  };
  window.fetch=async(url,init)=>{
    if(String(url).endsWith("/api/chat")){
      window.fixture.request=JSON.parse(init.body);
      return new Response(JSON.stringify({ok:true,conversation}),{headers:{"Content-Type":"application/json"}});
    }
    throw Error("Unexpected request "+url);
  };
  function Fixture(){
    const [model,setModel]=useState("alpha");
    const chosen=chatModelSelection(settings,model,catalog);
    return <div className="chat-layout"><ChatView active conversation={conversation} messages={conversation.messages} hiddenCount={0}
      sending={false} modelBusy={false} sidebarOpen={false} model={model} models={chosen.options}
      onToggleSidebar={()=>{}} onNewChat={()=>{}} onOpenModelSettings={()=>{window.fixture.managed++;}}
      onSelectModel={setModel} onSend={text=>{void api.chat(conversation.id,text,{model,apiUrl:"http://127.0.0.1:11434/v1/chat/completions",apiKey:"fixture"});}}
      onLoadEarlier={async()=>{}}/></div>;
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
  const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await send("Page.enable");
  await send("Page.navigate", { url: pathToFileURL(html).href });
  await until("!!document.querySelector('.chat-metric-actions')");
  const data = await evaluate("window.fixture");
  assert.equal(data.selection.model, "alpha");
  assert.deepEqual(data.selection.options.map(model => model.id), ["alpha", "beta"]);
  assert.deepEqual(data.legacy.options.map(model => model.id), ["alpha"]);
  assert.equal(data.metrics.cachePercent, "93.8%");
  assert.equal(data.metrics.percent, "52%");
  assert.equal(data.otherContext, undefined);

  for (const width of [1500, 920, 530]) {
    await send("Emulation.setDeviceMetricsOverride", { width, height: 860, deviceScaleFactor: 1, mobile: false });
    const geometry = await evaluate(`(()=>{
      const row=document.querySelector(".chat-metric-actions"), buttons=[...row.children], box=row.getBoundingClientRect();
      const lines = new Map();
      for (const button of buttons) {
        const pos=button.getBoundingClientRect(), line=lines.get(pos.top)||[pos.left,pos.right];
        line[0]=Math.min(line[0],pos.left);line[1]=Math.max(line[1],pos.right);lines.set(pos.top,line);
      }
      return {centered:[...lines.values()].every(([left,right])=>Math.abs((left+right-box.left-box.right)/2)<1),
        below:box.top-document.querySelector(".chat-composer").getBoundingClientRect().bottom,overflow:document.documentElement.scrollWidth-innerWidth}
    })()`);
    assert.ok(geometry.centered && geometry.below >= 5 && geometry.overflow === 0, JSON.stringify(geometry));
  }
  const controls = [".chat-metric-button:nth-child(1)", ".chat-metric-button:nth-child(2)", ".chat-metric-button:nth-child(3)"];
  for (let i = 0; i < controls.length; i++) {
    await click(controls[i]);
    await until("!!document.querySelector('.chat-metric-popover')");
    const detail = await evaluate("document.querySelector('.chat-metric-popover').textContent");
    assert.ok(detail.includes(["模型用时", "缓存读取", "最近一次输入"][i]));
    assert.doesNotMatch(detail, /工具调用|工具定义|首 token/);
    assert.equal(await evaluate("document.querySelectorAll('.chat-metric-popover').length"), 1);
  }
  if (process.env.CHAT_VIEW_SCREENSHOT) {
    await send("Emulation.setDeviceMetricsOverride", { width: 1150, height: 710, deviceScaleFactor: 1, mobile: false });
    const screenshot = await send("Page.captureScreenshot", { format: "png", fromSurface: true });
    await writeFile(process.env.CHAT_VIEW_SCREENSHOT, Buffer.from(screenshot.data, "base64"));
  }
  await click(".chat-model");
  await until("!!document.querySelector('.chat-model-picker')");
  assert.equal(await evaluate("document.querySelectorAll('.chat-model-option').length"), 2);
  assert.equal(await evaluate("!!document.querySelector('.chat-metric-popover')"), false);
  const setDraft = evaluate(`(()=>{
    const input=document.querySelector(".chat-composer textarea");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(input,"保留草稿");
    input.dispatchEvent(new Event("input",{bubbles:true}));
    return true;
  })()`);
  await setDraft;
  await click(".chat-model-picker section:last-child .chat-model-option");
  await until("document.querySelector('.chat-model').textContent.includes('Beta')");
  assert.equal(await evaluate("document.querySelector('textarea').value"), "保留草稿");
  assert.equal(await evaluate("window.fixture.managed"), 0);
  await click(".chat-send");
  await until("!!window.fixture.request");
  assert.equal(await evaluate("window.fixture.request.modelOverride.model"), "beta");
  assert.equal(await evaluate("window.fixture.request.content"), "保留草稿");
  await click(".chat-model");
  await until("!!document.querySelector('.chat-model-picker')");
  await click(".chat-manage-models");
  assert.equal(await evaluate("window.fixture.managed"), 1);
  console.log("Chat view checks passed: centered metrics, supported detail rows, model allowlist, draft and selected-model request.");
} finally {
  webSocket?.close();
  if (browser && browser.exitCode === null) {
    browser.kill();
    await new Promise(resolve => browser.once("exit", resolve));
  }
  const dir = await realpath(directory);
  const parent = await realpath(tmpdir());
  assert.ok(dir.startsWith(join(parent, "llmchat-chat-view-")));
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
