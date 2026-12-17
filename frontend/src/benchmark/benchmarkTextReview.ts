import type { Settings } from "../api";
import type { BenchmarkConfig } from "../gameTextBenchmark";
import type { UnityEntry, UnityProgress } from "../unityOffline";
import type { createBenchmarkTextArchive } from "./benchmarkTextArchive";
import { reviewGameText, gameTextReviewPrompt } from "../gameTextReview";
import { pendingFormalGameTextReview, outstandingGameSemanticIssues, type GameSemanticEntry } from "../gameTextSemantics";
import { gameTextProblem } from "../gameTextProject";
import { gameTaskPrompt } from "../gamePrompts";
import { requestGameModelJson } from "../gameModelRequest";
import { rememberBenchmarkExecution } from "../gameModelPerformance";
import { mergeGameGlossary } from "../gameProjectGlossary";
import type { BenchmarkReviewSample } from "./benchmarkTextReviewInput";
export type { BenchmarkReviewSample } from "./benchmarkTextReviewInput";

export async function runBenchmarkTextReview(config: BenchmarkConfig, sourceEntries: readonly UnityEntry[], selected: ReadonlySet<string>,
  inputs: ReadonlyMap<string, BenchmarkReviewSample>, settings: Settings, scope: string, signal: AbortSignal,
  report: (text: string, level: "info" | "success" | "error") => void, progress: (value: UnityProgress) => void,
  archive: ReturnType<typeof createBenchmarkTextArchive>) {
  const entries: GameSemanticEntry[] = sourceEntries.filter(entry => selected.has(entry.id)).map(entry => ({ ...entry,
    translation: inputs.get(entry.id)!.translation, translationTarget: config.target,
    error: gameTextProblem(entry.source, inputs.get(entry.id)!.translation), semanticReview: undefined }));
  const terms = config.glossary ?? [];
  const pending = new Set(entries.filter(entry => entry.error ||
    pendingFormalGameTextReview(entry, config.target, terms, config.reviewSamplePercent)).map(entry => entry.id));
  archive.attach(entries, entries, undefined, pending);
  const selection = { ...config.prompts };
  rememberBenchmarkExecution(selection, scope, "translate", 1);
  const model = config.reviewModel!;
  const glossary = mergeGameGlossary(settings.textGlossary, terms, config.target);
  const start = performance.now();
  const result = await reviewGameText(entries, { target: config.target, terms, signal, includeFailures: true,
    samplePercent: config.reviewSamplePercent,
    buildPrompt: items => gameTextReviewPrompt(gameTaskPrompt("textReview", config.prompts, { source: config.source, target: config.target }),
      config.target, items, glossary, entry => inputs.get(entry.id)?.context, () => ""),
    request: (items, prompt) => archive.review(items, model,
      () => requestGameModelJson(settings, model, prompt, signal, undefined, "game-text", report, { selection, role: "textReview", reviewItems: items, localApiUrl: config.localApiUrl }), signal),
    validate: gameTextProblem, persist: async () => {},
    progress: (completed, _total, detail) => progress({ completed, total: entries.length, detail,
      coverageCompleted: entries.length - pending.size + completed }),
  });
  let failed = 0;
  for (const entry of entries) {
    const issues = outstandingGameSemanticIssues(entry, config.target, terms);
    archive.issues(entry, issues);
    const state = entry.semanticReview?.state;
    if (entry.error || issues.length || state === "failed" || state === "uncertain") failed++;
  }
  return { translated: entries.length - failed, failed,
    textTiming: { termsMs: 0, bodyMs: 0, bodyPassed: 0, reviewMs: performance.now() - start },
    summary: `语义复核 ${result.total}/${entries.length} 条 · 修订 ${result.changed} 条 · 待确认 ${result.unresolved} 条` };
}
