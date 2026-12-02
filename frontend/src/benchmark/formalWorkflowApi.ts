import type { BenchmarkSnapshot } from "./benchmarkRunner";
import type { StepPerformance } from "../gameModelPerformance";
import type { FormalOperation, FormalTaskTarget } from "./formalWorkflowTargets";
import { redactRuntimeMessage } from "../runtimeLog";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const actions = ["start", "pause", "resume", "open"] as const;
const operations = ["capabilities", "status", ...actions, "results"] as const;
type Operation = typeof operations[number];
type Request = { version: 1; requestId: string; operation: Operation; scope?: string; target?: string; taskId?: string; offset?: number; limit?: number };
type Deps = {
  currentScope: () => string | undefined;
  targets: (scope: string) => readonly FormalTaskTarget[];
  snapshot: () => BenchmarkSnapshot;
  history: () => Promise<StepPerformance[]>;
};
type Reply = { version: 1; requestId: string; ok: true; data: unknown } | { version: 1; requestId?: string; ok: false; error: { code: string; message: string } };
class FormalError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
function error(code: string, message: string): never { throw new FormalError(code, message); }
const isAction = (operation: Operation): operation is FormalOperation => actions.some(value => value === operation);

export function isFormalWorkflowRequest(value: unknown) {
  return !!value && typeof value === "object" && typeof (value as { operation?: unknown }).operation === "string" &&
    (value as { operation: string }).operation.startsWith("formal-");
}

function parse(raw: unknown): Request {
  if (!isFormalWorkflowRequest(raw) || Array.isArray(raw)) error("INVALID_REQUEST", "请求须为正式流程 JSON 对象");
  const value = raw as Record<string, unknown>;
  const operation = (value.operation as string).slice("formal-".length) as Operation;
  if (value.version !== 1) error("UNSUPPORTED_VERSION", "只支持游戏任务协议版本 1");
  if (typeof value.requestId !== "string" || !uuid.test(value.requestId)) error("INVALID_REQUEST", "requestId 须为 UUID");
  if (!operations.includes(operation)) error("UNSUPPORTED_OPERATION", "不支持此正式流程操作");
  if (Object.keys(value).some(key => !["version","requestId","operation","scope","target","taskId","offset","limit"].includes(key))) {
    error("INVALID_REQUEST", "请求含未支持的字段");
  }
  if (value.offset !== undefined || value.limit !== undefined) {
    if (operation !== "results" || (value.offset !== undefined && (!Number.isSafeInteger(value.offset) || Number(value.offset) < 0)) ||
      (value.limit !== undefined && (!Number.isSafeInteger(value.limit) || Number(value.limit) < 1 || Number(value.limit) > 100)))
      error("INVALID_PAGE", "归档 offset 须为非负整数，limit 须为 1 至 100");
  }
  if (value.scope !== undefined && (typeof value.scope !== "string" || !value.scope.trim() || value.scope.length > 2048)) {
    error("INVALID_SCOPE", "scope 须为软件返回的工程标识");
  }
  if ((isAction(operation) || operation === "results") && typeof value.scope !== "string")
    error("SCOPE_REQUIRED", "请先查询状态，再提供当前工程的 scope");
  if (value.target !== undefined && (typeof value.target !== "string" || !/^[a-z][a-z0-9.-]{0,63}$/.test(value.target)))
    error("INVALID_TARGET", "target 须为软件返回的正式步骤标识");
  if (isAction(operation) && typeof value.target !== "string") error("TARGET_REQUIRED", "请指定正式流程步骤");
  if (value.taskId !== undefined && (typeof value.taskId !== "string" || !uuid.test(value.taskId)))
    error("INVALID_TASK_ID", "taskId 须为软件返回的正式运行标识");
  if (operation === "pause" && typeof value.taskId !== "string")
    error("TASK_ID_REQUIRED", "暂停须指定正在运行的 taskId");
  return { version: 1, requestId: value.requestId, operation, scope: value.scope,
    target: value.target, taskId: value.taskId, offset: value.offset, limit: value.limit } as Request;
}

