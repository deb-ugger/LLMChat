import { useRef, useState } from "react";
import { fastImageRecognition, imagePhaseNames } from "../../gameImageFlow";
import type { Settings, TranslateProvider } from "../../api";
import type { OutputLevel } from "../../appOutput";
import type { GameTestImageOptions } from "../../gameModelPreset";
import type { prepareGameOllamaModels, translateGameWithOllama } from "../../gameOllama";
import { gameImageTranslationProblem, rereadGameRedrawRows, type recognizeGameImage, type renderGameImage } from "../../gameImageModel";
import type { GameOcrInputBudget } from "../../gameImageRecognitionInput";
import { compactGameImageCaption, needsImageSemanticReview, reviewGameImageTranslation } from "../../gameImageSemanticReview";
import { createGameImageOcrReuse, defaultGameImageReview, defaultGameImageVision, gameImageCleanBase, gameImageRedrawSelected, gameImageVisionForAsset, prepareGameImageRedraw, type redrawGameImages, type GameImageRedrawProfileId } from "../../gameImagePlacement";
import { translateNamedImageText, withVisibleGameImageNames, type ImageNameMemory, type collectGameImageNames } from "../../gameImageNames";
import { gameImageRegionLanguageFilter, localGameImageScreeningLanes } from "../../gameImageScreening";
import { defaultUnityImageScreening, needsUnityImageScreening, unityImageRefinementPending, type screenUnityImages, type refineUnityImages,
  type refineUnityImagesLocally, type recognizeUnityReviewCrops, type UnityImageScreeningOptions } from "../../unityImageFiltering";
import type { measureGameAsync, modelConcurrency } from "../../gameModelPerformance";
import { gameLlamaInputKey } from "../../gameLlamaParameters";
import { gameTaskPrompt } from "../../gamePrompts";
import { gameImageRenderInputs, gameImageTranslationInputs, imageRenderFileExists, isAdoptedImageRender } from "../../gameImageArtifacts";
import { gameImageRecognitionDone, gameImageSelectedForTranslation } from "../../gameImageSelection";
import type { loadLocalModelProfiles, resolveFeatureLlm } from "../../modelPresets";
import type { readUnitySourceImage } from "../../unityImagePreview";
import { createUnityImageOcr, isImageRenderIssue, selectedGameImageRegions, type processUnityImages } from "../../unityImages";
import type { UnityProject, UnityImage, UnityProgress } from "../../unityOffline";
import type { buildUnityTranslateOptions, GameTranslationKind } from "../../unityTranslation";
import { createUnityEnginePool, type UnityEngineChoice } from "../../unityEnginePool";
import type { OcrMode } from "../../api";

type ImageLog = (message: string, level?: OutputLevel) => void;
import type { GameImageStage } from "../../gameImageListStatus";

type ImageProgress = (value: UnityProgress) => void;
type PromptSelection = NonNullable<Parameters<typeof gameTaskPrompt>[1]>;
type ImageTranslationOptions = ReturnType<typeof buildUnityTranslateOptions> & {
  imageReviewOptions?: ReturnType<typeof buildUnityTranslateOptions>;
  engineIds?: TranslateProvider[];
  onlySourceLanguage?: boolean;
  skipTargetLanguage?: boolean;
};
type ImageRun = { source: string; target: string; onlySourceLanguage?: boolean; skipTargetLanguage?: boolean;
  translationKind: GameTranslationKind; engines?: UnityEngineChoice[]; imageTask?: UnityImagePhase;
  imageOcrMode?: OcrMode; imageOcrBudgetSnapshot?: GameOcrInputBudget; imageVisionModel?: string; imageLayoutModel?: string;
  imageReviewModel?: string; imageRedrawProfile?: GameImageRedrawProfileId;
  imageConfidenceThreshold?: number; imageConcurrency?: number; imageScreeningOptions?: UnityImageScreeningOptions };
