import type { Settings } from "./api";
import type { UnityImage, UnityImageRegion } from "./unityOffline";
import { gameTaskPrompt, type GamePromptSelection } from "./gamePrompts";
import type { OllamaOutput } from "./gameOllama";
import { requestGameModelJson } from "./gameModelRequest";

export const imageSemanticReviewPending = "待语义复核：请运行复核与重译";

export function needsImageSemanticReview(region: UnityImageRegion, model: string | undefined, target?: string, prompt?: string) {
  if (!model || region.translationManual || !region.translation.trim()) return false;
  const previous = region.beforeReview;
  if (previous?.reviewedSource === region.text && previous.reviewedTranslation === region.translation &&
      previous.reviewedTarget === target && previous.reviewedModel === model && previous.reviewedPrompt === prompt) return false;
  return region.confidence === null || region.confidence < 85 || [...region.text.trim()].length >= 8 ||
    /\d|攻撃|防御|回復|増|減|上昇|下降|禁止|無効|有効|不可|必須|消費|獲得|attack|guard|defen[cs]e|increase|decrease|not\b|damage|\b(?:save|load|cancel|equip|sell|buy|enable|disable|heal|yes|no|on|off)\b/i.test(region.text);
}

export function parseImageSemanticReview(value: unknown, original: string) {
  const row = value as { verdict?: string; translation?: string; reason?: string } | null;
  if (row?.verdict === "accept") return original;
  if (row?.verdict === "correct" && typeof row.translation === "string" && row.translation.trim()) return row.translation.trim();
  if (row?.verdict === "uncertain") throw new Error("译文语义待确认：" + (row.reason || "上下文不足"));
  throw new Error("语义复核模型未返回有效的判断或修正译文");
}

export function imageSemanticReviewPrompt(image: UnityImage, region: UnityImageRegion, target: string, selection?: GamePromptSelection) {
  const chosen = selection?.review;
  const guidance = chosen && !chosen.startsWith("builtin:") ? gameTaskPrompt("review", selection, { target }) : "";
  const index = image.regions.indexOf(region);
  const nearbyText = (index < 0 ? [] : image.regions.slice(Math.max(0, index - 2), index + 3))
    .filter(other => other !== region).map(other => other.text.slice(0, 160));
  return [
    "核对游戏图片的一处既有译文。检查动作主体与对象、数值、否定、增减方向、遗漏和占位符。保留原文语气，避免遗漏或添加信息。",
    "文件名和相邻原文只用于理解语境。只输出一个 JSON 对象，字段为 verdict、translation、reason。",
    "语义正确或等价时 verdict 为 accept；措辞、文风或同义词差异不作为语义错误。明确有误时用 correct，证据不足时用 uncertain。",
    "correct 的 translation 必须填写完整修正译文，不能留空或只在 reason 中提出修改建议。accept 和 uncertain 的 translation 留空，reason 只写一句。",
    guidance && "补充翻译规则只用于判断语义和生成修正译文，输出格式始终遵循上述 JSON 约定：\n" + guidance,
    JSON.stringify({ target, file: image.file, source: region.text, translation: region.translation, nearbyText }),
  ].filter(Boolean).join("\n");
}

export async function reviewGameImageTranslation(settings: Settings, model: string, image: UnityImage, region: UnityImageRegion,
  target: string, signal: AbortSignal, selection?: GamePromptSelection, report?: OllamaOutput) {
  const prompt = imageSemanticReviewPrompt(image, region, target, selection);
  const value = await requestGameModelJson(settings, model, prompt, signal, undefined, "game-images", report,
    { selection, role: "review" });
  return parseImageSemanticReview(value, region.translation);
}
