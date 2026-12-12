import type { AppArgs } from "./appCommands";
import type { SpeechQueue } from "./speech/queue";
import type { speechNative } from "./speech/native";
import { validateSpeechRanges } from "./speech/transcription";
import type { TextProject } from "./transProject";

function required(value: unknown, name: string) {
  if (typeof value !== "string" || !value.trim()) throw new Error(name + " 不能为空");
  return value;
}

function localPath(value: unknown) {
  const path = required(value, "path");
  if (!/^(?:[a-z]:[\\/]|\/(?!\/))/i.test(path) || path.includes("\0")) throw new Error("请提供本机绝对路径");
  return path;
}

function integer(value: unknown, fallback: number, max = Number.MAX_SAFE_INTEGER) {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > max) throw new Error("分页参数超出范围");
  return value;
}

function language(value: unknown, name: string) {
  if (value === undefined) return undefined;
  const tag = required(value, name);
  if (!/^[a-z]{2,8}(?:[-_][a-z0-9]{1,8})*$/i.test(tag) || (name === "targetLang" && tag === "auto")) {
    throw new Error(name + " 需要有效的语言代码");
  }
  return tag;
}

export function chatCommands(call: (request: AppArgs) => Promise<unknown>, models: string[]) {
  const session = (args: AppArgs) => required(args.sessionId, "sessionId");
  return {
    describe: () => ({
      status: "不传参数查看工作区及模型，传 sessionId 查看运行、队列和待确认状态",
      list: "offset 从 0 开始，limit 默认 50，最大 200",
      workspace: "path，登记或读取已有本地目录及其会话",
      create: "可传 workspaceId，在指定工作区创建会话", rename: "sessionId、title",
      fork: "sessionId，可选 atSeq，默认从最近完成的轮次分叉",
      archive: "sessionId，归档空闲会话", unarchive: "sessionId，恢复已归档会话",
      pin: "sessionId，置顶", unpin: "sessionId，取消置顶",
      questions: "sessionId，读取 timed 提问，阻塞式交互请查看 status.pendingInput",
      answer: "sessionId、callId、answers，仅限 answerable 的普通待续问题，需明确逐项回答",
      "select-model": "sessionId、model，模型取自 status",
      send: "sessionId、text 或 attachments（本机绝对路径数组，单个不超过 50 MiB），可传固定 messageId 防止重复入队",
      cancel: "sessionId，停止当前回复", result: "sessionId、limit（默认 24，最大 100），向前翻页传 throughSeq 和 beforeSeq",
    }),
    status: (args: AppArgs) => args.sessionId === undefined ? { ready: true, models }
      : call({ action: "status", sessionId: session(args) }),
    list: ({ offset, limit }: AppArgs) => call({ action: "list", offset, limit }),
    workspace: (args: AppArgs) => call({ action: "workspace", path: localPath(args.path) }),
    create: (args: AppArgs) => call({ action: "create", workspaceId: args.workspaceId === undefined ? undefined : required(args.workspaceId, "workspaceId") }),
    fork: (args: AppArgs) => call({ action: "fork", sessionId: session(args), atSeq: args.atSeq }),
    archive: (args: AppArgs) => call({ action: "archive", sessionId: session(args) }),
    unarchive: (args: AppArgs) => call({ action: "unarchive", sessionId: session(args) }),
    pin: (args: AppArgs) => call({ action: "pin", sessionId: session(args) }),
    unpin: (args: AppArgs) => call({ action: "unpin", sessionId: session(args) }),
    questions: (args: AppArgs) => call({ action: "questions", sessionId: session(args) }),
    answer: (args: AppArgs) => {
      if (!Array.isArray(args.answers) || !args.answers.length) throw new Error("请提供每个问题的明确回答");
      return call({ action: "answer", sessionId: session(args), callId: required(args.callId, "callId"), answers: args.answers });
    },
    rename: (args: AppArgs) => call({ action: "rename", sessionId: session(args), title: required(args.title, "title") }),
    "select-model": (args: AppArgs) => call({ action: "select-model", sessionId: session(args), model: required(args.model, "model") }),
    send: (args: AppArgs) => {
      if (args.attachments !== undefined && !Array.isArray(args.attachments)) throw new Error("attachments 需要本地路径数组");
      const attachments = args.attachments?.map(localPath);
      const text = attachments?.length && args.text === undefined ? "" : required(args.text, "text");
      return call({ action: "send", sessionId: session(args), text, ...(attachments?.length ? { attachments } : {}),
        messageId: args.messageId === undefined ? crypto.randomUUID() : required(args.messageId, "messageId") });
    },
    cancel: (args: AppArgs) => call({ action: "cancel", sessionId: session(args) }),
    result: (args: AppArgs) => call({ action: "result", sessionId: session(args), beforeSeq: args.beforeSeq,
      throughSeq: args.throughSeq, limit: args.limit }),
  };
}