type ImageRequestPorts = { translateGameWithOllama: typeof translateGameWithOllama; imageLog: ImageLog };
type ImageBatchPorts<T extends ImageRun> = ImageRequestPorts & {
  root: string;
  settings: Settings;
  picture: NonNullable<GameTestImageOptions["translation"]>;
  promptState: { scope: string; selection: PromptSelection };
  imageTask: () => UnityImagePhase;
  imageConcurrency: number;
  imageConfidenceThreshold: number;
  gameModels: string[];
  setRedrawingId: (id?: string) => void;
  reportImageActivity: (phase: GameImageStage, id: string, running: boolean) => void;
  clearImageActivity: (phase: GameImageStage) => void;
  setMessage: (message: string) => void;
  translationOptions: (run: T, forImages: true) => Promise<ImageTranslationOptions>;
  measureGameAsync: typeof measureGameAsync;
  modelConcurrency: typeof modelConcurrency;
  prepareGameOllamaModels: typeof prepareGameOllamaModels;
  loadLocalModelProfiles: typeof loadLocalModelProfiles;
  resolveFeatureLlm: typeof resolveFeatureLlm;
  readUnitySourceImage: typeof readUnitySourceImage;
  collectGameImageNames: typeof collectGameImageNames;
  recognizeGameImage: typeof recognizeGameImage;
  renderGameImage: typeof renderGameImage;
  recognizeUnityReviewCrops: typeof recognizeUnityReviewCrops;
  screenUnityImages: typeof screenUnityImages;
  refineUnityImages: typeof refineUnityImages;
  refineUnityImagesLocally: typeof refineUnityImagesLocally;
  redrawGameImages: typeof redrawGameImages;
  processUnityImages: typeof processUnityImages;
  publishTranslation: (project: UnityProject) => void;
  saveTranslation: (project: UnityProject) => Promise<void>;
  invalidatePatch: () => void;
  writeImage: (project: UnityProject, image: UnityImage, blob: Blob) => Promise<{ path: string; hash: string }>;
  persistImageStates: (project: UnityProject, images: UnityImage[], scope: string) => Promise<unknown>;
  persistRenderedState: (project: UnityProject, image: UnityImage) => Promise<unknown>;
};

export function useImageOrchestration() {
  const [redrawingId, setRedrawingId] = useState<string>();
  const imageTask = useRef<UnityImagePhase>("filter");
  return { redrawingId, setRedrawingId, imageTask };
}

export const unityImagePhaseNames = imagePhaseNames;
export const unityImagePhases = Object.keys(imagePhaseNames) as UnityImagePhase[];
export type UnityImagePhase = keyof typeof unityImagePhaseNames;

export function hasUnityImagePhase(p: UnityProject, phase: UnityImagePhase, run: Pick<ImageRun, "imageScreeningOptions" | "imageReviewModel">,
  picture: Pick<ImageRun, "source" | "target" | "translationKind">) {
  const images = p.images || [];
  const screening = run.imageScreeningOptions ?? defaultUnityImageScreening;
  if (phase === "redraw") return images.some(gameImageRedrawSelected);
  if (phase === "filter") return images.some(image => needsUnityImageScreening(image, picture.source, picture.target, screening));
  if (phase === "refine") return images.some(image => unityImageRefinementPending(image, screening.refine));
  if (phase === "review" && (!run.imageReviewModel || picture.translationKind === "engine")) return false;
  return images.some(image => gameImageSelectedForTranslation(image) && (phase === "recognize"
    ? !gameImageRecognitionDone(image) : phase === "render" ? gameImageRecognitionDone(image) && !image.noTranslationNeeded
    : image.ocrCompleted && !isAdoptedImageRender(image)));
}

export function unityImageTranslationInputs(options: ImageTranslationOptions, names: ImageNameMemory) {
  return gameImageTranslationInputs(
    [options.provider, options.engineIds, options.source, options.model, options.apiUrl, options.prompt,
      ...gameLlamaInputKey("image", options.model ?? "", options.llamaParameters)], options.target || "zh-CN", names);
}

