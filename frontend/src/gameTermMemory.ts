import type { UnityEntry } from "./unityOffline";
type TermEntry = UnityEntry & { rpgTerm?: boolean };
import { gameTextNeedsNoTranslation, gameSpeakerNames, gameControlSignature, withoutGameSpeakerNames, gameChineseConverter, gameFormatTokens, hasGameJapaneseText } from "./gameDisplayText";
import { unityTranslationProblem } from "./unityTokens";
import { GAME_RESOURCE_LABELS, isGameDialogue } from "./gameTranslationContext";
import { gameBracketProblem } from "./gameTextStructure";
import { RejectedTranslationError, unwrapGameTranslation } from "./translationCandidate";

type Term = { src: string; dst: string; enabled?: boolean };
type TranslateTerm = (name: string, context: string, repairInstruction?: string) => Promise<string>;
const literal = (name: string) => /\p{L}/u.test(name) && !/[\\{}<>]/.test(name);
const bodyText = (text: string) => text.replace(gameFormatTokens(), "");
const matchesTarget = (name: string, target: string) => target.startsWith("zh") ? /\p{Script=Han}/u.test(name) && !hasGameJapaneseText(name) && !/\p{Script=Hangul}/u.test(name)
  : target === "en" ? /\p{Script=Latin}/u.test(name) && !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(name)
  : target === "ja" ? /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(name) : target === "ko" && /\p{Script=Hangul}/u.test(name);
function termTranslationProblem(source: string, value: string, target: string) {
  const structure = unityTranslationProblem(source, value);
  if (structure) return structure;
  if (!literal(value) || /[\r\n]/.test(value)) return "返回内容不是单行译名";
  const brackets = gameBracketProblem(source, value);
  if (brackets) return brackets;
  return /^(zh|ja|ko|en)(?:-|$)/.test(target) && !matchesTarget(value, target) ? "译名未完整译为目标语言" : "";
}
const validTranslation = (source: string, value: string, target: string) => !termTranslationProblem(source, value, target);

async function translateGameTerm(name: string, context: string, target: string,
  translate: TranslateTerm, signal: AbortSignal) {
  let issue: string;
  try {
    const value = unwrapGameTranslation(name, await translate(name, context)).trim();
    issue = termTranslationProblem(name, value, target);
    if (!issue) return value;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!(error instanceof RejectedTranslationError) && !/译文仍含日文|译文括号或引用|译文缺少正文|占位符、转义或富文本标签发生变化|译文混入了参考语境/u.test(message)) throw error;
    issue = message;
  }
  signal.throwIfAborted();
  const instruction = "把可翻译的词语完整译为目标语言，保留原有括号及必要的英文标识。" +
    (target.startsWith("zh") ? "日语专名没有通行译名时，用中文意译或音译正文，不保留日语假名。" : "") +
    "只输出一行译名。";
  const value = unwrapGameTranslation(name, await translate(name, `文本用途：确定游戏术语或角色的译名。上次译名未通过校验（${issue}）。`, instruction)).trim();
  const problem = termTranslationProblem(name, value, target);
  if (problem) throw new Error("模型返回的译名无效：" + problem);
  return value;
}

const termMemoryKey = (scope: string, target: string) => "llmchat-game-term-memory:v1:" + JSON.stringify([scope.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase(), target]);

export function clearGameTermMemory(scope: string, target: string) {
  try { localStorage.removeItem(termMemoryKey(scope, target)); }
  catch (error) { throw new Error("清理工程术语缓存失败：" + String(error)); }
}

function openTermMemory(scope: string | undefined, target: string) {
  const key = scope ? termMemoryKey(scope, target) : undefined;
  let memory = new Map<string, string>();
  if (key) {
    try {
      const saved = JSON.parse(localStorage.getItem(key) || "{}");
      if (!saved || typeof saved !== "object" || Array.isArray(saved)) throw new Error("缓存格式无效");
      memory = new Map(Object.entries(saved) as [string, string][]);
    } catch (error) { throw new Error("读取工程术语缓存失败：" + String(error)); }
  }
  return {
    get: (name: string) => {
      const value = memory.get(name);
      return typeof value === "string" && validTranslation(name, value, target) ? value : undefined;
    },
    save: (name: string, value: string) => {
      if (!key || memory.get(name) === value) return;
      memory.set(name, value);
      try { localStorage.setItem(key, JSON.stringify(Object.fromEntries(memory))); }
      catch (error) { throw new Error("保存工程术语缓存失败：" + String(error)); }
    },
  };
}

