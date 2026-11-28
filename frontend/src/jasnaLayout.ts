import type { JasnaCliField, JasnaOptions } from "./jasna";
import { isJasnaImage, jasnaFieldEnabled } from "./jasna";

export type JasnaTab = "修复" | "检测" | "增强" | "输出" | "性能";
export type JasnaFieldPlacement = { tab: JasnaTab | "设置" | "测试"; scope: "common" | "image" | "video"; advanced: boolean; section?: string };
export const jasnaTabs: JasnaTab[] = ["修复", "检测", "增强", "输出", "性能"];

export function jasnaFieldPlacement(field: JasnaCliField): JasnaFieldPlacement {
  const scope = field.scope === "image" ? "image" : field.scope === "video" || field.scope === "stream" ? "video" : "common";
  const flag = field.flag;
  if (flag === "--tvai-ffmpeg-path") return { tab: "设置", scope: "video", advanced: false };
  if (field.scope === "benchmark") return { tab: "测试", scope: "common", advanced: false };
  if (flag === "--output-pattern") return { tab: "输出", scope: "common", advanced: true };
  if (flag === "--working-directory") return { tab: "性能", scope: "video", advanced: true };
  if (["--max-clip-size", "--compile-basicvsrpp"].includes(flag)) return { tab: "性能", scope: "video", advanced: false };
  switch (field.group) {
    case "运行环境": return { tab: "性能", scope, advanced: !["--device", "--fp16"].includes(flag) };
    case "图片处理": return { tab: "修复", scope: "image", advanced: false };
    case "视频修复": return { tab: "修复", scope: "video", advanced: !["--restoration-model-name", "--ltx-seed", "--denoise"].includes(flag) };
    case "检测与跟踪": return { tab: "检测", scope, advanced: flag !== "--detection-model" && flag !== "--detection-score-threshold" };
    case "VR 视频": return { tab: "检测", scope: "video", advanced: false };
    case "局部增强": return { tab: "增强", scope: "video", advanced: false, section: "局部增强" };
    case "RTX 增强": return { tab: "增强", scope: "video", advanced: true, section: "局部增强 · RTX" };
    case "Topaz 增强": return { tab: "增强", scope: "video", advanced: !["--tvai-model", "--tvai-scale"].includes(flag), section: "局部增强 · Topaz" };
    case "整幅放大": return { tab: "增强", scope: "video", advanced: flag.startsWith("--upscale-rtx-") || flag.startsWith("--upscale-dlss5-"), section: "整幅放大" };
    case "流媒体": return { tab: "输出", scope: "video", advanced: flag === "--stream-segment-duration" };
    case "编码与时间范围": return { tab: flag === "--segments" ? "修复" : "输出", scope: "video", advanced: !["--codec", "--cq", "--segments"].includes(flag) };
    case "导出后操作": return { tab: "输出", scope: "video", advanced: true, section: "导出后操作（官方单次调用）" };
    default: throw new Error("未分类的 Jasna 参数：" + flag);
  }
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
      case "folder": return operation === "process" && folder;
      case "stream": return operation === "stream";
      case "benchmark": return operation === "benchmark";
      default: return true;
    }
  }).map(field => field.flag));
  return { ...options, cli: Object.fromEntries(Object.entries(options.cli ?? {}).filter(([flag]) => allowed.has(flag))) };
}
