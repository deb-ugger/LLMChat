import { API_BASE } from "./api";
import { gameDisplayTermInputs, gameSpeakerNames, translateGameDisplayText } from "./gameDisplayText";
import type { UnityEntry } from "./unityOffline";
import type { GameOcrLine } from "./imageTextRules";
import { mergeGameGlossary, type GameProjectTerm } from "./gameProjectGlossary";

type Term = { src: string; dst: string; enabled?: boolean };
export type ImageNameMemory = {
  terms: ReadonlyMap<string, string>;
  confirmedTerms?: ReadonlyMap<string, string>;
  title: string[];
  conflicts: string[];
  lettering: ReadonlySet<string>;
};
const compact = (text: string) => text.normalize("NFKC").replace(/\s+/g, "").trim();
const parts = (text: string) => text.normalize("NFKC").replace(/&/g, " & ").trim().split(/\s+/);
const shortName = (text: string) => /^[\p{Script=Katakana}ー・]{2,21}$/u.test(text) || /^[A-Z][A-Z '-]{2,24}$/.test(text);
const validName = (text: string) => text.length <= 32 && /\p{L}/u.test(text) && !/[\r\n\\{}<>]/.test(text);
const letteringWord = /[\p{Script=Katakana}ー]{2,8}\p{Script=Han}{1,5}/gu;
const japaneseUiTerms = new Map([
  ["入手順", "获取顺序"], ["バックラー", "小圆盾"], ["解読率", "解读率"], ["発情", "发情"],
]);

export function collectGameImageNames(entries: UnityEntry[], gamePath: string, target: string, glossary?: string,
  projectGlossary?: readonly GameProjectTerm[]): ImageNameMemory {
  const terms = new Map<string, string>();
  try {
    const configured = JSON.parse(glossary || "[]") as Term[];
    for (const row of configured) if (row.enabled !== false && row.src?.trim() && row.dst?.trim())
      terms.set(row.src.trim(), row.dst.trim());
  } catch { /* A malformed optional glossary cannot supply reliable names. */ }
  // RPG projects have their own explicitly confirmed, language-specific glossary.
  const projectTerms = projectGlossary === undefined ? undefined : mergeGameGlossary(undefined, projectGlossary, target);
  for (const { src, dst } of projectTerms ?? []) terms.set(src, dst);
  const confirmedTerms = new Map(projectTerms?.map(({ src, dst }) => [compact(src), dst] as const)
    ?? [...terms].map(([src, dst]) => [compact(src), dst] as const));
  const alignTitle = (text: string) => compact(text.normalize("NFKC").replace(/\s*\([^()]+\)\s*$/u, ""));
  const gameTitle = alignTitle(gamePath.split(/[\\/]/).filter(Boolean).at(-1) || "");
  const eligible = entries.filter(entry => !entry.error && entry.translation.trim() &&
    (!entry.translationTarget || entry.translationTarget === target));
  const titleEntries = eligible.filter(entry => entry.source.length <= 160 && alignTitle(entry.source) === gameTitle);
  let title: string[] = [];
  if (titleEntries.length && new Set(titleEntries.map(row => compact(row.translation))).size === 1) {
    const words = parts(titleEntries[0].source);
    const translated = parts(titleEntries[0].translation);
    if (words.length === translated.length) {
      title = words;
      for (const [index, word] of words.entries()) {
        if (validName(word) && validName(translated[index]) && !terms.has(word)) terms.set(word, translated[index]);
      }
    }
  }
  const votes = new Map<string, Set<string>>();
  const vote = (name: string, translated: string) => {
    if (terms.has(name) || !validName(name) || !validName(translated)) return;
    const choices = votes.get(name) || new Set<string>();
    choices.add(translated);
    votes.set(name, choices);
  };
  for (const entry of eligible) {
    const name = entry.source.trim(), translated = entry.translation.trim();
    if (entry.rpgTextKind === "character" || shortName(name)) vote(name, translated);
  }
  const direct = new Set(votes.keys());
  for (const entry of eligible) {
    const originals = gameSpeakerNames(entry.source), translations = gameSpeakerNames(entry.translation);
    if (originals.length !== translations.length) continue;
    for (const [index, name] of originals.entries()) if (!direct.has(name)) vote(name, translations[index]);
  }
  const conflicts: string[] = [];
  for (const [source, values] of votes) {
    if (values.size === 1) terms.set(source, values.values().next().value!);
    else if (gameTitle.includes(compact(source))) conflicts.push(source);
  }
  if (target === "zh-CN") for (const [source, translation] of japaneseUiTerms) {
    if (!terms.has(source)) terms.set(source, translation);
  }
  const lettering = new Set(entries.flatMap(entry => entry.source.match(letteringWord) || []));
  return { terms, confirmedTerms, title, conflicts, lettering };
}

export async function readRpgGameImageNames(gamePath: string, target: string, glossary: string, signal: AbortSignal) {
  const response = await fetch(`${API_BASE}/api/game-text/load`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ gamePath }), signal,
  });
  if (!response.ok) throw new Error("无法读取工程现有译名");
  const project = await response.json();
  return collectGameImageNames(Array.isArray(project?.entries) ? project.entries : [], gamePath, target, glossary,
    Array.isArray(project?.glossary) ? project.glossary : []);
}