export async function runImageRegionTranslation(options: ImageTranslationOptions, provider: string, text: string,
  parentSignal: AbortSignal, phase: "translate" | "review" | undefined, { translateGameWithOllama, imageLog }: ImageRequestPorts) {
  const { imageReviewOptions, ...primary } = options;
  const translate = async (config: ReturnType<typeof buildUnityTranslateOptions>) => {
    const signal = AbortSignal.any([parentSignal, AbortSignal.timeout(provider === "llm" ? 120000 : 30000)]);
    const response = await translateGameWithOllama(text, { signal }, { ...config, provider }, imageLog);
    if (!response.ok) throw Object.assign(new Error(response.error || response.code || "图片文字翻译失败"), { code: response.code });
    return response.translation;
  };
  if (phase === "translate") return translate(primary);
  if (phase === "review") {
    if (!imageReviewOptions) throw new Error("请选择图片译文复核模型");
    return translate(imageReviewOptions);
  }
  let primaryError: unknown;
  try {
    const translated = await translate(primary);
    const issue = gameImageTranslationProblem(text, translated, options.target);
    if (!issue) return translated;
    primaryError = new Error(issue);
  } catch (error) {
    primaryError = error;
  }
  parentSignal.throwIfAborted();
  if (provider !== "llm" || !imageReviewOptions) throw primaryError;
  try {
    const reviewed = await translate(imageReviewOptions);
    const issue = gameImageTranslationProblem(text, reviewed, options.target);
    if (issue) throw new Error(issue);
    return reviewed;
  }
  catch (reviewError) {
    parentSignal.throwIfAborted();
    const describe = (error: unknown) => error instanceof Error ? error.message : String(error);
    throw new Error(`图片初译失败（${describe(primaryError)}），复核重译失败（${describe(reviewError)}）`);
  }
}

