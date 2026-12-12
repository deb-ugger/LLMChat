import assert from "node:assert/strict";
import { build, transform } from "esbuild";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import ts from "typescript";

globalThis.localStorage = { getItem: () => null };
globalThis.window = { location: { hostname: "localhost" } };
const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await build({
  stdin: { contents: 'export {planGameTestApply,gameTestPartLabels,isBuiltinGameTestConfiguration,fallbackGameTestReviewModel,fallbackGameTestLayoutModel} from "./gameModelPreset"; export {gameLlamaLayoutModel,gameLlamaReviewer} from "./gameLlamaReview";', resolveDir: src, loader: "ts" },
  bundle: true, write: false, platform: "node", format: "esm", external: ["fs", "path"],
  define: { "import.meta.env.VITE_API_BASE": '""' },
});
const { planGameTestApply, gameTestPartLabels, isBuiltinGameTestConfiguration, gameLlamaReviewer, gameLlamaLayoutModel,
  fallbackGameTestReviewModel, fallbackGameTestLayoutModel } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));
const value = { text: { options: {}, roles: {} }, images: { options: { mosaic: { model: "illustrious" } }, roles: {} } };
const blocked = { text: "正文正在运行", mosaic: "图片去码尚未加载" };
assert.deepEqual(planGameTestApply(value, blocked), {
  allowed: ["images"], blocked: [{ part: "text", reason: blocked.text }, { part: "mosaic", reason: blocked.mosaic }],
});
assert.deepEqual(planGameTestApply(value, {}, "mosaic").allowed, ["mosaic"]);
assert.deepEqual(planGameTestApply({ text: value.text }, {}).allowed, ["text"]);
assert.equal(planGameTestApply({ text: value.text }, {}, "images").blocked.length, 1);
assert.equal(planGameTestApply(value, { text: "busy", images: "busy", mosaic: "busy" }).allowed.length, 0);
assert.deepEqual(planGameTestApply(value, {}).allowed, ["text", "images", "mosaic"]);

