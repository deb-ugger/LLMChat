import type { AppArgs } from "./appCommands";
import { mediaChoice, mediaPath } from "./mediaCommands";
import { fileStat } from "./localDocFile";
import type { JasnaConfig, JasnaOptions } from "./jasna";
import { appendJasnaInputs, type JasnaItem } from "./jasnaSession";
import { redactRuntimeMessage } from "./runtimeLog";

export const jasnaExtensions = ["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff", "mp4", "mkv", "avi", "mov", "wmv", "flv", "webm"];
export type JasnaCommandRun = { id: string; environment: JasnaConfig; settings: JasnaOptions; items: JasnaItem[] };
type Ports = {
  config(): Promise<JasnaConfig>;
  options: JasnaOptions;
  items(): JasnaItem[];
  busy(): boolean;
  current(): { id?: string; stopping: boolean } | undefined;
  status: string;
  update(items: JasnaItem[]): void;
  validate(items: JasnaItem[]): JasnaOptions | undefined;
  run(request: JasnaCommandRun): void;
  stop(): Promise<void>;
};

function summary(item: JasnaItem) {
  return { id: item.id, input: item.input, state: item.state, seconds: item.seconds, output: item.output,
    outputs: item.outputs, unchanged: item.unchanged, error: item.error ? redactRuntimeMessage(item.error) : undefined };
}

function page(rows: JasnaItem[], args: AppArgs, results: boolean) {
  const offset = args.offset ?? 0, limit = args.limit ?? 50;
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0 ||
      typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1 || limit > 200)
    throw new Error("offset 须为非负整数，limit 范围为 1–200");
  const filtered = rows.filter(row => (!results || row.state !== "queued" && row.state !== "running") &&
    (args.id === undefined || args.id === row.id) && (args.state === undefined || args.state === row.state));
  return { offset, total: filtered.length, items: filtered.slice(offset, offset + limit).map(summary) };
}

export function jasnaCommands(ports: Ports) {
  function idle() {
    if (ports.busy() || ports.current()) throw new Error("Jasna 正在处理其他操作");
  }
  return {
    describe: () => ({
      import: { path: "单个文件绝对路径，或以 paths 数组批量导入", extensions: jasnaExtensions },
      start: { ids: "默认仅处理待办、失败和中止项。显式 ids 可重新处理已完成项",
        fileConflict: ["auto_rename", "skip", "overwrite"], outdatedProgress: ["skip", "start_over"] },
      queue: { offset: 0, limit: 50, maxLimit: 200, filters: ["id", "state"] },
      result: "已结束条目及其输出路径，支持与 queue 相同的筛选和分页",
    }),
    status: () => {
      const current = ports.current();
      const items = ports.items();
      const counts: Record<string, number> = {};
      for (const item of items) counts[item.state] = (counts[item.state] ?? 0) + 1;
      return { busy: !!current || ports.busy(), taskId: current?.id, stopping: !!current?.stopping,
        detail: redactRuntimeMessage(ports.status), total: items.length, counts };
    },
    config: async () => {
      const { executable, python, outputDirectory, stateDirectory } = await ports.config();
      const { steps, strength, seed, model, secondary, detectionMode, queryRefine, decoder, sameAsInput,
        fileConflict, outdatedProgress, cli } = ports.options;
      return { executable, python, outputDirectory, stateDirectory, options: {
        steps, strength, seed, model, secondary, detectionMode, queryRefine, decoder, sameAsInput,
        fileConflict, outdatedProgress, detector: cli?.["--detection-model"], device: cli?.["--device"],
      } };
    },
    queue: (args: AppArgs) => page(ports.items(), args, false),
    result: (args: AppArgs) => page(ports.items(), args, true),
    import: async (args: AppArgs) => {
      idle();
      const paths = args.paths ?? [args.path];
      if (!Array.isArray(paths) || !paths.length || paths.length > 500 || args.paths !== undefined && args.path !== undefined)
        throw new Error("请指定 path 或最多 500 个 paths");
      const inputs = [...new Set(paths.map(value => mediaPath(value, jasnaExtensions)))];
      for (const input of inputs) await fileStat(input);
      idle();
      const previous = ports.items();
      const next = appendJasnaInputs(previous, inputs.map(input => ({ input })));
      if (next !== previous) ports.update(next);
      const selected = new Set(inputs);
      return { added: next.length - previous.length, ids: next.filter(item => selected.has(item.input)).map(item => item.id) };
    },
    start: async (args: AppArgs) => {
      idle();
      const environment = await ports.config();
      idle();
      const ids = args.ids;
      if (ids !== undefined && (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== "string")))
        throw new Error("ids 必须为非空条目编号数组");
      const wanted = ids && new Set(ids);
      const targets = ports.items().filter(item => !item.kind && (wanted ? wanted.has(item.id) :
        item.state === "queued" || item.state === "failed" || item.state === "stopped"));
      if (wanted && wanted.size !== targets.length) throw new Error("队列中不存在指定的文件条目");
      if (!targets.length) throw new Error("没有待处理文件");
      const validated = ports.validate(targets);
      if (!validated) throw new Error("Jasna 参数未通过页面校验，请检查模型与处理参数");
      if (!environment.executable || !environment.python || !validated.sameAsInput && !environment.outputDirectory)
        throw new Error("请先配置官方程序、调度环境和输出目录");
      const settings: JasnaOptions = { ...validated, operation: "process", cli: { ...validated.cli },
        fileConflict: mediaChoice(args.fileConflict, ["auto_rename", "skip", "overwrite"] as const, "auto_rename"),
        outdatedProgress: mediaChoice(args.outdatedProgress, ["skip", "start_over"] as const, "skip") };
      delete settings.cli!["--post-export-action"];
      delete settings.cli!["--post-export-command"];
      const id = crypto.randomUUID();
      ports.run({ id, items: targets, settings, environment });
      return { accepted: true, taskId: id, ids: targets.map(item => item.id) };
    },
    stop: async (args: AppArgs) => {
      const current = ports.current();
      if (!current?.id || current.stopping) return { accepted: false };
      if (args.taskId !== undefined && args.taskId !== current.id) throw new Error("Jasna 任务已切换");
      await ports.stop();
      return { accepted: true, taskId: current.id };
    },
  };
}