/** Prepare a game-local, target-specific dictionary before concurrent dialogue requests. */
export async function prepareGameTerms(selected: TermEntry[], references: TermEntry[], target: string, glossary: string | Term[] | undefined,
  translate: TranslateTerm, signal: AbortSignal, progress?: (detail: string, completed: number, total: number) => void, memoryScope?: string, reuseReferences = true) {
  signal.throwIfAborted();
  progress?.("正在从插件姓名框和游戏数据库收集术语", 0, 0);
  const terms = new Map<string, string>();
  const issues = new Map<string, string>();
  const configured: Term[] = typeof glossary === "string" ? JSON.parse(glossary || "[]") : glossary || [];
  for (const term of configured) if (term.enabled !== false && term.src?.trim() && term.dst?.trim()) terms.set(term.src.trim(), term.dst.trim());
  const requested = new Map<string, string>();
  const add = (name: string, context: string, character = false) => {
    if (literal(name) && !gameTextNeedsNoTranslation(character ? `\\nc<${name}>` : name, target) && !terms.has(name) && !requested.has(name)) requested.set(name, context);
  };
  for (const entry of selected) for (const name of gameSpeakerNames(entry.source)) {
    add(name, `文本用途：角色名或称呼。首次所见对白：${bodyText(entry.source).trim().slice(0, 240)}`, true);
  }
  if (selected.length) {
    const bodies = selected.map(entry => bodyText(entry.source)).join("\u0000");
    const knownNames = new Set(references.flatMap(entry => gameSpeakerNames(entry.source)));
    for (const name of knownNames)
      if (name.length >= 2 && bodies.includes(name)) add(name, "文本用途：对白中出现的已知角色名。", true);
    const selectedSources = new Set(selected.map(entry => entry.source));
    for (const entry of references) {
      const kind = entry.rpgTextKind;
      const term = entry.source.trim();
      if (kind && (kind !== "interface" || entry.rpgTerm) && (selectedSources.has(entry.source) || term.length >= 2 && bodies.includes(term)))
        add(term, `文本用途：${GAME_RESOURCE_LABELS[kind]}。只输出该术语的译名。`, kind === "character");
    }
  }
  if (!requested.size) {
    progress?.("术语已就绪", 0, 0);
    return { terms, issues };
  }
  const convert = await gameChineseConverter(target);
  const memory = openTermMemory(memoryScope, target);
  progress?.(`已收集 ${requested.size} 个不同术语，正在匹配工程已有译名`, 0, requested.size);
  const votes = new Map<string, Map<string, { count: number; positions: string[] }>>();
  for (const entry of reuseReferences ? references : []) {
    if (entry.error || !entry.translation || entry.translationTarget && entry.translationTarget !== target) continue;
    const term = entry.rpgTextKind && (entry.rpgTextKind !== "interface" || entry.rpgTerm) && !isGameDialogue(entry.source, entry);
    const original = term ? [entry.source.trim()] : gameSpeakerNames(entry.source);
    if (!original.some(name => requested.has(name))) continue;
    if (gameControlSignature(entry.source) !== gameControlSignature(entry.translation) || unityTranslationProblem(withoutGameSpeakerNames(entry.source), withoutGameSpeakerNames(entry.translation))) continue;
    const translated = term ? [entry.translation.trim()] : gameSpeakerNames(entry.translation);
    if (original.length !== translated.length) continue;
    original.forEach((name, index) => {
      const originalValue = translated[index];
      if (!requested.has(name) || !validTranslation(name, originalValue, target)) return;
      const value = convert(originalValue);
      const choices = votes.get(name) || new Map<string, { count: number; positions: string[] }>();
      const choice = choices.get(value) || { count: 0, positions: [] };
      choice.count++;
      if (choice.positions.length < 3) choice.positions.push("#" + entry.id);
      choices.set(value, choice);
      votes.set(name, choices);
    });
  }
  for (const [name, choices] of votes) {
    if (choices.size === 1) terms.set(name, choices.keys().next().value!);
    else {
      const candidates = [...choices].sort((a, b) => b[1].count - a[1].count)
        .map(([value, choice]) => `「${value}」${choice.count} 处（${choice.positions.join("、")}）`);
      issues.set(name, `术语「${name}」有多个译名，${candidates.join("，")}。请在术语表确认后重试。`);
    }
  }
  for (const name of requested.keys()) {
    if (issues.has(name)) continue;
    if (!terms.has(name)) {
      const remembered = memory.get(name);
      if (remembered) terms.set(name, convert(remembered));
    }
    const translation = terms.get(name);
    if (translation) memory.save(name, translation);
  }
  const pending = [...requested].filter(([name]) => !terms.has(name) && !issues.has(name));
  const reusedNames = [...requested.keys()].filter(name => terms.has(name)).length;
  const totalNames = requested.size;
  let completedNames = reusedNames + issues.size;
  progress?.(`术语共 ${totalNames} 个：复用 ${reusedNames} 个，待确定 ${pending.length} 个${issues.size ? `，冲突 ${issues.size} 个` : ""}`, completedNames, totalNames);
  for (let offset = 0; offset < pending.length; offset += 4) {
    const settled = await Promise.allSettled(pending.slice(offset, offset + 4).map(async ([name, context]) => {
      signal.throwIfAborted();
      progress?.(`正在确定术语：${name}`, completedNames, totalNames);
      let value: string;
      try {
        value = convert(await translateGameTerm(name, context, target, translate, signal));
      } catch (error) {
        signal.throwIfAborted();
        issues.set(name, `确定译名「${name}」失败：${error instanceof Error ? error.message : String(error)}`);
        progress?.(`术语待处理：${name}`, ++completedNames, totalNames);
        return;
      }
      terms.set(name, value);
      memory.save(name, value);
      signal.throwIfAborted();
      progress?.(`术语已确定：${name} → ${value}`, ++completedNames, totalNames);
    }));
    signal.throwIfAborted();
    const failedWrite = settled.find(result => result.status === "rejected");
    if (failedWrite?.status === "rejected") throw failedWrite.reason;
  }
  return { terms, issues };
}

export function gameTermProblem(source: string, issues: ReadonlyMap<string, string>) {
  if (!issues.size) return undefined;
  const names = gameSpeakerNames(source), body = bodyText(source);
  const messages = [...new Set([...issues].filter(([name]) => names.includes(name) || body.trim() === name).map(([, problem]) => problem))];
  return messages.length ? messages.join("。") : undefined;
}
