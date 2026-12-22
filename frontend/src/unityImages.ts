import { measureGameWork } from "./gameModelPerformance";
import { ImageRecognitionCache } from "./imageRecognitionCache";
import {applyImageTextRules, gameOcrReadingOrder, usesUnityImageTextEvidence, type GameOcrLine} from "./imageTextRules";
import type { OcrMode } from "./api";
import type { UnityImage, UnityImageRegion, UnityProject, UnityProgress } from "./unityOffline";
import { LocalPaddleOcr, type PaddleOcrLine } from "./ocr/paddleOcr";
import { LocalMangaOcr } from "./ocr/mangaOcr";
import { NativeGameOcr } from "./ocr/nativeGameOcr";
import { isTranslationRefusal, TRANSLATION_REFUSAL } from "./unityTokens";
import { unityImageWorkDone } from "./unityWorkflow";
import { imageRegionRenderInputs, isAdoptedImageRender } from "./gameImageArtifacts";
import { gameImageRecognitionDone, gameImageSelectedForTranslation, gameImageUsesRedrawOnly, isImportedGameImageResult } from "./gameImageSelection";
import type { GameImageActivity } from "./gameImageListStatus";
import { gameImageJapaneseTextIssue } from "./gameDisplayText";
import { imageSemanticReviewPending, needsImageSemanticReview } from "./gameImageSemanticReview";
import { rpgIconAtlasReason, skipRpgIconAtlas } from "./gameImageScreening";

type ImageSemanticReview = { reviewModel?: string; reviewPrompt?: string; review?: (image: UnityImage, region: UnityImageRegion) => Promise<string> };
async function reviewImageRegion(image: UnityImage, region: UnityImageRegion, signal: AbortSignal, target: string | undefined,
  validate: (source: string, translation: string) => string, services: ImageSemanticReview) {
  if (!services.review || !needsImageSemanticReview(region, services.reviewModel, target, services.reviewPrompt)) return;
  region.beforeReview ??= { translation: region.translation, translationTarget: region.translationTarget, error: region.error };
  const translation = await services.review(image, region);
  signal.throwIfAborted();
  const problem = validate(region.text, translation) || gameImageJapaneseTextIssue(region.text, translation, target);
  if (problem || !translation.trim()) throw new Error(problem || "语义复核译文为空");
  region.translation = translation;
  region.beforeReview = { ...region.beforeReview, reviewedSource: region.text, reviewedTranslation: translation,
    reviewedTarget: target, reviewedModel: services.reviewModel, reviewedPrompt: services.reviewPrompt };
}

async function png(canvas: HTMLCanvasElement) {
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("无法生成图片译图");
  return blob;
}

export function mergeUnityOcrLines<T extends GameOcrLine>(lines: T[]): T[] {
  const blocks: { box: T; tail: T }[] = [];
  const token = (text: string) => /^[\d\s.,%+\-/:０-９]+$/u.test(text);
  for (const line of gameOcrReadingOrder(lines)) {
    const height = Math.max(1, line.y1 - line.y0); let match = -1, distance = Infinity;
    if (!token(line.text)) blocks.forEach(({ box, tail }, index) => {
      if (token(tail.text) || [...box.text.trim()].length <= 3) return;
      const previousHeight = Math.max(1, tail.y1 - tail.y0), ratio = height / previousHeight, gap = line.y0 - tail.y1;
      const overlap = Math.min(line.x1, tail.x1) - Math.max(line.x0, tail.x0), width = Math.max(1, Math.min(line.x1 - line.x0, tail.x1 - tail.x0));
      const aligned = Math.min(Math.abs(line.x0 - tail.x0), Math.abs((line.x0 + line.x1 - tail.x0 - tail.x1) / 2)) <= Math.max(height, previousHeight) * .7;
      if (ratio < .65 || ratio > 1.5 || gap < -Math.min(height, previousHeight) * .15 || gap > Math.max(height, previousHeight) * .65 || overlap / width < .7 || !aligned) return;
      if (gap < distance) { distance = gap; match = index; }
    });
    if (match < 0) { blocks.push({ box: { ...line }, tail: line }); continue; }
    const block = blocks[match], cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
    const separator = cjk.test([...block.box.text.trim()].at(-1) || "") && cjk.test([...line.text.trim()][0] || "") ? "" : " ";
    block.box = { ...block.box, text: block.box.text.trim() + separator + line.text.trim(),
      confidence: block.box.confidence === null || line.confidence === null ? null : Math.min(block.box.confidence, line.confidence),
      x0: Math.min(block.box.x0, line.x0), y0: Math.min(block.box.y0, line.y0), x1: Math.max(block.box.x1, line.x1), y1: Math.max(block.box.y1, line.y1) }; block.tail = line;
  }
  return blocks.map(block => block.box);
}

