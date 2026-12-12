import type { TransEntry } from "./textTranslate";

export type BatchTextItem = { id: string; text: string; prompt: string; context: { source: string; translation: string }[] };

/** Each run fixes the provider, model, languages, format, glossary and replacement rules. */
export function createTextRunRequests(entries: readonly TransEntry[], request: (item: BatchTextItem) => Promise<string>) {
  const seen = new Set<string>(), repeated = new Set<string>();
  const eligible = (entry: TransEntry) => entry.status === "pending" && !entry.translateSeparately && !entry.dst && !entry.previousDst && !entry.error;
  for (const entry of entries) {
    if (!eligible(entry)) continue;
    if (seen.has(entry.src)) repeated.add(entry.src);
    else seen.add(entry.src);
  }
  type Ticket = { response: Promise<string>; discard?: () => void };
  const shared = new Map<string, Ticket>();
  return (item: BatchTextItem, entry: TransEntry | undefined, section: number): Ticket => {
    if (!entry || !repeated.has(entry.src) || !eligible(entry)) return { response: request(item) };
    // Distinct raw fragments can produce identical protected markers.
    const key = JSON.stringify([section, entry.src, item.text, item.prompt, item.context]);
    const previous = shared.get(key);
    if (previous) return previous;
    const response = request(item);
    const discard = () => { if (shared.get(key)?.response === response) shared.delete(key); };
    const ticket = { response, discard };
    shared.set(key, ticket);
    void response.catch(discard);
    return ticket;
  };
}

export class TextBatchFormatError extends Error {}
export function decodeTextBatch(raw: string, expected: string[]) {
  let rows: unknown;
  try { rows = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, "")); }
  catch { throw new TextBatchFormatError("批量译文不是有效 JSON"); }
  if (!Array.isArray(rows)) throw new TextBatchFormatError("批量译文不是数组");
  const result = new Map<string, string>();
  const seen = new Set<string>(), wanted = new Set(expected);
  for (const row of rows) {
    if (!row || typeof row.id !== "string" || !wanted.has(row.id)) continue;
    if (seen.has(row.id)) { result.delete(row.id); continue; }
    seen.add(row.id);
    if (typeof row.translation === "string" && row.translation.trim()) result.set(row.id, row.translation);
  }
  return result;
}
export function estimateTextTokens(text: string) { return Math.ceil([...text].reduce((count, char) => count + (/[^\x00-\x7f]/.test(char) ? 1 : 0.25), 0)); }
type BatchResponse = { translation: string; completionTokens?: number };
type BatchFailure = { code?: string; response?: { completionTokens?: number } };
type BatchOptions = { inputTokens: number; outputTokens: number; concurrency: number; signal: AbortSignal };

export function usesPlainTextTranslation(model: string) {
  return /hy-mt|sakura|galtransl/i.test(model);
}

