import assert from "node:assert/strict";
import { build, transform } from "esbuild";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const store = new Map(), events = [];
globalThis.localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value),
  key: index => [...store.keys()][index], get length() { return store.size; } };
globalThis.window = { location: { hostname: "localhost" }, addEventListener() {}, removeEventListener() {}, dispatchEvent: event => events.push(event.type) };
const src = fileURLToPath(new URL("../src/", import.meta.url));
const result = await build({ stdin: { resolveDir: src, loader: "ts", contents: `
export {configurationSignature} from './configurationSignature';
export {captureGameTestRoles,applyGameTestRoles,defaultGameTestConfiguration} from './gameModelPreset';
export {normalizeUnityEngines} from './unityEnginePool';
export {defaultMosaicSettings,saveMosaicSettings} from './gameMosaic';
export {writeOutput,viewAppOutput} from './appOutput';` },
  bundle: true, write: false, platform: "node", format: "esm", external: ["fs", "path"], define: { "import.meta.env.VITE_API_BASE": '""' } });
const api = await import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].text).toString("base64"));
const reorder = value => value && typeof value === "object" ? Array.isArray(value) ? value.map(reorder)
  : Object.fromEntries(Object.entries(value).reverse().map(([key, value]) => [key, reorder(value)])) : value;
assert.equal(api.configurationSignature({ a: 1, nested: { b: 2, c: 3 } }), api.configurationSignature({ nested: { c: 3, b: 2 }, a: 1 }));

async function callback(file, name, environment, variable) {
  const text = await readFile(src + "components/" + file, "utf8");
  const parsed = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  let arrow;
  function visit(node) {
    if (variable && ts.isVariableDeclaration(node) && node.name.getText(parsed) === variable)
      arrow = name ? node.initializer.properties.find(prop => prop.name?.getText(parsed) === name).initializer : node.initializer;
    if (!variable && ts.isPropertyAssignment(node) && node.name.getText(parsed) === name && ts.isArrowFunction(node.initializer)) arrow = node.initializer;
    ts.forEachChild(node, visit);
  }
  visit(parsed); assert.ok(arrow, file + ":" + name);
  const compiled = await transform("(" + arrow.getText(parsed) + ")", { loader: "ts", target: "es2022" });
  return new Function("environment", "with(environment){return " + compiled.code + "}")(environment);
}
const writes = [];
const textEnvironment = {
  testConfigurationDisabled: false, loading: false, running: false, saving: false, controller: { current: null }, baseline: { current: { sourcePath: "fixture" } },
  configurationSignature: api.configurationSignature, captureGameTestRoles: api.captureGameTestRoles, normalizeUnityEngines: api.normalizeUnityEngines,
  latestOptions: { current: { source: "ja", target: "zh-CN", kind: "llm", model: "before", includeContext: true, joinLines: true, wrapMode: "natural", lineMode: "local" } },
  settings: { model: "default" }, engines: api.normalizeUnityEngines([]), promptState: { scope: "fixture", selection: {}, select(scene, id) { this.selection[scene] = id; } },
  handle: { current: {} }, screenComplete: true, bodyComplete: true, bodyReady: true, modelReviewRemaining: 0, configurationChangesRef: { current: {} },
  saveConfiguration: async (_options, changes) => { writes.push("save"); textEnvironment.configurationChangesRef.current = changes; }, setOptions: options => { textEnvironment.latestOptions.current = options; },
  setEngines: value => { textEnvironment.engines = value; }, saveGameWorkflowEngines() {},
  setDraft() {}, setEngineDraft() {}, setPromptDraft() {},
  setConfigurationChanges: value => { textEnvironment.configurationChangesRef.current = value; writes.push("notice"); },
  applyGameTestRoles: (...args) => { writes.push("roles"); api.applyGameTestRoles(...args); },
  setScreened: () => writes.push("reset-screen"), setScreenStarted() {}, setState() {}, setProgress() {}, setConfigurationRevision: () => writes.push("revision"),
};
textEnvironment.handle.current.captureTestConfiguration = await callback("GameTextWorkspace.tsx", "captureTestConfiguration", textEnvironment);
const applyText = await callback("GameTextWorkspace.tsx", "applyTestConfiguration", textEnvironment);
const preset = api.defaultGameTestConfiguration({ text: textEnvironment.handle.current.captureTestConfiguration() }).text;
await applyText(preset);
assert.ok(writes.includes("save"));
writes.length = 0;
await applyText(reorder(preset));
assert.deepEqual(writes, [], "reapplying the same built-in must not save, reset progress, change flags or increment the revision");
const reviewOnly = structuredClone(preset);
reviewOnly.roles.textReview = { model: "different-reviewer", prompt: "custom-review", concurrency: 1 };
const existingTranslationNotice = textEnvironment.configurationChangesRef.current.translate;
await applyText(reviewOnly);
assert.ok(writes.includes("save"));
assert.ok(!writes.includes("reset-screen"));
assert.equal(textEnvironment.latestOptions.current.reviewModel, "different-reviewer");
assert.equal(textEnvironment.promptState.selection.textReview, "custom-review");
assert.equal(textEnvironment.configurationChangesRef.current.review, true);
assert.equal(textEnvironment.configurationChangesRef.current.translate, existingTranslationNotice, "applying a reviewer change must not flag the body translation settings");
writes.length = 0;
await applyText(reorder(reviewOnly));
assert.deepEqual(writes, [], "reapplying an unchanged review configuration is a no-op");
const translatedModel = structuredClone(preset); translatedModel.roles.text.model = "different";
await applyText(translatedModel);
assert.ok(writes.includes("save")); assert.ok(!writes.includes("reset-screen"), "translation-only model changes do not invalidate screening");
writes.length = 0;
const screen = structuredClone(translatedModel); screen.options.onlySourceLanguage = screen.options.onlySourceLanguage === false;
await applyText(screen);
assert.ok(writes.includes("save"));
assert.ok(!writes.includes("reset-screen"), "saving a new screening configuration must preserve the prior selection");
assert.equal(textEnvironment.configurationChangesRef.current.screen, true);

