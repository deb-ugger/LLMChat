import { ContextMenu } from "./ContextMenu";
import { confirmAction } from "./ConfirmDialog";
import { EmptyState } from "./EmptyState";
import { getFixedMenuPoint } from "../viewportLayout";
import { useOutputMessage } from "../appOutput";
import { downloadBrowserFile } from "../outputFiles";
import { OcrModeOptions } from "./OcrModeOptions";
import { invoke } from "@tauri-apps/api/core";
import {
useCallback,
useEffect,
useMemo,
useRef,
useState,
type ClipboardEvent as ReactClipboardEvent,
type MouseEvent as ReactMouseEvent
} from "react";
import { createPortal } from "react-dom";
import { api,type OcrMode } from "../api";
import { copyText } from "../clipboard";
import { imageOcrBounds, isJunkText, recognizeImageWithModel } from "../ocr/modelImageOcr";
import { mediaChoice, mediaFlag, mediaLanguage, mediaPath, useMediaCommands, type MediaTask } from "../mediaCommands";
import { readFileBytes } from "../localDocFile";
import { redactRuntimeMessage } from "../runtimeLog";
import type { ChatModelOption } from "../chatModels";
import { toFriendlyError } from "../friendlyError";
import { highlightSearchNodes } from "../highlightText";
import { usePersistedWidth } from "../hooks/usePersistedWidth";
import { LocalMangaOcr } from "../ocr/mangaOcr";
import {
LocalPaddleOcr,
OCR_MODE_LABELS,
normalizeOcrMode,
type PaddleOcrLine,
} from "../ocr/paddleOcr";
import { TaskScope,isAbortError,throwIfAborted } from "../ocr/taskScope";
import { useOcrModels } from "../ocr/useOcrModels";
import { translationEngineLabel } from "../translateEngines";
import { OcrMetrics,OcrPageCard,type OcrBlock,type OcrPage,type OcrSelectionField } from "./ImageOcrPage";
import { LangCombobox } from "./LangCombobox";

type Props = {
  ocrMode: string;
  visionModel?: Pick<ChatModelOption, "id" | "label">;
  useVision?: boolean;
  onUseVision?: () => void;
  onOpenModelSettings?: () => void;
  autoTranslate: boolean;
  translateProvider: string;
  translateSource: string;
  translateTarget: string;
  translateMaxLength: number;
  translateAutoChunk: boolean;
  model?: string;
  apiUrl?: string;
  apiKey?: string;
  /** External image to OCR (e.g. from PDF context menu). */
  incomingImage?: { file: File; id: number } | null;
  onIncomingHandled?: () => void;
  /** When false, ignore Ctrl+V / paste (view stays mounted while hidden). */
  active?: boolean;
  onOcrModeChange?: (mode: OcrMode) => void | Promise<void>;
  onTranslateSourceChange?: (source: string) => void | Promise<void>;
  onTranslateTargetChange?: (target: string) => void | Promise<void>;
  onAutoTranslateChange?: (value: boolean) => void | Promise<void>;
};

const IMAGE_OCR_MODES: Array<{
  id: OcrMode;
  description: string;
  warning?: string;
}> = [
  {
    id: "fast",
    description: "日常中英日图片，以及流程图、架构图和稀疏标签图",
  },
  {
    id: "precise",
    description: "密集排版、小字、复杂表格和低质量扫描件",
    warning: "相邻标签可能合并，稀疏流程图适合快速模式",
  },
  {
    id: "english",
    description: "英文论文、技术文档、代码说明和英文缩写",
  },
  {
    id: "manga",
    description: "日文漫画、竖排气泡、振假名和复杂漫画字体",
    warning: "识别速度慢于精确模式",
  },
];

type BBoxLine = {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  confidence: number;
  /** height of the last physical line in this box (for merge threshold) */
  lineH: number;
};

function clampRatio(n: number) {
  return Math.min(0.75, Math.max(0.25, n));
}

function imageExtFromMime(mime: string): string {
  const m = mime.toLowerCase();
  if (m.includes("jpeg") || m.includes("jpg")) return "jpg";
  if (m.includes("webp")) return "webp";
  if (m.includes("gif")) return "gif";
  if (m.includes("bmp")) return "bmp";
  if (m.includes("png")) return "png";
  return "png";
}

function looksLikeImageFile(file: File): boolean {
  if (file.type.startsWith("image/")) return true;
  return /\.(png|jpe?g|gif|webp|bmp|tiff?|ico)$/i.test(file.name || "");
}

function fileFromClipboardData(data: DataTransfer | null | undefined): File | null {
  if (!data) return null;
  if (data.items?.length) {
    for (const item of Array.from(data.items)) {
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file && looksLikeImageFile(file)) return file;
    }
  }
  if (data.files?.length) {
    for (const file of Array.from(data.files)) {
      if (looksLikeImageFile(file)) return file;
    }
  }
  return null;
}

