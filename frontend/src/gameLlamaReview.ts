import { api } from "./api";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { loadLocalModelProfiles, saveLocalModelProfiles, vendorOfModel, type ModelProfile } from "./modelPresets";

export const gameLlamaReviewer = {
  model: "qwen3.5-llama-review",
  apiUrl: "http://127.0.0.1:17814/v1/chat/completions",
} as const;
export const gameLlamaLayoutModel = "llama-local-qwen3.5_3a4b";
export type GameLlamaImageModels = { review: boolean; layout: boolean };

const llamaCppUrlKey = "llmchat-llama-cpp-url";
export const llamaCppDirectoryKey = "llmchat-llama-cpp-directory";
export const llamaCppContextKey = "llmchat-llama-cpp-context";
export const llamaCppSlotsKey = "llmchat-llama-cpp-slots";
const llamaCppModelOverridesKey = "llmchat-llama-cpp-model-overrides";
export const maxLlamaCppContext = 131072;
export type LlamaCppSlots = 1 | 2;
export const imageTokenFloors = [512, 768, 1024] as const;
export type ImageTokenFloor = typeof imageTokenFloors[number];
export function validImageTokenFloor(value: unknown): value is ImageTokenFloor {
  return imageTokenFloors.some(n => n === value);
}
export type LlamaCppModelOverride = { contextPerSlot?: number; slots?: LlamaCppSlots; imageMinTokens?: ImageTokenFloor };
type LlamaCppStartArgs = {
  port: number; directory: string; contextSize: number; slots: LlamaCppSlots;
  restart?: boolean; reuseRunning?: boolean;
};
export type LlamaCppCatalog = { models: { id: string; source: string; vision: boolean; registered?: boolean; warnings?: string[] }[]; skipped: string[] };

export const loadLlamaCppUrl = () => localStorage.getItem(llamaCppUrlKey) || gameLlamaReviewer.apiUrl;
export const loadLlamaCppSlots = (): LlamaCppSlots => localStorage.getItem(llamaCppSlotsKey) === "2" ? 2 : 1;

export function validLlamaCppContext(value: unknown): value is number {
  return typeof value === "number" && (value === 0 || Number.isInteger(value) && value >= 1024 && value <= maxLlamaCppContext);
}

export function loadLlamaCppModelOverrides(): Record<string, LlamaCppModelOverride | undefined> {
  const overrides: Record<string, LlamaCppModelOverride> = Object.create(null);
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(llamaCppModelOverridesKey) || "{}");
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return overrides;
    for (const [model, item] of Object.entries(saved)) {
      if (!item || typeof item !== "object") continue;
      const override: LlamaCppModelOverride = {};
      if (validLlamaCppContext(item.contextPerSlot)) override.contextPerSlot = item.contextPerSlot;
      if (item.slots === 1 || item.slots === 2) override.slots = item.slots;
      if (validImageTokenFloor(item.imageMinTokens)) override.imageMinTokens = item.imageMinTokens;
      if (Object.keys(override).length) overrides[model] = override;
    }
  } catch { /* A damaged saved entry does not replace the service defaults. */ }
  return overrides;
}

export function saveLlamaCppModelOverride(model: string, override: LlamaCppModelOverride) {
  const overrides = loadLlamaCppModelOverrides();
  if (override.contextPerSlot === undefined && override.slots === undefined && override.imageMinTokens === undefined) delete overrides[model];
  else overrides[model] = override;
  localStorage.setItem(llamaCppModelOverridesKey, JSON.stringify(overrides));
}

export function startLlamaCppService(args: LlamaCppStartArgs) {
  const overrides = loadLlamaCppModelOverrides();
  return invoke<void>("llama_cpp_start", {
    ...args, ...(Object.keys(overrides).length ? { modelOverrides: overrides } : {}),
  });
}

export function isLlamaCppProfile(model: string, profile?: ModelProfile) {
  return profile?.runtime === "llama.cpp" ||
    (model === gameLlamaReviewer.model && profile?.apiUrl === gameLlamaReviewer.apiUrl);
}

export function modelProviderLabel(model: string, profile?: ModelProfile, vendor = vendorOfModel(model)) {
  if (vendor) return vendor;
  if (isLlamaCppProfile(model, profile)) return "llama.cpp";
  const address = profile?.apiUrl;
  const localOllama = localStorage.getItem("llmchat-ollama-url");
  if (address && (address === localOllama || address.includes(":11434/"))) return "Ollama";
  return profile ? "自定义本地服务" : "其他接口";
}

