import { invoke, isTauri } from "@tauri-apps/api/core";
import { sha256Hex } from "../fileFingerprint";
import type { GameSceneLocation } from "../gameTextScenes";
import type { GameSemanticEntry, GameSemanticIssue } from "../gameTextSemantics";
import type { GameDialoguePage } from "../gameTranslationContext";
import { redactRuntimeMessage } from "../runtimeLog";
import type { UnityEntry } from "../unityOffline";
import type { BenchmarkReviewSample } from "./benchmarkTextReview";

type Sample = { id: string; entryId: string; source: string; file?: string; initialTranslation?: string; context?: BenchmarkReviewSample["context"] };
type Attempt = {
  stage: "body" | "review";
  model: string;
  input: string;
  requestMs: number;
  candidate?: string;
  retryReason?: string;
  error?: string;
  cancelled?: boolean;
  batchId?: number;
  batchSize?: number;
  reviewKind?: "proposal" | "comparison";
  candidateOptions?: readonly string[];
  chosenLabel?: "A" | "B";
  verdict?: string;
  reason?: string;
  issues?: GameSemanticIssue[];
};
type Variant = {
  id: string;
  reviewPending?: boolean;
  scene?: GameSceneLocation;
  attempts: Attempt[];
  bodyMs?: number;
  sharedBodyWith?: string;
  reused?: boolean;
  cancelled?: boolean;
  issues?: GameSemanticIssue[];
};
type Outcome = {
  status: "completed" | "failed" | "cancelled" | "pending";
  finalTranslation?: string;
  error?: string;
};
type TextDetail = Sample & Outcome & { variants: (Variant & Outcome)[] };
type TextDetailPage = { offset: number; total: number; items: TextDetail[]; nextOffset?: number };

export async function benchmarkTextSamples(entries: readonly UnityEntry[], selected: ReadonlySet<string>, fixed?: boolean, signal?: AbortSignal,
  reviewInputs?: ReadonlyMap<string, BenchmarkReviewSample>) {
  const occurrences = new Map<string, number>(), encoder = new TextEncoder();
  const samples: Sample[] = [];
  // Hash once per workload, with bounded concurrency even for a large project.
  const rows = entries.filter(entry => selected.has(entry.id));
  for (let start = 0; start < rows.length; start += 128) {
    signal?.throwIfAborted();
    const chunk = rows.slice(start, start + 128);
    const keys = await Promise.all(chunk.map(entry => sha256Hex(encoder.encode(JSON.stringify(fixed
      ? [entry.source] : [entry.file, entry.container, entry.objectId, entry.locator, entry.localizationKey, entry.source])).buffer)));
    chunk.forEach((entry, i) => {
      const key = keys[i], occurrence = (occurrences.get(key) ?? 0) + 1;
      occurrences.set(key, occurrence);
      const review = reviewInputs?.get(entry.id);
      samples.push({ id: `text-v1-${key}-${occurrence}`, entryId: entry.id, source: entry.source, file: fixed ? undefined : entry.file,
        ...(review ? { initialTranslation: review.translation, context: review.context } : {}) });
    });
  }
  return samples;
}

const errorText = (error: unknown) => redactRuntimeMessage(error instanceof Error ? error.message : String(error));

