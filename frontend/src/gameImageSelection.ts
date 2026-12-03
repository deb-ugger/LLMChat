import type { UnityImage } from "./unityOffline";

export function gameImageRedrawSelected(image: UnityImage) {
  const screening = image.screening;
  return image.ocrCompleted && !image.noTranslationNeeded && !!screening?.redrawSelected && !screening.sourceSkip &&
    (screening.redrawOnly === true || !!image.renderedFile || image.selected && screening.state === "candidate");
}

export function gameImageUsesRedrawOnly(image: UnityImage) {
  return image.screening?.redrawOnly === true || gameImageRedrawSelected(image);
}

export function gameImageSelectedForTranslation(image: UnityImage) {
  return image.selected && !gameImageUsesRedrawOnly(image);
}
