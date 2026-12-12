import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import type { UnityImage, UnityImageRegion, UnityProgress } from "./unityOffline";
import type { OllamaOutput } from "./gameOllama";
import { recordGameCacheHit, recordGameWorkflowTiming } from "./gameModelPerformance";
import { createRedrawSamplingTracker, type RedrawSampling } from "./gameRedrawSampling";
import { gameImageDigest, readImageCheckpoint, saveImageCheckpoint } from "./gameImageCheckpoints";
import { gameImageRedrawSelected } from "./gameImageArtifacts";
import {
  retainedGameRedrawCount, retainedLogoRedrawReason, retainedOutlineRedrawReason, retainedTinyRedrawReason, retainedTransparentRedrawReason,
  retainedWordmarkMismatchReason, retainedWordmarkReason,
} from "./gameImageSelection";
import type { GameImageActivity } from "./gameImageListStatus";
import type { GameOcrLine } from "./imageTextRules";
import { checkGameWordmark, gameImageCraftingTerms, isGameWordmarkReading, lockedGameImageEquipmentTerm, visibleGameImageNames } from "./gameImageNames";
import { isImageRenderIssue, renderUnityImage, translateCurrentUnityImage, UnityImageLayoutError } from "./unityImages";
import { cancelJasna, jasnaMaskOptions, loadJasnaConfig } from "./jasna";
import { runJasnaImageBatch } from "./jasnaImageBatch";
import { automaticRedrawProfiles, gameRedrawFamilyPeers, resolveAutomaticRedraw, type RedrawClassification, type RedrawProfile } from "./gameImageRedrawRouting";
import { gameImageJapaneseTextIssue } from "./gameDisplayText";
import { isTranslationRefusal } from "./unityTokens";
import { fileStat, readFileBytes } from "./localDocFile";
export { defaultGameImageReview, defaultGameImageTranslation, defaultGameImageVision } from "./gameModelDefaults";
export { gameImageRedrawSelected } from "./gameImageArtifacts";

type Box = [number, number, number, number];
export type StyleRedrawProfileId = "2511" | "turbo" | "custom";
export type GameImageRedrawProfileId = StyleRedrawProfileId | "jasna" | "auto";
type StyleRedrawProfile = { model: string; clip: string; vae: string; graph?: string; output?: string };
export const styleRedrawProfilesKey = "llmchat-redraw-profiles";
export const styleRedrawDirectoryKey = "llmchat-comfy-directory";
export const styleRedrawLabels: Record<StyleRedrawProfileId, string> = {
  "2511": "Qwen Image Edit 2511", turbo: "Qwen Image 2.1 Turbo · INT8 ConvRot", custom: "自定义 API 工作流",
};
export const gameImageRedrawLabels: Record<GameImageRedrawProfileId, string> = {
  auto: "自动选择工作流", ...styleRedrawLabels, jasna: "Jasna · 修复文字背景",
};
export const automaticRedrawHelp = "从原图重新识字和翻译，按素材类型选择原像素排版或模型重绘。";
export const redrawTranslationHelp = "从原图重新识字和翻译，使用所选工作流重绘。";
export function loadStyleRedrawProfiles(): Record<StyleRedrawProfileId, StyleRedrawProfile> {
  const defaults = {
    "2511": { model: "qwen-image-edit-2511-Q4_K_M.gguf", clip: "qwen_2.5_vl_7b_fp8_scaled.safetensors", vae: "qwen_image_vae.safetensors" },
    turbo: { model: "qwen_image_2.1_turbo_int8_convrot.safetensors", clip: "qwen3vl_8b_int8_convrot.safetensors", vae: "qwen_image_2.1_vae_bf16.safetensors" },
    custom: { model: "", clip: "", vae: "", graph: "", output: "" },
  };
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(styleRedrawProfilesKey) || "{}") }; }
  catch { return defaults; }
}
export type { StyleRedrawProfile };
export type GameImagePlacement = { assetName?: string; cleanBase?: () => Promise<Blob> };
type OcrSheet = { kind?: "lettering" | "annotated"; image?: string; contextImage?: string; regions: { box: Box; angle: number; tile?: Box }[] };
let detectedDirectory: Promise<string> | undefined;
let programQueue: Promise<unknown> = Promise.resolve();
let ocrPreparationQueue: Promise<unknown> = Promise.resolve();

export function isGameLogoName(name = "") {
  return /logo|title|wordmark/i.test(name);
}

export function gameImageVisionForAsset(standard: string, name: string, models: string[]) {
  return isGameLogoName(name) && standard === "qwen3-vl:8b-instruct" && models.includes("qwen3-vl:4b-instruct")
    ? "qwen3-vl:4b-instruct" : standard;
}

export function createGameImageOcrReuse(timingScope?: string) {
  const records = new Map<string, Promise<GameOcrLine[]>>();
  let hits = 0;
  return {
    get hits() { return hits; },
    async read(blob: Blob, model: string, placement: GameImagePlacement, signal: AbortSignal, recognize: () => Promise<GameOcrLine[]>) {
      if (placement.cleanBase || !globalThis.crypto?.subtle) return recognize();
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()));
      signal.throwIfAborted();
      const key = model + ":" + isGameLogoName(placement.assetName) + ":" +
        Array.from(digest, value => value.toString(16).padStart(2, "0")).join("");
      const existing = records.get(key);
      if (existing) {
        const result = await existing;
        hits++;
        recordGameCacheHit(timingScope);
        return result.map(region => ({ ...region }));
      }
      const pending = recognize().catch(error => { records.delete(key); throw error; });
      records.set(key, pending);
      return (await pending).map(region => ({ ...region }));
    },
  };
}

export function gameImageCleanBase(image: UnityImage, images: UnityImage[], read: (source: UnityImage) => Promise<Blob>) {
  const path = image.file.toLowerCase();
  const stem = path.replace(/\.[^.\\/]+$/, "");
  const paired = stem.replace(/[_-](?:b|annotated|text)$/i, "");
  const names = [paired !== stem ? paired : "", stem + "_clean", stem + "_notext", stem + "-no-text"].filter(Boolean);
  const alternative = images.find(item => item.id !== image.id && item.sourceFile &&
    item.width === image.width && item.height === image.height && item.container === image.container &&
    names.includes(item.file.toLowerCase().replace(/\.[^.\\/]+$/, "")));
  return alternative ? () => read(alternative) : undefined;
}

