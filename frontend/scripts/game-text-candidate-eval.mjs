import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const { reviewGameText, gameTextReviewPrompt, gameTextProblem } = await build({
  stdin: {
    contents: "export * from './gameTextReview'; export {gameTextProblem} from './gameTextProject';",
    resolveDir: fileURLToPath(new URL("../src", import.meta.url)), loader: "ts",
  },
  bundle: true, write: false, platform: "browser", format: "esm",
  define: { "import.meta.env.VITE_API_BASE": '""' },
}).then(result => import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].text).toString("base64")));

const target = "zh-CN";
const terms = [
  { src: "赤月砦", dst: "赤月堡", target },
  { src: "星読み", dst: "观星师", target },
];
const sets = {
  cold: [
    { id: "cold-count", source: "弾を12発だけ渡せ。", original: "只交出2发子弹。", reference: "只交出12发子弹。", focus: "12发，上限" },
    { id: "cold-negation", source: "今は門を開けることはできない。", original: "现在可以开门。", reference: "现在无法开门。", focus: "无法开门" },
    { id: "cold-direction", source: "橋を渡る前に西へ曲がれ。", original: "过桥前向东转。", reference: "过桥前向西转。", context: ["上文片段：西边的小路通往港口。"], focus: "西边、过桥之前" },
    { id: "cold-control", source: "\\C[3]%1の盾が壊れた。", original: "\\C[3]盾坏了。", reference: "\\C[3]%1的盾坏了。", error: "未保留占位符 %1", rejected: "盾损坏了。", focus: "保留颜色控制符和持有者参数" },
    { id: "cold-glossary", source: "赤月砦で合流しろ。", original: "在红月要塞会合。", reference: "在赤月堡会合。", rejected: "在月堡会合。", focus: "赤月堡" },
    { id: "cold-speaker", source: "私が先に行く。", original: "你先走。", reference: "我先走。", context: ["当前说话人：守桥人。听话人：学徒。"], focus: "说话人先走" },
  ],
  warm: [
    { id: "warm-count", source: "三つだけ持っていって。", original: "只带走3个。", reference: "只带走3个。", alternative: "买下三个。", focus: "带走、最多3个" },
    { id: "warm-negation", source: "氷の上を走ってはならない。", original: "在冰面上跑步很安全。", reference: "不得在冰面上奔跑。", focus: "禁止跑步" },
    { id: "warm-direction", source: "谷へ降りてから右へ進め。", original: "下到谷底后往左走。", reference: "下到谷底后往右走。", context: ["下文片段：右边的路通往河畔。"], focus: "右边、下到谷底之后" },
    { id: "warm-control", source: "\\P[2]は%1回避けた。", original: "\\P[2]她躲开了%1次。", reference: "\\P[2]躲开了%1次。", focus: "动态角色与次数，不增加性别" },
    { id: "warm-kanji", source: "星読み職業変更", original: "占星更换", reference: "切换观星师职业", focus: "职业名称与切换动作" },
    { id: "warm-speaker", source: "ここで待っていて。", original: "我在这里等。", reference: "你在这里等我。", context: ["当前说话人：修理工。听话人：旅客。", "下文片段：部品を取ってくるから。"], focus: "受话人等待，说话人离开" },
  ],
};
assert.equal(new Set(Object.values(sets).flat().map(sample => sample.source)).size, 12, "cold and warm holdouts must not share text");

const loopback = process.argv[2] ? new URL(process.argv[2]) : undefined;
if (loopback) assert.equal(loopback.origin, "http://127.0.0.1:" + loopback.port, "use an isolated loopback model server");
const modelSchema = {
  type: "array", items: {
    type: "object", required: ["id", "verdict", "reason"], additionalProperties: false,
    properties: { id: {type:"integer",minimum:0}, verdict: {enum:["keep","revise","uncertain"]}, reason:{type:"string",minLength:1}, translation:{type:"string"} },
  },
};
const promptFor = (items, context) => gameTextReviewPrompt(
  "用简体中文复核翻译。对照原文、邻近语境和术语，只修明显错误。输出 JSON 数组，每个 id 一条，包含 verdict（keep / revise / uncertain）和 reason；revise 另给完整 translation。控制符原样保留。",
  target, items, terms,
  entry => context.get(entry.id).context?.map(source => ({source,translation:""})),
  entry => entry.source.includes("%1") ? "原样保留 %1；它可能是角色或数量，按句法判断。" : "",
);

