import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { cancelMosaicRedraw, mosaicDefaultSteps, mosaicModelChoices, redrawMosaic, type MosaicBox, type MosaicModel } from "../gameMosaic";
import { cancelJasna, type JasnaConfig, type JasnaOptions } from "../jasna";
import { sha256Hex } from "../fileFingerprint";
import { writeLocalFile } from "../localFileWrite";
import type { SchemeTestResult } from "./schemeTestSession";

export const externalSchemes = [
  { id: "aletheia", label: "Aletheia-Lens", description: "ONNX 马赛克修复，使用手动蒙版。需要项目源码和 mosaic.onnx。" },
  { id: "deepcreampy", label: "DeepCreamPy · ONNX", description: "256 像素局部修复。与 Aletheia 共享转换权重，比较裁剪和回贴流程。" },
  { id: "hentai", label: "hent-AI · ONNX 检测", description: "使用 Aletheia 转换的 Mask R-CNN 权重。检测框可用于其他修复方案。" },
  { id: "codeformer", label: "CodeFormer", description: "人脸补全实验，输入应为对齐的人脸。需要 codeformer_inpainting.pth。" },
  { id: "lada", label: "Lada · 单图实验", description: "使用 BasicVSR++ 权重，以重复帧运行单图实验，不包含真实时序信息。" },
  { id: "jasna", label: "Jasna", description: "SD 1.5 自动检测修复，无需预先添加蒙版；需要官方程序与支持者授权。" },
] as const;
export type ExternalScheme = typeof externalSchemes[number]["id"];
export type SchemeId = MosaicModel | ExternalScheme;
export const schemeChoices = [...mosaicModelChoices.filter(choice => choice.value !== "jasna").map(choice => ({ id: choice.value as SchemeId, label: choice.label,
  description: "" })), ...externalSchemes];
