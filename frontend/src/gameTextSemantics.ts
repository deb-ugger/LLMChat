import type { UnityEntry } from "./unityOffline";
import type { GameTextOptions, GameTextProject } from "./gameTextProject";
import { gameSceneKey, type GameSceneLocation } from "./gameTextScenes";
import { requiredGameGlossary, type GameProjectTerm } from "./gameProjectGlossary";
import { gameFormatTokens, gameTermRepeated } from "./gameDisplayText";
import { gameBracketIssue } from "./gameTextStructure";

export type GameSemanticIssue = { code: string; detail: string };
export type GameSemanticReview = { translation: string; target: string; state: "checked" | "changed" | "uncertain" | "failed"; reason: string; previous?: string; issues: GameSemanticIssue[] };
export type GameTextManualReviewItem = { entryId: string; scene?: GameSceneLocation; reason: string; issues: readonly GameSemanticIssue[] };
export type GameSemanticEntry = UnityEntry & {
  dialoguePositions?: { page: number; line: number }[];
  semanticReview?: GameSemanticReview;
  sceneContextPending?: boolean;
  reviewScene?: GameSceneLocation;
  rpgTerm?: boolean;
};

const semanticIssueLabels: Readonly<Record<string, string>> = {
  term: "术语需核对", scene: "场景语境需核对", subject: "主语指代需核对", perspective: "叙述人称需核对",
  numbers: "数值与参数需核对", negative: "否定含义需核对", repetition: "译文疑似重复", expansion: "译文疑似增译",
  direction: "方向需核对", omission: "信息完整性需核对",
  time: "时间需核对", color: "颜色需核对", action: "动作状态需核对",
  boundary: "数值边界需核对", roles: "人物与动作需核对",
  latin: "译文夹杂外文",
  damage: "受伤触发条件需核对", unlock: "解锁动作需核对", amountRole: "数量参数需核对",
};

export function gameSemanticIssueLabel(code: string) {
  return Object.hasOwn(semanticIssueLabels, code) ? semanticIssueLabels[code] : "译意需核对";
}

type ReviewedText = Pick<GameSemanticEntry, "translation" | "semanticReview">;

export function currentGameSemanticReview(entry: ReviewedText, target: string) {
  return entry.semanticReview?.translation === entry.translation && entry.semanticReview.target === target ? entry.semanticReview : undefined;
}

export function gameTextManuallyConfirmed(entry: ReviewedText, target: string) {
  const review = currentGameSemanticReview(entry, target);
  return review?.state === "checked" && review.reason === "人工确认当前译文";
}

export function canRecheckGameTextReview(entry: GameSemanticEntry, target: string) {
  return !entry.error && !!entry.translation.trim() && (!entry.translationTarget || entry.translationTarget === target) &&
    !!currentGameSemanticReview(entry, target) && !gameTextManuallyConfirmed(entry, target);
}

export function gameSemanticReviewReason(reason: string) {
  return reason.trim().replace(/^(?:需人工确认|候选待确认|待确认)[：:]\s*/u, "");
}

export function gameSemanticReviewReasonComplete(reason: string) {
  const note = gameSemanticReviewReason(reason);
  return /[\p{L}\p{N}]/u.test(note) && !/[,，、:：;；]$/u.test(note) && !gameBracketIssue(note).includes("缺少配对");
}

function perspectivePronoun(source: string, translation: string) {
  if (!source.includes("こちら") || /私|僕|俺|わたし|あなた|君|お前/u.test(source)) return;
  return translation.match(/我们|你们|我|你/u)?.[0];
}

export function gameTextPerspectiveEvidence(source: string, translation: string) {
  const pronoun = perspectivePronoun(source.replace(gameFormatTokens(), ""), translation.replace(gameFormatTokens(), ""));
  if (pronoun) return `原文出现「こちら」，复核时的译文出现「${pronoun}」。请结合场景确认两处各指谁，以及是否涉及多人。`;
}

export function gameTextNumberValues(value: string) {
  return (value.replace(gameFormatTokens(), "").normalize("NFKC").match(/[+-]?\d+(?:\.\d+)?%?/g) || []).sort();
}

