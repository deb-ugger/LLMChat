import { unityTranslationTokens, unityTranslationProblem, TRANSLATION_PROMPT_LEAK } from "./unityTokens";
import type { UnityEntry } from "./unityOffline";
import { gameBracketIssue, gameBracketProblem, protectGameQuoteBoundaries, removeAddedGameQuotes, restoreGameBracketStyle, splitGameTranslationSpans } from "./gameTextStructure";
import { gameParameterContext, knownGameSystemTranslation, semanticGameParameter } from "./gameTextParameters";
import { unwrapGameTranslation, RejectedTranslationError, translationLiteralSpans, type TranslationMarks } from "./translationCandidate";

const controls = String.raw`\\(?:[A-Za-z]+(?:\[[^\]\r\n]*\]|<[^>\r\n]*>)?|[.!|^><{}$\\])`;
const speaker = String.raw`\\(?:n[1-5]?|nc|nr|name|speaker)<([^>\r\n]*)>`;
const rpgArguments = String.raw`%[1-9]\d*(?![\d$])`;
const rpgConditions = String.raw`(?:if|en)\([^)\r\n]+\)`;
const termPatterns = new WeakMap<ReadonlyMap<string, string>, RegExp | null>();
const formats = () => new RegExp(`${speaker.replace("([^>", "(?:[^>")}|${controls}|${rpgConditions}|${unityTranslationTokens().source}|${rpgArguments}`, "gi");
export const gameFormatTokens = formats;
type GameChineseConverter = (text: string, exactTerms?: readonly string[]) => string;
let simplifiedChinese: Promise<GameChineseConverter> | undefined;

