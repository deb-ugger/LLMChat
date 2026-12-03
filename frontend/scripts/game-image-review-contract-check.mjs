import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const routes = await readFile(new URL("../../backend/src/http/ImageRoutes.cpp", import.meta.url), "utf8");
const schemaSource = routes.match(/setReviewFormat\("game_image_review", json::parse\(R"schema\(([\s\S]*?)\)schema"\)\)/)?.[1];
assert.ok(schemaSource, "use the actual C++ route's image review schema");
const schema = JSON.parse(schemaSource);
const bundle = await build({
  stdin: { contents: 'export * from "./gameImageSemanticReview";', loader: "ts",
    resolveDir: fileURLToPath(new URL("../src", import.meta.url)) },
  bundle: true, write: false, platform: "node", format: "esm",
  plugins: [{ name: "image-review-contract", setup(builder) {
    builder.onResolve({ filter: /gamePrompts$|gameModelRequest$/ }, ({ path }) => ({ path, namespace: "fixture" }));
    builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({ contents: path.endsWith("gamePrompts")
      ? 'export const gameTaskPrompt=()=>"自定义语义规则";'
      : 'export const requestGameModelJson=async()=>globalThis.reviewContractResponse;' }));
  } }],
});
const lib = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));
const original = "攻击力降低了";
const accept = { verdict: "accept", translation: "", reason: "语义等价" };
const correct = { verdict: "correct", translation: "攻击力提高了", reason: "增减方向相反" };
const uncertain = { verdict: "uncertain", translation: "", reason: "缺少上下文" };
const invalid = { verdict: "correct", translation: "", reason: "方向相反，应该提高" };
assert.equal(lib.parseImageSemanticReview(accept, original), original);
assert.equal(lib.parseImageSemanticReview(correct, original), correct.translation);
assert.throws(() => lib.parseImageSemanticReview(uncertain, original), /语义待确认/);
assert.throws(() => lib.parseImageSemanticReview(invalid, original), /有效的判断或修正译文/);
const region = { text: "攻撃力が上がった", translation: original };
const image = { file: "menu.png", regions: [region] };
const prompt = lib.imageSemanticReviewPrompt(image, region, "zh-CN", { review: "custom:review" });
assert.match(prompt, /correct 的 translation 必须填写完整修正译文/);
assert.match(prompt, /同义词差异不作为语义错误/);
assert.match(prompt, /自定义语义规则/);
globalThis.reviewContractResponse = correct;
assert.equal(await lib.reviewGameImageTranslation({}, "fixture", image, region, "zh-CN", new AbortController().signal), correct.translation);

const examples = [accept, correct, uncertain, invalid, { ...accept, translation: "多余改写" },
  { verdict: "correct", reason: "缺少译文" }, { ...correct, translation: 123 }, { ...correct, extra: true }];
const validator = `import json,sys
from jsonschema import Draft202012Validator
data=json.load(sys.stdin)
Draft202012Validator.check_schema(data['schema'])
validator=Draft202012Validator(data['schema'])
print(json.dumps([validator.is_valid(value) for value in data['values']]))`;
const valid = values => JSON.parse(execFileSync("python", ["-c", validator], {
  input: JSON.stringify({ schema, values }), encoding: "utf8", windowsHide: true,
}));
assert.deepEqual(valid(examples), [true, true, true, false, false, false, false, false]);
console.log("PASS actual C++ image-review schema, frontend parsing, nonempty corrections, uncertainty and explicit semantic prompt");

// Optional offline replay of preserved real model responses. No requests are sent.
for (const file of process.argv.slice(2)) {
  const wires = (await readFile(file, "utf8")).trim().split(/\r?\n/).map(line => JSON.parse(line));
  const replies = wires.map(row => JSON.parse((row.server.choices?.[0]?.message ?? row.server.message).content));
  const accepted = valid(replies);
  const emptyCorrections = replies.filter(row => row.verdict === "correct" && !row.translation?.trim());
  assert.equal(emptyCorrections.length, 5);
  assert.equal(accepted.filter(Boolean).length, 3);
  for (const reply of emptyCorrections) assert.throws(() => lib.parseImageSemanticReview(reply, original), /有效的判断或修正译文/);
  console.log(`PASS offline wire replay ${file}: 3 accept payloads retained, 5 empty corrections rejected by schema`);
}
