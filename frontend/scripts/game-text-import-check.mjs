import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const bundled = await build({
  stdin: {contents: 'export * from "./gameTextProject"; export {translateUnitySession} from "./unityTranslationSession";',
    resolveDir: fileURLToPath(new URL("../src/", import.meta.url)), loader: "ts" },
  bundle: true, write: false, platform: "browser", format: "esm",
  define: { "import.meta.env.VITE_API_BASE": '""' },
});
globalThis.window = { addEventListener() {}, removeEventListener() {}, location: { hostname: "localhost" } };
globalThis.localStorage = { getItem() { return null; }, setItem() {} };
const { importGameText, gameTextProblem, gameTextImportPartial, gameTextDictionary, acceptGameTextTranslation, createGameTextValidator, translateUnitySession } = await import("data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].text).toString("base64"));
const entry = (id, source, translation = "") => ({ id, source, translation, error: "", selected: true });
const run = (entries, dictionary, mode = "replace") => importGameText(entries, JSON.stringify(dictionary), false, mode);

const sample180 = "\\F[dungeon03]懐かしいわね、全てはこんな形をしていたはずなのに……\nこの空も周りの景色も、全部幻だなんて笑える話だわ";
const firstLine = "懐かしいわね、全てはこんな形をしていたはずなのに……";
const secondLine = "この空も周りの景色も、全部幻だなんて笑える話だわ";
const face = run([entry("180", sample180)], { [firstLine]: "真令人怀念啊……", [secondLine]: "这一切都是幻象。" });
assert.equal(face.entries[0].translation, "\\F[dungeon03]真令人怀念啊……\n这一切都是幻象。");
const alternate = run([entry("180", sample180)], {
  [firstLine + "\n" + secondLine]: "怀念过去……\n原来都是幻象。",
  [firstLine]: "真令人怀念啊……", [secondLine]: "这一切都是幻象。",
});
assert.equal(alternate.audit.fileUsed, 1);
assert.equal(alternate.audit.fileUnused, 2);
assert.equal(alternate.unmatched, 0);
assert.equal(alternate.audit.details.filter(row => row.status === "备选未使用").length, 2);

const parameters = [
  entry("1", "%1が出現！"),
  entry("2", "%1 の%2を得た"),
  entry("3", "%1\\G 手に入れた！"),
  entry("4", "\\P[1]が戻ってきた\nまた会いましょう"),
  entry("5", "\\c[1]こんにちは\\c[0]、\\N[2]さん"),
];
const snapshot = JSON.stringify(parameters);
const dict = { "が出現！": "出现了！", "の": "的", "を得た": "已获得", "手に入れた！": "获得了！", "が戻ってきた\nまた会いましょう": "回来了\n再会吧", "こんにちは": "你好", "、": "，", "さん": "先生" };
const result = run(parameters, dict);
assert.deepEqual(result.entries.map(row => row.translation), ["%1出现了！", "%1 的%2已获得", "%1\\G 获得了！", "\\P[1]回来了\n再会吧", "\\c[1]你好\\c[0]、\\N[2]先生"]);
assert.equal(result.issues.length, 0);
assert.equal(result.fragmentMatched, 5);
assert.equal(JSON.stringify(parameters), snapshot);
for (const row of result.entries) assert.equal(gameTextProblem(row.source, row.translation), "");
assert.equal(run(result.entries, dict, "fill").audit.fileUsed, result.audit.fileUsed);

const missing = run([entry("1", "%1が出現！"), entry("2", "\\P[1]こんにちは\n未登録の文章")], { "が出現！": "出现了！", "こんにちは": "你好" });
assert.equal(missing.entries[0].translation, "%1出现了！");
assert.equal(missing.entries[1].translation, "\\P[1]你好\n未登録の文章");
assert.deepEqual(gameTextImportPartial(missing.entries[1]).unmatched, ["未登録の文章"]);
assert.equal(missing.issues.length, 0);
assert.equal(gameTextDictionary(missing.entries)[missing.entries[1].source], missing.entries[1].translation);
const speaker = run([entry("1", "\\nc<リナ>こんにちは")], { "こんにちは": "你好" });
assert.equal(speaker.changed, 0, "do not silently preserve untranslated speaker names");
const collision = run([entry("1", "%1が出現！")], { " が出現！": "出现了！", "が出現！ ": "现身了！" });
assert.equal(collision.changed, 0);
assert.match(collision.issues[0].reason, /不同译文/);
const invalid = run([entry("1", "%1が出現！"), entry("2", "待って！", "原译")], { "が出現！": "出现了！", "待って！": "！！！" });
assert.equal(invalid.changed, 1);
assert.equal(invalid.entries[1].translation, "原译");
assert.equal(invalid.issues.length, 1);
const width = run([entry("TP", "TP")], { "ＴＰ": "TP" });
assert.equal(width.entries[0].translation, "TP");
assert.equal(width.audit.fileUsed, 1);
const widthConflict = run([entry("1", "ABC")], { "ＡＢＣ": "甲", "AＢＣ": "乙" });
assert.equal(widthConflict.changed, 0);
assert.match(widthConflict.issues[0].reason, /不同译文/);
const injected = run([entry("1", "%1が出現！")], { "が出現！": "%2出现了！" });
assert.equal(injected.changed, 0, "reject added parameters");
const csv = importGameText([entry("1", "こんにちは"), entry("2", "待って！")], "id,source,translation\n1,こんにちは,你好\n2,待って！,！！！", true, "replace");
assert.equal(csv.changed, 1);
assert.equal(csv.issues.length, 1);
const picnic = "『PICNIC』\n難易度が低く、ゲーム慣れしていない人でも気軽に楽しめるモードです";
const prompt = "このモードで始めますか？";
const picnicResult = run([entry("1209", picnic + "\n" + prompt)], { [picnic]: "『PICNIC』\n这是低难度模式", [prompt]: "要以此模式开始吗？" });
assert.equal(picnicResult.entries[0].translation, "『PICNIC』\n这是低难度模式\n要以此模式开始吗？");
const partition = run([entry("1", "一行目\n二行目\n三行目")], { "一行目\n二行目": "甲\n乙", "一行目": "甲", "二行目\n三行目": "乙\n丙" });
assert.equal(partition.entries[0].translation, "甲\n乙\n丙", "choose a complete partition rather than a dead-end longer prefix");
const backtrack = run([entry("1", "一行目\n二行目\n三行目")], { "一行目\n二行目": "甲乙", "一行目": "甲", "二行目\n三行目": "乙丙" });
assert.equal(backtrack.entries[0].translation, "甲\n乙丙", "backtrack when the longest block leaves an unmatched suffix");
const groupedFile = { "こんにちは\nまたね": "你好\n再见" };
const splitScan = run([entry("1", "こんにちは"), entry("2", "またね")], groupedFile);
assert.deepEqual(splitScan.entries.map(row => row.translation), ["你好", "再见"]);
assert.equal(splitScan.audit.fileUsed, 1);
const partialFile = run([entry("1", "こんにちは")], groupedFile);
assert.equal(partialFile.audit.filePartiallyUsed, 1);
assert.equal(partialFile.audit.fileUsed, 0);
assert.deepEqual(partialFile.audit.details[0].usedLines, [1]);
const uneven = run([entry("1", "こんにちは")], { "こんにちは\nまたね": "你好，再见" });
assert.equal(uneven.changed, 0);
assert.equal(uneven.audit.details[0].lineSplit.available, false);
const explicitLine = run([entry("1", "こんにちは")], { ...groupedFile, "こんにちは": "您好" });
assert.equal(explicitLine.entries[0].translation, "您好");
const crlf = run([entry("1", "一行目\r\n二行目\r\n三行目")], { "一行目\n二行目": "甲\n乙", "三行目": "丙" });
assert.equal(crlf.entries[0].translation, "甲\n乙\r\n丙");
const nightmare = "『NIGHTMARE』\n\\C[14]非常に高い難易度です\\C[0]\n敗北するほどクリアが難しくなります";
const nightmareResult = run([entry("1208", nightmare)], { "非常に高い難易度です": "这是极高难度", "敗北するほどクリアが難しくなります": "失败越多，通关越困难" });
assert.equal(nightmareResult.entries[0].translation, "『NIGHTMARE』\n\\C[14]这是极高难度\\C[0]\n失败越多，通关越困难");
assert.deepEqual(nightmareResult.audit.retainedFragments, [{ id: "1208", fragments: ["NIGHTMARE"] }]);
for (const [open, close] of [["(", ")"], ["[", "]"], ["{", "}"], ["（", "）"], ["【", "】"], ["「", "」"]]) {
  const source = "剣で与えたダメージが少し性感になって返ってくる\n" + open + "性感反動率+5%" + close;
  const value = run([entry("rate", source)], { "剣で与えたダメージが少し性感になって返ってくる": "剑造成的伤害有少量反弹", "性感反動率+5%": "反弹率+5%" });
  assert.equal(value.entries[0].translation, "剑造成的伤害有少量反弹\n" + open + "反弹率+5%" + close);
  assert.equal(gameTextProblem(source, value.entries[0].translation), "");
}
const missingStyle = run([entry("style", "\\C[14]非常に高い難易度です\\C[0]")], { "\\C[14]非常に高い難易度です\\C[0]": "这是极高难度" });
assert.equal(missingStyle.entries[0].translation, "\\C[14]这是极高难度\\C[0]");
assert.equal(missingStyle.audit.displayControlsRestored, 1);
const changedStyle = run([entry("style", "\\C[14]非常に高い難易度です\\C[0]")], { "\\C[14]非常に高い難易度です\\C[0]": "\\C[3]这是极高难度\\C[0]" });
assert.equal(changedStyle.changed, 0, "do not overwrite conflicting supplied controls");
const missingParameter = run([entry("param", "%1が出現！")], { "%1が出現！": "出现了！" });
assert.equal(missingParameter.changed, 0, "missing dynamic parameters still require validation");
const englishSource = importGameText([entry("en", "NIGHTMARE\nこんにちは")], JSON.stringify({ "こんにちは": "你好" }), false, "replace", false, "en");
assert.equal(englishSource.entries[0].translation, "NIGHTMARE\n你好");
assert.deepEqual(gameTextImportPartial(englishSource.entries[0]).unmatched, ["NIGHTMARE"], "untranslated source-language text remains explicitly pending");
const controlFile = { "こんにちは\\C[2]またね": "你好\\C[2]再见" };
const splitControl = run([entry("1", "こんにちは"), entry("2", "またね")], controlFile);
assert.deepEqual(splitControl.entries.map(row => row.translation), ["你好", "再见"]);
assert.equal(splitControl.audit.fileUsed, 1);
const partialControl = run([entry("1", "こんにちは")], controlFile);
assert.equal(partialControl.audit.filePartiallyUsed, 1);
assert.equal(partialControl.audit.details[0].usedParts[0].text, "こんにちは");
const edgeAlias = run([entry("1", "こんにちは")], { "\\C[1]こんにちは\\C[0]": "你好" });
assert.equal(edgeAlias.entries[0].translation, "你好");
assert.equal(edgeAlias.audit.fileUsed, 1);
const actualPlaceholder = run([entry("1", "こんにちは{name}")], { "こんにちは": "你好" });
assert.equal(actualPlaceholder.entries[0].translation, "你好{name}");
assert.ok(gameTextProblem("こんにちは{name}", "你好{other}"));
assert.ok(gameTextProblem("こんにちは", '{"translation":""}'));
for (const [open, close] of [["(", ")"], ["[", "]"], ["{", "}"], ["（", "）"], ["［", "］"], ["｛", "｝"]]) {
  const source = "外側全文" + open + "括内全文" + close;
  const whole = run([entry("1", source)], { [source]: "完整译文" + open + "括内译文" + close, "外側全文": "不应选外", "括内全文": "不应选内" });
  assert.equal(whole.entries[0].translation, "完整译文" + open + "括内译文" + close);
  assert.equal(whole.audit.partialEntries.length, 0);
  const outside = run([entry("1", source)], { "外側全文": "外侧译文" });
  assert.equal(outside.entries[0].translation, "外侧译文" + open + "括内全文" + close);
  assert.deepEqual(gameTextImportPartial(outside.entries[0]).unmatched, ["括内全文"]);
  const inside = run([entry("1", source)], { "括内全文": "括内译文" });
  assert.equal(inside.entries[0].translation, "外側全文" + open + "括内译文" + close);
  assert.deepEqual(gameTextImportPartial(inside.entries[0]).unmatched, ["外側全文"]);
  assert.equal(run([entry("1", source)], { "外側全": "不能替换短子串", "括内全": "不能替换短子串" }).changed, 0);
  assert.equal(run([entry("1", source)], { ["外側全文" + open]: "不能只匹配左半边", ["括内全文" + close]: "不能只匹配右半边" }).changed, 0);
  assert.equal(run([entry("1", open + "括内全文")], { "括内全文": "不能按半括号拆分" }).changed, 0);
}
const linePriority = run([entry("1", "外側全文(括内全文)\n第二行全文")], { "外側全文(括内全文)": "整行(译文)", "外側全文": "不应选片段", "括内全文": "不应选片段" });
assert.equal(linePriority.entries[0].translation, "整行(译文)\n第二行全文");
assert.equal(linePriority.audit.partialEntries.length, 1);
assert.equal(run([entry("1", "外側全文，続き(括内全文)")], { "外側全文": "不能截断连续正文" }).changed, 0);
assert.equal(run([entry("1", "外側全文(括内全文]")], { "外側全文": "错配括号不能成为分割点" }).changed, 0);
const restoredPartial = JSON.parse(JSON.stringify(linePriority.entries[0]));
assert.ok(gameTextImportPartial(restoredPartial));
assert.equal(gameTextImportPartial({ ...restoredPartial, translation: "完整新译文" }), undefined);
const fullReplacement = run(linePriority.entries, { "外側全文(括内全文)\n第二行全文": "全文(已译)" });
assert.equal(fullReplacement.entries[0].translation, "全文(已译)");
assert.equal(gameTextImportPartial(fullReplacement.entries[0]), undefined);
const literalExample = run([entry("1", "yyyyy(xxxx)")], { yyyyy: "外部译文" });
assert.equal(literalExample.entries[0].translation, "外部译文(xxxx)");
assert.equal(run([entry("1", "yyyyy(xxxx)")], { yy: "不得截短", xx: "不得截短" }).changed, 0);
const mixedLines = run([entry("1", "外側全文(括内全文)\n第二行全文")], { "外側全文": "外部译文", "第二行全文": "第二行译文" });
assert.equal(mixedLines.entries[0].translation, "外部译文(括内全文)\n第二行译文");
const sameTextFull = run(mixedLines.entries, { "外側全文(括内全文)\n第二行全文": mixedLines.entries[0].translation });
assert.equal(sameTextFull.changed, 1, "full matching clears partial metadata even when the text is identical");
assert.equal(gameTextImportPartial(sameTextFull.entries[0]), undefined);
console.log("PASS game text import: face controls, parameters, literal fragments, multi-line blocks, missing fragments, ambiguity, partial validation and provenance");

const partialEntry=(id,source,translation,unmatched)=>({
  ...entry(id,source,translation),translationTarget:"zh-CN",
  file:"MTool.json",container:"",objectId:"",locator:"",kind:"文本",
  importPartial:{translation,unmatched},error:"仍有未替换的导入原文"
});
const sharedHan=partialEntry("2121","ミラ通常攻撃(拘束中)","米拉普通攻击(拘束中)",["拘束中"]);
assert.ok(gameTextImportPartial(sharedHan),"legacy imported value is pending until confirmed");
const accepted=acceptGameTextTranslation(sharedHan,"zh-CN");
assert.equal(accepted.translation,sharedHan.translation);
assert.equal(gameTextImportPartial(accepted),undefined);
assert.equal(accepted.error,"");
assert.deepEqual(accepted.translationResult,{translation:sharedHan.translation,target:"zh-CN"});
assert.ok(gameTextImportPartial(sharedHan),"manual acceptance returns a new value");
const genuine=partialEntry("bad","ミラ通常攻撃(未登録の文章)","米拉普通攻击(未登録の文章)",["未登録の文章"]);
assert.throws(()=>acceptGameTextTranslation(genuine,"zh-CN"),/日文/);
assert.throws(()=>acceptGameTextTranslation({...sharedHan,translation:"米拉普通攻击(拘束中"},"zh-CN"),/括号/);
const restored=JSON.parse(JSON.stringify(accepted));assert.equal(gameTextImportPartial(restored),undefined);
const rows=[{...sharedHan,error:""},{...genuine,error:""},entry("done","体力が回復した。","体力恢复了。")];
rows[0].layoutDraft=sharedHan.translation;rows[0].layoutDraftTarget="zh-CN";
const requests=[],snapshots=[];
const pendingValues=new Map(rows.filter(gameTextImportPartial).map(e=>[e.source,e.translation]));
await translateUnitySession(rows,new Map(),{
  signal:new AbortController().signal,targetLanguage:"zh-CN",concurrency:1,
  canReuseTranslation:e=>!gameTextImportPartial(e),
  canReuseDraft:(src,dst)=>pendingValues.get(src)!==dst,
  validate:createGameTextValidator(false,"zh-CN"),
  translate:async src=>{requests.push(src);return rows.find(e=>e.source===src).translation;},
  onValidated:row=>Object.assign(row,acceptGameTextTranslation(row,"zh-CN")),
  persist:async changes=>{
    snapshots.push(JSON.parse(JSON.stringify(changes)));
  }
});
assert.deepEqual(requests,[sharedHan.source,genuine.source],"neither imported text nor its matching layout draft can bypass a new request");
assert.equal(gameTextImportPartial(rows[0]),undefined);
assert.equal(rows[0].translation,sharedHan.translation);
assert.ok(gameTextImportPartial(rows[1]));
assert.match(rows[1].error,/日文/);
assert.equal(rows[2].translation,"体力恢复了。");
assert.ok(snapshots.length);
console.log("PASS identical validated translation accepts shared Han, rejects Japanese residue and broken controls, preserves other rows and imported drafts");