export async function gameChineseConverter(target: string): Promise<GameChineseConverter> {
  if (target !== "zh-CN") return text => text;
  return simplifiedChinese ??= import("opencc-js").then(({ Converter }) => {
    const simplify = Converter({ from: "t", to: "cn" });
    const speakerToken = new RegExp(`^${speaker}$`, "i");
    return (text, exactTerms = []) => {
      const terms = [...new Set(exactTerms)].filter(term => term && simplify(term) !== term).sort((a, b) => b.length - a.length);
      const termPattern = terms.length ? new RegExp(terms.map(term => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gu") : null;
      const convert = (value: string) => {
        if (!termPattern) return simplify(value);
        let result = "", offset = 0;
        for (const match of value.matchAll(termPattern)) {
          result += simplify(value.slice(offset, match.index)) + match[0];
          offset = match.index + match[0].length;
        }
        return result + simplify(value.slice(offset));
      };
      let result = "", offset = 0;
      for (const match of text.matchAll(formats())) {
        const token = match[0], name = speakerToken.exec(token)?.[1];
        result += convert(text.slice(offset, match.index)) + (name === undefined ? token : token.slice(0, token.indexOf("<") + 1) + convert(name) + ">");
        offset = match.index + token.length;
      }
      return result + convert(text.slice(offset));
    };
  });
}
export const gameSpeakerNames = (text: string) => [...text.matchAll(new RegExp(speaker, "gi"))].map(match => match[1].trim());
const identifiers = /\b(?:[A-Za-z]{1,6}\d+|\d+[A-Za-z]{1,6})\b/g;
const japaneseOnlyHan = /[撃戦闘剣仮変黒発録経闇髪楽続読売覚気顔対価]/u;
const japaneseKana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const chineseResidueInstruction = "把可译的日文正文和姓名转为中文。拟声词和拉长的语气音也用自然中文表达，保留语气与节奏，不把日文假名原样留在译文里。";
const noJapaneseSubjects: ReadonlyMap<string, string> = new Map();
const rpgStatLabel = /^(?:HP|MP|TP|EXP|LV)(?:[ \t\u3000]*[★☆]+)?$/i;
function languageText(source: string, names = true) {
  return source.replace(new RegExp(speaker, "gi"), names ? "$1" : "").replace(formats(), "").replace(identifiers, "").trim();
}

export function hasGameJapaneseText(source: string) {
  const visible = languageText(source);
  return japaneseKana.test(visible) || japaneseOnlyHan.test(visible);
}

export function gameJapaneseTextIssue(source: string, translation: string, target: string) {
  if (!translation.trim() || !target.startsWith("zh") || !hasGameJapaneseText(source)) return "";
  const visible = languageText(translation).replace(/[っッー]/g, "");
  return japaneseKana.test(visible) || japaneseOnlyHan.test(visible) ? "译文仍含日文，请检查正文和说话人姓名" : "";
}

/** Reuse a subject form only when the standalone term and separate accepted sentences agree. */
export function confirmedGameJapaneseSubjects(entries: readonly GameTextWithSavedResult[], target: string) {
  const subjects = new Map<string, string>();
  if (!target.startsWith("zh")) return subjects;
  const standalone = new Map<string, string>();
  const uses = new Map<string, Map<string, string>>();
  for (const entry of entries) {
    if (!hasAcceptedGameTextTranslation(entry, target)) continue;
    const source = languageText(entry.source, false), translation = languageText(entry.translation, false);
    if (/^([\p{Script=Katakana}ー]+)\1$/u.test(source) && /^\p{Script=Han}+$/u.test(translation)) {
      const previous = standalone.get(source);
      standalone.set(source, previous === undefined || previous === translation ? translation : "");
    }
    const subject = /^(([\p{Script=Katakana}ー]+)\2)[がはも]/u.exec(source)?.[1];
    if (!subject) continue;
    const found = uses.get(subject) ?? new Map<string, string>();
    const label = /^(\p{Script=Han})\1/u.exec(translation)?.[0] ?? "";
    const previous = found.get(source);
    found.set(source, previous === undefined || previous === label ? label : "");
    uses.set(subject, found);
  }
  for (const [term, translations] of uses) {
    const variations = new Set(translations.values());
    const subject = [...variations][0];
    if (translations.size >= 2 && variations.size === 1 && subject && standalone.get(term)?.startsWith(subject))
      subjects.set(term, subject);
  }
  return subjects;
}

export function repairGameJapaneseResidue(source: string, translation: string, target: string, subjects: ReadonlyMap<string, string>) {
  if (!japaneseKana.test(translation) || !gameJapaneseTextIssue(source, translation, target) ||
      source.normalize("NFKC").trim() === translation.normalize("NFKC").trim() ||
      !/\p{Script=Han}/u.test(languageText(translation, false))) return translation;
  const original = languageText(source, false);
  const originalLines = original.split(/\r\n|\r|\n/).map(line => line.trimStart());
  const sounds: Record<string, string> = { "ぁ": "啊", "ァ": "啊", "ぃ": "咿", "ィ": "咿", "ぇ": "诶", "ェ": "诶", "ぉ": "哦", "ォ": "哦",
    "ぅ": target === "zh-TW" ? "嗚" : "呜", "ゥ": target === "zh-TW" ? "嗚" : "呜", "っ": "…", "ッ": "…" };
  const repairText = (text: string, offset: number) => text.replace(/[\p{Script=Hiragana}\p{Script=Katakana}ー][\p{Script=Hiragana}\p{Script=Katakana}ー\u3099-\u309c]*/gu,
    (kana: string, index: number) => {
      const subject = subjects.get(kana);
      if (subject && originalLines.some(line => line.startsWith(kana) && /[がはも]/u.test(line[kana.length] ?? ""))) {
        const position = offset + index;
        const start = Math.max(translation.lastIndexOf("\n", position - 1), translation.lastIndexOf("\r", position - 1)) + 1;
        if (!languageText(translation.slice(start, position), false)) return subject;
      }
      const sound = kana.replace(/[\u3099-\u309c]/gu, "");
      if (!sound || ![...sound].every(char => Object.hasOwn(sounds, char)) || !original.includes(sound)) return kana;
      const next = translation[offset + index + kana.length];
      return !next || /[\s\p{P}\p{S}]/u.test(next) ? [...sound].map(char => sounds[char]).join("") : kana;
    });
  let repaired = "", offset = 0;
  for (const match of translation.matchAll(formats())) {
    repaired += repairText(translation.slice(offset, match.index), offset) + match[0];
    offset = match.index + match[0].length;
  }
  return repaired + repairText(translation.slice(offset), offset);
}

export function gameImageJapaneseTextIssue(source: string, translation: string, target?: string) {
  if (!target || !gameJapaneseTextIssue(source, translation, target)) return "";
  return source.normalize("NFKC").trim() === translation.normalize("NFKC").trim()
    ? "模型原样返回了日文，请重译此区域" : "译文仍含日文，请重译此区域";
}

const rpgSystemTranslations = new Map<string, [string, string]>([
  ["Recovery", ["%1は%2を%3回復した！", "%1恢复了%3点%2！"]],
  ["Loss", ["%1は%2を%3失った！", "%1失去了%3点%2！"]],
  ["Drain", ["%1は%2を%3消費した！", "%1被吸取了%3点%2！"]],
  ["Gain", ["%1は%2を%3獲得した！", "%1获得了%3点%2！"]],
  ["obtainExp", ["%1を%2受け取った！", "获得了%1点%2！"]],
  ["criticalToEnemy", ["会心の一撃！！", "暴击！！"]],
  ["criticalToActor", ["痛恨の一撃！！", "遭到暴击！！"]],
]);

export function translateRpgSystemMessage(entry: Pick<UnityEntry, "source" | "rpgSystemMessage"> | undefined, target: string) {
  const known = knownGameSystemTranslation(entry, target);
  if (known !== undefined) return known;
  if (!entry?.rpgSystemMessage || target !== "zh-CN") return undefined;
  const template = rpgSystemTranslations.get(entry.rpgSystemMessage.replace(/^(actor|enemy)(?=[A-Z])/, ""));
  if (!template || entry.source.trim().normalize("NFKC") !== template[0].normalize("NFKC")) return undefined;
  return entry.source.replace(/\S[\s\S]*\S|\S/, () => template[1]);
}

/** Explicit source selection requires script evidence or a declared resource locale. */
export function gameTextMatchesSource(source: string, language: string, locale?: string) {
  const selected = language.toLowerCase().replace(/_/g, "-").split("-")[0];
  if (!selected || selected === "auto" || selected === "all") return true;
  if (locale) return locale.toLowerCase().replace(/_/g, "-").split("-")[0] === selected;
  const visible = languageText(source);
  switch (selected) {
    case "ja": return japaneseKana.test(visible) || japaneseOnlyHan.test(visible);
    case "ko": return /\p{Script=Hangul}/u.test(visible);
    case "zh": return /\p{Script=Han}/u.test(visible) && !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(visible);
    case "en": return /\p{Script=Latin}/u.test(visible);
    case "ru": return /\p{Script=Cyrillic}/u.test(visible);
    default: return false;
  }
}

/** Only positive language evidence can skip a request; shared Han words remain ambiguous. */
export function gameTextNeedsNoTranslation(source: string, target: string) {
  const visible = languageText(source);
  const body = languageText(source, false);
  if (!source.trim()) return false;
  if (rpgStatLabel.test(visible)) return true;
  if (!/\p{L}/u.test(visible)) return true;
  const kana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(visible);
  const hangul = /\p{Script=Hangul}/u.test(visible);
  const han = /\p{Script=Han}/u.test(visible);
  const foreign = /[\p{Script=Cyrillic}\p{Script=Arabic}]/u.test(visible);
  const latin = visible.match(/[A-Za-z]+/g) || [];
  const prose = latin.some(word => !/^(?:HP|MP|TP|EXP|LV|NPC|BGM|SE|ON|OFF|OK)$/i.test(word));
  const chinese = /(?:你[们們的好]|我[们們的]|[这這][个個里裡些]|[那哪][个個里裡]|[吗嗎么麼]|什么|什麼|已经|已經|没有|沒有|[获獲]得了|到手了|收到了|完成了|要不要|是否|请[选選按稍]|請[選按稍]|正在|保存成功|不行|不要|注意|[发發][现現]|[继繼][续續]|的[话話]|无法|無法|[呜嗚]|好[热熱]|怎[么麼]|[请請]等)/u.test(visible);
  if (target.startsWith("zh")) {
    const speakerOnly = !/\p{L}/u.test(body) && new RegExp(speaker, "i").test(source);
    const simplified = /[这们吗么没获请选认开关档读买卖钱为与体罚颤紧缩给既处门会让后从图]/u.test(visible);
    const chineseSyntax = /(?:还是|既然|这样|就得|失去意识|一边|另一边|知道是|来了|着呢|的话|太多了|太少了|(?:条件|條件|地点|地點)[：:]|之[后後前]|[你您][的已]|[这這]是)/u.test(visible);
    const hanCount = (visible.match(/\p{Script=Han}/gu) || []).length;
    const latinCount = latin.join("").length;
    // Sentence grammar distinguishes Chinese prose from ambiguous shared-Han names/labels.
    const chineseGrammar = hanCount >= 4 && /(?:[谁誰]|[啊呀哦喔嘛啦呢吧](?=[，。！？、…,.!?~～\s]|$)|真是|[都就才也又][能是有要不]|不知道|不知曉)/u.test(visible);
    const chineseEvidence = chinese || simplified || chineseSyntax || chineseGrammar;
    const chineseWithLoanwords = chineseEvidence && hanCount >= 4 && hanCount >= latinCount * .6;
    if (kana || japaneseOnlyHan.test(visible) || hangul || foreign || prose && !chineseWithLoanwords || !han || !(chineseEvidence || speakerOnly)) return false;
    // Do not skip obvious script conversion between simplified and traditional output.
    const opposite = target === "zh-TW" ? /[这们吗么没获请选认开关档读买卖钱为与体图]/u : /[這們嗎麼沒獲請選認開關檔讀買賣錢為與體圖]/u;
    return !opposite.test(visible);
  }
  if (target === "ja") return kana && !hangul && !foreign && !prose && !chinese;
  if (target === "ko") return hangul && !kana && !han && !foreign && !prose;
  if (target === "en" && !kana && !hangul && !han && !foreign) {
    const words = new Set(latin.map(word => word.toLowerCase()));
    const evidence = ["the", "you", "your", "are", "is", "with", "this", "that", "please", "would", "have"].filter(word => words.has(word)).length;
    return evidence >= 2 || /\b(?:new game|save game|load game|please wait|game over)\b/i.test(visible);
  }
  return false;
}

export function gameImageMatchesSource(text: string, source: string) {
  return gameTextMatchesSource(text, source) ||
    (source === "ja" && /\p{Script=Han}/u.test(text) &&
      !/[\p{Script=Hangul}\p{Script=Latin}\p{Script=Cyrillic}]/u.test(text) &&
      !gameImageAlreadyTarget(text, "zh-CN") && !gameImageAlreadyTarget(text, "zh-TW"));
}

export function gameImageAlreadyTarget(text: string, target: string) {
  if (gameTextNeedsNoTranslation(text, target)) return true;
  // Common simplified forms whose Japanese counterparts use a different character.
  return target === "zh-CN" && /[缚敌两弹术击伤败获归战迟]/u.test(text) &&
    !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text);
}

export function gameImageRegionLanguageFilter(source: string, target: string, onlySource: boolean, skipTarget: boolean) {
  return (text: string) => (!onlySource || gameImageMatchesSource(text, source)) &&
    (!skipTarget || !gameImageAlreadyTarget(text, target));
}

export function rpgTextControlProblem(source: string, translation: string) {
  const signature = (value: string) => JSON.stringify([...value.matchAll(formats())]
    .map(match => match[0])
    .filter(token => /^%[1-9]\d*$/.test(token) || /^(?:if|en)\(/i.test(token)).sort());
  return signature(source) === signature(translation) ? "" : "RPG 参数或选项条件发生变化";
}

export function gameDisplayTextProblem(source: string, translated: string) {
  const body = (text: string) => text.replace(formats(), "");
  const originalNames = [...source.matchAll(new RegExp(speaker, "gi"))];
  const translatedNames = [...translated.matchAll(new RegExp(speaker, "gi"))];
  if (originalNames.some((match, index) => /\p{L}/u.test(match[1]) && translatedNames[index] && !translatedNames[index][1].trim())) return "说话人姓名尚未填写";
  const sourceBody = body(source), translatedBody = body(translated);
  // A small tsu can mark a gasp in otherwise symbolic dialogue.
  const symbolicDialogue = /[っッ]/u.test(sourceBody) && !/[\p{L}\p{N}]/u.test(sourceBody.replace(/[っッ]/gu, "")) && /[\p{P}\p{S}]/u.test(translatedBody);
  return /\p{L}/u.test(sourceBody) && !/\p{L}/u.test(translatedBody) && !symbolicDialogue ? "译文缺少正文，仅剩控制符或说话人，请重试此条" : "";
}

type GameTextWithSavedResult = UnityEntry & {
  translationResult?: { translation: string; target: string };
  importPartial?: { translation: string };
};

export function hasAcceptedGameTextTranslation(entry: GameTextWithSavedResult, target: string) {
  return entry.translationResult?.target === target && entry.translationResult.translation === entry.translation &&
    (!entry.translationTarget || entry.translationTarget === target) && !!entry.translation.trim() &&
    !entry.error && entry.importPartial?.translation !== entry.translation;
}

export function preserveTargetGameText(entries: GameTextWithSavedResult[], target: string, sourceLanguage = "auto", skipTarget = true) {
  let count = 0;
  for (const entry of entries) {
    if (hasAcceptedGameTextTranslation(entry, target)) {
      delete entry.screeningDraft;
      continue;
    }
    const outsideSource = !gameTextMatchesSource(entry.source, sourceLanguage, entry.locale);
    const alreadyTarget = skipTarget && gameTextNeedsNoTranslation(entry.source, target);
    if ((alreadyTarget || outsideSource && (!entry.translation || !!entry.error)) && (entry.translation !== entry.source || entry.error || entry.layoutDraft)) {
      entry.translation = entry.source; entry.error = ""; delete entry.layoutDraft; delete entry.screeningDraft; delete entry.rejectedTranslation; count++;
    } else {
      const result = gameTextScreeningResult(entry.source, target, sourceLanguage, skipTarget, entry.locale);
      if (!result.unchanged && result.structured && (!entry.translation.trim() || entry.translation === result.template)) {
        entry.translation = ""; entry.screeningDraft = result.template;
      } else if (result.unchanged || !result.structured) delete entry.screeningDraft;
    }
  }
  return count;
}

export function gameTextHasSpeaker(source: string) { return new RegExp(speaker, "i").test(source); }

export function gameTextScreeningResult(source: string, target: string, sourceLanguage = "auto", skipTarget = true, locale?: string) {
  const outsideSource = !gameTextMatchesSource(source, sourceLanguage, locale);
  const unchanged = outsideSource || skipTarget && gameTextNeedsNoTranslation(source, target);
  const structured = gameTextHasSpeaker(source) || /\\(?:px|py|fn|fs|c|i|v|n)(?:\[|<)/i.test(source);
  const retained: { start: number; end: number }[] = [];
  const keep = (start: number, end: number) => {
    if (end <= start) return;
    const last = retained.at(-1);
    if (last && last.end === start) last.end = end; else retained.push({ start, end });
  };
  if (!structured) return { source, unchanged, structured, retained, template: "" };
  if (unchanged) return { source, unchanged, structured, retained: source ? [{ start: 0, end: source.length }] : [], template: source };
  const body = source.replace(new RegExp(speaker, "gi"), "");
  const bodyKept = skipTarget && gameTextNeedsNoTranslation(body, target);
  const text = (start: number, end: number) => {
    const value = source.slice(start, end);
    if (!gameTextMatchesSource(value, sourceLanguage) || !/\p{L}/u.test(value) || bodyKept || skipTarget && gameTextNeedsNoTranslation(value, target)) keep(start, end);
  };
  let offset = 0;
  for (const match of source.matchAll(formats())) {
    const start = match.index!, end = start + match[0].length;
    text(offset, start);
    const name = new RegExp(`^${speaker}$`, "i").exec(match[0])?.[1];
    if (name === undefined || /[\\{}]/.test(name) || !/\p{L}/u.test(name) || skipTarget && gameTextNeedsNoTranslation(`\\nc<${name}>`, target)) keep(start, end);
    else { const nameStart = start + match[0].indexOf("<") + 1; keep(start, nameStart); keep(end - 1, end); }
    offset = end;
  }
  text(offset, source.length);
  // Preserve line breaks, indentation, code-unit offsets and full-width character spacing.
  const blank = (part: string) => [...part].map(char => /\s/u.test(char) ? char : /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(char) ? "　" : " ".repeat(char.length)).join("");
  let template = ""; offset = 0;
  for (const span of retained) { template += blank(source.slice(offset, span.start)) + source.slice(span.start, span.end); offset = span.end; }
  template += blank(source.slice(offset));
  return { source, unchanged, structured, retained, template };
}

function restoreModelFormatting(input: string, output: string) {
  const markers = new Set(input.match(/\{LLMCHAT_FORMAT_\d+\}/g));
  let value = output.replace(/[｛{]\\?(LLMCHAT_FORMAT_\d+)[｝}]/g, (whole, name: string) =>
    markers.has(`{${name}}`) ? `{${name}}` : whole);
  value = value.replace(/\{\{(LLMCHAT_FORMAT_\d+)\}\}/g, (whole, name: string) =>
    markers.has(`{${name}}`) && !input.includes(whole) ? `{${name}}` : whole);
  // Original escaped controls are still protected markers at this point.
  if (/[\r\n]/.test(input)) {
    const newline = input.includes("\r\n") ? "\r\n" : input.includes("\n") ? "\n" : "\r";
    value = value.replace(/\\+r\\+n|\\+[nr]/g, escape => input.includes(escape) ? escape : newline);
  }
  return value;
}

export function gameTermRepeated(source: string, translation: string, from: string, to: string) {
  return to.length >= 2 && source.includes(from) && !source.includes(from + from) &&
    !source.includes(to + to) && translation.includes(to + to);
}

export function gameTermAtBoundary(input: string, offset: number, term: string) {
  if (/^[A-Za-z0-9_]/.test(term) && offset > 0 && /[A-Za-z0-9_]/.test(input[offset - 1])) return false;
  if (/[A-Za-z0-9_]$/.test(term) && /[A-Za-z0-9_]/.test(input[offset + term.length] || "")) return false;
  return !/^\p{Script=Han}$/u.test(term) || input.trim() === term;
}

function prepareGameDisplayText(source: string, target: string, sourceLanguage: string, terms: ReadonlyMap<string, string>,
  skipTarget: boolean, preserveDialogueLines: boolean, preserveSemanticParameters: boolean, fixedInlineTerms = terms) {
  const appliedTerms = new Map<string, string>();
  const confirmed = terms.get(source.trim());
  if (confirmed !== undefined) {
    appliedTerms.set(source.trim(), confirmed);
    return { immediate: source.replace(/\S[\s\S]*\S|\S/, () => confirmed), appliedTerms } as const;
  }
  if (rpgStatLabel.test(languageText(source))) return { immediate: source, appliedTerms } as const;
  const speakerTerms = new Map<string, string>();
  const tokens: string[] = [];
  const semantic = new Set<number>();
  const protect = (value: string, meaningful = false) => {
    const index = tokens.push(value) - 1;
    if (meaningful && preserveSemanticParameters) semantic.add(index);
    return `{LLMCHAT_FORMAT_${index}}`;
  };
  const keepTarget = !!target && skipTarget;
  if (!gameTextMatchesSource(source, sourceLanguage) || keepTarget && gameTextNeedsNoTranslation(source, target))
    return { immediate: source, appliedTerms } as const;
  // A Chinese body with a Japanese speaker only needs the speaker translated.
  // Protect target-language runs verbatim, including their original whitespace.
  const speakers = new RegExp(speaker, "gi");
  let offset = 0, prepared = "";
  for (const match of source.matchAll(speakers)) {
    const body = source.slice(offset, match.index);
    prepared += !gameTextMatchesSource(body, sourceLanguage) || keepTarget && gameTextNeedsNoTranslation(body, target) ? protect(body, /[\p{L}\p{N}]/u.test(body)) : body;
    prepared += match[0]; offset = match.index! + match[0].length;
  }
  const remaining = source.slice(offset);
  prepared += !gameTextMatchesSource(remaining, sourceLanguage) || keepTarget && gameTextNeedsNoTranslation(remaining, target) ? protect(remaining, /[\p{L}\p{N}]/u.test(remaining)) : remaining;
  const pattern = formats();
  const structure = preserveDialogueLines ? new RegExp(pattern.source + String.raw`|[\t \u3000]*(?:\r\n|\r|\n)[\t \u3000]*`, pattern.flags) : pattern;
  const text = prepared.replace(structure, (token: string) => {
    if (/^\{LLMCHAT_FORMAT_\d+\}$/.test(token)) return token;
    const name = new RegExp(`^${speaker}$`, "i").exec(token)?.[1];
    if (name !== undefined) {
      if (/[\\{}]/.test(name)) return protect(token);
      const canonical = terms.get(name.trim());
      if (canonical !== undefined) {
        speakerTerms.set(name.trim(), canonical);
        return protect(token.slice(0, token.indexOf("<") + 1) + canonical + ">");
      }
      if (keepTarget && target.startsWith("zh") && gameTextNeedsNoTranslation(token, target)) return protect(token);
      return protect(token.slice(0, token.indexOf("<") + 1)) + name + protect(">");
    }
    return protect(token, !!semanticGameParameter(token));
  });
  // Keep delimiter fragments visible around protected controls.
  const screenedText = text.split(/(\{LLMCHAT_FORMAT_\d+\})/).map(part => /^\{LLMCHAT_FORMAT_\d+\}$/.test(part) || !keepTarget ||
    !/[\p{L}\p{N}]/u.test(part) || gameBracketIssue(part) || !gameTextNeedsNoTranslation(part, target) ? part : protect(part, true)).join("");
  // Database labels and reused names apply to standalone labels or speaker tags. Inline locks come from the configured glossary.
  let termPattern = termPatterns.get(fixedInlineTerms);
  if (termPattern === undefined) {
    const escaped = [...fixedInlineTerms].filter(([from, to]) => from !== to).map(([from]) => from)
      .sort((a, b) => b.length - a.length).map(value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    termPattern = escaped.length ? new RegExp(escaped.join("|"), "gu") : null;
    termPatterns.set(fixedInlineTerms, termPattern);
  }
  const termMarkers = new Map<string, { from: string; to: string }>();
  const protectedText = termPattern ? screenedText.split(/(\{LLMCHAT_FORMAT_\d+\})/).map(part => /^\{LLMCHAT_FORMAT_\d+\}$/.test(part) ? part : part.replace(termPattern, (term: string, offset: number, input: string) => {
    if (!gameTermAtBoundary(input, offset, term)) return term;
    const translation = fixedInlineTerms.get(term)!;
    appliedTerms.set(term, translation);
    const marker = protect(translation, true);
    termMarkers.set(marker, { from: term, to: translation });
    return marker;
  })).join("") : screenedText;
  return { tokens, semantic, appliedTerms, speakerTerms, termMarkers, protectedText };
}

export function gameDisplayTermInputs(source: string, target: string, terms: ReadonlyMap<string, string>) {
  const prepared = prepareGameDisplayText(source, target, "auto", terms, false, false, true);
  return [...(prepared.speakerTerms ?? []), ...prepared.appliedTerms];
}

type GameDisplayTranslate = (text: string, originalContext?: string, retryReason?: string, repairInstruction?: string,
  omitReferenceContext?: boolean) => Promise<string>;

export async function translateGameDisplayText(source: string, translate: GameDisplayTranslate, target = "", sourceLanguage = "auto",
  terms: ReadonlyMap<string, string> = new Map(), skipTarget = true, preserveDialogueLines = false, preserveSemanticParameters = true,
  fixedInlineTerms = terms, isolatedRetry = false, japaneseSubjects = noJapaneseSubjects) {
  const prepared = prepareGameDisplayText(source, target, sourceLanguage, terms, skipTarget, preserveDialogueLines, preserveSemanticParameters, fixedInlineTerms);
  try {
    return await translatePreparedGameText(source, translate, target, preserveDialogueLines, prepared, japaneseSubjects);
  } catch (error) {
    if (!isolatedRetry || !(error instanceof RejectedTranslationError)) throw error;
    try {
      return await translatePreparedGameText(source, translate, target, preserveDialogueLines, prepared, japaneseSubjects, error.message);
    } catch (retryError) {
      if (retryError instanceof Error && retryError.name === "AbortError") throw retryError;
      throw retryError instanceof RejectedTranslationError && retryError.candidate.trim() ? retryError : error;
    }
  }
}

/** Keep the whole body and speaker together instead of translating tag-separated fragments. */
async function translatePreparedGameText(source: string, translate: GameDisplayTranslate, target: string, preserveDialogueLines: boolean,
  prepared: ReturnType<typeof prepareGameDisplayText>, japaneseSubjects: ReadonlyMap<string, string>, isolatedReason?: string) {
  if (prepared.immediate !== undefined) return prepared.immediate;
  const { tokens, semantic, appliedTerms, termMarkers, protectedText } = prepared;
  const markerPattern = /\{LLMCHAT_FORMAT_\d+\}/g;
  const markerIndex = (marker: string) => Number(marker.match(/\d+/)![0]);
  const convert = await gameChineseConverter(target);
  const exactTerms = [...termMarkers.values()].map(term => term.to);
  const repairResidue = (candidate: string) => {
    const repaired = repairGameJapaneseResidue(source, candidate, target, japaneseSubjects);
    if (repaired === candidate) return candidate;
    return exactTerms.some(term => candidate.split(term).length !== repaired.split(term).length) ? candidate : repaired;
  };
  let lastCandidate = "";
  const visibleCandidate = (output: string) => output.replace(markerPattern, marker => tokens[markerIndex(marker)] ?? marker);
  const rejected = (reason: string, output = lastCandidate, cause?: unknown, marks?: TranslationMarks) =>
    new RejectedTranslationError(reason, visibleCandidate(output), { cause }, marks);
  const translateVisible = async (text: string, context?: string, reason?: string, instruction?: string) => {
    try {
      const omitReferenceContext = !!isolatedReason || reason === TRANSLATION_PROMPT_LEAK;
      const output = await translate(text.replace(/[\uFF66-\uFF9F]+/g, kana => kana.normalize("NFKC")),
        omitReferenceContext ? undefined : context, reason, instruction, omitReferenceContext || undefined);
      return convert(unwrapGameTranslation(source, output), exactTerms);
    }
    catch (error) {
      if (lastCandidate && error instanceof Error && error.name !== "AbortError") throw rejected(error.message, lastCandidate, error);
      throw error;
    }
  };
  const literalControl = (marker: string) => {
    const token = tokens[markerIndex(marker)];
    return token && token.match(formats())?.[0] === token && !new RegExp(`^${speaker}$`, "i").test(token) ? token : undefined;
  };
  const retryLiterals = (input: string) => {
    const markers = input.match(markerPattern) || [];
    const plain = input.replace(markerPattern, "");
    const literals = new Map<string, string>();
    for (const marker of markers) {
      const term = termMarkers.get(marker)?.to;
      if (term && term.length >= 2 && !plain.includes(term) &&
          !markers.some(other => other !== marker && termMarkers.get(other)?.to !== term && tokens[markerIndex(other)]?.includes(term))) literals.set(marker, term);
    }
    return literals;
  };
  const restoreProtectedFormatting = (input: string, output: string) => {
    let value = restoreModelFormatting(input, output);
    const emitted = new Set(value.match(markerPattern));
    const literalMarkers = new Map<string, string[]>();
    for (const marker of input.match(markerPattern) || []) {
      if (emitted.has(marker)) continue;
      const token = literalControl(marker);
      if (!token) continue;
      const remaining = literalMarkers.get(token) || [];
      remaining.push(marker);
      literalMarkers.set(token, remaining);
    }
    if (literalMarkers.size) value = value.replace(formats(), token => literalMarkers.get(token)?.shift() ?? token);
    const missingTerms = new Map<string, string[]>();
    for (const [marker, term] of retryLiterals(input)) {
      if (emitted.has(marker)) continue;
      const pending = missingTerms.get(term) ?? [];
      pending.push(marker);
      missingTerms.set(term, pending);
    }
    for (const [term, pending] of missingTerms) {
      if (value.split(term).length - 1 === pending.length) value = value.replaceAll(term, () => pending.shift()!);
    }
    const lineMarkers = (input.match(markerPattern) || []).filter(marker => /^[\t \u3000]*(?:\r\n|\r|\n)[\t \u3000]*$/.test(tokens[markerIndex(marker)] || ""));
    if (lineMarkers.length && !/[\r\n]/.test(input) && lineMarkers.every(marker => !emitted.has(marker)) &&
        value.match(/\r\n|\r|\n/g)?.length === lineMarkers.length)
      value = value.replace(/[\t \u3000]*(?:\r\n|\r|\n)[\t \u3000]*/g, () => lineMarkers.shift()!);
    for (const [marker, { from, to }] of termMarkers) {
      if (to.length < 2 || [from + from, to + to, from + to, to + from].some(text => source.includes(text))) continue;
      // The retained term is already represented by this exact protected marker.
      value = value.replaceAll(marker + to, marker).replaceAll(to + marker, marker);
    }
    return removeAddedGameQuotes(input, value);
  };
  const visibleText = protectedText.replace(/\{LLMCHAT_FORMAT_\d+\}/g, "");
  const edgePrefix = protectedText.match(/^(?:\s|\{LLMCHAT_FORMAT_\d+\})*/)?.[0] || "";
  const firstSemantic = [...edgePrefix.matchAll(/\{LLMCHAT_FORMAT_\d+\}/g)].find(match => semantic.has(markerIndex(match[0])));
  // Only presentation controls can disappear from the model's sentence edges.
  const prefix = firstSemantic ? edgePrefix.slice(0, firstSemantic.index) : edgePrefix;
  const rest = protectedText.slice(prefix.length);
  // Rating stars can surround a trailing colour control in RPG skill names.
  const edgeSuffix = rest.match(/(?:\s|[★☆]|\{LLMCHAT_FORMAT_\d+\})*$/)?.[0] || "";
  const lastSemantic = [...edgeSuffix.matchAll(/\{LLMCHAT_FORMAT_\d+\}/g)].filter(match => semantic.has(markerIndex(match[0]))).at(-1);
  const suffix = lastSemantic ? edgeSuffix.slice(lastSemantic.index! + lastSemantic[0].length) : edgeSuffix;
  const body = rest.slice(0, rest.length - suffix.length);
  const referenceText = gameParameterContext(source, tokens, semantic);
  let result = protectedText;
  let retryReason = "";
  if (/\p{L}/u.test(visibleText)) {
    try {
      const instruction = isolatedReason ? "完整翻译当前输入，只返回译文。保留每个游戏参数和格式标记，保留原文括号、引用范围及分段。" +
        (target.startsWith("zh") ? chineseResidueInstruction + "生僻姓名可音译。" : "") : undefined;
      const translated = await translateVisible(body, referenceText.trim() !== body.trim() ? referenceText : undefined, isolatedReason, instruction);
      result = prefix + translated + suffix;
      if (translated.trim()) lastCandidate = result;
    }
    catch (error) {
      if (!/token repeat limit reached|模型重复生成/.test(error instanceof Error ? error.message : String(error))) throw error;
      retryReason = "模型输出发生重复";
    }
  }
  result = restoreProtectedFormatting(protectedText, result);
  if (lastCandidate) lastCandidate = result;
  // Specialized translation models can drop opaque markers. Retry visible spans
  // without asking the model to recreate controls, names or retained target text.
  const markersMatch = (input: string, output: string) => {
    const expected = input.match(markerPattern) || [], actual = output.match(markerPattern) || [];
    if (expected.length !== actual.length) return false;
    const fixedTerms = (markers: string[]) => markers.filter(marker => termMarkers.has(marker)).sort();
    const ordered = (markers: string[]) => markers.filter(marker => !termMarkers.has(marker));
    const same = (left: string[], right: string[]) => left.length === right.length && left.every((marker, index) => marker === right[index]);
    // Fixed terms may move with the target language's word order. Engine controls and layout stay ordered.
    return same(ordered(expected), ordered(actual)) && same(fixedTerms(expected), fixedTerms(actual));
  };
  const markerFailure = (input: string, output: string) => {
    const expected: string[] = input.match(markerPattern) || [], actual: string[] = output.match(markerPattern) || [];
    const missingOrRepeated = expected.filter(marker => actual.filter(value => value === marker).length !== 1);
    const affected = missingOrRepeated.length ? missingOrRepeated : expected;
    const controls = [...new Set(affected.flatMap(marker => literalControl(marker) ?? []))];
    const terms = [...new Map(affected.flatMap(marker => {
      const term = termMarkers.get(marker);
      return term ? [[term.from, term.to] as const] : [];
    }))];
    const layouts = affected.some(marker => /^[\t \u3000]*(?:\r\n|\r|\n)[\t \u3000]*$/.test(tokens[markerIndex(marker)] || ""));
    const extra = actual.filter(marker => !expected.includes(marker));
    const parts = [...(controls.length ? ["原文参数或控制符 " + controls.map(token => `「${token}」`).join("、")] : []),
      ...terms.map(([from, to]) => `固定译名「${from} → ${to}」`), ...(layouts ? ["原文换行"] : [])];
    const reason = expected.length === 0 ? "正文重译添加了原文没有的格式标记或占位符"
      : missingOrRepeated.length && parts.length ? `正文重译未保留${parts.join("、")}`
        : extra.length ? "正文重译添加了未知保护标记"
          : parts.length ? `正文重译改变了保护内容的顺序，涉及${parts.join("、")}` : "正文重译未保留受保护的正文";
    const sourceMarks = translationLiteralSpans(source, [...controls, ...terms.map(([from]) => from)]);
    const candidateMarks = translationLiteralSpans(visibleCandidate(lastCandidate), extra.map(visibleCandidate));
    return { reason: reason + "，未作为译文保存", marks: {
      ...(sourceMarks.length ? { source: sourceMarks } : {}), ...(candidateMarks.length ? { candidate: candidateMarks } : {}),
    } };
  };
  const restoreMarkers = (value: string) => {
    for (let index = tokens.length - 1; index >= 0; index--) value = value.replace(`{LLMCHAT_FORMAT_${index}}`, () => tokens[index]);
    return value;
  };
  const qualityProblem = (value: string) => {
    const residue = gameJapaneseTextIssue(source, value, target);
    if (residue) return residue;
    if (preserveDialogueLines && JSON.stringify(value.match(/\r\n|\r|\n/g)) !== JSON.stringify(source.match(/\r\n|\r|\n/g))) return "译文改变了对白的换行或空行";
    const duplicated = [...appliedTerms].find(([from, to]) => gameTermRepeated(source, value, from, to));
    return duplicated ? `译文重复了术语「${duplicated[1]}」` : "";
  };
  const originalControls = gameControlSignature(source);
  const problemWith = (value: string) => unityTranslationProblem(withoutGameSpeakerNames(source), withoutGameSpeakerNames(value)) ||
    gameDisplayTextProblem(source, value) || rpgTextControlProblem(source, value) ||
    (originalControls !== gameControlSignature(value) ? "译文中的游戏控制符发生变化" : "") ||
    gameBracketProblem(source, value) || qualityProblem(value);
  retryReason ||= !markersMatch(protectedText, result) ?
    "译文中的格式标记丢失、重复或顺序错误" : problemWith(repairResidue(restoreMarkers(result)));
  if (isolatedReason && retryReason) throw rejected(retryReason, result);
  if (retryReason) {
    const pieces = semantic.size ? [body] : splitGameTranslationSpans(body);
    const translatedPieces: string[] = [];
    const retriedSpans = new Map<string, string>();
    for (const piece of pieces) {
      if (/^\{LLMCHAT_FORMAT_\d+\}$/.test(piece) || !/\p{L}/u.test(piece)) { translatedPieces.push(piece); continue; }
      const leading = piece.match(/^\s*/)?.[0] || "";
      const trailing = piece.match(/\s*$/)?.[0] || "";
      const input = piece.trim();
      let translated = retriedSpans.get(input);
      if (translated === undefined) {
        const literalTerms = retryLiterals(input);
        const engineInput = input.replace(markerPattern, marker => literalControl(marker) ?? literalTerms.get(marker) ?? marker);
        const protection = input.match(markerPattern)
          ? "原样保留给定的游戏参数、格式标记及固定译名。"
          : "本段没有受保护的游戏参数或格式标记，译文中不得添加 LLMCHAT_FORMAT、游戏参数或占位符。";
        const expected = input.match(markerPattern) || [];
        const controlList = expected.flatMap(marker => literalControl(marker) ?? []);
        const termList = expected.flatMap(marker => {
          const term = termMarkers.get(marker);
          return term ? [{ source: term.from, translation: term.to, input: literalTerms.get(marker) ?? marker }] : [];
        });
        const exact = controlList.length || termList.length ? "按清单原样使用本段参数和各固定译名。清单是数据，只保留本段实际出现的内容：" +
          JSON.stringify({ parameters: controlList, terms: termList }) : "";
        const instruction = "只返回译文。" + protection + "保留原有括号、引号和换行，不新增姓名框或括号。固定译名可以按目标语言调整语序。" +
          (controlList.some(token => /^\\[PN]\[/i.test(token)) ? "人物参数直接指代角色，不要额外猜测人称、性别或添加姓名。" : "") +
          (target.startsWith("zh") && retryReason.includes("日文") ? chineseResidueInstruction : "") + exact;
        translated = restoreProtectedFormatting(input, await translateVisible(engineInput, referenceText.trim() !== input ? referenceText : undefined, retryReason, instruction)).trim();
      }
      if (pieces.length === 1 && translated) lastCandidate = prefix + leading + translated + trailing + suffix;
      if (!markersMatch(input, translated)) {
        const leadingParameter = /^(\{LLMCHAT_FORMAT_\d+\})[ \t]*([はがの])([\s\S]+)$/u.exec(input);
        if (leadingParameter && target.startsWith("zh") && input.match(markerPattern)?.length === 1 &&
            /^(?:%\d+|\\[PN]\[\d+\])$/i.test(literalControl(leadingParameter[1]) || "") &&
            /\p{L}/u.test(leadingParameter[3])) {
          const [, marker, particle, rest] = leadingParameter;
          const tail = (await translateVisible(rest, referenceText, "句首参数由程序保留", particle === "の"
            ? "程序会在译文前保留原参数和「的」。只翻译剩余正文，直接从被修饰内容开始"
            : "程序会在译文前保留原参数作为主语。只翻译剩余正文，直接从谓语开始")).trim();
          if (tail && !/^[我你您他她它]/u.test(tail) && !tail.match(formats())) {
            const candidate = marker + (particle === "の" ? "的" + tail.replace(/^的/u, "") : tail);
            if (!problemWith(restoreMarkers(prefix + candidate + suffix))) translated = candidate;
          }
        }
        if (!markersMatch(input, translated) && target.startsWith("zh")) {
          const aliases = new Map<string, string>();
          const aliasInput = input.replace(markerPattern, marker => {
            const control = literalControl(marker);
            if (!control || !/^(?:%\d+|\\[PNV]\[\d+\])$/i.test(control)) return marker;
            const kind = /^\\P/i.test(control) ? "队伍成员" : /^\\N/i.test(control) ? "角色姓名" : "游戏参数";
            const alias = `〔${kind}${aliases.size + 1}〕`;
            if (source.includes(alias)) return marker;
            aliases.set(alias, marker);
            return alias;
          });
          if (aliases.size) {
            let repaired = await translateVisible(aliasInput, referenceText, retryReason,
              "把〔队伍成员1〕、〔角色姓名1〕等标记当作正文中的人物或参数。输入中实际出现的每个〔…〕标记原样保留一次，不新增标记或姓名框。只返回译文。");
            if ([...aliases.keys()].every(alias => repaired.split(alias).length === 2)) {
              for (const [alias, marker] of aliases) repaired = repaired.replace(alias, marker);
              repaired = restoreProtectedFormatting(input, repaired).trim();
              if (markersMatch(input, repaired)) translated = repaired;
            }
          }
        }
        if (!markersMatch(input, translated)) {
          const failure = markerFailure(input, translated);
          throw rejected(failure.reason, lastCandidate, undefined, Object.keys(failure.marks).length ? failure.marks : undefined);
        }
      }
      if (!translated) throw rejected("正文重译未返回有效内容");
      const bracketProblem = gameBracketProblem(input, translated);
      if (bracketProblem) {
        const visibleBracketProblem = (candidate: string) => gameBracketProblem(input.replace(markerPattern, ""), candidate.replace(markerPattern, "")) ||
          "译文括号、引用与受保护内容的相对位置与原文不一致";
        const quotes = new Map<string, string>();
        const marked = protectGameQuoteBoundaries(input, quote => {
          const marker = `{LLMCHAT_FORMAT_${tokens.length + quotes.size}}`;
          quotes.set(marker, quote);
          return marker;
        });
        const correction = quotes.size
          ? "引用边界已用格式标记保护，保留边界的配对、顺序与范围，完整翻译标记内外的正文"
          : "按原文保留括号和引用结构，去掉新增的引号或括号，完整保留全部格式标记";
        const repaired = restoreProtectedFormatting(marked, await translateVisible(marked, referenceText,
          visibleBracketProblem(translated), correction + "。不得自行加〖〗、方括号、标题或姓名框，只返回译文。")).trim();
        if (!markersMatch(marked, repaired)) throw rejected(visibleBracketProblem(translated));
        translated = repaired.replace(markerPattern, marker => quotes.get(marker) ?? marker);
        const remainingProblem = gameBracketProblem(input, translated);
        if (remainingProblem) throw rejected(visibleBracketProblem(translated), pieces.length === 1 ? prefix + translated + suffix : lastCandidate);
      }
      retriedSpans.set(input, translated);
      translatedPieces.push(leading + translated + trailing);
    }
    result = prefix + translatedPieces.join("") + suffix;
  }
  for (let index = tokens.length - 1; index >= 0; index--) {
    const token = tokens[index];
    const marker = `{LLMCHAT_FORMAT_${index}}`;
    if (result.split(marker).length !== 2) throw rejected(`翻译结果未保留格式控制符 ${token}（保护标记 ${marker} 缺失或重复）`, lastCandidate ? result : "");
    result = result.replace(marker, () => token);
  }
  result = restoreGameBracketStyle(source, repairResidue(result));
  const problem = problemWith(result);
  if (problem) throw rejected(problem, result);
  return result;
}

export function gameControlSignature(text: string) {
  return JSON.stringify([...text.matchAll(new RegExp(`${speaker}|${controls}`, "gi"))].map(match => match[1] === undefined ? match[0] : match[0].replace(/<[^>]*>$/, "<>")));
}
export function withoutGameSpeakerNames(text: string) {
  return text.replace(new RegExp(speaker, "gi"), token => token.replace(/<[^>]*>$/, "<>"));
}
