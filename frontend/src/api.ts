import { loadLlmRuntime, runModelRequest } from "./llmRuntime";
import { gameRequestTaskId, type ModelServiceTiming } from "./gameModelPerformance";
import { createLlmTranslationScheduler } from "./llmTranslationScheduler";
import { gameOutputBudget } from "./gameOutputBudget";
import type { GameLlamaParameters } from "./gameLlamaParameters";
import { toFriendlyError } from "./friendlyError";
import { ollamaRequestContext, resolveOllamaContext } from "./ollamaContext";
import { addDownload, updateDownload } from "./appDownloads";
import { OCR_MODE_LABELS } from "./ocr/modes";

export const API_BASE =
  import.meta.env.VITE_API_BASE ?? "http://127.0.0.1:17800";

export type ChatMessage = {
  role: string;
  content: string;
  image?: string;
};

export type ConversationSummary = {
  id: string;
  title: string;
  createTime?: string;
  messageCount?: number;
};

export type Conversation = ConversationSummary & {
  messages: ChatMessage[];
  messageOffset?: number;
  model?: string;
  statistics?: ChatStatistics;
};

export type ChatStatistics = {
  turns: number;
  steps?: number;
  modelTimeMs?: number;
  totalTokens?: number;
  usageSteps?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheInputTokens?: number;
  generationTokens?: number;
  generationMs?: number;
  requestOutputTokens?: number;
  outputRequestMs?: number;
  context?: { model: string; used: number; limit?: number; inputTokens?: number; outputTokens?: number };
};

export type ChatModelConnection = Pick<Settings, "model" | "apiUrl" | "apiKey">;

export type TranslateProvider =
  | "mymemory"
  | "google"
  | "bing"
  | "sogou"
  | "baidu"
  | "youdao"
  | "niutrans"
  | "llm"
  | "free";

export type Settings = {
  apiUrl: string;
  apiKey: string;
  model: string;
  messagePageSize: number;
  chatModelChoices?: string;
  port?: number;
  /** auto | direct | custom */
  proxyMode: "auto" | "direct" | "custom" | string;
  /** e.g. 127.0.0.1:7890 */
  httpProxy: string;
  translateProvider: TranslateProvider;
  translateSource: string;
  translateTarget: string;
  /** LLM model for literature when provider=llm; empty falls back to model */
  translateModel: string;
  /** Active literature prompt catalog entry id */
  translatePromptId: string;
  /** JSON: [{id,tag,prompt}] */
  translatePromptCatalog: string;
  /** Legacy prompt kind (migrated to translatePromptId) */
  translatePromptKind: string;
  /** Active literature LLM system prompt when provider=llm */
  translatePrompt: string;
  /** Max chars per translate request; 0 = use engine default */
  translateMaxLength: number;
  /** When over limit: auto split+join (only for length-limited engines) */
  translateAutoChunk: boolean;
  /** Replace literature source line breaks with spaces; false preserves code layout. */
  translateClearLineBreaks: boolean;
  /** LLM literature: prior translated segments as context; 0 = off */
  translateContextParagraphs: number;
  /** Literature LLM glossary JSON: [{src,dst,info?}] */
  translateGlossary: string;
  /** Legacy OCR language value retained for configuration compatibility. */
  ocrLang: string;
  /** fast | precise | english */
  ocrMode: "fast" | "precise" | "english" | string;
  /** Image-only OCR mode; additionally supports manga. */
  imageOcrMode: "fast" | "precise" | "english" | "manga" | string;
  /** After OCR, auto call translate */
  ocrAutoTranslate: boolean;
  ocrTranslateProvider: TranslateProvider;
  ocrTranslateSource: string;
  ocrTranslateTarget: string;
  /** LLM model for OCR when provider=llm; empty falls back to model */
  ocrTranslateModel: string;
  ocrTranslateMaxLength: number;
  ocrTranslateAutoChunk: boolean;
  /** Text-translate workbench */
  textTranslateSource: string;
  textTranslateTarget: string;
  textTranslateProvider: TranslateProvider;
  /** LLM model for text when provider=llm; empty falls back to model */
  textTranslateModel: string;
  /** Plain-text scenario system prompt */
  textTranslatePrompt: string;
  /** MTool / JSON string-table prompt */
  textPromptMtool: string;
  /** Subtitle translate without timeline retime */
  textPromptSubtitle: string;
  /** Subtitle translate after (or with) timeline retime */
  textPromptSubtitleRetime: string;
  /** JSON string: [{src,dst,info?}] */
  textGlossary: string;
  /** JSON string: [{src,dst}] */
  textPreReplace: string;
  textPostReplace: string;
  /** Empty = <dataDir>/text-projects */
  textProjectsDir: string;
  /** Resolved absolute path from backend */
  textProjectsDirResolved?: string;
  dataDir?: string;
  /**
   * JSON: per-engine credentials
   * {"baidu":{"appId":"...","secret":"..."},"niutrans":{"apiKey":"..."}}
   */
  translateEngineKeys: string;
};

