import { invoke } from "@tauri-apps/api/core";
import { api, type Settings } from "./api";
import { getAppDownloads, getDownloadActions, deleteDownloadFile } from "./appDownloads";
import { exportAppOutput } from "./appOutput";
import { getTheme, setTheme, THEMES } from "./theme";
import { appCapabilities, ModuleNotReadyError, useAppCommands, type AppArgs } from "./appCommands";
import { chatModelCatalog } from "./chatModels";
import { maximumModelConcurrency } from "./gameModelPerformance";
import { loadLlamaCppSlots, localLlamaCppUrl, loadLlamaCppUrl, llamaCppContextKey, llamaCppDirectoryKey,
  loadLlamaCppModelOverrides, startLlamaCppService, saveLlamaCppModelOverride, validImageTokenFloor, validLlamaCppContext } from "./gameLlamaReview";
import { redactRuntimeMessage } from "./runtimeLog";

export function requiredString(value: unknown, field: string) {
  if (typeof value !== "string" || !value.trim()) throw Error("缺少 " + field);
  return value;
}
export function confirmChange(args: AppArgs) {
  if (args.confirm !== true) throw Error("此操作需要明确传入 confirm=true");
}
function service(args: AppArgs) {
  const llama = args.runtime === "llama.cpp";
  if (!llama && args.runtime !== "ollama") throw Error("runtime 请选择 llama.cpp 或 ollama");
  const url = new URL(llama ? localLlamaCppUrl(loadLlamaCppUrl()) :
    localStorage.getItem("llmchat-ollama-url") || "http://127.0.0.1:11434");
  const port = Number(url.port || 80);
  if (!["127.0.0.1","localhost","[::1]"].includes(url.hostname)) throw Error("服务管理仅限本机");
  return { llama, port, endpoint: llama ? { port } : { port, host: url.hostname.replace(/^\[|\]$/g,"") } };
}

async function serviceCommand(args: AppArgs, action: "start" | "stop" | "restart" | "status" | "idle") {
  const { llama, endpoint, port } = service(args);
  if (action === "status") return invoke(llama ? "llama_cpp_status" : "ollama_service_status", endpoint);
  const idle = llama ? "llama_cpp_idle_exit" : "ollama_idle_exit";
  if (action === "idle") {
    const seconds = args.seconds;
    if (seconds !== undefined && !(typeof seconds === "number" && Number.isInteger(seconds) && seconds >= 0 && seconds <= 86400))
      throw Error("seconds 应为 0 到 86400 的整数");
    return invoke(idle, { ...endpoint, seconds });
  }
  if (action !== "start") confirmChange(args);
  if (action === "stop" || !llama && action === "restart") {
    await invoke(llama ? "llama_cpp_stop" : "ollama_service_stop", endpoint);
    if (action === "stop") return { stopped: true };
  }
  const models = localStorage.getItem("llmchat-ollama-directory") || "";
  if (llama) await startLlamaCppService({ port, slots: loadLlamaCppSlots(), restart: action === "restart",
    directory: localStorage.getItem(llamaCppDirectoryKey) ?? models, contextSize: Number(localStorage.getItem(llamaCppContextKey) || "8192") });
  else await invoke("ollama_service_start", { ...endpoint, models, parallel: maximumModelConcurrency(),
    idleExitSeconds: await invoke(idle, endpoint), proxyEnabled:localStorage.getItem("llmchat-ollama-proxy-enabled") === "true",
    proxyUrl: localStorage.getItem("llmchat-ollama-proxy-url") || "" });
  return { started: true };
}
function controlDownload(action: "pause" | "resume" | "cancel", { id }: AppArgs) {
  const task = getAppDownloads().find(row => row.id === id);
  const handle = task && getDownloadActions(task)?.[action];
  if (!task || !handle) throw Error("下载任务不存在或不支持该操作");
  handle(task.id);
  return { accepted: true, id };
}
function setOptions(settings: Settings, args: AppArgs) {
  const fields: Record<string, unknown> = {};
  for (const [name,value] of Object.entries(args)) {
    if (!Object.hasOwn(settings, name) || ["port","textProjectsDirResolved","dataDir"].includes(name) ||
      typeof value !== typeof settings[name as keyof Settings] || !["string","number","boolean"].includes(typeof value))
      throw Error("不可写或类型不符的设置项 " + name);
    fields[name] = value;
  }
  return fields as Partial<Settings>;
}

