import { Channel, invoke } from "@tauri-apps/api/core";
import { workflowControls, workflowEdits } from "./comfyWorkflowFields";
import { loadStyleRedrawProfiles, styleRedrawDirectoryKey } from "./gameImagePlacement";
import { readFileBytes } from "./localDocFile";
import { mediaChoice, mediaPath, useMediaCommands, type MediaArgs, type MediaTask } from "./mediaCommands";

const extensions = ["png", "jpg", "jpeg", "webp", "bmp"];
const modes = ["program", "model", "workflow"] as const;
const profiles = ["2511", "turbo", "custom"] as const;
type QueueImage = { filename: string; subfolder: string; type: string };
type QueueEntry = { id: string; state: string; image?: QueueImage };
type Queue = { online: boolean; running?: QueueEntry[]; waiting?: QueueEntry[]; history?: QueueEntry[] };

function filePayload(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
    reader.onerror = () => reject(new Error("无法读取所选图片"));
    reader.readAsDataURL(file);
  });
}

export async function uploadWorkflowImage(directory: string, source: File | string, signal?: AbortSignal) {
  const name = typeof source === "string" ? source.split(/[\\/]/).at(-1)! : source.name;
  const file = typeof source === "string" ? new Blob([await readFileBytes(source)]) : source;
  const image = await filePayload(file);
  signal?.throwIfAborted();
  const uploaded = await invoke<{ name: string }>("run_style_redraw", {
    directory, image, steps: 1, regions: [], mode: "workflow-input", profile: { name }, progress: new Channel<string>(),
  });
  return uploaded.name;
}

async function readWorkflow(args: MediaArgs) {
  const path = args.workflow;
  if (typeof path !== "string" || !path.trim()) throw new Error("请指定 workflows 返回的工作流相对路径");
  const { workflow, revision } = await invoke<{ workflow: unknown; revision: string }>("read_redraw_workflow", { path });
  return { path, revision, controls: workflowControls(workflow) };
}

function delay(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const stop = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, 1500);
    signal.addEventListener("abort", stop, { once: true });
  });
}

async function waitForWorkflow(id: string, { signal, report }: MediaTask) {
  for (;;) {
    signal.throwIfAborted();
    const queue = await invoke<Queue>("read_redraw_queue");
    signal.throwIfAborted();
    if (!queue.online) throw new Error("ComfyUI 已离线，任务编号 " + id);
    const entry = queue.history?.find(item => item.id === id);
    if (entry) {
      if (entry.state === "interrupted") throw new DOMException("任务已中止", "AbortError");
      if (entry.state !== "done" || !entry.image) throw new Error("工作流失败或未输出图片，任务编号 " + id);
      return entry.image;
    }
    const running = queue.running?.some(item => item.id === id);
    if (!running && !queue.waiting?.some(item => item.id === id)) throw new Error("队列和近期历史中没有找到任务 " + id);
    report((running ? "正在重绘 · " : "正在排队 · ") + id);
    await delay(signal);
  }
}

async function workflowPng(image: QueueImage) {
  const bytes = await invoke<ArrayBuffer>("read_redraw_thumbnail", {
    filename: image.filename, subfolder: image.subfolder, kind: image.type, original: true,
  });
  const raw = new Uint8Array(bytes);
  if (raw[0] === 137 && raw[1] === 80 && raw[2] === 78 && raw[3] === 71) return raw;
  const canvas = document.createElement("canvas");
  const bitmap = await createImageBitmap(new Blob([bytes]));
  try {
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法读取重绘成品");
    ctx.drawImage(bitmap, 0, 0);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("无法生成 PNG");
    return new Uint8Array(await blob.arrayBuffer());
  } finally { bitmap.close(); canvas.width = canvas.height = 0; }
}

