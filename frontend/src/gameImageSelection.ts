import type { UnityImage } from "./unityOffline";

export const retainedTinyRedrawReason = "选区过小，无法安全补底和排字，已保留原字";
export const retainedTransparentRedrawReason = "无法安全分离透明图的文字与底图，已保留原字";
export const retainedLogoRedrawReason = "标题文字与装饰无法安全分离，已保留原字";
export const retainedOutlineRedrawReason = "原字描边或底纹无法验证，已保留原字";
export const retainedWordmarkReason = "字标专名待写入工程词表，已保留原字";
export const retainedWordmarkMismatchReason = "两张字标的片假名读法未能取得一致，已保留原字";

export function retainedGameRedrawCount(regions: UnityImage["regions"]) {
  return regions.filter(region => region.reviewReason?.endsWith("已保留原字")).length;
}

export function imageNeedsRedrawCoverageReview(image: UnityImage) {
  const { renderedHash, screening } = image;
  return !!renderedHash && image.renderedKind !== "imported" && !!image.renderedFile &&
    screening?.redrawResultHash === renderedHash && screening.redrawCoverageApprovedHash !== renderedHash &&
    retainedGameRedrawCount(image.regions) > 0;
}

export function approveGameImageRedrawCoverage(image: UnityImage): UnityImage {
  if (!image.screening || !imageNeedsRedrawCoverageReview(image)) return image;
  return { ...image, screening: { ...image.screening, redrawCoverageApprovedHash: image.renderedHash } };
}

export function isImportedGameImageResult(image: UnityImage) {
  return image.renderedKind === "imported" && image.completed && !!image.renderedFile && !image.error;
}

export function gameImageRecognitionDone(image: UnityImage) {
  return image.ocrCompleted || isImportedGameImageResult(image);
}

export function gameImageRedrawSelected(image: UnityImage) {
  const screening = image.screening;
  if (!screening?.redrawSelected || !image.sourceFile) return false;
  if (screening.redrawOnly) return true;
  return image.ocrCompleted && !image.noTranslationNeeded && !screening.sourceSkip &&
    (!!image.renderedFile || image.selected && screening.state === "candidate");
}

export function gameImageUsesRedrawOnly(image: UnityImage) {
  return image.screening?.redrawOnly === true || gameImageRedrawSelected(image);
}

export function gameImageSelectedForTranslation(image: UnityImage) {
  return image.selected && !gameImageUsesRedrawOnly(image);
}