export const appPages = ["chat","literature","image","redraw","speech","text","game","output","stats","benchmark","settings","help"] as const;
export function useSystemCommands(settings: Settings, save: (patch: Partial<Settings>) => Promise<void>,
  current: { page: string; ready: boolean; output: boolean }, open: (page: string) => boolean) {
  useAppCommands("app", {
    status: () => ({...current, theme:getTheme()}),
    capabilities: () => ({ pages:appPages, modules:[...new Set([...appPages,"presets","models","downloads","storage","training","game-text","game-images","project","mosaic","jasna",...Object.keys(appCapabilities())])],
      registered:appCapabilities(), protocols:["formal-app","formal","queue"], maxBytes:8388608 }),
    open: ({page}) => {
      const target = requiredString(page,"page");
      if (!current.ready) throw new ModuleNotReadyError("应用正在启动，请等待 app.status.ready 为 true 后重试");
      if (!open(target)) throw Error("无此页面");
      return { accepted: true, page };
    },
    describe: () => ({ open:"page", modules:"按模块调用 actions 或 describe 查询可用操作与参数" }),
  });
  useAppCommands("settings", {
    status: () => {
      const { apiUrl: _url, httpProxy: _proxy, apiKey, translateEngineKeys, ...values } = settings;
      return { values, hasKey: !!apiKey, hasEngineKeys: !!translateEngineKeys, theme:getTheme(), themes:THEMES.map(t=>t.id) };
    },
    update: async args => { await save(setOptions(settings,args)); return { saved:true }; },
    theme: ({id}) => {
      const theme = THEMES.find(theme=>theme.id === id);
      if (!theme) throw Error("未知主题");
      setTheme(theme.id);
      return { theme:theme.id };
    },
    describe: () => ({ update:"设置字段的部分对象，凭证只写", theme:"id" }),
  });
  useAppCommands("models", {
    list: () => chatModelCatalog(settings),
    status: args => serviceCommand(args,"status"), start:args=>serviceCommand(args,"start"),
    restart:args=>serviceCommand(args,"restart"), stop:args=>serviceCommand(args,"stop"), idle:args=>serviceCommand(args,"idle"),
    overrides: () => loadLlamaCppModelOverrides(),
    configure: ({ model, slots, contextPerSlot, imageMinTokens }) => {
      const key = requiredString(model,"model");
      if (slots != null && slots !== 1 && slots !== 2) throw Error("槽数应为 1 或 2，传 null 恢复通用设置");
      if (contextPerSlot != null && !validLlamaCppContext(contextPerSlot)) throw Error("无效的上下文");
      if (imageMinTokens != null && !validImageTokenFloor(imageMinTokens)) throw Error("视觉 token 下限可选 512、768、1024 或 null");
      if (slots === undefined && contextPerSlot === undefined && imageMinTokens === undefined) throw Error("缺少运行参数");
      const next = { ...loadLlamaCppModelOverrides()[key] };
      if (slots !== undefined) next.slots = slots ?? undefined;
      if (contextPerSlot !== undefined) next.contextPerSlot = contextPerSlot ?? undefined;
      if (imageMinTokens !== undefined) next.imageMinTokens = imageMinTokens ?? undefined;
      saveLlamaCppModelOverride(key,next);
      return loadLlamaCppModelOverrides()[key] ?? {};
    },
    ocr: () => api.getOcrModelStatus(),
    "ocr-install": async ({mode}) => {
      const known = (await api.getOcrModelStatus()).modes.find(row => row.id === mode);
      if (!known) throw Error("未知识别模型");
      await api.ensureOcrMode(known.id);
      return {installed:true};
    },
    "ocr-remove": async args => {
      confirmChange(args);
      const known = (await api.getOcrModelStatus()).modes.find(row => row.id === args.mode);
      if (!known || known.id === "fast") throw Error("不能移除此识别模型");
      return api.removeOcrMode(known.id);
    },
    describe: () => ({service:"status/start/stop/restart/idle 需 runtime=llama.cpp 或 ollama，停止和重启需 confirm，idle 可传 seconds",
      configure:"model, slots?, contextPerSlot?, imageMinTokens? (512/768/1024)。各参数传 null 恢复默认，省略保留原值", ocr:"安装或移除用 mode，移除需 confirm" }),
  });
  useAppCommands("storage", {
    status: args => api.getStorage(args.sizes === true),
    paths: args => {
      if (!Object.keys(args).length || Object.values(args).some(value => typeof value !== "string")) throw Error("目录映射无效");
      return api.saveStoragePaths(args as Record<string,string>);
    },
    cleanup: args => {
      confirmChange(args);
      if (!Array.isArray(args.ids) || !args.ids.every(id => typeof id === "string")) throw Error("缺少清理项 ids");
      return api.scheduleStorageCleanup(args.ids);
    },
  });
  useAppCommands("downloads", {
    status: () => getAppDownloads().map(row => ({...row,availableActions:Object.keys(getDownloadActions(row) ?? {})})),
    pause: args=>controlDownload("pause",args), resume:args=>controlDownload("resume",args), cancel:args=>controlDownload("cancel",args),
    delete: args=>{confirmChange(args);return deleteDownloadFile(requiredString(args.id,"id"));},
  });
  useAppCommands("stats", {
    status: args => api.usageSummary(args), events: args=>api.usageEvents(args),
    report: args => api.usageReport({...args,from:requiredString(args.from,"from"),to:requiredString(args.to,"to")}),
    pricing: ()=>api.getPricing(), "save-pricing":args=>{confirmChange(args);return api.putPricing(args as Parameters<typeof api.putPricing>[0]);},
    clear: args=>{confirmChange(args);return api.clearUsage();},
  });
  useAppCommands("output", {
    status: async ({lines,legacy})=>{
      if (lines !== undefined && !(typeof lines === "number" && Number.isInteger(lines) && lines > 0 && lines <= 2000)) throw Error("行数应为 1 至 2000");
      const log=await api.readOutputLog(Number(lines ?? 100),legacy===true);
      return {path:log.logPath, text:(log.text || "").split("\n").map(redactRuntimeMessage).join("\n")};
    },
    export: async ()=>(await exportAppOutput()).split("\n").map(redactRuntimeMessage).join("\n"),
  });
}