function archivedRun(run: StepPerformance) {
  return { taskId: run.taskId, scope: run.scope, step: run.step, beginTime: run.beginTime, endedAt: run.endedAt,
    elapsedMs: run.elapsedMs, status: run.formalRun?.status ?? run.reason, completed: run.formalRun?.completed ?? run.itemsDone,
    total: run.formalRun?.total, failed: run.formalRun?.failed ?? run.failures,
    models: Object.values(run.models).map(({ model, requests, concurrency, tokens, generationTokens, generationMs, requestMs }) =>
      ({ model, requests, concurrency, tokens, generationTokens, generationMs, requestMs })) };
}

/** The desktop IPC owner is the only command dispatcher. All callbacks are the ones used by formal UI controls. */
export function createFormalWorkflowApi(deps: Deps) {
  const pending = new Map<string, { operation: FormalOperation; target: string; token: symbol }>();
  const receipts = new Map<string, { fingerprint: string; reply: Promise<Reply> }>();
  const lastErrors = new Map<string, { target: string; operation: FormalOperation; message: string }>();

  function requireScope(expected?: string) {
    const actual = deps.currentScope();
    if (!actual) error("NO_PROJECT", "请在软件内打开对应游戏工程");
    if (expected && expected !== actual) error("PROJECT_CHANGED", "当前游戏工程与请求不符");
    return actual;
  }

  function status(scope?: string) {
    const snapshot = deps.snapshot();
    const targets = scope ? deps.targets(scope) : [];
    const transition = scope ? pending.get(scope) : undefined;
    const testRunning = snapshot.jobs.some(job => job.status === "运行中");
    const testBusy = testRunning || snapshot.stopping || (snapshot.running && !snapshot.blockedTaskId && !snapshot.formalBusy);
    return { project: scope ? { scope } : null,
      formal: targets.map(target => ({ kind: "formal", target: target.id, label: target.label, state: target.state,
        taskId: target.taskId, progress: target.progress, actions: actions.filter(action => !!target[action] &&
          (!(action === "start" || action === "resume") || !testBusy && !transition && target.state !== "running")),
        pending: transition?.target === target.id ? transition.operation : undefined })),
      tests: scope ? snapshot.jobs.filter(job => job.requestScope === scope)
        .map(job => ({ kind: "test", id: job.id, label: job.label, step: job.step,
          target: ({ screen: "text.screen", translate: "text.translate", imageTranslate: "images.translate",
            filter: "images.filter", refine: "images.refine", recognize: "images.recognize", review: "images.review",
            render: "images.render", mosaicScreen: "mosaic.screen", mosaicRefine: "mosaic.refine",
            mosaicRedraw: "mosaic.redraw", jasna: null } as const)[job.step], status: job.status,
          progress: job.progress ? { current: job.progress.current, total: job.progress.total,
            percent: job.progress.percent, failed: job.progress.failed } : undefined })) : [],
      lastError: scope ? lastErrors.get(scope) : undefined,
      formalBusy: snapshot.formalBusy, testRunning };
  }

  async function execute(request: Request) {
    if (request.operation === "capabilities") return { version: 1, operations: operations.map(value => "formal-" + value),
      scope: "当前已打开的游戏翻译工程", controls: "随工程和步骤就绪状态而变；沿用软件中的确认对话框",
      results: "只读正式运行归档与性能计量" };
    if (request.operation === "status") return status(request.scope ? requireScope(request.scope) : deps.currentScope());
    const scope = requireScope(request.scope);
    const targets = deps.targets(scope);
    if (request.operation === "results") {
      const root = scope.replace(/:(?:unity|text)$/, "");
      const allowed = new Set(targets.flatMap(target => target.performanceScope ? [target.performanceScope] : []));
      const rows = (await deps.history()).filter(run => !run.benchmark && !!run.scope &&
        (allowed.has(run.scope) || run.scope === scope || run.scope.startsWith(root + ":")) &&
        (!request.taskId || request.taskId === run.taskId));
      requireScope(scope);
      if (request.taskId && !rows.length) error("RESULT_NOT_ARCHIVED", "当前工程没有这个正式运行的归档");
      const offset = request.offset ?? 0, limit = request.limit ?? 50;
      return { scope, total: rows.length, offset, runs: rows.slice(offset, offset + limit).map(archivedRun) };
    }
    const operation = request.operation;
    const snapshot = deps.snapshot();
    if ((operation === "start" || operation === "resume") && (snapshot.stopping || snapshot.jobs.some(job => job.status === "运行中") ||
      snapshot.running && !snapshot.blockedTaskId && !snapshot.formalBusy))
      error("TEST_RUNNING", "测试任务正在处理，请等待测试结束");
    const target = targets.find(target => target.id === request.target);
    if (!target) error("TARGET_NOT_AVAILABLE", "当前工程没有挂载此正式流程步骤");
    if (operation === "open") {
      if (!target.open) error("ACTION_UNAVAILABLE", "此目标不是工程工作区");
      await target.open();
      return { scope, target: target.id, operation, accepted: true };
    }
    if (request.taskId && request.taskId !== target!.taskId) error("TASK_CHANGED", "正式运行已切换，请刷新状态");
    if (pending.has(scope) && operation !== "pause")
      error("ACTION_PENDING", "已有正式流程操作在处理");
    if (operation === "pause" && target!.state !== "running")
      error("TASK_NOT_RUNNING", "正式步骤没有正在运行的任务");
    if (operation !== "pause" && target!.state === "running")
      error("TASK_ALREADY_RUNNING", "正式步骤正在运行");
    if (operation === "resume" && target!.state !== "paused" && target!.state !== "failed")
      error("TASK_NOT_RESUMABLE", "正式步骤没有可恢复的进度");
    const action = target![operation];
    if (!action) error("ACTION_UNAVAILABLE", "当前步骤条件不允许此操作，请检查工程状态");
    if (operation === "pause" && pending.get(scope)?.operation === "pause")
      error("ACTION_PENDING", "正在暂停正式任务");
    const token = Symbol();
    pending.set(scope, { operation, target: target!.id, token });
    lastErrors.delete(scope);
    const clear = () => {
      if (pending.get(scope)?.token === token) pending.delete(scope);
    };
    try {
      // Formal actions may remain pending while the regular page confirms or saves.
      const dispatched = action!();
      if (dispatched === false) error("ACTION_UNAVAILABLE", "正式流程拒绝了此操作");
      const recordFailure = (cause: unknown) => {
        if (pending.get(scope)?.token === token) {
          lastErrors.set(scope, { target: target!.id, operation, message: redactRuntimeMessage(String(cause)) });
        }
      };
      void Promise.resolve(dispatched).then(result => {
        if (result === false) recordFailure("正式流程未开始，配置保存或界面确认未完成");
      }, recordFailure).finally(() => setTimeout(clear, 0));
    } catch (cause) {
      clear();
      throw cause;
    }
    return { scope, target: target!.id, operation, accepted: true, taskId: request.taskId };
  }

  return async(raw: unknown): Promise<Reply> => {
    try {
      const request = parse(raw);
      const fingerprint = JSON.stringify(request);
      const prior = receipts.get(request.requestId);
      if (isAction(request.operation) && prior) {
        if (prior.fingerprint !== fingerprint) error("REQUEST_ID_CONFLICT", "同一 requestId 已用于另一正式操作");
        return prior.reply;
      }
      const reply = execute(request).then((data): Reply => ({ version: 1, requestId: request.requestId, ok: true, data }), (cause): Reply => ({
        version: 1, requestId: request.requestId, ok: false, error: { code: cause instanceof FormalError ? cause.code : "FORMAL_OPERATION_FAILED",
          message: redactRuntimeMessage(cause instanceof Error ? cause.message : String(cause)) },
      }));
      if (isAction(request.operation)) {
        receipts.set(request.requestId, { fingerprint, reply });
        if (receipts.size > 128) receipts.delete(receipts.keys().next().value!);
      }
      return reply;
    } catch (cause) {
      return { version: 1, ok: false, error: { code: cause instanceof FormalError ? cause.code : "FORMAL_OPERATION_FAILED",
        message: redactRuntimeMessage(cause instanceof Error ? cause.message : String(cause)) } };
    }
  };
}