function resourceValues(text: string) {
  const values = new Map<string, string[]>();
  const pairs = /\b(HP|MP|TP|SP|EXP)(?![A-Z_])\s*(?:を|が|は|:|恢复|回復|增加|减少|減少)?\s*([+-]?\d+(?:\.\d+)?%?)|([+-]?\d+(?:\.\d+)?%?)\s*[点點]?\s*(HP|MP|TP|SP|EXP)\b/gi;
  for (const match of text.normalize("NFKC").matchAll(pairs)) {
    const name = (match[1] ?? match[4]).toUpperCase();
    const amounts = values.get(name) ?? [];
    amounts.push(match[2] ?? match[3]);
    values.set(name, amounts);
  }
  return values;
}

function numberIssue(source: string, translation: string) {
  const original = gameTextNumberValues(source), translated = gameTextNumberValues(translation);
  if (JSON.stringify(original) !== JSON.stringify(translated)) return {
    code: "numbers", detail: `数值写法需要核对（原文 ${original.join("、") || "无"}，译文 ${translated.join("、") || "无"}）`,
  };
  if (original.length && /秒|分|時間|メートル|グラム/u.test(source)) {
    const units: Record<string,string> = { "分":"分钟", "分鐘":"分钟", "秒钟":"秒", "秒鐘":"秒",
      "時間":"小时", "小時":"小时", "メートル":"米", "公尺":"米", "キロメートル":"千米",
      "公里":"千米", "グラム":"克", "キログラム":"千克", "公斤":"千克" };
    const measured = (value: string) => Array.from(value.normalize("NFKC").matchAll(
      /(\d+(?:\.\d+)?)\s*(秒钟|秒鐘|秒|分钟|分鐘|分(?![の之数數])|時間|小时|小時|キロメートル|メートル|千米|公里|公尺|米|キログラム|グラム|千克|公斤|克)/gu
    ), ([, amount, unit]) => [amount, units[unit] ?? unit] as const);
    const before = measured(source.replace(gameFormatTokens(), " ")), after = measured(translation.replace(gameFormatTokens(), " "));
    for (const [amount, unit] of before) {
      if (after.some(([n,u]) => n === amount && u !== unit) && !after.some(([n,u]) => n === amount && u === unit))
        return { code:"numbers", detail:"请核对数值 " + amount + " 的计量单位" };
    }
  }
  if (original.length < 2 || new Set(original).size < 2) return;
  const before = resourceValues(source.replace(gameFormatTokens(), " "));
  const after = resourceValues(translation.replace(gameFormatTokens(), " "));
  for (const [name, amounts] of before) {
    const next = after.get(name);
    if (next?.length === amounts.length && next.sort().join() !== amounts.sort().join())
      return { code: "numbers", detail: `${name} 的数值需要核对（原文 ${amounts.join("、")}，译文 ${next.join("、")}）` };
  }
}

export function gameTextTermIssues(entry: GameSemanticEntry, target: string, terms: readonly GameProjectTerm[]) {
  const issues: GameSemanticIssue[] = [];
  for (const term of requiredGameGlossary(terms, entry.source, target)) {
    if (!entry.translation.includes(term.dst))
      issues.push({ code: "term", detail: `正式词表要求「${term.src}」使用「${term.dst}」` });
    else if (gameTermRepeated(entry.source, entry.translation, term.src, term.dst))
      issues.push({ code: "term", detail: `译文重复了术语「${term.dst}」` });
  }
  return issues;
}

function missingNegation(source: string, translation: string) {
  const negative = /禁止|無効|必要ない|ならない|[てで]はいけ(?:ない|ません)|(?:でき|開か|閉まら|入れ|使え|動か|通れ|取れ|足り|届か|戻れ|進め|見え|効か|行け|[てで]い)(?:ない|なかった|ません)/u;
  const retained = /[不没沒无無禁免别別未勿莫]|休想|失效|缺少/u;
  const parts = (text: string) => text.split(/[。！？!?\n]+/u).map(part => part.trim()).filter(Boolean);
  if (!negative.test(source)) return false;
  const from = parts(source), to = parts(translation);
  return from.some((part, i) => {
    if (!negative.test(part) || /(?:なければ|なくては|ないと)ならない/u.test(part)) return false;
    const translated = from.length === to.length ? to[i] : translation;
    if (from.length === to.length && /まで(?:は)?使え(?:ない|ません)/u.test(part) &&
        /(?:要到|等到|直到).{1,32}才(?:能|可以|可)/u.test(translated)) return false;
    return !retained.test(translated);
  });
}