async function submitWorkflow(args: MediaArgs, directory: string, path: string, task: MediaTask) {
  const { controls, revision, path: workflow } = await readWorkflow(args);
  task.signal.throwIfAborted();
  const images = controls.filter(field => field.kind === "image");
  const input = args.imagePointer === undefined && images.length === 1 ? images[0] :
    images.find(field => field.pointer === args.imagePointer);
  if (!input) throw new Error("请从 controls 选择 imagePointer 指定输入图");
  const values = args.values ?? {};
  if (!values || typeof values !== "object" || Array.isArray(values)) throw new Error("values 需要参数路径和值");
  const changes: Record<string, string> = Object.create(null);
  for (const [pointer, value] of Object.entries(values)) {
    const field = controls.find(control => control.pointer === pointer);
    if (!field || field.kind === "image" || typeof field.value !== typeof value) throw new Error("无效的工作流参数或类型：" + pointer);
    if (field.kind === "output" && /[:\\/]|\.\./.test(String(value))) throw new Error("输出前缀不能包含路径");
    changes[pointer] = String(value);
  }
  workflowEdits(changes, controls);
  task.report("正在上传工作流原图");
  changes[input.pointer] = await uploadWorkflowImage(directory, path, task.signal);
  task.signal.throwIfAborted();
  const submitted = await invoke<{ prompt_id: string }>("submit_redraw_workflow", {
    path: workflow, revision, edits: workflowEdits(changes, controls),
  });
  const id = submitted.prompt_id;
  try {
    const image = await waitForWorkflow(id, task);
    const bytes = await workflowPng(image);
    return { data: { workflow, promptId: id, image }, png: async () => bytes };
  } catch (error) {
    if (task.signal.aborted) await invoke("cancel_mosaic_redraw", { promptId: id, comfyJobId: id, markerOnly: false });
    throw error;
  }
}

export async function runRedrawCommand(args: MediaArgs, task: MediaTask) {
  const path = mediaPath(args.path, extensions);
  const mode = mediaChoice(args.mode, modes, "program");
  const directory = args.directory ?? localStorage.getItem(styleRedrawDirectoryKey);
  if (typeof directory !== "string" || !directory.trim()) throw new Error("请指定 ComfyUI 便携版目录");
  if (mode === "workflow") return submitWorkflow(args, directory, path, task);
  const profile = mediaChoice(args.profile, profiles, "turbo");
  const steps = Number(args.steps ?? (profile === "turbo" ? 8 : 20));
  if (!Number.isInteger(steps) || steps < 1 || steps > 100 || (profile === "turbo" && mode === "model" && steps !== 8))
    throw new Error("步数范围为 1–100，Turbo 使用 8 步");
  const regions = args.regions ?? [args];
  if (!Array.isArray(regions) || !regions.length) throw new Error("请提供重绘区域");
  const selected = regions.map(region => {
    const { box, translation, writingMode } = region ?? {};
    if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isSafeInteger) ||
      box[0] < 0 || box[1] < 0 || box[0] >= box[2] || box[1] >= box[3] || typeof translation !== "string" || !translation.trim())
      throw new Error("每个区域都需要像素坐标 box 和目标译文 translation");
    return { box, translation, writingMode: mediaChoice(writingMode,
      ["auto", "horizontal", "horizontal-reverse", "vertical", "vertical-reverse"] as const, "auto") };
  });
  task.report("正在读取原图");
  const image = await filePayload(new Blob([await readFileBytes(path)]));
  task.signal.throwIfAborted();
  const progress = new Channel<string>();
  progress.onmessage = message => task.report(message);
  const promptId = crypto.randomUUID();
  let cancelling: Promise<unknown> | undefined;
  const cancel = () => {
    cancelling = invoke("cancel_mosaic_redraw", { promptId, comfyJobId: promptId, markerOnly: true })
      .catch(error => console.warn("重绘取消通知失败", error));
  };
  if (mode === "model") task.signal.addEventListener("abort", cancel, { once: true });
  try {
    const result = await invoke<{ image: string }>("run_style_redraw", {
      directory, mode, steps: mode === "program" ? 20 : steps, image, regions: selected, progress,
      profile: { ...loadStyleRedrawProfiles()[profile], kind: profile, promptId, requireAllRegions: true },
    });
    task.signal.throwIfAborted();
    const bytes = Uint8Array.from(atob(result.image), char => char.charCodeAt(0));
    return { data: { mode, profile, regions: selected, bytes: bytes.length }, png: async () => bytes };
  } finally {
    task.signal.removeEventListener("abort", cancel);
    await cancelling;
  }
}

export function useRedrawCommands() {
  useMediaCommands("redraw", "AI 风格重绘", runRedrawCommand, () => ({
    start: { path: "原图绝对路径", mode: modes, directory: "ComfyUI 便携版目录，默认沿用设置",
      regions: [{ box: [0, 0, 200, 60], translation: "译文", writingMode: "auto" }], profile: profiles,
      workflow: "workflows 返回的路径", imagePointer: "输入图字段", values: "controls 返回的指针和值" },
    export: { path: "绝对路径 .png 或 .json", overwrite: false },
  }), {
    workflows: () => invoke("list_redraw_workflows"),
    controls: async args => (await readWorkflow(args)).controls.map(({ pointer, label, kind, value }) =>
      ({ pointer, label, kind, type: typeof value })),
  });
}
