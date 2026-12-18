import { createInterface } from "node:readline";

const endpoints = new Map(Object.entries(JSON.parse(process.env.LLMCHAT_DSH_MODEL_ENDPOINTS)));
const compactionHeader = "x-llmchat-local-compaction";
const fetchModel = globalThis.fetch.bind(globalThis);
const starts = new Map();
const replies = new Map();
let nextId = 0;

function riskyOperation(exec) {
  const args = exec.arguments ?? {};
  const command = typeof args === "string" ? args : args.command ?? args.cmd ?? args.script ?? args.code ?? args.commands;
  const text = typeof command === "string" ? command : JSON.stringify(command ?? args);
  if (/\b(?:curl(?:\.exe)?|wget(?:\.exe)?|Invoke-WebRequest|Invoke-RestMethod|iwr|irm|Download(?:String|File|Data)|Start-BitsTransfer|bitsadmin|certutil|Invoke-Expression|iex|schtasks(?:\.exe)?|Register-ScheduledTask|New-Service|Set-MpPreference|Add-MpPreference|FromBase64String)\b|\\CurrentVersion\\Run(?:Once)?\b|[\\/]Startup[\\/]|-(?:enc|encodedcommand)\s/i.test(text)
    || (command != null && /https?:\/\/|(?:^|\s)(?:cmd(?:\.exe)?\s+\/c|powershell(?:\.exe)?|pwsh(?:\.exe)?)\s/i.test(text))) {
    return text;
  }
}

export function apply(ctx) {
  ctx.on("tools/execute", async (exec, next) => {
    const risk = riskyOperation(exec);
    await waitForStart(askHost({ tool: exec.name, risk }), exec.signal);
    exec.signal?.throwIfAborted();
    return next();
  });
  ctx.on("llm-pi-ai/request-headers", (request, headers, next) => {
    if (request.purpose === "compaction" && request.provider.startsWith("llmchat-local-")) {
      headers.set(compactionHeader, "1");
    }
    return next();
  });
}

if (endpoints.size) {
  const input = createInterface({ input: process.stdin });
  input.on("line", line => {
    let response;
    try { response = JSON.parse(line); } catch { return; }
    const finish = replies.get(response.id);
    if (finish) finish(response.error, response.offline);
  });
  input.on("close", () => {
    for (const finish of replies.values()) finish("LLMChat 的本地模型服务管理已关闭");
  });
}

function askHost(request) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    const finish = (error, offline) => {
      clearTimeout(timer);
      replies.delete(id);
      if (error) reject(new Error(error));
      else resolve(offline);
    };
    const timer = setTimeout(() => finish("等待本地模型服务或安全检查超时"), request.risk ? 300000 : 30000);
    replies.set(id, finish);
    process.stdout.write("llmchat-dsh-model-start: " + JSON.stringify({ id, ...request }) + "\n");
  });
}

function requestStart(index) {
  let pending = starts.get(index);
  if (!pending) {
    pending = askHost({ index }).finally(() => starts.delete(index));
    starts.set(index, pending);
  }
  return pending;
}

function connectionRefused(error) {
  if (error?.code === "ECONNREFUSED") return true;
  if (Array.isArray(error?.errors)) return error.errors.length > 0 && error.errors.every(connectionRefused);
  return error?.cause ? connectionRefused(error.cause) : false;
}

function waitForStart(pending, signal) {
  if (!signal) return pending;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

async function prepareModelRequest(input, init, index, signal) {
  const body = init?.body ?? (input instanceof Request ? await input.clone().text() : undefined);
  const request = JSON.parse(typeof body === "string" ? body : await new Response(body).text());
  if (!Array.isArray(request?.messages)) {
    if (request?.tools?.length) throw new Error("无法核对本地工具请求");
    return init;
  }
  if (typeof request.model !== "string" || !request.model) throw new Error("缺少本地模型标识");
  const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
  if (headers.has(compactionHeader)) {
    // A checkpoint cannot call tools. Replaying the old prompt and tool schemas can make
    // the checkpoint larger than the conversation that the server already rejected.
    headers.delete(compactionHeader);
    delete request.tools;
    delete request.tool_choice;
    request.messages = request.messages.filter(message => message.role !== "system" && message.role !== "developer");
  }
  // pi-ai uses a cloud-provider margin that can reduce an 8K local model to a one-token reply.
  // The local server knows the effective slot size and budgets the response itself.
  delete request.max_completion_tokens;
  delete request.max_tokens;
  const offline = await waitForStart(askHost({ index, model: request.model, tools: !!(request.tools?.length || request.functions?.length) }), signal);
  headers.delete("content-length");
  return { ...init, ...(offline && { redirect: "error" }), headers, body: JSON.stringify(request) };
}

globalThis.fetch = async (input, init) => {
  let endpoint;
  try { endpoint = new URL(input instanceof Request ? input.url : input).href; }
  catch { return fetchModel(input, init); }
  const index = endpoints.get(endpoint);
  const method = init?.method ?? (input instanceof Request ? input.method : "GET");
  if (index === undefined || method.toUpperCase() !== "POST") {
    return fetchModel(input, init);
  }
  const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  init = await prepareModelRequest(input, init, index, signal);
  const retry = input instanceof Request ? input.clone() : input;
  try { return await fetchModel(input, init); }
  catch (error) {
    if (index === null || !connectionRefused(error)) throw error;
    signal?.throwIfAborted();
    await waitForStart(requestStart(index), signal);
    signal?.throwIfAborted();
    // A refused connection delivered no request to the model, so a single retry is safe.
    return fetchModel(retry, init);
  }
};