export async function maskUnityImageRegions(source: Blob, translated: Blob, regions: UnityImageRegion[]): Promise<Blob> {
  const original = await createImageBitmap(source); let rendered: ImageBitmap | undefined;
  try {
    rendered = await createImageBitmap(translated);
    const canvas = document.createElement("canvas"); canvas.width = original.width; canvas.height = original.height;
    const context = canvas.getContext("2d"); if (!context) throw new Error("无法创建译图预览");
    context.drawImage(rendered, 0, 0);
    for (const region of regions.filter(region => !region.selected)) {
      const x = Math.max(0, Math.floor(region.x0)), y = Math.max(0, Math.floor(region.y0));
      const width = Math.min(canvas.width - x, Math.ceil(region.x1) - x), height = Math.min(canvas.height - y, Math.ceil(region.y1) - y);
      if (width <= 0 || height <= 0) continue;
      context.clearRect(x, y, width, height); context.drawImage(original, x, y, width, height, x, y, width, height);
    }
    return await png(canvas);
  } finally { original.close(); rendered?.close(); }
}
const mangaCache=new ImageRecognitionCache<PaddleOcrLine[]>();
async function readMangaRegion(manga: LocalMangaOcr, bitmap: ImageBitmap, box: GameOcrLine, padding = 0) {
  const x = Math.max(0, box.x0 - padding), y = Math.max(0, box.y0 - padding);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.min(bitmap.width - x, Math.ceil(box.x1 - x + padding)));
  canvas.height = Math.max(1, Math.min(bitmap.height - y, Math.ceil(box.y1 - y + padding)));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法裁剪图片文字区域");
  context.drawImage(bitmap, x, y, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
  return manga.recognize(await createImageBitmap(canvas));
}

function isVerticalJapaneseRegion(box: GameOcrLine) {
  return box.y1 - box.y0 >= 1.4 * Math.max(1, box.x1 - box.x0) &&
    /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(box.text) && !/[\p{Script=Latin}\p{N}]/u.test(box.text);
}

export function createUnityImageOcr(mode: OcrMode,backend:"auto"|"wasm"|"webgpu"="auto",onDevice?:(message:string,fallback:boolean)=>void) {
  const paddle = mode === "native" ? new NativeGameOcr(onDevice)
    : new LocalPaddleOcr(mode, mode === "fast" ? { upscale: false, maxSide: 1280,backend,onDevice } : {backend,onDevice});
  const manga = mode === "manga" ? new LocalMangaOcr(onDevice) : null;
  const lifetime = new AbortController();
  return {
    prepare:()=>paddle.prepare(),
    get isGpu(){return paddle.isGpu;},
    async recognize(blob: Blob, stage: (value: string) => void): Promise<PaddleOcrLine[]> {
      const result = await paddle.recognize(blob, stage);
      if (!manga) return mergeUnityOcrLines(result.lines);
      if (!result.lines.length) return [];
      return mangaCache.run(blob,"manga-ocr-v1",lifetime.signal,async()=>{
      const bitmap = await createImageBitmap(blob);
      try {
        const lines: PaddleOcrLine[] = [];
        for (const box of result.lines) {
          stage(`日文增强识别 ${lines.length + 1} / ${result.lines.length}`);
          lines.push({ ...box, text: await readMangaRegion(manga, bitmap, box) });
        }
        return mergeUnityOcrLines(lines);
      } finally { bitmap.close(); }
      });
    },
    async recognizeVision(blob: Blob, stage: (value: string) => void, signal: AbortSignal,
      vision: (fallback: (blob: Blob) => Promise<PaddleOcrLine[]>) => Promise<GameOcrLine[]>, onRereadError: (message: string) => void) {
      let usedLocal = false;
      const lines = await vision(async source => {
        usedLocal = true;
        return mergeUnityOcrLines((await paddle.recognize(source, stage)).lines);
      });
      if (!manga || usedLocal) return lines;
      const candidates = lines.map((box, index) => ({ box, index })).filter(({ box }) => isVerticalJapaneseRegion(box));
      if (!candidates.length) return lines;
      const reread = [...lines];
      let bitmap: ImageBitmap | undefined;
      try {
        signal.throwIfAborted();
        bitmap = await createImageBitmap(blob);
        for (const [number, { box, index }] of candidates.entries()) {
          signal.throwIfAborted();
          stage(`Manga OCR 复读日文竖排 ${number + 1} / ${candidates.length}`);
          const text = (await readMangaRegion(manga, bitmap, box, 3)).trim();
          signal.throwIfAborted();
          if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) reread[index] = { ...box, text };
        }
      } catch (error) {
        signal.throwIfAborted();
        onRereadError(`Manga OCR 复读未完成，保留其余视觉识别结果：${error instanceof Error ? error.message : String(error)}`);
      } finally { bitmap?.close(); }
      return reread;
    },
    async dispose() {
      lifetime.abort(new Error("识别已取消"));
      await Promise.all([paddle.dispose(), manga?.dispose()]);
    },
  };
}

const noVisibleImageInk = "选区没有足够的可见笔画";
const imageInkReview = "选区没有可替换的笔画，请核对识别结果";

export function imageStepFailureSummary(detail: string) {
  const [headline] = detail.trim().split(/\r?\n/, 1);
  const failed = /^(\d+ 张图片未完成)(?:，|。|$)/.exec(headline);
  return failed ? `${failed[1]}，详见「失败条目」` : headline;
}

