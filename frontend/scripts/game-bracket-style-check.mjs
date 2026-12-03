import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
Error.stackTraceLimit = 0;

const storage = new Map();
globalThis.localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)), removeItem: key => storage.delete(key), key: index => [...storage.keys()][index] ?? null, get length() { return storage.size; } };
globalThis.window = { addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, location: { hostname: "localhost" } };
const bundle = await build({
  stdin: { contents: `export * as brackets from './gameTextStructure'; export * as diagnostics from './gameTextDiagnostics'; export * as display from './gameDisplayText'; export * as project from './gameTextProject'; export * as prompts from './gamePrompts'; export * as terms from './gameTermMemory'; export * as presets from './gameModelPreset';`,
    resolveDir: fileURLToPath(new URL("../src", import.meta.url)), loader: "ts" },
  bundle: true, write: false, platform: "browser", format: "esm", external: ["fs", "path"],
  define: { "import.meta.env.VITE_API_BASE": '""' },
});
const { brackets, diagnostics, display, project, prompts, terms, presets } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));

const samples = [
  ["魔力で相殺する(MP50消費)", "用魔力抵消（消耗MP50）", "用魔力抵消(消耗MP50)"],
  ["魔法追撃(全体)：炎", "魔法追击（全体）：火", "魔法追击(全体)：火"],
  ["魔法追撃(単体)：雷", "魔法追击（单体）：雷", "魔法追击(单体)：雷"],
  ['"特別な名称"と呼ぶ', "“特别的名称”这个称呼", '"特别的名称"这个称呼'],
  ['"特別な名称"と呼ぶ', "「特别的名称」这个称呼", '"特别的名称"这个称呼'],
  ["『名前』を選ぶ", "“名称”选择", "『名称』选择"],
  ["『「名前」(説明)』", "“‘名称’（说明）”", "『「名称」(说明)』"],
  ["[説明]", "［说明］", "[说明]"],
  ["｛説明｝", "{说明}", "｛说明｝"],
  ["'name'", "‘名称’", "'名称'"],
  ['emoji😀"name"', "表情😀“名称”", '表情😀"名称"'],
];
for (const [source, value, restored] of samples) {
  assert.equal(brackets.gameBracketIssue(source), "");
  assert.equal(brackets.gameBracketIssue(value), "");
  assert.equal(brackets.gameBracketProblem(source, value), "");
  assert.equal(brackets.restoreGameBracketStyle(source, value), restored);
}
const leadingQuote = '"特別な名称"と呼ぶ';
for (const value of ['“特别的名称"这个称呼', '「特别的名称"这个称呼']) {
  assert.equal(brackets.gameBracketProblem(leadingQuote, value), "");
  assert.equal(brackets.restoreGameBracketStyle(leadingQuote, value), '"特别的名称"这个称呼');
}
assert.ok(brackets.gameBracketProblem(leadingQuote, '“特别的名称这个称呼'));
assert.ok(brackets.gameBracketProblem(leadingQuote, "“用'名称'作强调”这个称呼"));
let quoteAttempts = 0;
const protectedQuote = await display.translateGameDisplayText(leadingQuote, async input => {
  if (++quoteAttempts < 3) return '"特别的名称这个称呼';
  const [open, close] = input.match(/\{LLMCHAT_FORMAT_\d+\}/g);
  return open + "特别的名称" + close + "这个称呼";
}, "zh-CN", "ja");
assert.equal(quoteAttempts, 3);
assert.equal(protectedQuote, '"特别的名称"这个称呼');
await assert.rejects(display.translateGameDisplayText(leadingQuote, async () => '"特别的名称这个称呼', "zh-CN", "ja"), /未成对/);
for (const value of ["don't", "Alice's sword", "James' shield", "it’s fine", "5' 10\" tall", String.raw`an escaped \"name\"`]) {
  assert.equal(brackets.gameBracketIssue(value), "", "word apostrophes, units and escapes are not quote delimiters");
}
for (const value of ["『名称」", "（说明)", "[说明", "说明】", '"name', "(『说明)』"]) assert.ok(brackets.gameBracketIssue(value));
for (const [source, value] of [["(説明)", "[说明]"], ["『説明』", "说明"], ["説明", "“说明”"], ["『説明』", "《说明》"], ["(説明[条件])", "[说明(条件)]"]]) {
  assert.ok(brackets.gameBracketProblem(source, value));
  assert.equal(brackets.restoreGameBracketStyle(source, value), value, "do not repair missing, additional, reordered or different-family delimiters");
}
console.log("PASS equivalent punctuation styles, ASCII quotes, contractions, nesting and source-style restoration without accepting malformed structures");

