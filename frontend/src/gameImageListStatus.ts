import { imageSemanticReviewPending } from "./gameImageSemanticReview";
import { gameImageRedrawSelected, gameImageUsesRedrawOnly, imageNeedsRedrawCoverageReview, isImportedGameImageResult, retainedGameRedrawCount } from "./gameImageSelection";
import { isImageRenderIssue, selectedGameImageRegions, unityImageResultGroup } from "./unityImages";
import type { UnityImage, UnityImageRegion } from "./unityOffline";
import { unityImageReadyForTarget } from "./unityWorkflow";

export const gameImageListGroups = [
  ["running", "处理中"], ["confirm", "待人工确认"], ["failed", "处理失败"],
  ["pending", "待处理"], ["output", "已出图"], ["original", "保留原图"],
] as const;

export const gameImageStages = {
  filter: "筛选", refine: "复筛", recognize: "识字与定位", translate: "翻译", review: "复核译文", render: "普通出图", redraw: "AI 重绘",
} as const;

export type GameImageStage = keyof typeof gameImageStages;
export type GameImageListGroup = typeof gameImageListGroups[number][0];
export type GameImageActivity = (id: string, running: boolean) => void;
export type GameImageAppliedVersions = Readonly<Record<string, string | null>>;

export type GameImageListOptions = {
  target?: string;
  needsScreen?: (image: UnityImage) => boolean;
  needsRefine?: (image: UnityImage) => boolean;
  needsReview?: (region: UnityImageRegion) => boolean;
  includeRegion?: (source: string) => boolean;
  confidence?: number;
  active?: GameImageStage;
  paused?: GameImageStage;
  failure?: string;
  applied?: GameImageAppliedVersions;
};

export type GameImageListStatus = {
  group: GameImageListGroup;
  label: string;
  stage?: GameImageStage;
  source?: "AI 风格重绘" | "普通排版" | "导入译图" | "已有译图";
};

const waitFor: Record<GameImageStage, string> = {
  filter: "待筛选", refine: "待复筛", recognize: "待识字", translate: "待翻译",
  review: "待复核译文", render: "待普通出图", redraw: "待 AI 重绘",
};

export function gameImageListStatus(image: UnityImage, options: GameImageListOptions = {}): GameImageListStatus {
  const { active, paused, failure, applied, target } = options;
  const screening = image.screening;
  const pending = (stage: GameImageStage): GameImageListStatus => ({ group: "pending", stage,
    label: paused === stage && (image.selected || stage === "filter" || stage === "redraw" || screening?.reviewSelected === true)
      ? `已暂停 · ${waitFor[stage]}` : waitFor[stage] });
  if (active) return { group: "running", stage: active, label: gameImageStages[active] };
  if (screening?.redrawError || image.error?.startsWith("AI 风格重绘失败")) return { group: "failed", stage: "redraw", label: "AI 重绘" };
  if (gameImageRedrawSelected(image)) return pending("redraw");
  const installedVersion = applied?.[image.id];
  if (installedVersion === undefined && screening?.manualGroup && (screening.state === "no-text" || screening.state === "not-needed"))
    return { group: "original", label: screening.state === "no-text" ? "未检测到文字" : "无需翻译" };
  if (screening?.manualGroup && screening.state === "review") return { group: "confirm", stage: "recognize", label: "文字区域需核对" };
  const retained = retainedGameRedrawCount(image.regions);
  if (retained && (screening?.state === "review" || imageNeedsRedrawCoverageReview(image))) return { group: "confirm", stage: "redraw", label: `保留原字 ${retained} 区` };

  if (failure && !isImportedGameImageResult(image)) {
    const errors = image.regions.filter(region => region.selected && region.error && region.error !== imageSemanticReviewPending);
    if (errors.length && errors.every(region => region.error.startsWith("译文语义待确认")) && !screening?.refineFailed && screening?.state !== "failed")
      return { group: "confirm", stage: "review", label: "译意需核对" };
    const stage = screening?.refineFailed ? "refine" : screening?.state === "failed" ? "filter" :
      errors.some(region => isImageRenderIssue(region.error)) || /可读字号|排版|断行/.test(failure) ? "render" :
        /^译文语义|复核|重译/.test(failure) ? "review" : image.ocrCompleted ? "translate" : "recognize";
    return { group: "failed", stage, label: gameImageStages[stage] };
  }

  if (unityImageReadyForTarget(image, target)) {
    const source = image.renderedHash && screening?.redrawResultHash === image.renderedHash ? "AI 风格重绘" :
      image.renderedKind === "imported" ? "导入译图" : image.renderedKind === "generated" ? "普通排版" : "已有译图";
    const label = installedVersion && installedVersion === image.renderedHash ? "已应用" :
      installedVersion !== undefined ? "旧版已应用" : !image.selected ? "未勾选写回" : applied ? "待应用" : "写回状态待核对";
    return { group: "output", label: retained && source === "AI 风格重绘" ? `${label} · 保留原字 ${retained} 区` : label, source };
  }
  if (gameImageUsesRedrawOnly(image)) return { group: "confirm", stage: "redraw", label: "核对重绘结果" };
  if (image.selectionManual && !image.selected && screening?.reviewSelected !== true)
    return { group: "original", label: screening?.state === "no-text" ? "未检测到文字" : screening?.state === "not-needed" ? "无需翻译" : "手动跳过" };
  if (options.needsScreen?.(image) ?? (!screening && !image.ocrCompleted && !!image.sourceFile)) return pending("filter");
  if (options.needsRefine?.(image)) return pending("refine");
  const group = unityImageResultGroup(image);
  if (group === "excluded") return { group: "original", label: screening?.sourceSkip ? "当前语言规则跳过" : "无需翻译" };
  if (group === "empty") return { group: "original", label: "未检测到文字" };
  if (group === "manual-review" || group === "review") return { group: "confirm", stage: "recognize", label: "文字区域需核对" };
  if (!image.ocrCompleted) return pending("recognize");

  const regions = selectedGameImageRegions(image, options.confidence ?? 50, options.includeRegion);
  if (regions.some(region => !region.translation.trim() || target && region.translationTarget && region.translationTarget !== target)) return pending("translate");
  if (regions.some(region => region.error === imageSemanticReviewPending || options.needsReview?.(region))) return pending("review");
  return pending("render");
}
