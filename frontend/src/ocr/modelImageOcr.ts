import type { ChatModelConnection } from "../api";
import { hunyuanOcrPrompt, isLocalHunyuanOcr, parseHunyuanOcrRegions } from "../gameHunyuanOcr";
import { parseGameImageRegions } from "../gameImageModel";
import { requestGameModelJson } from "../gameModelRequest";
import { localModelConnectionError, prepareLocalModelService } from "../localModelService";
import { loadLocalModelProfiles, resolveFeatureLlm } from "../modelPresets";
import { modelProviderLabel } from "../gameLlamaReview";
import { encodeVisionImage } from "../visionModel";

const ocrPrompt = '逐行抄录图片中实际可见的文字，保留语言、标点和阅读顺序，不翻译或解释。返回 {"regions":[{"text":"原文","confidence":95,"x0":100,"y0":100,"x1":400,"y1":180}]}。坐标相对于整张图片，左上 0,0，右下 1000,1000。confidence 为 0–100。无可读文字时返回 {"regions":[]}。';

export async function recognizeImageWithModel(settings: ChatModelConnection, model: string, input: Blob, signal: AbortSignal, report: (text: string) => void) {
  const profile = loadLocalModelProfiles()[model];
  const special = isLocalHunyuanOcr(model, profile);
  try {
    const { image, width, height } = await encodeVisionImage(input, "image/png");
    signal.throwIfAborted();
    await prepareLocalModelService(resolveFeatureLlm(settings, model), text => { if (text) report(text); }, signal);
    report("正在使用大模型识字与定位…");
    const value = await requestGameModelJson(settings, model, special ? hunyuanOcrPrompt : ocrPrompt, signal,
      image, "game-images", (text, level) => { if (level === "info") report(text); }, { role: "recognize" });
    signal.throwIfAborted();
    return special ? parseHunyuanOcrRegions(value, width, height) : parseGameImageRegions(value, width, height);
  } catch (error) {
    const detail = localModelConnectionError(error, modelProviderLabel(model, profile));
    if (detail) throw new Error(detail, { cause: error });
    throw error;
  }
}