const input = '説明 "{LLMCHAT_FORMAT_0}の名前" を選ぶ{LLMCHAT_FORMAT_1}';
const pieces = brackets.splitGameTranslationSpans(input);
assert.ok(pieces.includes('説明 "{LLMCHAT_FORMAT_0}の名前" を選ぶ'));
assert.ok(pieces.includes("{LLMCHAT_FORMAT_1}"));
assert.equal(pieces.join(""), input);

let calls = 0;
const controlsSource = String.raw`\C[2]"選択肢"を選ぶ(MP50消費)`;
const translated = await display.translateGameDisplayText(controlsSource, async text => {
  calls++;
  return text.replace('"選択肢"', "“选项”").replace("を選ぶ", "选择").replace("(MP50消費)", "（消耗MP50）");
}, "zh-CN", "ja");
assert.equal(calls, 1, "do not retry an otherwise valid translation solely for punctuation style");
assert.equal(translated, String.raw`\C[2]"选项"选择(消耗MP50)`);
assert.equal(project.gameTextProblem(controlsSource, translated), "");
const quotedControl = String.raw`『\I[251]説明』を選ぶ`;
const result = await display.translateGameDisplayText(quotedControl, async text => {
  assert.equal(brackets.gameBracketIssue(text), "", "the model sees the opening quote even when it precedes a control marker");
  return text.replace("『", "“").replace("』", "”").replace("説明", "说明").replace("を選ぶ", "选择");
}, "zh-CN", "ja");
assert.equal(result, String.raw`『\I[251]说明』选择`);
const retainedChineseQuote = String.raw`『中文\V[19]の説明』を選ぶ`;
const retainedResult = await display.translateGameDisplayText(retainedChineseQuote, async text => {
  assert.equal(brackets.gameBracketIssue(text), "", "do not hide a half-quote with an already-target-language fragment");
  return text.replace("の説明", "的说明").replace("を選ぶ", "选择");
}, "zh-CN", "ja");
assert.equal(retainedResult, String.raw`『中文\V[19]的说明』选择`);
assert.ok(project.gameTextProblem(String.raw`\C[2]説明`, String.raw`\C[3]说明`));
assert.ok(project.gameTextProblem(String.raw`\C[2]説明`, String.raw`\C［2］说明`));
assert.ok(project.gameTextProblem("{0}の説明", "｛0｝的说明"));
assert.ok(project.gameTextProblem("%1の説明", "%2的说明"));
assert.equal(await display.translateGameDisplayText("『こんにちは』", async () => "『你好」", "zh-CN", "ja"), "『你好』", "restore mixed quote styles when opening/closing positions still match the source");
await assert.rejects(display.translateGameDisplayText("『こんにちは』", async () => "『你好]", "zh-CN", "ja"), /括号|引用/);
console.log("PASS actual model-output path restores source symbols in one request and still rejects changed controls, placeholders and broken pairs");

const termRows = ["魔法追撃(全体)：炎", "魔法追撃(単体)：雷"].map((source, index) => ({ id: String(index), source, translation: "", error: "", selected: true, rpgTextKind: "skill" }));
const prepared = await terms.prepareGameTerms(termRows, termRows, "zh-CN", [], name => display.translateGameDisplayText(name, async () => name.includes("全体") ? "魔法追击（全体）：火" : "魔法追击（单体）：雷", "zh-CN", "ja"), new AbortController().signal);
assert.equal(prepared.issues.size, 0);
assert.equal(prepared.terms.get(termRows[0].source), "魔法追击(全体)：火");
assert.equal(prepared.terms.get(termRows[1].source), "魔法追击(单体)：雷");
const imported = project.importGameText([{ ...termRows[0] }], JSON.stringify({ [termRows[0].source]: "魔法追击（全体）：火" }), false, "replace");
assert.equal(imported.changed, 1);
assert.equal(imported.issues.length, 0);
console.log("PASS both reported skill-name failures can pass terminology validation and equivalent imported punctuation is accepted");

