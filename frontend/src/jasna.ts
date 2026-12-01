import { Channel, invoke } from "@tauri-apps/api/core";
import cliSchema from "./jasnaCliOptions.json";
import type { JasnaResourceSummary } from "./jasnaResources";
import type { JasnaPreprocess } from "./jasnaPreprocess";
import type { JasnaItemProgress } from "./jasnaImageProgress";

export type JasnaConfig = { executable: string; python: string; outputDirectory: string; stateDirectory?: string };
export type JasnaOptions = { steps: number; strength: number; seed: number; model: string; preprocess?:Partial<JasnaPreprocess>;
  detectionMode?: "off"|"detect"|"repair"|"mask-detect"|"mask-repair"; queryRefine?: boolean;
  secondary: string; ltxModel?: string; ltxSplitThreshold?: string;
  fileConflict?: "auto_rename" | "overwrite" | "skip"; outdatedProgress?: "ask" | "start_over" | "skip";
  sameAsInput?: boolean; decoder?: "auto" | "vali" | "pyav-hw" | "pyav-sw"; cli?: Record<string, string | boolean>; operation?: "process" | "stream" | "benchmark" };
export type JasnaCliField = { flag: string; label: string; type: string; default: string | number | boolean | null;
  group: string; scope: string; description: string; choices?: (string | number)[]; min?: number; max?: number; negatable?: boolean };
export const jasnaCliFields = cliSchema as JasnaCliField[];
export const jasnaVideoModels = ["basicvsrpp", "ltx-basic", "ltx", "ltx-4step", "ltx-8step", "ltx-undistilled"];
export const jasnaModelLabels = ["BasicVSR++ · 免费", "LTX · 基础", "LTX · 标准", "LTX · 良好", "LTX · 高", "LTX · 最高"];
export const defaultJasnaOptions: JasnaOptions = { steps: 25, strength: .6, seed: 0, model: "basicvsrpp", secondary: "none", cli: { "--output-pattern": "{original}_restored.mp4" },
  fileConflict: "auto_rename", outdatedProgress: "ask", sameAsInput: false, decoder: "auto", operation: "process",detectionMode:"off",queryRefine:true };
export function jasnaMaskOptions(mode: "mask-detect" | "mask-repair"): JasnaOptions {
  return {
    ...defaultJasnaOptions, detectionMode: mode, queryRefine: false,
    steps: 35, strength: 0.4, seed: 111, outdatedProgress: "start_over",
    preprocess: { mode: "none", mosaicBlockSize: 8, mosaicRetryExpansion: 16 },
    cli: { ...defaultJasnaOptions.cli, "--detection-model": "rfdetr-v6", "--detection-score-threshold": ".25",
      "--sd15-variants": "1", "--sd15-freeu": false, "--fp16": true },
  };
}

export function validateJasnaDetection(options:JasnaOptions) {
  if(!options.detectionMode?.startsWith('mask-'))return;
  for(const [key,min,label] of [['mosaicBlockSize',2,'重打码块大小'],['mosaicRetryExpansion',1,'仍未命中时外扩']] as const) {
    const raw=options.preprocess?.[key]??(key==='mosaicBlockSize'?8:16),number=Number(raw);
    if(!['number','string'].includes(typeof raw)||String(raw).trim()===''||!Number.isInteger(number)||number<min||number>128)
      return {key,message:label+'需填写'+min+'–128的整数'};
  }
}
export type JasnaView = "simple" | "advanced" | "expert";
export type JasnaContextCrop = { rectangle: number[]; regionIndex: number | null; box: number[] | null };
export type JasnaRegionChange = { index: number; box: number[]; crop?: number[]; pixels: number; changedPixels: number; changedRatio: number; meanAbsoluteDifference: number; meanAbs?: number; changedFrac?: number; state: "changed" | "unchanged" };
export type JasnaRepairReport = { state: "changed" | "unchanged" | "partial"; changed: number; total: number;
  baseline?: JasnaRepairReport; smallRegionBaseline?: JasnaRepairReport; gridBaseline?: JasnaRepairReport; remosaicBaseline?: JasnaRepairReport; fallbackBaseline?: JasnaRepairReport; attempts?: { threshold?: number | null; regionIndices: number[]; centered?: boolean; kind?: "small-region" | "remosaic-expanded" | "grid-v6" | "region-remosaic"; blockSize?: number; detector?: string; padding?: number; candidateBoxes?: number[][]; contextCrops?: JasnaContextCrop[]; scanMs?: number; expansion?: number; minimumSize?: number; error?: string | null }[]; baselinePreserved?: boolean;
  metricVersion?: "rgb-diff8-v1"; phaseTimings?: { wholeMs?: number; retryMs?: number; lowThresholdMs?: number; smallRegionMs?: number; gridMs?: number; remosaicMs?: number };
  variants: { index: number; outsideChangedPixels: number; regions: JasnaRegionChange[] }[] };