export function createTextBatchClient(
  request: (items: BatchTextItem[], signal: AbortSignal) => Promise<BatchResponse>,
  { inputTokens, outputTokens, concurrency, signal }: BatchOptions,
) {
  type Pending = { item: BatchTextItem; input: number; output: number; done: boolean;
    resolve: (text: string) => void; reject: (error: unknown) => void; cleanup: () => void; cancelRequest?: () => void };
  const pending: Pending[] = [];
  let running = 0, scheduled = false;
  const maxRows = 8;
  let rowLimit = maxRows, cleanBatches = 0, outputRatio = 1.5;
  let outputLimit = outputTokens || Infinity;
  const lowerRows = (limit: number) => {
    rowLimit = Math.min(rowLimit, Math.max(1, limit));
    cleanBatches = 0;
  };
  const settle = (row: Pending, value: { text: string } | { error: unknown }) => {
    if (row.done) return;
    row.done = true;
    row.cleanup();
    if ("text" in value) row.resolve(value.text);
    else row.reject(value.error);
  };
  const takeBatch = (queue: Pending[]) => {
    const batch: Pending[] = [];
    let input = 0, output = 0;
    while (queue.length && batch.length < rowLimit) {
      const next = queue[0];
      if (next.done) { queue.shift(); continue; }
      if (batch.length && (input + next.input > inputTokens || (output + next.output) * outputRatio > outputLimit)) break;
      batch.push(queue.shift()!);
      input += next.input;
      output += next.output;
    }
    return batch;
  };
  const deliver = async (queued: Pending[], primary = true): Promise<void> => {
    const batch = queued.filter(row => !row.done);
    if (!batch.length) return;
    if (signal.aborted) {
      batch.forEach(row => settle(row, { error: signal.reason }));
      return;
    }
    const controller = new AbortController();
    const requestSignal = AbortSignal.any([signal, controller.signal]);
    const cancelIfEmpty = () => { if (batch.every(row => row.done)) controller.abort(); };
    for (const row of batch) row.cancelRequest = cancelIfEmpty;
    const missing: Pending[] = [];
    let failed: Pending[] = [];
    try {
      const response = await request(batch.map(row => row.item), requestSignal);
      requestSignal.throwIfAborted();
      const result = decodeTextBatch(response.translation, batch.map(row => row.item.id));
      if (result.size < batch.length) {
        if (batch.length > 1) lowerRows(result.size);
      } else {
        if (response.completionTokens && response.completionTokens > 0) {
          const estimated = batch.reduce((total, row) => total + row.output, 0);
          const ratio = Math.max(1, response.completionTokens / estimated * 1.1);
          // Budget increases for expensive output take effect right away. Lower estimates need repeated evidence.
          outputRatio = Math.max(ratio, outputRatio * 0.85 + ratio * 0.15);
        }
        if (primary && batch.length === rowLimit && rowLimit < maxRows && ++cleanBatches >= 8) {
          rowLimit++;
          cleanBatches = 0;
        }
      }
      for (const row of batch) {
        const text = result.get(row.item.id);
        if (text !== undefined) settle(row, { text });
        else if (batch.length > 1 && !row.done) missing.push(row);
        else settle(row, { error: new Error(`批量译文缺少有效条目：${row.item.id}`) });
      }
    } catch (error) {
      const failure = error as BatchFailure | undefined;
      if (!requestSignal.aborted && (error instanceof TextBatchFormatError ||
          failure?.code === "LLM_OUTPUT_TRUNCATED" || failure?.code === "OLLAMA_CONTEXT_LIMIT")) {
        if (batch.length > 1) lowerRows(Math.ceil(batch.length / 2));
        const used = failure?.response?.completionTokens;
        if (failure?.code === "LLM_OUTPUT_TRUNCATED" && used && used > 0) {
          outputLimit = Math.min(outputLimit, used * 0.85);
        }
        if (batch.length > 1) failed = batch.filter(row => !row.done);
        else batch.forEach(row => settle(row, { error }));
      } else batch.forEach(row => settle(row, { error: requestSignal.aborted ? requestSignal.reason : error }));
    } finally {
      for (const row of batch) row.cancelRequest = undefined;
    }
    for (const row of missing) await deliver([row], false);
    while (failed.length) await deliver(takeBatch(failed), false);
  };
  const drain = () => {
    scheduled = false;
    if (signal.aborted) return;
    while (running < concurrency && pending.length) {
      const batch = takeBatch(pending);
      if (!batch.length) break;
      running++;
      void deliver(batch).finally(() => { running--; drain(); });
    }
  };
  signal.addEventListener("abort", () => pending.splice(0).forEach(row => settle(row, { error: signal.reason })), { once: true });
  return (item: BatchTextItem, itemSignal?: AbortSignal) => new Promise<string>((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    if (itemSignal?.aborted) { reject(itemSignal.reason); return; }
    const abort = () => {
      settle(row, { error: itemSignal?.reason });
      row.cancelRequest?.();
    };
    const row: Pending = { item, resolve, reject, done: false,
      input: estimateTextTokens(JSON.stringify(item)),
      output: estimateTextTokens(JSON.stringify({ id: item.id, translation: item.text })),
      cleanup: () => itemSignal?.removeEventListener("abort", abort) };
    itemSignal?.addEventListener("abort", abort, { once: true });
    pending.push(row);
    if (!scheduled) { scheduled = true; queueMicrotask(drain); }
  });
}
