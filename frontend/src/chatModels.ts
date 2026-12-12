import type { ChatModelConnection, Settings } from "./api";
import {
  currentEffectivePresets, labelForModelId, loadLocalModelProfiles, loadVendorProfiles, resolveFeatureLlm,
  type ModelPreset, type ModelProfile, type VendorProfile,
} from "./modelPresets";
import { ollamaRequestContext } from "./ollamaContext";
import { isLlamaCppProfile } from "./gameLlamaReview";
import { isLocalHunyuanOcr } from "./gameHunyuanOcr";

function modelReadsImages(model: string, profile: ModelProfile | undefined, apiUrl: string, usage: "chat" | "ocr" = "chat") {
  if (isLocalHunyuanOcr(model, profile)) return usage === "ocr";
  if (profile?.vision !== undefined) return profile.vision;
  return ollamaRequestContext(apiUrl, model).ollamaNative === true &&
    /^(?:qwen[23](?:\.5)?-vl|qwen2\.5vl|llava(?:-llama3|-phi3)?|minicpm-v|lfm3-vl|gemma3|moondream)(?::|$)/i.test(model);
}

export type ChatModelOption = {
  id: string;
  label: string;
  provider: string;
  local: boolean;
  configured: boolean;
  vision?: boolean;
  visionOcr?: boolean;
};

export function chatModelChoices(settings: Pick<Settings, "model" | "chatModelChoices">): string[] {
  try {
    const stored: unknown = JSON.parse(settings.chatModelChoices || "[]");
    if (Array.isArray(stored)) {
      const models = [...new Set(stored.flatMap(model => typeof model === "string" && model.trim() ? [model.trim()] : []))];
      if (models.length) return models;
    }
  } catch {
    // Older versions only stored the default chat model.
  }
  return settings.model.trim() ? [settings.model.trim()] : [];
}

export function isLocalChatModel(profile: ModelProfile | undefined, apiUrl: string): boolean {
  if (profile?.runtime === "llama.cpp" || ollamaRequestContext(apiUrl).ollamaNative) return true;
  try {
    return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(apiUrl).hostname);
  } catch {
    return false;
  }
}

export function chatModelCatalog(
  settings: ChatModelConnection & Pick<Settings, "chatModelChoices">,
  presets: ModelPreset[] = currentEffectivePresets(),
  locals: Record<string, ModelProfile> = loadLocalModelProfiles(),
  vendors: Record<string, VendorProfile> = loadVendorProfiles(),
): ChatModelOption[] {
  const chosen = new Set(chatModelChoices(settings));
  const byId = new Map(presets.map(preset => [preset.model, preset]));
  const ids = new Set([...byId.keys(), ...Object.keys(locals), ...chosen]);
  return [...ids].flatMap(id => {
    const preset = byId.get(id);
    const connection = resolveFeatureLlm(settings, id, locals, vendors, presets);
    const local = isLocalChatModel(locals[id], connection.apiUrl);
    const configured = !!connection.apiUrl.trim() && (!preset || local || !!connection.apiKey.trim());
    if (!configured && !chosen.has(id)) return [];
    const llama = isLlamaCppProfile(id, locals[id]);
    return [{
      id, label: preset?.label || (llama ? labelForModelId(id) : id),
      provider: llama ? "llama.cpp" :
        ollamaRequestContext(connection.apiUrl).ollamaNative ? "Ollama" : preset?.group || (local ? "本地服务" : "自定义 API"),
      local, configured, vision: modelReadsImages(id, locals[id], connection.apiUrl),
      visionOcr: modelReadsImages(id, locals[id], connection.apiUrl, "ocr"),
    }];
  });
}

export function chatModelSelection(
  settings: Pick<Settings, "model" | "chatModelChoices">,
  conversationModel: string | undefined,
  catalog: readonly ChatModelOption[],
) {
  const selected = chatModelChoices(settings);
  const byId = new Map(catalog.map(model => [model.id, model]));
  const options = selected.flatMap(id => {
    const option = byId.get(id);
    return option ? [option] : [];
  });
  const available = (id: string | undefined) => !!id && options.some(option => option.id === id && option.configured);
  const model = available(conversationModel) ? conversationModel! :
    available(settings.model) ? settings.model : options.find(option => option.configured)?.id || "";
  return { model, options };
}
