import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
Error.stackTraceLimit = 0;
globalThis.localStorage = { getItem: () => null };
globalThis.window = { location: { hostname: "localhost" } };
const bundle = await build({ stdin: { contents: `export * as display from './gameDisplayText'; export * as params from './gameTextParameters'; export * as semantics from './gameTextSemantics'; export * as review from './gameTextReview'; export * as project from './gameTextProject'; export * as glossary from './gameProjectGlossary'; export * as context from './gameTranslationContext'; export * as prompts from './gamePrompts';`, resolveDir: fileURLToPath(new URL("../src", import.meta.url)), loader: "ts" }, bundle: true, write: false, platform: "browser", format: "esm", define: { "import.meta.env.VITE_API_BASE": '""' } });
const { display, params, semantics, review, project, glossary, context, prompts } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));
const parameterRetry = context.gameTranslationRetry(undefined, "原文参数需要保留", "翻译成简体中文。", "只翻译谓语，程序会保留主语。");
assert.equal(parameterRetry.llmBatch, false);
assert.equal(parameterRetry.prompt, "翻译成简体中文。\n只翻译谓语，程序会保留主语。");
assert.match(parameterRetry.context[0].source, /原文参数需要保留/);
const source = String.raw`\C[2]\P[1]は本を開いた。`;
let calls = 0;
assert.equal(await display.translateGameDisplayText(source, async (input, reference) => {
  calls++; assert.match(input, /^\{LLMCHAT_FORMAT_1\}/); assert.match(reference, /队伍成员姓名/);
  assert.ok(!input.includes("FORMAT_0"), "presentation prefix is still restored locally");
  return input.replace("は本を開いた。", "打开了书。");
}, "zh-CN", "ja"), String.raw`\C[2]\P[1]打开了书。`);
assert.equal(calls, 1);
assert.equal(await display.translateGameDisplayText(String.raw`ネコは\P[1]の足元へ走った。`, async input =>
  input.replace("{LLMCHAT_FORMAT_0}", "｛LLMCHAT_FORMAT_0｝").replace("ネコは", "猫跑到").replace("の足元へ走った。", "的脚边。"), "zh-CN", "ja"),
  String.raw`猫跑到\P[1]的脚边。`);
assert.equal(await display.translateGameDisplayText(String.raw`理性蒸発★\tx[c_gray]☆☆`, async input =>
  input.replace("蒸発", "理智蒸发"), "zh-CN", "ja", new Map([["理性", "理智"]])),
  String.raw`理智蒸发★\tx[c_gray]☆☆`);
let quoteRetries = 0;
assert.equal(await display.translateGameDisplayText("青い風が吹いた。", async () =>
  ++quoteRetries < 3 ? "“青风吹过。”" : "青风吹过。", "zh-CN", "ja"), "青风吹过。");
assert.equal(quoteRetries, 1);
assert.equal(await display.translateGameDisplayText(String.raw`ネコは\P[1]を見た。`, async input =>
  input.replace("{LLMCHAT_FORMAT_0}", "{\\LLMCHAT_FORMAT_0}").replace("ネコは", "猫看见了").replace("を見た。", "。"), "zh-CN", "ja"),
  String.raw`猫看见了\P[1]。`);
await assert.rejects(display.translateGameDisplayText(String.raw`ネコは\P[1]を見た。`, async () =>
  "猫看见了｛LLMCHAT_FORMAT_99｝。", "zh-CN", "ja"), /标记|控制符/);