export function speechCommands(queue: SpeechQueue, preview: typeof speechNative.preview, environment: { toolsReady: boolean; error: string }) {
  const lookup = (id: unknown) => {
    const key = required(id, "id");
    const item = queue.snapshot().items.find(row => row.id === key);
    if (!item) throw new Error("未找到语音任务");
    return item;
  };
  const status = ({ id }: AppArgs) => {
    const state = queue.snapshot();
    return { toolsReady: environment.toolsReady, importing: state.importing, error: state.error || environment.error,
      items: (id === undefined ? state.items : [lookup(id)]).map(item => ({
        id: item.id, source: item.source, status: item.status, message: item.message, elapsedMs: item.elapsedMs,
        offset: item.offset, cueCount: item.cueCount, folder: item.folder, outputStem: item.outputStem,
        formats: item.options.formats, ranges: item.options.ranges, language: item.options.language,
        model: item.options.processing?.mode === "online" ? item.options.processing.model : item.options.model,
      })) };
  };
  const run = (id: unknown, resume: boolean) => {
    const item = lookup(id);
    if (!environment.toolsReady) throw new Error(environment.error || "音频解码组件尚未就绪");
    if (resume ? !["paused", "error"].includes(item.status) : item.status !== "ready") throw new Error("当前任务状态不支持此操作");
    queue.start(item.id);
    const state = lookup(id).status;
    if (state !== "queued" && state !== "running") throw new Error(queue.snapshot().error || "任务未进入队列");
    return { accepted: true, id, status: state };
  };
  return {
    describe: () => ({
      status: "可选 id，未指定时列出任务", import: "path 或 paths，使用本机音频绝对路径",
      ranges: "id、ranges（按秒排序的 start、end 数组，null 恢复整段）",
      start: "id，使用当前语音设置", pause: "id，在已写入片段后暂停", resume: "id，继续暂停或失败的任务",
      result: "id，可选 page（从 0 开始，每页 100 条）、query",
    }),
    status,
    import: async ({ path, paths }: AppArgs) => {
      const files = paths === undefined ? [path] : paths;
      if (!Array.isArray(files) || !files.length) throw new Error("请提供音频文件");
      const ids = await queue.add(files.map(localPath));
      if (!ids.length) throw new Error(queue.snapshot().error || "未导入任何音频");
      return { ids, error: queue.snapshot().error };
    },
    ranges: ({ id, ranges }: AppArgs) => {
      const item = lookup(id);
      if (item.folder || !["ready", "error"].includes(item.status)) throw new Error("只能在首次运行前调整识别范围");
      if (ranges !== null && !Array.isArray(ranges)) throw new Error("ranges 必须是数组或 null");
      const selection = ranges?.map(range => ({ start: range?.start, end: range?.end }));
      validateSpeechRanges(selection, item.source.duration);
      queue.setRanges(item.id, selection);
      return status({ id });
    },
    start: ({ id }: AppArgs) => run(id, false),
    pause: ({ id }: AppArgs) => {
      const item = lookup(id);
      if (!["running", "queued"].includes(item.status)) throw new Error("任务未在排队或运行");
      queue.pause(item.id);
      return { accepted: true, id };
    },
    resume: ({ id }: AppArgs) => run(id, true),
    result: async ({ id, page, query }: AppArgs) => {
      const item = lookup(id);
      if (!item.folder || item.status === "resetting" || item.status === "cancelling") throw new Error("当前任务没有可读取的结果目录");
      const index = integer(page, 0);
      const data = await preview(item.folder, index, query === undefined ? "" : required(query, "query"));
      return { id, folder: item.folder, outputStem: item.outputStem, page: index, ...data };
    },
  };
}

