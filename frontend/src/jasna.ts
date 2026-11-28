import { Channel, invoke } from "@tauri-apps/api/core";
import cliSchema from "./jasnaCliOptions.json";

export type JasnaConfig = { executable: string; python: string; outputDirectory: string };
export type JasnaOptions = { steps: number; strength: number; seed: number; model: string;
  secondary: string; cli?: Record<string, string | boolean>; operation?: "process" | "stream" | "benchmark" };
export type JasnaCliField = { flag: string; label: string; type: string; default: string | number | boolean | null;
  group: string; scope: string; choices?: (string | number)[]; min?: number; max?: number; negatable?: boolean };
export const jasnaCliFields = cliSchema as JasnaCliField[];
export const jasnaVideoModels = ["basicvsrpp", "ltx-basic", "ltx", "ltx-4step", "ltx-8step", "ltx-undistilled"];
export const jasnaModelLabels = ["BasicVSR++ · 免费", "LTX · 基础", "LTX · 标准", "LTX · 良好", "LTX · 高", "LTX · 最高"];
export type JasnaResult = { path: string; paths?: string[]; log: string; unchanged?: boolean };
export function jasnaFieldEnabled(field: JasnaCliField, options: JasnaOptions) {
  const flag = field.flag, cli = options.cli ?? {}, ltx = options.model.startsWith("ltx");
  if (flag.startsWith("--ltx-")) return ltx;
  if (flag === "--denoise") return !ltx || !!cli["--ltx-auto-split"];
  if (flag === "--compile-basicvsrpp") return !ltx || !!cli["--ltx-auto-split"];
  if (flag.startsWith("--rtx-")) return options.secondary === "rtx-super-res";
  if (flag.startsWith("--tvai-")) return options.secondary === "tvai";
  if (flag.startsWith("--upscale-rtx-")) return cli["--upscale"] === "rtx-super-res";
  if (flag.startsWith("--upscale-dlss5-")) return cli["--upscale"] === "dlss5";
  if (flag.startsWith("--upscale-")) return !!cli["--upscale"] && cli["--upscale"] !== "none";
  return true;
}
export function jasnaFieldBounds(field: JasnaCliField, options: JasnaOptions) {
  const clip = Number(options.cli?.["--max-clip-size"] || 90);
  let max = field.max;
  if (Number.isFinite(clip) && clip > 0) {
    if (field.flag === "--temporal-overlap") max = Math.max(0, Math.floor((clip - 1) / 2));
    if (field.flag === "--max-detection-gap" || field.flag === "--min-detection-duration") max = clip - 1;
  }
  if (field.flag === "--cq" && options.cli?.["--codec"] !== "av1") max = 51;
  return { min: field.min, max };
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
  onProgress: (message: string) => void, task: { outputToken?: string; resume?: boolean } = {}) {
  const progress = new Channel<string>(); progress.onmessage = onProgress;
  return invoke<JasnaResult>("run_style_redraw", { ...argumentsFor(config), progress,
    profile: { ...config, ...options, ...task, input, promptId, engine: "jasna", operation: options.operation ?? "process" } });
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