function reversedDirection(source: string, translation: string) {
  const increase = /増えた|増える|増加|上昇|アップ|上がる|上がった|上がり始め|延びた|広くな/u.test(source);
  const decrease = /減った|減る|減少|低下|ダウン|下がる|下がった|下がり始め|短くな|狭くな/u.test(source);
  if ((!increase && !decrease) || /ない|ません|禁止/u.test(source) || /不|没|沒|无|無|未/u.test(translation)) return false;
  const up = /增加|上升|提升|提高|增长|增長|上涨|上漲|延长|延長|变多|变宽/u.test(translation);
  const down = /减少|減少|下降|降低|下滑|下跌|缩短|縮短|变少|变窄/u.test(translation);
  return up !== down && (up ? decrease : increase);
}

function reversedBearing(source: string, text: string) {
  // Only flag an explicit opposite. A missing literal may be a place name or a paraphrase.
  const from = source.replaceAll("東", "东"), to = text.replaceAll("東", "东");
  if ((/上の階|の上[だに]/u.test(from) && /楼下|樓下|下面|下方/u.test(to)) ||
      (/下の階|の下[だに]/u.test(from) && /楼上|樓上|上面|上方/u.test(to))) return true;
  return ["东西", "南北", "左右"].some(pair => {
    const [a, b] = pair;
    return from.includes(a) !== from.includes(b) && to.includes(a) !== to.includes(b) &&
      from.includes(a) !== to.includes(a);
  });
}

function japaneseRoleRisk(source: string, text: string) {
  // A change of actor can leave every name, number and control code intact.
  if (/[はが][^。！？]{1,32}を[^。！？]{0,32}(?:させ|たせ|かせ|ませ|わせ|らせ)(?:た|る|て)/u.test(source) && !/[让讓使叫令]/u.test(text)) return true;
  if (/の[はが][^。！？]{1,60}の[はが]/u.test(source) && /の[はが][ァ-ヿー]{2,}/u.test(source)) return true;
  return /(?:相手|対象|届け先|宛先|渡す人).{0,24}(?:ではなく|じゃなく)/u.test(source);
}

// Compare only explicit alternatives in a single category. Missing a literal alone
// is not evidence of a substitution (e.g. a nickname or an idiomatic translation).
const contrasts: { code: string; values: [RegExp, RegExp][] }[] = [
  { code: "time", values: [
    [/一昨日/, /前天/], [/(?<!一)昨日|昨夜/, /昨天|昨晚|昨夜/], [/今日|今夜/, /今天|今晚|今夜/],
    [/明日|明晩/, /明天|明晚/], [/明後日/, /后天|後天/],
  ] },
  { code: "time", values: [[/午前/, /上午/], [/午後/, /下午/]] },
  { code: "time", values: [[/先週/, /上周|上週/], [/今週/, /本周|本週|这周|這週/], [/来週/, /下周|下週/]] },
  { code: "time", values: [[/先月/, /上个?月|上個月/], [/今月/, /本月|这个月|這個月/], [/来月/, /下个?月|下個月/]] },
  { code: "time", values: [["月","一"],["火","二"],["水","三"],["木","四"],["金","五"],["土","六"],["日","日天"]]
    .map(([day, name]) => [new RegExp(day + "曜日"), new RegExp("(?:周|週|星期|礼拜|禮拜)[" + name + "]")]) },
  { code: "time", values: ["春","夏","秋","冬"].map(season => [new RegExp(season + "[のにはがをも、。]"), new RegExp(season + "[天季]")]) },
  { code: "color", values: [
    [/赤[いの色]/, /[红紅]/], [/青[いの色]/, /[蓝藍青]/], [/緑[の色]/, /[绿綠]/],
    [/黒[いの色猫馬髪]/, /黑/], [/白[いの色猫馬髪]/, /白/], [/黄色/, /[黄黃]/], [/紫[の色]/, /紫/],
    [/桃色|ピンク/, /粉[红紅色]|桃色/], [/オレンジ色|橙色/, /橙色/], [/金色|金の髪/, /金[色发髮]/], [/銀色|銀の髪/, /[银銀][色发髮]/],
  ] },
  { code: "roles", values: [[/兄/, /哥|兄/], [/姉/, /姐/], [/弟/, /弟/], [/妹/, /妹/]] },
  { code: "roles", values: [[/祖父/, /爷爷|爺爺|祖父|外公/], [/祖母/, /奶奶|祖母|外婆/], [/(?<!祖)父/, /爸爸|父亲|父親/], [/(?<!祖)母/, /妈妈|媽媽|母亲|母親/]] },
  { code: "roles", values: [[/王女|姫/, /公主/], [/王子/, /王子/]] },
  { code: "action", values: [[/断った|拒否|却下/, /拒绝|拒絕|驳回|駁回/], [/受け入れた|承認|許可した/, /接受|批准|获批|獲批/]] },
  { code: "action", values: [[/閉まっている|閉めた/, /[关關]着|[关關]上/], [/開いている|開けた/, /[开開]着|打[开開]/]] },
  { code: "action", values: [[/中止|取り消し/, /取消|中止/], [/予定通り|通常通り/, /照常|如期/]] },
  { code: "action", values: [[/軽くな/, /减轻|減輕|变轻/], [/重くな/, /加重|变重|變重/]] },
  { code: "action", values: [[/(?:明かり|電気|照明)を消/, /[关關]灯|關燈|熄灯/], [/(?:明かり|電気|照明)をつけ/, /开灯|開燈|点灯/]] },
  { code: "action", values: [[/忘れた/, /忘/], [/覚えていた/, /记得|記得/]] },
];

