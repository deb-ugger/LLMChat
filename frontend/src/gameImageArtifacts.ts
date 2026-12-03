import type { Settings } from "./api";
import { blobSha256Hex, sha256Hex } from "./fileFingerprint";
import type { ImageNameMemory } from "./gameImageNames";
import { gameImageNameInputs } from "./gameImageNames";
import { gameTaskPrompt, type GamePromptSelection } from "./gamePrompts";
import { fileStat } from "./localDocFile";
import { resolveFeatureLlm } from "./modelPresets";
import type { UnityImage, UnityImageRegion, UnityProject } from "./unityOffline";
import { unityImageWorkDone } from "./unityWorkflow";
import { gameModelExecution } from "./gameModelPerformance";
import { gameLlamaInputKey } from "./gameLlamaParameters";

const digest = (values: unknown) => sha256Hex(new TextEncoder().encode(JSON.stringify(values)).buffer);

export function imageRegionRenderInputs(regions: readonly UnityImageRegion[]) {
  return regions.flatMap(region => region.selected
    ? [[region.x0, region.y0, region.x1, region.y1, region.text, region.translation, region.translationTarget]] : []);
}

export function gameImageTranslationInputs(profile: readonly unknown[], target: string, names?: ImageNameMemory) {
  const inputs = new Map<string, Promise<string>>();
  return (text: string) => {
    let key = inputs.get(text);
    if (!key) {
      key = digest(["image-translation-v1", profile, target, text, gameImageNameInputs(text, target, names)]);
      inputs.set(text, key);
    }
    return key;
  };
}

export function gameImageRenderInputs(settings: Settings, model: string, selection: GamePromptSelection, languages: { source?: string; target?: string },
  cleanBase: (image: UnityImage) => (() => Promise<Blob>) | undefined) {
  const connection = model ? resolveFeatureLlm(settings, model) : undefined;
  const prompt = model ? gameTaskPrompt("layout", selection, languages) : undefined;
  const parameters = model ? gameLlamaInputKey("layout", model, gameModelExecution(selection, "layout", model).llamaParameters) : [];
  return async (image: UnityImage, regions: readonly UnityImageRegion[]) => {
    const readBase = cleanBase(image);
    const base = readBase && await blobSha256Hex(await readBase());
    return digest(["image-render-v1", image.sourceHash, image.width, image.height, image.name, base,
      connection?.model, connection?.apiUrl, prompt, languages.target, imageRegionRenderInputs(regions), ...parameters]);
  };
}

export async function hasStaleImageTranslation(images: readonly UnityImage[], input: (text: string) => Promise<string>,
  includeRegion: (text: string) => boolean, signal: AbortSignal) {
  for (const image of images) {
    if (!image.selected || isAdoptedImageRender(image)) continue;
    for (const region of image.regions) {
      signal.throwIfAborted();
      if (region.selected && !region.translationManual && region.translationInput && includeRegion(region.text) &&
          region.translationInput !== await input(region.text)) return true;
    }
  }
  return false;
}

export function isAdoptedImageRender(image: UnityImage) {
  return image.renderedKind === "imported" || !!image.renderedHash && image.screening?.redrawResultHash === image.renderedHash;
}

export function gameImageRedrawSelected(image: UnityImage) {
  const screening = image.screening;
  return image.ocrCompleted && !image.noTranslationNeeded && !!screening?.redrawSelected && !screening.sourceSkip &&
    (!!image.renderedFile || image.selected && screening.state === "candidate");
}

export async function needsGameImageRender(project: UnityProject, target: string,
  input: ReturnType<typeof gameImageRenderInputs>, regions: (image: UnityImage) => UnityImageRegion[], signal: AbortSignal) {
  for (const image of project.images || []) {
    signal.throwIfAborted();
    if (!image.selected || image.noTranslationNeeded || gameImageRedrawSelected(image)) continue;
    if (!unityImageWorkDone(image, target)) return true;
    if (!isAdoptedImageRender(image) && image.renderedInput !== image.renderedHash + ":" + await input(image, regions(image))) return true;
    if (!await imageRenderFileExists(project, image)) return true;
  }
  return false;
}

export async function imageRenderFileExists(project: UnityProject, image: UnityImage) {
  if (!image.renderedFile || !image.renderedHash) return false;
  try {
    return (await fileStat(project.folder + "/" + image.renderedFile)).size > 0;
  } catch {
    return false;
  }
}