export type TranslateResponse = {
  serviceTiming?: ModelServiceTiming;
  retryAfterMs?: number;
  ok: boolean;
  source: string;
  translation: string;
  provider: string;
  code?: string;
  error?:string;
  promptTokens?: number;
  completionTokens?: number;
  generationTokensPerSecond?: number;
  totalTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
};

export type UsageEvent = {
  id: string;
  ts: string;
  date: string;
  year: number;
  time: string;
  feature: string;
  ok: boolean;
  /** supplement = manually backfilled token usage, neither success nor failure. */
  requestType?: "supplement" | string;
  errorCode?: string;
  channel: string;
  engineId?: string;
  engineKind?: string;
  vendor?: string;
  model?: string;
  apiHost?: string;
  promptTokens?: number;
  completionTokens?: number;
  generationTokensPerSecond?: number;
  totalTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  sourceChars?: number;
  endpoint?: string;
  errorMessage?: string;
  /** Optional remark for success or failure (manual backfill, etc.). */
  note?: string;
  /** Estimated cost in requested currency (not persisted). */
  cost?: number;
  /** idle | peak from pricing rules (LLM); flat = engine / all-hours. */
  pricingBand?: "idle" | "peak" | "flat" | string;
  /** Present on database-aggregated chart buckets. */
  requests?: number;
  okCount?: number;
  failCount?: number;
  supplementCount?: number;
};

const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;

async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
): Promise<Response> {
  if (timeoutMs <= 0) return fetch(input, init);
  const controller = new AbortController();
  let timedOut = false;
  const relayAbort = () => controller.abort(init.signal?.reason);
  if (init.signal?.aborted) relayAbort();
  else init.signal?.addEventListener("abort", relayAbort, { once: true });
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (error) {
    if (timedOut) {
      const timeoutError = new Error(`请求超过 ${Math.round(timeoutMs / 1000)} 秒未完成`);
      (timeoutError as Error & { code?: string }).code = "REQUEST_TIMEOUT";
      throw timeoutError;
    }
    throw error;
  } finally {
    window.clearTimeout(timer);
    init.signal?.removeEventListener("abort", relayAbort);
  }
}

export type UsageSummaryItem = {
  key: string;
  requests: number;
  ok: number;
  fail: number;
  supplement: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  sourceChars: number;
  cost?: number;
};

export type PricingCurrency = "CNY" | "USD";

export type PricingRates = {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
};

export type PeakWindow = {
  from: string;
  to: string;
};

export type PricingSubRule = {
  id: string;
  peakWeekdays?: number[];
  band: "idle" | "peak";
  rates: PricingRates;
};

export type PricingRule = {
  id: string;
  vendor: string;
  model: string;
  from: string;
  to: string;
  /** Peak / default rates in the vendor's billing currency */
  rates: PricingRates;
  /** Idle-period rates when outside this rule's peakWindows */
  idleRates: PricingRates;
  /** Per-rule peak windows; empty = always peak */
  peakWindows: PeakWindow[];
  /** 1=Mon … 7=Sun; empty = every day */
  peakWeekdays?: number[];
  subRules?: PricingSubRule[];
  /** Per date-interval lock */
  locked?: boolean;
};

/** @deprecated Migrated into per-rule peakWindows */
export type PricingDayParts = {
  idleFrom: string;
  idleTo: string;
};

export type PricingTable = {
  ok?: boolean;
  displayCurrency: PricingCurrency;
  vendorCurrencies: Record<string, PricingCurrency>;
  lockedModels: string[];
  dayParts?: PricingDayParts;
  rules: PricingRule[];
};

export type TranslateOptions = {
  /** Client-side: structured protocol requests bypass envelope batching. */
  llmBatch?: boolean;
  llmConcurrency?:number;
  performanceScope?: string;
  performanceStep?: string;
  source?: string;
  target?: string;
  provider?: TranslateProvider | string;
  maxLength?: number;
  autoChunk?: boolean;
  /** The Unity engine pool handles fallback and provider concurrency itself. */
  autoFallback?: boolean;
  localModel?: boolean;
  gameRole?: string;
  llamaCpp?: boolean;
  llamaParameters?: GameLlamaParameters;
  ollamaReasoningOff?: boolean;
  ollamaNative?: boolean;
  /** LLM overrides for connection test / per-request */
  apiUrl?: string;
  apiKey?: string;
  model?: string;
  /** Vendor hint for usage stats */
  vendor?: string;
  /** Custom system prompt (LLM) */
  prompt?: string;
  /** Glossary JSON string or array (LLM) */
  glossary?: string | { src: string; dst: string; info?: string }[];
  /** Prior translated segments for LLM context (literature) */
  context?: { source: string; translation: string }[];
  /** Usage stats feature tag */
  feature?:
    | "chat"
    | "literature"
    | "ocr"
    | "text"
    | "unity"
    | "settings_test"
    | "vendor_models"
    | string;
};

