import { isLocalHunyuanOcr } from "./gameHunyuanOcr";
import type { ModelProfile } from "./modelPresets";
import { ollamaRequestContext } from "./ollamaContext";

export function modelReadsImages(model: string, profile: ModelProfile | undefined, apiUrl: string, usage: "chat" | "ocr" = "chat") {
  if (isLocalHunyuanOcr(model, profile)) return usage === "ocr";
  if (profile?.vision !== undefined) return profile.vision;
  return ollamaRequestContext(apiUrl, model).ollamaNative === true &&
    /^(?:qwen[23](?:\.5)?-vl|qwen2\.5vl|llava(?:-llama3|-phi3)?|minicpm-v|lfm3-vl|gemma3|moondream)(?::|$)/i.test(model);
}