for (const [name, translated] of [["理性蒸発", "理性蒸发"], ["ｲﾋﾞﾙｷﾗｰ", "邪恶克星"], ["ﾀﾞﾌﾞﾙｷｬｽﾄ", "双重施法"]]) {
  for (const rating of [String.raw`★\tx[c_gray]☆☆☆☆`, String.raw`★★\tx[c_gray]☆☆☆`]) {
    let requests = 0;
    const result = await display.translateGameDisplayText(name + rating, async input => {
      requests++;
      assert.equal(input, name.normalize("NFKC"), "visible kana are normalized and presentation controls restored locally");
      return translated;
    }, "zh-CN", "ja");
    assert.equal(result, translated + rating);
    assert.equal(requests, 1);
    assert.equal(project.gameTextProblem(name + rating, result), "");
  }
}
let ratingRetries = 0;
assert.equal(await display.translateGameDisplayText(String.raw`理性蒸発★\tx[c_gray]☆☆`, async input => {
  assert.equal(input, "理性蒸発");
  return ++ratingRetries === 1 ? input : "理性蒸发";
}, "zh-CN", "ja"), String.raw`理性蒸发★\tx[c_gray]☆☆`);
assert.equal(ratingRetries, 2);
assert.equal(await display.translateGameDisplayText(String.raw`\F[ｷﾞﾙﾄﾞ]\P[1]はｶﾞｰﾄﾞした。`, async input => {
  assert.match(input, /ガードした。/);
  return input.replace("はガードした。", "进行了防御。");
}, "zh-CN", "ja"), String.raw`\F[ｷﾞﾙﾄﾞ]\P[1]进行了防御。`);
await assert.rejects(display.translateGameDisplayText("魔力が★%1☆☆", async input => {
  assert.match(input, /LLMCHAT_FORMAT_0|%1|〔游戏参数1〕/u, "dynamic parameters stay in the model's semantic input");
  return "魔力增加";
}, "zh-CN", "ja"), /标记|控制符/);
await assert.rejects(display.translateGameDisplayText(String.raw`理性蒸発★\tx[c_gray]☆☆`, async () => "[理性蒸发]",
  "zh-CN", "ja"), /括号|引用/);
assert.match(params.gameSystemMessageContext("obtainExp"), /%1 表示获得的经验数量/);
assert.match(params.gameSystemMessageContext("actorDrain"), /%3 表示被吸取的数量/);
for (const [message, source, translated] of [
  ["obtainExp", "%1 の%2を得た", "获得了%1点%2"],
  ["actorDrain", "%1は%2を%3奪われた！", "%1被吸取了%3点%2！"],
  ["actorRecovery", "%1の%2が%3回復した！", "%1恢复了%3点%2！"],
]) { assert.equal(display.translateRpgSystemMessage({source, rpgSystemMessage:message}, "zh-CN"), translated); assert.equal(project.gameTextProblem(source, translated), ""); }
assert.equal(params.knownGameSystemTranslation({ source: "%1は別のことをした", rpgSystemMessage: "obtainExp" }, "zh-CN"), undefined, "custom system wording is not replaced by a field-name-only template");
const row = (id, source, translation) => ({ id, source, translation, selected: true, error: "", translationTarget: "zh-CN" });
for (const [source, translation] of [
  ["<b>{0}</b> to {1}", "{1}对应<b>{0}</b>"],
  ["<color=red>{0}</color> + {0}", "{0} 和 <color=red>{0}</color>"],
  ["<sprite=2>{0}", "{0}<sprite=2>"],
  ["<b>%2$s %1$d</b>", "<b>%1$d %2$s</b>"],
]) assert.equal(project.gameTextProblem(source,translation),"",source);
for (const [source, translation] of [
  ["<b>{0}</b>を獲得", "<b>获得</b>{0}"],
  ["<color=red>{0}</color>に{1}を渡す", "把<color=red>{1}</color>交给{0}"],
  ["<color=red><b>{0}</b></color>", "<color=red><b>名称</b>{0}</color>"],
  ["<b>%2$s</b> %1$d", "<b>%1$d</b> %2$s"],
  ["<#FF0000>{0}</color> + {0}", "<#FF0000>{0} 和 {0}</color>"],
]) assert.match(project.gameTextProblem(source,translation),/占位符所在/,source);
const contrast = [
  ["numbers", "HPを20、MPを5回復する。", "恢复HP 5、MP 20。", "恢复MP 5、HP 20。"],
  ["numbers", "HPを20、MPを5回復する。", "恢复5点HP、20点MP。", "恢复5点MP、20点HP。"],
  ["numbers", "ＨＰを２０、ＭＰを５回復する。", "恢复HP 5、MP 20。", "恢复HP 20、MP 5。"],
  ["negative", "扉は開かない。", "门会打开。", "门打不开。"],
  ["negative", "ここには入れません。鍵は必要ない。", "可以进入。无需钥匙。", "無法進入。不需要鑰匙。"],
  ["direction", "魔力が50増えた。", "魔力减少了50。", "魔力增加了50。"],
  ["direction", "攻撃力が低下した。", "攻击力提升了。", "攻击力降低了。"],
  ["omission", "敵を3体倒すと鍵がもらえる。", "打败3名敌人。", "打败3名敌人可获得钥匙。"],
];
const contrastRows = contrast.flatMap(([code, source, bad, good], i) => {
  const wrong = row("bad" + i, source, bad), right = row("good" + i, source, good);
  assert.deepEqual(semantics.gameTextSemanticIssues(wrong, "zh-CN").map(issue => issue.code), [code], bad);
  assert.deepEqual(semantics.gameTextSemanticIssues(right, "zh-CN"), [], good);
  return [wrong, right];
});
const sent = [];
const contrastResult = await review.reviewGameText(contrastRows, {target:"zh-CN", terms:[], signal:new AbortController().signal,
  request:async items=>items.map(({id,entry})=>{sent.push(entry.id);return {id,verdict:"uncertain",reason:"需要核对原文。"};}),
  validate:project.gameTextProblem,persist:async()=>{}});
