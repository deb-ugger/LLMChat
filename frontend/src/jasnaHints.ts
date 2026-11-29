import official from "./jasnaOfficialHints.json";
import type { JasnaCliField, JasnaOptions } from "./jasna";

const aliases: Record<string, string> = {
  "--max-clip-size": "max_clip_size", "--temporal-overlap": "temporal_overlap", "--denoise": "denoise_strength",
  "--fp16": "fp16_mode", "--compile-basicvsrpp": "compile_basicvsrpp", "--restoration-model-name": "model_ltx",
  "--sd15-steps": "image_restore_steps", "--sd15-strength": "image_restore_strength", "--sd15-variants": "image_restore_variants",
  "--sd15-seed": "image_restore_seed", "--sd15-freeu": "image_restore_freeu", "--secondary-restoration": "secondary_restoration",
  "--upscale": "upscale_model", "--cq": "encoder_cq", "--encoder-settings": "encoder_custom_args", "--lut": "lut_path",
  "--sharpen": "sharpen_strength", "--post-export-video-command": "post_export_video_command", "--output-pattern": "output_pattern",
  "文件冲突": "file_conflict", "过时的进度": "saved_progress_conflict", "视频解码器": "decode_backend",
  "队列完成后": "post_export_action", "输出位置": "output_location", "参数显示级别": "settings_view",
};
const hints = official.hints as Record<string, string>;
export function jasnaOfficialHint(key: string) { return hints["tip_" + key]; }
export function jasnaParameterHint(field: JasnaCliField, options: JasnaOptions, label: string): string {
  let key = aliases[field.flag] ?? field.flag.replace(/^--/, "").replaceAll("-", "_");
  if (field.flag === "--restoration-model-name" && label === "模型") key = "ltx_model";
  const parts: string[] = [];
  if (field.flag === "--restoration-model-name" && key !== "ltx_model") parts.push(hints.tip_model_basicvsrpp);
  parts.push(field.flag === "--post-export-command" ? "在系统 shell 中运行命令，整个本地队列结束后只执行一次；停止、取消或没有成功导出时不执行。每个视频完成后的命令单独设置。" : hints["tip_" + key] || field.description.replace(/官方默认开启/g, "开启").replace(/默认/g, ""));
  if (field.flag === "--secondary-restoration") {
    const child = { "unet-4x": "secondary_unet_4x", tvai: "secondary_tvai", "rtx-super-res": "secondary_rtx" }[options.secondary];
    if (child) parts.push(hints["tip_" + child]);
  }
  if (field.flag === "--scene-detection") parts.push("此选项仅用于 BasicVSR++；选择 LTX 时不可用。");
  if (field.flag === "输出位置") parts.push("本地选择“与输入相同”可保存在原文件旁；指定结果目录在 Jasna 设置中长期保存。");
  if (field.flag === "过时的进度") parts.push("本地“询问”会等待当前任务的确认；本地重新开始保留旧工作目录，改用新工作目录。");
  if (field.flag === "--working-directory") parts.push("本地留空时由内部任务目录管理；指定工作目录后也会为任务创建独立子目录。");
  if (field.flag === "--frame-generation" || field.flag === "--upscale") parts.push("本地不允许与指定时间范围或仅大马赛克分流同时启用。");
  if (parts.some(part => part.includes("区间编辑器") || part.includes("预览中"))) parts.push("区间编辑器和原生修复预览在官方界面中提供。");
  return parts.filter(Boolean).join("\n\n");
}
