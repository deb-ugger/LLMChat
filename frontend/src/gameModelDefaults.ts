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

export function defaultGameImageTranslation(models: readonly string[]) {
  return models.find(model => preferredText.test(model)) ?? models.find(model => legacyText.test(model));
}

export function defaultGameImageVision(models: readonly string[]) {
  return models.find(model => preferredOcr.test(model)) ?? models.find(model => legacyOcr.test(model));
}

export function defaultGameImageReview(models: readonly string[]) {
  return models.find(model => textReview.test(model));
}

export function gameTranslationDefaultConcurrency(model: string) {
  return preferredText.test(model) ? gameDefaultTextModel.concurrency : legacyText.test(model) ? 4 : 1;
}

export function gameVisionDefaultConcurrency(model: string) {
  return preferredOcr.test(model) || legacyOcr.test(model) ? gameDefaultOcrModel.concurrency : 1;
}

export function gameJapaneseTextDefaults(source: string, target: string, detectedSource?: string) {
  if (target === "zh-CN" && (source === "ja" || source === "auto" && detectedSource === "ja")) {
    return { source: "ja", onlySourceLanguage: false, skipTargetLanguage: false };
  }
}