// Exercise the actual embedded-project apply callback with the confirmed subset.
const file = await readFile(src + "components/JsonEmbeddingView.tsx", "utf8");
const parsed = ts.createSourceFile("fixture.tsx", file, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let callback;
const visit = node => {
  if (ts.isVariableDeclaration(node) && node.name.getText(parsed) === "testConfigurations")
    callback = node.initializer.properties.find(prop => prop.name?.getText(parsed) === "apply").initializer;
  ts.forEachChild(node, visit);
};
visit(parsed);
assert.ok(callback);
const compiled = await transform("(" + callback.getText(parsed) + ")", { loader: "ts", target: "es2022" });
const calls = [];
const environment = {
  textHandle: { current: { applyTestConfiguration: async () => calls.push("text") } },
  imageHandle: { current: { applyTestConfiguration: async data => { calls.push("images"); assert.equal(data.options.mosaic, undefined); } } },
  configurationBusy: false, textBusy: false, imageBusy: false, mosaicBusy: false, deploymentRunning: false, textInfo: { sourcePath: "MTool.json" },
  imageWorkflow: { loaded: true }, game: { path: "fixture" },
  setApplyingTestConfiguration() {}, appendLog() {},
  saveMosaicSettings: (_root, data) => { assert.equal(data, value.images.options.mosaic); calls.push("mosaic"); },
};
const apply = new Function("environment", "with (environment) { return " + compiled.code + " }")(environment);
await apply(value, undefined, ["images"]);
assert.deepEqual(calls, ["images"], "blocked text and mosaic configurations never reach their writers");
calls.length = 0;
await apply(value, undefined, ["text", "mosaic"]);
assert.deepEqual(calls, ["text", "mosaic"]);
calls.length = 0;
environment.textBusy = true;
await apply(value, undefined, ["images"]);
assert.deepEqual(calls, ["images"], "an unrelated text task does not block image configuration");
calls.length = 0;
environment.imageBusy = true;
await assert.rejects(apply(value, undefined, ["images"]), /任务/);
assert.deepEqual(calls, [], "execution guard still prevents a task-start race from writing configurations");

// Exercise the production host handler, including state changes during asynchronous model checks.
const hostFile = await readFile(src + "components/GameAuxiliaryHost.tsx", "utf8");
const hostParsed = ts.createSourceFile("host.tsx", hostFile, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
let handler;
const findHandler = node => {
  if (ts.isVariableDeclaration(node) && node.name.getText(hostParsed) === "handle") handler = node.initializer;
  ts.forEachChild(node, findHandler);
};
findHandler(hostParsed);
assert.ok(handler);
const hostCompiled = await transform("(" + handler.getText(hostParsed) + ")", { loader: "ts", target: "es2022" });
let activeBlocked = { ...blocked }, interrupt = false;
let availability = { review: false, layout: false }, effectiveRoles;
const hostCalls = [];
const source = { models: [], blockedParts: () => activeBlocked, apply: async (configuration, _part, parts) => {
  effectiveRoles = configuration.images?.roles;
  hostCalls.push(["apply", ...parts]);
} };
const hostEnvironment = {
  sessions: { configuration: { kind: "configuration", session: "fixture", scope: "fixture" } }, applying: false,
  gameTestSource: () => source, planGameTestApply, gameTestPartLabels, isBuiltinGameTestConfiguration, gameLlamaReviewer, gameLlamaLayoutModel,
  availableGameLlamaImageModels: async () => availability, fallbackGameTestReviewModel, fallbackGameTestLayoutModel,
  labelForModelId: id => id,
  prepareGameTestModels: async (_value, _models, part) => {
    hostCalls.push(["models", part]);
    if (interrupt) activeBlocked = { ...blocked, images: "图片翻译已开始" };
  },
  showAppNotice() {},
};
const handle = new Function("environment", "with (environment) { return " + hostCompiled.code + " }")(hostEnvironment);
const request = { session: "fixture", row: { name: "fixture", value } };
assert.deepEqual(await handle({ ...request, action: "check-apply" }), planGameTestApply(value, blocked));
assert.deepEqual(hostCalls, [], "preflight does not prepare models or write configuration");
await assert.rejects(handle({ ...request, action: "apply", parts:["images","images"] }), /应用范围无效/);
assert.deepEqual(hostCalls, []);
await handle({ ...request, session:"", action:"apply", parts:["images"] },"fixture");
assert.deepEqual(hostCalls,[["models","images"],["apply","images"]],"commands apply without an auxiliary session");
hostCalls.length = 0;
await assert.rejects(handle({ ...request, action: "apply", parts: ["text", "images"] }), /正文正在运行/);
assert.deepEqual(hostCalls, []);
await handle({ ...request, action: "apply", parts: ["images"] });
assert.deepEqual(hostCalls, [["models", "images"], ["apply", "images"]]);
hostCalls.length = 0;
interrupt = true;
await assert.rejects(handle({ ...request, action: "apply", parts: ["images"] }), /任务状态已变化/);
assert.deepEqual(hostCalls, [["models", "images"]], "a task starting during model preparation prevents configuration writes");
assert.equal(hostEnvironment.applying, false, "failed application releases the operation guard");
interrupt = false;
activeBlocked = {};
const preset = structuredClone(request);
preset.row.id = "builtin:japanese";
preset.row.value.images.roles.review = { model: gameLlamaReviewer.model, concurrency: 1, prompt: "builtin:review" };
preset.row.value.images.roles.layout = { model: gameLlamaLayoutModel, concurrency: 1, prompt: "builtin:layout" };
await handle({ ...preset, action: "apply", parts: ["images"] });
assert.equal(effectiveRoles.review.model, "qwen3.5:latest");
assert.equal(effectiveRoles.layout.model, "qwen3.5:4b", "the applied built-in keeps both roles usable if the service stopped");
assert.equal(preset.row.value.images.roles.review.model, gameLlamaReviewer.model);
assert.equal(preset.row.value.images.roles.layout.model, gameLlamaLayoutModel);
availability = { review: true, layout: false };
await handle({ ...preset, action: "apply", parts: ["images"] });
assert.equal(effectiveRoles.review.model, gameLlamaReviewer.model);
assert.equal(effectiveRoles.layout.model, "qwen3.5:4b", "only the unavailable role falls back");
availability = { review: true, layout: true };
await handle({ ...preset, action: "apply", parts: ["images"] });
assert.deepEqual(effectiveRoles, preset.row.value.images.roles);
availability = { review: false, layout: false };
preset.row.id = "custom-preset";
await handle({ ...preset, action: "apply", parts: ["images"] });
assert.deepEqual(effectiveRoles, preset.row.value.images.roles, "explicitly saved model choices are retained");
console.log("PASS apply planning, unavailable sections, confirmed subsets, read-only preflight and runtime races");