export function jasnaRepairSummary(report: JasnaRepairReport, variantIndex?: number) {
  const variant=variantIndex===undefined?undefined:report.variants.find(item=>item.index===variantIndex);
  const total=variant?.regions.length??report.total,changed=variant?variant.regions.filter(region=>region.meanAbs===undefined?region.changedPixels>0:region.meanAbs!==0).length:report.changed;
  const detail=variantIndex===undefined&&report.variants.length>1?`（${report.variants.length} 个变体合计）`:"";
  return (!changed ? `已有框未改动 ${total}/${total}` : changed<total ? `已有框部分改动 ${changed}/${total}` : `已有框有改动 ${changed}/${total}`) + detail + " · 待复核";
}
export type JasnaDetection = { boxes:number[][]; baselineCount:number; finalCount:number; addedCount:number; reportPath:string; queryRefine:boolean;
  maskGuided?:boolean; targetTotal?:number; matchedTargets?:number; rawHits?:number; remosaicHits?:number; expandedHits?:number; unresolved?:number; localizationReview?:number };
export type JasnaResult = { path: string; detectionOnly?:boolean; detected?:number[][]; detection?:JasnaDetection; resources?: JasnaResourceSummary; contextCrops?: JasnaContextCrop[]; paths?: string[]; log: string; unchanged?: boolean; repair?: JasnaRepairReport; skipped?: boolean; cacheKey?: string; baselineReused?: boolean; regionBaselineReused?: boolean; regionBaseline?: JasnaResult };
export type JasnaPlan = { path: string; stale: boolean; reason?: string; skipped?: boolean; resume?: boolean };
export type JasnaDetectionModel = { name: string; filename: string; path: string; installed: boolean;
  size: number | null; downloadUrl: string | null; downloadPage: string };
export type JasnaModelStatus = { detectionModels?: string[]; detectionCatalog?: JasnaDetectionModel[];
  models: { name: string; installed: boolean; missing: string[]; path?: string; downloadPage?: string }[]; directory: string;
  defaults?: { detectionBatchSize: number; restorationPath: string } };
