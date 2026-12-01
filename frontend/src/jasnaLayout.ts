import type { JasnaCliField, JasnaOptions } from "./jasna";
import { isJasnaImage, jasnaFieldEnabled } from "./jasna";

export type JasnaTab = "预处理" | "模型" | "检测" | "放大" | "输出" | "图片" | "其他";
export type JasnaFieldPlacement = { tab: JasnaTab | "测试"; scope: "common" | "image" | "video"; section?: string };
export const jasnaTabs: JasnaTab[] = ["预处理", "模型", "检测", "放大", "输出", "图片", "其他"];
// Core pages follow the supplied official screenshots, including conditional model controls.
export const jasnaModelFields = ["--temporal-overlap", "--denoise", "--max-clip-size", "--ltx-seed", "--ltx-large-canvas", "--ltx-auto-split", "--ltx-overlap", "--ltx-vae-encoder", "--ltx-vae-decoder", "--ltx-trial", "--fp16", "--compile-basicvsrpp"];
export const jasnaDetectionFields = ["--detection-model", "--detection-score-threshold", "--vr-mode", "--max-detection-gap", "--min-detection-duration", "--scene-detection"];
export const jasnaOutputFields = ["--codec", "--cq", "--sharpen", "--retarget-high-fps", "--frame-generation", "--fmp4", "--lut", "--encoder-settings", "--working-directory", "--post-export-action", "--post-export-command", "--post-export-video-command"];
export function jasnaFieldPlacement(field: JasnaCliField): JasnaFieldPlacement {
  const flag = field.flag;
  const scope = field.scope === "image" ? "image" : field.scope === "video" || field.scope === "stream" ? "video" : "common";
  if (field.scope === "benchmark") return { tab: "测试", scope: "common" };
  if (jasnaModelFields.includes(flag) || flag === "--restoration-model-name") return { tab: "模型", scope };
  if (jasnaDetectionFields.includes(flag)) return { tab: "检测", scope };
  if (jasnaOutputFields.includes(flag)) return { tab: "输出", scope };
  if (field.group === "图片处理") return { tab: "图片", scope: "image" };
  if (["局部增强", "RTX 增强", "Topaz 增强", "整幅放大"].includes(field.group)) return { tab: "放大", scope: "video" };
  return { tab: "其他", scope };
}

// Keep the saved schema intact. Only select the flags used by this queue item.
export function jasnaOptionsForInput(options: JasnaOptions, fields: JasnaCliField[], input: string, kind?: "folder" | "benchmark"): JasnaOptions {
  const operation = options.operation ?? "process", folder = kind === "folder";
  const image = operation === "process" && !folder && isJasnaImage(input);
  const allowed = new Set(fields.filter(field => {
    if (!jasnaFieldEnabled(field, options)) return false;
    switch (field.scope) {
      case "image": return operation === "process" && (image || folder);
      case "video": return operation !== "benchmark" && (!image || folder);
      case "folder": return operation === "process";
      case "stream": return operation === "stream";
      case "benchmark": return operation === "benchmark";
      default: return true;
    }
  }).map(field => field.flag));
  const cli = Object.fromEntries(Object.entries(options.cli ?? {}).filter(([flag]) => allowed.has(flag) && !["--post-export-action", "--post-export-command"].includes(flag)));
  return { ...options, cli, ...(!image && options.detectionMode?.startsWith("mask-") ? { detectionMode: "off" as const } : {}) };
}

export function jasnaFieldLevel(field: JasnaCliField): "simple" | "advanced" | "expert" {
  if (["--sd15-steps", "--sd15-strength", "--sd15-variants", "--sd15-seed", "--codec", "--cq", "--upscale", "--upscale-height", "--upscale-strength", "--secondary-restoration", "--post-export-action", "--post-export-command"].includes(field.flag)) return "simple";
  if (["--batch-size", "--fp16", "--device", "--log-level", "--no-progress", "--restoration-model-path", "--detection-model-path", "--temporal-overlap", "--ltx-overlap", "--ltx-seed", "--ltx-vae-encoder", "--ltx-vae-decoder", "--sd15-freeu", "--encoder-settings", "--tvai-args", "--tvai-workers"].includes(field.flag)) return "expert";
  return "advanced";
}