const savedProject = {
  sourcePath: "fixture", options: preset.options,
  entries: [{ id: "checked", selected: true, translation: "译文" }, { id: "skipped", selected: false, translation: "原样" }],
  workflow: { screened: true, version: 2, screenedIds: ["checked", "skipped"], skippedIds: ["skipped"] },
};
const liveProject = structuredClone(savedProject);
liveProject.entries[0].translation = "未保存草稿";
const saveFixture = {
  baseline: { current: savedProject }, current: { current: liveProject }, writes: { current: Promise.resolve() }, gamePath: "fixture",
  gameTextRequest: async (operation, value) => { assert.equal(operation, "save"); saveFixture.saved = structuredClone(value); },
  publish: value => { saveFixture.current.current = value; }, setConfigurationChanges() {},
};
const saveTextOptions = await callback("GameTextWorkspace.tsx", null, saveFixture, "saveConfiguration");
await saveTextOptions({ ...preset.options, source: "en" }, { screen: true, translate: true });
assert.deepEqual(saveFixture.saved.entries, savedProject.entries);
assert.deepEqual(saveFixture.saved.workflow.skippedIds, ["skipped"]);
assert.deepEqual(saveFixture.saved.workflow.screenedIds, ["checked", "skipped"]);
assert.equal(saveFixture.saved.workflow.screened, true);
assert.equal(saveFixture.current.current.entries[0].translation, "未保存草稿");

const workspace = await readFile(src + "components/GameTextWorkspace.tsx", "utf8");
const helpers = workspace.slice(workspace.indexOf("const textPromptRoles"), workspace.indexOf("function createTextRunErrors"));
const compiled = await transform(helpers, { loader: "ts", target: "es2022" });
const textHelpers = new Function("configurationSignature", compiled.code +
  "\nreturn { textPromptRoles, textLanguageOptions, textReviewOptions, textConfigurationKeys }")(api.configurationSignature);
