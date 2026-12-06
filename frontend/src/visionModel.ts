import { isLocalHunyuanOcr } from "./gameHunyuanOcr";
import type { ModelProfile } from "./modelPresets";
import { ollamaRequestContext } from "./ollamaContext";

export function modelReadsImages(model: string, profile: ModelProfile | undefined, apiUrl: string, usage: "chat" | "ocr" = "chat") {
  if (isLocalHunyuanOcr(model, profile)) return usage === "ocr";
  if (profile?.vision !== undefined) return profile.vision;
  return ollamaRequestContext(apiUrl, model).ollamaNative === true &&
    /^(?:qwen[23](?:\.5)?-vl|qwen2\.5vl|llava(?:-llama3|-phi3)?|minicpm-v|lfm3-vl|gemma3|moondream)(?::|$)/i.test(model);
}

export async function encodeVisionImage(blob: Blob, format: "image/jpeg" | "image/png") {
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d", { alpha: format === "image/png" });
    if (!ctx) throw new Error("无法读取图片");
    if (format === "image/jpeg") {
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return { image: canvas.toDataURL(format, .92), width: bitmap.width, height: bitmap.height };
  } finally { bitmap.close(); }
}