export function createBenchmarkTextArchive(samples: readonly Sample[]) {
  const byEntry = new Map(samples.map(sample => [sample.entryId, sample]));
  const byRow = new Map<string, Variant & { entry: GameSemanticEntry }>();
  const parents = new Map<string, { entry: GameSemanticEntry; variants: (Variant & { entry: GameSemanticEntry })[] }>();
  let lastBatch = 0;
  return {
    attach(entries: readonly GameSemanticEntry[], rows: readonly GameSemanticEntry[], pages?: readonly GameDialoguePage[], pendingReview?: ReadonlySet<string>) {
      for (const entry of entries) if (byEntry.has(entry.id)) parents.set(entry.id, { entry, variants: [] });
      for (const entry of rows) {
        const sample = byEntry.get(entry.id) ?? byEntry.get(entry.id.slice(0, entry.id.lastIndexOf("@")));
        if (!sample) continue;
        const position = entry.dialoguePosition, page = position && pages?.[position.page];
        const scene = page && position && {
          file: page.file, event: page.event, page: page.page, command: page.commands[position.line], slot: page.slots?.[position.line] || "message",
        };
        const suffix = entry.id === sample.entryId ? "" : scene
          ? "#" + JSON.stringify([scene.file, scene.event, scene.page, scene.command, scene.slot])
          : "#" + entry.id.slice(sample.entryId.length + 1);
        const variant = { id: sample.id + suffix, entry, scene, attempts: [], reviewPending: pendingReview?.has(entry.id) };
        byRow.set(entry.id, variant);
        parents.get(sample.entryId)?.variants.push(variant);
      }
    },
    attempt(entryId: string, attempt: Attempt) {
      byRow.get(entryId)?.attempts.push(attempt);
    },
    body(entries: readonly UnityEntry[], elapsedMs: number, cached: boolean, cancelled: boolean) {
      const owner = byRow.get(entries[0].id);
      for (const [index, entry] of entries.entries()) {
        const variant = byRow.get(entry.id);
        if (!variant) continue;
        variant.bodyMs = elapsedMs;
        variant.cancelled = cancelled || undefined;
        variant.sharedBodyWith = index > 0 ? owner?.id : undefined;
        variant.reused = (cached || index > 0) && !!entry.translation || undefined;
      }
    },
    issues(entry: GameSemanticEntry, issues: GameSemanticIssue[]) {
      const variant = byRow.get(entry.id);
      if (variant && issues.length) variant.issues = issues;
    },
    async review(items: readonly { id: number; entry: GameSemanticEntry; issues: GameSemanticIssue[];
      candidates?: readonly string[]; repair?: GameSemanticIssue }[], model: string,
      request: () => Promise<unknown>, signal: AbortSignal) {
      const batchId = ++lastBatch, started = performance.now();
      const inputs = items.map(item => item.entry.translation);
      const record = (raw: unknown, error?: string) => {
        const requestMs = performance.now() - started;
        items.forEach((item, index) => {
          const variant = byRow.get(item.entry.id);
          if (!variant) return;
          const last = variant.attempts.at(-1);
          const previous = last?.stage === "review" ? last : undefined;
          const decisions = Array.isArray(raw) ? raw.filter(row => row?.id === item.id) : [];
          const decision = decisions.length === 1 ? decisions[0] : undefined;
          const verdict = ["keep", "revise", "uncertain"].includes(decision?.verdict) ? decision.verdict as string : undefined;
          const reason = typeof decision?.reason === "string" && decision.reason.trim() ? errorText(decision.reason) : undefined;
          const output = typeof decision?.translation === "string" ? decision.translation : undefined;
          const candidateOptions = item.candidates;
          const chosenLabel = candidateOptions && (output === "A" || output === "B") ? output : undefined;
          const candidate = candidateOptions ? chosenLabel && candidateOptions[chosenLabel === "A" ? 0 : 1] : output;
          variant.attempts.push({ stage: "review", batchId, batchSize: items.length, model, input: inputs[index], requestMs,
            candidate: candidate ?? (verdict === "keep" ? inputs[index] : undefined), verdict,
            reviewKind: candidateOptions ? "comparison" : "proposal", candidateOptions, chosenLabel,
            retryReason: item.repair ? errorText(item.repair.detail) : previous && !candidateOptions ? previous.error || "语义复核补查" : undefined,
            error: error || (!verdict || !reason || verdict === "revise" && !candidate?.trim() ? "缺少有效的语义复核判定" : undefined),
            cancelled: signal.aborted || undefined, issues: item.issues, reason,
          });
        });
      };
      try {
        const raw = await request();
        record(raw);
        return raw;
      } catch (error) {
        record(undefined, errorText(error));
        throw error;
      }
    },
    results(interrupted: boolean, runError?: string): TextDetail[] {
      return samples.map(sample => {
        const parent = parents.get(sample.entryId);
        const variants = parent?.variants.map(({ entry, cancelled: bodyCancelled, reviewPending, ...variant }) => {
          const semantic = entry.semanticReview;
          const error = entry.error || (semantic?.state === "failed" || semantic?.state === "uncertain" ? semantic.reason : "") ||
            variant.issues?.map(issue => issue.detail).join("；");
          const cancelled = bodyCancelled || variant.attempts.some(attempt => attempt.cancelled);
          const status = cancelled ? "cancelled" : reviewPending && !semantic ? interrupted ? "pending" : "failed" : error ? "failed" : entry.translation.trim() ? "completed"
            : interrupted && !variant.attempts.length && variant.bodyMs === undefined ? "pending" : interrupted ? "cancelled" : "failed";
          return { ...variant, status, finalTranslation: entry.translation || undefined,
            error: error ? errorText(error) : status === "failed" ? errorText(runError || "未生成译文") : undefined } satisfies Variant & Outcome;
        }) ?? [];
        const failed = variants.find(variant => variant.status === "failed"), cancelled = variants.find(variant => variant.status === "cancelled");
        const canonical = parent?.variants.find(({entry}) => entry.translation.trim() && !entry.error) ?? parent?.variants[0];
        const status = failed ? "failed" : cancelled ? "cancelled" : variants.length && variants.every(variant => variant.status === "completed")
          ? "completed" : interrupted ? "pending" : "failed";
        return { ...sample, status, variants, finalTranslation: canonical?.entry.translation || undefined,
          error: status === "failed" ? errorText(parent?.entry.error || failed?.error || runError || "未生成译文") : undefined };
      });
    },
  };
}

const key = (queueId: string, runId: string) => "llmchat-benchmark-text-v1:" + queueId + ":" + runId;
export async function saveBenchmarkTextDetails(queueId: string, runId: string, items: TextDetail[]) {
  if (isTauri()) return invoke("write_game_benchmark_text_details", { queueId, runId, items });
  localStorage.setItem(key(queueId, runId), JSON.stringify(items));
}

export async function readBenchmarkTextDetails(queueId: string, runId: string, offset: number, limit: number): Promise<TextDetailPage> {
  if (isTauri()) return invoke("read_game_benchmark_text_details", { queueId, runId, offset, limit });
  const data = localStorage.getItem(key(queueId, runId));
  if (!data) throw new Error("找不到本轮逐条正文");
  const rows: TextDetail[] = JSON.parse(data);
  const items: TextDetail[] = [], encoder = new TextEncoder();
  let bytes = 0;
  for (const row of rows.slice(offset, offset + limit)) {
    bytes += encoder.encode(JSON.stringify(row)).length + 1;
    if (bytes > 7 * 1024 * 1024) {
      if (!items.length) throw new Error("单条正文归档超过分页响应上限");
      break;
    }
    items.push(row);
  }
  const next = offset + items.length;
  return { offset, total: rows.length, items, nextOffset: next < rows.length ? next : undefined };
}