function gameOutlineReference(image: UnityImage, images: UnityImage[], read: (source: UnityImage) => Promise<Blob>) {
  const clean = gameImageCleanBase(image, images, read);
  if (clean) return clean;
  const stem = image.file.replaceAll("\\", "/").replace(/\.[^./]+$/, "").toLowerCase();
  const base = stem.replace(/\d+$/, "");
  if (stem === base) return undefined;
  const sibling = images.find(row => row.sourceFile && row.id !== image.id && row.container === image.container &&
    row.width === image.width && row.height === image.height &&
    row.file.replaceAll("\\", "/").replace(/\.[^./]+$/, "").toLowerCase() === base);
  return sibling ? () => read(sibling) : undefined;
}

async function readNativeOutlineReference(folder: string, image: UnityImage, original: Blob, signal: AbortSignal, report: OllamaOutput) {
  if (!/^[0-9a-f]{16}$/.test(image.id) || Math.max(image.width, image.height) > 1024) return undefined;
  const path = `${folder}/native-references/${image.id}.json`;
  const stat = await fileStat(path).catch(() => undefined);
  signal.throwIfAborted();
  if (!stat) return undefined;
  try {
    if (stat.size > 8 * 1024 ** 2) throw new Error("原生底图参考文件过大");
    const reference = JSON.parse(new TextDecoder().decode(await readFileBytes(path)));
    signal.throwIfAborted();
    if (reference?.version !== 1 || typeof reference.label !== "string" || !reference.label.trim() ||
        typeof reference.visible !== "string" || typeof reference.withoutLabel !== "string" ||
        ![reference.visible, reference.withoutLabel].every(frame => frame.startsWith("iVBORw0KGgo")))
      throw new Error("原生底图参考格式无效");
    const sourceBytes = await original.arrayBuffer();
    if (reference.sourceSha256 !== await gameImageDigest(sourceBytes)) throw new Error("原生底图参考与当前原图不匹配");
    signal.throwIfAborted();
    return { label: reference.label.trim(), visible: reference.visible, withoutLabel: reference.withoutLabel };
  } catch (error) {
    signal.throwIfAborted();
    report(error instanceof Error ? error.message : String(error), "info");
    return undefined;
  }
}

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error || new Error("无法读取图片数据"));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(blob);
  });
}
async function toBase64(blob: Blob) {
  return (await dataUrl(blob)).split(",", 2)[1];
}

function redrawProgramDirectory() {
  return localStorage.getItem(styleRedrawDirectoryKey) || (detectedDirectory ??=
    invoke<string[]>("find_redraw_directories").then(paths => paths[0] || "").catch(() => ""));
}

async function runProgram<T>(source: Blob | string, mode: "layout" | "auto-layout" | "ocr-prepare" | "model", profile: object,
  regions: { box: Box; text?: string; translation: string; workflow?: RedrawProfile; manualWorkflow?: boolean }[], signal: AbortSignal, report?: OllamaOutput, steps = 1,
  directory?: string): Promise<T | undefined> {
  if (!isTauri()) return undefined;
  const programDirectory = directory ?? await redrawProgramDirectory();
  if (!programDirectory) return undefined;
  const preparingOcr = mode === "ocr-prepare";
  const encode = () => typeof source === "string" ? source : toBase64(source);
  const encodedImage = preparingOcr ? undefined : await encode();
  const task = (preparingOcr ? ocrPreparationQueue : programQueue).then(async () => {
    signal.throwIfAborted();
    const image = encodedImage ?? await encode();
    signal.throwIfAborted();
    const progress = new Channel<string>();
    progress.onmessage = message => { if (!signal.aborted) report?.(message, "info"); };
    const promptId = preparingOcr || mode === "model" ? crypto.randomUUID() : undefined;
    const cancel = () => {
      void invoke("cancel_mosaic_redraw", { promptId, comfyJobId: promptId, markerOnly: true }).catch(error => {
        console.warn(preparingOcr ? "无法取消 OCR 预处理" : "无法通知 AI 重绘中止", error);
      });
    };
    if (promptId) signal.addEventListener("abort", cancel, { once: true });
    try {
      const result = await invoke<T>("run_style_redraw", { directory: programDirectory, image, steps, regions, mode,
        profile: promptId ? { ...profile, promptId } : profile, progress });
      signal.throwIfAborted();
      return result;
    } catch (error) {
      signal.throwIfAborted();
      throw error;
    } finally {
      if (promptId) signal.removeEventListener("abort", cancel);
    }
  });
  if (preparingOcr) ocrPreparationQueue = task.catch(() => {});
  else programQueue = task.catch(() => {});
  return task;
}

export function gameImageRedrawScreening(image: UnityImage) {
  return image.screening ?? { version: 1 as const, sourceHash: image.sourceHash, source: "", target: "",
    state: "candidate" as const, reason: "正式识别完成", boxes: image.regions.length };
}

export function savedGameImageRedraw(image: UnityImage, hash: string) {
  return { ...gameImageRedrawScreening(image), redrawResultHash: hash, redrawSelected: false, redrawError: undefined,
    redrawCoverageApprovedHash: undefined };
}

export function adoptGameImageImport(image: UnityImage, result: { path: string; hash: string }, modelCandidate = false): UnityImage {
  const screening = gameImageRedrawScreening(image);
  return {
    ...image, renderedFile: result.path, renderedHash: result.hash, renderedKind: "imported", renderedTarget: "", renderedInput: "",
    completed: true, noTranslationNeeded: false, error: "",
    screening: { ...screening, state: "candidate", reason: "已导入译图", manualGroup: undefined, sourceSkip: undefined,
      refineFailed: undefined, reviewSelected: false, redrawSelected: false, redrawOnly: undefined, redrawError: undefined,
      redrawResultHash: modelCandidate ? result.hash : undefined },
  };
}

export function gameImageRedrawStatus(image: UnityImage, runningId?: string) {
  if (image.id === runningId) return "重绘中";
  if (image.screening?.redrawError || image.error?.startsWith("AI 风格重绘失败：")) return "失败";
  if (gameImageRedrawSelected(image)) return "待重绘";
  if (image.renderedFile && image.renderedHash && image.renderedHash === image.screening?.redrawResultHash) return "已完成";
}