const scenes = new Set(["text", "dialogue", "names", "image", "review"]);
for (const preset of prompts.BUILTIN_GAME_PROMPTS.filter(row => scenes.has(row.scene))) {
  assert.ok(preset.prompt.includes(prompts.GAME_STRUCTURE_PROMPT), preset.id);
  assert.ok(preset.prompt.includes("不自动把半角括号中文化"), preset.id);
  assert.ok(preset.prompt.includes("英文直引号"), preset.id);
  assert.ok(prompts.gameTaskPrompt(preset.scene, { [preset.scene]: preset.id }).includes(prompts.GAME_STRUCTURE_PROMPT));
}
const current = { text: { options: { kind: "llm", source: "ja", target: "zh-CN", joinLines: true, engines: [] }, roles: {} } };
for (const config of presets.builtinGameTestConfigurations(current)) for (const [scene, role] of Object.entries(config.value.text.roles)) {
  if (scenes.has(scene)) assert.ok(prompts.gameTaskPrompt(scene, { [scene]: role.prompt }).includes("不自动把半角括号中文化"));
}
prompts.saveGamePromptCatalog([{ id: "custom", name: "自定义", scene: "text", prompt: "保留我的翻译要求" }]);
const custom = prompts.gameTaskPrompt("text", { text: "custom" });
assert.ok(custom.includes("保留我的翻译要求"));
assert.ok(custom.includes(prompts.GAME_STRUCTURE_PROMPT));
console.log("PASS every related built-in prompt/default configuration and custom prompt's common rules use the updated symbol policy");

const quotedTerm = '私は"悪魔"だ';
let wrappedCalls = 0;
const wrappedTerm = await display.translateGameDisplayText(quotedTerm, async text => {
  wrappedCalls++;
  return text.replace("私は", "我是").replace("だ", "").replace(/\{LLMCHAT_FORMAT_\d+\}/g, marker => "{" + marker + "}");
}, "zh-CN", "ja", new Map([["悪魔", "恶魔"]]));
assert.equal(wrappedTerm, '我是"恶魔"');
assert.equal(wrappedCalls, 1);
const intentionalBraces = await display.translateGameDisplayText("{{0}}の説明", async text => text.replace("の説明", "的说明"), "zh-CN", "ja");
assert.equal(intentionalBraces, "{{0}}的说明", "preserve double braces that already existed in the input");
await assert.rejects(display.translateGameDisplayText(String.raw`こんにちは\V[19]の説明`, async () => "你好{{LLMCHAT_FORMAT_99}}", "zh-CN", "ja"), /标记|控制符/, "do not repair unknown or invented placeholder IDs");
const newlineSource = "最初の行\n次の行";
assert.equal(await display.translateGameDisplayText(newlineSource, async () => String.raw`第一行\n第二行`, "zh-CN", "ja"), "第一行\n第二行");
assert.equal(await display.translateGameDisplayText(newlineSource, async () => String.raw`第一行\\n第二行`, "zh-CN", "ja"), "第一行\n第二行", "decode doubled model-output escaping without leaving a stray backslash");
assert.equal(await display.translateGameDisplayText("最初の行\r\n次の行", async () => String.raw`第一行\r\n第二行`, "zh-CN", "ja"), "第一行\r\n第二行");
const mixedNewlines = String.raw`最初の行\n注釈` + "\n次の行";
const mixedResult = await display.translateGameDisplayText(mixedNewlines, async text => text.replace("最初の行", "第一行").replace("注釈", "注释").replace("次の行", "第二行").replace(/\n/g, String.raw`\n`), "zh-CN", "ja");
assert.equal(mixedResult, String.raw`第一行\n注释` + "\n第二行", "restore the model's encoded line break without decoding protected source controls");
await assert.rejects(display.translateGameDisplayText("こんにちは", async () => String.raw`你好\n第二行`, "zh-CN", "ja"), /占位符|转义/);
await assert.rejects(display.translateGameDisplayText("煙が出た", async () => "（冒烟了）", "zh-CN", "ja"), /括号|引用/);
console.log("PASS redundant marker wrappers, mixed quote styles and encoded newlines are repaired while real added brackets and controls remain errors");

