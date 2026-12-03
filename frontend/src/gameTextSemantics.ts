import type { UnityEntry } from "./unityOffline";
import type { GameTextOptions, GameTextProject } from "./gameTextProject";
import { matchingGameGlossary, type GameProjectTerm } from "./gameProjectGlossary";
import { gameFormatTokens, gameTermRepeated } from "./gameDisplayText";

export type GameSemanticIssue = { code: string; detail: string };
export type GameSemanticReview = { translation: string; target: string; state: "checked" | "changed" | "uncertain" | "failed"; reason: string; previous?: string; issues: GameSemanticIssue[] };
export type GameSemanticEntry = UnityEntry & {
  dialoguePositions?: { page: number; line: number }[];
  semanticReview?: GameSemanticReview;
  sceneContextPending?: boolean;
  rpgTerm?: boolean;
};

type ReviewedText = Pick<GameSemanticEntry, "translation" | "semanticReview">;

export function currentGameSemanticReview(entry: ReviewedText, target: string) {
  return entry.semanticReview?.translation === entry.translation && entry.semanticReview.target === target ? entry.semanticReview : undefined;
}

export function gameTextManuallyConfirmed(entry: ReviewedText, target: string) {
  const review = currentGameSemanticReview(entry, target);
  return review?.state === "checked" && review.reason === "人工确认当前译文";
}

export function gameTextTermIssues(entry: GameSemanticEntry, target: string, terms: readonly GameProjectTerm[]) {
  const issues: GameSemanticIssue[] = [];
  for (const term of matchingGameGlossary(terms, [entry.source], 2)) {
    if (term.target !== target) continue;
    if (!entry.translation.includes(term.dst))
      issues.push({ code: "term", detail: `正式词表要求「${term.src}」使用「${term.dst}」` });
    else if (gameTermRepeated(entry.source, entry.translation, term.src, term.dst))
      issues.push({ code: "term", detail: `译文重复了术语「${term.dst}」` });
  }
  return issues;
}

export function gameTextSemanticIssues(entry: GameSemanticEntry, target: string, terms: readonly GameProjectTerm[] = []): GameSemanticIssue[] {
  const issues = entry.translation.trim() ? gameTextTermIssues(entry, target, terms) : [];
  if (entry.sceneContextPending) issues.push({ code: "scene", detail: "此原文出现在不同场景，需要结合当前场景确认译法" });
  if (!entry.translation.trim() || !target.startsWith("zh")) return issues;
  const source = entry.source.replace(gameFormatTokens(), ""), text = entry.translation.replace(gameFormatTokens(), "");
  if (/\\(?:P|N)\[\d+\][他她它我你您]/i.test(entry.translation)) issues.push({ code: "subject", detail: "人物姓名参数后又补了代词，可能重复主语或猜错性别" });
  if (/こちら/.test(source) && /我|你/.test(text) && !/私|僕|俺|わたし|あなた|君|お前/.test(source)) issues.push({ code: "perspective", detail: "原文指“这边”，译文新增了明确的第一或第二人称，请核对叙述视角" });
  const numbers = (value: string) => (value.normalize("NFKC").match(/[+-]?\d+(?:\.\d+)?%?/g) || []).sort();
  if (JSON.stringify(numbers(source)) !== JSON.stringify(numbers(text))) issues.push({ code: "numbers", detail: "正文中的数字、正负号或百分比与原文不同，需要核对数量和参数含义" });
  if (/(?:できない|できません|禁止|無効|必要ない|ならない)/.test(source) && !/不|没|无|禁|免|别/.test(text)) issues.push({ code: "negative", detail: "原文含否定或限制条件，译文可能遗漏了否定关系" });
  const repetition = /([\p{Script=Han}]{5,20})\1/u.exec(text);
  if (repetition && !source.includes(repetition[1] + repetition[1])) issues.push({ code: "repetition", detail: "译文有原文没有的连续重复片段" });
  if (source.length >= 15 && text.length > Math.max(80, source.length * 2.5)) issues.push({ code: "expansion", detail: "译文明显偏长，需要核对是否重复表达或添加解释" });
  return issues;
}

export function outstandingGameSemanticIssues(entry: GameSemanticEntry, target: string, terms: readonly GameProjectTerm[] = []) {
  if (gameTextManuallyConfirmed(entry, target)) return [];
  const review = currentGameSemanticReview(entry, target);
  if (review?.state === "checked" || review?.state === "changed") return gameTextSemanticIssues(entry, target, terms).filter(issue => issue.code === "term" || issue.code === "scene");
  return review?.issues.length ? review.issues : gameTextSemanticIssues(entry, target, terms);
}

export function pendingFormalGameTextReview(entry: GameSemanticEntry, target: string, terms: readonly GameProjectTerm[] = []) {
  if (entry.error || !entry.translation.trim() || entry.translationTarget && entry.translationTarget !== target || gameTextManuallyConfirmed(entry, target)) return;
  const review = currentGameSemanticReview(entry, target);
  const issues = outstandingGameSemanticIssues(entry, target, terms);
  if (review?.state === "uncertain") return { kind: "manual" as const, issues };
  if (review?.state === "failed") return { kind: "retry" as const, issues };
  if (issues.length) return { kind: "unreviewed" as const, issues };
}

export function gameTextReviewQueue(value: Pick<GameTextProject, "entries" | "sceneTranslations" | "glossary"> | null,
  options: Pick<GameTextOptions, "kind" | "target" | "semanticReview" | "sceneAware">) {
  const queue = { unreviewed: 0, retry: 0, manual: 0, manualIds: new Set<string>() };
  if (!value || options.kind === "engine") return queue;
  const parents = new Map(value.entries.filter(entry => entry.selected).map(entry => [entry.source, entry]));
  const count = (entry: GameSemanticEntry, id: string) => {
    if (options.semanticReview === false && !entry.sceneContextPending) return;
    const pending = pendingFormalGameTextReview(entry, options.target, value.glossary);
    if (!pending) return;
    queue[pending.kind]++;
    if (pending.kind === "manual") queue.manualIds.add(id);
  };
  const scoped = new Set<string>();
  if (options.sceneAware !== false) for (const scene of value.sceneTranslations ?? []) {
    const parent = parents.get(scene.source);
    if (!parent || scene.target !== options.target) continue;
    scoped.add(scene.source);
    count({ ...parent, translation: scene.translation, translationTarget: scene.target, error: scene.error,
      semanticReview: scene.semanticReview, sceneContextPending: !scene.contextKnown }, parent.id);
  }
  for (const entry of parents.values()) if (!scoped.has(entry.source))
    count({ ...entry, sceneContextPending: options.sceneAware !== false && (entry.dialoguePositions?.length ?? 0) > 1 }, entry.id);
  return queue;
}