const savedOptions = { kind: "llm", model: "fixture", source: "ja", target: "zh-CN", joinLines: true };
const savedPrompts = {};
const engineOptions = api.normalizeUnityEngines([]);
const keys = (options, prompts = savedPrompts) => textHelpers.textConfigurationKeys(options, engineOptions, prompts, "default");
const originalKeys = keys(savedOptions);
assert.deepEqual(keys({ ...savedOptions, lineMode: "local", onlySourceLanguage: true }, { text: "builtin:text" }), originalKeys);
assert.notEqual(keys({ ...savedOptions, lineMode: "ratio" }).translate, originalKeys.translate);
const modelLine = { ...savedOptions, lineMode: "model" };
assert.equal(keys({ ...modelLine, lineModel: "default" }).translate, keys(modelLine).translate);
assert.notEqual(keys(modelLine, { line: "custom-lines" }).translate, keys(modelLine).translate);
assert.equal(keys({ ...savedOptions, reviewModel: "other-review" }).translate, originalKeys.translate);
assert.notEqual(keys({ ...savedOptions, reviewModel: "other-review" }).review, originalKeys.review);
assert.equal(keys({ ...savedOptions, reviewSamplePercent: 5 }).translate, originalKeys.translate);
assert.notEqual(keys({ ...savedOptions, reviewSamplePercent: 5 }).review, originalKeys.review);

const commits = [];
const editor = {
  ...textHelpers, configurationSignature: api.configurationSignature, options: savedOptions,
  draftOptions: { ...savedOptions }, engines: engineOptions, draftEngines: engineOptions, settings: { model: "default" },
  promptState: { scope: "explicit-save", selection: savedPrompts, select(role, value) {
    if ((this.selection[role] || "builtin:" + role) === value) return;
    this.selection[role] = value;
    commits.push(["prompt", role, value]);
  } },
  draftSelection: {}, configuration: originalKeys, appliedConfiguration: originalKeys,
  configurationChangesRef: { current: {} }, screenComplete: true, bodyComplete: true, bodyReady: true, modelReviewRemaining: 0,
  saveConfiguration: async (options, reset) => { commits.push(["save", options, reset]); },
  setOptions: options => { editor.options = options; }, setDraft: options => { editor.draftOptions = options; },
  setSaving() {}, setEngines() {}, setEngineDraft() {}, setPromptDraft: update => { editor.draftSelection = update(editor.draftSelection); },
  saveGameWorkflowEngines: () => commits.push(["engines"]), setScreened: () => commits.push(["reset"]),
  setScreenStarted() {}, setState() {}, setProgress() {},
};
const commitDraft = await callback("GameTextWorkspace.tsx", null, editor, "saveDraftConfiguration");
const cancelDraft = await callback("GameTextWorkspace.tsx", null, editor, "restoreConfiguration");
await commitDraft(["translate"]);
assert.deepEqual(commits, [], "equal configurations never save");
editor.draftOptions = { ...savedOptions, target: "en", screeningModel: "screen-draft" };
editor.draftSelection = { text: "draft-prompt", textScreen: "screen-prompt-draft" };
editor.configuration = keys(editor.draftOptions, editor.draftSelection);
assert.equal(editor.options.target, "zh-CN");
assert.deepEqual(commits, [], "working changes do not commit or reset screening");
await commitDraft(["translate"]);
assert.deepEqual(commits, [["save", { ...savedOptions, target: "en", screeningModel: undefined, reviewModel: undefined, semanticReview: undefined, reviewSamplePercent: undefined }, { translate: false }],
  ["prompt", "text", "draft-prompt"]]);
