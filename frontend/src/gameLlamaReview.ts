import { api } from "./api";
import { loadLocalModelProfiles, saveLocalModelProfiles } from "./modelPresets";

export const gameLlamaReviewer = {
  model: "qwen3.5-llama-review",
  apiUrl: "http://127.0.0.1:17814/v1/chat/completions",
} as const;

export async function connectGameLlamaReviewer() {
  const { model, apiUrl } = gameLlamaReviewer;
  // Supplying an API URL without an Ollama directory uses the backend's OpenAI-compatible model listing.
  let models: string[];
  try {
    models = await api.listOllamaModels("", apiUrl);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`无法连接本地 llama.cpp（端口 17814），请先启动复核服务。\n${reason}`);
  }
  if (!models.includes(model)) throw new Error(`llama.cpp 未提供复核模型 ${model}`);

  const profiles = loadLocalModelProfiles();
  const existing = profiles[model];
  if (existing?.apiUrl && existing.apiUrl !== apiUrl) {
    throw new Error(`模型 ${model} 已配置其他接口，请在设置中检查模型地址`);
  }
  if (existing?.apiUrl !== apiUrl) {
    saveLocalModelProfiles({ ...profiles, [model]: { apiUrl, apiKey: "" } });
    if (loadLocalModelProfiles()[model]?.apiUrl !== apiUrl) throw new Error("无法保存 llama.cpp 模型配置");
  }
  return model;
}
