import { useLayoutEffect } from "react";
import { redactRuntimeMessage } from "./runtimeLog";

export type AppArgs = Record<string, unknown>;
export class ModuleNotReadyError extends Error {}
type Commands = Record<string, (args: AppArgs) => unknown>;
const modules = new Map<string, Commands>();
const own = (value: unknown): value is AppArgs => !!value && typeof value === "object" && !Array.isArray(value);

export function registerAppCommands(module: string, actions: Commands) {
  if (modules.has(module)) throw new Error("重复注册应用接口 " + module);
  modules.set(module, actions);
  return () => { if (modules.get(module) === actions) modules.delete(module); };
}

export function useAppCommands(module: string, actions: Commands) {
  useLayoutEffect(() => registerAppCommands(module, actions), [module, actions]);
}

export function appCapabilities() {
  return Object.fromEntries([...modules].map(([id, actions]) => [id, Object.keys(actions).sort()]));
}

type WindowHandler = (request: AppArgs) => Promise<unknown>;
let benchmarkWindow: WindowHandler | undefined;
export function registerBenchmarkWindow(handler: WindowHandler) { benchmarkWindow = handler; }

let activate: ((module: string) => boolean | Promise<boolean>) | undefined;
export function registerAppRouter(open: NonNullable<typeof activate>) {
  activate = open;
  return () => { if (activate === open) activate = undefined; };
}

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const identifier = (s: unknown): s is string => typeof s === "string" && /^[a-z][a-z0-9.-]{0,63}$/.test(s);
const secret = /^(?:api[_-]?key|(?:access|refresh)[_-]?token|authorization|password|secret|proxyPassword|translateEngineKeys)$/i;
const fail = (requestId: unknown, code: string, message: string) =>
  ({ version: 1, requestId, ok: false, error: { code, message: redactRuntimeMessage(message) } });

async function execute(requestId: string, module: string, action: string, args: AppArgs) {
  try {
    const registered = modules.has(module);
    if (!registered && !await activate?.(module)) return fail(requestId, "UNKNOWN_MODULE", "没有此模块或应用尚未就绪");
    if (registered && action !== "status" && action !== "describe" && action !== "actions") await activate?.(module);
    // Lazy panels register only once React has committed the component.
    const deadline = Date.now() + 7500;
    while (!modules.has(module) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 30));
    const handlers = modules.get(module);
    if (!handlers) return fail(requestId, "MODULE_NOT_READY", "模块未就绪，请先打开对应工程或检查加载错误");
    if (action !== "actions" && (!Object.hasOwn(handlers, action) || typeof handlers[action] !== "function"))
      return fail(requestId, "UNKNOWN_ACTION", "模块不支持此操作，请查询 actions");
    const data = action === "actions" ? Object.keys(handlers).sort() : await handlers[action](args);
    const body = JSON.stringify({ version: 1, requestId, ok: true, data: data ?? null },
      (key, value) => secret.test(key) ? undefined : value);
    if (new TextEncoder().encode(body).length > 8 * 1024 * 1024 - 256)
      return fail(requestId, "RESULT_TOO_LARGE", "结果超过管道限制，请分页查询或导出文件");
    return JSON.parse(body);
  } catch (cause) {
    if (cause instanceof ModuleNotReadyError) return fail(requestId, "MODULE_NOT_READY", cause.message);
    return fail(requestId, "ACTION_FAILED", cause instanceof Error ? cause.message : String(cause));
  }
}

// Mutations are replay-safe even while waiting for a module or a confirmation.
// Retain only a digest of the input, never the source documents or credentials.
const recent = new Map<string, { digest: string; reply: Promise<unknown>; done: boolean }>();
export async function handleAppCommand(raw: unknown): Promise<unknown> {
  if (!own(raw) || typeof raw.requestId !== "string" || !uuid.test(raw.requestId))
    return fail(null, "INVALID_REQUEST", "requestId 须为 UUID");
  const { requestId, module, action, args = {} } = raw;
  if (raw.version !== 1 || raw.operation !== "formal-app" || !identifier(module) || !identifier(action) || !own(args) ||
      Object.keys(raw).some(key => !["version","operation","requestId","module","action","args"].includes(key)))
    return fail(requestId, "INVALID_REQUEST", "请使用协议 1 并提供模块、操作和对象参数");
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",
    new TextEncoder().encode(JSON.stringify([module, action, args]))))).join(".");
  const prior = recent.get(requestId);
  if (prior) return digest === prior.digest ? prior.reply : fail(requestId, "REQUEST_CONFLICT", "相同请求编号的参数不一致");
  const dispatch = async () => {
    if (module === "jasna" && benchmarkWindow && !modules.has(module)) {
      try { return await benchmarkWindow(raw); }
      catch (cause) { return fail(requestId,"MODULE_NOT_READY",String(cause)); }
    }
    return execute(requestId,module,action,args);
  };
  if (["actions","status","describe","result","list","capabilities"].includes(action)) return dispatch();
  if (recent.size >= 64) {
    const oldest = [...recent].find(([, entry]) => entry.done);
    if (!oldest) return fail(requestId, "BUSY", "有过多操作尚未完成");
    recent.delete(oldest[0]);
  }
  const entry = { digest, done: false, reply: dispatch() };
  recent.set(requestId, entry);
  const result = await entry.reply;
  entry.done = true;
  if (JSON.stringify(result).length > 65536) entry.reply = Promise.resolve(fail(requestId, "RESULT_EXPIRED", "大结果已释放，请查询模块状态"));
  return result;
}