assert.deepEqual(sent,contrast.map((_,i)=>"bad"+i));
assert.deepEqual(contrastResult,{total:contrast.length,changed:0,unresolved:contrast.length});
for (const [source, translation] of [
  ["行かなければならない。","必须去。"], ["攻撃力が上昇し、防御力が低下。","攻击力提高，防御力下降。"],
  [String.raw`\V[1]HPを5回復する。`,String.raw`\V[1]恢复HP 5。`],
]) assert.deepEqual(semantics.gameTextSemanticIssues(row("ok",source,translation),"zh-CN"),[]);
const rows = [row("1", String.raw`\P[1]は本を開いた。`, String.raw`\P[1]她打开了书。`), row("2", "こちらを見た。", "看见了我。"), row("3", "魔力が50増えた。", "魔力增加了5。"), row("4", "できない", "可以"), row("5", "普通の文", "普通的句子")];
assert.ok(semantics.gameTextSemanticIssues(rows[0], "zh-CN").some(issue => issue.code === "subject"));
assert.ok(semantics.gameTextSemanticIssues(rows[1], "zh-CN").some(issue => issue.code === "perspective"));
let requests = 0, persisted = 0;
const result = await review.reviewGameText(rows, { target: "zh-CN", terms: [], signal: new AbortController().signal,
  request: async (items, prompt) => {
    requests++;
    if (items[0].candidates) {
      const { entries } = JSON.parse(prompt.split("\n").at(-1));
      assert.deepEqual(entries.map(x => x.candidates.map(y => y.translation)), [
        [String.raw`\P[1]她打开了书。`,String.raw`\P[1]打开了书。`], ["魔力增加了50。","魔力增加了5。"], ["可以","不可以"],
      ]);
      assert.ok(entries.every(x => !Object.hasOwn(x, "translation") && !Object.hasOwn(x, "issues")));
      return entries.map(({id}) => ({id, verdict:"revise", reason:"与原文一致", translation:id === 1 ? "A" : "B"}));
    }
    assert.equal(items.length, 4, "only risk entries go to review");
    return items.map(({id,entry}) => ({id,verdict:entry.id === "2" ? "uncertain" : "revise",reason:"核对当前原文",translation:entry.id === "1" ? String.raw`\P[1]打开了书。` : entry.id === "3" ? "魔力增加了50。" : "不可以"})); },
  validate: project.gameTextProblem, persist: async () => { persisted++; },
});
assert.deepEqual(result, {total:4,changed:3,unresolved:1}); assert.equal(requests,2); assert.equal(persisted,2);
assert.equal(rows[1].translation,"看见了我。"); assert.equal(rows[1].semanticReview.state,"uncertain");
assert.equal(rows[0].semanticReview.previous,String.raw`\P[1]她打开了书。`);
assert.equal(semantics.outstandingGameSemanticIssues(rows[0],"zh-CN").length,0);
const malformed = row("bad", "こちらを見た。", "看见了我。");
await review.reviewGameText([malformed], { target:"zh-CN", terms:[], signal:new AbortController().signal, request:async()=>[{id:8,verdict:"keep",reason:"ok"}],validate:project.gameTextProblem,persist:async()=>{} });
assert.equal(malformed.translation,"看见了我。"); assert.equal(malformed.semanticReview.state,"failed");
const incompleteNote = '原文中“こちら';
const completeNote = '原文含「こちら」，译文用了「我」，需核对场景中的指代';
assert.equal(semantics.gameSemanticReviewReasonComplete(incompleteNote), false);
assert.equal(semantics.gameSemanticReviewReasonComplete("依据如下："), false);
assert.equal(semantics.gameSemanticReviewReasonComplete(completeNote), true);
const incompleteRows = ["recovered", "still-incomplete", "valid"].map(id => row(id, "こちらを見た。", "看见了我。"));
const reasonCheckpoints = [];
let reasonRequests = 0;
await review.reviewGameText(incompleteRows, { target: "zh-CN", terms: [], signal: new AbortController().signal,
  leaveUncertainForManualReview: true,
  request: async (items, prompt) => {
    reasonRequests++;
    assert.match(prompt, /用简短完整的句子说明判定依据/u);
    if (reasonRequests === 2) {
      assert.deepEqual(reasonCheckpoints, [["valid"]]);
      assert.deepEqual(items.map(item => item.entry.id), ["recovered", "still-incomplete"]);
      const { entries } = JSON.parse(prompt.split("\n").at(-1));
      assert.ok(entries.every(entry => entry.issues.some(issue => issue.detail === "模型复核理由未写完整")));
    }
    return items.map(({ id, entry }) => ({ id, verdict: "uncertain", reason: entry.id === "valid" ||
      entry.id === "recovered" && reasonRequests === 2 ? completeNote : incompleteNote }));
  }, validate: project.gameTextProblem, persist: async entries => { reasonCheckpoints.push(entries.map(entry => entry.id)); },
});
assert.equal(reasonRequests, 2);
assert.deepEqual(incompleteRows.map(entry => entry.semanticReview.state), ["uncertain", "failed", "uncertain"]);
assert.equal(incompleteRows[1].semanticReview.reason, "模型复核理由未写完整");
assert.ok(incompleteRows.every(entry => entry.translation === "看见了我。"));
const missingComparisonReason = row("comparison-reason", "こちらを見た。", "看见了我。");
await review.reviewGameText([missingComparisonReason], { target: "zh-CN", terms: [], signal: new AbortController().signal,
  request: async ([item]) => [{ id: item.id, verdict: "revise", reason: item.candidates ? incompleteNote : completeNote,
    translation: item.candidates ? "B" : "看向这边了。" }], validate: project.gameTextProblem, persist: async () => {},
});
assert.equal(missingComparisonReason.semanticReview.state, "failed");
assert.equal(missingComparisonReason.semanticReview.reason, "模型复核理由未写完整");
assert.equal(missingComparisonReason.translation, "看见了我。");
const mixed = Array.from({length:5}, (_,i) => row(String(i),"こちらを見た。","看见了我。"));
const saved = [], attempts = [], counts = [];
await review.reviewGameText(mixed, {target:"zh-CN",terms:[],signal:new AbortController().signal,
  request:async items=>{
    attempts.push(items.map(x=>x.entry.id));
    if(attempts.length===2){ assert.deepEqual(saved,[["0","2"]]); throw Error("TIMEOUT"); }
    const replies=items.map(x=>({id:x.id,verdict:"keep",reason:"上下文已核对"}));
    return attempts.length===1?[replies[0],replies[1],replies[1],replies[2]]:replies;
  },validate:project.gameTextProblem,persist:async entries=>{saved.push(entries.map(x=>x.id));},
  progress:(n,total,detail)=>{counts.push([n,total,detail]);}});
