import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const output = await build({
  entryPoints: [fileURLToPath(new URL("../src/llamaRuntimeStatus.ts", import.meta.url))],
  bundle: true, write: false, format: "esm",
});
const { llamaRuntimeDetails, measuredLlamaContext } = await import("data:text/javascript;base64," +
  Buffer.from(output.outputFiles[0].contents).toString("base64"));

const ista = "llama-local-Qwen4-35B-A3B-GSQ-RCO-Q2-K-XL";
const sc117 = "llama-local-Qwen4-35B-A3B-GSQ-RCO-IQ2-S-abliterated";
const common = { slots: 1, contextPerSlot: 8192 };
const status = {
  running: true, managed: true, buildInfo: "b12977-1579b0254",
  launches: [ista, sc117].map(model => ({ ...common, model, mtpDraftTokens: 2 })),
  runtime: { ...common, state: "sleeping", model: sc117, buildInfo: null },
};
let report = llamaRuntimeDetails(status, common, {});
assert.match(report.summary, /b12977.*1 槽.*MTP 上限 2/);
assert.equal(report.differences.length, 2);
assert.match(report.differences[0], /b12977.*b13077/);
assert.match(report.differences[1], /Q2-K-XL.*启动记录.*上限 2.*配置单为 3/);
assert.equal(measuredLlamaContext(status, sc117), undefined);
assert.equal(measuredLlamaContext(undefined, ista), undefined);

status.buildInfo = "b13077-9b2d800";
status.launches[0].mtpDraftTokens = 3;
status.runtime = { model: ista, state: "loaded", buildInfo: "b13077-9b2d800", contextPerSlot: 6144, slots: 2 };
assert.equal(measuredLlamaContext(status, ista), 6144);
assert.equal(measuredLlamaContext(status, sc117), undefined);
assert.equal(measuredLlamaContext({ ...status, running: false }, ista), undefined);
report = llamaRuntimeDetails(status, common, {});
assert.equal(report.differences.length, 1);
assert.match(report.differences[0], /2 槽.*1 槽.*6144.*8192/);
assert.deepEqual(llamaRuntimeDetails(status, common, { [ista]: { slots: 2, contextPerSlot: 0 } }).differences, []);
status.runtime = null;
assert.equal(measuredLlamaContext(status, ista), undefined);
assert.deepEqual(llamaRuntimeDetails(status, common, {}).differences, []);
const unrelated = { ...status, buildInfo: "b12345", launches: [{ model: "other", ...common, mtpDraftTokens: 1 }] };
assert.deepEqual(llamaRuntimeDetails(unrelated, common, {}).differences, []);
const fresh = { ...status, buildInfo: "b12977-1579b0254", launches: [
  { model: ista, slots: null, contextPerSlot: null, mtpDraftTokens: null },
] };
report = llamaRuntimeDetails(fresh, common, {});
assert.equal(report.differences.length, 1);
assert.match(report.differences[0], /b12977.*b13077/);
assert.doesNotMatch(report.summary, /MTP|每槽/);
const splitVersions = { ...fresh, runtime: { model: "other", state: "loaded", buildInfo: "b13077-9b2d800", ...common } };
report = llamaRuntimeDetails(splitVersions, common, {});
assert.equal(report.differences.length, 2);
assert.match(report.differences[1], /路由版本.*b12977.*模型进程版本.*b13077/);
console.log("llama.cpp runtime settings and context checks passed");
