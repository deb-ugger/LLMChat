import { useEffect, useRef } from "react";
import { useAppCommands } from "./appCommands";
import { fileStat } from "./localDocFile";
import { writeDownloadedFile } from "./outputFiles";
import { redactRuntimeMessage } from "./runtimeLog";

export type MediaArgs = Record<string, unknown>;
export type MediaTask = {
  signal: AbortSignal;
  report: (detail: string, completed?: number, total?: number) => void;
};
export type MediaOutput = { data: unknown; text?: string; png?: () => Promise<Uint8Array> };
type Handler = (args: MediaArgs, task: MediaTask) => Promise<MediaOutput>;

export function mediaPath(value: unknown, extensions: readonly string[]) {
  if (typeof value !== "string" || !/^(?:[a-z]:[\\/]|\/(?!\/))/i.test(value) ||
      /[\x00-\x1f:]/.test(value.replace(/^[a-z]:/i, "")) || /(?:^|[\\/])\.\.?(?:[\\/]|$)/.test(value) ||
      !extensions.some(ext => value.toLowerCase().endsWith("." + ext)))
    throw new Error("需要显式的本机绝对文件路径，扩展名为 " + extensions.join("、"));
  return value;
}

export function mediaChoice<T extends string>(value: unknown, choices: readonly T[], fallback: T) {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !choices.includes(value as T)) throw new Error("可选值为 " + choices.join("、"));
  return value as T;
}

export function mediaFlag(value: unknown, fallback = false) {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new Error("开关需要布尔值");
  return value;
}

export function mediaLanguage(value: unknown, fallback: string) {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || !/^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(value)) throw new Error("语言代码无效");
  return value;
}

const writing = new Set<string>();
const pathKey = (path: string) => path.replace(/[\\/]+/g, "/").toLowerCase();

async function exportOutput(args: MediaArgs, output: MediaOutput, source: string, label: string) {
  const path = mediaPath(args.path, ["json", ...(output.text != null ? ["txt"] : []), ...(output.png ? ["png"] : [])]);
  const key = pathKey(path);
  if (key === pathKey(source)) throw new Error("导出路径不能覆盖原文件");
  if (writing.has(key)) throw new Error("该路径正在写入");
  writing.add(key);
  try {
    const contents = key.endsWith(".png") ? await output.png!() :
      new TextEncoder().encode(key.endsWith(".json") ? JSON.stringify(output.data, null, 2) : output.text);
    if (!mediaFlag(args.overwrite)) {
      const existing = await fileStat(path).catch(error => {
        if (!/\bos error 2\b|\bENOENT\b/.test(String(error))) throw error;
      });
      if (existing) throw new Error("文件已存在，需要明确指定 overwrite=true");
    }
    await writeDownloadedFile(path, contents, label);
    return { path, bytes: contents.length };
  } finally { writing.delete(key); }
}

export function createMediaCommands(label: string, run: Handler) {
  let controller: AbortController | undefined;
  let output: MediaOutput | undefined;
  let source = "";
  let state = { taskId: "", state: "idle", detail: "", completed: 0, total: 0 };
  function check(args: MediaArgs) {
    if (args.taskId !== undefined && args.taskId !== state.taskId) throw new Error("任务编号与当前任务不符");
  }
  function ready(args: MediaArgs) {
    check(args);
    if (!output) throw new Error("当前没有已完成的结果");
    return output;
  }
  return {
    status(args: MediaArgs) { check(args); return { ...state }; },
    start(args: MediaArgs) {
      if (controller) throw new Error("已有任务运行中");
      const active = new AbortController();
      controller = active;
      source = typeof args.path === "string" ? args.path : "";
      output = undefined;
      state = { taskId: crypto.randomUUID(), state: "running", detail: "准备中", completed: 0, total: 1 };
      const report: MediaTask["report"] = (detail, completed = state.completed, total = state.total) => {
        if (controller === active && !active.signal.aborted) state = { ...state, detail: redactRuntimeMessage(detail), completed, total };
      };
      void Promise.resolve().then(async () => {
        active.signal.throwIfAborted();
        const result = await run(args, { signal: active.signal, report });
        active.signal.throwIfAborted();
        output = result;
        state = { ...state, state: "done", detail: "已完成", completed: state.total };
      }).catch(error => {
        const stopped = active.signal.aborted || error instanceof Error && error.name === "AbortError";
        state = { ...state, state: stopped ? "stopped" : "failed",
          detail: stopped ? "已中止" : redactRuntimeMessage(error instanceof Error ? error.message : String(error)) };
      }).finally(() => { controller = undefined; });
      return { accepted: true, taskId: state.taskId };
    },
    stop(args: MediaArgs) {
      check(args);
      if (!controller || state.state !== "running") return { accepted: false, state: state.state };
      state = { ...state, state: "stopping", detail: "正在中止" };
      controller.abort();
      return { accepted: true, taskId: state.taskId };
    },
    result(args: MediaArgs) {
      const data = ready(args).data;
      if (args.offset === undefined && args.limit === undefined) return data;
      const offset = Number(args.offset ?? 0), limit = Number(args.limit ?? 100000);
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500000)
        throw new Error("offset 应为非负整数，limit 范围为 1–500000");
      const json = JSON.stringify(data);
      return { offset, total: json.length, json: json.slice(offset, offset + limit) };
    },
    export(args: MediaArgs) { return exportOutput(args, ready(args), source, label); },
  };
}

export function useMediaCommands(module: string, label: string, run: Handler, describe: () => unknown,
  extra: Record<string, (args: MediaArgs) => unknown> = {}) {
  const handler = useRef(run);
  handler.current = run;
  const ref = useRef<ReturnType<typeof createMediaCommands> | null>(null);
  const commands = ref.current ??= createMediaCommands(label, (args, task) => handler.current(args, task));
  useEffect(() => () => { commands.stop({}); }, [commands]);
  useAppCommands(module, { ...commands, describe, ...extra });
}
