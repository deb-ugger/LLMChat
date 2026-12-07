import { createInterface } from "node:readline";

const endpoints = new Map(Object.entries(JSON.parse(process.env.LLMCHAT_DSH_MODEL_ENDPOINTS))
  .map(([index, endpoint]) => [new URL(endpoint).href, Number(index)]));
const fetchModel = globalThis.fetch.bind(globalThis);
const starts = new Map();
const replies = new Map();
let nextId = 0;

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
  const retry = input instanceof Request ? input.clone() : input;
  try { return await fetchModel(input, init); }
  catch (error) {
    if (!connectionRefused(error)) throw error;
    signal?.throwIfAborted();
    await waitForStart(requestStart(index), signal);
    signal?.throwIfAborted();
    // A refused connection delivered no request to the model, so a single retry is safe.
    return fetchModel(retry, init);
  }
};