assert.deepEqual(attempts,[["0","1","2","3"],["1","3"],["4"]]);
assert.deepEqual(saved,[["0","2"],["1","3"],["4"]]);
assert.deepEqual(mixed.map(x=>x.semanticReview.state),["checked","failed","checked","failed","checked"]);
assert.equal(counts.at(-1)[0],5);assert.match(counts.at(-1)[2],/已校验通过 3 条，已保存 5\/5 条，待确认 2 条/);
const stop=new AbortController(), committed=[];
await assert.rejects(review.reviewGameText(Array.from({length:5},(_,i)=>row(String(i),"こちらを見た。","看见了我。")),{
  target:"zh-CN",terms:[],signal:stop.signal,request:async items=>{
    if(committed.length)stop.abort();return items.map(x=>({id:x.id,verdict:"keep",reason:"核对"}));
  },validate:project.gameTextProblem,persist:async items=>{committed.push(...items.map(x=>x.id));}}),/abort/i);
assert.deepEqual(committed,["0","1","2","3"]);
let timeouts=0, savedTimeouts=0;
await assert.rejects(review.reviewGameText(Array.from({length:12},(_,i)=>row(String(i),"こちらを見た。","看见了我。")),{
  target:"zh-CN",terms:[],signal:new AbortController().signal,request:async()=>{timeouts++;throw Error("TIMEOUT");},
  persist:async items=>{savedTimeouts+=items.length;},validate:project.gameTextProblem}),/剩余 4 条尚未请求/);