function filesFromDataTransfer(data: DataTransfer | null | undefined): File[] {
  if (!data) return [];
  const out: File[] = [];
  const seen = new Set<string>();
  const push = (file: File | null) => {
    if (!file || !looksLikeImageFile(file)) return;
    const key = `${file.name}:${file.size}:${file.lastModified}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(file);
  };
  if (data.files?.length) {
    for (const file of Array.from(data.files)) push(file);
  }
  if (!out.length && data.items?.length) {
    for (const item of Array.from(data.items)) {
      if (item.kind !== "file") continue;
      push(item.getAsFile());
    }
  }
  return out;
}

async function encodeAndReleaseCanvas(canvas: HTMLCanvasElement) {
  try {
    return await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function rgbaToPngFile(
  rgba: Uint8Array,
  width: number,
  height: number,
): Promise<File | null> {
  if (width <= 0 || height <= 0 || rgba.byteLength < width * height * 4) {
    return null;
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const pixels = rgba.buffer instanceof ArrayBuffer
    ? new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, width * height * 4)
    : new Uint8ClampedArray(rgba.subarray(0, width * height * 4));
  ctx.putImageData(new ImageData(pixels, width, height), 0, 0);
  const blob = await encodeAndReleaseCanvas(canvas);
  if (!blob) return null;
  return new File([blob], "clipboard.png", { type: "image/png" });
}

type ClipboardPick = { file: File | null; error?: string };

async function fileFromNativeClipboardCommand(): Promise<ClipboardPick> {
  try {
    const bytes = await invoke<ArrayBuffer>("clipboard_read_image_png");
    const u8 = new Uint8Array(bytes);
    if (!u8.byteLength) return { file: null, error: "剪贴板图片为空" };
    const isJpeg = u8.length >= 3 && u8[0] === 0xff && u8[1] === 0xd8;
    const mime = isJpeg ? "image/jpeg" : "image/png";
    const ext = isJpeg ? "jpg" : "png";
    return { file: new File([u8], `clipboard.${ext}`, { type: mime }) };
  } catch (e) {
    return { file: null, error: toFriendlyError(e, "读取系统剪贴板失败") };
  }
}

async function fileFromTauriClipboardPlugin(): Promise<ClipboardPick> {
  try {
    const { readImage } = await import("@tauri-apps/plugin-clipboard-manager");
    const image = await readImage();
    try {
      const [{ width, height }, rgba] = await Promise.all([
        image.size(),
        image.rgba(),
      ]);
      const file = await rgbaToPngFile(rgba, width, height);
      return file
        ? { file }
        : { file: null, error: "无法将剪贴板图像转换为 PNG" };
    } finally {
      await image.close().catch(() => undefined);
    }
  } catch (e) {
    return { file: null, error: toFriendlyError(e, "剪贴板插件读取失败") };
  }
}

async function fileFromBrowserClipboard(): Promise<ClipboardPick> {
  const clipboard = navigator.clipboard;
  if (!clipboard || typeof clipboard.read !== "function") {
    return { file: null };
  }
  try {
    const items = await clipboard.read();
    for (const item of items) {
      const type = item.types.find((t) => t.startsWith("image/"));
      if (!type) continue;
      const blob = await item.getType(type);
      return {
        file: new File([blob], `clipboard.${imageExtFromMime(type)}`, {
          type,
        }),
      };
    }
  } catch (e) {
    return { file: null, error: toFriendlyError(e, "浏览器剪贴板读取失败") };
  }
  return { file: null };
}

async function fileFromAnyClipboard(): Promise<ClipboardPick> {
  const native = await fileFromNativeClipboardCommand();
  if (native.file) return native;
  const plugin = await fileFromTauriClipboardPlugin();
  if (plugin.file) return plugin;
  const browser = await fileFromBrowserClipboard();
  if (browser.file) return browser;
  return {
    file: null,
    error:
      native.error ||
      plugin.error ||
      browser.error ||
      "剪贴板中没有图片。请先用 Win+Shift+S 截图，或复制图片后再粘贴。",
  };
}

function isEditablePasteTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  if (el.closest("input, textarea, select, [contenteditable='true']")) {
    return true;
  }
  return false;
}

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(message));
    }, ms);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function loadImageSize(url: string): Promise<{ w: number; h: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () =>
      resolve({
        w: img.naturalWidth || img.width || 1,
        h: img.naturalHeight || img.height || 1,
      });
    img.onerror = () => reject(new Error("无法读取图片尺寸"));
    img.src = url;
  });
}

/**
 * Paddle already returns physical text lines. Only repair fragments that are
 * clearly belong to the same physical line, plus OCR subscripts. Keeping
 * vertical neighbors separate is important for menus, subtitles and code.
 */
function repairPaddleLines(lines: BBoxLine[]): BBoxLine[] {
  const source = lines
    .filter((line) => !isJunkText(line.text))
    .map((line) => ({
      ...line,
      text: line.text.replace(/^T\{(\d)$/, "T$1"),
    }));
  const consumed = new Set<number>();

  source.forEach((fragment, fragmentIndex) => {
    const digit = fragment.text.match(/^([0-9])$/)?.[1];
    if (!digit) return;
    const fragmentH = Math.max(1, fragment.y1 - fragment.y0);
    const fragmentCy = (fragment.y0 + fragment.y1) / 2;
    let bestIndex = -1;
    let bestDistance = Number.POSITIVE_INFINITY;

    source.forEach((candidate, candidateIndex) => {
      if (candidateIndex === fragmentIndex || !/^T(?:\d)?(?::|$)/.test(candidate.text)) {
        return;
      }
      const candidateH = Math.max(1, candidate.y1 - candidate.y0);
      const candidateCy = (candidate.y0 + candidate.y1) / 2;
      const nearPrefix =
        fragment.x0 >= candidate.x0 - candidateH * 0.15 &&
        fragment.x1 <= candidate.x0 + candidateH * 2.2;
      const sameBand =
        Math.abs(fragmentCy - candidateCy) <= Math.max(candidateH, fragmentH) * 0.7;
      if (!nearPrefix || !sameBand || fragmentH > candidateH * 0.85) return;
      const distance = Math.abs(fragmentCy - candidateCy) + Math.abs(fragment.x0 - candidate.x0);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestIndex = candidateIndex;
      }
    });

    if (bestIndex < 0) return;
    const candidate = source[bestIndex];
    if (!new RegExp(`^T${digit}(?::|$)`).test(candidate.text)) {
      candidate.text = candidate.text.replace(/^T(?=:|$)/, `T${digit}`);
    }
    candidate.x0 = Math.min(candidate.x0, fragment.x0);
    candidate.y0 = Math.min(candidate.y0, fragment.y0);
    candidate.x1 = Math.max(candidate.x1, fragment.x1);
    candidate.y1 = Math.max(candidate.y1, fragment.y1);
    consumed.add(fragmentIndex);
  });

  // A low detection threshold helps recover T₂/T₃, but may also expose a tiny
  // duplicate digit from a packet/icon. Once the same digit is already part of
  // a T-label, discard only the much smaller isolated duplicate.
  const medianHeight = [...source]
    .map((line) => Math.max(1, line.y1 - line.y0))
    .sort((a, b) => a - b)[Math.floor(source.length / 2)] || 1;
  source.forEach((fragment, index) => {
    if (consumed.has(index) || !/^\d$/.test(fragment.text)) return;
    const hasMatchingLabel = source.some(
      (candidate, candidateIndex) =>
        candidateIndex !== index &&
        new RegExp(`^T${fragment.text}(?::|$)`).test(candidate.text),
    );
    const fragmentH = Math.max(1, fragment.y1 - fragment.y0);
    if (hasMatchingLabel && fragmentH < medianHeight * 0.75) {
      consumed.add(index);
    }
  });

  const sorted = source
    .filter((_, index) => !consumed.has(index))
    .sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  const repaired: BBoxLine[] = [];
  // The detection result is sorted by rows, so a multi-column layout arrives
  // as A1, B1, C1, A2, B2, C2. Track the last physical line of every group
  // and find the nearest compatible group in 2D instead of considering only
  // the previous array item.
  const groupTails: BBoxLine[] = [];
  for (const line of sorted) {
    const lineH = Math.max(8, line.lineH || line.y1 - line.y0);
    const technicalToken = /^(?:\d+|T\d*|[A-Z])$/.test(line.text);
    const startsNewEntry = /^T(?:\d+)?\s*[:：]/.test(line.text);
    let bestGroup = -1;
    let bestScore = Number.POSITIVE_INFINITY;

    if (!technicalToken && !startsNewEntry) {
      repaired.forEach((_, groupIndex) => {
        const tail = groupTails[groupIndex];
        const tailH = Math.max(8, tail.lineH || tail.y1 - tail.y0);
        const refH = Math.max(tailH, lineH);
        const heightRatio = lineH / tailH;
        const comparableLineHeight = heightRatio >= 0.55 && heightRatio <= 1.8;
        const tailCy = (tail.y0 + tail.y1) / 2;
        const lineCy = (line.y0 + line.y1) / 2;
        const horizontalGap = line.x0 - tail.x1;
        const samePhysicalLine =
          comparableLineHeight &&
          Math.abs(lineCy - tailCy) < refH * 0.55 &&
          horizontalGap >= -lineH &&
          horizontalGap < tailH * 1.6;
        if (!samePhysicalLine) return;

        const score =
          Math.abs(lineCy - tailCy) + Math.max(0, horizontalGap) * 0.2;
        if (score < bestScore) {
          bestScore = score;
          bestGroup = groupIndex;
        }
      });
    }

    if (bestGroup >= 0) {
      const previous = repaired[bestGroup];
      previous.text = `${previous.text} ${line.text}`.replace(/\s+/g, " ").trim();
      previous.x0 = Math.min(previous.x0, line.x0);
      previous.y0 = Math.min(previous.y0, line.y0);
      previous.x1 = Math.max(previous.x1, line.x1);
      previous.y1 = Math.max(previous.y1, line.y1);
      previous.confidence = Math.min(previous.confidence, line.confidence);
      previous.lineH = lineH;
      groupTails[bestGroup] = { ...line, lineH };
    } else {
      repaired.push({ ...line });
      groupTails.push({ ...line, lineH });
    }
  }
  // Recover a missing subscript only when the surrounding OCR entries prove a
  // simple numbered sequence (for example T:, T2:, T3:, T: -> T1..T4).
  const entries = repaired
    .map((line, index) => {
      const match = line.text.match(/^T(\d)?\s*[:：]/);
      return match ? { index, digit: match[1] ? Number(match[1]) : null } : null;
    })
    .filter((entry): entry is { index: number; digit: number | null } => entry !== null);
  if (entries.filter((entry) => entry.digit !== null).length >= 2) {
    entries.forEach((entry, position) => {
      if (entry.digit !== null) return;
      const previous = [...entries.slice(0, position)]
        .reverse()
        .find((candidate) => candidate.digit !== null)?.digit ?? undefined;
      const next = entries
        .slice(position + 1)
        .find((candidate) => candidate.digit !== null)?.digit ?? undefined;
      const inferred =
        next !== undefined && next > 1
          ? next - 1
          : previous !== undefined && previous < 9
            ? previous + 1
            : null;
      if (inferred !== null) {
        repaired[entry.index].text = repaired[entry.index].text.replace(
          /^T(?=\s*[:：])/,
          `T${inferred}`,
        );
      }
    });
  }
  return repaired;
}

function groupMangaRegions(lines: BBoxLine[]): BBoxLine[] {
  if (lines.length < 2) return lines;
  const parent = lines.map((_, index) => index);
  const find = (index: number): number => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]];
      index = parent[index];
    }
    return index;
  };
  const join = (left: number, right: number) => {
    const a = find(left);
    const b = find(right);
    if (a !== b) parent[b] = a;
  };

  for (let i = 0; i < lines.length; i += 1) {
    for (let j = i + 1; j < lines.length; j += 1) {
      const a = lines[i];
      const b = lines[j];
      const aw = Math.max(1, a.x1 - a.x0);
      const ah = Math.max(1, a.y1 - a.y0);
      const bw = Math.max(1, b.x1 - b.x0);
      const bh = Math.max(1, b.y1 - b.y0);
      const xOverlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const yOverlap = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      const xGap = Math.max(0, Math.max(a.x0, b.x0) - Math.min(a.x1, b.x1));
      const yGap = Math.max(0, Math.max(a.y0, b.y0) - Math.min(a.y1, b.y1));
      const bothVertical = ah > aw * 1.15 && bh > bw * 1.15;
      const verticalColumns =
        bothVertical &&
        yOverlap >= Math.min(ah, bh) * 0.32 &&
        xGap <= Math.max(18, Math.min(ah, bh) * 0.22);
      const horizontalLines =
        !bothVertical &&
        xOverlap >= Math.min(aw, bw) * 0.25 &&
        yGap <= Math.max(14, Math.min(ah, bh) * 1.15);
      const boxesOverlap = xOverlap > 0 && yOverlap > 0;
      if (verticalColumns || horizontalLines || boxesOverlap) join(i, j);
    }
  }

  const groups = new Map<number, BBoxLine[]>();
  lines.forEach((line, index) => {
    const root = find(index);
    const group = groups.get(root) ?? [];
    group.push(line);
    groups.set(root, group);
  });

  return Array.from(groups.values())
    .map((group) => ({
      text: group.map((line) => line.text).join(""),
      confidence:
        group.reduce((sum, line) => sum + line.confidence, 0) / group.length,
      x0: Math.min(...group.map((line) => line.x0)),
      y0: Math.min(...group.map((line) => line.y0)),
      x1: Math.max(...group.map((line) => line.x1)),
      y1: Math.max(...group.map((line) => line.y1)),
      lineH: Math.max(...group.map((line) => line.lineH)),
    }))
    .sort((a, b) => {
      const overlap = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      const minHeight = Math.min(a.y1 - a.y0, b.y1 - b.y0);
      return overlap >= minHeight * 0.3 ? b.x0 - a.x0 : a.y0 - b.y0;
    });
}

async function cropMangaRegion(
  bitmap: ImageBitmap,
  region: BBoxLine,
  imageWidth: number,
  imageHeight: number,
): Promise<Blob> {
  const regionWidth = Math.max(1, region.x1 - region.x0);
  const regionHeight = Math.max(1, region.y1 - region.y0);
  const padX = Math.max(10, Math.min(64, regionHeight * 0.1));
  const padY = Math.max(8, Math.min(36, regionWidth * 0.1));
  const x0 = Math.max(0, Math.floor(region.x0 - padX));
  const y0 = Math.max(0, Math.floor(region.y0 - padY));
  const x1 = Math.min(imageWidth, Math.ceil(region.x1 + padX));
  const y1 = Math.min(imageHeight, Math.ceil(region.y1 + padY));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, x1 - x0);
  canvas.height = Math.max(1, y1 - y0);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("无法创建漫画 OCR 裁剪画布");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(
    bitmap,
    x0,
    y0,
    canvas.width,
    canvas.height,
    0,
    0,
    canvas.width,
    canvas.height,
  );
  const blob = await encodeAndReleaseCanvas(canvas);
  if (!blob) throw new Error("无法生成漫画 OCR 裁剪图片");
  return blob;
}

function isLiteralOcrToken(text: string): boolean {
  return /^(?:\d+|T(?:\d+)?|[A-Z])$/.test(text.trim());
}

function newPageId() {
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function ImageOcrView({
  ocrMode,
  visionModel,
  useVision = false,
  onUseVision,
  onOpenModelSettings,
  autoTranslate,
  translateProvider,
  translateSource,
  translateTarget,
  translateMaxLength,
  translateAutoChunk,
  model = "",
  apiUrl = "",
  apiKey = "",
  incomingImage = null,
  onIncomingHandled,
  active = true,
  onOcrModeChange,
  onTranslateSourceChange,
  onTranslateTargetChange,
  onAutoTranslateChange,
}: Props) {
  const [pages, setPages] = useState<OcrPage[]>([]);
  // Session work counters intentionally survive clearing/removing image cards.
  const [totalSegments, setTotalSegments] = useState(0);
  const [totalElapsedMs, setTotalElapsedMs] = useState(0);
  const [selectedPageId, setSelectedPageId] = useState<string | null>(null);
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [selectedField, setSelectedField] = useState<OcrSelectionField | null>(null);
  const [selectionPulse, setSelectionPulse] = useState(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; ok: boolean } | null>(
    null,
  );
  const toastTimerRef = useRef<number | null>(null);
  const [showTranslation, setShowTranslation] = useState(true);
  const [ocrModeMenuOpen, setOcrModeMenuOpen] = useState(false);
  const { status: ocrModelStatus, error: modelStatusError, refresh: refreshOcrModels, ensure: ensureOcrMode } = useOcrModels();
  const [ocrModeBusy, setOcrModeBusy] = useState<OcrMode | null>(null);
  const [ocrModeError, setOcrModeError] = useState<string | null>(null);
  useOutputMessage(["图片文字识别", "处理进度"], status);
  useOutputMessage(["图片文字识别", "处理结果"], error, "error");
  useOutputMessage(["图片文字识别", "模型加载"], ocrModeError || modelStatusError, "error");
  useOutputMessage(["图片文字识别", "操作结果"], toast?.message, toast?.ok ? "success" : "error");
  const [srcQuery, setSrcQuery] = useState("");
  const [dstQuery, setDstQuery] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    pageId: string | null;
  } | null>(null);
  const [srcRatio, setSrcRatio] = useState(() => {
    try {
      const n = Number(localStorage.getItem("llmchat-ocr-src-ratio"));
      return Number.isFinite(n) ? clampRatio(n) : 0.5;
    } catch {
      return 0.5;
    }
  });
  const { width: sideWidth, beginResize: beginSideResize } = usePersistedWidth(
    "llmchat-ocr-side-width",
    420,
    280,
    900,
  );
  const inputRef = useRef<HTMLInputElement>(null);
  const ocrModeMenuRef = useRef<HTMLDivElement>(null);
  const paddleOcrRef = useRef<LocalPaddleOcr | null>(null);
  const mangaOcrRef = useRef<LocalMangaOcr | null>(null);
  const canvasWrapRef = useRef<HTMLDivElement>(null);
  const dualRef = useRef<HTMLDivElement>(null);
  const srcListRef = useRef<HTMLDivElement>(null);
  const dstListRef = useRef<HTMLDivElement>(null);
  const translationTasksRef = useRef(new TaskScope());
  const recognitionTasksRef = useRef(new TaskScope());
  const sessionGenRef = useRef(0);
  const pasteLockRef = useRef(0);
  const pagesRef = useRef<OcrPage[]>([]);
  const queueRef = useRef<{ pageId: string; file: File }[]>([]);
  const drainingRef = useRef(false);
  const scrollTimerRef = useRef<number | null>(null);
  const autoTranslateRef = useRef(autoTranslate);
  const normalizedOcrMode = normalizeOcrMode(ocrMode);

  useEffect(() => {
    pagesRef.current = pages;
  }, [pages]);

  useEffect(() => {
    autoTranslateRef.current = autoTranslate;
  }, [autoTranslate]);

  useEffect(() => {
    if (!active) return;
    void refreshOcrModels();
  }, [active]);

  useEffect(() => {
    if (!ocrModeMenuOpen) return;
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (!ocrModeMenuRef.current?.contains(event.target as Node)) {
        setOcrModeMenuOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOcrModeMenuOpen(false);
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("mousedown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [ocrModeMenuOpen]);


  useEffect(() => {
    const previous = paddleOcrRef.current;
    const previousManga = mangaOcrRef.current;
    paddleOcrRef.current = null;
    mangaOcrRef.current = null;
    void previous?.dispose();
    void previousManga?.dispose();
  }, [normalizedOcrMode]);

  useEffect(() => {
    try {
      localStorage.setItem("llmchat-ocr-src-ratio", String(srcRatio));
    } catch {
      // ignore
    }
  }, [srcRatio]);

  useEffect(() => {
    return () => {
      sessionGenRef.current += 1;
      translationTasksRef.current.cancelAll();
      recognitionTasksRef.current.cancelAll();
      if (scrollTimerRef.current !== null) window.clearTimeout(scrollTimerRef.current);
      queueRef.current = [];
      drainingRef.current = false;
      for (const p of pagesRef.current) {
        URL.revokeObjectURL(p.imageUrl);
      }
      pagesRef.current = [];
      void paddleOcrRef.current?.dispose();
      paddleOcrRef.current = null;
      void mangaOcrRef.current?.dispose();
      mangaOcrRef.current = null;
    };
  }, []);

  const beginDualResize = useCallback((e: ReactMouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const el = dualRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const onMove = (ev: MouseEvent) => {
      if (rect.width <= 0) return;
      setSrcRatio(clampRatio((ev.clientX - rect.left) / rect.width));
    };
    const onUp = () => {
      document.body.classList.remove("col-resizing");
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    document.body.classList.add("col-resizing");
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }, []);

  const engineBadge = translationEngineLabel(translateProvider, model);

  const chooseImageOcrMode = useCallback(async (mode: OcrMode) => {
    if (ocrModeBusy) return;
    setOcrModeError(null);
    try {
      setOcrModeBusy(mode);
      if (mode !== "fast") await ensureOcrMode(mode);
      await onOcrModeChange?.(mode);
      setOcrModeMenuOpen(false);
    } catch (modeError) {
      setOcrModeError(toFriendlyError(modeError, "识别模式切换失败"));
    } finally {
      setOcrModeBusy(null);
      void refreshOcrModels();
    }
  }, [ocrModeBusy, ensureOcrMode, refreshOcrModels, onOcrModeChange]);

  const ocrModeMenu = (
    <div className="literature-ocr-menu" ref={ocrModeMenuRef}>
      <button
        type="button"
        className={`pdf-tool-btn literature-ocr-trigger${ocrModeMenuOpen ? " is-active" : ""}`}
        aria-haspopup="menu"
        aria-expanded={ocrModeMenuOpen}
        onClick={() => setOcrModeMenuOpen((open) => !open)}
      >
        识别模式 · {useVision ? "视觉大模型" : OCR_MODE_LABELS[normalizedOcrMode]}
        <svg className="literature-ocr-trigger-arrow" viewBox="0 0 20 20" aria-hidden>
          <path d="M4 7l6 6 6-6" />
        </svg>
      </button>
      {ocrModeMenuOpen ? (
        <div className="literature-ocr-dropdown" role="menu">
          <div className="literature-ocr-dropdown-head">
            <strong>图片识别模式</strong>
            <span>本地 OCR</span>
          </div>
          <OcrModeOptions options={IMAGE_OCR_MODES} selected={useVision ? undefined : normalizedOcrMode}
            busy={ocrModeBusy} status={ocrModelStatus} onChoose={chooseImageOcrMode} />
          <div className="literature-ocr-options">
            {visionModel && <button type="button" role="menuitemradio"
              className={"literature-ocr-option" + (useVision ? " is-selected" : "")}
              aria-checked={useVision} disabled={ocrModeBusy !== null}
              onClick={() => { onUseVision?.(); setOcrModeMenuOpen(false); }}>
              <span className="literature-ocr-option-mark" aria-hidden>{useVision ? "✓" : ""}</span>
              <span className="literature-ocr-option-copy"><strong>视觉大模型</strong><span>{visionModel.label}</span></span>
            </button>}
            {onOpenModelSettings && <button type="button" className="literature-ocr-option" role="menuitem"
              onClick={() => { setOcrModeMenuOpen(false); onOpenModelSettings(); }}>
              <span className="literature-ocr-option-mark" aria-hidden />
              <span className="literature-ocr-option-copy"><strong>配置视觉大模型</strong></span>
              <span className="literature-ocr-option-state" aria-hidden>→</span>
            </button>}
          </div>
          {ocrModeError || modelStatusError ? (
            <p className="literature-ocr-error">
              {ocrModeError || modelStatusError}
              {modelStatusError && <button type="button" onClick={() => void refreshOcrModels()}>重试</button>}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  const allBlocks = useMemo(
    () => pages.flatMap((p) => p.blocks),
    [pages],
  );

  const patchPage = useCallback(
    (pageId: string, patch: Partial<OcrPage> | ((p: OcrPage) => OcrPage)) => {
      setPages((prev) => {
        const next = prev.map((p) => {
          if (p.id !== pageId) return p;
          return typeof patch === "function" ? patch(p) : { ...p, ...patch };
        });
        pagesRef.current = next;
        return next;
      });
    },
    [],
  );

  const selectBlock = useCallback(
    (id: string, field: OcrSelectionField) => {
      const page = pagesRef.current.find((p) =>
        p.blocks.some((b) => b.id === id),
      );
      setSelectedBlockId(id);
      setSelectedField(field);
      setSelectionPulse((value) => value + 1);
      if (page) setSelectedPageId(page.id);
    },
    [],
  );

  const selectPage = useCallback((pageId: string) => {
    setSelectedPageId(pageId);
    setSelectedBlockId(null);
    setSelectedField(null);
  }, []);

  useEffect(() => {
    if (!selectedPageId && !selectedBlockId) return;
    const scrollBoth = () => {
      if (selectedBlockId) {
        const id = selectedBlockId;
        const srcItem = srcListRef.current?.querySelector(
          `[data-row-id="${id}"]`,
        ) as HTMLElement | null;
        const dstItem = dstListRef.current?.querySelector(
          `[data-row-id="${id}"]`,
        ) as HTMLElement | null;
        srcItem?.scrollIntoView({ block: "nearest", behavior: "smooth" });
        dstItem?.scrollIntoView({ block: "nearest", behavior: "smooth" });
        const box = canvasWrapRef.current?.querySelector(
          `[data-block-id="${id}"]`,
        ) as HTMLElement | null;
        box?.scrollIntoView({ block: "nearest", behavior: "smooth" });
        return;
      }
      if (selectedPageId) {
        const first = pagesRef.current.find((p) => p.id === selectedPageId)
          ?.blocks[0];
        if (first) {
          const srcItem = srcListRef.current?.querySelector(
            `[data-row-id="${first.id}"]`,
          ) as HTMLElement | null;
          const dstItem = dstListRef.current?.querySelector(
            `[data-row-id="${first.id}"]`,
          ) as HTMLElement | null;
          srcItem?.scrollIntoView({ block: "nearest", behavior: "smooth" });
          dstItem?.scrollIntoView({ block: "nearest", behavior: "smooth" });
        }
        const card = canvasWrapRef.current?.querySelector(
          `[data-page-id="${selectedPageId}"]`,
        ) as HTMLElement | null;
        card?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    };
    requestAnimationFrame(() => requestAnimationFrame(scrollBoth));
  }, [selectedBlockId, selectedPageId]);

  useEffect(() => {
    if (!selectedBlockId || !selectedField || selectionPulse === 0) return;
    const escapedId = CSS.escape(selectedBlockId);
    const targets = [
      canvasWrapRef.current?.querySelector(
        `[data-block-id="${escapedId}"]`,
      ) as HTMLElement | null,
      srcListRef.current?.querySelector(
        `[data-row-id="${escapedId}"][data-field="source"]`,
      ) as HTMLElement | null,
      dstListRef.current?.querySelector(
        `[data-row-id="${escapedId}"][data-field="translation"]`,
      ) as HTMLElement | null,
    ].filter((element): element is HTMLElement => element !== null);
    // Let smooth scrolling reveal both paired rows before the stronger pulse.
    const startTimer = window.setTimeout(() => {
      targets.forEach((element) => {
        element.classList.remove("is-flashing");
        void element.offsetWidth;
        element.classList.add("is-flashing");
      });
    }, 260);
    const endTimer = window.setTimeout(() => {
      targets.forEach((element) => element.classList.remove("is-flashing"));
    }, 1660);
    return () => {
      window.clearTimeout(startTimer);
      window.clearTimeout(endTimer);
    };
  }, [selectedBlockId, selectedField, selectionPulse]);

  const translateOpts = useMemo(
    () => ({
      source: translateSource || "auto",
      target: translateTarget,
      provider: translateProvider,
      maxLength: translateMaxLength,
      autoChunk: translateAutoChunk,
      feature: "ocr" as const,
      ...(translateProvider === "llm" ? { apiUrl, apiKey, model } : {}),
    }),
    [
      apiKey,
      apiUrl,
      model,
      translateAutoChunk,
      translateMaxLength,
      translateProvider,
      translateSource,
      translateTarget,
    ],
  );

  const summarizeTranslateStatus = (list: OcrBlock[]) => {
    const work = list.filter((b) => b.text.trim());
    const ok = work.filter((b) => b.status === "done").length;
    const fail = work.filter((b) => b.status === "error").length;
    if (fail === 0) return `识别 ${list.length} 段 · 翻译完成`;
    if (ok === 0) return `识别 ${list.length} 段 · 翻译全部失败（${fail}）`;
    return `识别 ${list.length} 段 · 成功 ${ok} · 失败 ${fail}`;
  };

  const translateBlocks = useCallback(
    async (
      pageId: string,
      list: OcrBlock[],
      onProgress?: (done: number, total: number) => void,
      languages?: { source: string; target: string },
    ) => {
      const scope = translationTasksRef.current;
      const controller = scope.start(pageId);
      const { signal } = controller;
      try {
        throwIfAborted(signal);
        if (!pagesRef.current.some((p) => p.id === pageId)) {
          controller.abort();
          throwIfAborted(signal);
        }
        const workIdx = list
          .map((b, i) => (b.text.trim() && !isLiteralOcrToken(b.text) ? i : -1))
          .filter((i) => i >= 0);
        if (!workIdx.length) {
          return list.map((block) => ({
            ...block,
            translation: block.text.trim(),
            status: "done" as const,
          }));
        }

        const next: OcrBlock[] = list.map((b) =>
          b.text.trim() && !isLiteralOcrToken(b.text)
            ? { ...b, status: "pending", translation: "" }
            : { ...b, status: "done", translation: b.text.trim() },
        );
        patchPage(pageId, { blocks: [...next] });
        const concurrency = translateProvider === "llm" ? 16 : 2;
        let done = 0;
        let cursor = 0;
        const worker = async () => {
          while (cursor < workIdx.length) {
          throwIfAborted(signal);
          const idx = workIdx[cursor++];
              try {
                const tr = await api.translate(
                  next[idx].text,
                  { signal },
                  languages ? { ...translateOpts, ...languages } : translateOpts,
                );
                throwIfAborted(signal);
                next[idx] = {
                  ...next[idx],
                  translation: tr.translation,
                  status: "done",
                };
              } catch (e) {
                throwIfAborted(signal);
                if (isAbortError(e)) {
                  controller.abort();
                  throw e;
                }
                const msg = toFriendlyError(e);
                next[idx] = {
                  ...next[idx],
                  translation: `（翻译失败）${msg}`,
                  status: "error",
                };
              } finally {
                done += 1;
                if (
                  !signal.aborted &&
                  pagesRef.current.some((p) => p.id === pageId)
                ) {
                  onProgress?.(done, workIdx.length);
                  patchPage(pageId, { blocks: [...next] });
                }
              }
          }
        };
        await Promise.all(Array.from({ length: Math.min(concurrency, workIdx.length) }, worker));
        throwIfAborted(signal);
        return next;
      } catch (error) {
        if (isAbortError(error)) {
          controller.abort();
          if (scope.isCurrent(pageId, controller)) patchPage(pageId, { busy: false, statusText: null });
        }
        throw error;
      } finally {
        scope.finish(pageId, controller);
      }
    },
    [patchPage, translateOpts, translateProvider],
  );

  const runOcrForPage = useCallback(
    async (pageId: string, file: File, request?: MediaTask & {
      mode: "fast" | "precise" | "english" | "manga" | "vision"; translate: boolean; source: string; target: string;
    }) => {
      const mode = request && request.mode !== "vision" ? request.mode : normalizedOcrMode;
      const vision = request ? request.mode === "vision" : useVision;
      const visual = vision ? visionModel : undefined;
      if (!pagesRef.current.some((p) => p.id === pageId)) return;
      const scope = recognitionTasksRef.current;
      const controller = scope.start(pageId);
      const current = () => scope.isCurrent(pageId, controller) && !controller.signal.aborted;
      const startedAt = performance.now();
      let accountedUntil = startedAt;
      const accountTime = () => {
        if (!current()) return;
        const now = performance.now();
        const elapsed = now - accountedUntil;
        setTotalElapsedMs((total) => total + elapsed);
        accountedUntil = now;
      };
      const preparing = vision ? "正在准备视觉模型…" : "正在加载本地 PaddleOCR 识别模型…";
      patchPage(pageId, {
        elapsedMs: 0,
        recognitionMs: 0,
        busy: true,
        error: null,
        statusText: preparing,
      });
      setStatus(preparing);
      setError(null);
      let taskPaddle: LocalPaddleOcr | null = null;
      let taskManga: LocalMangaOcr | null = null;
      let release: Promise<unknown> | undefined;
      const dispose = () => release ??= Promise.allSettled([taskPaddle?.dispose(), taskManga?.dispose()]);
      const stop = () => controller.abort();
      const cancel = () => { translationTasksRef.current.cancel(pageId); void dispose(); };
      request?.signal.addEventListener("abort", stop, { once: true });
      if (request) controller.signal.addEventListener("abort", cancel, { once: true });
      const reportStage = (text: string) => {
        if (!current()) return;
        request?.report(text);
        accountTime();
        patchPage(pageId, { elapsedMs: performance.now() - startedAt, statusText: text });
        setStatus(text);
      };
      try {
        if (vision && !visual) throw new Error("视觉大模型不可用。请到设置选择模型，或切换为本地 OCR。");
        const page = pagesRef.current.find((p) => p.id === pageId);
        if (!page) return;
        let iw: number, ih: number;

        let lineBoxes: Pick<BBoxLine, "text" | "x0" | "y0" | "x1" | "y1">[];
        let recognitionEngine = `PaddleOCR ${OCR_MODE_LABELS[mode]}`;
        if (visual) {
          recognitionEngine = visual.label;
          const result = await recognizeImageWithModel({ model, apiUrl, apiKey }, visual.id, file, controller.signal, reportStage);
          ({ width: iw, height: ih, lines: lineBoxes } = result);
        } else try {
          ({ w: iw, h: ih } = await loadImageSize(page.imageUrl));
          if (!current()) return;
          const cachedModeStatus = ocrModelStatus?.modes.find(
            (item) => item.id === mode,
          );
          let modelInstallKnown =
            mode === "fast" ||
            paddleOcrRef.current !== null ||
            mangaOcrRef.current !== null ||
            cachedModeStatus !== undefined;
          let modelInstalled =
            mode === "fast" ||
            paddleOcrRef.current !== null ||
            mangaOcrRef.current !== null ||
            cachedModeStatus?.installed === true;
          if (!modelInstalled && mode !== "fast") {
            try {
              const latestStatus = await refreshOcrModels();
              const latestModeStatus = latestStatus?.modes.find(
                (item) => item.id === mode,
              );
              modelInstallKnown = latestModeStatus !== undefined;
              modelInstalled = latestModeStatus?.installed === true;
            } catch {
              // The model loader will report the actual backend error below.
            }
          }
          if (!current()) return;
          const modeLabel = OCR_MODE_LABELS[mode];
          const loadingText =
            mode === "fast"
              ? "正在加载本地 PP-OCRv6 快速模型…"
              : mode === "manga" && modelInstalled
                ? "正在准备漫画前置 PaddleOCR 模型…"
              : modelInstalled
                ? `正在加载本地 PaddleOCR ${modeLabel}模型…`
                : modelInstallKnown
                  ? `正在下载并准备 PaddleOCR ${modeLabel}模型（首次使用，完成后会缓存）…`
                  : `正在准备 PaddleOCR ${modeLabel}模型…`;
          reportStage(loadingText);
          const paddle = request ? new LocalPaddleOcr(mode) :
            (paddleOcrRef.current ??= new LocalPaddleOcr(mode));
          taskPaddle = paddle;
          const result = await withTimeout(
            paddle.recognize(file, reportStage),
            240_000,
            "PaddleOCR 识别超时，请重新识别",
          );
          if (!current()) return;
          const rawLines = result.lines
            .map((line: PaddleOcrLine): BBoxLine | null => {
              const text = line.text.trim().replace(/\s+/g, " ");
              if (!text) return null;
              return {
                text,
                x0: line.x0,
                y0: line.y0,
                x1: line.x1,
                y1: line.y1,
                confidence: line.confidence,
                lineH: Math.max(8, line.y1 - line.y0),
              };
            })
            .filter((line): line is BBoxLine => line !== null);
          if (mode === "manga") {
            const regions = groupMangaRegions(rawLines);
            if (!regions.length) throw new Error("没有检测到可识别的漫画文字区域");
            const manga = request ? new LocalMangaOcr() : (mangaOcrRef.current ??= new LocalMangaOcr());
            taskManga = manga;
            const recognized: BBoxLine[] = [];
            const bitmap = await createImageBitmap(file);
            try {
              for (let index = 0; index < regions.length; index += 1) {
                if (!current() || !request && mangaOcrRef.current !== manga)
                  throw new Error("识别已取消");
                const progressText = `正在识别漫画气泡 ${index + 1}/${regions.length}…`;
                if (index === 0) reportStage("正在准备本地 Manga OCR 模型");
                else reportStage(progressText);
                const crop = await cropMangaRegion(bitmap, regions[index], iw, ih);
                if (!current()) return;
                const text = await withTimeout(
                  manga.recognize(crop, () => reportStage(progressText)),
                  300_000,
                  "Manga OCR 识别超时，请重新识别",
                );
                if (text) recognized.push({ ...regions[index], text });
              }
            } finally {
              bitmap.close();
            }
            if (!recognized.length) throw new Error("Manga OCR 没有返回日文文本");
            lineBoxes = recognized;
            recognitionEngine = "Manga OCR 漫画增强";
          } else {
            // PaddleOCR already returns one item per detected text line. Merging
            // again here joined labels (T1/T2) to nearby prose and could cascade
            // several diagram captions into one oversized translation overlay.
            lineBoxes = repairPaddleLines(rawLines);
          }
        } catch (paddleError) {
          if (paddleOcrRef.current === taskPaddle) paddleOcrRef.current = null;
          if (mangaOcrRef.current === taskManga) mangaOcrRef.current = null;
          await dispose();
          throw new Error(
            `${mode === "manga" ? "漫画 OCR" : "PaddleOCR"} 识别失败：${toFriendlyError(paddleError, "初始化失败")}`,
          );
        }

        if (!current()) return;
        patchPage(pageId, { recognitionMs: performance.now() - startedAt });

        const paras = lineBoxes.filter(p => !isJunkText(p.text));

        let list: OcrBlock[] = paras.map((ln, i) => ({
          id: `${pageId}-b${i}`, pageId, text: ln.text, translation: "", status: "idle" as const,
          ...imageOcrBounds(ln, iw, ih),
        })).filter(b => b.w > 0 && b.h > 0);
        setTotalSegments((total) => total + list.length);

        patchPage(pageId, {
          blocks: list,
          statusText: `${recognitionEngine} 识别到 ${list.length} 段文字`,
          error: null,
        });
        setStatus(`${recognitionEngine} 识别到 ${list.length} 段文字`);

        if ((request?.translate ?? autoTranslateRef.current) && list.length > 0) {
          patchPage(pageId, {
            statusText: `正在翻译 0/${list.length}…`,
          });
          setStatus(`正在翻译 0/${list.length}…`);
          list = await translateBlocks(pageId, list, (done, total) => {
            if (!current()) return;
            const msg = `正在翻译 ${done}/${total}…`;
            request?.report(msg, done, total);
            patchPage(pageId, { statusText: msg });
            setStatus(msg);
          }, request ? { source: request.source, target: request.target } : undefined);
          if (!current()) return;
          const doneMsg = summarizeTranslateStatus(list);
          patchPage(pageId, {
            blocks: list,
            statusText: doneMsg,
            busy: false,
          });
          setStatus(doneMsg);
        } else {
          patchPage(pageId, { busy: false });
        }
        return { width: iw, height: ih, blocks: list };
      } catch (e) {
        if (!current()) return;
        if (isAbortError(e)) {
          patchPage(pageId, { busy: false, statusText: null });
          return;
        }
        const msg = toFriendlyError(e, "识别失败，请重试");
        if (!/识别已取消/.test(msg)) {
          patchPage(pageId, {
            error: msg,
            statusText: null,
            busy: false,
          });
          setError(msg);
        } else {
          patchPage(pageId, { busy: false, statusText: null });
        }
        setStatus(null);
        if (request) throw e;
      } finally {
        request?.signal.removeEventListener("abort", stop);
        if (request) {
          controller.signal.removeEventListener("abort", cancel);
          await dispose();
        }
        if (current()) {
          accountTime();
          patchPage(pageId, { elapsedMs: performance.now() - startedAt });
        }
        scope.finish(pageId, controller);
      }
    },
    [normalizedOcrMode, ocrModelStatus, refreshOcrModels, patchPage, translateBlocks, useVision, visionModel, model, apiUrl, apiKey],
  );

  const drainQueue = useCallback(async () => {
    if (drainingRef.current) return;
    drainingRef.current = true;
    const generation = sessionGenRef.current;
    setBusy(true);
    try {
      while (generation === sessionGenRef.current && queueRef.current.length) {
        const job = queueRef.current.shift();
        if (!job) break;
        // Prefer pagesRef, but also accept jobs whose page was just enqueued
        // (pagesRef is synced in addImageFiles / patchPage / removePage).
        if (!pagesRef.current.some((p) => p.id === job.pageId)) {
          // Page was deleted while queued — drop.
          continue;
        }
        await runOcrForPage(job.pageId, job.file);
      }
    } catch (e) {
      if (generation !== sessionGenRef.current) return;
      setError(toFriendlyError(e, "识别队列异常，请重试"));
      setStatus(null);
    } finally {
      if (generation !== sessionGenRef.current) return;
      drainingRef.current = false;
      const remaining = queueRef.current.length > 0;
      if (remaining) {
        // New jobs arrived while we were finishing — keep draining.
        void drainQueue();
        return;
      }
      const stillBusy = pagesRef.current.some((p) => p.busy);
      setBusy(stillBusy);
      if (!stillBusy) setStatus(null);
    }
  }, [runOcrForPage]);

  const rerunPage = useCallback(
    (pageId: string) => {
      const page = pagesRef.current.find((item) => item.id === pageId);
      if (!page || page.busy) return;

      translationTasksRef.current.cancel(pageId);
      queueRef.current = queueRef.current.filter((job) => job.pageId !== pageId);
      queueRef.current.push({ pageId, file: page.file });
      patchPage(pageId, {
        error: null,
        statusText: "排队等待重新识别…",
        elapsedMs: undefined,
        recognitionMs: undefined,
        busy: true,
      });
      setSelectedPageId(pageId);
      setSelectedBlockId(null);
      setSelectedField(null);
      setError(null);
      setStatus(`图 ${pagesRef.current.findIndex((item) => item.id === pageId) + 1} 正在重新识别…`);
      setBusy(true);
      void drainQueue();
    },
    [drainQueue, patchPage],
  );

  const addImageFiles = useCallback(
    (files: File[], queue = true) => {
      const images = files.filter(looksLikeImageFile);
      if (!images.length) {
        setError("未找到可识别的图片文件");
        return;
      }
      setError(null);
      const created: OcrPage[] = [];
      for (const file of images) {
        const id = newPageId();
        const url = URL.createObjectURL(file);
        const label =
          file.name && !/^clipboard\./i.test(file.name)
            ? file.name
            : "剪贴板图片";
        created.push({
          id,
          imageUrl: url,
          label,
          file,
          blocks: [],
          statusText: "排队等待识别…",
          error: null,
          busy: true,
        });
        if (queue) queueRef.current.push({ pageId: id, file });
      }
      // Publish before starting the queue; React may defer state updaters.
      const next = [...pagesRef.current, ...created];
      pagesRef.current = next;
      setPages(next);
      const last = created[created.length - 1];
      if (last) {
        setSelectedPageId(last.id);
        setSelectedBlockId(null);
        setSelectedField(null);
      }
      if (scrollTimerRef.current !== null) window.clearTimeout(scrollTimerRef.current);
      scrollTimerRef.current = window.setTimeout(() => {
        scrollTimerRef.current = null;
        const el = canvasWrapRef.current?.querySelector(
          `[data-page-id="${last?.id}"]`,
        ) as HTMLElement | null;
        el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }, 50);
      if (queue) void drainQueue();
      return created;
    },
    [drainQueue],
  );

  const renderTranslatedImage = async (page: OcrPage) => {
    const canvas = document.createElement("canvas");
    try {
      const image = new Image();
      image.src = page.imageUrl;
      await image.decode();
      if (!pagesRef.current.some(p => p.id === page.id)) throw new Error("原图已从识别工程移除");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("无法创建原尺寸译图画布");
      context.drawImage(image, 0, 0);
      for (const block of page.blocks) {
        if (!block.translation.trim()) continue;
        const x = block.x * canvas.width, y = block.y * canvas.height;
        const w = block.w * canvas.width, h = block.h * canvas.height;
        const [r, g, b] = context.getImageData(Math.floor(x), Math.floor(y), 1, 1).data;
        context.fillStyle = `rgb(${r},${g},${b})`;
        context.fillRect(x, y, w, h);
        let size = Math.max(8, Math.min(32, h * .65));
        let lines: string[];
        for (;;) {
          context.font = `${size}px sans-serif`;
          lines = [];
          let line = "";
          for (const char of block.translation) {
            if (char === "\n" || (line && context.measureText(line + char).width > w)) {
              lines.push(line);
              line = "";
            }
            if (char !== "\n") line += char;
          }
          lines.push(line);
          if (lines.length * size * 1.2 <= h || size <= 6) break;
          size = Math.max(6, size - 1);
        }
        context.save();
        context.beginPath();
        context.rect(x, y, w, h);
        context.clip();
        context.textBaseline = "top";
        context.fillStyle = r * .299 + g * .587 + b * .114 > 128 ? "#111" : "#fff";
        lines.forEach((line, i) => context.fillText(line, x, y + i * size * 1.2, w));
        context.restore();
      }
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("无法生成译图");
      return blob;
    } finally {
      canvas.width = canvas.height = 0;
    }
  };

  const downloadTranslatedImage = async () => {
    const page = pages.find(p => p.id === selectedPageId) || pages[0];
    if (!page) return;
    try {
      const blob = await renderTranslatedImage(page);
      if (pagesRef.current.some(p => p.id === page.id))
        downloadBrowserFile(blob, page.file.name.replace(/\.[^.]+$/, ".png"), "图片文字识别");
    } catch (error) {
      if (pagesRef.current.some(p => p.id === page.id)) setError(String(error));
    }
  };

  useMediaCommands("image", "图片文字识别", async (args, task) => {
    if (busy || drainingRef.current || translationTasksRef.current.active) throw new Error("图片处理队列正在运行");
    const path = mediaPath(args.path, ["png", "jpg", "jpeg", "webp", "bmp", "gif", "tif", "tiff"]);
    const mode = mediaChoice(args.mode, ["fast", "precise", "english", "manga", "vision"] as const,
      useVision ? "vision" : normalizedOcrMode === "native" ? "fast" : normalizedOcrMode);
    const translate = mediaFlag(args.translate);
    const source = mediaLanguage(args.source, translateSource || "auto");
    const target = mediaLanguage(args.target, translateTarget);
    const generation = sessionGenRef.current;
    setBusy(true);
    drainingRef.current = true;
    let page: OcrPage | undefined;
    try {
      task.report("正在读取原图");
      const bytes = await readFileBytes(path);
      task.signal.throwIfAborted();
      if (generation !== sessionGenRef.current) throw new DOMException("工程已清除", "AbortError");
      const file = new File([bytes], path.split(/[\\/]/).at(-1)!);
      page = addImageFiles([file], false)?.[0];
      if (!page) throw new Error("图片文件无法载入");
      const result = await runOcrForPage(page.id, file, { ...task, mode, translate, source, target });
      if (!result) throw new DOMException("图片处理已取消", "AbortError");
      const blocks = result.blocks.map(block => block.status === "error"
        ? { ...block, translation: redactRuntimeMessage(block.translation) } : block);
      const snapshot = { ...page, blocks };
      const failed = result.blocks.filter(block => block.status === "error").length;
      return {
        data: { pageId: page.id, mode, translate, failed, ...result, blocks },
        text: blocks.map(block => block.translation || block.text).join("\n"),
        png: translate && !failed ? async () => new Uint8Array(await (await renderTranslatedImage(snapshot)).arrayBuffer()) : undefined,
      };
    } finally {
      if (generation === sessionGenRef.current) {
        if (page && task.signal.aborted) patchPage(page.id, { busy: false, statusText: "已中止" });
        drainingRef.current = false;
        if (queueRef.current.length) void drainQueue();
        else { setBusy(false); setStatus(null); }
      }
    }
  }, () => ({ start: { path: "本机图片绝对路径", mode: ["fast", "precise", "english", "manga", "vision"],
    translate: false, source: translateSource, target: translateTarget, visionModel: visionModel?.id },
    export: { path: "绝对路径 .json、.txt 或译图 .png", overwrite: false } }));
  const handledIncomingIdRef = useRef<number | null>(null);
  useEffect(() => {
    if (!incomingImage) return;
    if (handledIncomingIdRef.current === incomingImage.id) return;
    handledIncomingIdRef.current = incomingImage.id;
    addImageFiles([incomingImage.file]);
    onIncomingHandled?.();
  }, [addImageFiles, incomingImage, onIncomingHandled]);

  const showToast = useCallback((message: string, ok = false) => {
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToast({ message, ok });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const pasteImageFile = useCallback(
    async (file: File | null, emptyMsg = "剪贴板中没有图片") => {
      if (!file) {
        setError(emptyMsg);
        showToast(emptyMsg, false);
        return false;
      }
      const now = Date.now();
      if (now - pasteLockRef.current < 600) return true;
      pasteLockRef.current = now;
      setCtxMenu(null);
      setError(null);
      addImageFiles([file]);
      return true;
    },
    [addImageFiles, showToast],
  );

  const pasteFromClipboard = useCallback(async () =>

 {
    setStatus("正在读取剪贴板图片…");
    try {
      const picked = await fileFromAnyClipboard();
      const emptyMsg =
        picked.error ||
        "剪贴板中没有图片。请先用 Win+Shift+S 截图，或复制图片后再粘贴。";
      const ok = await pasteImageFile(picked.file, emptyMsg);
      // OCR queue will set its own status; clear the "reading clipboard" hint.
      if (!ok) setStatus(null);
      else setStatus((prev) =>
        prev === "正在读取剪贴板图片…" ? null : prev,
      );
    } catch (e) {
      setError(toFriendlyError(e, "读取剪贴板失败"));
      setStatus(null);
    }
  }, [pasteImageFile]);

  const handleCanvasPaste = useCallback(
    (e: ClipboardEvent | ReactClipboardEvent) => {
      if (!active) return;
      if (isEditablePasteTarget(e.target)) return;
      const fromEvent = fileFromClipboardData(
        "clipboardData" in e ? e.clipboardData : null,
      );
      e.preventDefault();
      e.stopPropagation();
      if (fromEvent) {
        void pasteImageFile(fromEvent);
        return;
      }
      void pasteFromClipboard();
    },
    [active, pasteFromClipboard, pasteImageFile],
  );

  const onPageContextMenu = useCallback(
    (e: ReactMouseEvent, pageId: string) => {
      e.preventDefault();
      e.stopPropagation();
      setCtxMenu({ ...getFixedMenuPoint(e.clientX, e.clientY, 225, 185), pageId });
      setSelectedPageId(pageId);
    },
    [],
  );

  useEffect(() => {
    if (!active) return;
    const onContextMenu = (e: MouseEvent) => {
      const wrap = canvasWrapRef.current;
      const t = e.target as Node | null;
      if (!wrap || !t || !wrap.contains(t)) return;
      const el = t as HTMLElement;
      if (el.closest(".ocr-page")) return;
      e.preventDefault();
      e.stopPropagation();
      setCtxMenu({ ...getFixedMenuPoint(e.clientX, e.clientY, 225, 185), pageId: null });
    };
    document.addEventListener("contextmenu", onContextMenu, true);
    return () => {
      document.removeEventListener("contextmenu", onContextMenu, true);
    };
  }, [active]);

  useEffect(() => {
    if (!active) return;
    const onPaste = (e: ClipboardEvent) => handleCanvasPaste(e);
    const onKeyDown = (e: KeyboardEvent) => {
      const isPaste =
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        (e.key.toLowerCase() === "v" || e.code === "KeyV");
      if (!isPaste) return;
      if (isEditablePasteTarget(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      void pasteFromClipboard();
    };
    window.addEventListener("paste", onPaste, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("paste", onPaste, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [active, handleCanvasPaste, pasteFromClipboard]);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest(".pdf-ctx-menu")) return;
      close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    const timer = window.setTimeout(() => {
      window.addEventListener("mousedown", onMouseDown, true);
      window.addEventListener("keydown", onKey, true);
    }, 0);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [ctxMenu]);

  const removePage = useCallback((pageId: string) => {
    translationTasksRef.current.cancel(pageId);
    recognitionTasksRef.current.cancel(pageId);
    queueRef.current = queueRef.current.filter((j) => j.pageId !== pageId);
    const target = pagesRef.current.find(p => p.id === pageId);
    if (target) URL.revokeObjectURL(target.imageUrl);
    pagesRef.current = pagesRef.current.filter(p => p.id !== pageId);
    setPages(prev => prev.filter(p => p.id !== pageId));
    setSelectedPageId((cur) => (cur === pageId ? null : cur));
    setSelectedBlockId((cur) => {
      if (!cur) return cur;
      return cur.startsWith(`${pageId}-`) ? null : cur;
    });
    if (selectedBlockId?.startsWith(`${pageId}-`)) setSelectedField(null);
    setCtxMenu(null);
  }, [selectedBlockId]);

  const onRetranslateAll = async () => {
    const targets = pages.filter((p) => p.blocks.length > 0);
    if (!targets.length) return;
    setBusy(true);
    setError(null);
    let donePages = 0;
    const generation = sessionGenRef.current;
    try {
      for (const page of targets) {
        if (generation !== sessionGenRef.current) return;
        if (!pagesRef.current.some((p) => p.id === page.id)) continue;
        setStatus(
          `正在重新翻译 图${pages.findIndex((p) => p.id === page.id) + 1}（${donePages + 1}/${targets.length}）…`,
        );
        const translationStarted = performance.now();
        const translationBase = page.elapsedMs ?? page.recognitionMs ?? 0;
        let translationAccountedUntil = translationStarted;
        const accountTranslation = () => {
          if (generation !== sessionGenRef.current || !pagesRef.current.some((p) => p.id === page.id)) return;
          const now = performance.now();
          const elapsed = now - translationAccountedUntil;
          setTotalElapsedMs((total) => total + elapsed);
          translationAccountedUntil = now;
        };
        patchPage(page.id, { busy: true, elapsedMs: translationBase });
        try {
          const list = await translateBlocks(
            page.id,
            page.blocks,
            (done, total) => {
              accountTranslation();
              setStatus(
                `正在重新翻译 图${pages.findIndex((p) => p.id === page.id) + 1} ${done}/${total}…`,
              );
              patchPage(page.id, {
                statusText: `正在翻译 ${done}/${total}…`,
                elapsedMs: translationBase + performance.now() - translationStarted,
              });
            },
          );
          if (generation !== sessionGenRef.current) return;
          patchPage(page.id, { blocks: list, statusText: summarizeTranslateStatus(list), busy: false });
        } finally {
          if (generation === sessionGenRef.current && pagesRef.current.some(p => p.id === page.id)) {
            accountTranslation();
            patchPage(page.id, { elapsedMs: translationBase + performance.now() - translationStarted, busy: false });
          }
        }
        donePages += 1;
      }
      setStatus(`已重新翻译 ${donePages} 张图片`);
    } catch (e) {
      if (generation !== sessionGenRef.current) return;
      if (isAbortError(e)) {
        if (!drainingRef.current && !translationTasksRef.current.active) setStatus(null);
        return;
      }
      setError(toFriendlyError(e, "翻译失败，请稍后重试"));
      setStatus(null);
    } finally {
      if (generation === sessionGenRef.current && !drainingRef.current && !translationTasksRef.current.active) setBusy(false);
    }
  };

  const clearAll = useCallback(async () => {
    const hasContent =
      pages.length > 0 ||
      !!error ||
      !!status ||
      busy ||
      !!srcQuery ||
      !!dstQuery;
    if (!hasContent) return;
    if (!await confirmAction({
      title: "清除图片识别工程",
      description: "将清除全部图片、识别结果与译文。此操作不可撤销。",
      confirmLabel: "清除全部", tone: "danger",
    })) return;
    sessionGenRef.current += 1;
    translationTasksRef.current.cancelAll();
    recognitionTasksRef.current.cancelAll();
    if (scrollTimerRef.current !== null) window.clearTimeout(scrollTimerRef.current);
    pasteLockRef.current = 0;
    queueRef.current = [];
    drainingRef.current = false;
    void paddleOcrRef.current?.dispose();
    paddleOcrRef.current = null;
    void mangaOcrRef.current?.dispose();
    mangaOcrRef.current = null;
    if (inputRef.current) inputRef.current.value = "";
    for (const p of pagesRef.current) {
      URL.revokeObjectURL(p.imageUrl);
    }
    pagesRef.current = [];
    setPages([]);
    setSelectedPageId(null);
    setSelectedBlockId(null);
    setSelectedField(null);
    setBusy(false);
    setStatus(null);
    setError(null);
    setSrcQuery("");
    setDstQuery("");
    setCopiedId(null);
    setCtxMenu(null);
    setToast(null);
    onIncomingHandled?.();
  }, [busy, dstQuery, error, onIncomingHandled, pages.length, srcQuery, status]);

  const onCopy = async (
    id: string,
    text: string,
    e: { stopPropagation: () => void },
  ) => {
    e.stopPropagation();
    if (!await copyText(text)) {
      showToast("复制失败");
      return;
    }
    setCopiedId(id);
    window.setTimeout(() => setCopiedId((c) => (c === id ? null : c)), 1200);
  };

  const srcFiltered = useMemo(() => {
    const q = srcQuery.trim().toLowerCase();
    if (!q) return allBlocks;
    return allBlocks.filter((b) => b.text.toLowerCase().includes(q));
  }, [allBlocks, srcQuery]);

  const dstFiltered = useMemo(() => {
    const q = dstQuery.trim().toLowerCase();
    if (!q) return allBlocks;
    return allBlocks.filter(
      (b) =>
        b.translation.toLowerCase().includes(q) ||
        (b.status === "pending" && "正在翻译".includes(q)),
    );
  }, [allBlocks, dstQuery]);

  const blockIndex = useMemo(() => {
    const m = new Map<string, number>();
    allBlocks.forEach((b, i) => m.set(b.id, i + 1));
    return m;
  }, [allBlocks]);

  const pageIndex = useMemo(() => {
    const m = new Map<string, number>();
    pages.forEach((p, i) => m.set(p.id, i + 1));
    return m;
  }, [pages]);

  const rowClass = (b: OcrBlock, field: OcrSelectionField) => {
    const isBlock = b.id === selectedBlockId;
    const isPage =
      !selectedBlockId && !!selectedPageId && b.pageId === selectedPageId;
    if (isBlock) {
      return `ocr-pair-row active${selectedField === field ? " primary" : " paired"}`;
    }
    if (isPage) return "ocr-pair-row page-active";
    return "ocr-pair-row";
  };

  return (
    <div className="ocr-layout">

      {toast && (
        <div
          className={
            "settings-toast ocr-toast" + (toast.ok ? " is-ok" : " is-fail")
          }
          role="status"
        >
          {toast.message}
        </div>
      )}
      <div className="ocr-main">
        <div className="ocr-toolbar">
      {pages.length>0 && <button type="button" aria-label="下载当前图片的同名 PNG 译图" data-tooltip="下载当前图片的同名 PNG 译图" disabled={busy} onClick={()=>void downloadTranslatedImage()} style={{border:0,background:"transparent",color:"var(--accent)",alignSelf:"flex-end",cursor:"pointer"}}><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/></svg></button>}
          <button
            type="button"
            className="pdf-tool-btn"
            onClick={() => inputRef.current?.click()}
          >
            打开图片
          </button>
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              const list = e.target.files ? Array.from(e.target.files) : [];
              if (list.length) addImageFiles(list);
              e.target.value = "";
            }}
          />
          <button
            type="button"
            className="pdf-tool-btn"
            disabled={busy || !allBlocks.length}
            onClick={() => void onRetranslateAll()}
          >
            重新翻译全部
          </button>
          <button
            type="button"
            className="pdf-tool-btn"
            disabled={
              !pages.length &&
              !error &&
              !status &&
              !busy &&
              !srcQuery &&
              !dstQuery
            }
            data-tooltip="清除全部图片与识别/翻译结果" aria-label="清除全部图片与识别/翻译结果"
            onClick={() => clearAll()}
          >
            清除全部
          </button>
          <label className="ocr-toggle"><input type="checkbox" checked={autoTranslate} disabled={busy} onChange={event => {
            void Promise.resolve(onAutoTranslateChange?.(event.target.checked)).catch(cause => setError(toFriendlyError(cause)));
          }} />识别后自动翻译</label>
          <label className="ocr-toggle">
            <input
              type="checkbox"
              checked={showTranslation}
              onChange={(e) => setShowTranslation(e.target.checked)}
            />
            显示译文叠字
          </label>
          <div className="toolbar-language-pair" aria-label="图片翻译语言">
            <LangCombobox
              label="源语言"
              value={translateSource}
              onChange={(code) => onTranslateSourceChange?.(code)}
              onSaved={() => showToast("保存成功", true)}
              compact
            />
            <span className="toolbar-language-arrow" aria-hidden>
              →
            </span>
            <LangCombobox
              label="目标语言"
              value={translateTarget}
              onChange={(code) => onTranslateTargetChange?.(code)}
              onSaved={() => showToast("保存成功", true)}
              allowAuto={false}
              compact
            />
          </div>
          <OcrMetrics total count={totalSegments} milliseconds={totalElapsedMs} busy={busy}
            failed={!!error || allBlocks.some((block) => block.status === "error")}
            text={error ? "处理失败" : (status || (busy ? "处理中" : allBlocks.some((block) => block.status === "error") ? "部分翻译失败" : allBlocks.length && allBlocks.every((block) => block.status === "done") ? "翻译完成" : pages.length ? "识别完成" : "本次会话累计 · 清除后保留")).replace(/^识别 \d+ 段 · /, "")} />
          <span className="ocr-toolbar-engine" data-tooltip={engineBadge}>
            {engineBadge}
          </span>
          {ocrModeMenu}
        </div>

        <div
          className={
            "ocr-canvas-wrap" + (dragOver ? " is-dragover" : "")
          }
          ref={canvasWrapRef}
          tabIndex={0}
          onMouseDown={() => {
            canvasWrapRef.current?.focus();
          }}
          onPaste={handleCanvasPaste}
          onDragEnter={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setDragOver(true);
          }}
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setDragOver(true);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            if (e.currentTarget === e.target) setDragOver(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setDragOver(false);
            const files = filesFromDataTransfer(e.dataTransfer);
            if (files.length) addImageFiles(files);
            else {
              setError("拖入的内容不是图片");
              showToast("拖入的内容不是图片", false);
            }
          }}
        >
          {pages.length === 0 ? (
            <EmptyState className="ocr-empty" title="拖入图片，或按 Ctrl+V 粘贴并识别。"
              action={<>
                <button
                  type="button"
                  className="send-btn"
                  onClick={() => inputRef.current?.click()}
                >
                  选择图片
                </button>
                <button
                  type="button"
                  className="send-btn ocr-paste-btn"
                  onClick={() => void pasteFromClipboard()}
                >
                  从剪贴板粘贴图片
                </button>
              </>}
            />
          ) : (
            <div className="ocr-pages">
              {pages.map((page, index) => (
                <OcrPageCard
                  key={page.id}
                  page={page}
                  index={index}
                  selected={selectedPageId === page.id}
                  selectedBlockId={selectedBlockId}
                  selectedField={selectedField}
                  showTranslation={showTranslation}
                  onSelectPage={() => selectPage(page.id)}
                  onSelectBlock={selectBlock}
                  onRerun={() => rerunPage(page.id)}
                  onContextMenu={onPageContextMenu}
                />
              ))}
            </div>
          )}
          {error && <p className="boot-error ocr-error">{error}</p>}
        </div>
      </div>

      {pages.length > 0 && <>
      <div
        className="col-resizer col-resizer-panel ocr-side-resizer"
        data-tooltip="拖动调整原文栏宽度"
        onMouseDown={(e) => beginSideResize(e, "grow-left")}
      />
      <aside className="ocr-side" style={{ width: sideWidth }}>
        <div className="ocr-dual" ref={dualRef}>
          <div
            className="ocr-col"
            style={{ flex: `0 0 ${srcRatio * 100}%`, maxWidth: "75%" }}
          >
            <div className="ocr-col-head">
              <h3>原文</h3>
              <input
                className="ocr-col-search"
                placeholder="搜索原文…"
                value={srcQuery}
                onChange={(e) => setSrcQuery(e.target.value)}
              />
            </div>
            <div className="ocr-col-body" ref={srcListRef}>
              {srcFiltered.length === 0 ? (
                <p className="hint ocr-col-empty">暂无原文</p>
              ) : (
                srcFiltered.map((b) => (
                  <div
                    key={b.id}
                    data-row-id={b.id}
                    data-field="source"
                    className={rowClass(b, "source")}
                    onClick={() => selectBlock(b.id, "source")}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        selectBlock(b.id, "source");
                      }
                    }}
                    role="button"
                    tabIndex={0}
                  >
                    <span className="ocr-block-idx">
                      图{pageIndex.get(b.pageId) ?? "?"} #{blockIndex.get(b.id) ?? "?"}
                    </span>
                    <span className="ocr-block-text">
                      {highlightSearchNodes(b.text, srcQuery)}
                    </span>
                    <button
                      type="button"
                      className="ocr-copy-btn"
                      data-tooltip="复制原文" aria-label="复制原文"
                      onClick={(e) =>
                        void onCopy(`src-${b.id}`, b.text, e)
                      }
                    >
                      {copiedId === `src-${b.id}` ? "已复制" : "复制"}
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
          <div
            className="col-resizer-panel ocr-dual-resizer"
            data-tooltip="拖动调整原文/译文宽度"
            onMouseDown={beginDualResize}
          />
          <div className="ocr-col" style={{ flex: "1 1 0", minWidth: "25%" }}>
            <div className="ocr-col-head">
              <h3>译文</h3>
              <input
                className="ocr-col-search"
                placeholder="搜索译文…"
                value={dstQuery}
                onChange={(e) => setDstQuery(e.target.value)}
              />
            </div>
            <div className="ocr-col-body" ref={dstListRef}>
              {dstFiltered.length === 0 ? (
                <p className="hint ocr-col-empty">暂无译文</p>
              ) : (
                dstFiltered.map((b) => {
                  const display =
                    b.status === "pending"
                      ? "正在翻译…"
                      : b.translation || "（尚未翻译）";
                  const copyable =
                    b.status !== "pending" && !!b.translation.trim();
                  return (
                    <div
                      key={b.id}
                      data-row-id={b.id}
                      data-field="translation"
                      className={rowClass(b, "translation")}
                      onClick={() => selectBlock(b.id, "translation")}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          selectBlock(b.id, "translation");
                        }
                      }}
                      role="button"
                      tabIndex={0}
                    >
                      <span className="ocr-block-idx">
                        图{pageIndex.get(b.pageId) ?? "?"} #{blockIndex.get(b.id) ?? "?"}
                      </span>
                      <span
                        className={
                          b.status === "pending"
                            ? "ocr-block-text is-pending"
                            : b.status === "error"
                              ? "ocr-block-text is-error"
                              : "ocr-block-text"
                        }
                      >
                        {b.status === "pending"
                          ? display
                          : highlightSearchNodes(display, dstQuery)}
                      </span>
                      <button
                        type="button"
                        className="ocr-copy-btn"
                        data-tooltip="复制译文" aria-label="复制译文"
                        disabled={!copyable}
                        onClick={(e) =>
                          void onCopy(`dst-${b.id}`, b.translation, e)
                        }
                      >
                        {copiedId === `dst-${b.id}` ? "已复制" : "复制"}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </aside>
      </>}

      {ctxMenu &&
        createPortal(
          <ContextMenu
            className="pdf-ctx-menu ocr-ctx-menu"
            style={{ left: ctxMenu.x, top: ctxMenu.y }}

            onMouseDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
          >
            {ctxMenu.pageId && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const id = ctxMenu.pageId;
                  setCtxMenu(null);
                  if (id) removePage(id);
                }}
              >
                删除当前图片
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setCtxMenu(null);
                void pasteFromClipboard();
              }}
            >
              从剪贴板粘贴图片
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setCtxMenu(null);
                inputRef.current?.click();
              }}
            >
              打开图片
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={!pages.length && !error && !status && !busy}
              onClick={() => {
                setCtxMenu(null);
                clearAll();
              }}
            >
              清除全部
            </button>
          </ContextMenu>,
          document.body,
        )}
    </div>
  );
}