assert.deepEqual(editor.draftSelection, { textScreen: "screen-prompt-draft" });
assert.equal(editor.draftOptions.screeningModel, "screen-draft", "saving translation keeps the screening model draft");
editor.draftOptions = { ...editor.options, target: "ko", lineMode: "ratio", screeningModel: "screen-draft" };
editor.draftSelection = { textScreen: "screen-prompt-draft", line: "line-prompt-draft" };
cancelDraft("translate");
assert.equal(editor.draftOptions.target, "en");
assert.equal(editor.draftOptions.lineMode, undefined);
assert.equal(editor.draftOptions.screeningModel, "screen-draft");
assert.deepEqual(editor.draftSelection, { textScreen: "screen-prompt-draft" });
assert.equal(commits.length, 2, "cancellation has no persistence or screening side effect");
editor.appliedConfiguration = keys(editor.options);
editor.draftOptions = { ...editor.options, lineMode: "ratio" };
editor.configuration = keys(editor.draftOptions);
editor.saveConfiguration = async () => { throw Error("disk-error"); };
await assert.rejects(commitDraft(["translate"]), /disk-error/);
assert.equal(editor.options.lineMode, undefined);
assert.equal(editor.draftOptions.lineMode, "ratio");
assert.equal(commits.length, 2, "failed save retains the draft without applying changes");

const flowEnvironment = { pendingSave: { current: null }, appliedConfiguration: originalKeys, onSaveConfiguration: () => commits.push(["flow-save"]) };
const withConfiguration = await callback("GameFlowSequence.tsx", null, flowEnvironment, "withConfiguration");
let ran = false;
assert.equal(await withConfiguration(() => { ran = true; }, "translate"), true);
assert.equal(ran, true);
assert.equal(commits.length, 2, "starting uses applied settings without committing drafts");

const cardSaves = [];
editor.saveConfiguration = async (options, reset) => { cardSaves.push([options, reset]); };
editor.draftOptions = { ...editor.options, model: "unsaved-text", reviewModel: "new-review", screeningModel: "new-screen" };
editor.draftSelection = { text: "unsaved-text-prompt", textReview: "new-review-prompt", textScreen: "new-screen-prompt" };
editor.appliedConfiguration = keys(editor.options, editor.promptState.selection);
editor.configuration = keys(editor.draftOptions, editor.draftSelection);
await commitDraft(["review"]);
assert.equal(editor.options.reviewModel, "new-review");
assert.equal(editor.options.model, savedOptions.model);
assert.equal(editor.options.screeningModel, undefined);
assert.equal(editor.draftOptions.model, "unsaved-text");
assert.equal(editor.draftSelection.text, "unsaved-text-prompt");
assert.equal(editor.draftSelection.textScreen, "new-screen-prompt");
assert.deepEqual(cardSaves[0][1], { review: true }, "review-only save keeps the screening state");
editor.appliedConfiguration = keys(editor.options, editor.promptState.selection);
await commitDraft(["screen", "translate"]);
assert.equal(cardSaves.length, 2, "a multi-step commit persists the combined draft once");
assert.equal(editor.options.screeningModel, "new-screen");
assert.equal(editor.options.model, "unsaved-text");
assert.equal(editor.options.reviewModel, "new-review");

const picture = { options: { mode: "manga", concurrency: 1, confidence: 50, translation: { source: "ja", target: "zh-CN" }, mosaic: api.defaultMosaicSettings }, roles: { image: {model:"",concurrency:1,prompt:"builtin:image"} } };
const imageEnvironment = { testConfigurationDisabled: false, busy: "", clearing: false, operationActive: { current: false }, configurationSignature: api.configurationSignature,
  handle: { current: { captureTestConfiguration: () => picture } } };
const applyImage = await callback("GameImageWorkbench.tsx", "applyTestConfiguration", imageEnvironment);
await applyImage({ ...reorder(picture), options: { ...reorder(picture.options), mosaic: undefined } });
await applyImage({ ...picture, roles: { image: { ...picture.roles.image, model: undefined } }, options: { ...picture.options, mosaic: undefined } });

const affected = { id: "menu", selected: true, completed: true, regions: [{ selected:true, text:"日本語" }] };
const configurationStorage = { source: "en", target: "zh-CN", onlySourceLanguage: true, skipTargetLanguage: false,
  filter: "en", targetFilter: "" };