assert.equal(timeouts,2);assert.equal(savedTimeouts,8);
for (const code of ["OLLAMA_CONTEXT_LIMIT", "LLM_OUTPUT_TRUNCATED"]) {
  const input = Array.from({length:4},(_,i)=>row(String(i),"こちらを見た。","看见了我。"));
  const attempted = [], written = [];
  const result = await review.reviewGameText(input,{
    target:"zh-CN",terms:[],signal:new AbortController().signal,
    request:async items=>{
      attempted.push(items.map(item=>item.entry.id));
      if (attempted.length === 1 || items[0].entry.id === "2") throw Object.assign(Error(code), {code});
      return items.map(({id})=>({id,verdict:"keep",reason:"已核对"}));
    }, persist:async items=>{written.push(items.map(item=>item.id));},validate:project.gameTextProblem,
  });
  assert.deepEqual(attempted,[["0","1","2","3"],["0","1"],["2","3"]]);
  assert.deepEqual(written,[["0","1"],["2","3"]]);
  assert.deepEqual(result,{total:4,changed:0,unresolved:2});
  assert.equal(input[0].semanticReview.state,"checked");
  assert.equal(input[2].semanticReview.reason,code);
}
const limited = JSON.parse(review.gameTextReviewPrompt("规则","zh-CN",
  [{id:0,entry:row("s","青風港に着いた。","港口到了。"),issues:[]}],
  [{src:"青風港",dst:"青岚港"},{src:"薬草",dst:"药草"}],
  ()=>[{source:"背景".repeat(1000),translation:""},{source:"说话人：旅人",translation:""}],()=>"").split("\n").slice(1).join("\n"));
assert.deepEqual(limited.glossary,[{src:"青風港",dst:"青岚港"}]);
assert.deepEqual(limited.entries[0].context,[{source:"说话人：旅人",translation:""}]);
const overlapping = ["港", "風港", "青風", "青風港", "風港", "HP", "hp", "👾", ""]
  .map((src, index) => ({ src, dst: String(index), target: "zh-CN" }));
for (const sources of [[], [""], ["　港 "], ["青風港のHP👾", "HTTP"], ["青風港、青風港", "風港"]]) {
  for (const minimum of [0, 2]) {
    const expected = overlapping.filter(term => sources.some(source =>
      term.src.length >= minimum ? source.includes(term.src) : source.trim() === term.src));
    assert.deepEqual(glossary.matchingGameGlossary(overlapping, sources, minimum), expected);
  }
}
const reviewTerms = glossary.mergeGameGlossary([{src:"港", dst:"停用", enabled:false}, {src:"青風",dst:"青岚"}],
  [{src:"風港",dst:"风港",target:"zh-CN"}, {src:"HP",dst:"Health",target:"en"}], "zh-CN");
const overlapPrompt = review.gameTextReviewPrompt("规则","zh-CN", [{id:0,entry:row("overlap","青風港のHP","港口"),issues:[]}], reviewTerms, () => [], () => "");
assert.deepEqual(JSON.parse(overlapPrompt.slice(overlapPrompt.indexOf("\n") + 1)).glossary, reviewTerms);
assert.deepEqual(display.gameDisplayTermInputs("HTTP HP 、青風港 青の", "zh-CN",
  new Map([["青","蓝"],["青風","青岚"],["風港","风港"],["HP","生命值"]])), [["HP","生命值"],["青風","青岚"]]);