async function request<T>(
  path: string,
  init?: RequestInit,
  timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
): Promise<T> {
  let res: Response;
  try {
    res = await fetchWithTimeout(`${API_BASE}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
    }, timeoutMs);
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    if (e instanceof Error && (e as Error & { code?: string }).code === "REQUEST_TIMEOUT") {
      throw e;
    }
    const err = new Error(
      toFriendlyError(e, "网络异常或连接超时，请检查网络后重试"),
    ) as Error & { code?: string };
    err.code = "NETWORK_TIMEOUT";
    throw err;
  }
  const text = await res.text().catch(() => "");
  let data: unknown = {};
  let rawText: string | undefined;
  try {
    data = JSON.parse(text);
  } catch {
    if (!res.ok && text.trim()) rawText = text.slice(0, 2_000);
  }
  if (!res.ok) {
    const failure = data as { error?: string; code?: string } | null;
    const raw = failure?.error ?? rawText ?? `HTTP ${res.status}`;
    const err = new Error(toFriendlyError(raw)) as Error & {
      status?: number; code?: string; response?: unknown;
    };
    err.status = res.status;
    err.code = failure?.code;
    err.response = data;
    throw err;
  }
  return data as T;
}

type UnityInstallStatus =
  | { state: "running" | "stopping"; detail: string }
  | { state: "done"; result: { ok: boolean; error?: string; code?: string; steps: string[]; configPath?: string; installMethod: string; version: string } };

export type OcrMode = "fast" | "precise" | "english" | "manga" | "native";

export type OcrModelModeStatus = {
  id: OcrMode;
  label: string;
  builtIn: boolean;
  installed: boolean;
  /** Whether this mode's prerequisite detection model is available locally. */
  prerequisiteInstalled: boolean;
  /** Whether this mode's text recognition model is available locally. */
  recognitionInstalled: boolean;
  downloadBytes: number;
  /** Total model files used by this mode (shared files included). */
  sizeBytes: number;
  /** Bytes from this mode's required files currently present in cache. */
  cachedBytes: number;
  /** Full size of this mode's prerequisite detection model. */
  prerequisiteSizeBytes: number;
  /** Full size of this mode's text recognition model. */
  recognitionSizeBytes: number;
};

export type OcrModelDownloadProgress = {
  active: boolean;
  mode: OcrMode | "";
  model: string;
  downloadedBytes: number;
  totalBytes: number;
};

export type OcrModelStatus = {
  ok: boolean;
  cacheDir: string;
  cachedBytes: number;
  modes: OcrModelModeStatus[];
  download: OcrModelDownloadProgress;
};
export type TextProjectListItem = {
  folder: string;
  name: string;
  path: string;
  folderPath: string;
  updatedAt?: string;
};

export type TextProjectSaveResult = {
  epubPath?: string;
  ok: boolean;
  folder: string;
  folderPath: string;
  path: string;
  root: string;
};

export type UnityGameInfo = {
  isUnity: boolean;
  isIl2Cpp: boolean;
  hasAutoTranslator: boolean;
  hasBepInEx: boolean;
  gameDir: string;
  gameExe: string;
  runtime: string;
  installMethod: string;
  arch?: string;
  plugins?: string[];
  autoTranslatorVersion?: string;
  loaderName?: string;
  loaderVersion?: string;
};

export type UnityIniKey = {
  key: string;
  value: string;
  comment?: string;
};

export type UnityIniSection = {
  name: string;
  keys: UnityIniKey[];
};

export type UnitySelfCheckCheck = {
  id: string;
  level: string;
  title: string;
  detail: string;
};

export type UnitySelfCheckResult = {
  ok: boolean;
  error?: string;
  verdict?: string;
  verdictLabel?: string;
  summary?: string;
  gameArch?: string;
  loaderArch?: string;
  runtime?: string;
  checks?: UnitySelfCheckCheck[];
  suggestions?: string[];
  hasLog?: boolean;
  logPath?: string;
  logSnippet?: string;
  /** Legacy backend shape (issues/notes) when rich fields absent */
  issues?: string[];
  notes?: string[];
};

export type StorageEntry = {
  id: string;
  label: string;
  path: string;
  description: string;
  bytes: number;
  exists: boolean;
};
export type StorageStatus = {
  ok: boolean;
  entries: StorageEntry[];
  cleanupOptions: { id: string; label: string; bytes: number; paths: string[]; destructive: boolean }[];
  pending: Record<string, string> | null;
  cleanup: string[];
  error: string;
  locator: string;
  programDir: string;
  retained: { id: string; path: string }[];
};

async function rawTranslate(text:string,init?:RequestInit,opts?:TranslateOptions):Promise<TranslateResponse>{
    const {llmBatch:_batch,llmConcurrency:_limit,performanceScope:_scope,performanceStep:_step,gameRole,...rest}=opts||{};
    const ollama = rest.provider === "llm" && !rest.llamaCpp ? ollamaRequestContext(rest.apiUrl, rest.model) : {};
    const output = gameOutputBudget(gameRole, loadLlmRuntime().maxOutputTokens, rest.llamaParameters);
    const serverOptions = { ...rest, ...ollama, performanceTaskId: gameRequestTaskId(opts),
      ...(ollama.ollamaNative || rest.llamaCpp ? { localModel: true } : {}), maxOutputTokens: output.limit };
    const signal = init?.signal;
    signal?.throwIfAborted();
    const taskId = crypto.randomUUID();
    const queued = opts?.feature === "text";
    let cancellationSent = false;
    const cancel = () => {
      if (cancellationSent) return;
      cancellationSent = true;
      void request(queued ? `/api/text-requests?taskId=${encodeURIComponent(taskId)}` : "/api/translate/cancel", {
        method: queued ? "DELETE" : "POST",
        ...(queued ? {} : { body: JSON.stringify({ taskId }) }),
      }, 5000).catch(() => {});
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      if (queued) {
        await request("/api/text-requests", { ...init, method: "POST", body: JSON.stringify({ text, ...serverOptions, taskId }) });
        for (;;) {
          signal?.throwIfAborted();
          const state = await request<{ done: boolean; response?: { status: number; body: TranslateResponse & { error?: string } } }>(`/api/text-requests?taskId=${encodeURIComponent(taskId)}`, init);
          if (state.done && state.response) {
            if (state.response.status >= 400) throw Object.assign(new Error(state.response.body.error || "文本翻译失败"),{status:state.response.status,code:state.response.body.code,response:state.response.body});
            return state.response.body;
          }
        }
      }
      return await request<TranslateResponse>("/api/translate", {
        ...init,
        method: "POST",
        body: JSON.stringify({ text, ...serverOptions, taskId }),
      }, DEFAULT_REQUEST_TIMEOUT_MS + 10_000); // Allow the backend's 120 s deadline to report its HTTP phase.
    } catch (error) {
      // Includes timeout and a disconnected client: no orphaned backend task.
      cancel();
      throw error;
    } finally {
      signal?.removeEventListener("abort", cancel);
      if (queued) cancel();
    }
}
const scheduledTranslate=createLlmTranslationScheduler((text, init, options) => options?.provider === "llm" ? runModelRequest(options, init?.signal, signal => rawTranslate(text, { ...init, signal }, options)) : rawTranslate(text, init, options));

const getOcrModelStatus = () => request<OcrModelStatus>("/api/ocr/models");
const ocrDownloads = new Map<OcrMode, Promise<OcrModelStatus>>();

async function prepareOcrMode(mode: OcrMode) {
  const ensure = () => request<OcrModelStatus>(`/api/ocr/models/${encodeURIComponent(mode)}`, { method: "POST" }, 15 * 60_000);
  if (mode === "fast") return ensure();
  const initial = await getOcrModelStatus().catch(() => null);
  if (initial?.modes.some(item => item.id === mode && item.installed)) return ensure();

  const id = addDownload({ name: `OCR · ${OCR_MODE_LABELS[mode]}`, source: "识别模型", status: "running" });
  let pending = true;
  let timer: ReturnType<typeof setTimeout>;
  const poll = async () => {
    const status = await getOcrModelStatus().catch(() => null);
    if (!pending) return;
    const progress = status?.download;
    if (progress?.active && progress.mode === mode) {
      const percent = progress.totalBytes ? Math.round(100 * progress.downloadedBytes / progress.totalBytes) : undefined;
      updateDownload(id, {
        detail: percent === undefined ? progress.model : `${progress.model || "模型文件"} · ${percent}%`,
        progress: progress.totalBytes ? { value: progress.downloadedBytes, max: progress.totalBytes } : undefined,
      });
    }
    timer = setTimeout(poll, 500);
  };
  timer = setTimeout(poll, 500);
  try {
    const result = await ensure();
    updateDownload(id, { status: "completed", detail: undefined });
    return result;
  } catch (error) {
    updateDownload(id, { status: "failed", detail: undefined, error: toFriendlyError(error, "OCR 模型下载失败") });
    throw error;
  } finally {
    pending = false;
    clearTimeout(timer);
  }
}

function ensureOcrMode(mode: OcrMode) {
  const existing = ocrDownloads.get(mode);
  if (existing) return existing;
  const run = prepareOcrMode(mode).finally(() => ocrDownloads.delete(mode));
  ocrDownloads.set(mode, run);
  return run;
}

export const api = {
  getStorage: (includeSizes = true) => request<StorageStatus>(`/api/storage${includeSizes ? "" : "?sizes=0"}`, undefined, 120_000),
  saveStoragePaths: (paths: Record<string, string>, includeSizes = true) => request<StorageStatus>(`/api/storage/paths${includeSizes ? "" : "?sizes=0"}`, {
    method: "PUT", body: JSON.stringify({ paths }),
  }, 120_000),
  scheduleStorageCleanup: (ids: string[]) => request<StorageStatus>("/api/storage/cleanup", {
    method: "PUT", body: JSON.stringify({ ids }),
  }, 120_000),
  health: () => request<{ ok: boolean }>("/api/health"),
  getOcrModelStatus,
  ensureOcrMode,
  removeOcrMode: (mode: Exclude<OcrMode, "fast">) =>
    request<OcrModelStatus>(`/api/ocr/models/${encodeURIComponent(mode)}`, {
      method: "DELETE",
    }),
  getSettings: () => request<Settings>("/api/settings"),
  listOllamaModels: (directory = "", apiUrl = "") => request<string[]>("/api/llm/ollama/models?directory=" + encodeURIComponent(directory) + "&apiUrl=" + encodeURIComponent(apiUrl)),
  ollamaDirectories: (directory = "") => request<{ directories: string[]; valid?: boolean; error?: string }>("/api/llm/ollama/directories?directory=" + encodeURIComponent(directory)),
  testOllamaModel: async (apiUrl: string, model: string, signal: AbortSignal) => {
    signal.throwIfAborted();
    const taskId = crypto.randomUUID();
    let cancellationSent = false;
    const cancel = () => { if (cancellationSent) return; cancellationSent = true; void request("/api/translate/cancel", { method: "POST", body: JSON.stringify({ taskId }) }, 5000).catch(() => {}); };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      return await request<{ok: boolean; content: string}>("/api/llm/ollama/test", {
        method: "POST", signal, body: JSON.stringify({ apiUrl, model, taskId, ollamaContextLength: resolveOllamaContext(model) }),
      }, 310000);
    }
    catch (error) { cancel(); throw error; }
    finally { signal.removeEventListener("abort", cancel); }
  },
  saveSettings: (settings: Settings) =>
    request<{
      ok: boolean;
      textProjectsDirResolved?: string;
      dataDir?: string;
    }>("/api/settings", {
      method: "PUT",
      body: JSON.stringify(settings),
    }),

  getVendorModels: () =>
    request<{
      ok: boolean;
      vendors: Record<string, { model: string; label: string }[]>;
    }>("/api/llm/vendor-models"),

  putVendorModels: (
    vendor: string,
    models: { model: string; label: string; source?: "api" | "manual" }[],
  ) =>
    request<{
      ok: boolean;
      vendor: string;
      models: { model: string; label: string; source?: "api" | "manual" }[];
      count: number;
    }>(`/api/llm/vendor-models/${encodeURIComponent(vendor)}`, {
      method: "PUT",
      body: JSON.stringify({ models }),
    }),

  refreshVendorModels: (
    vendor: string,
    body: {
      apiUrl: string;
      apiKey: string;
      proxyMode?: string;
      httpProxy?: string;
    },
  ) =>
    request<{
      ok: boolean;
      vendor: string;
      models: { model: string; label: string; source?: "api" | "manual" }[];
      count: number;
      modelsUrl?: string;
      error?: string;
      hint?: string;
    }>(`/api/llm/vendor-models/${encodeURIComponent(vendor)}/refresh`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  listTextProjects: () =>
    request<{ ok: boolean; root: string; items: TextProjectListItem[] }>(
      "/api/text-projects",
    ),
  loadTextProject: (opts: { folder?: string; path?: string }) => {
    const q = opts.folder
      ? `folder=${encodeURIComponent(opts.folder)}`
      : `path=${encodeURIComponent(opts.path || "")}`;
    return request<{
      ok: boolean;
      project: unknown;
      folder: string;
      folderPath: string;
      path: string;
    }>(`/api/text-projects/load?${q}`);
  },
  saveTextProject: (body: {
    project: unknown;
    folder?: string;
    overwrite?: boolean;
    sourceFileName?: string;
    sourceContent?: string;
  }) =>
    request<TextProjectSaveResult>("/api/text-projects/save", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  writeTextProjectFile: (body: {
    folder: string;
    fileName: string;
    content: string;
  }) =>
    request<{ ok: boolean; path: string; folderPath: string }>(
      "/api/text-projects/write-file",
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    ),
  revealPath: (path: string) =>
    request<{ ok: boolean }>("/api/reveal-path", {
      method: "POST",
      body: JSON.stringify({ path }),
    }),
  openPath: (path: string) =>
    request<{ ok: boolean }>("/api/open-path", {
      method: "POST",
      body: JSON.stringify({ path }),
    }),
  exportFileToPath: (body: { path: string; content: string }) =>
    request<{ ok: boolean; path: string }>("/api/export-file", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  listConversations: () =>
    request<{ items: ConversationSummary[]; currentId: string }>(
      "/api/conversations",
    ),
  createConversation: () =>
    request<Conversation>("/api/conversations", { method: "POST" }),
  getConversation: (id: string, limit = 30, before?: number) =>
    request<Conversation>(`/api/conversations/${id}?limit=${limit}${before === undefined ? "" : `&before=${before}`}`),
  deleteConversation: (id: string) =>
    request<{ ok: boolean; current: Conversation }>(
      `/api/conversations/${id}`,
      { method: "DELETE" },
    ),
  renameConversation: (id: string, title: string) =>
    request<Conversation>(`/api/conversations/${id}`, {
      method: "PUT",
      body: JSON.stringify({ title }),
    }),
  setConversationModel: (id: string, model: string) =>
    request<{ model: string }>(`/api/conversations/${encodeURIComponent(id)}/model`, {
      method: "PUT",
      body: JSON.stringify({ model }),
    }),
  chat: (conversationId: string, content: string, modelOverride: ChatModelConnection,
    attachment?: { image?: string; acceptsImages: boolean }) =>
    request<{
      ok: boolean;
      reply: string;
      conversation: Conversation;
    }>("/api/chat", {
      method: "POST",
      body: JSON.stringify({ conversationId, content, modelOverride, ...attachment, ollamaApiUrl: modelOverride.apiUrl,
        ...ollamaRequestContext(modelOverride.apiUrl, modelOverride.model) }),
    }),
  translate: scheduledTranslate,
  beginTextRun: (runId: string, folder: string, project: unknown) => request("/api/text-projects/run", { method: "POST", body: JSON.stringify({ runId, folder, project }) }),
  checkpointTextRun: (runId: string, updates: unknown[], tokens: unknown, elapsedMs: number) => request("/api/text-projects/checkpoint", { method: "POST", body: JSON.stringify({ runId, updates, tokens, elapsedMs }) }),
  finishTextRun: (runId: string) => request(`/api/text-projects/run?runId=${encodeURIComponent(runId)}`, { method: "DELETE" }),
  usageEvents: (params?: {
    from?: string;
    to?: string;
    feature?: string;
    ok?: "ok" | "fail" | "supplement" | "";
    currency?: PricingCurrency;
    band?: "idle" | "peak" | "flat" | "";
  }) => {
    const q = new URLSearchParams();
    if (params?.from) q.set("from", params.from);
    if (params?.to) q.set("to", params.to);
    if (params?.feature) q.set("feature", params.feature);
    if (params?.ok) q.set("ok", params.ok);
    if (params?.currency) q.set("currency", params.currency);
    if (params?.band) q.set("band", params.band);
    const qs = q.toString();
    return request<{
      ok: boolean;
      currency?: PricingCurrency;
      items: UsageEvent[];
    }>(`/api/usage/events${qs ? `?${qs}` : ""}`);
  },
  usageSummary: (params?: {
    from?: string;
    to?: string;
    feature?: string;
    groupBy?: "feature" | "engine" | "llm" | "day" | "band";
    ok?: "ok" | "fail" | "supplement" | "";
    currency?: PricingCurrency;
    band?: "idle" | "peak" | "flat" | "";
  }) => {
    const q = new URLSearchParams();
    if (params?.from) q.set("from", params.from);
    if (params?.to) q.set("to", params.to);
    if (params?.feature) q.set("feature", params.feature);
    if (params?.groupBy) q.set("groupBy", params.groupBy);
    if (params?.ok) q.set("ok", params.ok);
    if (params?.currency) q.set("currency", params.currency);
    if (params?.band) q.set("band", params.band);
    const qs = q.toString();
    return request<{
      ok: boolean;
      groupBy: string;
      currency?: PricingCurrency;
      totalEvents: number;
      items: UsageSummaryItem[];
    }>(`/api/usage/summary${qs ? `?${qs}` : ""}`);
  },
  usageReport: (params: {
    from: string;
    to: string;
    feature?: string;
    groupBy?: "feature" | "engine" | "llm" | "day" | "band";
    ok?: "ok" | "fail" | "supplement" | "";
    currency?: PricingCurrency;
    band?: "idle" | "peak" | "flat" | "";
    page?: number;
    pageSize?: number;
    detailsOnly?: boolean;
    chartInterval?: "hour";
  }, init?: RequestInit) => {
    const q = new URLSearchParams();
    if (params.detailsOnly) q.set("detailsOnly", "1");
    if (params.chartInterval) q.set("chartInterval", params.chartInterval);
    q.set("from", params.from);
    q.set("to", params.to);
    if (params.feature) q.set("feature", params.feature);
    if (params.groupBy) q.set("groupBy", params.groupBy);
    if (params.ok) q.set("ok", params.ok);
    if (params.currency) q.set("currency", params.currency);
    if (params.band) q.set("band", params.band);
    if (params.page) q.set("page", String(params.page));
    if (params.pageSize) q.set("pageSize", String(params.pageSize));
    return request<{
      ok: boolean;
      groupBy: string;
      currency?: PricingCurrency;
      summary: UsageSummaryItem[];
      chart: UsageEvent[];
      events: UsageEvent[];
      pagination: {
        page: number;
        pageSize: number;
        total: number;
        pages: number;
      };
    }>(`/api/usage/report?${q.toString()}`, init);
  },
  clearUsage: () =>
    request<{ ok: boolean }>("/api/usage", { method: "DELETE" }),
  getPricing: () => request<PricingTable>("/api/pricing"),
  putPricing: (body: {
    displayCurrency: PricingCurrency;
    vendorCurrencies: Record<string, PricingCurrency>;
    lockedModels: string[];
    dayParts?: PricingDayParts;
    rules: Array<
      PricingRule & {
        peakWindows?: PeakWindow[];
      }
    >;
  }) =>
    request<PricingTable>("/api/pricing", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  unityEndpoints: () =>
    request<{
      ok: boolean;
      endpoints: { id: string; label: string; needsKey: boolean }[];
    }>("/api/unity/endpoints"),
  unityPickPath: (defaultPath?: string) =>
    request<{
      ok: boolean;
      path?: string;
      cancelled?: boolean;
      error?: string;
    }>("/api/unity/pick-path", {
      method: "POST",
      body: JSON.stringify({ defaultPath: defaultPath ?? "" }),
    }),
  unityDetect: (path: string, options?: { signal?: AbortSignal; directOnly?: boolean }) =>
    request<{
      ok: boolean;
      error?: string;
      isUnity: boolean;
      isIl2Cpp: boolean;
      hasAutoTranslator: boolean;
      hasBepInEx: boolean;
      gameDir: string;
      gameExe: string;
      runtime: string;
      installMethod: string;
      arch?: string;
      scanRoot?: string;
      count?: number;
      games?: UnityGameInfo[];
    }>("/api/unity/detect", {
      method: "POST",
      signal: options?.signal,
      body: JSON.stringify({ path, directOnly: options?.directOnly ?? false }),
    }),
  unityDetectStream: async (
    path: string,
    handlers: {
      onStart?: (path: string) => void;
      onGame?: (game: UnityGameInfo) => void;
      onDone?: (info: {
        ok: boolean;
        error?: string;
        scanRoot?: string;
        count?: number;
      }) => void;
    },
    init?: RequestInit | AbortSignal,
  ) => {
    const fetchInit: RequestInit =
      init instanceof AbortSignal ? { signal: init } : (init ?? {});
    const res = await fetch(`${API_BASE}/api/unity/detect-stream`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(fetchInit.headers ?? {}),
      },
      body: JSON.stringify({ path }),
      ...fetchInit,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(text || `HTTP ${res.status}`);
    }
    if (!res.body) throw new Error("无流式响应体");
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let obj: {
          type?: string;
          path?: string;
          game?: UnityGameInfo;
          ok?: boolean;
          error?: string;
          scanRoot?: string;
          count?: number;
        };
        try {
          obj = JSON.parse(line);
        } catch {
          continue;
        }
        if (obj.type === "start") handlers.onStart?.(obj.path || path);
        else if (obj.type === "game" && obj.game) handlers.onGame?.(obj.game);
        else if (obj.type === "done")
          handlers.onDone?.({
            ok: !!obj.ok,
            error: obj.error,
            scanRoot: obj.scanRoot,
            count: obj.count,
          });
      }
    }
  },
  unityLaunch: (path: string) =>
    request<{
      ok: boolean;
      error?: string;
      gameDir: string;
      gameExe: string;
    }>("/api/unity/launch", {
      method: "POST",
      body: JSON.stringify({ path }),
    }),
  /** ReiPatcher Patch and Run (requires translator plugin installed). */
  unityLaunchPatch: (path: string) =>
    request<{
      ok: boolean;
      error?: string;
      gameDir: string;
      gameExe: string;
    }>("/api/unity/launch-patch", {
      method: "POST",
      body: JSON.stringify({ path }),
    }),
  unityInstall: (body: {
    path: string;
    language?: string;
    fromLanguage?: string;
    endpoint?: string;
    fallbackEndpoint?: string;
    runSetup?: boolean;
    configIni?: string;
  }) =>
    request<{ taskId: number }>("/api/unity/install", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  unityInstallStatus: (taskId: number) =>
    request<UnityInstallStatus>("/api/unity/install-task?taskId=" + taskId),
  unityCancelInstall: (taskId: number) =>
    request<UnityInstallStatus>("/api/unity/install-task?taskId=" + taskId, { method: "DELETE" }),
  unityGetConfig: (path: string) =>
    request<{
      ok: boolean;
      error?: string;
      exists?: boolean;
      path?: string;
      installMethod?: string;
      sections?: UnityIniSection[];
    }>(`/api/unity/config?path=${encodeURIComponent(path)}`),
  unitySaveConfig: (body: { path: string; sections: UnityIniSection[] }) =>
    request<{
      ok: boolean;
      error?: string;
      exists?: boolean;
      path?: string;
      installMethod?: string;
    }>("/api/unity/config", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  /** AutoTranslator CustomTranslate bridge — returns plain text. */
  unityLlmTranslate: async (opts: {
    text: string;
    from?: string;
    to?: string;
  }) => {
    const q = new URLSearchParams();
    q.set("text", opts.text);
    if (opts.from) q.set("from", opts.from);
    if (opts.to) q.set("to", opts.to);
    let res: Response;
    try {
      res = await fetchWithTimeout(
        `${API_BASE}/api/unity/llm-translate?${q.toString()}`,
      );
    } catch (e) {
      throw new Error(toFriendlyError(e, "大模型翻译桥接失败"));
    }
    const body = await res.text();
    if (!res.ok) {
      throw new Error(body.trim() || `HTTP ${res.status}`);
    }
    return { ok: true as const, translation: body };
  },
  unityFixFont: (body: { path: string; language?: string }) =>
    request<{
      ok: boolean;
      error?: string;
      gameDir: string;
      package: string;
      version: string;
      configPath: string;
      installMethod: string;
      steps: string[];
    }>("/api/unity/fix-font", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  unityUninstall: (path: string) =>
    request<{
      ok: boolean;
      error?: string;
      gameDir: string;
      installMethod: string;
      steps: string[];
      removed: string[];
    }>("/api/unity/uninstall", {
      method: "POST",
      body: JSON.stringify({ path }),
    }),
  unityInstallLoader: (path: string) =>
    request<{ taskId: number }>("/api/unity/install-loader", {
      method: "POST",
      body: JSON.stringify({ path }),
    }),
  unityUninstallLoader: (path: string) =>
    request<{
      ok: boolean;
      error?: string;
      gameDir: string;
      installMethod: string;
      steps: string[];
      removed: string[];
    }>("/api/unity/uninstall-loader", {
      method: "POST",
      body: JSON.stringify({ path }),
    }),
  unitySelfCheck: (path: string) =>
    request<UnitySelfCheckResult>("/api/unity/self-check", {
      method: "POST",
      body: JSON.stringify({ path }),
    }),
  appendOutputLog: (text: string) =>
    request<{ ok: boolean; logPath?: string; error?: string }>(
      "/api/output-log",
      {
        method: "POST",
        body: JSON.stringify({ text }),
      },
    ),
  readOutputRecords: (lines: number, full = false) =>
    request<{ records: import("./appOutput").OutputRow[]; incomplete: boolean; lineCount: number; logPath: string }>(
      `/api/output-log?format=records&lines=${lines}${full ? "&full=1" : ""}`),
  readOutputLog: (lines = 500, legacy = false, full = false) =>
    request<{
      ok: boolean;
      issues?: import("./appOutput").OutputRow[];
      logPath?: string;
      exists?: boolean;
      text?: string;
      error?: string;
    }>(`/api/${legacy ? "unity/" : ""}output-log?lines=${encodeURIComponent(String(lines))}${full && !legacy ? "&full=1" : ""}`),
};

export type DictionaryPhonetic = {
  text?: string;
  audio?: string;
};

export type DictionaryMeaning = {
  partOfSpeech: string;
  definitions: { definition: string; example?: string }[];
  synonyms?: string[];
};

export type DictionaryEntry = {
  word: string;
  phonetics: DictionaryPhonetic[];
  meanings: DictionaryMeaning[];
  /** Bilingual example sentences (e.g. from Youdao). */
  examples?: { en: string; zh?: string; source?: string }[];
};

export async function lookupDictionary(
  word: string,
  opts?: { source?: string; target?: string },
): Promise<DictionaryEntry> {
  const q = word.trim().toLowerCase();
  if (!q) {
    throw new Error("请输入要查询的单词");
  }

  // Prefer backend dictionary (Youdao first, Bing gloss fallback).
  try {
    const params = new URLSearchParams({
      q,
      source: opts?.source || "en",
      target: opts?.target || "zh-CN",
    });
    const res = await fetchWithTimeout(`${API_BASE}/api/dictionary?${params.toString()}`);
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      entry?: DictionaryEntry;
      error?: string;
      provider?: string;
    };
    if (data.ok && data.entry) return data.entry;
    if (data.error) {
      throw new Error(data.error);
    }
    throw new Error(
      `词典查询失败（HTTP ${res.status}）。后端必应词典无有效结果`,
    );
  } catch (e) {
    if (e instanceof Error && !/Failed to fetch|NetworkError|fetch/i.test(e.message)) {
      // Keep detailed backend / logic errors
      throw e;
    }
    // Fall through to public Free Dictionary API
  }

  try {
    const res = await fetchWithTimeout(
      `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(q)}`,
    );
    if (res.status === 404) {
      throw new Error(`未找到单词「${q}」的英英释义（dictionaryapi.dev）`);
    }
    if (!res.ok) {
      throw new Error(
        `英英词典不可用（HTTP ${res.status}${
          res.status === 403 ? "，国内网络常被拦截" : ""
        }）。必应词典也未能返回结果，请检查后端是否运行、网络或代理设置`,
      );
    }
    const data = (await res.json()) as DictionaryEntry[];
    if (!data?.[0]) {
      throw new Error(`未找到单词「${q}」的词典义项`);
    }
    return data[0];
  } catch (e) {
    if (e instanceof Error) throw e;
    throw new Error(toFriendlyError(e, "词典服务暂时不可用"));
  }
}

export { request as requestApiJson };