let rejectWrite = true, usedThreshold, cleared;
const saveImageEnvironment = {
  gamePath: "save-fixture", committedSource: { current: configurationStorage }, current: { current: { images: [affected] } },
  gameImageMatchesSource: (_text, language) => language === "ja", gameImageAlreadyTarget: () => false,
  save: async () => {}, flushImages() {}, restoreGameImageSourceSkip: row => row,
  unityImageTranslationRegions: (regions, threshold) => { usedThreshold = threshold; return regions; },
  persistMany: async (rows, clear) => { if (rejectWrite) throw Error("disk-failed"); cleared = clear ? rows : []; },
};
const saveImage = await callback("GameImageWorkbench.tsx", null, saveImageEnvironment, "saveConfiguration");
const nextImageOptions = { ...configurationStorage, source: "ja", skipTargetLanguage: true };
const imageStorageKey = "llmchat-game-image-options:save-fixture";
await assert.rejects(saveImage(nextImageOptions, {confidence:"65"}), /disk-failed/);
assert.equal(store.has(imageStorageKey), false, "a failed image write does not persist the new filter");
assert.equal(saveImageEnvironment.committedSource.current, configurationStorage);
rejectWrite = false;
await saveImage(nextImageOptions, {confidence:"65"});
assert.equal(usedThreshold, 65);
assert.deepEqual(cleared, [affected]);
assert.equal(JSON.parse(store.get(imageStorageKey)).skipTargetLanguage, true);

const translator = await callback("GameImageWorkbench.tsx", null, {
  translationKind:"llm", translationModel:"initial", reviewModel:"reviewer", settings:{}, promptState:{scope:"fixture", selection:{}},
  target:"zh-CN", gameTaskPrompt: () => "复核",
  modelConcurrency: (_scope, role) => role === "review" ? 1 : 4,
}, "createTranslator");
assert.equal(translator(new AbortController().signal, "initial").concurrency, 4);
const review = translator(new AbortController().signal, "review");
assert.equal(review.concurrency, 1, "Ollama preparation must use the review setting");
assert.equal(review.regions, 1, "a review cannot inherit the initial translation's region concurrency");

const current = { text: { ...preset, roles: { ...preset.roles, line: { ...preset.roles.line, model: "" } } }, images: picture };
const unityEnvironment = { latest: { current: {} }, testConfigurationDisabled: false, translationJobs: { current: null }, textScreening: false, imageEditorWork: { current: null }, mosaicBusy: false,
  configurationSignature: api.configurationSignature, testConfigurations: { capture: () => current }, setApplyingTestConfiguration: () => { throw Error("changed-configuration"); } };
const applyUnity = await callback("UnityOfflineView.tsx", "apply", unityEnvironment, "testConfigurations");
await applyUnity(reorder(current));
await applyUnity({ text: preset, images: picture });
await assert.rejects(applyUnity({ ...current, text: { ...preset, options: { ...preset.options, target: "en" } } }), /changed-configuration/);

const mosaic = { ...api.defaultMosaicSettings, scope: "all" };
assert.equal(api.saveMosaicSettings("fixture", mosaic), true);
const eventCount = events.length;
assert.equal(api.saveMosaicSettings("fixture", reorder(mosaic)), false);
assert.equal(events.length, eventCount, "unchanged mosaic settings do not notify listeners");

for (const level of ["info", "success", "step", "fail"]) api.writeOutput(["test"], "ordinary", level, true);
const unread = () => JSON.parse(store.get("llmchat-output-unread-by-level") || '{"error":0,"warning":0}');
assert.deepEqual(unread(), { error: 0, warning: 0 });
api.writeOutput(["test"], "summary\nimage A: timeout\nimage B: invalid response", "error");
api.writeOutput(["test"], "warning", "warning");
assert.deepEqual(unread(), { error: 1, warning: 1 }, "a multiline error summary counts as one unread error");
const stopViewing = api.viewAppOutput(); assert.deepEqual(unread(), { error: 0, warning: 0 }); stopViewing();
console.log("PASS explicit text configuration save/cancel, repeated configuration application, and warning/error-only unread counts");