export function isImageRenderIssue(reason: string | undefined) {
  return !!reason && (reason.startsWith(noVisibleImageInk) ||
    /^(?:译文无法(?:以可读字号)?放入(?:原文字)?区域|文字区域(?:位于边框外|内没有足够的排版空间|超出图片或尺寸无效))/.test(reason));
}

export class UnityImageLayoutError extends Error {
  constructor(public readonly failures: { index: number; message: string }[]) {
    super(failures.map(failure => `区域 ${failure.index + 1}：${failure.message}`).join("；"));
  }
}
export async function renderUnityImage(source: Blob, regions: UnityImageRegion[], backgroundPrepared = false): Promise<Blob> {
  const bitmap = await createImageBitmap(source);
  try {
    const canvas = document.createElement("canvas"); canvas.width = bitmap.width; canvas.height = bitmap.height;
    const context = canvas.getContext("2d"); if (!context) throw new Error("无法创建图片画布");
    context.drawImage(bitmap, 0, 0);
    const failures: { index: number; message: string }[] = [];
    const selected = regions.map((region, index) => ({ region, index })).filter(item => item.region.selected);
    const boxes = selected.flatMap(({ region, index }) => {
      const x = Math.max(0, Math.floor(region.x0)), y = Math.max(0, Math.floor(region.y0));
      const width = Math.min(canvas.width - x, Math.ceil(region.x1) - x), height = Math.min(canvas.height - y, Math.ceil(region.y1) - y);
      if (width <= 0 || height <= 0) { failures.push({ index, message: "文字区域超出图片或尺寸无效，请调整区域位置" }); return []; }
      if (!region.translation.trim()) { failures.push({ index, message: "译文为空，请先翻译图片或填写该区域译文" }); return []; }
      if (isTranslationRefusal(region.text, region.translation)) { failures.push({ index, message: TRANSLATION_REFUSAL }); return []; }
      const samples:number[][]=[[],[],[],[]];
      const edge=(left:number,top:number,w:number,h:number)=>{const pixels=context.getImageData(left,top,w,h).data;for(let i=0;i<pixels.length;i+=4)for(let c=0;c<4;c++)samples[c].push(pixels[i+c]);};
      edge(x,y,width,1);if(height>1)edge(x,y+height-1,width,1);
      if(height>2){edge(x,y+1,1,height-2);if(width>1)edge(x+width-1,y+1,1,height-2);}
      const color = samples.map(values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]);
      return [{ region, index, x, y, width, height, color }];
    });
    // Prepare the boxes before painting any translations so overlapping boxes retain the painted text.
    for (const box of backgroundPrepared ? [] : boxes) {
      context.clearRect(box.x, box.y, box.width, box.height);
      if (box.color[3] > 16) { context.fillStyle = `rgba(${box.color[0]},${box.color[1]},${box.color[2]},${box.color[3] / 255})`; context.fillRect(box.x, box.y, box.width, box.height); }
    }
    const segmenter=new Intl.Segmenter(undefined,{granularity:"grapheme"});
    for (const box of boxes) {
      const paragraphs=box.region.translation.split(/\r\n|\r|\n/).map(text=>[...segmenter.segment(text)].map(item=>item.segment));
      const wrap = (size: number) => {
        context.font = `${size}px "Microsoft YaHei", "Yu Gothic", sans-serif`;
        const lines: string[] = [];
        for (const paragraph of paragraphs) {
          let line = "";
          for (const char of paragraph) {
            if (line && context.measureText(line + char).width > box.width - 4) { lines.push(line); line = ""; }
            line += char;
          }
          lines.push(line);
        }
        return lines;
      };
      const sourceLines = Math.max(1, box.region.text.split(/\r\n|\r|\n/).length);
      const initialSize = Math.min(48, Math.max(8, box.height / (sourceLines * 1.2)));
      const minimumSize = Math.max(8, initialSize * .75);
      let size = initialSize, lines = wrap(size);
      while (size > minimumSize && (lines.length * size * 1.2 > box.height - 2 || lines.some(line => context.measureText(line).width > box.width - 4))) {
        size = Math.max(minimumSize, size - .5); lines = wrap(size);
      }
      if (lines.length * size * 1.2 > box.height || lines.some(line => context.measureText(line).width > box.width)) { failures.push({ index: box.index, message: "译文无法放入原文字区域，请缩短译文、调整区域或替换译图" }); continue; }
      context.save(); context.beginPath(); context.rect(box.x, box.y, box.width, box.height); context.clip();
      context.fillStyle = box.color[3] <= 16 || box.color[0] * .299 + box.color[1] * .587 + box.color[2] * .114 > 128 ? "#151515" : "#ffffff";
      context.textAlign = "center"; context.textBaseline = "middle";
      lines.forEach((line, i) => context.fillText(line, box.x + box.width / 2, box.y + box.height / 2 + (i - (lines.length - 1) / 2) * size * 1.2));
      context.restore();
    }
    if (failures.length) throw new UnityImageLayoutError(failures);
    return png(canvas);
  } finally { bitmap.close(); }
}