let verbatimCalls = 0;
assert.equal(await display.translateGameDisplayText("%1は本を開いた。", async () => {
  verbatimCalls++;
  return "%1打开了书。";
}, "zh-CN", "ja"), "%1打开了书。");
assert.equal(verbatimCalls, 1, "the model's exact engine parameter is accepted");

const quotedRetry = [];
const completeGroup = await display.translateGameDisplayText(String.raw`『\I[251]説明』を選ぶ`, async input => {
  quotedRetry.push(input);
  return quotedRetry.length === 1 ? "选择『说明』" : String.raw`选择『\I[251]说明』`;
}, "zh-CN", "ja");
assert.deepEqual(quotedRetry, ["『{LLMCHAT_FORMAT_0}説明』を選ぶ", String.raw`『\I[251]説明』を選ぶ`]);
assert.equal(completeGroup, String.raw`选择『\I[251]说明』`, "retry the whole group with the original engine control");

for (const [source, tail, expected] of [
  ["%1の魔力が戻った。", "魔力恢复了。", "%1的魔力恢复了。"],
  [String.raw`\C[2]\P[1]が扉を開けた。`, "打开了门。", String.raw`\C[2]\P[1]打开了门。`],
]) {
  const requests = [];
  const result = await display.translateGameDisplayText(source, async (input, _context, _reason, instruction) => {
    requests.push(input);
    if (requests.length < 3) return tail;
    assert.match(instruction, /程序会在译文前保留原参数/);
    assert.ok(!input.match(/%1|\\P|FORMAT/));
    return tail;
  }, "zh-CN", "ja");
  assert.equal(result, expected);
  assert.equal(project.gameTextProblem(source, result), "");
  assert.equal(requests.length, 3);
}
await assert.rejects(display.translateGameDisplayText("%1を追いかけた。", async () => "追赶了。", "zh-CN", "ja"), /未保留原文参数/);
await assert.rejects(display.translateGameDisplayText("%1は扉を開けた。", async () => "他打开了门。", "zh-CN", "ja"), /未保留原文参数/);
console.log("PASS verbatim parameters, whole quote retry, safe Japanese subject and possessive recovery, and refusal to guess ambiguous roles");

const glossarySource = "青風城に戻った。";
let termCalls = 0;
assert.equal(await display.translateGameDisplayText(glossarySource, async (input, _context, _reason, instruction) => {
  if (++termCalls === 1) return "回去了。";
  assert.match(input, /^青风城/u);
  assert.match(instruction, /固定译名/u);
  return "回到了青风城。";
}, "zh-CN", "ja", new Map([["青風城", "青风城"]])), "回到了青风城。");
assert.equal(termCalls, 2);

let lineCalls = 0;
assert.equal(await display.translateGameDisplayText("最初の行\r\n　次の行", async () => {
  lineCalls++;
  return "第一行\n第二行";
}, "zh-CN", "ja", new Map(), true, true), "第一行\r\n　第二行");
assert.equal(lineCalls, 1, "restore a line break emitted literally while preserving source indentation");

