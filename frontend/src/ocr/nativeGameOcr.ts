import { invoke, Resource } from "@tauri-apps/api/core";
import type { PaddleOcrLine } from "./paddleOcr";
import { OcrRuntime } from "./runtime";

export class NativeGameOcr {
  readonly isGpu = false;
  private readonly runtime: OcrRuntime<Resource>;

  constructor(onDevice?: (message: string, fallback: boolean) => void) {
    this.runtime = new OcrRuntime(async () => {
      const session = new Resource(await invoke<number>("open_native_game_ocr"));
      onDevice?.("OCR：CPU · oar-ocr", false);
      return session;
    }, session => session.close());
  }

  prepare() { return this.runtime.run(async () => {}); }

  recognize(image: Blob, stage?: (message: string) => void) {
    return this.runtime.run(async (session, signal) => {
      stage?.("原生 CPU 正在识别图片");
      const bytes = await image.arrayBuffer();
      signal.throwIfAborted();
      const lines = await invoke<PaddleOcrLine[]>("recognize_native_game_image", bytes, {
        headers: { "llmchat-ocr-session": String(session.rid) },
      });
      return { lines };
    });
  }

  dispose() { return this.runtime.dispose(); }
}
