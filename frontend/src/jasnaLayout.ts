import type { JasnaCliField, JasnaOptions } from "./jasna";
import { isJasnaImage, jasnaFieldEnabled } from "./jasna";

export type JasnaTab = "模型" | "检测" | "放大" | "输出" | "图片";
export type JasnaFieldPlacement = { tab: JasnaTab | "设置" | "测试"; scope: "common" | "image" | "video"; section?: string };
export const jasnaTabs: JasnaTab[] = ["模型", "检测", "放大", "输出", "图片"];

export function jasnaFieldPlacement(field: JasnaCliField): JasnaFieldPlacement {
  const scope = field.scope === "image" ? "image" : field.scope === "video" || field.scope === "stream" ? "video" : "common";
  const flag = field.flag;
  if (flag === "--tvai-ffmpeg-path") return { tab: "设置", scope: "video" };
  if (field.scope === "benchmark") return { tab: "测试", scope: "common" };
  if (flag === "--output-pattern") return { tab: "输出", scope: "common" };
  if (flag === "--working-directory") return { tab: "输出", scope: "video" };
  if (["--max-clip-size", "--compile-basicvsrpp"].includes(flag)) return { tab: "模型", scope: "video" };
  switch (field.group) {
    case "运行环境": return { tab: "模型", scope };
    case "图片处理": return { tab: "图片", scope: "image" };
    case "视频修复": return { tab: "模型", scope: "video" };
    case "检测与跟踪": return { tab: "检测", scope };
    case "VR 视频": return { tab: "检测", scope: "video" };
    case "局部增强": return { tab: "放大", scope: "video", section: "局部增强" };
    case "RTX 增强": return { tab: "放大", scope: "video", section: "局部增强 · RTX" };
    case "Topaz 增强": return { tab: "放大", scope: "video", section: "局部增强 · Topaz" };
    case "整幅放大": return { tab: "放大", scope: "video", section: "整幅放大" };
    case "流媒体": return { tab: "输出", scope: "video" };
    case "编码与时间范围": return { tab: flag === "--segments" ? "模型" : "输出", scope: "video" };
    case "导出后操作": return { tab: "输出", scope: "video", section: "完成后操作" };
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
      case "folder": return operation === "process";
      case "stream": return operation === "stream";
      case "benchmark": return operation === "benchmark";
      default: return true;
    }
  }).map(field => field.flag));
  const cli = Object.fromEntries(Object.entries(options.cli ?? {}).filter(([flag]) => allowed.has(flag) && !["--post-export-action", "--post-export-command"].includes(flag)));
  return { ...options, cli };
}

export function jasnaFieldLevel(field: JasnaCliField): "simple" | "advanced" | "expert" {
  if (["--codec", "--cq", "--upscale", "--upscale-height", "--upscale-strength", "--secondary-restoration", "--post-export-action", "--post-export-command"].includes(field.flag)) return "simple";
  if (["--batch-size", "--fp16", "--device", "--log-level", "--no-progress", "--restoration-model-path", "--detection-model-path", "--temporal-overlap", "--ltx-overlap", "--ltx-seed", "--ltx-vae-encoder", "--ltx-vae-decoder", "--sd15-steps", "--sd15-seed", "--sd15-freeu", "--encoder-settings", "--tvai-args", "--tvai-workers"].includes(field.flag)) return "expert";
  return "advanced";
}