export type SchemeEnvironment = { project: string; python: string; weights: string; packages?: string; previousPython?: string };
export type SchemeEnvironments = Partial<Record<ExternalScheme, SchemeEnvironment>>;
export function isExternalScheme(id: SchemeId): id is ExternalScheme { return externalSchemes.some(item => item.id === id); }
export function readSchemeEnvironments(): SchemeEnvironments {
  try {
    const value = JSON.parse(localStorage.getItem("llmchat-scheme-environments") || "{}");
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch { return {}; }
}
export function mergeSchemeEnvironments(saved: SchemeEnvironments, installed: SchemeEnvironments) {
  const next = { ...installed, ...saved };
  for (const { id } of externalSchemes) {
    const current = saved[id], target = installed[id];
    if (target && (!current?.python || current.python.replaceAll("\\", "/").toLowerCase() === target.previousPython?.replaceAll("\\", "/").toLowerCase())) {
      next[id] = { ...target, project: current?.project || target.project, weights: current?.weights || target.weights };
    }
  }
  return next;
}
export function saveSchemeEnvironments(value: SchemeEnvironments) {
  localStorage.setItem("llmchat-scheme-environments", JSON.stringify(value));
}
async function encoded(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = "";
  for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(text);
}
export async function discoverSchemeEnvironments() {
  if (!isTauri()) return {};
  const value = await invoke<{ environments: SchemeEnvironments }>("run_style_redraw", { directory: "", image: "", steps: 1,
    regions: [], mode: "scheme-environments", profile: {}, progress: new Channel<string>() });
  return value.environments;
}
export async function inspectScheme(engine: ExternalScheme, environment: SchemeEnvironment) {
  return invoke<{ ready: boolean; missing: string[] }>("run_style_redraw", { directory: environment.project,
    image: "", steps: 1, regions: [], mode: "scheme-test", progress: new Channel<string>(),
    profile: { ...environment, engine, inspect: true } });
}
export async function runScheme(input: { engine: SchemeId; source: Blob; boxes: MosaicBox[]; seed: number;
  environment?: SchemeEnvironment; jasna?:{config:JasnaConfig;options:JasnaOptions}; promptId: string; signal: AbortSignal; progress: (message: string) => void }) {
  if (!isExternalScheme(input.engine)) return { blob: await redrawMosaic({ source: input.source, boxes: input.boxes,
    model: input.engine, steps: mosaicDefaultSteps[input.engine], seed: input.seed, keep: [], signal: input.signal,
    progress: input.progress, promptId: input.promptId }) };
  if (input.engine !== "jasna" && (!input.environment?.project || !input.environment.python)) throw new Error("请先配置该方案的源码目录和 Python 环境");
  if(input.engine === "jasna" && (!input.jasna?.config.executable || !input.jasna.config.python))throw new Error("请在 Jasna 配置窗口选择官方程序与 Python 程序");
  input.signal.throwIfAborted();
  const image = await encoded(input.source);
  input.signal.throwIfAborted();
  const progress = new Channel<string>();
  progress.onmessage = message => { if (!input.signal.aborted) input.progress(message); };
  const result = await invoke<{ image: string; boxes?: MosaicBox[] }>("run_style_redraw", {
    directory: input.engine === "jasna" ? input.jasna!.config.executable.replace(/[^/\\]+$/, "") : input.environment!.project, image, steps: 1, regions: input.boxes.map(box => ({ box })),
    mode: "scheme-test", progress, profile: { ...input.environment,
      ...(input.engine === "jasna" ? {...input.jasna!.config,...input.jasna!.options,operation:"scheme-image",
        cli:{...input.jasna!.options.cli,"--sd15-seed":String(input.seed)}} : {}), engine: input.engine,
      seed: input.seed, promptId: input.promptId },
  });
  input.signal.throwIfAborted();
  return { blob: new Blob([Uint8Array.from(atob(result.image), value => value.charCodeAt(0))], { type: "image/png" }), boxes: result.boxes };
}
export type JasnaSchemeJob = { id: string; source: Blob; boxes: MosaicBox[] };
type JasnaSchemeMetadata = { error?: string; seconds?: number; cached?: boolean; timingScope?: "batch"; cacheKey?: string; detected?:MosaicBox[]; detectionOnly?:boolean };
export type JasnaSchemeEvent = { id: string; running?: boolean; result?: JasnaSchemeMetadata & { blob?: Blob } };
export async function runJasnaSchemeBatch(input: { config: JasnaConfig; options: JasnaOptions; jobs: JasnaSchemeJob[];
  seed: number; promptId: string; signal: AbortSignal; onItem: (event: JasnaSchemeEvent) => void; progress: (message: string) => void }) {
  if (!input.config.executable || !input.config.python) throw new Error("请在 Jasna 配置窗口选择官方程序与 Python 程序");
  if (Number(input.options.cli?.["--sd15-variants"] ?? 1) !== 1) throw new Error("方案测试每次比较一张结果，请将变体数量设为 1");
  const root = (input.config.stateDirectory || input.config.outputDirectory.replace(/[/\\]$/, "") + "/.jasna-state").replace(/[/\\]$/, "");
  const jobs: { id: string; input: string; regions: { box: MosaicBox }[] }[] = [], staged = new Set<string>();
  for (const [index, job] of input.jobs.entries()) {
    input.signal.throwIfAborted();
    input.progress(`正在准备 Jasna 批次 · ${index + 1}/${input.jobs.length} 张`);
    try {
      const bytes = await job.source.arrayBuffer(), hash = await sha256Hex(bytes);
      input.signal.throwIfAborted();
      const path = root + "/scheme-uploads/" + hash + ".bin";
      if (!staged.has(path)) {
        await writeLocalFile(path, new Uint8Array(bytes));
        staged.add(path);
      }
      jobs.push({ id: job.id, input: path, regions: job.boxes.map(box => ({ box })) });
    } catch (error) {
      input.signal.throwIfAborted();
      input.onItem({ id: job.id, result: { error: String(error) } });
    }
  }
  input.signal.throwIfAborted();
  if (!jobs.length) return;
  const progress = new Channel<string>();
  progress.onmessage = message => {
    if (input.signal.aborted) return;
    if (!message.startsWith("JASNA_SCHEME_ITEM ")) { input.progress(message); return; }
    const event = JSON.parse(message.slice("JASNA_SCHEME_ITEM ".length)) as { id: string; running?: boolean; result?: JasnaSchemeMetadata & { image?: string } };
    const { image, ...metadata } = event.result ?? {};
    input.onItem({ id: event.id, running: event.running, result: event.result && { ...metadata,
      ...(image ? { blob: new Blob([Uint8Array.from(atob(image), value => value.charCodeAt(0))], { type: "image/png" }) } : {}),
    } });
  };
  const summary = await invoke<{ items: ({ id: string } & JasnaSchemeMetadata)[] }>("run_style_redraw", { directory: input.config.executable.replace(/[^/\\]+$/, ""), image: "", regions: [], steps: 1,
    mode: "scheme-test", progress, profile: { ...input.config, ...input.options, seed: input.seed,
      cli: { ...input.options.cli, "--sd15-seed": String(input.seed) }, jobs, promptId: input.promptId,
      engine: "jasna", operation: "scheme-image-batch" } });
  input.signal.throwIfAborted();
  for (const { id, ...metadata } of summary.items) input.onItem({ id, result: metadata });
}
export async function clearJasnaSchemeCache(config: JasnaConfig, removed: SchemeTestResult[], retained: SchemeTestResult[]) {
  const targets = removed.filter(result => result.engine === "jasna");
  if (!targets.length) return;
  const protectedKeys = [...new Set(retained.flatMap(result => result.cacheKey ? [result.cacheKey] : []))];
  const cacheKeys = [...new Set(targets.flatMap(result => result.cacheKey && !protectedKeys.includes(result.cacheKey) ? [result.cacheKey] : []))];
  const sources = new Map<string, { source: Blob; configurations: { options: JasnaOptions; seed: number }[] }>();
  for (const result of targets.filter(result => !result.cacheKey)) {
    if (!result.jasnaOptions) throw new Error("旧结果缺少 Jasna 配置，无法确认对应的磁盘缓存");
    const source = sources.get(result.image.id) ?? { source: result.source, configurations: [] };
    source.configurations.push({ options: result.jasnaOptions, seed: result.seed }); sources.set(result.image.id, source);
  }
  const legacySources = await Promise.all([...sources.values()].map(async source => ({ image: await encoded(source.source), configurations: source.configurations })));
  if (!cacheKeys.length && !legacySources.length) return;
  await invoke("run_style_redraw", { directory: config.executable.replace(/[^/\\]+$/, ""), image: "", regions: [], steps: 1,
    mode: "scheme-test", progress: new Channel<string>(), profile: { ...config, engine: "jasna", operation: "delete-scheme-cache", cacheKeys, protectedKeys, legacySources } });
}
export function cancelScheme(promptId: string, engine: SchemeId) {
  if(engine === "jasna")return cancelJasna(promptId);
  return cancelMosaicRedraw(promptId, isExternalScheme(engine) ? undefined : engine);
}
