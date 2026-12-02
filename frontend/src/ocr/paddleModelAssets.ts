import { invoke, isTauri } from "@tauri-apps/api/core";
import { resolveResource } from "@tauri-apps/api/path";
import { API_BASE, api, type OcrMode } from "../api";
import { fileStat } from "../localDocFile";
import { waitForOcrJob } from "./runtime";

export type PaddleModelPair = { detName:string; detUrl:string; recName:string; recUrl:string };

async function nativeModelBlob(path:string, signal:AbortSignal) {
  const { size } = await waitForOcrJob(() => fileStat(path), signal);
  if (!size) throw new Error("OCR 模型文件为空：" + path);
  // Keep IPC responses bounded and assemble immutable parts without a second archive-sized JS buffer.
  const parts:Blob[] = [];
  const chunkSize = 16 * 1024 * 1024;
  for (let offset = 0; offset < size; offset += chunkSize) {
    const length = Math.min(chunkSize, size - offset);
    const bytes = await waitForOcrJob(() => invoke<ArrayBuffer>("read_file_bytes", { path, range:{ offset, length } }), signal);
    if (bytes.byteLength !== length) throw new Error("OCR 模型文件分块长度不符：" + path);
    parts.push(new Blob([bytes]));
  }
  return new Blob(parts, { type:"application/octet-stream" });
}

export async function withPaddleModelAssets<T>(mode:OcrMode, signal:AbortSignal,
  initialize:(models:PaddleModelPair) => Promise<T>):Promise<T> {
  const detName = mode === "fast" ? "PP-OCRv6_small_det" : "PP-OCRv6_medium_det";
  // Manga OCR replaces proposal text, so its Paddle stage uses the bundled recognizer.
  const recName = mode === "precise" ? "PP-OCRv6_medium_rec"
    : mode === "english" ? "en_PP-OCRv5_mobile_rec" : "PP-OCRv6_small_rec";
  const status = mode === "fast" ? undefined : await waitForOcrJob(() => api.ensureOcrMode(mode), signal);
  const urls:string[] = [];
  async function asset(name:string, bundled:boolean) {
    signal.throwIfAborted();
    // Vite serves bundled resources from public/ during development, including tauri dev.
    if (bundled && import.meta.env.DEV) return new URL("./ocr-model-data/" + name, document.baseURI).href;
    if (!isTauri()) return API_BASE.replace(/\/+$/, "") + "/api/ocr/model-data/" + name;
    const file = name + "_onnx_infer.tar";
    if (!bundled && !status?.cacheDir) throw new Error("后端未返回 OCR 模型缓存目录");
    const path = bundled ? await resolveResource("resources/web-assets/ocr/" + file) : status!.cacheDir + "/" + file;
    const blob = await nativeModelBlob(path, signal);
    signal.throwIfAborted();
    const url = URL.createObjectURL(blob);
    urls.push(url);
    return url;
  }
  try {
    const detUrl = await asset(detName, mode === "fast");
    const recUrl = await asset(recName, mode === "fast" || mode === "manga");
    signal.throwIfAborted();
    return await initialize({ detName, detUrl, recName, recUrl });
  } finally {
    urls.forEach(url => URL.revokeObjectURL(url));
  }
}