export async function runImageTranslation<T extends ImageRun>(p: UnityProject, controller: AbortController, run: T, onProgress: ImageProgress,
  ports: ImageBatchPorts<T>) {
  const { root, settings, picture, promptState, imageTask, imageConcurrency, imageConfidenceThreshold, gameModels, translationOptions,
    setRedrawingId, setMessage, imageLog, reportImageActivity, clearImageActivity, measureGameAsync, modelConcurrency, loadLocalModelProfiles, resolveFeatureLlm, prepareGameOllamaModels,
    readUnitySourceImage, collectGameImageNames, recognizeGameImage, renderGameImage, recognizeUnityReviewCrops, screenUnityImages, refineUnityImages,
    refineUnityImagesLocally, redrawGameImages, processUnityImages, publishTranslation, saveTranslation, invalidatePatch, writeImage,
    persistImageStates, persistRenderedState } = ports;
  if ((p.scanRevision || 0) < 5) throw new Error("当前工程尚未扫描图片，请更新扫描，或跳过步骤 2.2");
  run = { ...run, source: picture.source, target: picture.target, onlySourceLanguage: picture.onlySourceLanguage,
    skipTargetLanguage: picture.skipTargetLanguage, translationKind: picture.kind, engines: picture.engines };
  const phase = run.imageTask || imageTask();
  controller.signal.throwIfAborted();
  if (!hasUnityImagePhase(p, phase, run, run)) {
    onProgress({ completed: 0, total: 0, detail: "图片已完成或没有选中的图片" });
    return p;
  }
  if (phase === "redraw") {
    const images = p.images || [];
    const scope = promptState.scope + ":images";
    const include = gameImageRegionLanguageFilter(run.source, run.target, run.onlySourceLanguage !== false, run.skipTargetLanguage !== false);
    const visionModel = run.imageVisionModel || defaultGameImageVision(gameModels);
    const reviewModel = run.imageReviewModel || defaultGameImageReview(gameModels);
    if (!visionModel) throw new Error("请为 AI 风格重绘配置视觉识字模型");
    const names = collectGameImageNames(p.entries, root, run.target, settings.textGlossary);
    let next = p;
    let translationConfiguration: Promise<ImageTranslationOptions> | undefined;
    const translate = async (source: string, visible?: ReadonlyMap<string, string>) => {
      const options = await (translationConfiguration ??= translationOptions(run, true));
      return translateNamedImageText(source,
        input => runImageRegionTranslation(options, options.engineIds?.[0] || options.provider || "llm", input, controller.signal, undefined, ports),
        run.target, withVisibleGameImageNames(names, visible));
    };
    try {
      const result = await redrawGameImages(images, run.imageRedrawProfile ?? "auto", run.target, controller.signal, {
        onStart: setRedrawingId,
        onActivity: (id, running) => reportImageActivity("redraw", id, running),
        timingScope: scope,
        classification: { settings, model: visionModel, selection: promptState.selection },
        wordmark: {
          confirmedTerms: names.confirmedTerms,
          recognize: (image, blob, report) => recognizeGameImage(settings, gameImageVisionForAsset(visionModel, image.name, gameModels), blob, controller.signal,
            "recognize", promptState.selection, { source: run.source, target: run.target, assetName: image.name, names,
              imageOcrBudget: run.imageOcrBudgetSnapshot, redrawRead: "initial" }, report),
        },
        prepare: (image, blob, report) => prepareGameImageRedraw(image, controller.signal, {
          recognize: verifyMissingText => recognizeGameImage(settings, gameImageVisionForAsset(visionModel, image.name, gameModels), blob, controller.signal,
            "recognize", promptState.selection, { source: run.source, target: run.target, assetName: image.name, names,
              imageOcrBudget: run.imageOcrBudgetSnapshot, redrawRead: verifyMissingText ? "verify" : "initial" }, report),
          translate, confirmedTerms: names.confirmedTerms,
          validate: (source, output) => gameImageTranslationProblem(source, output, run.target),
          include, target: run.target, confidence: run.imageConfidenceThreshold ?? imageConfidenceThreshold,
          onProgress: detail => report(detail, "info"),
        }),
        translateAnnotation: translate,
        compactOutline: reviewModel ? (image, region, limit, report) => compactGameImageCaption(settings, reviewModel,
          image, region, limit, run.target, controller.signal, promptState.selection, report, names.confirmedTerms) : undefined,
        rereadOutline: (blob, rows, context, report, rendered) => rereadGameRedrawRows(settings, visionModel, blob, rows,
          context, controller.signal, promptState.selection, report, rendered),
        read: image => readUnitySourceImage(p, image, controller.signal),
        write: (image, blob) => measureGameAsync(scope, "saveMs", () => writeImage(p, image, blob)),
        persist: async image => {
          await persistImageStates(p, [image], scope);
          next = { ...next, images: (next.images || []).map(previous => previous.id === image.id ? image : previous) };
          publishTranslation(next);
          invalidatePatch();
        },
      }, onProgress, imageLog).finally(() => { setRedrawingId(undefined); clearImageActivity("redraw"); });
      if (result.failed) throw new Error(`${result.failed} / ${result.total} 张重绘失败，失败项仍可重试`);
      imageLog(`AI 风格重绘完成 · ${result.total} 张`, "success");
    } finally {
      if (next !== p) await saveTranslation(next);
    }
    return next;
  }
  if (phase === "filter" || phase === "refine") {
    const signal = controller.signal;
    const scope = promptState.scope + ":images";
    const working = [...(p.images || [])];
    const indexes = new Map(working.map((image, index) => [image.id, index]));
    let current = p, lastPublish = 0;
    const io = {
      onActivity: (id: string, running: boolean) => reportImageActivity(phase, id, running),
      read: (image: UnityImage) => measureGameAsync(scope, "processingMs", () => readUnitySourceImage(p, image, signal)),
      persist: async (rows: UnityImage[]) => {
        await persistImageStates(p, rows, scope);
        for (const row of rows) working[indexes.get(row.id)!] = row;
        current = { ...p, images: working };
        if (performance.now() - lastPublish >= 350) {
          lastPublish = performance.now();
          publishTranslation({ ...current, images: working.slice() });
        }
      },
    };
    try {
      const screening = run.imageScreeningOptions ?? defaultUnityImageScreening;
      if (phase === "filter") {
        const model = screening.filterModel;
        if (model === "") throw new Error("请选择筛选视觉模型");
        const lanes = model ? modelConcurrency(promptState.scope,"screen",model) : localGameImageScreeningLanes(run.imageConcurrency || imageConcurrency);
        if (model) await prepareGameOllamaModels([{ connection: { ...resolveFeatureLlm(settings, model), localModel: !!loadLocalModelProfiles()[model] }, lanes }], signal, imageLog);
        const result = await screenUnityImages(p, signal, { source: run.source, target: run.target,
          concurrency: lanes, timingScope: scope, model, strategy: model ? "full" : screening.strategy },
        { ...io, recognize: model ? blob => recognizeGameImage(settings, model, blob, signal, "screen", promptState.selection, { source: run.source, target: run.target }, imageLog) : undefined }, onProgress,
        (message, fallback) => imageLog(message, fallback ? "warning" : "info"));
        imageLog("筛选完成 · 检测到字 " + result.candidate + " · 待复核 " + result.review + " · 未检测到字 " + result.noText + " · 失败 " + result.failed, result.failed ? "warning" : "success");
        if (result.failed) throw new Error("部分图片筛选失败，已保存结果，可继续");
      } else {
        const refine = screening.refine;
        if (refine.method === "off") return p;
        const selected = working.filter(image => unityImageRefinementPending(image, refine));
        if (!selected.length) { onProgress({ completed: 0, total: 0, detail: "没有待复筛图片" }); return p; }
        let result;
        if (refine.method === "local") result = await refineUnityImagesLocally(p, signal, scope, refine, io, onProgress,
          (message, fallback) => imageLog(message, fallback ? "warning" : "info"));
        else {
          const model = refine.model ?? defaultGameImageVision(gameModels);
          if (!model) throw new Error("请选择复筛视觉模型");
          const lanes = modelConcurrency(promptState.scope, "refine", model);
          await prepareGameOllamaModels([{ connection: { ...resolveFeatureLlm(settings, model), localModel: !!loadLocalModelProfiles()[model] }, lanes }], signal, imageLog);
          result = await refineUnityImages(p, signal, lanes, { ...io,
            recognize: (blob, regions) => recognizeUnityReviewCrops(settings, model, blob, regions, signal, promptState.selection, imageLog, refine.confidence) }, onProgress);
        }
        imageLog("自动复筛完成 · 确认有字 " + result.candidate + " · 未检测到字 " + result.noText + " · 仍有疑问 " + result.review +
          " · 视觉请求 " + result.modelRequests + " · 失败 " + result.failed, result.failed ? "warning" : "success");
        if (result.failed) throw new Error("部分图片复筛失败，已保存结果，可继续");
      }
      return current;
    } finally {
      if (current !== p) await saveTranslation({ ...current, images: working.slice() });
    }
  }
  if (phase === "review") {
    const include = gameImageRegionLanguageFilter(run.source, run.target, run.onlySourceLanguage !== false, run.skipTargetLanguage !== false);
    const reviewPrompt = gameTaskPrompt("review", promptState.selection, { target: run.target });
    const pending = p.images?.some(image => gameImageSelectedForTranslation(image) && image.ocrCompleted && !isAdoptedImageRender(image) &&
      selectedGameImageRegions(image, run.imageConfidenceThreshold ?? imageConfidenceThreshold, include).some(region =>
        !region.translation.trim() || region.translationTarget && region.translationTarget !== run.target ||
        region.error && !isImageRenderIssue(region.error) || gameImageTranslationProblem(region.text, region.translation, run.target) ||
        needsImageSemanticReview(region, run.imageReviewModel, run.target, reviewPrompt)));
    if (!pending) {
      onProgress({ completed: 0, total: 0, detail: "没有待复核的图片译文" });
      return p;
    }
  }
  if(phase==="recognize"&&run.imageVisionModel!==undefined&&!run.imageVisionModel)throw new Error("请选择识字视觉模型");
  if(phase==="render"&&run.imageLayoutModel!==undefined&&!run.imageLayoutModel)throw new Error("请选择断行排版模型");
  const visionModel = phase === "recognize" ? run.imageVisionModel : undefined;
  const recognitionGroup = visionModel ? (image: UnityImage) => gameImageVisionForAsset(visionModel, image.name, gameModels) : undefined;
  const localMode = run.imageOcrMode || "fast";
  const fastLocalOcr = phase === "recognize" && !visionModel && localMode === "fast";
  const pendingRecognition = phase === "recognize" ? (p.images || []).filter(image =>
    gameImageSelectedForTranslation(image) && !gameImageRecognitionDone(image) && !(fastLocalOcr && fastImageRecognition(image))) : [];
  const configuredOcrLanes = Math.max(1, Math.min(8, run.imageConcurrency || imageConcurrency));
  const ocrCount = visionModel ? modelConcurrency(promptState.scope, "recognize", visionModel)
    : fastLocalOcr ? localGameImageScreeningLanes(configuredOcrLanes) : configuredOcrLanes;
  const options: ImageTranslationOptions = phase === "translate" || phase === "review" ? await translationOptions(run, true) :
    { provider: "llm", source: run.source, target: run.target, onlySourceLanguage: run.onlySourceLanguage, skipTargetLanguage: run.skipTargetLanguage }, deviceMessages=new Set<string>(),
    ocr=Array.from({length: Math.min(ocrCount, pendingRecognition.length)},()=>createUnityImageOcr(localMode,"auto",(message)=>{if(!deviceMessages.has(message)){deviceMessages.add(message);setMessage(message);}}));
  const activeLocalOcr = () => !fastLocalOcr && ocr[0]?.isGpu ? Math.min(2, ocr.length) : ocr.length;
  const primaryProvider = options.provider; if (!primaryProvider) throw new Error("未选择图片翻译引擎");
  const imageNames = collectGameImageNames(p.entries, root, options.target || run.target, settings.textGlossary);
  const ocrReuse = createGameImageOcrReuse(promptState.scope + ":images");
  const request = (provider: string, text: string) => translateNamedImageText(text,
    input => runImageRegionTranslation(options, provider, input, controller.signal, phase === "review" ? "review" : "translate", ports), options.target || "", imageNames);
  const translationLanes = Math.max(options.llmConcurrency || 1, options.imageReviewOptions?.llmConcurrency || 1);
  const layoutLanes = run.imageLayoutModel ? modelConcurrency(promptState.scope, "layout", run.imageLayoutModel) : 1;
  const pool = options.provider !== "llm" && options.engineIds?.length ? createUnityEnginePool(options.engineIds.map(id => ({ id, enabled: true })), controller.signal, request, { timingScope: promptState.scope + ":images" }) : null;
  let current = p;
  const cancelOcr = () => { void Promise.all(ocr.map(engine=>engine.dispose())); }; controller.signal.addEventListener("abort", cancelOcr, { once: true });
  let lastPublish=0;
  try {
    if (visionModel && ocrCount > 1) {
      await prepareGameOllamaModels([{
        connection: { ...resolveFeatureLlm(settings, visionModel), localModel: !!loadLocalModelProfiles()[visionModel] },
        lanes: ocrCount,
      }], controller.signal, imageLog);
    } else if ((phase === "translate" || phase === "review") && primaryProvider === "llm") {
      const connections = [phase === "review" ? options.imageReviewOptions : options].flatMap(connection =>
        connection?.llmConcurrency && connection.llmConcurrency > 1 ? [{ connection, lanes: connection.llmConcurrency }] : []);
      await prepareGameOllamaModels(connections, controller.signal, imageLog);
    }
    if (ocr.length && run.imageVisionModel === undefined) {await ocr[0].prepare();await Promise.all(ocr.slice(1,activeLocalOcr()).map(engine=>engine.prepare()));}
    current = await processUnityImages(p, controller.signal, {
      trackReview: phase === "review",
      onActivity: (id, running) => reportImageActivity(phase, id, running),
      timingScope: promptState.scope + ":images",
      concurrency: ocrCount,
      recognitionGroup,
      translationConcurrency: Math.max(translationLanes, layoutLanes), regionConcurrency: translationLanes,
      targetLanguage: options.target,
      reviewModel: options.imageReviewOptions?.model,
      reviewPrompt: gameTaskPrompt("review", promptState.selection, { target: options.target || run.target }),
      translationInput: phase === "translate" ? unityImageTranslationInputs(options, imageNames) : undefined,
      renderInput: phase === "render" ? gameImageRenderInputs(settings, run.imageLayoutModel || "", promptState.selection, run,
        image => gameImageCleanBase(image, p.images || [], row => readUnitySourceImage(p, row, controller.signal))) : undefined,
      checkRendered: imageRenderFileExists,
      review: phase === "review" && options.imageReviewOptions?.model ? (image, region) =>
        reviewGameImageTranslation(settings, options.imageReviewOptions!.model!, image, region, options.target || run.target,
          controller.signal, promptState.selection, imageLog) : undefined,
      includeRegion: phase !== "recognize" ? gameImageRegionLanguageFilter(options.source || "auto", options.target || "zh-CN",
        !!options.onlySourceLanguage, !!options.skipTargetLanguage) : undefined,
      cachedRecognition: fastLocalOcr ? fastImageRecognition : undefined,
      onTranslationFailures: phase === "translate" && options.imageReviewOptions ?
        (count, details) => imageLog(count + " 张图片有待复核的区域，已保存成功译文\n" + details, "warning") : undefined,
      read: image => measureGameAsync(promptState.scope + ":images", "processingMs", () => readUnitySourceImage(p, image, controller.signal)),
      recognize: (blob, stage, worker = 0, image) => {
        if (!visionModel) return measureGameAsync(promptState.scope + ":images", "ocrMs",
          () => ocr[worker % activeLocalOcr()].recognize(blob, stage));
        const model = gameImageVisionForAsset(visionModel, image?.name || "", gameModels);
        const placement = { assetName: image?.name, cleanBase: image && gameImageCleanBase(image, p.images || [],
          candidate => readUnitySourceImage(p, candidate, controller.signal)) };
        return ocrReuse.read(blob, model, placement, controller.signal, () => ocr[worker % ocr.length].recognizeVision(blob, stage, controller.signal,
          fallback => recognizeGameImage(settings, model, blob, controller.signal, "recognize", promptState.selection,
            { source: run.source, target: run.target, ...placement, names: imageNames, imageOcrBudget: run.imageOcrBudgetSnapshot }, imageLog, fallback),
          message => imageLog(message, "warning")));
      },
      translate: text => pool ? pool.translate(text) : request(primaryProvider, text), render: (blob,regions,image)=>renderGameImage(settings,run.imageLayoutModel||"",blob,regions,controller.signal,promptState.selection,{source:run.source,target:run.target},(text,level)=>imageLog(`${image.name} · ${text}`,level),{assetName:image.name,cleanBase:gameImageCleanBase(image,p.images||[],candidate=>readUnitySourceImage(p,candidate,controller.signal))}),
      write: (project, image, blob) => measureGameAsync(promptState.scope + ":images", "saveMs", () => writeImage(project, image, blob)),
      persist: async (next, image) => { current = next;if(performance.now()-lastPublish>=100){lastPublish=performance.now();publishTranslation({ ...next, images: [...(next.images || [])] });} const snapshot = structuredClone(image); await persistRenderedState(next, snapshot); },
      validate: (source, translated) => gameImageTranslationProblem(source, translated, options.target),
    }, onProgress, run.imageConfidenceThreshold ?? 50, phase === "translate" || phase === "review" ? "translate-only" : phase);
    if (ocrReuse.hits) imageLog(`已复用 ${ocrReuse.hits} 张相同图片的正式识别结果`, "info");
    return current;
  } finally { pool?.dispose(); controller.signal.removeEventListener("abort", cancelOcr); await Promise.all(ocr.map(engine=>engine.dispose())); await saveTranslation(current); }
}