type TextPort = {
  project: () => TextProject | null;
  status: () => AppArgs;
  list: () => Promise<unknown>;
  busy: () => boolean;
  dirty: boolean;
  load: (source: { path: string; sourceLang?: string; targetLang?: string } | { folder: string } | { projectPath: string }) => Promise<unknown>;
  run: (review: boolean, selectedIds?: Set<string>) => void;
  pause: () => void;
  save: () => Promise<unknown>;
  export: (project: TextProject) => Promise<unknown>;
};

export function textCommands(port: TextPort) {
  const idle = () => { if (port.busy()) throw new Error("工程正在处理任务"); };
  const project = () => {
    const value = port.project();
    if (!value) throw new Error("请先导入原文或打开翻译工程");
    return value;
  };
  const load = (input: Parameters<TextPort["load"]>[0]) => {
    idle();
    if (port.dirty) throw new Error("当前工程有未保存修改，请先保存");
    return port.load(input);
  };
  const run = (args: AppArgs, review = false) => {
    idle();
    const current = project();
    const ids = args.ids;
    if (ids !== undefined && (!Array.isArray(ids) || !ids.length || !ids.every(id => typeof id === "string"))) {
      throw new Error("ids 必须是非空条目编号数组");
    }
    const selected = ids === undefined ? undefined : new Set<string>(ids);
    if (selected && current.entries.filter(row => selected.has(row.id)).length !== selected.size) throw new Error("工程内没有部分指定条目");
    port.run(review, selected);
    return { accepted: true, folder: current.folder };
  };
  return {
    describe: () => ({
      status: "查看当前工程、运行状态、统计和错误", list: "列出已保存工程",
      import: "path，可选 sourceLang、targetLang，默认采用文本翻译设置",
      open: "folder（来自 list）或工程文件 path", start: "可选 ids，翻译待处理条目",
      resume: "可选 ids，继续翻译未完成条目", review: "可选 ids，审校已有译文",
      pause: "暂停当前任务并保存工程", save: "保存当前工程", export: "将译文导出到文本设置的输出目录并返回路径",
      result: "offset 从 0 开始，limit 默认 100，最大 500",
    }),
    status: port.status, list: port.list,
    import: ({ path, sourceLang, targetLang }: AppArgs) => load({ path: localPath(path),
      sourceLang: language(sourceLang, "sourceLang"), targetLang: language(targetLang, "targetLang") }),
    open: ({ path, folder }: AppArgs) => load(folder === undefined ? { projectPath: localPath(path) } : { folder: required(folder, "folder") }),
    start: (args: AppArgs) => run(args), resume: (args: AppArgs) => run(args), review: (args: AppArgs) => run(args, true),
    pause: () => { project(); port.pause(); return { accepted: true }; },
    save: () => { idle(); project(); return port.save(); },
    export: () => { idle(); return port.export(project()); },
    result: ({ offset, limit }: AppArgs) => {
      const current = project(), from = integer(offset, 0), size = Math.max(1, integer(limit, 100, 500));
      return { folder: current.folder, total: current.entries.length, offset: from,
        entries: current.entries.slice(from, from + size).map(({ id, src, dst, status, error, warning }) => ({ id, src, dst, status, error, warning })) };
    },
  };
}