let decorationCalls = 0;
assert.equal(await display.translateGameDisplayText("『説明』を選んだ。", async (input, _context, reason, instruction) => {
  if (++decorationCalls < 3) return "〖店员〗选择了『说明』。";
  assert.match(reason, /括号或引用/u);
  assert.match(instruction, /不得自行加〖〗/u);
  const [left, right] = input.match(/\{LLMCHAT_FORMAT_\d+\}/g);
  return `选择了${left}说明${right}。`;
}, "zh-CN", "ja"), "选择了『说明』。");
assert.equal(decorationCalls, 3);
let residueCalls = 0;
assert.equal(await display.translateGameDisplayText("扉が開いた。", async (_input, _context, _reason, instruction) => {
  if (++residueCalls === 1) return "門が開いた。";
  assert.match(instruction, /可译的日文正文和姓名转为中文/u);
  return "门开了。";
}, "zh-CN", "ja"), "门开了。");
assert.equal(residueCalls, 2);
console.log("PASS literal glossary recovery, preserved dialogue layout and explicit added-bracket repair instruction");

let inventedCalls = 0;
assert.equal(await display.translateGameDisplayText("扉を閉じた。", async (_input, _context, _reason, instruction) => {
  if (++inventedCalls === 1) return "{LLMCHAT_FORMAT_29}关上了门。";
  assert.match(instruction, /没有受保护.*不得添加/u);
  return "关上了门。";
}, "zh-CN", "ja"), "关上了门。");
assert.equal(inventedCalls, 2);
await assert.rejects(display.translateGameDisplayText("扉を閉じた。", async () => "{LLMCHAT_FORMAT_29}关上了门。", "zh-CN", "ja"), /添加了原文没有的格式标记/);

const parameters = String.raw`ネコが\P[1]から\P[2]へ走った。`;
let aliasCalls = 0;
const recovered = await display.translateGameDisplayText(parameters, async (input, _context, _reason, instruction) => {
  if (++aliasCalls < 3) return "小猫跑过去了。";
  assert.match(input, /〔队伍成员1〕.*〔队伍成员2〕/u);
  assert.match(instruction, /原样保留一次/u);
  return "小猫从〔队伍成员1〕跑向〔队伍成员2〕。";
}, "zh-CN", "ja");
assert.equal(recovered, String.raw`小猫从\P[1]跑向\P[2]。`);
assert.equal(project.gameTextProblem(parameters, recovered), "");
await assert.rejects(display.translateGameDisplayText(parameters, async () => "小猫从〔队伍成员2〕跑向〔队伍成员1〕。", "zh-CN", "ja"), /未保留原文参数/u);
console.log("PASS hallucinated marker correction and reversible aliases with exact parameter count and order");

await assert.rejects(display.translateGameDisplayText("%1は本を開いた。", async () => "他打开了书。", "zh-CN", "ja"), error => {
  assert.match(error.message, /未保留原文参数/u);
  assert.equal(error.candidate, "他打开了书。", "the most recent rejected whole reply remains available without inventing the missing parameter");
  return true;
});
console.log("PASS failed validation carries the rejected model reply separately from the accepted translation");

const titleSource = String.raw`\P[1]は図書館を訪れた。`;
const withTitle = "〖待翻译文本〗\n" + String.raw`\P[1]去了圖書館。`;
assert.equal(await display.translateGameDisplayText(titleSource, async () => withTitle, "zh-CN", "ja"), String.raw`\P[1]去了图书馆。`);
const titleMarks = diagnostics.gameTextFailureMarks(titleSource, withTitle, "译文括号结构不同");
assert.deepEqual(titleMarks.candidate.map(span => withTitle.slice(span.start, span.end)), ["〖待翻译文本〗"]);
const normalTitleSource = "〖待翻译文本〗\n説明を読んだ。";
assert.equal(await display.translateGameDisplayText(normalTitleSource, async () => "〖待翻译文本〗\n阅读了说明。", "zh-CN", "ja"), "〖待翻译文本〗\n阅读了说明。");

const repeatedTermSource = "花粉症がひどい。花粉症の薬を飲んだ。";
const repeatedTermOutput = "花粉过敏很严重。吃了治疗花粉过敏的药。";
assert.equal(await display.translateGameDisplayText(repeatedTermSource, async () => repeatedTermOutput, "zh-CN", "ja", new Map([["花粉症", "花粉过敏"]])), repeatedTermOutput);

