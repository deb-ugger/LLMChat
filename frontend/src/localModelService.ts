import { invoke, isTauri } from "@tauri-apps/api/core";
import type { ChatModelConnection } from "./api";
import {
  isLlamaCppProfile, llamaCppContextKey, llamaCppDirectoryKey, loadLlamaCppSlots, loadLlamaCppUrl, localLlamaCppUrl, startLlamaCppService,
} from "./gameLlamaReview";
import { prepareOllamaRequest } from "./gameOllama";
import { loadLocalModelProfiles } from "./modelPresets";

type LlamaStatus = { running: boolean; runtime: { model: string | null; state: string } | null };

export function localModelConnectionError(error: unknown, service?: string) {
  if (error instanceof Error && (error as Error & { code?: string }).code === "LLM_LOCAL_CONNECTION_FAILED" &&
      (service === "llama.cpp" || service === "Ollama")) {
    return error.message.replace(/^无法连接本地模型服务/, "无法连接 " + service + " 服务");
  }
}

export async function prepareLocalModelService(connection: ChatModelConnection, status: (message: string) => void, signal?: AbortSignal) {
  if (!isTauri()) return;
  const profile = loadLocalModelProfiles()[connection.model];
  if (!isLlamaCppProfile(connection.model, profile)) {
    await prepareOllamaRequest({ ...connection, localModel: true }, status, signal);
    return;
  }

  let port: number;
  try {
    port = Number(new URL(localLlamaCppUrl(connection.apiUrl)).port);
    if (port !== Number(new URL(localLlamaCppUrl(loadLlamaCppUrl())).port)) return;
  } catch { return; }

  signal?.throwIfAborted();
  status("正在检查 llama.cpp 服务…");
  const service = await invoke<LlamaStatus>("llama_cpp_status", { port });
  signal?.throwIfAborted();
  if (!service.running) {
    status("正在启动 llama.cpp…");
    await startLlamaCppService({ port,
      directory: (localStorage.getItem(llamaCppDirectoryKey) ?? localStorage.getItem("llmchat-ollama-directory") ?? "").trim(),
      contextSize: Number(localStorage.getItem(llamaCppContextKey) || "8192"),
      slots: loadLlamaCppSlots(), reuseRunning: true,
    });
    signal?.throwIfAborted();
  }
  status(service.runtime?.state === "loaded" && service.runtime.model === connection.model ? "" : "正在加载模型…");
}