const termRow=row("term","青風港に着いた。","到港了。");
const nested = ["青風港","風港","HP"].map((src,i)=>({src,dst:["青岚港","风港","生命值"][i],target:"zh-CN"}));
for (const terms of [nested, [...nested].reverse()]) {
  const port = row("port","青風港に着いた。","抵达青岚港。");
  assert.equal(semantics.pendingFormalGameTextReview(port,"zh-CN",terms),undefined);
  assert.deepEqual(semantics.gameTextTermIssues({...port,source:"青風港と風港。"},"zh-CN",terms).map(issue=>issue.code),["term"]);
  assert.deepEqual(semantics.gameTextTermIssues({...port,source:"青風港と風港。",translation:"青岚港和风港。"},"zh-CN",terms),[]);
  assert.deepEqual(semantics.gameTextTermIssues({...port,source:"MHPは？<link=HP>"},"zh-CN",terms),[]);
  assert.deepEqual(semantics.gameTextTermIssues({...port,source:"HPは？"},"zh-CN",terms).map(issue=>issue.code),["term"]);
  assert.deepEqual(semantics.gameTextTermIssues(port,"zh-CN",[{...nested[0],target:"en"},nested[1]]).map(issue=>issue.code),["term"]);
}
await review.reviewGameText([termRow],{target:"zh-CN",terms:[{src:"青風港",dst:"青岚港",target:"zh-CN"}],
  signal:new AbortController().signal,request:async()=>[{id:0,verdict:"revise",translation:"到达港口。",reason:"确认"}],
  validate:project.gameTextProblem,persist:async()=>{}});
assert.equal(termRow.semanticReview.state,"failed");assert.equal(termRow.translation,"到港了。");
assert.ok(semantics.gameTextSemanticIssues({...termRow,translation:"抵达青岚港青岚港。"},"zh-CN",
  [{src:"青風港",dst:"青岚港",target:"zh-CN"}]).some(issue=>issue.code==="term" && issue.detail.includes("重复")));
const broken = row("control", String.raw`\P[1]は見た。`, String.raw`\P[1]她看见了。`);
let brokenAttempts = 0;
await review.reviewGameText([broken], {target:"zh-CN",terms:[],signal:new AbortController().signal,request:async(items,prompt)=>{
  brokenAttempts++;
  assert.equal(items[0].candidates, undefined);
  if (brokenAttempts === 2) assert.match(prompt, /候选未通过校验.*控制|候选未通过校验.*占位/);
  return [{id:0,verdict:"revise",reason:"修订",translation:"看见了。"}];
},validate:project.gameTextProblem,persist:async()=>{}});
assert.equal(broken.translation,String.raw`\P[1]她看见了。`); assert.equal(broken.semanticReview.state,"failed");
assert.deepEqual(broken.rejectedTranslation, { text: "看见了。", target: "zh-CN" }, "an invalid review revision is visible without replacing the current translation");
assert.equal(brokenAttempts,2);
const manual = {...termRow, sceneContextPending:true, semanticReview:{translation:termRow.translation,target:"zh-CN",state:"checked",reason:"人工确认当前译文",issues:[]}};
const preserve = row("preserve","魔力が五十増えた。","  魔力增加了50。");
await review.reviewGameText([manual,preserve], {target:"zh-CN",terms:[{src:"青風港",dst:"青岚港",target:"zh-CN"}],signal:new AbortController().signal,
  request:async items=>{assert.deepEqual(items.map(x=>x.entry.id),["preserve"]);return [{id:0,verdict:"keep",reason:"汉字和阿拉伯数字等值"}];},
  validate:project.gameTextProblem,format:(_s,value)=>value.trim(),persist:async()=>{}});
assert.equal(preserve.translation,"  魔力增加了50。");
assert.equal(manual.semanticReview.reason,"人工确认当前译文");
assert.deepEqual(semantics.outstandingGameSemanticIssues(manual,"zh-CN",[{src:"青風港",dst:"青岚港",target:"zh-CN"}]),[]);
const tied = row("tie","弾が六つある。","还有6发子弹。");
const lost = row("lost",String.raw`\P[1]が逃げた。`,"逃走了。");
lost.error = "未保留控制符";
const fallback = row("fallback","進入できない。","可以进入。");
const rejected = await review.reviewGameText([tied,lost,fallback], {target:"zh-CN",terms:[],includeFailures:true,signal:new AbortController().signal,
  request:async items=>items.map(({id,entry,candidates})=>{
    if (candidates) {
      if (entry === lost) assert.equal(candidates.length,1,"only the validated candidate reaches the judge");
      if (entry === fallback) return {id,verdict:"revise", translation:"不采用标签的回答",reason:"无效"};
      return {id,verdict:"keep",reason:"未发现改写更好"};
    }
    return {id,verdict:"revise",reason:"待独立复核",translation:entry === tied ? "还有六发子弹。" : entry === lost ? String.raw`\P[1]逃走了。` : "无法进入。"};
  }),validate:project.gameTextProblem,persist:async()=>{}});