export function localLlamaCppUrl(value: string) {
  let url: URL;
  try { url = new URL(value.trim()); }
  catch { throw new Error("请填写本机 llama.cpp 服务地址"); }
  const path = url.pathname.replace(/\/$/, "");
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname) ||
      Number(url.port || 80) < 1024 || url.username || url.password || url.search || url.hash ||
      !["", "/v1", "/v1/chat/completions"].includes(path)) {
    throw new Error("请填写本机 llama.cpp 地址，例如 " + gameLlamaReviewer.apiUrl);
  }
  const ollama = localStorage.getItem("llmchat-ollama-url");
  const origin = (address: string) => new URL(address).origin.replace("://localhost", "://127.0.0.1");
  if (url.port === "11434" || ollama && URL.canParse(ollama) && origin(ollama) === origin(url.href))
    throw new Error("请使用与 Ollama 不同的本地服务端口");
  return url.origin + "/v1/chat/completions";
}

export async function availableGameLlamaImageModels(): Promise<GameLlamaImageModels> {
  if (!isTauri()) return { review: false, layout: false };
  const profiles = loadLocalModelProfiles();
  type Status = { running: boolean; gameImageReviewerReady: boolean; gameImageLayoutReady: boolean };
  const probes = new Map<number, Promise<Status | undefined>>();
  const read = (model: string) => {
    const profile = profiles[model];
    if (!profile?.apiUrl || !isLlamaCppProfile(model, profile)) return;
    try {
      const port = Number(new URL(localLlamaCppUrl(profile.apiUrl)).port);
      const known = probes.get(port);
      if (known) return known;
      const result = invoke<Status>("llama_cpp_status", { port }).catch(() => undefined);
      probes.set(port, result);
      return result;
    } catch { return; }
  };
  const [review, layout] = await Promise.all([read(gameLlamaReviewer.model), read(gameLlamaLayoutModel)]);
  return { review: review?.running === true && review.gameImageReviewerReady === true,
    layout: layout?.running === true && layout.gameImageLayoutReady === true };
}

function saveLlamaCppModels(models: string[], apiUrl: string, catalog?: LlamaCppCatalog, preserveEndpoints = false) {
  const profiles = loadLocalModelProfiles();
  const imported: string[] = [], skipped: string[] = [];
  const next = { ...profiles };
  for (const model of new Set(models)) {
    const existing = profiles[model];
    if (vendorOfModel(model) || (existing?.apiUrl && existing.apiUrl !== apiUrl && (preserveEndpoints || !isLlamaCppProfile(model, existing)))) {
      skipped.push(model);
      continue;
    }
    const source = catalog?.models.find(item => item.id === model);
    next[model] = { ...existing, apiUrl, apiKey: existing?.apiUrl === apiUrl ? existing.apiKey : "", runtime: "llama.cpp",
      ...(source ? { vision: source.vision } : {}) };
    imported.push(model);
  }
  if (imported.length) {
    if (imported.some(model => JSON.stringify(next[model]) !== JSON.stringify(profiles[model]))) saveLocalModelProfiles(next);
    const saved = loadLocalModelProfiles();
    if (imported.some(model => saved[model]?.apiUrl !== apiUrl || saved[model]?.runtime !== "llama.cpp"))
      throw new Error("无法保存 llama.cpp 模型配置");
  }
  return { imported, skipped, profiles: next };
}

export function registerLocalLlamaCppModels(address: string, catalog: LlamaCppCatalog) {
  const models = catalog.models.filter(model => model.registered).map(model => model.id);
  if (!models.length) return [];
  return saveLlamaCppModels(models, localLlamaCppUrl(address), catalog, true).imported;
}

export async function refreshLlamaCppModels(address: string, catalog?: LlamaCppCatalog, restart?: (apiUrl: string) => Promise<boolean>) {
  const apiUrl = localLlamaCppUrl(address);
  let models: string[];
  let served = true;
  try {
    models = await api.listOllamaModels("", apiUrl);
  } catch (error) {
    if (!catalog?.models.length) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error("无法读取 llama.cpp 模型，请检查服务是否已启动。" + reason);
    }
    models = catalog.models.map(item => item.id);
    served = false;
  }
  if (!models.length) throw new Error("llama.cpp 没有返回可用模型");

  const missingFromService = () => catalog?.models.filter(item => !models.includes(item.id)).length ?? 0;
  let restarted = false;
  if (served && restart && missingFromService() && await restart(apiUrl)) {
    models = await api.listOllamaModels("", apiUrl);
    if (!models.length) throw new Error("llama.cpp 重启后没有返回可用模型");
    restarted = true;
  }

  const saved = saveLlamaCppModels(models, apiUrl, catalog);
  if (saved.imported.length) localStorage.setItem(llamaCppUrlKey, apiUrl);
  const pending = served ? missingFromService() : 0;
  return { apiUrl, ...saved, served, pending, restarted };
}
