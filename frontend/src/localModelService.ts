import { invoke, isTauri } from "@tauri-apps/api/core";
import type { ChatModelConnection } from "./api";
import {
  isLlamaCppProfile, llamaCppContextKey, llamaCppDirectoryKey, loadLlamaCppModelOverrides, loadLlamaCppSlots, loadLlamaCppUrl, localLlamaCppUrl,
} from "./gameLlamaReview";
import { checkLocalModel, ollamaStartup, prepareOllamaRequest } from "./gameOllama";
import { loadLocalModelProfiles } from "./modelPresets";

type LlamaStatus = { running: boolean; runtime: { model: string | null; state: string } | null };
const startingLlama = new Map<number, Promise<void>>();

export function localModelConnectionError(error: unknown, service?: string) {
  if (error instanceof Error && (error as Error & { code?: string }).code === "LLM_LOCAL_CONNECTION_FAILED" &&
      (service === "llama.cpp" || service === "Ollama")) {
    return error.message.replace(/^无法连接本地模型服务/, "无法连接 " + service + " 服务");
  }
}

export function localModelStartup(connection: ChatModelConnection) {
  const profile = loadLocalModelProfiles()[connection.model];
  if (!isLlamaCppProfile(connection.model, profile)) {
    const options = ollamaStartup({ ...connection, localModel: true });
    return options && { kind: "ollama" as const, ...options };
  }
  try {
    const port = Number(new URL(localLlamaCppUrl(connection.apiUrl)).port);
    if (port !== Number(new URL(localLlamaCppUrl(loadLlamaCppUrl())).port)) return;
    return {
      kind: "llamaCpp" as const, port,
      directory: (localStorage.getItem(llamaCppDirectoryKey) ?? localStorage.getItem("llmchat-ollama-directory") ?? "").trim(),
      contextSize: Number(localStorage.getItem(llamaCppContextKey) || "8192"),
      slots: loadLlamaCppSlots(), modelOverrides: loadLlamaCppModelOverrides(),
    };
  } catch { return; }
}

export async function prepareLocalModelService(connection: ChatModelConnection, status: (message: string) => void, signal?: AbortSignal) {
  if (!isTauri()) return;
  const startup = localModelStartup(connection);
  if (!startup) return;
  if (startup.kind === "ollama") {
    await prepareOllamaRequest({ ...connection, localModel: true }, status, signal);
    return;
  }
  const { kind: _, port, ...options } = startup;
  signal?.throwIfAborted();
  status("正在检查 llama.cpp 服务…");
  await checkLocalModel({ ...connection, localModel: true });
  const service = await invoke<LlamaStatus>("llama_cpp_status", { port });
  signal?.throwIfAborted();
  if (!service.running) {
    status("正在启动 llama.cpp…");
    let pending = startingLlama.get(port);
    if (!pending) {
      pending = invoke<void>("llama_cpp_start", { port, ...options, reuseRunning: true })
        .finally(() => startingLlama.delete(port));
      startingLlama.set(port, pending);
    }
    await pending;
    signal?.throwIfAborted();
  }
  status(service.runtime?.state === "loaded" && service.runtime.model === connection.model ? "" : "正在加载模型…");
}