assert.deepEqual(rejected,{total:3,changed:0,unresolved:2});
assert.equal(tied.translation,"还有6发子弹。");
assert.equal(tied.semanticReview.state,"checked");
assert.equal(lost.translation,"逃走了。");
assert.equal(lost.error,"未保留控制符");
assert.equal(fallback.translation,"可以进入。");
assert.equal(fallback.semanticReview.state,"failed");
const simplifiedReview = row("simplified-review", "進入できない。", "可以进入。");
await review.reviewGameText([simplifiedReview], { target: "zh-CN", terms: [], signal: new AbortController().signal,
  request: async ([item]) => {
    const selected = item.candidates?.indexOf("无法进入。");
    if (item.candidates) assert.ok(selected !== undefined && selected >= 0, "the reviewer sees a simplified candidate");
    return [{ id: item.id, verdict: "revise", reason: "恢复否定含义", translation: !item.candidates ? "無法進入。" : selected === 0 ? "A" : "B" }];
  },
  validate: project.gameTextProblem, persist: async () => {} });
assert.equal(simplifiedReview.translation, "无法进入。");
const aborted = new AbortController();
await assert.rejects(review.reviewGameText([malformed], {target:"zh-CN",terms:[],signal:aborted.signal,request:async()=>{aborted.abort();return[];},validate:project.gameTextProblem,persist:async()=>{throw Error("must not persist after abort");}}), /abort/i);
for (const preset of prompts.BUILTIN_GAME_PROMPTS.filter(row => row.scene === "textReview")) { assert.match(preset.prompt,/JSON/); assert.ok(!preset.prompt.includes(prompts.GAME_STRUCTURE_PROMPT),"review JSON protocol must not be contradicted by translation-only output rule"); }
assert.match(context.createGameTranslationContext([],false)({ ...rows[0],rpgSystemMessage:"actorDrain"},undefined,"参数上下文").map(item=>item.source).join("\n"),/被吸取的数量/);
console.log("PASS semantic parameters, verified system templates, risk-only batched review, safe uncertainty, invalid responses, control validation and cancellation");

const manualReview = row("manual-review", "こちらを見た。", "看见了我。");
manualReview.semanticReview = { translation: manualReview.translation, target: "zh-CN", state: "uncertain", reason: "待确认：请核对叙述视角", issues: [] };
const retryReview = row("retry-review", "こちらを見た！", "看见了我！");
retryReview.semanticReview = { translation: retryReview.translation, target: "zh-CN", state: "failed", reason: "复核响应无法解析", issues: [] };
const freshReview = row("fresh-review", "こちらを見ている。", "正看着我。");
const queue = semantics.gameTextReviewQueue({ entries: [manualReview, retryReview, freshReview] }, { kind: "llm", target: "zh-CN" });
assert.deepEqual([queue.unreviewed, queue.retry, queue.manual], [1, 1, 1]);
assert.deepEqual(queue.manualEntries.map(item => [item.entryId, item.reason]), [["manual-review", "请核对叙述视角"]]);
const positiveReview = row("positive-review", "回避+13%の装備。", "回避提升13%的装备。");
positiveReview.semanticReview = { translation: positiveReview.translation, target: "zh-CN", state: "uncertain",
  reason: "候选待确认：需要对照数值", issues: [{ code: "numbers", detail: "需要核对数值" }] };
const numericalQueue = semantics.gameTextReviewQueue({ entries: [positiveReview] }, { kind: "llm", target: "zh-CN" });
assert.match(numericalQueue.manualEntries[0].issues[0].detail, /原文 \+13%，译文 13%/u);
const attemptedReview = [], summaryProgress = [];
await review.reviewGameText([manualReview, retryReview, freshReview], { target: "zh-CN", terms: [], signal: new AbortController().signal,
  leaveUncertainForManualReview: true,
  request: async items => { attemptedReview.push(...items.map(item => item.entry.id)); return items.map(({ id }) => ({ id, verdict: "keep", reason: "原译可用" })); },
  validate: project.gameTextProblem, persist: async () => {}, progress: (_completed, _total, detail) => summaryProgress.push(detail) });