export function gameImageNameHint(memory?: ImageNameMemory, logo = false) {
  if (!memory) return "";
  const names = [...memory.terms.keys()].filter(shortName);
  const words = [...new Set(logo ? [...memory.title, ...names] : [...memory.title.filter(shortName), ...names])].slice(0, 32);
  return words.length ? "\n工程已有原文拼写供核对（只抄图里确实存在的名称）：" + words.join("、") : "";
}

function editDistance(a: string, b: string) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let x = 1; x <= a.length; x++) {
    const next = [x];
    for (let y = 1; y <= b.length; y++) next[y] = Math.min(row[y] + 1, next[y - 1] + 1, row[y - 1] + Number(a[x - 1] !== b[y - 1]));
    row = next;
  }
  return row[b.length];
}

export function gameLetteringCandidate(text: string, memory?: ImageNameMemory) {
  const word = text.normalize("NFKC").replace(/[♡♥❤。！!]+$/u, "").trim();
  const parts = /^([\p{Script=Katakana}ー]{2,8})(\p{Script=Han}{1,5})$/u.exec(word);
  if (!parts || !memory?.lettering.size || memory.lettering.has(word)) return;
  const [ , reading, suffix] = parts;
  let candidate: string | undefined;
  for (const entry of memory.lettering) {
    if (entry.length !== word.length || !entry.endsWith(suffix)) continue;
    if (editDistance(reading, entry.slice(0,-suffix.length)) !== 1) continue;
    if (candidate) return;
    candidate = entry;
  }
  if (candidate) return { word, candidate };
}

const kanaRows = [
  ["アイウエオ","a i u e o"], ["カキクケコ","ka ki ku ke ko"], ["サシスセソ","sa shi su se so"],
  ["タチツテト","ta chi tsu te to"], ["ナニヌネノ","na ni nu ne no"], ["ハヒフヘホ","ha hi fu he ho"],
  ["マミムメモ","ma mi mu me mo"], ["ヤユヨ","ya yu yo"], ["ラリルレロ","ra ri ru re ro"],
  ["ワヲン","wa o n"], ["ガギグゲゴ","ga gi gu ge go"], ["ザジズゼゾ","za ji zu ze zo"],
  ["ダヂヅデド","da ji zu de do"], ["バビブベボ","ba bi bu be bo"], ["パピプペポ","pa pi pu pe po"],
];
const kanaSounds = new Map(kanaRows.flatMap(([kana,sounds]) => [...kana].map((char,i) => [char,sounds.split(" ")[i]])));
const foreignKana = new Map([["ジェ","je"],["シェ","she"],["チェ","che"],["ティ","ti"],["ディ","di"],
  ["トゥ","tu"],["ファ","fa"],["フィ","fi"],["フェ","fe"],["フォ","fo"],["クォ","kwo"],["ウィ","wi"],["ウェ","we"],["ウォ","wo"]]);
const soundKey = (roman: string) => roman.toLowerCase().replace(/[^a-z]/g, "")
  .replace(/g(?=[ei])/g,"j").replace(/r/g,"l").replace(/(.)\1+/g,"$1").replace(/([lmnpkst])u$/,"$1");

function katakanaSound(text: string) {
  let result = "";
  for (let index=0; index<text.length; index++) {
    const char=text[index], next=text[index+1];
    const pair=foreignKana.get(text.slice(index,index+2));
    if (pair) { result+=pair; index++; continue; }
    if (char === "ー" || char === "・" || char === "ッ") continue;
    const sound=kanaSounds.get(char);
    if (!sound) return "";
    if (next && /[ャュョ]/.test(next) && sound.endsWith("i")) {
      const prefix=sound.slice(0,-1);
      result+=prefix+(/^(?:sh|ch|j)$/.test(prefix)?"":"y")+"auo"["ャュョ".indexOf(next)];
      index++;
    } else result+=sound;
  }
  return soundKey(result);
}

