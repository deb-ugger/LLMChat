import { Channel, invoke } from "@tauri-apps/api/core";
import { sha256Hex } from "./fileFingerprint";
import { jasnaOperation, type JasnaConfig, type JasnaOptions } from "./jasna";
import { writeLocalFile } from "./localFileWrite";

type Box = [number, number, number, number];
type Job = { id: string; source: Blob | (() => Promise<Blob>); boxes: Box[] };
type Metadata = { error?: string; seconds?: number; cached?: boolean; timingScope?: "batch"; cacheKey?: string; detected?: Box[]; detectionOnly?: boolean };
type Item = { id: string; running?: boolean; result?: Metadata & { blob?: Blob } };

export async function runJasnaImageBatch(input: { config: JasnaConfig; options: JasnaOptions; jobs: Job[];
  seed: number; promptId: string; signal: AbortSignal; onItem: (event: Item) => void; progress: (message: string) => void;
  textBackground?: boolean }) {
  if (!input.config.executable || !input.config.python) throw new Error("请在 Jasna 配置窗口选择官方程序与 Python 程序");
  if (Number(input.options.cli?.["--sd15-variants"] ?? 1) !== 1) throw new Error("图片批量修复的变体数量须为 1");
  const root = (input.config.stateDirectory || input.config.outputDirectory.replace(/[/\\]$/, "") + "/.jasna-state").replace(/[/\\]$/, "");
  const jobs: { id: string; input: string; regions: { box: Box }[] }[] = [], staged = new Set<string>();
  const uploadId = crypto.randomUUID();
  let consumed = false;
  try {
    for (const [index, job] of input.jobs.entries()) {
      input.signal.throwIfAborted();
      input.progress(`正在准备 Jasna 批次 · ${index + 1}/${input.jobs.length} 张`);
      try {
        const source = typeof job.source === "function" ? await job.source() : job.source;
        const bytes = await source.arrayBuffer(), hash = await sha256Hex(bytes);
        input.signal.throwIfAborted();
        const path = root + "/scheme-uploads/" + uploadId + "-" + hash + ".bin";
        if (!staged.has(path)) {
          await writeLocalFile(path, new Uint8Array(bytes));
          staged.add(path);
        }
        jobs.push({ id: job.id, input: path, regions: job.boxes.map(box => ({ box })) });
      } catch (error) {
        input.signal.throwIfAborted();
        input.onItem({ id: job.id, result: { error: error instanceof Error ? error.message : String(error) } });
      }
    }
    input.signal.throwIfAborted();
    if (!jobs.length) return;
    const progress = new Channel<string>();
    progress.onmessage = message => {
      if (input.signal.aborted) return;
      if (!message.startsWith("JASNA_SCHEME_ITEM ")) { input.progress(message); return; }
      const event = JSON.parse(message.slice("JASNA_SCHEME_ITEM ".length)) as { id: string; running?: boolean; result?: Metadata & { image?: string } };
      const { image, ...metadata } = event.result ?? {};
      input.onItem({ id: event.id, running: event.running, result: event.result && { ...metadata,
        ...(image ? { blob: new Blob([Uint8Array.from(atob(image), value => value.charCodeAt(0))], { type: "image/png" }) } : {}),
      } });
    };
    const summary = await invoke<{ items: ({ id: string } & Metadata)[] }>("run_style_redraw", {
      directory: input.config.executable.replace(/[^/\\]+$/, ""), image: "", regions: [], steps: 1, mode: "scheme-test", progress,
      profile: { ...input.config, ...input.options, seed: input.seed,
        cli: { ...input.options.cli, "--sd15-seed": String(input.seed) }, jobs, promptId: input.promptId,
        engine: "jasna", operation: "scheme-image-batch", textBackground: input.textBackground },
    });
    consumed = true;
    input.signal.throwIfAborted();
    for (const { id, ...metadata } of summary.items) input.onItem({ id, result: metadata });
  } finally {
    if (!consumed && staged.size)
      await jasnaOperation(input.config, "discard-scheme-uploads", { uploadId }).catch(error => console.warn("清理 Jasna 批次暂存失败", error));
  }
}