export function jasnaFieldEnabled(field: JasnaCliField, options: JasnaOptions) {
  const flag = field.flag, cli = options.cli ?? {}, ltx = options.model.startsWith("ltx");
  const stream = options.operation === "stream", split = ltx && !!cli["--ltx-auto-split"], segments = !!cli["--segments"];
  if (field.scope === "stream") return stream;
  if (field.scope === "benchmark") return options.operation === "benchmark";
  if (options.operation === "benchmark") return field.scope === "common";
  if (stream && (flag.startsWith("--ltx-") || flag.startsWith("--upscale") || ["--segments", "--codec", "--cq", "--encoder-settings", "--retarget-high-fps", "--frame-generation", "--fmp4"].includes(flag) || field.group === "导出后操作")) return false;
  if (flag === "--scene-detection") return !ltx;
  if (flag.startsWith("--ltx-")) return ltx;
  if (["--denoise", "--compile-basicvsrpp", "--max-clip-size", "--temporal-overlap"].includes(flag)) return !ltx || split;
  if (flag.startsWith("--rtx-")) return options.secondary === "rtx-super-res" && (flag !== "--rtx-scale" || !ltx);
  if (flag.startsWith("--tvai-")) return options.secondary === "tvai";
  if (flag.startsWith("--upscale")) {
    if (split || segments) return false;
    if (flag === "--upscale") return true;
    if (flag.startsWith("--upscale-rtx-")) return cli["--upscale"] === "rtx-super-res";
    if (flag.startsWith("--upscale-dlss5-")) return cli["--upscale"] === "dlss5";
    return !!cli["--upscale"] && cli["--upscale"] !== "none";
  }
  if (["--fmp4", "--frame-generation"].includes(flag)) return !split && !segments;
  if (flag === "--retarget-high-fps") return !segments;
  if (flag === "--post-export-command") return cli["--post-export-action"] === "command";
  return true;
}
export function jasnaFieldBounds(field: JasnaCliField, options: JasnaOptions) {
  const clip = Number(options.cli?.["--max-clip-size"] || 90);
  let max = field.max;
  if (Number.isFinite(clip) && clip > 0) {
    if (field.flag === "--temporal-overlap") max = Math.min(field.max ?? Infinity, Math.max(0, Math.floor((clip - 1) / 2)));
    if (field.flag === "--max-detection-gap" || field.flag === "--min-detection-duration") max = Math.min(field.max ?? Infinity, clip - 1);
  }
  if (field.flag === "--cq" && options.cli?.["--codec"] !== "av1") max = 51;
  return { min: field.min, max };
}

export function jasnaFieldValue(field: JasnaCliField, options: JasnaOptions): string | number | boolean {
  const value = options.cli?.[field.flag];
  if (value !== undefined && (value !== "" || field.type !== "boolean" && !field.choices)) return value;
  if (field.flag === "--log-level") return "info";
  if (field.flag === "--detection-score-threshold") {
    const model = String(options.cli?.["--detection-model"] || "rfdetr-v6");
    return model.includes("yolo") ? .25 : model === "rfdetr-v6-large" || model === "rfdetr-vr-v1" ? .4 : .35;
  }
  if (field.flag === "--codec") return options.cli?.["--segments"] || options.model.startsWith("ltx") && options.cli?.["--ltx-auto-split"] ? "source" : "hevc";
  return field.default ?? field.choices?.[0] ?? "";
}