/** Explicit single-image translation always replaces selected translations. */
export async function translateCurrentUnityImage(image:UnityImage,signal:AbortSignal,translate:(text:string)=>Promise<string>,validate:(source:string,translation:string)=>string,threshold=50,concurrency=1,includeRegion?:(text:string)=>boolean,targetLanguage?:string,review:ImageSemanticReview={},regionIndex?: number):Promise<UnityImage>{
  if (gameImageUsesRedrawOnly(image)) throw new Error("请先将图片移出 AI 风格重绘分组");
  if (!image.selected) throw new Error("请先勾选当前图片");
  const next={...image,regions:unityImageTranslationRegions(image.regions,threshold,image).map(region=>({...region})),completed:false,renderedFile:"",renderedHash:"",error:""};
  const cache=new Map<string,Promise<string>>();let failures=0;
  const single = regionIndex === undefined ? undefined : next.regions[regionIndex];
  if (regionIndex !== undefined && !single?.selected) throw new Error("请先勾选要翻译的区域");
  if (single) {
    next.regions = image.regions.map((region,index) => index === regionIndex ? single : region);
    next.noTranslationNeeded = false;
  }
  const selected = single ? [single] : next.regions.filter(region=>region.selected&&(includeRegion?.(region.text)??true));
  let cursor=0;
  const worker=async()=>{while(cursor<selected.length){const region=selected[cursor++];
    signal.throwIfAborted();if (!single) region.translation="";region.error="";
    try{if(!region.text.trim())throw new Error("原文为空，请填写该区域原文");let request=cache.get(region.text);if(!request){request=translate(region.text);cache.set(region.text,request);}const value=await request;signal.throwIfAborted();if(!value.trim())throw new Error("翻译结果为空");const error=validate(region.text,value)||gameImageJapaneseTextIssue(region.text,value,targetLanguage);if(error)throw new Error(error);region.translation=value;region.translationTarget=targetLanguage;}
    catch(error){if(signal.aborted)throw error;region.error=error instanceof Error?error.message:String(error);failures++;continue;}
    try { await reviewImageRegion(next,region,signal,targetLanguage,validate,review); }
    catch(error){if(signal.aborted)throw error;region.error=error instanceof Error?error.message:String(error);failures++;}
  }};
  const results=await Promise.allSettled(Array.from({length:Math.min(selected.length,Math.max(1,concurrency))},worker));const failure=results.find((value):value is PromiseRejectedResult=>value.status==="rejected");if(failure)throw failure.reason;
  if (single) failures = next.regions.filter(region => region.selected && region.error).length;
  next.error=failures?`${failures} 个勾选区域翻译失败，请检查区域提示`:"";
  if (regionIndex !== undefined && single?.error && single.translation === image.regions[regionIndex].translation)
    return { ...image, regions: next.regions, error: next.error };
  return next;
}
export type UnityImageServices = ImageSemanticReview & {
  onActivity?: GameImageActivity;
  trackReview?: boolean;
  cachedRecognition?: (image: UnityImage) => GameOcrLine[] | undefined;
  recognitionGroup?: (image: UnityImage) => string;
  timingScope?: string;
  concurrency?: number;
  translationConcurrency?:number;
  regionConcurrency?:number;
  reuseTranslations?: boolean;
  translationInput?: (text: string) => Promise<string>;
  renderInput?: (image: UnityImage, regions: readonly UnityImageRegion[]) => Promise<string>;
  checkRendered?: (project: UnityProject, image: UnityImage) => Promise<boolean>;
  includeRegion?: (text: string) => boolean;
  targetLanguage?: string;
  onTranslationFailures?: (count: number, details: string) => void;
  read: (image: UnityImage) => Promise<Blob>;
  recognize: (source: Blob, stage: (value: string) => void, worker?:number,image?:UnityImage) => Promise<GameOcrLine[]>;
  translate: (text: string) => Promise<string>;
  render: (source: Blob, regions: UnityImageRegion[], image: UnityImage) => Promise<Blob>;
  write: (project: UnityProject, image: UnityImage, blob: Blob) => Promise<{ path: string; hash: string }>;
  persist: (project: UnityProject, image: UnityImage) => Promise<void>;
  validate: (source: string, translated: string) => string;
};
export function unityImageParticipates(image: UnityImage) {
  return !/字库图集、法线或光照纹理不参与图片文字翻译|仅支持单张二维纹理，不处理数组或立方体纹理/.test(image.error);
}
export function unityImageHasText(image: UnityImage) { return image.regions.some(region => !!region.text.trim()); }
function hasRecognizedLetters(image: UnityImage) {
  return image.regions.some(region => /\p{L}/u.test(region.text));
}
export function unityImageResultGroup(image: UnityImage) {
  if (isImportedGameImageResult(image)) return "text";
  if (image.completed && image.noTranslationNeeded) return "excluded";
  if (image.screening?.sourceSkip || image.screening?.state === "not-needed") return "excluded";
  if (image.screening?.state === "no-text") return "empty";
  if(image.screening?.state==="failed")return "failed";
  if (image.ocrCompleted && image.regions.some(region => region.confidence === null))
    return image.regions.some(region => region.selected && (region.manualSelected || region.ocrConfirmed)) ? "text" : "manual-review";
  if(image.screening?.state==="candidate"&&!image.ocrCompleted)return "candidate";
  if (image.screening?.state === "review" && image.ocrCompleted && !image.screening.manualGroup && !hasRecognizedLetters(image))
    return "empty";
  if (image.screening?.state === "review") return image.screening.manualGroup ||
    image.ocrCompleted || image.screening.refineKey && !image.screening.refineFailed ? "manual-review" : "review";
  if (image.ocrCompleted && usesUnityImageTextEvidence(image) && !image.renderedFile && unityImageHasText(image) &&
      !unityImageTranslationRegions(image.regions, 50, image).some(region => region.selected)) return "manual-review";
  return unityImageHasText(image) ? "text" : image.error ? "failed" : image.ocrCompleted ? "empty" : "pending";
}
export function canSelectUnityImage(image: UnityImage, group = unityImageResultGroup(image)) {
  return !!image.sourceFile && group !== "empty" && group !== "excluded" && group !== "manual-review" &&
    !(group === "review" && image.ocrCompleted && usesUnityImageTextEvidence(image) &&
      !unityImageTranslationRegions(image.regions, 50, image).some(region => region.selected));
}
export function normalizeUnityImageSelection(image: UnityImage): UnityImage {
  if (gameImageUsesRedrawOnly(image)) return image;
  const atlas = skipRpgIconAtlas(image);
  if (atlas.screening?.reason === rpgIconAtlasReason) return atlas;
  const regions = image.ocrCompleted && !image.renderedFile && usesUnityImageTextEvidence(image)
    ? unityImageTranslationRegions(image.regions, 50, image) : image.regions;
  const evaluated = regions.some((region, index) => region.selected !== image.regions[index].selected ||
    region.reviewReason !== image.regions[index].reviewReason) ? { ...image, regions } : image;
  return evaluated.selected && !canSelectUnityImage(evaluated)
    ? { ...evaluated, selected: false, selectionManual: !!image.screening?.manualGroup }
    : evaluated;
}
export function unityImageUsesRegionMask(image: UnityImage): boolean {
  if (image.renderedHash && image.renderedHash === image.screening?.redrawResultHash) return false;
  return image.renderedKind === "generated" || !image.renderedKind && image.regions.some(region => !!region.translation.trim());
}
export function unityImageTranslationRegions(regions: UnityImageRegion[], threshold: number, size?:{width:number;height:number;kind?:string}) {return applyImageTextRules(regions,threshold,size);}
export function selectedGameImageRegions(image: UnityImage, confidence: number, includes?: (text: string) => boolean) {
  return unityImageTranslationRegions(image.regions, confidence, image)
    .filter(region => region.selected && (includes?.(region.text) ?? true));
}

