import { Channel, invoke } from "@tauri-apps/api/core";

export type JasnaConfig = { executable: string; python: string; outputDirectory: string };
export type JasnaOptions = { steps: number; strength: number; seed: number; model: "basicvsrpp" | "ltx";
  secondary: "none" | "unet-4x" | "rtx-super-res" };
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
  onProgress: (message: string) => void) {
  const progress = new Channel<string>(); progress.onmessage = onProgress;
  return invoke<{ path: string; log: string }>("run_style_redraw", { ...argumentsFor(config), progress,
    profile: { ...config, ...options, input, promptId, engine: "jasna", operation: "process" } });
}
export function cancelJasna(promptId: string) {
  return invoke<void>("cancel_mosaic_redraw", { promptId, comfyJobId: promptId, markerOnly: true });
}
export const isJasnaImage = (path: string) => /\.(png|jpe?g|webp|bmp|tiff?)$/i.test(path);
