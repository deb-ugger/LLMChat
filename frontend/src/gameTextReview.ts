import type { GameProjectTerm } from "./gameProjectGlossary";
import { currentGameSemanticReview, gameTextSemanticIssues, type GameSemanticEntry, type GameSemanticIssue, type GameSemanticReview } from "./gameTextSemantics";
import { restoreGameBracketStyle } from "./gameTextStructure";

export type GameTextReviewItem = { id: number; entry: GameSemanticEntry; issues: GameSemanticIssue[] };
export function gameTextReviewPrompt(rules: string, target: string, items: GameTextReviewItem[],
  glossary: readonly {src: string; dst: string}[],
  context: (entry: GameSemanticEntry) => { source: string; translation: string }[] | undefined,
  parameters: (entry: GameSemanticEntry) => string | string[]) {
  const entries = items.map(({ id, entry, issues }) => {
    let remaining = 1600;
    const references = context(entry)?.filter(row => {
      const size = row.source.length + row.translation.length;
      if (size > remaining) return false;
      remaining -= size;
      return true;
    });
    return { id, source: entry.source, translation: entry.translation, issues,
      parameters: parameters(entry), context: references };
  });
  const relevant = glossary.filter(term => entries.some(row => row.source.includes(term.src)));
  return rules + "\n" + JSON.stringify({ target, glossary: relevant, entries });
}
type Decision = { id: number; verdict: "keep" | "revise" | "uncertain"; reason: string; translation?: string };
type Options = {
  target: string; terms: readonly GameProjectTerm[]; signal: AbortSignal; includeFailures?: boolean;
  buildPrompt?: (items: GameTextReviewItem[]) => string;
  request: (items: GameTextReviewItem[], prompt: string) => Promise<unknown>;
  validate: (source: string, translation: string) => string;
  format?: (source: string, translation: string) => string | Promise<string>;
  persist: (entries: GameSemanticEntry[]) => Promise<void>;
  progress?: (completed: number, total: number, detail: string) => void;
};

const reviewableFailure = /括号|引用|占位符|控制符|未保留|仍含日文|未翻译|正文|译文为空|重译|重复|标记|转义/;

