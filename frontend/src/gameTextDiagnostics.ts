import { gameChineseConverter, gameFormatTokens, withoutGameSpeakerNames } from "./gameDisplayText";
import { gameBracketDifferenceSpans } from "./gameTextStructure";
import { gameTranslationHeading, translationLiteralSpans, type TranslationMarks } from "./translationCandidate";
import type { UnityEntry } from "./unityOffline";

/** Locates differences that can still be verified from an older failure record. */
export function gameTextFailureMarks(source: string, candidate: string, reason: string): TranslationMarks {
  const heading = gameTranslationHeading(source, candidate);
  if (heading) return { candidate: [{ start: heading.indexOf(heading.trim()), end: heading.trimEnd().length }] };
  const maskControls = (text: string) => text.replace(gameFormatTokens(), token => " ".repeat(token.length));
  if (/括号|引用/u.test(reason)) return gameBracketDifferenceSpans(maskControls(source), maskControls(candidate));
  if (/日文/u.test(reason)) return { candidate: [...maskControls(candidate).matchAll(/[\p{Script=Hiragana}\p{Script=Katakana}]+/gu)]
    .map(match => ({ start: match.index, end: match.index + match[0].length })) };
  if (!/参数|控制符|占位符|格式标记/u.test(reason) || !candidate) return {};
  const tokens = (text: string) => [...text.matchAll(gameFormatTokens())].map(match => ({ token: withoutGameSpeakerNames(match[0]),
    start: match.index, end: match.index + match[0].length }));
  const left = tokens(source), right = tokens(candidate);
  const unmatched = (from: typeof left, against: typeof left) => {
    const counts = new Map<string, number>();
    for (const { token } of against) counts.set(token, (counts.get(token) || 0) + 1);
    return from.flatMap(({ token, start, end }) => {
      const count = counts.get(token) || 0;
      if (!count) return [{ start, end }];
      counts.set(token, count - 1);
      return [];
    });
  };
  return { source: unmatched(left, right), candidate: unmatched(right, left) };
}

export async function gameLegacyTermVariantMarks(source: string, candidate: string, target: string, entries: readonly UnityEntry[]): Promise<TranslationMarks> {
  if (target !== "zh-CN") return {};
  const simplify = await gameChineseConverter(target);
  const pairs = entries.flatMap(entry => {
    if (!entry.rpgTextKind || entry.error || !entry.translation.trim() || entry.translationTarget && entry.translationTarget !== target) return [];
    const term = entry.source.trim(), old = entry.translation.trim();
    if (term.length < 2 || !source.includes(term) || candidate.includes(old)) return [];
    const simple = simplify(old);
    return simple !== old && candidate.includes(simple) ? [{ term, simple }] : [];
  });
  return { source: translationLiteralSpans(source, pairs.map(pair => pair.term)), candidate: translationLiteralSpans(candidate, pairs.map(pair => pair.simple)) };
}
