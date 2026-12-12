import { measureGameAsync, measureGameWork, startGameTiming } from "./gameModelPerformance";
import { gameTextHasSpeaker } from "./gameDisplayText";
import type { UnityEntry, UnityProgress, UnityTranslationActivity } from "./unityOffline";
import { RejectedTranslationError } from "./translationCandidate";
export type UnityTranslationQueue = {
  status: (id: string) => "pending" | "active" | "failed" | "done" | "not-in-task";
  retry: (id: string) => boolean;
};

type Session = {
  timingScope?: string;
  modelFormats?: boolean;
  references?: UnityEntry[];
  requestGroup?: (entry: UnityEntry) => string;
  key?: (entry: UnityEntry) => string;
  targetLanguage?: string;
  entryProblem?: (entry: UnityEntry) => string | undefined;
  signal: AbortSignal;
  concurrency?: number;
  translate: (source: string, entry?: UnityEntry) => Promise<string>;
  format?: (source: string, translated: string) => string | Promise<string>;
  retainDraft?: boolean;
  retainRejectedTranslation?: boolean;
  preserveLayout?: (source: string, entry?: UnityEntry) => boolean;
  persistDraftBeforeFormat?: boolean;
  canReuseDraft?: (source: string, translation: string) => boolean;
  canReuseTranslation?: (entry: UnityEntry) => boolean;
  onValidated?: (entry: UnityEntry) => void;
  onGroupSettled?: (entries: readonly UnityEntry[], elapsedMs: number, cached: boolean, cancelled: boolean) => void;
  validate: (source: string, translated: string) => string;
  persist: (changed: UnityEntry[]) => Promise<void>;
  progress?: (value: UnityProgress) => void;
  onQueue?: (queue: UnityTranslationQueue | null) => void;
};
const keyOf = (source: string) => source.replace(/\r\n?/g, "\n").normalize("NFC").trim();
export async function yieldUnityPreparation(signal: AbortSignal) {
  signal.throwIfAborted();
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  signal.throwIfAborted();
}
export const unityTranslationContextKey = (entry: UnityEntry) => JSON.stringify([entry.file, entry.container, entry.objectId, entry.kind, entry.locale || "", entry.locator.startsWith("line/") ? entry.locator : (entry.parentLocator || entry.locator || "").replace(/\/\d+(?=\/|$)/g, "/#"), keyOf(entry.source)]);
export function unityTranslationCharacters(selected: UnityEntry[], entries: UnityEntry[], validate: Session["validate"], prepare: (source: string) => string, canReuseDraft?: Session["canReuseDraft"], key = (entry: UnityEntry) => keyOf(entry.source)) {
  const reusable = new Set(entries.filter(entry => entry.translation && !entry.error && !validate(entry.source, entry.translation) || entry.layoutDraft && !validate(entry.source, entry.layoutDraft) && (canReuseDraft?.(entry.source, entry.layoutDraft) ?? true)).map(key));
  const pending = new Set<string>();
  let selectedCharacters = 0, pendingCharacters = 0;
  for (const entry of selected) {
    for (const _ of entry.source) selectedCharacters++;
    const identity = key(entry);
    if (reusable.has(identity) || pending.has(identity)) continue;
    pending.add(identity);
    for (const _ of prepare(entry.source)) pendingCharacters++;
  }
  return { selectedCharacters, pendingCharacters };
}
export function textTranslationMatchesTarget(entry: UnityEntry, target?: string) {
  return !target || !entry.translationTarget || entry.translationTarget === target;
}
export function tagLegacyTextTargets(entries: UnityEntry[], target: string) {
  for (const entry of entries) {
    if (entry.translation) entry.translationTarget ??= target;
    if (entry.layoutDraft) entry.layoutDraftTarget ??= target;
  }
}
export function unityTranslationStats(entries: UnityEntry[], validate: Session["validate"], key = (entry: UnityEntry) => keyOf(entry.source), target?: string) {
  const groups = new Map<string, boolean>(); let coverageCompleted = 0, coverageChanged = 0;
  for (const entry of entries) {
    const identity = key(entry), valid = !!entry.translation && !entry.error && textTranslationMatchesTarget(entry, target) && !validate(entry.source, entry.translation);
    if (valid) { coverageCompleted++; if (entry.translation !== entry.source) coverageChanged++; }
    groups.set(identity, (groups.get(identity) ?? true) && valid);
  }
  return { completed: [...groups.values()].filter(Boolean).length, total: groups.size, coverageCompleted, coverageChanged, coverageTotal: entries.length };
}

