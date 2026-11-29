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

function optionLine(key: string, label: string): string {
  const prefix = label + "：";
  return (jasnaOfficialHint(key) ?? "").split("\n").find(line => line.startsWith(prefix))?.slice(prefix.length).trim() ?? "";
}

export function jasnaOptionHint(field: JasnaCliField, value: string, options: JasnaOptions): string {
  if (field.type === "boolean") return "";
  if (field.flag === "模型" || field.flag === "--restoration-model-name") {
    const key = { basicvsrpp: "model_basicvsrpp", "ltx-basic": "model_ltx_distilled1", ltx: "model_ltx_distilled2",
      "ltx-4step": "model_ltx_distilled4", "ltx-8step": "model_ltx_distilled", "ltx-undistilled": "model_ltx_undistilled" }[value];
    if (key) return jasnaOfficialHint(key);
  }
  if (field.flag === "--detection-model") {
    const prefix = value.startsWith("lada-") || value.startsWith("lada_mosaic_detection_") ? "Lada YOLO 模型" : value;
    return optionLine("detection_model", prefix);
  }
  if (field.flag === "--secondary-restoration") {
    if (value === "none") return "不对修复区域进行二次增强。";
    const key = { "unet-4x": "secondary_unet_4x", tvai: "secondary_tvai", "rtx-super-res": "secondary_rtx" }[value];
    return key ? jasnaOfficialHint(key) : "";
  }
  if (field.flag === "--upscale") {
    if (value === "none") return "不对整幅视频进行放大。";
    const prefix = { span: "SPAN", realplksr: "RealPLKSR", "rtx-super-res": "RTX Super Res", dlss5: "DLSS 5" }[value];
    return prefix ? optionLine("upscale_model", prefix) : "";
  }
  if (field.flag === "--ltx-vae-encoder" || field.flag === "--ltx-vae-decoder") {
    const encoder = field.flag === "--ltx-vae-encoder";
    if (value === "auto") return options.model === "ltx-basic" ? (encoder ? "基础画质自动使用半量编码。" : "基础画质自动使用极速解码。")
      : (encoder ? "当前画质自动使用完整编码。" : "当前画质自动使用完整解码。");
    return { full: "最清晰，最慢。", half: "更快。", max: "最快，画面稍柔和。" }[value] ?? "";
  }
  if (field.flag === "--tvai-model") return value === "iris-2" ? "推荐选择，质量均衡。" : ["iris-3", "prob-4", "nyx-1"].includes(value) ? "可尝试此模型，比较其处理效果。" : "";
  if (field.flag === "--frame-generation") return value === "none" ? "不进行视频插帧。" : value === "2x" ? "在每两帧之间生成一帧，使帧率翻倍；音频和时长不变，需要 NVIDIA RTX 40 系列或更新显卡。" : "";
  if (field.flag === "--upscale-dlss5-preset" && ["l", "m"].includes(value)) return "重建更多细节纹理。";
  if (field.flag === "--upscale-height") return "保存视频高度为 " + value + " 像素，宽度按画面比例变化；已有高度达到此值时不再放大。";
  if (field.flag === "--ltx-overlap") return "LTX 相邻片段共享 " + value + " 帧。";
  if (["--rtx-scale", "--tvai-scale"].includes(field.flag)) return "修复区域的二次增强使用 " + value + " 倍，不改变整幅视频的输出分辨率。";
  if (["--rtx-denoise", "--upscale-rtx-denoise"].includes(field.flag) && value === "none") return "跳过降噪。";
  if (["--rtx-deblur", "--upscale-rtx-deblur"].includes(field.flag) && value === "none") return "跳过去模糊。";
  const descriptions: Record<string, Record<string, string>> = {
    "文件冲突": { auto_rename: "自动更换输出文件名后保存结果。", overwrite: "用新结果覆盖已有输出文件。", skip: "已有输出文件时跳过当前文件。" },
    "过时的进度": { ask: "由你选择如何处理与当前文件或参数不匹配的旧进度。", start_over: "保留旧工作目录，使用新的工作子目录从头处理。", skip: "保留旧进度并跳过当前文件。" },
    "输出位置": { directory: "保存到 Jasna 设置中的结果目录。", input: "保存在输入文件所在的文件夹。" },
    "队列完成后": { none: "队列完成后结束处理。", shutdown: "成功导出后倒计时 60 秒关闭电脑，倒计时期间可取消。", command: "成功导出后执行下方填写的自定义命令。" },
    "视频解码器": { auto: "自动选择读取视频的方式。", vali: "使用 VALI 读取视频。", "pyav-hw": "使用 PyAV 硬件解码读取视频。", "pyav-sw": "使用 CPU 读取视频，适合排查硬件解码导致的打不开或画面损坏，速度较慢。" },
    "--codec": { h264: "兼容性最好，文件较大。", hevc: "较小文件体积下提供优秀画质。", av1: "压缩率最高，需要较新的播放器；编码需要 NVIDIA RTX 40 或 AMD RX 7000 及更新的显卡。", source: "保留源视频的编解码器。" },
    "--denoise": { none: "关闭修复区域降噪。", low: "轻度降低噪点和颗粒感，适合起步尝试。", medium: "中等程度降低噪点和颗粒感，适合起步尝试。", high: "强力平滑修复区域，可能丢失细节。" },
    "--vr-mode": { auto: "遇到 VR 视频时自动开启 VR180 处理。", off: "将所有视频按普通视频处理。", sbs: "将所有视频按左右并排 VR180 分眼处理。", "sbs-fisheye": "按左右并排 VR180 分眼处理，并对马赛克使用鱼眼修复。", tb: "将所有视频按左眼在上的上下排列 VR180 处理。" },
    "--log-level": { debug: "记录详细的调试信息，便于排查问题。", info: "记录常规处理进度和运行信息。", warning: "记录警告和错误信息。", error: "记录错误信息。" },
  };
  // Missing option-specific copy is intentionally empty; full field help belongs to its caption.
  return descriptions[field.flag]?.[value] ?? "";
}