export async function processUnityImages(project: UnityProject, signal: AbortSignal, services: UnityImageServices, progress: (value: UnityProgress & {etaMs?:number}) => void, confidenceThreshold = 50, mode: "all" | "recognize" | "translate" | "translate-only" | "render" = "all") {
  const target = services.targetLanguage;
  const validate = (source: string, translation: string) => measureGameWork(services.timingScope, "processingMs", () =>
    services.validate(source, translation) || gameImageJapaneseTextIssue(source, translation, target));
  const selectedForTranslation = (region: UnityImageRegion) => region.selected && (services.includeRegion?.(region.text) ?? true);
  const matchesTarget = (value?: string) => !target || !value || value === target;
  const imageDone = (image: UnityImage) => mode === "recognize" ? gameImageRecognitionDone(image) : unityImageWorkDone(image, target);
  const prepareRender = (image: UnityImage) => unityImageTranslationRegions(image.regions, confidenceThreshold, image)
    .map(region => region.selected && !selectedForTranslation(region) ? { ...region, selected: false } : region);
  if (!Number.isFinite(confidenceThreshold) || confidenceThreshold < 0 || confidenceThreshold > 100) throw new Error("翻译置信度阈值必须在 0% 到 100% 之间");
  // This lane only changes images; retain the read-only text/resource collections.
  const next = { ...project, images: (project.images || []).map(original => {
    if (!gameImageSelectedForTranslation(original) || mode === "translate-only" && isAdoptedImageRender(original)) return original;
    const image = normalizeUnityImageSelection(original);
    return image.selected && (mode !== "recognize" || !imageDone(image)) ? structuredClone(image) : image;
  }), imagesSkipped: false };
  const images = (next.images || []).filter(image => gameImageSelectedForTranslation(image) && canSelectUnityImage(image) && unityImageParticipates(image) &&
    (mode !== "translate" || image.ocrCompleted) && (mode !== "translate-only" || !isAdoptedImageRender(image)));
  let recognitionGroups = [images];
  if (mode === "recognize" && services.recognitionGroup) {
    const groups = new Map<string, UnityImage[]>();
    for (const image of images) {
      const key = services.recognitionGroup(image);
      const group = groups.get(key);
      if (group) group.push(image);
      else groups.set(key, [image]);
    }
    recognitionGroups = [...groups.values()];
  }
  const cache = new Map<string, string>();
  const translationKey = (image: UnityImage, text: string) => JSON.stringify([image.file, image.name, image.sourceHash || image.id, text]);
  let savedTranslations: Map<string, UnityImageRegion[]> | undefined;
  const findSavedTranslation = (text: string, image: UnityImage, input?: string) => {
    if (services.reuseTranslations === false) return;
    if (!savedTranslations) {
      const index = new Map<string, UnityImageRegion[]>();
      const remember = (source: string, value: UnityImageRegion) => {
        if (!value.translation || value.error || !matchesTarget(value.translationTarget)) return;
        const candidates = index.get(source);
        if (candidates) candidates.push(value);
        else index.set(source, [value]);
      };
      // Read the input project so edits made by this run cannot become saved candidates.
      for (const image of project.images || []) for (const region of image.regions) remember(translationKey(image, region.text), region);
      savedTranslations = index;
    }
    const key = translationKey(image, text);
    const values = savedTranslations.get(key);
    savedTranslations.delete(key);
    if (!values) return;
    const candidates = [...new Set(values.filter(value => !input || value.translationInput === input)
      .map(value => value.translation).filter(value => !validate(text, value)))];
    if (candidates.length > 1) throw new Error("同一原图的原文存在多个有效译名，请确认后再复用：" + text);
    return candidates[0];
  };
  const pendingTranslations=new Map<string,Promise<string>>();
  const translateText = (text: string, image: UnityImage, input?: string) => {
    const key = translationKey(image, text);
    const existing = cache.get(key);
    if (existing !== undefined) return Promise.resolve(existing);
    const pending = pendingTranslations.get(key);
    if (pending) return pending;
    const saved = findSavedTranslation(text, image, input);
    if (saved !== undefined) {
      cache.set(key, saved);
      return Promise.resolve(saved);
    }
    const request = services.translate(text).then(value => {
      if (typeof value !== "string" || !value.trim()) throw new Error("未返回该区域的译文，可重新翻译");
      const error = validate(text, value);
      if (error) throw new Error(error);
      cache.set(key, value);
      return value;
    }).finally(() => pendingTranslations.delete(key));
    pendingTranslations.set(key, request);
    return request;
  };
  let completed = 0;
  const samples=[{time:performance.now(),completed}];
  const report = (detail: string) => {if(completed!==samples[samples.length-1].completed){samples.push({time:performance.now(),completed});if(samples.length>64)samples.shift();}const first=samples[0],last=samples[samples.length-1],rate=(last.completed-first.completed)/(last.time-first.time);const etaMs=completed===images.length?0:samples.length>=3&&rate>0?(images.length-completed)/rate:undefined;progress({ completed, total: images.length, detail,etaMs });};
  const runImage=async(image:UnityImage,worker=0,prefetch?:Promise<{blob?:Blob;error?:unknown}>,cached?:GameOcrLine[])=>{
    signal.throwIfAborted();
    const publish = async () => services.persist(next, image);
    try {
      const adopted = isAdoptedImageRender(image);
      if (adopted && mode !== "recognize") {
        if (mode !== "translate-only" && services.checkRendered && !await services.checkRendered(project, image))
          throw new Error("人工采用的译图文件缺失，请恢复或重新导入：" + image.name);
        completed++;
        report("保留已采用译图：" + image.name);
        return;
      }
      if (imageDone(image) && mode !== "translate-only" && (mode === "recognize" || !services.translationInput && !services.renderInput ||
          (mode === "render" && !!image.noTranslationNeeded))) {
        completed++;
        report("复用已完成图片：" + image.name);
        return;
      }
      if (mode === "render" && imageDone(image) && services.renderInput &&
          image.renderedInput === image.renderedHash + ":" + await services.renderInput(image, prepareRender(image)) &&
          (!services.checkRendered || await services.checkRendered(project, image))) {
        completed++;
        report("复用已保存译图：" + image.name);
        return;
      }
      const previousRender = JSON.stringify(imageRegionRenderInputs(image.regions));
      report(cached ? `复用识字缓存：${image.name}` : `读取图片：${image.name}`);
      let source:Blob|undefined;if(!image.ocrCompleted && !cached)source=await(async()=>{if(!prefetch)return services.read(image);const value=await prefetch;if(value.error)throw value.error;return value.blob!;})();signal.throwIfAborted();
      if (!image.ocrCompleted) {
        const lines = cached ?? await services.recognize(source!, stage => report(`${image.name} · ${stage}`),worker,image); signal.throwIfAborted();
        image.regions = lines.filter(line => line.text.trim()).map(line => ({ ...line, translation: "", error: "",
          selected: line.confidence !== null && line.confidence >= confidenceThreshold }));
        image.regions = measureGameWork(services.timingScope, "processingMs", () => unityImageTranslationRegions(image.regions, confidenceThreshold, image));
        image.ocrCompleted = true;
        image.error = "";
        if (image.screening) {
          const screening = image.screening;
          const candidate = image.regions.some(region => region.selected);
          const needsReview = hasRecognizedLetters(image) || image.regions.some(region => region.confidence === null);
          image.screening = { ...screening, reviewSelected: false,
            beforeRecognition: screening.beforeRecognition ?? { state: screening.state, reason: screening.reason },
            state: candidate ? "candidate" : needsReview ? "review" : "no-text",
            reason: candidate ? "正式识别完成" : needsReview ? "识别结果需复核" : "未识别出可翻译文字" };
        }
        if (mode !== "recognize") await publish();
      }
      image.regions = measureGameWork(services.timingScope, "processingMs", () => unityImageTranslationRegions(image.regions, confidenceThreshold, image));
      if (!unityImageHasText(image) || !canSelectUnityImage(image)) { image.selected = false; image.selectionManual = false; }
      if (mode === "recognize") { image.completed = !unityImageHasText(image); image.error = ""; completed++; await publish(); report(`已识别图片：${image.name}`); return; }
      if (services.includeRegion) for (const region of image.regions) {
        if (region.error && !services.includeRegion(region.text)) region.error = "";
      }
      let regionNumber = 0;
      const selectedRegions = image.regions.filter(selectedForTranslation);
      let regionCursor=0;
      const regionWorker=async()=>{while(regionCursor<selectedRegions.length){const region=selectedRegions[regionCursor++];
        signal.throwIfAborted(); regionNumber++;
        if (mode === "render" && region.error) {
          if (!isImageRenderIssue(region.error)) continue;
          region.error = "";
        }
        const input = mode !== "render" && !region.translationManual && services.translationInput
          ? await services.translationInput(region.text) : undefined;
        const stale = !!input && !!region.translationInput && input !== region.translationInput;
        const existingProblem = region.translation ? matchesTarget(region.translationTarget) ? validate(region.text, region.translation) : "译文属于旧目标语言，请重新翻译" : "";
        const semanticReview = !region.translationManual && needsImageSemanticReview(region, services.reviewModel, target, services.reviewPrompt);
        if (mode !== "render" && region.translationManual && region.translation && existingProblem) {
          region.error = existingProblem;
          continue;
        }
        if (region.translation && !existingProblem && !stale && !semanticReview) { region.error = ""; continue; }
        if (mode === "render") { region.error ||= existingProblem || "请先完成此区域的翻译"; continue; }
        if (services.trackReview) region.beforeReview ??= {
          translation: region.translation, translationTarget: region.translationTarget, error: region.error,
        };
        report(`${image.name} · 翻译文字 ${regionNumber} / ${selectedRegions.length}`);
        try {
          if (!region.translation || existingProblem || stale) {
            const translation = await translateText(region.text, image, input); signal.throwIfAborted();
            if (translation !== region.translation) region.beforeReview = undefined;
            region.translation = translation; region.translationTarget = target; region.translationInput = input;
          }
          await reviewImageRegion(image, region, signal, target, validate, services);
          region.error = needsImageSemanticReview(region, services.reviewModel, target, services.reviewPrompt) ? imageSemanticReviewPending : "";
        } catch (error) {
          if (signal.aborted) throw error;
          region.error = error instanceof Error ? error.message : String(error);
        }
      }};
      const regionResults=await Promise.allSettled(Array.from({length:Math.min(selectedRegions.length,Math.max(1,services.regionConcurrency||1))},regionWorker));
      const regionFailure=regionResults.find((value):value is PromiseRejectedResult=>value.status==="rejected");if(regionFailure)throw regionFailure.reason;

      const failedRegions = selectedRegions.filter(region => region.error && (mode !== "translate-only" || region.error !== imageSemanticReviewPending));
      if (failedRegions.length) throw new Error(`${failedRegions.length} 个文字区域翻译失败，已保留成功译文和失败详情`);
      if (!selectedRegions.length) {
        const pendingReview = image.regions.some(region => region.confidence === null && !region.manualSelected && !region.ocrConfirmed);
        image.completed = !pendingReview; image.noTranslationNeeded = !pendingReview; image.renderedTarget = target;
        image.selected = false; image.selectionManual = false;
        image.renderedFile = ""; image.renderedHash = ""; image.renderedInput = undefined; image.error = "";
        completed++; await publish(); report(`${pendingReview ? "未评分文字待人工确认" : "无需生成译图"}：${image.name}`); return;
      }
      if (mode === "translate-only") {
        if (previousRender !== JSON.stringify(imageRegionRenderInputs(image.regions))) image.completed = false;
        image.error = ""; completed++; await publish(); report(`文字已翻译：${image.name}`); return;
      }
      {
        report(`${image.name} · 生成译图`);
        const regions = prepareRender(image);
        const input = await services.renderInput?.(image, regions);
        signal.throwIfAborted();
        const result = await services.write(next, image, await services.render(source||await services.read(image), regions, image)); signal.throwIfAborted();
        image.renderedInput = input && result.hash + ":" + input;
        image.regions = regions;
        image.renderedFile = result.path; image.renderedHash = result.hash;image.renderedKind="generated";
      }
      image.noTranslationNeeded = false; image.renderedTarget = target;
      image.completed = true; image.error = ""; completed++; await publish();
      report(`已完成图片：${image.name}${image.regions.length ? selectedRegions.length ? "" : "（没有达到翻译阈值的区域）" : "（未识别出文字）"}`);
    } catch (error) {
      if (signal.aborted) { await publish(); throw error; }
      image.error = error instanceof Error ? error.message : String(error);
      if (error instanceof UnityImageLayoutError) {
        const failed = new Map(error.failures.map(failure => [failure.index, failure.message]));
        const screening = image.screening;
        if (failed.size && screening && !image.renderedFile && !image.selectionManual && !screening.manualGroup &&
            image.regions.every((region, index) => !selectedForTranslation(region) ||
              failed.get(index)?.startsWith(noVisibleImageInk) && !region.manualSelected && !region.ocrConfirmed && !region.translationManual)) {
          image.screening = { ...screening, state: "review", reason: imageInkReview, reviewSelected: false };
          image.selected = false;
          image.error = "";
          for (const [index] of failed) {
            image.regions[index].error = "";
            image.regions[index].reviewReason = imageInkReview;
          }
          completed++;
          await publish();
          report(`已保留原图并转人工复核：${image.name} · ${imageInkReview}`);
          return;
        }
        for (const [index, message] of failed) image.regions[index].error = message;
      }
      await publish();
      completed++;
      report(`图片处理失败，已记录并继续：${image.name}`);
    }
  };
  // Model workers can run independently. Network translation stays serialized to respect provider limits.
  const limit = mode === "recognize" ? Math.max(1, Math.min(8, services.concurrency || 1)) : Math.max(1, Math.min(4, services.translationConcurrency || 1));
  for (const group of recognitionGroups) {
    signal.throwIfAborted();
    let cursor = 0, failure: unknown;
    const take = () => {
      if (failure || signal.aborted || cursor >= group.length) return null;
      const image = group[cursor++];
      const needsRecognition = mode === "recognize" && !gameImageRecognitionDone(image);
      const cached = needsRecognition ? services.cachedRecognition?.(image) : undefined;
      const read = needsRecognition && !cached ? services.read(image).then(blob => ({ blob }), error => ({ error })) : undefined;
      return { image, read, cached };
    };
    const workers = Array.from({ length: Math.min(limit, group.length) }, async (_, worker) => {
      let item = take();
      while (!failure && item) {
        const current = item;
        item = take();
        services.onActivity?.(current.image.id, true);
        try { await runImage(current.image, worker, current.read, current.cached); }
        catch (error) { failure = error; throw error; }
        finally { services.onActivity?.(current.image.id, false); }
      }
    });
    const results = await Promise.allSettled(workers);
    const rejected = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (rejected) throw rejected.reason;
  }
  signal.throwIfAborted();
  const failed = images.filter(image => !image.selected && image.screening?.reason === imageInkReview ? false :
    mode === "recognize" ? !imageDone(image) : mode === "translate-only" ? !!image.error || image.regions.some(region=>selectedForTranslation(region)&&(!region.translation.trim()||!matchesTarget(region.translationTarget)||!!region.error||!!validate(region.text,region.translation))) : !imageDone(image));
  if (failed.length) {
    report(`已处理 ${images.length} 张图片，${failed.length} 张未完成，失败详情已保存`);
    const details = failed.map(image => {
      const regions = mode === "recognize" ? [] : image.regions.flatMap((region, index) => {
        if (region.confidence === null && !region.manualSelected && !region.ocrConfirmed)
          return [`  区域 ${index + 1}：模型未提供置信度，请核对原文与定位后勾选`];
        if (!selectedForTranslation(region)) return [];
        const reason = region.error || (!region.translation.trim() ? "未返回该区域的译文，可重新翻译"
          : !matchesTarget(region.translationTarget) ? `译文目标语言不匹配：${region.translationTarget}，需要 ${target}`
          : validate(region.text, region.translation));
        return reason ? [`  区域 ${index + 1}：${reason}`] : [];
      });
      const regionMessages = new Set(regions.map(line => line.trim()));
      const imageMessage = image.error.split(/\r?\n|；(?=区域 \d+：)/).map(line => line.trim())
        .filter(line => line && !regionMessages.has(line)).join("；");
      const reason = imageMessage || (!image.ocrCompleted ? "尚未取得识字结果"
        : regions.length ? "" : mode === "translate-only" ? "译文处理未完成，未返回具体原因" : "尚未生成符合目标语言的译图");
      return [`${image.name || image.file || image.id}：${reason}`, ...regions].join("\n");
    }).join("\n");
    if (mode === "translate-only" && services.onTranslationFailures &&
        failed.every(image => image.regions.some(region => selectedForTranslation(region) && !!region.error))) {
      services.onTranslationFailures(failed.length, details);
      return next;
    }
    throw new Error(`${failed.length} 张图片未完成，请检查图片结果后恢复，或跳过未完成的图片\n${details}`);
  }
  report(images.length ? mode === "recognize" ? "图片识别结果已保存" : mode === "translate-only" ? "图片译文已保存" : "图片翻译与译图已保存" : "当前没有选中的可处理图片");
  return next;
}