/** Use a nearby printed Latin spelling only when it can be tied to the Japanese reading. */
export function visibleGameImageNames(lines: readonly GameOcrLine[]): ReadonlyMap<string, string> {
  const matches = new Map<string, Set<string>>();
  const consonants = (text: string) => text.replace(/sh/g, "s").replace(/[aeiouy]/g, "").replace(/(.)\1+/g, "$1");
  for (const label of lines) {
    if (label.confidence === null || label.confidence < 85) continue;
    const name = /\p{Script=Han}([\p{Script=Katakana}ー]{4,14})$/u.exec(label.text.trim())?.[1];
    if (!name) continue;
    const spoken = katakanaSound(name), key = consonants(spoken);
    const height = label.y1 - label.y0;
    if (key.length < 3 || height <= 0) continue;
    for (const caption of lines) {
      if (caption.confidence === null || caption.confidence < 85 ||
        caption.y0 < label.y1 - height * .15 || caption.y0 > label.y1 + height * .55 ||
        Math.min(label.x1, caption.x1) - Math.max(label.x0, caption.x0) < (caption.x1 - caption.x0) * .65) continue;
      const roman = /^[a-z][a-zA-Z ]{2,32}\s[-–—]\s([a-z][a-z'-]{3,22})$/i.exec(caption.text.trim())?.[1];
      if (!roman) continue;
      const spelled = soundKey(roman);
      if (consonants(spelled) !== key || editDistance(spelled, spoken) > 2) continue;
      const values = matches.get(name) ?? new Set<string>();
      values.add(roman);
      matches.set(name, values);
    }
  }
  return new Map([...matches].flatMap(([name, values]) => values.size === 1 ? [[name, [...values][0]]] : []));
}

export function withVisibleGameImageNames(names: ImageNameMemory | undefined, visible: ReadonlyMap<string, string> | undefined) {
  if (!visible?.size) return names;
  return { title: [], conflicts: [], lettering: new Set<string>(), ...names, terms: new Map([...visible, ...(names?.terms ?? [])]) };
}

const shortEquipmentNames = new Map([["バックラー", "小圆盾"], ["剣", "剑"], ["杖", "杖"]]);

export function lockedGameImageEquipmentTerm(source: string, target: string, confirmedTerms?: ReadonlyMap<string, string>) {
  if (target !== "zh-CN") return undefined;
  const text = compact(source);
  const price = /^売却額([+−-]?\d+(?:[.,]\d+)?%?)?$/.exec(text);
  if (price) {
    const label = confirmedTerms?.get("売却額")?.trim() || "售价";
    return price[1] ? `${label} ${price[1]}` : label;
  }
  if (text === "バックラー") return confirmedTerms?.get(text)?.trim() || shortEquipmentNames.get(text);
  if (!text.startsWith("短い")) return undefined;
  const noun = text.slice("短い".length);
  const builtIn = shortEquipmentNames.get(noun);
  return builtIn ? "短" + (confirmedTerms?.get(noun)?.trim() || builtIn) : undefined;
}

export function gameImageCraftingTerms(lines: readonly GameOcrLine[], target: string,
  confirmedTerms?: ReadonlyMap<string, string>): ReadonlyMap<string, string> {
  if (target !== "zh-CN") return new Map();
  const unique = (...names: string[]) => {
    const matches = lines.filter(line => names.includes(compact(line.text)));
    return matches.length === 1 && (matches[0].confidence ?? 0) >= 85 ? matches[0] : undefined;
  };
  const base = unique("ベース");
  const sub = unique("サブ");
  const result = unique("完成品", "完品");
  if (!base || !sub || !result) return new Map();

  // These short labels are ambiguous on their own. Require both material
  // slots in one column and the result to the right of the first slot.
  const baseHeight = base.y1 - base.y0;
  if (baseHeight <= 0 || Math.abs(base.x0 - sub.x0) > baseHeight ||
      sub.y0 < base.y1 + baseHeight || result.x0 < base.x1 + baseHeight ||
      Math.abs(base.y0 - result.y0) > baseHeight) return new Map();
  const completed = confirmedTerms?.get("完成品") || confirmedTerms?.get("完品") || "成品";
  return new Map([
    ["ベース", confirmedTerms?.get("ベース") || "主材"],
    ["サブ", confirmedTerms?.get("サブ") || "副材"],
    ["完成品", confirmedTerms?.get("完成品") || completed],
    ["完品", confirmedTerms?.get("完品") || completed],
  ]);
}

const wordmarkKana = /^[\p{Script=Katakana}ー・]{3,32}$/u;
const kanaNamePieces = [
  ["アイウエオ", "阿 伊 乌 埃 奥"],
  ["カキクケコガギグゲゴ", "卡 基 库 凯 科 加 吉 格 盖 戈"],
  ["サシスセソザジズゼゾ", "萨 希 斯 塞 索 扎 吉 兹 泽 佐"],
  ["タチツテトダヂヅデド", "塔 奇 茨 特 托 达 吉 兹 德 德"],
  ["ナニヌネノハヒフヘホ", "纳 尼 努 内 诺 哈 希 夫 赫 霍"],
  ["バビブベボパピプペポ", "巴 比 布 贝 博 帕 皮 普 佩 波"],
  ["マミムメモヤユヨ", "马 米 穆 梅 莫 亚 尤 约"],
  ["ラリルレロワヲン", "拉 里 鲁 雷 罗 瓦 沃 恩"],
] as const;
const kanaNameSounds = new Map(kanaNamePieces.flatMap(([kana, sounds]) =>
  [...kana].map((letter, index) => [letter, sounds.split(" ")[index]] as const)));
const compoundNameSounds = new Map([["レイ", "雷"], ["トゥ", "图"], ["ティ", "蒂"], ["ディ", "迪"], ["ファ", "法"],
  ["フィ", "菲"], ["フェ", "费"], ["フォ", "福"], ["シャ", "夏"], ["シュ", "修"], ["ショ", "肖"]]);

function kanaWordmark(text: string) {
  const value = compact(text);
  return wordmarkKana.test(value) ? value : "";
}

function phoneticWordmark(reading: string) {
  let result = "";
  for (let index = 0; index < reading.length; index++) {
    const letter = reading[index];
    if (letter === "ー" || letter === "・" || letter === "ッ") continue;
    const pair = compoundNameSounds.get(reading.slice(index, index + 2));
    const sound = pair || kanaNameSounds.get(letter);
    if (!sound) return "";
    result += sound;
    if (pair) index++;
  }
  return result;
}

export function checkGameWordmark(
  readings: readonly (readonly GameOcrLine[])[], confirmedTerms?: ReadonlyMap<string, string>,
) {
  const marks = readings.map(lines => lines.flatMap(line => {
    const text = kanaWordmark(line.text);
    return text && line.confidence !== null && line.confidence >= 85 ? [text] : [];
  }));
  if (marks.length !== 2 || marks.some(lines => lines.length !== 1) || marks[0][0] !== marks[1][0])
    return { reading: "", candidate: "", confirmed: "" };
  const reading = marks[0][0];
  // Styled Latin lettering cannot supply a glossary value. Only the user's
  // explicit glossary entry can promote a phonetic draft into a rendered image.
  return { reading, candidate: phoneticWordmark(reading), confirmed: confirmedTerms?.get(reading)?.trim() || "" };
}

export function isGameWordmarkReading(text: string, reading?: string) {
  return !!kanaWordmark(text) && (!reading || kanaWordmark(text) === reading);
}

export function gameImageHeadingName(text: string, names?: ImageNameMemory) {
  const heading=/^([A-Z][A-Z '-]*?)\s+OF\s+([A-Z][A-Z'-]{3,})$/.exec(text.trim());
  if (!heading || !names?.title.length) return;
  const direct=names.terms.get(heading[2]);
  if (direct) return { label: heading[1], name: direct };
  const key=soundKey(heading[2]);
  if (key.length<5) return;
  const candidates=names.title.flatMap(source => {
    const spelling=katakanaSound(source), name=names.terms.get(source);
    return name && spelling.length>=5 ? [{ name, score: editDistance(key,spelling) }] : [];
  }).sort((a,b)=>a.score-b.score);
  if (candidates.length && candidates[0].score<=1 && candidates[1]?.score!==candidates[0].score)
    return { label: heading[1], name: candidates[0].name };
}

export function gameImageNameInputs(text: string, target: string, names?: ImageNameMemory) {
  const heading = target.startsWith("zh") ? gameImageHeadingName(text, names) : undefined;
  return heading ? ["heading", heading.label, heading.name] : names?.terms.size
    ? gameDisplayTermInputs(text, target, names.terms) : [];
}

export async function translateNamedImageText(text: string, translate: (input: string) => Promise<string>,
  target: string, names?: ImageNameMemory) {
  const heading=target.startsWith("zh") ? gameImageHeadingName(text,names) : undefined;
  if (heading) return heading.name+"的"+(await translate(heading.label)).trim();
  return names?.terms.size ? translateGameDisplayText(text,translate,target,"auto",names.terms,false) : translate(text);
}

export function correctGameLogoText(text: string, memory?: ImageNameMemory) {
  if (!memory?.title.length) return text;
  return text.replace(/[\p{Script=Katakana}ー]{3,}|\p{Script=Han}{3,}/gu, word => {
    const script = /\p{Script=Katakana}/u.test(word) ? /\p{Script=Katakana}/u : /\p{Script=Han}/u;
    const matches = memory.title.filter(name => name.length >= 3 && script.test(name)).map(name => ({
      name, distance: editDistance(word, name),
    })).sort((a, b) => a.distance - b.distance);
    const best = matches[0];
    if (!best || best.distance > (best.name.length >= 5 ? 2 : 1) || matches[1]?.distance === best.distance) return word;
    return best.name;
  });
}