const key = "llmchat-jasna-config";
export function saveJasnaConfig(value: JasnaConfig) { localStorage.setItem(key, JSON.stringify(value)); }
export async function loadJasnaConfig(): Promise<JasnaConfig> {
  const value = await invoke<{ environments: Record<string, { python: string; executable?: string }>; softwareDirectory: string }>("run_style_redraw", {
    directory: "", image: "", steps: 1, regions: [], mode: "scheme-environments", profile: {}, progress: new Channel<string>(),
  });
  const installed = value.environments.jasna ?? value.environments.aletheia;
  let saved: Partial<JasnaConfig> = {};
  try { saved = JSON.parse(localStorage.getItem(key) || "{}"); } catch { /* Use the installed defaults. */ }
  return { executable: saved?.executable || installed?.executable || "", python: saved?.python || installed?.python || "",
    stateDirectory: value.softwareDirectory.replace(/[\\/]$/, "") + "/jasna-state",
    outputDirectory: saved?.outputDirectory || value.softwareDirectory.replace(/[\\/]$/, "") + "/jasna-output" };
}
function argumentsFor(config: JasnaConfig) {
  if (!config.executable || !config.python) throw new Error("请选择官方 Jasna 程序和调度 Python");
  return { directory: config.executable.replace(/[^/\\]+$/, ""), image: "", steps: 1, regions: [], mode: "scheme-test" };
}
export async function inspectJasna(config: JasnaConfig) {
  return invoke<{ ready: boolean; missing: string[]; authorization?: string }>("run_style_redraw", {
    ...argumentsFor(config), progress: new Channel<string>(), profile: { ...config, engine: "jasna", inspect: true },
  });
}
export async function processJasna(config: JasnaConfig, input: string, options: JasnaOptions, promptId: string,
  onProgress: (message: string) => void, task: { outputToken?: string; resume?: boolean; jobId?: string; staleDecision?: "start_over" | "skip"; imageRegions?:number[][] } = {}) {
  const progress = new Channel<string>(); progress.onmessage = onProgress;
  return invoke<JasnaResult>("run_style_redraw", { ...argumentsFor(config), progress,
    profile: { ...config, ...options, ...task, input, promptId, engine: "jasna", operation: options.operation ?? "process" } });
}
export type JasnaBatchOutcome = Partial<JasnaResult> & { error?: string };
export type JasnaBatchEvent = { id: string; running?: boolean; progress?: JasnaItemProgress; result?: JasnaBatchOutcome };
export function processJasnaBatch(config: JasnaConfig, options: JasnaOptions,
  jobs: { id: string; input: string; imageRegions?: number[][]; baseline?: JasnaBatchOutcome; staleDecision?: "start_over" | "skip" }[], promptId: string,
  onItem: (event: JasnaBatchEvent) => void, onProgress: (message: string) => void, onResources?: (value: JasnaResourceSummary) => void) {
  const progress = new Channel<string>();
  progress.onmessage = message => {
    if (message.startsWith("JASNA_ITEM ")) onItem(JSON.parse(message.slice("JASNA_ITEM ".length)) as JasnaBatchEvent);
    else if(message.startsWith("JASNA_RESOURCES "))onResources?.(JSON.parse(message.slice("JASNA_RESOURCES ".length)) as JasnaResourceSummary);
    else onProgress(message);
  };
  return invoke<{ items: (JasnaBatchOutcome & { id: string })[]; resources?: JasnaResourceSummary }>("run_style_redraw", {
    ...argumentsFor(config), progress,
    profile: { ...config, ...options, jobs, promptId, engine:"jasna", operation:"batch" },
  });
}
export function cancelJasna(promptId: string) {
  return invoke<void>("cancel_mosaic_redraw", { promptId, comfyJobId: promptId, markerOnly: true });
}
export const isJasnaImage = (path: string) => /\.(png|jpe?g|webp|bmp|tiff?)$/i.test(path);

export function queryJasna(config: JasnaConfig, operation: "help" | "version" | "activation-status" | "activate",
  licenseCode = "", online = false) {
  return invoke<JasnaResult>("run_style_redraw", { ...argumentsFor(config), progress: new Channel<string>(),
    profile: { ...config, engine: "jasna", operation, licenseCode, online } });
}

export function jasnaOperation<T>(config: JasnaConfig, operation: string, data: Record<string, unknown> = {}, onProgress?: (message: string) => void) {
  const progress = new Channel<string>(); if (onProgress) progress.onmessage = onProgress;
  return invoke<T>("run_style_redraw", { ...argumentsFor(config), progress,
    profile: { ...config, ...data, engine: "jasna", operation } });
}
export const planJasna = (config: JasnaConfig, input: string, options: JasnaOptions, jobId: string,imageRegions?:number[][]) =>
  jasnaOperation<JasnaPlan>(config, "plan", { ...options, input, jobId,imageRegions });
export const inspectJasnaModels = (config: JasnaConfig, options: JasnaOptions) =>
  jasnaOperation<JasnaModelStatus>(config, "models", options);
export const finishJasnaQueue = (config: JasnaConfig, action: string, command: string, promptId: string) =>
  jasnaOperation<JasnaResult>(config, "queue-complete", { action, command, promptId });
