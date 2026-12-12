import type { UnityEntry } from "./unityOffline";
import { gameBracketIssue } from "./gameTextStructure";
import { gameFormatTokens, gameJapaneseTextIssue, gameSpeakerNames, gameTermAtBoundary } from "./gameDisplayText";

export type GameProjectTerm = { src: string; dst: string; target: string };
type Term = { src: string; dst: string; enabled?: boolean; info?: string };
type GlossarySource = { src: string };
type GlossaryNode = { children: Map<string, GlossaryNode>; indices?: number[] };
const glossaryIndexes = new WeakMap<readonly GlossarySource[], GlossaryNode>();

function glossaryIndex(terms: readonly GlossarySource[]) {
  const existing = glossaryIndexes.get(terms);
  if (existing) return existing;
  const root: GlossaryNode = { children: new Map() };
  terms.forEach(({ src }, index) => {
    let node = root;
    for (let offset = 0; offset < src.length; offset++) {
      const char = src[offset];
      let child = node.children.get(char);
      if (!child) {
        child = { children: new Map() };
        node.children.set(char, child);
      }
      node = child;
    }
    (node.indices ??= []).push(index);
  });
  glossaryIndexes.set(terms, root);
  return root;
}

/** Returns all matching rows, including overlapping terms, in glossary order. */
export function matchingGameGlossary<T extends GlossarySource>(terms: readonly T[], sources: readonly string[], minSubstringLength = 0): T[] {
  if (!terms.length || !sources.length) return [];
  const root = glossaryIndex(terms);
  const matched = new Set<number>();
  const add = (node: GlossaryNode) => node.indices?.forEach(index => matched.add(index));
  if (minSubstringLength === 0) add(root);
  for (const source of sources) {
    for (let start = 0; start < source.length; start++) {
      let node = root;
      for (let end = start; end < source.length; end++) {
        const child = node.children.get(source[end]);
        if (!child) break;
        node = child;
        if (end - start + 1 >= minSubstringLength && node.indices) add(node);
      }
    }
    if (minSubstringLength) {
      const trimmed = source.trim();
      if (trimmed.length < minSubstringLength) {
        let node: GlossaryNode | undefined = root;
        for (let offset = 0; node && offset < trimmed.length; offset++) node = node.children.get(trimmed[offset]);
        if (node) add(node);
      }
    }
  }
  return [...matched].sort((a, b) => a - b).map(index => terms[index]);
}

/** Enforce only the longest applicable term at each position, outside formatting codes. */
export function requiredGameGlossary(terms: readonly GameProjectTerm[], source: string, target: string) {
  if (!terms.length) return [];
  const root = glossaryIndex(terms);
  const required = new Set<GameProjectTerm>();
  const body = source.replace(gameFormatTokens(), "\0");
  for (const part of [...body.split("\0"), ...gameSpeakerNames(source)]) {
    for (let start = 0; start < part.length;) {
      let node = root;
      let longest: GameProjectTerm | undefined;
      for (let end = start; end < part.length; end++) {
        const child = node.children.get(part[end]);
        if (!child) break;
        node = child;
        const index = node.indices?.find(i => terms[i].target === target);
        if (index === undefined) continue;
        const term = terms[index];
        if ((term.src.length >= 2 || part.trim() === term.src) && gameTermAtBoundary(part, start, term.src)) longest = term;
      }
      if (longest) required.add(longest);
      start += longest?.src.length ?? 1;
    }
  }
  return [...required];
}

export function gameProjectTermProblem(term: GameProjectTerm) {
  if (!term.src.trim() || !term.dst.trim()) return "请填写原词和译名";
  if (/[\r\n]/.test(term.src + term.dst)) return "词表用于名称或短语，请保持单行";
  if (term.src.match(gameFormatTokens())?.length || term.dst.match(gameFormatTokens())?.length) return "词条不要包含控制指令或动态参数";
  if (gameBracketIssue(term.src) || gameBracketIssue(term.dst)) return "词条的括号或引号需要配对";
  return "";
}

export function mergeGameGlossary(global: string | Term[] | undefined, project: readonly GameProjectTerm[], target: string) {
  const values: Term[] = typeof global === "string" ? JSON.parse(global || "[]") : global || [];
  const merged = new Map(values.filter(term => term.enabled !== false && term.src?.trim() && term.dst?.trim()).map(term => [term.src.trim(), { ...term, src: term.src.trim(), dst: term.dst.trim() }]));
  for (const term of project) if (term.target === target && !gameProjectTermProblem(term)) merged.set(term.src.trim(), { src: term.src.trim(), dst: term.dst.trim() });
  return [...merged.values()];
}

export function gameGlossaryCandidates(entries: readonly (UnityEntry & { rpgTerm?: boolean })[], target: string) {
  const values = new Map<string, GameProjectTerm>();
  for (const entry of entries) {
    if ((!entry.rpgTextKind || entry.rpgTextKind === "interface" && !entry.rpgTerm) || entry.error || !entry.translation.trim() || entry.source.length > 64) continue;
    const term = { src: entry.source.trim(), dst: entry.translation.trim(), target };
    if (!gameProjectTermProblem(term) && !gameJapaneseTextIssue(term.src, term.dst, target)) values.set(term.src, term);
  }
  return [...values.values()];
}