export function gameImageRedrawSummary(progress: Partial<Pick<UnityProgress, "completed" | "total" | "redrawFailed" | "redrawFraction">> | null,
  errored: boolean, running = false) {
  if (!progress?.total || progress.completed === undefined || progress.redrawFailed === undefined) return;
  const { total, redrawFailed: failed } = progress;
  const succeeded = progress.completed - failed;
  const inFlight = running ? progress.redrawFraction ?? 0 : 0;
  return {
    count: `已完成 ${succeeded} / ${total} 张${failed ? ` · 失败 ${failed} 张` : ""}`,
    percent: Math.min(inFlight ? 99 : 100, Math.floor((succeeded + inFlight) / total * 100)),
    label: errored && failed > 0 && succeeded > 0 ? "部分失败" : undefined,
  };
}

type ImageRedrawIO = {
  onStart?: (id: string) => void;
  onActivity?: GameImageActivity;
  timingScope?: string;
  imageProjectFolder?: string;
  classification?: RedrawClassification;
  wordmark?: {
    recognize: (image: UnityImage, blob: Blob, report: OllamaOutput) => Promise<GameOcrLine[]>;
    confirmedTerms?: ReadonlyMap<string, string>;
  };
  prepare: (image: UnityImage, blob: Blob, report: OllamaOutput) => Promise<UnityImageRegion[]>;
  translateAnnotation?: (source: string) => Promise<string>;
  compactOutline?: (image: UnityImage, region: UnityImageRegion, limit: number, report: OllamaOutput) => Promise<string | undefined>;
  rereadOutline?: (blob: Blob, rows: readonly GameOcrLine[], context: readonly GameOcrLine[],
    report: OllamaOutput, rendered?: boolean) => Promise<(GameOcrLine | undefined)[]>;
  read: (image: UnityImage) => Promise<Blob>;
  write: (image: UnityImage, blob: Blob, renderedRegions: UnityImageRegion[]) => Promise<{ path: string; hash: string }>;
  persist: (image: UnityImage) => Promise<void>;
};

function imageRedrawBox(image: UnityImage, region: UnityImageRegion): Box {
  return [Math.max(0, Math.round(region.x0)), Math.max(0, Math.round(region.y0)),
    Math.min(image.width, Math.round(region.x1)), Math.min(image.height, Math.round(region.y1))];
}

export function gameImageRedrawBlockReason(image: UnityImage, regions: readonly UnityImageRegion[], target?: string) {
  if (!image.sourceFile) return "原图不可读取";
  if (!regions.length) return "当前范围没有可重绘的文字区域";
  for (const region of regions) {
    if (region.error && !isImageRenderIssue(region.error)) return "重绘前需先核对译文：" + region.error;
    if (!region.translation.trim() || target && region.translationTarget && region.translationTarget !== target)
      return "重绘区域缺少当前目标语言的译文";
    const [x0, y0, x1, y1] = imageRedrawBox(image, region);
    if (![x0, y0, x1, y1].every(Number.isFinite) || x0 >= x1 || y0 >= y1) return "请检查重绘文字区域的范围";
  }
  return "";
}

function imageRedrawRegions(image: UnityImage, regions: UnityImageRegion[], target: string) {
  const selected = regions.filter(region => region.selected);
  const problem = gameImageRedrawBlockReason(image, selected, target);
  if (problem) throw new Error(problem);
  return selected.map(region => {
    const [x0, y0, x1, y1] = imageRedrawBox(image, region);
    return { ...region, x0, y0, x1, y1, translation: region.translation.trim() };
  });
}

/** Re-read the original image and save the new text only with a successful redraw. */
export async function prepareGameImageRedraw(image: UnityImage, signal: AbortSignal, options: {
  recognize: (verifyMissingText?: boolean) => Promise<GameOcrLine[]>;
  translate: (source: string, visible?: ReadonlyMap<string, string>) => Promise<string>;
  confirmedTerms?: ReadonlyMap<string, string>;
  validate: (source: string, translation: string) => string;
  include: (source: string) => boolean;
  target: string;
  confidence: number;
  concurrency?: number;
  onProgress?: (detail: string) => void;
}) {
  options.onProgress?.("正在重新识字与定位");
  const qualifies = (line: GameOcrLine) => line.text.trim().length > 0 && line.confidence !== null
    && line.confidence >= options.confidence && options.include(line.text);
  let lines = await options.recognize();
  signal.throwIfAborted();
  if (!lines.some(qualifies) && (!lines.length || lines.some(line => line.confidence !== null))) {
    options.onProgress?.("正在复读短标签与小字");
    lines = await options.recognize(true);
    signal.throwIfAborted();
  }
  const manualWorkflows = image.regions.filter(region => region.redrawWorkflow);
  const regions = lines.filter(line => line.text.trim()).map(line => {
    // Keep a manual workflow choice only when the independently detected box matches it.
    const matches = manualWorkflows.filter(region => {
      const width = Math.min(region.x1, line.x1) - Math.max(region.x0, line.x0);
      const height = Math.min(region.y1, line.y1) - Math.max(region.y0, line.y0);
      const area = Math.max((line.x1 - line.x0) * (line.y1 - line.y0), (region.x1 - region.x0) * (region.y1 - region.y0));
      return width > 0 && height > 0 && width * height >= area * .65;
    });
    return { ...line, translation: "", error: "", selected: qualifies(line),
      redrawWorkflow: matches.length === 1 ? matches[0].redrawWorkflow : undefined };
  });
  const candidate = { ...image, selected: true, ocrCompleted: true, screening: undefined, noTranslationNeeded: false, regions };
  options.onProgress?.("正在翻译图片文字");
  const visibleNames = options.target.startsWith("zh") ? visibleGameImageNames(lines) : undefined;
  const craftingTerms = gameImageCraftingTerms(lines, options.target, options.confirmedTerms);
  const translate = async (text: string) => craftingTerms.get(text.normalize("NFKC").replace(/\s+/g, ""))
    ?? lockedGameImageEquipmentTerm(text, options.target, options.confirmedTerms)
    ?? options.translate(text, visibleNames);
  const translated = await translateCurrentUnityImage(candidate, signal, translate,
    options.validate, options.confidence, options.concurrency, undefined, options.target);
  const failures = translated.regions.flatMap((region, index) => region.selected && region.error
    ? [`区域 ${index + 1}「${region.text.slice(0, 40)}」：${region.error}`] : []);
  if (failures.length) throw new Error("重绘翻译失败\n" + failures.join("\n"));
  if (!translated.regions.some(region => region.selected)) throw new Error("原图中没有识别到符合当前语言和置信度设置的文字");
  return translated.regions;
}