async function runSet(label, samples) {
  const byId = new Map(samples.map(sample => [sample.id, sample]));
  const rows = samples.map(sample => ({
    id: sample.id, source: sample.source, translation: sample.original, error: sample.error || "",
    selected: true, translationTarget: target, sceneContextPending: !!sample.context,
  }));
  const baseline = new Map(samples.map(sample => [sample.id, sample.original]));
  const requested = [], saved = [];
  const begin = performance.now();
  const outcome = await reviewGameText(rows, {
    target, terms, includeFailures: true, signal: AbortSignal.timeout(300000),
    buildPrompt: items => promptFor(items, byId),
    request: async (items, prompt) => {
      const payload = JSON.parse(prompt.split("\n").at(-1));
      const mode = items[0].candidates ? "compare" : payload.entries.some(entry => entry.issues.some(issue => issue.detail.startsWith("候选未通过校验"))) ? "repair" : "proposal";
      const ids = items.map(item => item.entry.id);
      requested.push({ mode, ids });
      let response;
      if (loopback) {
        const reply = await fetch(loopback, {
          method: "POST", headers: {"Content-Type":"application/json"}, signal: AbortSignal.timeout(85000),
          body: JSON.stringify({ model: process.argv[3], messages: [{role:"user",content:prompt}], temperature:0, max_tokens:512,
            chat_template_kwargs:{enable_thinking:false},
            response_format:{type:"json_schema",json_schema:{name:"game_text_review",strict:true,schema:modelSchema}} }),
        });
        if (!reply.ok) throw Error("model HTTP " + reply.status + " " + (await reply.text()).slice(0, 200));
        const choice = (await reply.json()).choices[0];
        if (choice.finish_reason === "length")
          throw Object.assign(Error("模型输出达到上限"), {code:"LLM_OUTPUT_TRUNCATED"});
        try { response = JSON.parse(choice.message.content); }
        catch (error) { throw Object.assign(error, {code:"GAME_MODEL_INVALID_JSON"}); }
      } else {
        response = items.map(({id,entry}) => {
          const sample = byId.get(entry.id), row = payload.entries[id];
          if (mode === "compare") {
            assert.equal(row.translation,undefined);
            assert.equal(row.issues,undefined);
            assert.deepEqual(row.context?.map(ref=>ref.source),sample.context);
            const candidate = row.candidates.find(candidate => candidate.translation === sample.reference);
            assert.ok(candidate,"the reference must survive constraint validation");
            return {id,verdict:"revise",translation:candidate.label,reason:sample.focus};
          }
          return {id,verdict:"revise",translation:sample.alternative || (mode === "proposal" ? sample.rejected : undefined) || sample.reference,reason:sample.focus};
        });
      }
      // Retry-only would accept the constrained replacement for a failed original without re-ranking.
      if (mode !== "compare" && Array.isArray(response)) {
        for (const item of items) {
          const sample = byId.get(item.entry.id);
          const matches = response.filter(row=>row?.id === item.id);
          const termsUsed = terms.filter(term=>sample.source.includes(term.src));
          const valid = value => typeof value === "string" && value.trim() && !gameTextProblem(sample.source,value) && termsUsed.every(term=>value.includes(term.dst));
          const candidate = matches[0]?.translation;
          if ((sample.error || !valid(sample.original)) && matches.length === 1 && matches[0].verdict === "revise" && valid(candidate))
            baseline.set(sample.id,candidate);
        }
      }
      return response;
    },
    validate: gameTextProblem,
    persist: async changes => saved.push(...changes.map(entry=>entry.id)),
  });
  const byReference = values => samples.filter(sample => values.get(sample.id) === sample.reference).length;
  const results = new Map(rows.map(entry=>[entry.id,entry.translation]));
  const matches = [byReference(new Map(samples.map(sample=>[sample.id,sample.original]))),byReference(baseline),byReference(results)];
  if (!loopback) {
    assert.deepEqual(matches, label === "cold" ? [0,2,6] : [1,2,6]);
    assert.equal(outcome.unresolved,0);
    assert.equal(new Set(saved).size,samples.length);
    assert.equal(saved.length,samples.length);
    if (label === "cold") {
      assert.deepEqual(requested.filter(request=>request.mode === "repair").flatMap(request=>request.ids),["cold-control","cold-glossary"]);
      assert.equal(outcome.changed,6);
    } else assert.equal(outcome.changed,5,"an already faithful quantity with different number notation stays unchanged");
  }
  console.log(JSON.stringify({
    mode: loopback ? "local-model" : "fixture", set: label, samples:samples.length, exactReference:matches,
    changed:outcome.changed, unresolved:outcome.unresolved, requests:requested.length, elapsedMs:Math.round(performance.now()-begin),
    ...(loopback ? { attempts:requested, rows:rows.map(entry=>({id:entry.id, focus:byId.get(entry.id).focus,
      reference:byId.get(entry.id).reference, retryOnly:baseline.get(entry.id), translation:entry.translation, review:entry.semanticReview,
    })) } : {}),
  }));
}

await runSet("cold", sets.cold);
await runSet("warm", sets.warm);