function translationContrast(source: string, text: string) {
  if (!/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(source)) return;
  for (const { code, values } of contrasts) {
    const original = values.filter(([from]) => from.test(source));
    if (original.length !== 1 || original[0][1].test(text)) continue;
    const translated = values.filter(([, to]) => to.test(text));
    if (translated.length === 1)
      return { code, detail: `请核对原文「${source.match(original[0][0])?.[0]}」与译文「${text.match(translated[0][1])?.[0]}」是否对应` };
  }
}

export function drainMessage(entry: Pick<UnityEntry, "source" | "rpgSystemMessage">) {
  const message = /%1の%2を\s*%3\s*奪った[!！。]?\s*$/u.test(entry.source) ? "enemyDrain" :
    /%1は%2を\s*%3\s*奪われた[!！。]?\s*$/u.test(entry.source) ? "actorDrain" : undefined;
  return !entry.rpgSystemMessage || entry.rpgSystemMessage === message ? message : undefined;
}

export function drainRoleProblem(entry: GameSemanticEntry, translation: string, target: string) {
  if (!target.startsWith("zh") || !drainMessage(entry)) return "";
  if (/[被由让讓]\s*%2\s*(?:抢|搶|夺|奪|偷|吸取)/u.test(translation))
    return "%2 是被吸取的资源，不能把它译为吸取者。%3 为数量。";
  return /(?:[被由让讓]|^|[，,。！!\n])\s*%3\s*(?:抢|搶|夺|奪|偷|吸取)|%3\s*(?:抢|搶|夺|奪|偷|吸取)(?:走)?了?\s*%1/u.test(translation)
    ? "%3 表示被吸取的数量，不能把它译为行动者。请保留资源归属和数量。" : "";
}

export function damageTriggerProblem(source: string, text: string) {
  if (!/ダメージを受け(?:た(?:時|とき|場合|際)|る(?:と|たび|度))/u.test(source)) return "";
  if (/受[损損]|[伤傷]|掉血|扣血|失去生命|扣除生命/u.test(text)) return "";
  return /受到[时時]/u.test(text) || (!/攻撃|被弾/u.test(source) &&
    /(?:受|遭|挨)到?(?:了)?(?:攻[击擊]|打[击擊]|[敌敵]人?的攻[击擊])/u.test(text))
    ? "触发条件是实际受到伤害，仅受到攻击未必受伤。请保留受伤条件。" : "";
}

