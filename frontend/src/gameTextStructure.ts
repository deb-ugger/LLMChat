import type { TranslationMarks } from "./translationCandidate";

export const gameBracketPairs = new Map(["()", "[]", "{}", "（）", "［］", "｛｝", "【】", "〔〕", "〈〉", "《》", "「」", "『』", "〖〗", "〘〙", "〚〛", "“”", "‘’"].map(pair => [pair[0], pair[1]]));
export const gameBracketEnds = new Set(gameBracketPairs.values());

type BracketMark = { symbol: string; index: number; opening: boolean };
const quoteSymbols = new Set(['"', "'", "“", "”", "‘", "’", "「", "」", "『", "』"]);
const bracketWidth = new Map([["（", "("], ["）", ")"], ["［", "["], ["］", "]"], ["｛", "{"], ["｝", "}"]]);
const structureOf = (marks: BracketMark[]) => marks.map(mark => quoteSymbols.has(mark.symbol)
  ? mark.opening ? "“" : "”" : bracketWidth.get(mark.symbol) || mark.symbol).join("");

function readBrackets(text: string, compatibleStyles = false, sourceMarks?: BracketMark[]) {
  const stack: { close: string; open: string; position: number; index: number }[] = [];
  const marks: BracketMark[] = [];
  let position = 0, index = 0;
  for (const char of text) {
    position++;
    const at = index; index += char.length;
    if (char === '"' || char === "'" || char === "’") {
      let slashes = 0;
      for (let before = at - 1; before >= 0 && text[before] === "\\"; before--) slashes++;
      if (slashes % 2) continue;
      const previous = text[at - 1] || "", next = text[index] || "";
      const expected = stack.at(-1)?.close;
      const sourceMark = sourceMarks?.[marks.length];
      const closesQuote = expected === char || !!(sourceMark && !sourceMark.opening &&
        quoteSymbols.has(sourceMark.symbol) && expected && quoteSymbols.has(expected));
      // Apostrophes in words/possessives and inch/foot units are not quote pairs.
      if ((char === "'" || char === "’") && /[A-Za-z0-9]/.test(previous) &&
          (/[A-Za-z0-9]/.test(next) || !closesQuote && (!next || /[\s.,;:!?]/.test(next)))) continue;
      if (char === '"' && !closesQuote && /[0-9]/.test(previous) && (!next || /[\s.,;:!?]/.test(next))) continue;
      if (char === '"' || char === "'") {
        marks.push({ symbol: char, index: at, opening: !closesQuote });
        if (closesQuote) stack.pop(); else stack.push({ close: char, open: char, position, index: at });
        continue;
      }
    }
    const close = gameBracketPairs.get(char);
    if (close) {
      marks.push({ symbol: char, index: at, opening: true });
      stack.push({ close, open: char, position, index: at });
    }
    else if (gameBracketEnds.has(char)) {
      const expected = stack.pop();
      if (!expected) return { marks, issueIndex: at, issue: `第 ${position} 字多出右括号「${char}」` };
      const sameStyleFamily = quoteSymbols.has(expected.close) && quoteSymbols.has(char) ||
        (bracketWidth.get(expected.close) || expected.close) === (bracketWidth.get(char) || char);
      if (expected.close !== char && !(compatibleStyles && sameStyleFamily))
        return { marks, issueIndex: at, issue: `第 ${position} 字括号错配，应为「${expected.close}」，实际为「${char}」` };
      marks.push({ symbol: char, index: at, opening: false });
    }
  }
  const unclosed = stack.at(-1);
  return { marks, issueIndex: unclosed?.index, issue: unclosed ? `第 ${unclosed.position} 字「${unclosed.open}」缺少配对的「${unclosed.close}」` : "" };
}

function readTranslatedBrackets(translation: string, sourceMarks: BracketMark[]) {
  const parsed = readBrackets(translation, true);
  if (!parsed.issue && structureOf(parsed.marks) === structureOf(sourceMarks)) return parsed;
  // Use the source structure to disambiguate straight closers after a styled opener.
  const mixed = readBrackets(translation, true, sourceMarks);
  return !mixed.issue && structureOf(mixed.marks) === structureOf(sourceMarks) ? mixed : parsed;
}

export function gameBracketIssue(text: string) {
  return readBrackets(text).issue;
}