export async function reviewGameText(entries: GameSemanticEntry[], options: Options) {
  const pending = entries.flatMap(entry => {
    if (entry.translationTarget && entry.translationTarget !== options.target) return [];
    const reviewed = currentGameSemanticReview(entry, options.target);
    const issues = gameTextSemanticIssues(entry, options.target, options.terms);
    if ((reviewed?.state === "checked" || reviewed?.state === "changed") && !entry.error && !entry.sceneContextPending && !issues.some(issue => issue.code === "term")) return [];
    if (entry.error && options.includeFailures && reviewableFailure.test(entry.error)) issues.unshift({ code: "invalid", detail: entry.error });
    return issues.length && (entry.translation.trim() || entry.error && options.includeFailures) ? [{ entry, issues }] : [];
  });
  let changed = 0, unresolved = 0, completed = 0, consecutiveTimeouts = 0;
  const status = () => `已校验通过 ${completed - unresolved} 条，已保存 ${completed}/${pending.length} 条，待确认 ${unresolved} 条`;
  const applyDecision = async (item: GameTextReviewItem, decision?: Decision, failure?: string) => {
    const { entry, issues } = item, previous = entry.translation;
    let review: GameSemanticReview;
    try {
      if (!decision) throw new Error(failure || "语义复核未返回有效判定");
      if (decision.verdict === "uncertain") {
        review = { translation: previous, target: options.target, state: "uncertain", reason: decision.reason, issues };
        unresolved++;
      } else {
        if (decision.verdict === "keep" && (entry.error || !previous.trim())) throw new Error("原译文未通过校验，复核模型未提供有效修订");
        let value = decision.verdict === "revise" ? decision.translation!.trim() : previous;
        const problem = options.validate(entry.source, value);
        if (problem) throw new Error("复核译文未通过校验：" + problem);
        value = restoreGameBracketStyle(entry.source, value);
        if (options.format) value = await options.format(entry.source, value);
        const formattedProblem = options.validate(entry.source, value);
        if (formattedProblem) throw new Error(formattedProblem);
        const requiredTerm = gameTextSemanticIssues({ ...entry, translation: value }, options.target, options.terms)
          .find(issue => issue.code === "term");
        if (requiredTerm) throw new Error(requiredTerm.detail);
        entry.translation = value; entry.translationTarget = options.target; entry.error = ""; entry.sceneContextPending = false;
        const modified = value !== previous;
        review = { translation: value, target: options.target, state: modified ? "changed" : "checked", reason: decision.reason, issues, ...(modified ? { previous } : {}) };
        if (modified) changed++;
      }
    } catch (error) {
      options.signal.throwIfAborted();
      review = { translation: previous, target: options.target, state: "failed", reason: error instanceof Error ? error.message : String(error), issues };
      unresolved++;
    }
    entry.semanticReview = review;
  };
  const checkpoint = async (items: GameTextReviewItem[]) => {
    if (!items.length) return;
    await options.persist(items.map(item => item.entry));
    completed += items.length;
    options.progress?.(completed - unresolved, pending.length, status());
  };
  const promptFor = (items: GameTextReviewItem[]) => options.buildPrompt?.(items) ??
    JSON.stringify(items.map(({ entry, issues }) => [entry.source, entry.translation, issues]));
  const submit = async (items: GameTextReviewItem[], prompt: string, canRetry: boolean): Promise<void> => {
    options.signal.throwIfAborted();
    options.progress?.(completed - unresolved, pending.length, `${status()} · 等待模型${canRetry ? "判定" : "补查"} ${items.length} 条`);
    let raw: unknown;
    try {
      raw = await options.request(items, prompt);
      consecutiveTimeouts = 0;
    }
    catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const code = (error as { code?: string } | null)?.code;
      if (canRetry && items.length > 1 && (code === "OLLAMA_CONTEXT_LIMIT" || code === "LLM_OUTPUT_TRUNCATED")) {
        consecutiveTimeouts = 0;
        const midpoint = Math.ceil(items.length / 2);
        for (const slice of [items.slice(0, midpoint), items.slice(midpoint)]) {
          const smaller = slice.map((item, id) => ({ ...item, id }));
          await submit(smaller, promptFor(smaller), false);
        }
        return;
      }
      for (const item of items) {
        options.signal.throwIfAborted();
        await applyDecision(item, undefined, reason);
      }
      await checkpoint(items);
      const timeout = code === "TIMEOUT" || /超时|timed?\s*out/i.test(reason);
      consecutiveTimeouts = timeout ? consecutiveTimeouts + 1 : 0;
      if (consecutiveTimeouts >= 2 && completed < pending.length)
        throw new Error(`语义复核连续两次请求超时，${status()}，剩余 ${pending.length - completed} 条尚未请求`);
      return;
    }
    const missing: GameTextReviewItem[] = [];
    const valid: GameTextReviewItem[] = [];
    try {
      for (const item of items) {
        options.signal.throwIfAborted();
        const matches = Array.isArray(raw) ? raw.filter(row => row?.id === item.id) : [];
        const row = matches.length === 1 ? matches[0] : undefined;
        if (row && ["keep", "revise", "uncertain"].includes(row.verdict) && typeof row.reason === "string" &&
            row.reason.trim() && (row.verdict !== "revise" || typeof row.translation === "string" && row.translation.trim())) {
          await applyDecision(item, row);
          valid.push(item);
        } else missing.push(item);
      }
    } finally { await checkpoint(valid); }
    if (canRetry && missing.length && valid.length) {
      const retry = missing.map((item, id) => ({ ...item, id }));
      await submit(retry, promptFor(retry), false);
    } else {
      for (const item of missing) {
        options.signal.throwIfAborted();
        await applyDecision(item);
      }
      await checkpoint(missing);
    }
  };
  for (let offset = 0; offset < pending.length;) {
    const batch: GameTextReviewItem[] = [];
    let prompt = "";
    while (offset < pending.length && batch.length < 4) {
      const next = { ...pending[offset], id: batch.length };
      const candidate = promptFor([...batch, next]);
      if (batch.length && candidate.length > 6000) break;
      batch.push(next); prompt = candidate; offset++;
    }
    await submit(batch, prompt, true);
  }
  return { total: pending.length, changed, unresolved };
}