async function checkedRedrawSize(image: UnityImage, blob: Blob) {
  const bitmap = await createImageBitmap(blob);
  try {
    if (bitmap.width !== image.width || bitmap.height !== image.height) throw new Error("重绘译图与原图尺寸不一致");
  } finally { bitmap.close(); }
  return blob;
}

export async function redrawGameImages(images: UnityImage[], profileId: GameImageRedrawProfileId, target: string,
  signal: AbortSignal, io: ImageRedrawIO, progress: (value: UnityProgress) => void,
  report: (message: string, level: Parameters<OllamaOutput>[1] | "warning") => void) {
  const queue = images.filter(gameImageRedrawSelected);
  let failed = 0, completed = 0, redrawFraction = 0;
  const update = (detail: string, redrawSampling?: RedrawSampling) =>
    progress({ completed, total: queue.length, detail, redrawFailed: failed, redrawFraction, redrawSampling });
  const imageReport = (image: UnityImage, regions?: readonly UnityImageRegion[], localFraction = 0): OllamaOutput => {
    let regionId: number | undefined;
    let renderedRegions = 0;
    const trackSampling = createRedrawSamplingTracker();
    return (message, level) => {
      if (signal.aborted) return;
      const detail = image.name + " · " + message;
      if (level === "info") {
        const sample = regions && trackSampling(message);
        const region = regions && /^区域 (\d+) \/ (\d+)\b/.exec(message);
        if (region && Number(region[2]) > 0) {
          const id = Number(region[1]);
          if (regionId !== id) {
            if (regionId !== undefined) renderedRegions++;
            regionId = id;
          }
          const fraction = message.endsWith(" · 已复用区域结果") ? 1 : sample ? sample.sampling.current / sample.sampling.total : 0;
          const modelFraction = (renderedRegions + fraction) / Number(region[2]);
          redrawFraction = Math.max(redrawFraction, localFraction + modelFraction * (1 - localFraction));
          const text = regions?.[id - 1]?.text.replace(/\s+/g, " ").trim().slice(0, 48);
          const preview = sample ? image.name + " · " + sample.detail : detail;
          update(text ? preview + " · 「" + text + "」" : preview, sample?.sampling);
        } else update(detail);
      }
      report(detail, level);
    };
  };
  const start = (image: UnityImage, phase: string) => {
    redrawFraction = 0;
    io.onStart?.(image.id);
    io.onActivity?.(image.id, true);
    update(image.name + " · " + phase);
  };
  const fail = async (image: UnityImage, error: unknown) => {
    signal.throwIfAborted();
    const reason = error instanceof Error ? error.message : String(error);
    await io.persist({ ...image, screening: { ...image.screening!, redrawError: reason } });
    report(image.name + " · " + reason, "error");
    failed++;
    completed++;
    redrawFraction = 0;
    io.onActivity?.(image.id, false);
    update(image.name + " · 重绘失败");
  };
  type RedrawOutput = { blob?: Blob; unchanged?: boolean; reviewReason?: string; regions: UnityImageRegion[]; renderedRegions?: UnityImageRegion[] };
  const finish = async (image: UnityImage, generate: () => Promise<RedrawOutput>) => {
    let saved: { path: string; hash: string } | undefined;
    let output: RedrawOutput;
    try {
      signal.throwIfAborted();
      output = await generate();
      signal.throwIfAborted();
      if (output.blob) {
        update(image.name + " · 正在保存重绘结果");
        saved = await io.write(image, output.blob, output.renderedRegions ?? output.regions);
      }
    } catch (error) {
      await fail(image, error);
      return;
    }
    const { regions, unchanged, reviewReason } = output;
    const retained = retainedGameRedrawCount(regions);
    const screening = saved ? savedGameImageRedraw(image, saved.hash)
      : { ...gameImageRedrawScreening(image), redrawSelected: false, redrawError: undefined };
    const detail = retained ? `保留原字 ${retained} 区，待核对` : unchanged ? "译文与原图一致，保留原图" : "已保存重绘结果";
    const reason = reviewReason && retained ? detail + " · " + reviewReason : reviewReason || detail;
    await io.persist({ ...image, regions, ocrCompleted: true,
      ...(saved ? { renderedFile: saved.path, renderedHash: saved.hash, renderedKind: "generated" as const,
        renderedInput: undefined, renderedTarget: target } : { selected: false }),
      noTranslationNeeded: !!unchanged, completed: !!saved, error: "",
      screening: { ...screening, state: saved ? "candidate" : unchanged ? "not-needed" : "review", reason, boxes: regions.length,
        ...(unchanged && { redrawOnly: false, redrawResultHash: undefined }),
        sourceSkip: undefined, manualGroup: undefined, refineFailed: undefined, reviewSelected: false } });
    if (retained || reviewReason) report(image.name + " · " + reason, "warning");
    completed++;
    redrawFraction = 0;
    io.onActivity?.(image.id, false);
    update(image.name + " · " + reason);
  };
  update("正在载入重绘配置");
  if (!queue.length) return { total: 0, failed };
  if (profileId === "jasna") {
    if (!isTauri()) throw new Error("Jasna 文字背景重绘需要桌面端");
    const config = await loadJasnaConfig();
    const options = jasnaMaskOptions("mask-repair");
    const pending = new Map<string, { image: UnityImage; regions: UnityImageRegion[]; selected: UnityImageRegion[] }>();
    const jobs: { id: string; source: () => Promise<Blob>; boxes: Box[] }[] = [];
    for (const image of queue) {
      signal.throwIfAborted();
      try {
        update(image.name + " · 正在读取原图");
        const regions = await io.prepare(image, await io.read(image), imageReport(image));
        const selected = imageRedrawRegions(image, regions, target);
        const boxes = selected.map(({ x0, y0, x1, y1 }): Box => [x0, y0, x1, y1]);
        jobs.push({ id: image.id, source: () => io.read(image), boxes: [...new Map(boxes.map(box => [box.join(","), box])).values()] });
        pending.set(image.id, { image, regions, selected });
      } catch (error) { await fail(image, error); }
    }
    signal.throwIfAborted();
    if (!jobs.length) return { total: queue.length, failed };
    let writes = Promise.resolve();
    let persistError: unknown;
    const enqueue = (work: () => Promise<void>) => {
      writes = writes.then(async () => {
        if (!signal.aborted && !persistError) {
          try { await work(); } catch (error) { persistError = error; }
        }
      });
    };
    const promptId = crypto.randomUUID();
    const cancel = () => { void cancelJasna(promptId).catch(console.error); };
    signal.addEventListener("abort", cancel, { once: true });
    let failure: unknown;
    try {
      await runJasnaImageBatch({ config, options, jobs, seed: options.seed, promptId, signal, textBackground: true,
        progress: message => { update(message); report(message, "info"); },
        onItem: ({ id, running, result }) => {
          const job = pending.get(id);
          if (!job) return;
          if (running) start(job.image, "正在用 Jasna 修复文字背景");
          if (result?.blob || result?.error) {
            pending.delete(id);
            const { blob, error } = result;
            enqueue(() => blob
              ? finish(job.image, async () => {
                update(job.image.name + " · 正在绘制译文");
                return { blob: await checkedRedrawSize(job.image, await renderUnityImage(blob, job.selected, true)),
                  regions: job.regions, renderedRegions: job.selected };
              })
              : fail(job.image, error));
          }
        },
      });
    } catch (error) { failure = error; }
    finally { signal.removeEventListener("abort", cancel); }
    for (const { image } of pending.values()) enqueue(() => fail(image, failure || "未收到 Jasna 文字背景修复结果"));
    await writes;
    if (persistError) throw persistError;
    signal.throwIfAborted();
    return { total: queue.length, failed };
  }

  const profiles = loadStyleRedrawProfiles();
  if (profileId === "custom" && !profiles.custom.graph) throw new Error("请先在 AI 风格重绘中配置自定义 API 工作流");
  const steps = profileId === "turbo" ? 8 : 20;
  const wordmarkKey = (image: UnityImage) => image.name.toLowerCase().replace(/\.[a-z0-9]+_?$/i, "");
  const wordmarks = new Map<string, UnityImage[]>();
  if (profileId === "auto" && io.wordmark) for (const image of images) {
    if (!image.sourceFile || !isGameLogoName(image.name)) continue;
    const key = wordmarkKey(image);
    wordmarks.set(key, [...(wordmarks.get(key) || []), image]);
  }
  const wordmarkReads = new Map<string, GameOcrLine[]>();
  for (const image of queue) {
    signal.throwIfAborted();
    start(image, "正在读取原图");
    const reportImage = imageReport(image);
    await finish(image, async () => {
      const input = await io.read(image);
      const peers = wordmarks.get(wordmarkKey(image));
      let wordmarkRegions: UnityImageRegion[] | undefined;
      if (io.wordmark && peers?.length === 2) {
        const recognize = io.wordmark.recognize;
        for (const peer of peers) {
          if (wordmarkReads.has(peer.id)) continue;
          signal.throwIfAborted();
          reportImage("正在核对两张原图的片假名字标", "info");
          try {
            const lines = await recognize(peer, peer.id === image.id ? input : await io.read(peer), reportImage);
            wordmarkReads.set(peer.id, lines);
          } catch (error) {
            signal.throwIfAborted();
            wordmarkReads.set(peer.id, []);
            reportImage(peer.name + " 的字标读取失败：" + (error instanceof Error ? error.message : String(error)), "info");
          }
        }
        const name = checkGameWordmark(peers.map(peer => wordmarkReads.get(peer.id)!), io.wordmark.confirmedTerms);
        const reviewReason = name.reading ? retainedWordmarkReason : retainedWordmarkMismatchReason;
        wordmarkRegions = wordmarkReads.get(image.id)!.map(line => {
          const match = isGameWordmarkReading(line.text, name.reading);
          return {
            ...line, selected: match && !!name.confirmed, error: "",
            translation: match ? name.confirmed || name.candidate : "",
            translationTarget: match ? target : undefined,
            reviewReason: match && !name.confirmed ? reviewReason : undefined,
          };
        });
        if (!name.confirmed) return { regions: wordmarkRegions, reviewReason };
      }
      const directory = isTauri() && await redrawProgramDirectory();
      if (!directory) throw new Error("请先在 AI 风格重绘中设置 ComfyUI 目录");
      const prepared = wordmarkRegions ?? await io.prepare(image, input, reportImage);
      const selected = imageRedrawRegions(image, prepared, target);
      // Layout, compact-caption retries and generation all consume the same original PNG.
      const sourceImage = profileId === "auto" ? await toBase64(input) : input;
      let localImage: string | undefined;
      const localRegions: UnityImageRegion[] = [];
      const retained = new Map<number, string>();
      let unchanged = false;
      let modelIndices = selected.map((_, index) => index);
      if (profileId === "auto") {
        update(image.name + " · 正在检查能否原位排字");
        const referenceImages: string[] = [];
        for (const peer of gameRedrawFamilyPeers(image, images)) {
          signal.throwIfAborted();
          referenceImages.push(await toBase64(await io.read(peer)));
        }
        const layoutRegions = selected.map(({ x0, y0, x1, y1, text, translation, redrawWorkflow }) => ({
          box: [x0, y0, x1, y1] as Box, text, translation, manualWorkflow: !!redrawWorkflow,
        }));
        const protectBoxes = prepared.filter(region => !region.selected).map(region => imageRedrawBox(image, region));
        const clean = gameOutlineReference(image, images, io.read);
        const outlineReference = clean && await toBase64(await clean());
        const nativeOutlineReference = io.imageProjectFolder &&
          await readNativeOutlineReference(io.imageProjectFolder, image, input, signal, reportImage);
        const automaticProfile = { assetName: image.name, referenceImages, protectBoxes, outlineReference, nativeOutlineReference,
          allowCompactOutline: !!io.compactOutline && target.startsWith("zh") };
        type LayoutResult = { image?: string; unchanged?: boolean; annotations?: { index: number; source: string }[];
          renderedBoxes?: (Box | null)[]; retainedTransparentIndices?: number[]; retainedLogoIndices?: number[];
          retainedOutlineIndices?: number[];
          compactCaptions?: { index: number; limit: number }[];
          outlineRepairs?: { index: number; p95: number; backgroundErased: number; remainingOutline: number }[];
          outlineRejections?: { index: number; reason: string; p95: number | null; eraseRatio: number | null;
            misErasedPixels: number | null; guardedOverlapPixels: number | null; adjacentTextOverlapPixels: number | null;
            unclassifiedContinuationPixels: number | null; remainingOutlinePixels: number | null }[];
        };
        const output = (profile: object) => runProgram<LayoutResult>(sourceImage, "auto-layout", profile,
          layoutRegions, signal, reportImage, 1, directory);
        let layout = await output(automaticProfile);
        if (layout?.annotations?.length) {
          if (!io.translateAnnotation) throw new Error("说明文字与按钮已分离，请为说明文字提供译文");
          update(image.name + " · 正在翻译分离的说明文字");
          const annotationTranslations: Record<number, string> = {};
          for (const { index, source } of layout.annotations) {
            signal.throwIfAborted();
            const translated = (await io.translateAnnotation(source)).trim();
            const issue = gameImageJapaneseTextIssue(source, translated, target);
            if (!translated || issue || isTranslationRefusal(source, translated)) throw new Error(issue || "未取得有效的说明文字译文");
            annotationTranslations[index] = translated;
          }
          layout = await output({ ...automaticProfile, annotationTranslations });
        }
        type OutlineRetry = { index: number; region: UnityImageRegion };
        const applyOutlineRetry = async (items: OutlineRetry[], kind: true | "compact") => {
          if (!layout || !items.length) return 0;
          const retryIndices = new Set(items.map(({ index }) => index));
          const guarded = [...protectBoxes, ...layoutRegions.flatMap(({ box }, index) => retryIndices.has(index) ? [] : [box]),
            ...(layout.renderedBoxes || []).filter((box): box is Box => !!box)];
          const retry = await runProgram<LayoutResult>(sourceImage, "auto-layout",
            { ...automaticProfile, protectBoxes: guarded, outlineRetry: kind, priorLocalImage: layout.image },
            items.map(({ region }) => ({ box: imageRedrawBox(image, region), text: region.text, translation: region.translation })),
            signal, reportImage, 1, directory);
          if (!retry?.image) return 0;
          const repaired = new Set<number>();
          const nextBoxes = [...(layout.renderedBoxes ?? selected.map(() => null))];
          const preparedIndices = prepared.flatMap((region, index) => region.selected ? [index] : []);
          for (const [ordinal, { index, region }] of items.entries()) {
            const rect = retry.renderedBoxes?.[ordinal];
            if (!rect) continue;
            repaired.add(index);
            nextBoxes[index] = rect;
            selected[index] = region;
            prepared[preparedIndices[index]] = region;
          }
          if (repaired.size) layout = { ...layout, image: retry.image, unchanged: false, renderedBoxes: nextBoxes,
            retainedOutlineIndices: (layout.retainedOutlineIndices || []).filter(index => !repaired.has(index)),
            outlineRepairs: [...(layout.outlineRepairs || []), ...(retry.outlineRepairs || [])
              .map(check => ({ ...check, index: items[check.index].index }))] };
          return repaired.size;
        };
        if (layout?.compactCaptions?.length && io.compactOutline) {
          const ready: OutlineRetry[] = [];
          try {
            const localContext = { ...image, regions: prepared };
            for (const { index, limit } of layout.compactCaptions) {
              const original = selected[index];
              if (lockedGameImageEquipmentTerm(original.text, target, io.wordmark?.confirmedTerms)) continue;
              const context = prepared.filter(region => region.selected)[index] ?? original;
              reportImage("正在核对可原位排版的短译", "info");
              const translation = await io.compactOutline(localContext, context, limit, reportImage);
              if (translation) ready.push({ index, region: { ...original, translation } });
            }
            const repaired = await applyOutlineRetry(ready, "compact");
            if (repaired) reportImage("短译已通过语义核对和描边验收 " + repaired + " 行", "info");
          } catch (error) {
            signal.throwIfAborted();
            reportImage("短译核对失败：" + (error instanceof Error ? error.message : String(error)), "info");
          }
        }
        if (layout?.retainedOutlineIndices?.length && selected.length >= 8 && !wordmarkRegions && io.rereadOutline) {
          const pending = layout.retainedOutlineIndices;
          try {
            reportImage("正在局部复读 " + pending.length + " 行", "info");
            const readings = await io.rereadOutline(input, pending.map(index => selected[index]), prepared, reportImage);
            const approved: OutlineRetry[] = [];
            const craftingTerms = gameImageCraftingTerms(prepared, target);
            const digits = (text: string) => JSON.stringify(text.normalize("NFKC").match(/[+\-−]?\d+(?:[.,]\d+)?%?/g) || []);
            for (const [ordinal, index] of pending.entries()) {
              const row = readings[ordinal], previous = selected[index];
              if (!row || digits(row.text) !== digits(previous.text)) continue;
              const changedText = row.text.trim() !== previous.text.trim();
              const rereadTerm = craftingTerms.get(row.text.normalize("NFKC").replace(/\s+/g, ""));
              const previousTerm = craftingTerms.get(previous.text.normalize("NFKC").replace(/\s+/g, ""));
              const equipmentTerm = lockedGameImageEquipmentTerm(row.text, target, io.wordmark?.confirmedTerms);
              const keepTranslation = !changedText || (rereadTerm !== undefined && rereadTerm === previousTerm);
              const translation = equipmentTerm ?? (keepTranslation ? previous.translation : (await io.translateAnnotation?.(row.text))?.trim());
              if (!translation || digits(translation) !== digits(row.text) ||
                gameImageJapaneseTextIssue(row.text, translation, target) || isTranslationRefusal(row.text, translation)) continue;
              const box = imageRedrawBox(image, { ...previous, ...row });
              if (box[0] >= box[2] || box[1] >= box[3]) continue;
              if (!changedText && translation === previous.translation && box.every((coordinate, i) => coordinate === layoutRegions[index].box[i])) continue;
              approved.push({ index, region: { ...previous, ...row, x0: box[0], y0: box[1], x1: box[2], y1: box[3], translation } });
            }
            const repaired = await applyOutlineRetry(approved, true);
            if (repaired) reportImage("局部复读后已通过描边验收 " + repaired + " 行", "info");
          } catch (error) {
            signal.throwIfAborted();
            reportImage("局部复读未能补齐原字：" + (error instanceof Error ? error.message : String(error)), "info");
          }
        }
        for (const index of layout?.retainedTransparentIndices ?? []) {
          if (selected[index] && !selected[index].redrawWorkflow) retained.set(index, retainedTransparentRedrawReason);
        }
        for (const index of layout?.retainedLogoIndices ?? []) {
          if (selected[index] && !selected[index].redrawWorkflow) retained.set(index, retainedLogoRedrawReason);
        }
        const outlineRetained = new Set(layout?.retainedOutlineIndices ?? []);
        for (const index of outlineRetained) {
          if (selected[index] && !selected[index].redrawWorkflow) retained.set(index, retainedOutlineRedrawReason);
        }
        for (const proof of layout?.outlineRejections ?? []) {
          if (!outlineRetained.has(proof.index)) continue;
          const { box, text, translation } = layoutRegions[proof.index];
          reportImage("原字保留验收 " + JSON.stringify({ ...proof, box, source: text, translation, method: "shared_outline" }), "info");
        }
        for (const check of layout?.outlineRepairs ?? []) {
          const region = selected[check.index];
          reportImage("区域 " + (check.index + 1) + " 描边验收 · 背景 P95 " + check.p95 +
            " · 背景误擦 " + check.backgroundErased + " · 旧描边残留 " + check.remainingOutline, "info");
          reportImage("原字修复验收 " + JSON.stringify({ ...check, box: imageRedrawBox(image, region),
            source: region.text, translation: region.translation }), "info");
        }
        unchanged = layout?.unchanged === true;
        if (layout?.image || layout?.renderedBoxes) {
          localImage = layout.image;
          modelIndices = [];
          for (const [index, region] of selected.entries()) {
            const box = layout.renderedBoxes?.[index];
            if (box === null) modelIndices.push(index);
            else if (box) {
              const [x0, y0, x1, y1] = box;
              localRegions.push({ ...region, x0, y0, x1, y1 });
            } else localRegions.push(region);
          }
        }
        if (wordmarkRegions) for (const index of modelIndices) retained.set(index, retainedLogoRedrawReason);
        modelIndices = modelIndices.filter(index => !retained.has(index));
        if (localRegions.length) {
          redrawFraction = localRegions.length / selected.length;
          reportImage(`本地已处理 ${localRegions.length} 区${modelIndices.length ? `，${modelIndices.length} 区待判定工作流` : ""}`, "info");
        }
      }
      if (modelIndices.length) update(image.name + " · 正在匹配重绘工作流");
      const digest = modelIndices.length ? await gameImageDigest(await input.arrayBuffer()) : "";
      const resolved = profileId === "auto" && modelIndices.length
        ? await resolveAutomaticRedraw(image, selected, modelIndices, input, digest, io.classification, signal, reportImage) : undefined;
      const densePanel = selected.length >= 4 && Math.max(image.width, image.height) <= 1024;
      const remaining = modelIndices.flatMap((index, ordinal) => {
        const region = selected[index];
        const workflow = resolved?.[ordinal];
        const height = region.y1 - region.y0;
        const smallLabel = height <= 11 || (densePanel && height <= 13 && region.x1 - region.x0 <= 64);
        if (workflow === "texture" && !region.redrawWorkflow && smallLabel) {
          retained.set(index, retainedTinyRedrawReason);
          return [];
        }
        return [{ index, region, workflow }];
      });
      let selectedIndex = 0;
      const preparedRegions = retained.size ? prepared.map(region => {
        const reason = region.selected ? retained.get(selectedIndex++) : undefined;
        return reason ? { ...region, reviewReason: reason } : region;
      }) : prepared.slice();
      if (!remaining.length) {
        const bytes = localImage && Uint8Array.from(atob(localImage), char => char.charCodeAt(0));
        const blob = bytes ? await checkedRedrawSize(image, new Blob([bytes], { type: "image/png" })) : undefined;
        return { blob, unchanged, regions: preparedRegions, renderedRegions: localRegions };
      }
      const modelRegions = remaining.map(({ region }) => region);
      const choices = resolved?.length ? remaining.map(({ workflow }) => workflow!) : undefined;
      if (retained.size) redrawFraction = (localRegions.length + retained.size) / selected.length;
      const regions = modelRegions.map(({ x0, y0, x1, y1, translation }, index) => ({
        box: [x0, y0, x1, y1] as Box, translation, ...(choices ? { workflow: choices[index] } : {}),
      }));
      const categoryKeys = [...new Set(choices)];
      const profile = profileId === "auto"
        ? { workflows: Object.fromEntries(categoryKeys.map(key => [key, { ...profiles[automaticRedrawProfiles[key].kind], ...automaticRedrawProfiles[key], category: key }])),
          ...(retained.size && { protectBoxes: [...retained.keys()].map(index => imageRedrawBox(image, selected[index])) }) }
        : profiles[profileId];
      if (choices) reportImage(categoryKeys.map(key => {
        const config = automaticRedrawProfiles[key];
        const resolution = "resolution" in config ? ` / ${config.resolution}² 工作像素` : "";
        return `${config.label} ${choices.filter(choice => choice === key).length} 区（${config.steps} 步${resolution}）`;
      }).join(" · "), "info");
      // Identical built-in tasks must submit the same seed as well as the same input.
      const key = await gameImageDigest(new TextEncoder().encode(JSON.stringify([
        profileId === "auto" ? "style-redraw-v6" : "style-redraw-v3", directory, profileId, profile, steps, target, digest, regions, localImage,
      ])));
      let checkpoint = await readImageCheckpoint("redraw", key);
      signal.throwIfAborted();
      if (checkpoint) {
        recordGameCacheHit(io.timingScope);
        reportImage("已复用相同输入和配置的重绘结果", "info");
      } else {
        update(image.name + " · 正在等待 ComfyUI 重绘");
        const seed = Number.parseInt(key.slice(0, 12), 16);
        const result = await runProgram<{ image: string; workflowMs?: number; renderedBoxes?: Box[] }>(sourceImage, "model",
          { ...profile, kind: profileId, seed, requireAllRegions: true, localImage }, regions,
          signal, imageReport(image, modelRegions, redrawFraction), steps, directory);
        if (!result) throw new Error("请先在 AI 风格重绘中设置 ComfyUI 目录");
        recordGameWorkflowTiming(io.timingScope, result.workflowMs);
        const bytes = Uint8Array.from(atob(result.image), char => char.charCodeAt(0));
        const blob = await checkedRedrawSize(image, new Blob([bytes], { type: "image/png" }));
        checkpoint = { image: blob, renderedBoxes: result.renderedBoxes };
        await saveImageCheckpoint("redraw", key, checkpoint);
      }
      const renderedRegions = modelRegions.map((region, index) => {
        const box = checkpoint.renderedBoxes?.[index];
        if (!box) return region;
        const [x0, y0, x1, y1] = box;
        return { ...region, x0, y0, x1, y1 };
      });
      let reviewReason: string | undefined;
      const model = io.classification?.model;
      if (model && io.rereadOutline) {
        try {
          let proof = checkpoint.proof;
          if (proof?.model !== model) {
            update(image.name + " · 正在核对重绘文字");
            const rows = await io.rereadOutline(checkpoint.image, renderedRegions, [], reportImage, true);
            signal.throwIfAborted();
            proof = { model, lines: rows.map(row => row?.text ?? null) };
            await saveImageCheckpoint("redraw", key, { ...checkpoint, proof });
          }
          const normalize = (text: string) => text.normalize("NFKC").replace(/\s/g, "");
          const indices = preparedRegions.flatMap((region, index) => region.selected ? [index] : []);
          let pending = 0;
          for (const [ordinal, { index, region }] of remaining.entries()) {
            const actual = proof.lines[ordinal];
            if (actual && normalize(actual) === normalize(region.translation)) continue;
            const reason = actual ? `重绘文字回读为「${actual}」，请核对译图` : "未能清晰回读重绘文字，请核对译图";
            const i = indices[index];
            preparedRegions[i] = { ...preparedRegions[i], reviewReason: reason };
            reportImage(`区域 ${index + 1} · ${reason}`, "info");
            pending++;
          }
          if (pending) reviewReason = `重绘文字有 ${pending} 区待核对`;
          else reportImage(`重绘文字回读一致 ${remaining.length} 区`, "info");
        } catch (error) {
          signal.throwIfAborted();
          reviewReason = "重绘文字回读失败，请核对译图：" + (error instanceof Error ? error.message : String(error));
        }
      }
      return { blob: checkpoint.image, regions: preparedRegions, reviewReason, renderedRegions: [...localRegions, ...renderedRegions] };
    });
  }
  return { total: queue.length, failed };
}

