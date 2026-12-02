import { labelForModelId } from "./modelPresets";

export const gameDefaultTextModel = {
  id: "hf.co/tencent/Hy-MT2-7B-GGUF:Q4_K_M",
  concurrency: 2,
};
const preferredText = /(?:^|\/)Hy-MT2-7B(?:-GGUF)?[:-]Q4_K_M(?:\.gguf)?$/i;
const legacyText = /(?:^|\/)Hy-MT2-7B(?:-GGUF)?[:-]Q8_0(?:\.gguf)?$/i;
const textReview = /^qwen3\.5(?::(?:latest|9b(?:-q4_k_m)?))?$/i;

export const gameDefaultOcrModel = {
  id: "qwen3-vl:4b-instruct",
  concurrency: 2,
};
const preferredOcr = /^qwen3-vl:4b-instruct$/i;
const legacyOcr = /^qwen3-vl:8b-instruct$/i;

function matchesModel(pattern: RegExp, model: string) {
  return pattern.test(model) || model.startsWith("llama-local-") && pattern.test(labelForModelId(model));
}

export function defaultGameImageTranslation(models: readonly string[]) {
  return models.find(model => model === gameDefaultTextModel.id) ??
    models.find(model => matchesModel(preferredText, model)) ?? models.find(model => matchesModel(legacyText, model));
}

export function defaultGameImageVision(models: readonly string[]) {
  return models.find(model => model === gameDefaultOcrModel.id) ??
    models.find(model => matchesModel(preferredOcr, model)) ?? models.find(model => matchesModel(legacyOcr, model));
}

export function defaultGameImageReview(models: readonly string[]) {
  return models.find(model => textReview.test(model));
}

export function gameTranslationDefaultConcurrency(model: string) {
  return matchesModel(preferredText, model) ? gameDefaultTextModel.concurrency : matchesModel(legacyText, model) ? 4 : 1;
}

export function gameVisionDefaultConcurrency(model: string) {
  return matchesModel(preferredOcr, model) || matchesModel(legacyOcr, model) ? gameDefaultOcrModel.concurrency : 1;
}

export function gameJapaneseTextDefaults(source: string, target: string, detectedSource?: string) {
  if (target === "zh-CN" && (source === "ja" || source === "auto" && detectedSource === "ja")) {
    return { source: "ja", onlySourceLanguage: false, skipTargetLanguage: false };
  }
}

type GameTextLanguage = { source: string; target: string; onlySourceLanguage?: boolean; skipTargetLanguage?: boolean };

export function gameNewUnityTextDefaults(options: GameTextLanguage, detectSource: () => string) {
  if (options.source === "auto" && options.target === "zh-CN" && options.onlySourceLanguage !== false && options.skipTargetLanguage !== false) {
    return gameJapaneseTextDefaults(options.source, options.target, detectSource());
  }
}