export function gameTextSemanticIssues(entry: GameSemanticEntry, target: string, terms: readonly GameProjectTerm[] = []): GameSemanticIssue[] {
  const issues = entry.translation.trim() ? gameTextTermIssues(entry, target, terms) : [];
  if (entry.sceneContextPending) issues.push({ code: "scene", detail: "此原文出现在不同场景，需要结合当前场景确认译法" });
  if (!entry.translation.trim() || !target.startsWith("zh")) return issues;
  const source = entry.source.replace(gameFormatTokens(), ""), text = entry.translation.replace(gameFormatTokens(), "");
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(source) && /\p{Script=Han}/u.test(text)) {
    const latin = text.match(/(?<![a-zA-Z0-9_./\\])[A-Za-z][a-z]{3,}(?![a-zA-Z0-9_./\\])/g);
    if (latin) {
      const allowed = requiredGameGlossary(terms, entry.source, target);
      const word = latin.find(value => !/^(.)\1+$/i.test(value) && !source.toLowerCase().includes(value.toLowerCase())
        && !allowed.some(term => term.dst.includes(value)));
      if (word) issues.push({ code: "latin", detail: "译文新增「" + word + "」。请判断是否为漏译的普通词，保留专名及术语。" });
    }
  }
  if (/\\(?:P|N)\[\d+\][他她它我你您]/i.test(entry.translation)) issues.push({ code: "subject", detail: "人物姓名参数后又补了代词，可能重复主语或猜错性别" });
  if (perspectivePronoun(source, text)) issues.push({ code: "perspective", detail: "原文指“这边”，译文新增了明确的第一或第二人称，请核对叙述视角" });
  const number = numberIssue(entry.source, entry.translation);
  if (number) issues.push(number);
  else if ((/未満/u.test(source) && /以下|不超过|不超過|小于等于|小於等於|≤/u.test(text)) ||
    (/以上/u.test(source) && /超过|超過|大于|大於/u.test(text) && !/等于|等於|不超过|不超過/u.test(text)))
    issues.push({ code: "boundary", detail: "请核对数值条件是否包含临界值" });
  const contrast = translationContrast(source, text);
  if (contrast) issues.push(contrast);
  const damage = damageTriggerProblem(source, text);
  if (damage) issues.push({ code: "damage", detail: damage });
  if (/鍵が開い|鍵を開け|解錠/u.test(source) && !/(?:扉|ドア|門|箱)(?:が開|を開)/u.test(source) &&
      !/[锁鎖钥鑰]/u.test(text) && /(?:打开|打開|开启|開啟|推开|推開).{0,6}[门門箱]|[门門箱].{0,5}[开開]/u.test(text))
    issues.push({ code: "unlock", detail: "请核对原文是否只解开了锁，尚未打开门或箱子。" });
  const amount = drainRoleProblem(entry, entry.translation, target);
  if (amount) issues.push({ code: "amountRole", detail: amount });
  if (contrast?.code !== "roles" && japaneseRoleRisk(source, text)) issues.push({ code: "roles", detail: "请逐项核对动作发起者、对象及排除关系" });
  if (/(?:^|[、。])[一-龯ァ-ヿー]{1,12}(?:と[一-龯ァ-ヿー]{1,12}[をがに]|も[一-龯ァ-ヿー]{1,12}も)/u.test(source) &&
      !/和|与|與|及|、|跟|还有|還有|以及|早晚|日夜|男女|父母|兄弟|姐妹|夫妇|夫婦|都|两|兩/u.test(text))
    issues.push({ code: "omission", detail: "原文并列了多个对象，请核对译文是否完整" });
  if (/避け(?:なければ|なくては|ないと)ならない/u.test(source) && !/避|免|防|不|别|別|莫|勿|切忌/u.test(text))
    issues.push({ code: "negative", detail: "请核对必须避免的行为是否被译成必须执行" });
  if (missingNegation(source, text)) issues.push({ code: "negative", detail: "原文含否定或限制条件，译文可能遗漏了否定关系" });
  if (reversedBearing(source, text)) issues.push({ code: "direction", detail: "原文与译文的方位可能相反" });
  else if (reversedDirection(source, text)) issues.push({ code: "direction", detail: "原文与译文的增减方向可能相反" });
  const reward = /(?:すと|ると|れば|たら)[、\s]*([^。！？\n]{1,30}(?:[がを]もらえる|を獲得できる|が手に入る))/u.exec(source);
  if (reward && !/[得拿领領收给給赠贈送]|奖励|獎勵|入手|掉落|解锁|解鎖|换取|換取/u.test(text))
    issues.push({ code: "omission", detail: `请核对是否漏译了条件达成后的奖励「${reward[1]}」` });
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