export function gameBracketProblem(source: string, translation: string) {
  const original = readBrackets(source);
  if (original.issue) return "";
  const translated = readTranslatedBrackets(translation, original.marks);
  if (translated.issue) return "译文括号或引用未成对：" + translated.issue;
  if (structureOf(original.marks) === structureOf(translated.marks)) return "";
  const expected = original.marks.map(mark => mark.symbol).join(""), actual = translated.marks.map(mark => mark.symbol).join("");
  return `译文括号或引用类型、数量或嵌套与原文不一致：应为「${expected || "无"}」，当前为「${actual || "无"}」`;
}

export function gameBracketDifferenceSpans(source: string, translation: string): TranslationMarks {
  const original = readBrackets(source);
  if (original.issue) return {};
  const translated = readTranslatedBrackets(translation, original.marks);
  if (translated.issueIndex !== undefined) return { candidate: [{ start: translated.issueIndex, end: translated.issueIndex + 1 }] };
  const expected = structureOf(original.marks), actual = structureOf(translated.marks);
  if (expected === actual) return {};
  let start = 0, sourceEnd = expected.length, candidateEnd = actual.length;
  while (start < sourceEnd && start < candidateEnd && expected[start] === actual[start]) start++;
  while (sourceEnd > start && candidateEnd > start && expected[sourceEnd - 1] === actual[candidateEnd - 1]) {
    sourceEnd--; candidateEnd--;
  }
  const span = ({ index, symbol }: BracketMark) => ({ start: index, end: index + symbol.length });
  return { source: original.marks.slice(start, sourceEnd).map(span), candidate: translated.marks.slice(start, candidateEnd).map(span) };
}

/** Restore source glyphs only when pairing, nesting and bracket families agree. */
export function restoreGameBracketStyle(source: string, translation: string) {
  const original = readBrackets(source);
  if (original.issue) return translation;
  const translated = readTranslatedBrackets(translation, original.marks);
  if (translated.issue || structureOf(original.marks) !== structureOf(translated.marks)) return translation;
  let result = "", offset = 0;
  translated.marks.forEach((mark, index) => {
    result += translation.slice(offset, mark.index) + original.marks[index].symbol;
    offset = mark.index + mark.symbol.length;
  });
  return result + translation.slice(offset);
}

/** Remove newly added quotation glyphs only when every original bracket still matches. */
export function removeAddedGameQuotes(source: string, translation: string) {
  const original = readBrackets(source), translated = readBrackets(translation, true);
  if (original.issue || translated.issue || original.marks.some(mark => quoteSymbols.has(mark.symbol))) return translation;
  const quotes = translated.marks.filter(mark => quoteSymbols.has(mark.symbol));
  if (!quotes.length) return translation;
  let result = "", offset = 0;
  for (const mark of quotes) {
    result += translation.slice(offset, mark.index);
    offset = mark.index + mark.symbol.length;
  }
  result += translation.slice(offset);
  return gameBracketProblem(source, result) ? translation : result;
}

export function protectGameQuoteBoundaries(text: string, protect: (quote: string) => string) {
  const brackets = readBrackets(text);
  if (brackets.issue) return text;
  let result = "", offset = 0;
  for (const { symbol, index } of brackets.marks) {
    if (!quoteSymbols.has(symbol)) continue;
    result += text.slice(offset, index) + protect(symbol);
    offset = index + symbol.length;
  }
  return result + text.slice(offset);
}

/** A quoted group containing format markers must stay in one translation request. */
export function splitGameTranslationSpans(text: string) {
  const brackets = readBrackets(text);
  if (brackets.issue) return [text];
  const spans: string[] = [];
  let current = "", position = 0, markIndex = 0, depth = 0;
  for (const match of text.matchAll(/\{LLMCHAT_FORMAT_\d+\}/g)) {
    current += text.slice(position, match.index);
    while (markIndex < brackets.marks.length && brackets.marks[markIndex].index < match.index!) {
      depth += brackets.marks[markIndex++].opening ? 1 : -1;
    }
    if (!depth) {
      if (current) spans.push(current);
      current = ""; spans.push(match[0]);
    } else current += match[0];
    position = match.index! + match[0].length;
  }
  current += text.slice(position);
  if (current) spans.push(current);
  return spans;
}
