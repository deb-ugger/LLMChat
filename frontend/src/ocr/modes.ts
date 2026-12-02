import type { OcrMode, OcrModelStatus } from "../api";
import { isTauri } from "@tauri-apps/api/core";

export function normalizeOcrMode(value: string): OcrMode {
  return value === "precise" || value === "english" || value === "manga"
    ? value
    : "fast";
}

export const OCR_MODE_LABELS: Record<OcrMode, string> = {
  fast: "快速",
  precise: "精确",
  english: "英文增强",
  manga: "漫画增强",
  native: "原生 CPU（oar-ocr）",
};

export const OCR_MODE_OPTIONS: Array<{
  id: OcrMode;
  title: string;
  detectionModel: string;
  recognitionModel: string;
  description: string;
  warning?: string;
}> = [
  {
    id: "fast",
    title: OCR_MODE_LABELS.fast,
    detectionModel: "PP-OCRv6 small det",
    recognitionModel: "PP-OCRv6 small rec",
    description:
      "普通 PDF、截图、常规中英日内容，以及流程图、架构图和稀疏标签图；启动最快、资源占用最低。",
  },
  {
    id: "precise",
    title: OCR_MODE_LABELS.precise,
    detectionModel: "PP-OCRv6 medium det",
    recognitionModel: "PP-OCRv6 medium rec",
    description: "密集排版、小字号、复杂表格、公式周边文字及质量较差的扫描件。",
    warning:
      "相邻标签可能合并，稀疏流程图适合快速模式。",
  },
  {
    id: "english",
    title: OCR_MODE_LABELS.english,
    detectionModel: "PP-OCRv6 medium det",
    recognitionModel: "en_PP-OCRv5 mobile rec",
    description:
      "英文论文、技术文档、代码说明及英文缩写较多的页面。",
  },
  {
    id: "manga",
    title: OCR_MODE_LABELS.manga,
    detectionModel: "PP-OCRv6 medium det",
    recognitionModel: "Manga OCR base INT8",
    description:
      "日文漫画、竖排气泡、振假名、艺术字体及图片背景上的文字；会按气泡合并并使用日文阅读顺序。",
  },
];

export const GAME_OCR_MODE_OPTIONS: typeof OCR_MODE_OPTIONS = isTauri() ? [...OCR_MODE_OPTIONS, {
  id: "native", title: OCR_MODE_LABELS.native, detectionModel: "PP-OCRv6 small det",
  recognitionModel: "PP-OCRv6 small rec", description: "在桌面应用使用 CPU 识别游戏图片中的横排和竖排文字。",
}] : OCR_MODE_OPTIONS;

export function ocrDownloadProgress(download?: OcrModelStatus["download"]) {
  const total = Math.max(0, download?.totalBytes ?? 0);
  const done = Math.max(0, download?.downloadedBytes ?? 0);
  const percent = total ? Math.min(100, Math.round((done / total) * 100)) : 0;
  return { total, done, percent };
}