assert.deepEqual(attemptedReview, ["retry-review", "fresh-review"]);
assert.equal(manualReview.semanticReview.state, "uncertain");
assert.match(summaryProgress.at(-1), /已保存 2\/2 条，待人工确认 0 条，待重试 0 条/u);
console.log("PASS formal review retains manual decisions and only submits new or retryable entries");

const humanConfirmed = row("human-confirmed", "窓を開けた。", "打开了窗户。");
humanConfirmed.semanticReview = { translation: humanConfirmed.translation, target: "zh-CN", state: "checked", reason: "人工确认当前译文", issues: [] };
const completedReview = row("completed-review", "本を閉じた。", "合上了书。");
completedReview.semanticReview = { translation: completedReview.translation, target: "zh-CN", state: "checked", reason: "第一次复核", issues: [] };
const quiet = row("quiet", "息を吐いた。", "呼出一口气。");
assert.equal(semantics.gameTextReviewQueue({ entries: [humanConfirmed, completedReview, quiet] }, { kind: "llm", target: "zh-CN" }).reviewed, 1);
const repeated = await review.reviewGameText([humanConfirmed, completedReview, quiet], { target: "zh-CN", terms: [], signal: new AbortController().signal,
  leaveUncertainForManualReview: true, recheckReviewed: true,
  request: async items => {
    assert.deepEqual(items.map(item => item.entry.id), ["completed-review"]);
    return items.map(({ id }) => ({ id, verdict: "keep", reason: "合上了书与原文一致" }));
  }, validate: project.gameTextProblem, persist: async () => {} });
assert.equal(repeated.total, 1);
assert.match(completedReview.semanticReview.reason, /与原文一致/);
assert.equal(humanConfirmed.semanticReview.reason, "人工确认当前译文");
assert.equal(quiet.semanticReview, undefined);

const unscreenedRisk = row("risk", "扉は開かない。","门会打开。");
const untouched = row("unchanged","保留","保留");
const badTranslation = { ...row("broken","失敗です。","失败。"), error:"结构错误" };
const foreign = { ...row("foreign","行きます。","Go."), translationTarget:"en" };
const sampleRows = Array.from({length: 150}, (_, i) => row(String(i), "挨拶" + i, "问候" + i));
const selectedSample = (entries, rate) => entries.filter(entry =>
  semantics.pendingFormalGameTextReview(entry,"zh-CN",[],rate)?.kind === "sampled").map(entry=>entry.id).sort();
const selected20 = selectedSample(sampleRows,20);
assert.ok(selected20.length>0 && selected20.length<sampleRows.length);
assert.deepEqual(selectedSample([...sampleRows].reverse(),20),selected20);
assert.ok(selected20.every(id => selectedSample(sampleRows,50).includes(id)));
const auditProject = { entries:[humanConfirmed,completedReview,quiet,unscreenedRisk,untouched,badTranslation,foreign] };
const auditOptions = {kind:"llm",target:"zh-CN",reviewSamplePercent:100};
assert.equal(semantics.gameTextReviewQueue(auditProject,{...auditOptions,reviewSamplePercent:undefined}).sampled,0);
assert.equal(semantics.gameTextReviewQueue(auditProject,{...auditOptions,semanticReview:false}).sampled,0);
const auditQueue = semantics.gameTextReviewQueue(auditProject,auditOptions);
assert.deepEqual([auditQueue.unreviewed,auditQueue.sampled],[1,1]);
const auditRequests = [];
const reviewOptions = {target:"zh-CN",terms:[],signal:new AbortController().signal,samplePercent:100,leaveUncertainForManualReview:true,
  request:async items=>items.map(({id,entry})=>{
    auditRequests.push(entry.id);
    return {id,verdict:entry.id==="quiet" ? "uncertain" : "keep",reason:"需要检查同场景中的说话人"};
  }), validate:project.gameTextProblem,persist:async()=>{}};
await review.reviewGameText(auditProject.entries,reviewOptions);
assert.deepEqual(auditRequests,["quiet","risk"]);
const afterAudit = semantics.gameTextReviewQueue(auditProject,auditOptions);
assert.deepEqual([afterAudit.sampled,afterAudit.manual],[0,1]);
assert.equal((await review.reviewGameText(auditProject.entries,reviewOptions)).total,0);
console.log("PASS stable opt-in sampling, language and manual isolation, risk coverage and resumable uncertainty");