export const gameReviewSampleRates = [0, 1, 5, 10, 20, 50, 100];

// Stable per source, language and event position, independent of batch order and resume boundaries.
function inReviewSample(entry: GameSemanticEntry, target: string, percent: number) {
  if (!percent || entry.translation === entry.source) return false;
  const identity = JSON.stringify([target, entry.source, entry.reviewScene && gameSceneKey(entry.reviewScene)]);
  let hash = 2166136261;
  for (let i = 0; i < identity.length; i++) hash = Math.imul(hash ^ identity.charCodeAt(i), 16777619);
  return (hash >>> 0) % 100 < percent;
}

export function pendingFormalGameTextReview(entry: GameSemanticEntry, target: string, terms: readonly GameProjectTerm[] = [], samplePercent = 0) {
  if (entry.error || !entry.translation.trim() || entry.translationTarget && entry.translationTarget !== target || gameTextManuallyConfirmed(entry, target)) return;
  const review = currentGameSemanticReview(entry, target);
  const issues = outstandingGameSemanticIssues(entry, target, terms);
  if (review?.state === "uncertain") return { kind: "manual" as const, issues };
  if (review?.state === "failed") return { kind: "retry" as const, issues };
  if (issues.length) return { kind: "unreviewed" as const, issues };
  if (!review && inReviewSample(entry, target, samplePercent)) return { kind: "sampled" as const, issues };
}

export function gameTextReviewQueue(value: Pick<GameTextProject, "entries" | "sceneTranslations" | "glossary"> | null,
  options: Pick<GameTextOptions, "kind" | "target" | "semanticReview" | "sceneAware" | "reviewSamplePercent">,
  eligible?: (entry: GameSemanticEntry) => boolean) {
  const queue = { unreviewed: 0, sampled: 0, retry: 0, manual: 0, reviewed: 0, manualEntries: [] as GameTextManualReviewItem[] };
  if (!value || options.kind === "engine") return queue;
  const parents = new Map(value.entries.filter(entry => entry.selected).map(entry => [entry.source, entry]));
  const count = (entry: GameSemanticEntry, id: string, scene?: GameSceneLocation) => {
    if (eligible && !eligible(entry)) return;
    if ((options.semanticReview !== false || scene || entry.sceneContextPending) && canRecheckGameTextReview(entry, options.target)) queue.reviewed++;
    if (options.semanticReview === false && !entry.sceneContextPending) return;
    const pending = pendingFormalGameTextReview(entry, options.target, value.glossary, options.reviewSamplePercent);
    if (!pending) return;
    queue[pending.kind]++;
    if (pending.kind === "manual") {
      queue.manualEntries.push({ entryId: id, scene,
        reason: gameSemanticReviewReason(currentGameSemanticReview(entry, options.target)?.reason ?? ""),
        issues: pending.issues.map(issue => issue.code === "numbers" ? numberIssue(entry.source, entry.translation) ?? issue : issue),
      });
    }
  };
  const scoped = new Set<string>();
  if (options.sceneAware !== false) for (const scene of value.sceneTranslations ?? []) {
    const parent = parents.get(scene.source);
    if (!parent || scene.target !== options.target) continue;
    scoped.add(scene.source);
    const location = { file: scene.file, event: scene.event, page: scene.page, command: scene.command, slot: scene.slot };
    count({ ...parent, translation: scene.translation, translationTarget: scene.target, error: scene.error, reviewScene: location,
      semanticReview: scene.semanticReview, sceneContextPending: !scene.contextKnown }, parent.id,
      location);
  }
  for (const entry of parents.values()) if (!scoped.has(entry.source))
    count({ ...entry, sceneContextPending: options.sceneAware !== false && (entry.dialoguePositions?.length ?? 0) > 1 }, entry.id);
  return queue;
}
