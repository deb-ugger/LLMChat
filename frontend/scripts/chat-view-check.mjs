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
  import {chatModelCatalog,chatModelSelection} from "./chatModels";
  import {localModelConnectionError,prepareLocalModelService} from "./localModelService";
  import {saveLocalModelProfiles} from "./modelPresets";
  import {conversationMetrics} from "./components/ChatConversationMetrics";
  import {api} from "./api";
  import {recognizeImageWithModel} from "./ocr/modelImageOcr";
  const llamaModel = "llama-local-Qwen4-35B-A3B-UD-Q4-K-M";
  const llamaUrl = "http://127.0.0.1:17814/v1/chat/completions";
  const local = {[llamaModel]:{apiUrl:llamaUrl,apiKey:"",runtime:"llama.cpp",vision:true}};
  saveLocalModelProfiles(local);
  localStorage.setItem("llmchat-llama-cpp-directory","E:/Models");
  localStorage.setItem("llmchat-llama-cpp-slots","2");
  localStorage.setItem("llmchat-llama-cpp-context","4096");
  const settings = {model:"alpha",apiUrl:"",apiKey:"",chatModelChoices:JSON.stringify(["alpha",llamaModel])};
  const catalog = [
    {id:"alpha",label:"Alpha",local:false,provider:"API A",configured:true},
    ...chatModelCatalog(settings,[],local,{}).filter(option=>option.id===llamaModel),
    {id:"excluded",label:"Excluded",local:false,provider:"API C",configured:true},
  ];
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
    otherContext:conversationMetrics(statistics,llamaModel).context,
    serviceCalls:[],
    localError:localModelConnectionError(Object.assign(Error("无法连接本地模型服务 127.0.0.1:17814。请检查该模型的服务地址和运行状态。"),
      {code:"LLM_LOCAL_CONNECTION_FAILED"}),"llama.cpp"),
    managed:0,
  };
  let running=false;
  window.__TAURI_INTERNALS__={invoke:async(command,args)=>{
    window.fixture.serviceCalls.push({command,args});
    if(command==="llama_cpp_status")return {running,runtime:running?{model:llamaModel,state:"loaded"}:null};
    if(command==="llama_cpp_start"){
      await new Promise(resolve=>{window.fixture.finishStart=resolve;});
      running=true;
      return;
    }
    if(command==="ollama_runtime_status")return {running:false,models:[]};
    if(command==="ollama_service_start")return;
    throw Error(command);
  }};
  window.fixture.prepare=async connection=>{
    const statuses=[];
    window.isTauri=true;
    try{await prepareLocalModelService(connection,message=>statuses.push(message));}
    finally{window.isTauri=false;}
    return statuses;
  };
  async function picture(){
    const canvas=document.createElement("canvas");
    canvas.width=96;canvas.height=48;
    const ctx=canvas.getContext("2d");
    ctx.fillText("SAVE",10,22);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/png"));
    return new File([blob],"save.png",{type:"image/png"});
  }
  window.fixture.selectPicture=async()=>{
    const data=new DataTransfer();
    data.items.add(await picture());
    const input=document.querySelector(".chat-composer input[type=file]");
    input.files=data.files;
    input.dispatchEvent(new Event("change",{bubbles:true}));
  };
  window.fixture.recognize=async()=>{
    return recognizeImageWithModel({model:llamaModel,apiUrl:llamaUrl,apiKey:""},llamaModel,await picture(),new AbortController().signal,()=>{});
  };
  window.fetch=async(url,init)=>{
    if(String(url).endsWith("/api/chat")){
      window.fixture.request=JSON.parse(init.body);
      await new Promise(resolve=>{window.fixture.finishReply=resolve;});
      const request=window.fixture.request;
      const messages=request.image?[...conversation.messages,{role:"user",content:request.content,image:request.image}]:conversation.messages;
      return Response.json({ok:true,conversation:{...conversation,messages}});
    }
    if(String(url).endsWith("/api/game-images/model")){
      window.fixture.ocrRequest=JSON.parse(init.body);
      return Response.json({content:JSON.stringify({regions:[{text:"SAVE",confidence:93,x0:100,y0:250,x1:500,y1:750}]})});
    }
    throw Error("Unexpected request "+url);
  };
  function Fixture(){
    const [model,setModel]=useState("alpha");
    const [pending,setPending]=useState(false);
    const [status,setStatus]=useState("");
    const [messages,setMessages]=useState(conversation.messages);
    async function send(text,image){
      const connection={model,apiUrl:llamaUrl,apiKey:"fixture"};
      setPending(true);
      window.isTauri=true;
      try{await prepareLocalModelService(connection,setStatus);}
      finally{window.isTauri=false;}
      const response=await api.chat(conversation.id,text,connection,{image,acceptsImages:model===llamaModel});
      setMessages(response.conversation.messages);
      setPending(false);
    }
    const chosen=chatModelSelection(settings,model,catalog);
    return <div className="chat-layout"><ChatView active conversation={conversation} messages={messages} hiddenCount={0}
      sending={pending} sendingStatus={status} modelBusy={false} sidebarOpen={false} model={model} models={chosen.options}
      onToggleSidebar={()=>{}} onNewChat={()=>{}} onOpenModelSettings={()=>{window.fixture.managed++;}}
      resolveModel={id=>({model:id,apiUrl:llamaUrl,apiKey:""})} agent={false} onAgentChange={()=>{}}
      onSelectModel={setModel} onSend={(text,image)=>{void send(text,image);}}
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
  const llamaModel = "llama-local-Qwen4-35B-A3B-UD-Q4-K-M";
  const llamaUrl = "http://127.0.0.1:17814/v1/chat/completions";
  assert.deepEqual(data.selection.options.map(model => model.id), ["alpha", llamaModel]);
  assert.deepEqual(data.legacy.options.map(model => model.id), ["alpha"]);
  assert.equal(data.metrics.cachePercent, "93.8%");
  assert.equal(data.metrics.percent, "52%");
  assert.equal(data.otherContext, undefined);
  assert.equal(await evaluate("document.querySelector('.chat-attach-image').disabled"), true);
  assert.match(data.localError, /^无法连接 llama\.cpp 服务 127\.0\.0\.1:17814/);
  assert.doesNotMatch(data.localError, /Ollama/);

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
  await click(".dsh-ordinary-chat .chat-model[data-chat-popup-trigger]");
  await until("!!document.querySelector('.chat-model-picker')");
  assert.equal(await evaluate("document.querySelectorAll('.chat-model-option').length"), 2);
  assert.equal(await evaluate("document.querySelector('.chat-model-option .app-status-badge').textContent"), "llama.cpp");
  assert.equal(await evaluate("document.querySelector('.chat-model-option-label > span:first-child').textContent"), "Qwen4-35B-A3B-UD-Q4-K-M");
  assert.equal(await evaluate("!!document.querySelector('.chat-metric-popover')"), false);
  const setDraft = evaluate(`(()=>{
    const input=document.querySelector(".dsh-ordinary-chat .chat-composer textarea");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(input,"保留草稿");
    input.dispatchEvent(new Event("input",{bubbles:true}));
    return true;
  })()`);
  await setDraft;
  await click(".chat-model-picker section:last-child .chat-model-option");
  await until("document.querySelector('.dsh-ordinary-chat .chat-model').textContent.includes('Qwen4-35B-A3B-UD-Q4-K-M')");
  assert.equal(await evaluate("document.querySelector('.dsh-ordinary-chat textarea').value"), "保留草稿");
  assert.equal(await evaluate("window.fixture.managed"), 0);
  await click(".dsh-ordinary-chat .chat-send");
  await until("document.querySelector('.chat-thinking')?.textContent.includes('正在启动 llama.cpp')");
  assert.equal(await evaluate("!!window.fixture.request"), false);
  assert.deepEqual(await evaluate("window.fixture.serviceCalls"), [
    { command: "llama_cpp_status", args: { port: 17814 } },
    { command: "llama_cpp_start", args: { port: 17814, directory: "E:/Models", contextSize: 4096, slots: 2, reuseRunning: true } },
  ]);
  await evaluate("window.fixture.finishStart()");
  await until("!!window.fixture.request && document.querySelector('.chat-thinking')?.textContent.includes('正在加载模型')");
  await evaluate("window.fixture.finishReply()");
  await until("!document.querySelector('.chat-thinking')");
  assert.equal(await evaluate("window.fixture.request.modelOverride.model"), llamaModel);
  const connection = (model, apiUrl) => JSON.stringify({ model, apiUrl, apiKey: "" });
  assert.deepEqual(await evaluate("window.fixture.prepare(" + connection(llamaModel, llamaUrl) + ")"), ["正在检查 llama.cpp 服务…", ""]);
  assert.deepEqual(await evaluate("window.fixture.prepare(" + connection(llamaModel, "http://127.0.0.1:17824/v1/chat/completions") + ")"), []);
  assert.deepEqual(await evaluate("window.fixture.prepare(" + connection("qwen3.5:latest", "http://127.0.0.1:11434/v1/chat/completions") + ")"),
    ["正在检查 Ollama 服务…", "正在启动 Ollama…", "正在加载模型…"]);
  assert.equal(await evaluate("window.fixture.serviceCalls.filter(row=>row.command==='llama_cpp_start').length"), 1);
  assert.equal(await evaluate("window.fixture.request.content"), "保留草稿");
  assert.equal(await evaluate("document.querySelector('.chat-attach-image').disabled"), false);
  await evaluate("window.fixture.selectPicture()");
  await until("!!document.querySelector('.chat-image-draft img')");
  await click(".dsh-ordinary-chat .chat-send");
  await until("!!window.fixture.request.image && !!document.querySelector('.chat-thinking')");
  assert.match(await evaluate("window.fixture.request.image"), /^data:image\/jpeg;base64,/);
  assert.equal(await evaluate("window.fixture.request.acceptsImages"), true);
  await evaluate("window.fixture.finishReply()");
  await until("!!document.querySelector('.chat-message-image') && !document.querySelector('.chat-thinking')");
  const lines = await evaluate("window.fixture.recognize()");
  assert.deepEqual(lines, [{text:"SAVE",confidence:93,x0:9.6,y0:12,x1:48,y1:36}]);
  assert.equal(await evaluate("window.fixture.ocrRequest.gameModelRole"), "recognize");
  assert.match(await evaluate("window.fixture.ocrRequest.image"), /^data:image\/png;base64,/);
  await click(".dsh-ordinary-chat .chat-model[data-chat-popup-trigger]");
  await until("!!document.querySelector('.chat-model-picker')");
  await click(".chat-manage-models");
  assert.equal(await evaluate("window.fixture.managed"), 1);
  console.log("Chat view checks passed: centered metrics, supported detail rows, model allowlist, draft, runtime badges, on-demand model service, image attachments and shared OCR requests.");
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
