import { createInterface } from "node:readline";

const endpoints = new Map(Object.entries(JSON.parse(process.env.LLMCHAT_DSH_MODEL_ENDPOINTS)));
const compactionHeader = "x-llmchat-local-compaction";
const fetchModel = globalThis.fetch.bind(globalThis);
const starts = new Map();
const replies = new Map();
let nextId = 0;

export function apply(ctx) {
  ctx.on("llm-pi-ai/request-headers", (request, headers, next) => {
    if (request.purpose === "compaction" && request.provider.startsWith("llmchat-local-")) {
      headers.set(compactionHeader, "1");
    }
    return next();
  });
}

if ([...endpoints.values()].some(index => index !== null)) {
  const input = createInterface({ input: process.stdin });
  input.on("line", line => {
    let response;
    try { response = JSON.parse(line); } catch { return; }
    const finish = replies.get(response.id);
    if (finish) finish(response.error);
  });
  input.on("close", () => {
    for (const finish of replies.values()) finish("LLMChat 的本地模型服务管理已关闭");
  });
}

function requestStart(index) {
  let pending = starts.get(index);
  if (!pending) {
    const id = ++nextId;
    pending = new Promise((resolve, reject) => {
      const finish = error => {
        clearTimeout(timer);
        replies.delete(id);
        if (error) reject(new Error(error));
        else resolve();
      };
      const timer = setTimeout(() => finish("等待本地模型服务启动超时"), 30000);
      replies.set(id, finish);
      process.stdout.write("llmchat-dsh-model-start: " + JSON.stringify({ id, index }) + "\n");
    }).finally(() => starts.delete(index));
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

async function prepareModelRequest(input, init) {
  const body = init?.body ?? (input instanceof Request ? await input.clone().text() : undefined);
  if (typeof body !== "string") return init;
  let request;
  try { request = JSON.parse(body); } catch { return init; }
  if (!Array.isArray(request?.messages)) return init;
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
  headers.delete("content-length");
  return { ...init, headers, body: JSON.stringify(request) };
}

globalThis.fetch = async (input, init) => {
  let endpoint;
  try { endpoint = new URL(input instanceof Request ? input.url : input).href; }
  catch { return fetchModel(input, init); }
  const index = endpoints.get(endpoint);
  const method = init?.method ?? (input instanceof Request ? input.method : "GET");
  if (index === undefined || method.toUpperCase() !== "POST" || init?.body instanceof ReadableStream) {
    return fetchModel(input, init);
  }
  const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  init = await prepareModelRequest(input, init);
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