/** Save each result and collect item failures without stopping the remaining work. */
export async function translateUnitySession(entries: UnityEntry[], cache: Map<string, string>, session: Session) {
  const validate = (source: string, translation: string) => measureGameWork(session.timingScope, "processingMs", () => session.validate(source, translation));
  const entryKey = session.key || ((entry: UnityEntry) => keyOf(entry.source));
  const draftMatchesTarget = (entry: UnityEntry) => !session.targetLanguage || !entry.layoutDraftTarget || entry.layoutDraftTarget === session.targetLanguage;
  const reused = session.key ? new Map(cache) : new Map([...cache].map(([source, translation]) => [keyOf(source), translation]));
  const groups = new Map<string, UnityEntry[]>();
  const completion = new Map<string, boolean>();
  const targets = session.references ? new Set(entries.map(entry => entry.id)) : null;
  const references = session.references || entries;
  let coverageCompleted = 0;
  session.signal.throwIfAborted();
  for (let index = 0; index < references.length; index++) {
    if (index > 0 && index % 512 === 0) await yieldUnityPreparation(session.signal);
    const stopProcessing = startGameTiming(session.timingScope, "processingMs");
    try {
      const entry = references[index], key = entryKey(entry);
      const valid = !!entry.translation && !entry.error && textTranslationMatchesTarget(entry, session.targetLanguage) &&
        (session.canReuseTranslation?.(entry) ?? true) && !session.validate(entry.source, entry.translation);
      if (valid) reused.set(key, entry.translation);
      else if (entry.layoutDraft && draftMatchesTarget(entry) && !reused.has(key) && !session.validate(entry.source, entry.layoutDraft) && (session.canReuseDraft?.(entry.source, entry.layoutDraft) ?? true)) reused.set(key, entry.layoutDraft);
      if (targets && !targets.has(entry.id)) continue;
      if (valid) coverageCompleted++;
      completion.set(key, (completion.get(key) ?? true) && valid);
      if (!valid) { const group = groups.get(key) || []; group.push(entry); groups.set(key, group); }
    } finally { stopProcessing(); }
  }
  const pending = measureGameWork(session.timingScope, "processingMs", () => {
    const group = session.requestGroup;
    if (!group) return [...groups];
    const batches = new Map<string, [string, UnityEntry[]][]>();
    for (const item of groups) {
      const id = group(item[1][0]);
      const batch = batches.get(id);
      if (batch) batch.push(item); else batches.set(id, [item]);
    }
    return [...batches.values()].flat();
  });
  const states = new Map<string, "pending" | "active" | "failed" | "done">(pending.map(([key]) => [key, "pending"]));
  const waitingWorkers = new Set<() => void>();
  const wake = () => { const workers = [...waitingWorkers]; waitingWorkers.clear(); workers.forEach(resolve => resolve()); };
  const initial = { completed: [...completion.values()].filter(Boolean).length, total: completion.size, coverageCompleted };
  let completed = initial.completed, covered = initial.coverageCompleted, processed = 0, requests = 0, reusedGroups = initial.completed;
  let failures = 0, failedEntries = 0;
  const active = new Map<string, UnityTranslationActivity>();
  let last: { id: string; failed: boolean } | undefined;
  let saveFailure: unknown;
  let closed = false;
  let saveInFlight:Promise<void>|null=null;
  const changedEntries = new Map<string, UnityEntry>();
  const rememberChanges = (entries: UnityEntry[]) => {
    for (const entry of entries) changedEntries.set(entry.id, entry);
  };
  let lastSave = performance.now();
  const persist = (force = false): Promise<void> => {
    if (saveFailure) return Promise.reject(saveFailure);
    if (saveInFlight) return force ? saveInFlight.then(() => persist(true)) : saveInFlight;
    if (!changedEntries.size || !force && changedEntries.size < 32 && performance.now() - lastSave < 1000) return Promise.resolve();
    const batch = [...changedEntries.values()].map(entry => ({ ...entry }));
    changedEntries.clear();
    const write = Promise.resolve().then(() => session.persist(batch))
      .then(() => { lastSave = performance.now(); })
      .catch(error => { saveFailure = error; throw error; })
      .finally(() => { saveInFlight = null; });
    saveInFlight = write;
    return force ? write.then(() => persist(true)) : write;
  };
  const report = (detail: string) => session.progress?.({ detail, completed: initial.completed + processed, total: initial.total, coverageCompleted: covered, coverageTotal: entries.length, requests, reused: reusedGroups,
    translation: { processed, pending: groups.size, successful: completed, failed: failures, failedEntries, active: [...active.values()], last } });
  const entriesById = new Map(entries.map(entry => [entry.id, entry]));
  const queue: UnityTranslationQueue = {
    status(id) { const entry = entriesById.get(id); return entry ? states.get(entryKey(entry)) || "done" : "not-in-task"; },
    retry(id) {
      if (closed || session.signal.aborted || saveFailure) return false;
      const entry = entriesById.get(id);
      if (!entry) return false;
      const key = entryKey(entry), group = groups.get(key);
      if (!group || states.get(key) !== "failed") return false;
      reused.delete(key); cache.delete(key);
    const draft = group.find(item => item.layoutDraft && draftMatchesTarget(item) && !validate(item.source, item.layoutDraft) && (session.canReuseDraft?.(item.source, item.layoutDraft) ?? true));
      if (draft?.layoutDraft) reused.set(key, draft.layoutDraft);
      states.set(key, "pending"); pending.push([key, group]); processed--; failures--; failedEntries -= group.length;
      report(`条目 #${id} 已重新加入翻译队列`); wake(); return true;
    },
  };
  const commit = async ([key, group]: [string, UnityEntry[]]) => {
    const entry = group[0];
    const started = session.onGroupSettled ? performance.now() : 0;
    let formatting = false, persistenceFailure = false;
    let failed = false, cached: string | undefined;
    let received: string | undefined;
    const phase = (value: UnityTranslationActivity["phase"]) => {
      active.set(key, { id: entry.id, references: group.length, phase: value });
      const detail = value === "reusing" ? "正在复用已有译文" : value === "saving" ? "正在保存处理结果" : value === "formatting" ? "正在还原并校验控制指令、换行及正文格式" : gameTextHasSpeaker(entry.source) ? "正在处理插件文本：保护控制参数，复用统一姓名，翻译剩余正文" : "正在请求正文翻译";
      report(`条目 #${entry.id} · ${detail}${active.size > 1 ? ` · 同时处理 ${active.size} 种原文` : ""}${group.length > 1 ? ` · 复用到 ${group.length} 个条目` : ""}`);
    };
    try {
      const problem = session.entryProblem?.(entry);
      if (problem) throw new Error(problem);
      cached = reused.get(key);
      if (!cached) requests++;
      phase(cached ? "reusing" : "translating");
      const translated = cached || await session.translate(entry.source, entry);
      session.signal.throwIfAborted();
      received = translated;
      const translationProblem = validate(entry.source, translated);
      if (translationProblem) throw new Error(translationProblem);
      if (session.retainDraft && session.format && group.some(item => /[\r\n]/.test(item.source))) {
        group.forEach(item => { item.layoutDraft = translated; item.layoutDraftTarget = session.targetLanguage; });
        rememberChanges(group);
        if (session.persistDraftBeforeFormat) try { await persist(true); } catch (error) { persistenceFailure = true; throw error; }
      }
      formatting = !!session.format;
      if (formatting) phase("formatting");
      const formatted: string[] = [];
      // Exact layout inputs can repeat thousands of times within one deduplicated group.
      const layouts = new Map<string, string>();
      for (const item of group) {
        if (session.signal.aborted) throw session.signal.reason || new Error("任务已中止");
        if (translated === item.source) { formatted.push(translated); continue; }
        if (session.preserveLayout?.(item.source, item)) { formatted.push((item.source.match(/^\s*/)?.[0] || "") + translated.trim() + (item.source.match(/\s*$/)?.[0] || "")); continue; }
        const leading = item.source.match(/^\s*/)?.[0] || "";
        const trailing = item.source.match(/\s*$/)?.[0] || "";
        const source = item.source.trim();
        let body = layouts.get(source);
        if (body === undefined) {
          if (session.format) {
            const format = session.format;
            body = session.modelFormats ? await format(source, translated.trim()) :
              await measureGameAsync(session.timingScope, "processingMs", async () => format(source, translated.trim()));
          } else body = translated.trim();
          layouts.set(source, body);
        }
        const value = leading + body + trailing;
        const problem = validate(item.source, value); if (problem) throw new RejectedTranslationError(problem, value);
        formatted.push(value);
      }
      if (session.signal.aborted) throw session.signal.reason || new Error("任务已中止");
      group.forEach((item, index) => { item.translation = formatted[index]; item.translationTarget = session.targetLanguage ?? item.translationTarget; item.error = ""; delete item.layoutDraft; delete item.layoutDraftTarget; delete item.screeningDraft; delete item.rejectedTranslation; session.onValidated?.(item); });
      reused.set(key, translated); cache.set(key, translated); completed++; covered += group.length;
      if (cached) reusedGroups++;
    } catch (error) {
      if (session.signal.aborted || persistenceFailure) throw error;
      const message = (formatting ? "译文排版失败：" : "") + (error instanceof Error ? error.message : String(error));
      const candidate = error instanceof RejectedTranslationError && error.candidate.trim() ? error.candidate : received;
      for (const item of group) {
        item.error = message;
        if (session.retainRejectedTranslation && candidate?.trim()) item.rejectedTranslation = { text: candidate, target: session.targetLanguage,
          ...(error instanceof RejectedTranslationError && error.marks ? { marks: error.marks } : {}) };
      }
      failures++; failedEntries += group.length; failed = true;
    } finally {
      session.onGroupSettled?.(group, performance.now() - started, !!cached, session.signal.aborted);
    }
    phase("saving");
    rememberChanges(group);
    await persist(); // Serialize disk snapshots; never let an older write overwrite a newer result.
    processed++; active.delete(key); states.set(key, failed ? "failed" : "done"); last = { id: entry.id, failed };
    report(`本轮已检查 ${processed}/${groups.size} 种原文 · 右侧已有有效译文 ${covered}/${entries.length} 条 · 失败 ${failedEntries} 条`);
  };
  report(`已完成 ${completed}/${initial.total} 种原文 · 已有有效译文覆盖 ${covered}/${entries.length} 处`);
  let cursor = 0, inFlight = 0;
  let activeRequestGroup: string | undefined;
  const worker = async () => {
    while (!session.signal.aborted && !saveFailure) {
      if (cursor >= pending.length) {
        if (!inFlight) return;
        await new Promise<void>(resolve => waitingWorkers.add(resolve)); continue;
      }
      const group = pending[cursor];
      const requestGroup = session.requestGroup?.(group[1][0]);
      if (inFlight && requestGroup !== activeRequestGroup) {
        await new Promise<void>(resolve => waitingWorkers.add(resolve)); continue;
      }
      activeRequestGroup = requestGroup;
      cursor++; states.set(group[0], "active"); inFlight++;
      try { await commit(group); } finally { inFlight--; wake(); }
    }
  };
  session.signal.addEventListener("abort", wake);
  session.onQueue?.(queue);
  try {
    const results = await Promise.allSettled(Array.from({ length: Math.min(Math.max(1, session.concurrency || 1), pending.length) }, worker));
    const rejected = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
    if (rejected) throw rejected.reason;
  } finally { try{await persist(true);}finally{closed = true; session.signal.removeEventListener("abort", wake); session.onQueue?.(null);} }
}