export async function prepareGameOcrSheet(blob: Blob, placement: GameImagePlacement, signal: AbortSignal) {
  signal.throwIfAborted();
  const clean = await placement.cleanBase?.();
  signal.throwIfAborted();
  return runProgram<OcrSheet>(blob, "ocr-prepare",
    { assetName: placement.assetName, cleanImage: clean && await toBase64(clean) }, [], signal);
}

export async function decodeGameOcrSheet(image: string) {
  const bytes = Uint8Array.from(atob(image), char => char.charCodeAt(0));
  return createImageBitmap(new Blob([bytes], { type: "image/png" }));
}

export function gameOcrMissingTile(bitmap: ImageBitmap, tile: Box) {
  const [x, y, right, bottom] = tile;
  const width = right - x, height = bottom - y;
  const zoom = Math.min(2, 640 / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(width * zoom);
  canvas.height = Math.ceil(height * zoom);
  canvas.getContext("2d")!.drawImage(bitmap, x, y, width, height, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}

export async function renderPlacedGameImage(blob: Blob, regions: UnityImageRegion[], placement: GameImagePlacement,
  signal: AbortSignal, report?: OllamaOutput) {
  const box = (region: UnityImageRegion): Box => [Math.floor(region.x0), Math.floor(region.y0), Math.ceil(region.x1), Math.ceil(region.y1)];
  const logo = isGameLogoName(placement.assetName);
  const protect = (region: UnityImageRegion) => logo && /^(?:[&＆+]|[A-Z]{1,5})$/.test(region.text.trim()) &&
    (!region.selected || region.translation.trim() === region.text.trim());
  const selected = regions.flatMap((region, index) => region.selected && !protect(region) ? [{
    index, box: box(region), text: region.text, translation: region.translation,
  }] : []);
  if (!selected.length) return blob;
  const clean = await placement.cleanBase?.();
  signal.throwIfAborted();
  const protectedRegions=regions.filter(protect);
  let result: { image: string } | undefined;
  try {
    result = await runProgram<{ image: string }>(blob, "layout",
      { assetName: placement.assetName, cleanImage: clean && await toBase64(clean), protectBoxes: protectedRegions.map(box),
        protectSymbols: protectedRegions.filter(region=>/^[&＆+]$/.test(region.text.trim())).map(box),
        occupiedBoxes: logo ? undefined : regions.filter(region=>region.text.trim()).map(box) },
      selected, signal, report);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const failed = [...detail.matchAll(/区域 (\d+)：([^\r\n；]+)/g)];
    const failures = failed.flatMap(([, position, message]) => {
      const region = selected[Number(position) - 1];
      return region && isImageRenderIssue(message) ? [{ index: region.index, message }] : [];
    });
    if (failures.length && failures.length === failed.length) throw new UnityImageLayoutError(failures);
    throw error;
  }
  if (!result) return undefined;
  const bytes = Uint8Array.from(atob(result.image), char => char.charCodeAt(0));
  return new Blob([bytes], { type: "image/png" });
}