let informedRetries = 0;
const markerSource = String.raw`\P[1]は暗闇から戻った。`;
await assert.rejects(display.translateGameDisplayText(markerSource, async (_input, _context, _reason, instruction) => {
  if (instruction?.includes("清单是数据")) {
    informedRetries++;
    assert.match(instruction, /人物参数直接指代角色/u);
    assert.match(instruction, /"source":"暗闇","translation":"黑暗"/u);
  }
  return String.raw`\P[1]从阴影里回来了。`;
}, "zh-CN", "ja", new Map([["暗闇", "黑暗"]])), error => {
  assert.match(error.message, /固定译名「暗闇 → 黑暗」/u);
  assert.doesNotMatch(error.message, /原文参数或控制符/u);
  assert.deepEqual(error.marks.source.map(span => markerSource.slice(span.start, span.end)), ["暗闇"]);
  return true;
});
assert.equal(informedRetries, 1);
let reorderedCalls = 0;
assert.equal(await display.translateGameDisplayText(String.raw`理性を取り戻した\P[1]は暗闇へ歩いた。`, async () => {
  reorderedCalls++;
  return String.raw`\P[1]恢复理智后走向黑暗。`;
}, "zh-CN", "ja", new Map([["理性", "理智"], ["暗闇", "黑暗"]])), String.raw`\P[1]恢复理智后走向黑暗。`);
assert.equal(reorderedCalls, 1, "shifting a fixed term around a preserved parameter is valid Chinese word order");
const simplify = await display.gameChineseConverter("zh-CN");
assert.equal(simplify(String.raw`\F[繁體]微風保護了\nc<風鈴>。`), String.raw`\F[繁體]微风保护了\nc<风铃>。`);
assert.equal(simplify("在繁體館裏看書。", ["繁體館"]), "在繁體館里看书。");
assert.equal((await display.gameChineseConverter("zh-TW"))("微風保護了我。"), "微風保護了我。");
console.log("PASS verbatim prompt heading cleanup, exact highlighted diagnostics, per-retry control/term instructions and simplified output");

const automaticLabels = new Map([["長い", "长"], ["行動", "行动"], ["キラキラ", "闪耀"], ["アリス", "爱丽丝"]]);
const manualGlossary = new Map([["魔結晶", "魔晶石"]]);
for (const [source, candidate] of [
  ["長い間動力として使われていた。", "长期被当作动力使用。"],
  [String.raw`おかしな行動に見えても、\P[1]にとっては日常だ。`, String.raw`即使行为看起来奇怪，对\P[1]来说也是日常。`],
  ["キラキラしたものが転がってきた。", "一个发光的东西滚了过来。"],
]) {
  let requests = 0;
  assert.equal(await display.translateGameDisplayText(source, async input => {
    requests++;
    assert.match(input, /長い間|行動|キラキラ/u, "keep automatic database labels readable in prose");
    return candidate;
  }, "zh-CN", "ja", automaticLabels, false, false, true, manualGlossary), candidate);
  assert.equal(requests, 1);
}
assert.equal(await display.translateGameDisplayText("アリス", async () => assert.fail("standalone names still reuse their known labels"),
  "zh-CN", "ja", automaticLabels, false, false, true, manualGlossary), "爱丽丝");
assert.equal(await display.translateGameDisplayText(String.raw`\nc<アリス>キラキラした魔結晶を拾った。`, async input =>
  input.replace("キラキラした", "发光的").replace("を拾った。", "被捡起来了。"),
  "zh-CN", "ja", automaticLabels, false, false, true, manualGlossary), String.raw`\nc<爱丽丝>发光的魔晶石被捡起来了。`);
await assert.rejects(display.translateGameDisplayText("魔結晶があった。", async () => "那里有一块石头。",
  "zh-CN", "ja", automaticLabels, false, false, true, manualGlossary), /固定译名「魔結晶 → 魔晶石」/u);
console.log("PASS automatic database labels stay flexible in dialogue while standalone names, speaker tags and explicit glossary terms keep their rules");
