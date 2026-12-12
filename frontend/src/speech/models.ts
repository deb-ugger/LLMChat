import { downloadModelFile } from "./download";
import { useEffect, useSyncExternalStore } from "react";
import { addDownload, updateDownload } from "../appDownloads";
import { SPEECH_MODELS, type SpeechModel, type SpeechFormat, type ChineseScript } from "./transcription";
import type { SpeechOnlineProvider } from "./native";

export const SPEECH_ONLINE_PROVIDERS = {
  google: { label: "Gemini", model: "gemini-3.8-flash", apiUrl: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions" },
  qwen: { label: "通义 Omni", model: "qwen3.8-omni-flash", apiUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions" },
  custom: { label: "自定义音频接口", model: "", apiUrl: "" },
};
export type SpeechConnection = { useGeneral: boolean; apiUrl: string; apiKey: string };
function readConnections(): Record<SpeechOnlineProvider, SpeechConnection> {
  let saved: Partial<Record<SpeechOnlineProvider, SpeechConnection>> = {};
  try { saved = JSON.parse(localStorage.getItem("llmchat-speech-connections") || "{}"); } catch { /* no saved connections */ }
  return Object.fromEntries(Object.entries(SPEECH_ONLINE_PROVIDERS).map(([id, provider]) => [id, saved[id as SpeechOnlineProvider] ?? { useGeneral: id !== "custom", apiUrl: provider.apiUrl, apiKey: "" }])) as Record<SpeechOnlineProvider, SpeechConnection>;
}

export type SpeechPreferences = {
  concurrency: number; formats: SpeechFormat[];
  chineseScript: ChineseScript; language: string; outputRoot: string;
  mode: "local" | "online"; onlineProvider: SpeechOnlineProvider; onlineModel: string; proofread: boolean; proofreadModel: string;
};
const defaultPreferences: SpeechPreferences = { concurrency: 1, formats: ["srt", "txt"], chineseScript: "simplified", language: "auto", outputRoot: "", mode: "local", onlineProvider: "google", onlineModel: SPEECH_ONLINE_PROVIDERS.google.model, proofread: false, proofreadModel: "" };
function readPreferences(): SpeechPreferences {
  try {
    const saved = JSON.parse(localStorage.getItem("llmchat-speech-preferences") || "{}");
    return { ...defaultPreferences, ...saved, concurrency: Math.min(4, Math.max(1, Number(saved.concurrency) || 1)) };
  } catch { return defaultPreferences; }
}

export const SPEECH_CACHE = "transformers-cache";
export const SPEECH_MODEL_FILES = ["config.json", "generation_config.json", "tokenizer.json", "tokenizer_config.json", "preprocessor_config.json", "onnx/encoder_model_quantized.onnx", "onnx/decoder_model_merged_quantized.onnx"];
const modelUrl = (model: SpeechModel) => `https://huggingface.co/${model}/resolve/main/`;
export type SpeechModelStatus = { model: SpeechModel; files: number; installed: boolean; bytes: number };
export type SpeechDownload = {
  model: SpeechModel; file: string; completedFiles: number;
  loadedBytes: number; totalBytes: number; bytesPerSecond: number;
};
type State = {
  selected: SpeechModel; rows: SpeechModelStatus[] | null; error: string;
  download: SpeechDownload | null;
  inUse: SpeechModel | null;
  preferences: SpeechPreferences;
  connections: Record<SpeechOnlineProvider, SpeechConnection>;
};
const savedModel = localStorage.getItem("llmchat-speech-model");
let state: State = {
  selected: SPEECH_MODELS.find(model => model.id === savedModel)?.id ?? "onnx-community/whisper-base",
  rows: null, error: "", download: null, inUse: null, preferences: readPreferences(), connections: readConnections(),
};
const listeners = new Set<() => void>();
const update = (patch: Partial<State>) => { state = { ...state, ...patch }; for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
type ModelTransfer = { model: SpeechModel; controller: AbortController; done: Promise<void>; users: number };
let activeTransfer: ModelTransfer | undefined;

async function fileHeaders(cache: Cache, url: string) {
  const response = await cache.match(url);
  if (response?.body) void response.body.cancel().catch(() => {});
  return response?.ok ? response.headers : undefined;
}

export async function readSpeechModelStatus(cache: Cache): Promise<SpeechModelStatus[]> {
  return Promise.all(SPEECH_MODELS.map(async ({ id }) => {
    const files = await Promise.all(SPEECH_MODEL_FILES.map(file => fileHeaders(cache, modelUrl(id) + file)));
    const present = files.filter(headers => headers !== undefined);
    return { model: id, files: present.length, installed: present.length === SPEECH_MODEL_FILES.length,
      bytes: present.reduce((sum, headers) => sum + Number(headers.get("content-length") || 0), 0) };
  }));
}

export async function refreshSpeechModels() {
  try { update({ rows: await readSpeechModelStatus(await caches.open(SPEECH_CACHE)), error: "" }); }
  catch (error) { update({ error: error instanceof Error ? error.message : String(error) }); }
}
export function selectSpeechModel(model: SpeechModel) {
  if (state.inUse || state.download) return;
  localStorage.setItem("llmchat-speech-model", model);
  update({ selected: model });
}
export function setSpeechModelInUse(model: SpeechModel | null) { update({ inUse: model }); }
export function getSpeechPreferences() { return { ...state.preferences, model: state.selected }; }
export function getSpeechConnection(provider: SpeechOnlineProvider) { return state.connections[provider]; }
export function setSpeechConnection(provider: SpeechOnlineProvider, patch: Partial<SpeechConnection>) {
  const connections = { ...state.connections, [provider]: { ...state.connections[provider], ...patch } };
  localStorage.setItem("llmchat-speech-connections", JSON.stringify(connections));
  update({ connections });
}
export function setSpeechPreferences(patch: Partial<SpeechPreferences>) {
  const preferences = { ...state.preferences, ...patch };
  localStorage.setItem("llmchat-speech-preferences", JSON.stringify(preferences));
  update({ preferences });
}
export function cancelSpeechModelDownload() { activeTransfer?.controller.abort(); }

function waitForTransfer(done: Promise<void>, signal?: AbortSignal) {
  if (!signal) return done;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<void>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    done.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export async function downloadSpeechModel(model: SpeechModel, signal?: AbortSignal) {
  // Different models share the download slot. Same-model jobs share the bytes,
  // but pausing a job only detaches that caller, including while queued.
  while (activeTransfer && (activeTransfer.model !== model || activeTransfer.controller.signal.aborted)) {
    await waitForTransfer(activeTransfer.done.catch(() => {}), signal);
  }
  signal?.throwIfAborted();
  if (!activeTransfer) {
    const controller = new AbortController();
    const done = Promise.resolve().then(() => installModel(model, controller)).finally(() => {
      activeTransfer = undefined;
      update({ download: null });
    });
    activeTransfer = { model, controller, done, users: 0 };
  }
  const transfer = activeTransfer;
  transfer.users++;
  try {
    await waitForTransfer(transfer.done, signal);
  } finally {
    if (--transfer.users === 0 && activeTransfer === transfer) transfer.controller.abort();
  }
}

async function installModel(model: SpeechModel, controller: AbortController) {
  update({ download: { model, file: "检查模型文件", completedFiles: 0, loadedBytes: 0, totalBytes: 0, bytesPerSecond: 0 }, error: "" });
  let downloadId: string | undefined;
  try {
    const cache = await caches.open(SPEECH_CACHE);
    for (let index = 0; index < SPEECH_MODEL_FILES.length; index++) {
      if (controller.signal.aborted) throw new DOMException("已取消下载", "AbortError");
      const file = SPEECH_MODEL_FILES[index], url = modelUrl(model) + file;
      if (await fileHeaders(cache, url)) continue;
      controller.signal.throwIfAborted();
      downloadId ??= addDownload({
        name: SPEECH_MODELS.find(item => item.id === model)?.label || model, source: "语音识别模型", status: "running",
      }, { cancel: id => { updateDownload(id, { status: "cancelling" }); controller.abort(); } });
      const id = downloadId;
      const detail = `文件 ${index + 1} / ${SPEECH_MODEL_FILES.length} · ${file}`;
      updateDownload(id, { detail, progress: undefined });
      update({ download: { model, file, completedFiles: index, loadedBytes: 0, totalBytes: 0, bytesPerSecond: 0 } });
      let lastUpdate = performance.now(), lastLoaded = 0;
      await downloadModelFile(cache, url, controller.signal, (loaded, total, resumed) => {
        const now = performance.now();
        if (loaded !== total && now - lastUpdate < 150 && lastLoaded) return;
        const bytesPerSecond = !resumed && now > lastUpdate ? (loaded - lastLoaded) * 1000 / (now - lastUpdate) : 0;
        update({ download: { model, file, completedFiles: index, loadedBytes: loaded, totalBytes: total, bytesPerSecond } });
        updateDownload(id, {
          detail: total ? detail + " · " + Math.min(100, Math.round(loaded / total * 100)) + "%" : detail,
          progress: total ? { value: loaded, max: total } : undefined,
        });
        lastUpdate = now;
        lastLoaded = loaded;
      });
    }
    controller.signal.throwIfAborted();
    update({ rows: await readSpeechModelStatus(cache) });
    if (downloadId) updateDownload(downloadId, { status: "completed", detail: undefined });
  } catch (error) {
    if (downloadId) updateDownload(downloadId, controller.signal.aborted
      ? { status: "cancelled", detail: undefined }
      : { status: "failed", detail: undefined, error: error instanceof Error ? error.message : String(error) });
    await refreshSpeechModels();
    update({ error: error instanceof Error && error.name === "AbortError" ? "已停止下载，可继续下载。" : error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

export async function uninstallSpeechModel(model: SpeechModel) {
  if (state.inUse || state.download) throw new Error("请先停止语音识别或下载");
  const cache = await caches.open(SPEECH_CACHE);
  const keys = await cache.keys();
  await Promise.all(keys.filter(key => key.url.startsWith(modelUrl(model))).map(key => cache.delete(key)));
  window.dispatchEvent(new CustomEvent("speech-model-uninstalled", { detail: model }));
  await refreshSpeechModels();
}

export function useSpeechModels(active = true) {
  const snapshot = useSyncExternalStore(subscribe, () => state);
  useEffect(() => { if (active) void refreshSpeechModels(); }, [active]);
  return snapshot;
}
