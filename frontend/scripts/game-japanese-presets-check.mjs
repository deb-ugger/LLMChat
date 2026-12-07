import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const storage = new Map();
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: key => storage.delete(key),
  key: index => [...storage.keys()][index] ?? null,
  get length() { return storage.size; },
};
globalThis.window = { addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, location: { hostname: "localhost" }, setTimeout, clearTimeout };
const result = await build({
  stdin: { contents: `export * as presets from './gameModelPreset'; export * as prompts from './gamePrompts'; export * as screening from './gameMosaicScreening'; export * as defaults from './gameModelDefaults'; export {modelConcurrency,saveModelConcurrency,maximumModelConcurrency} from './gameModelPerformance'; export {gameTextScreeningResult} from './gameDisplayText'; export {unityLanguageScope} from './unityWorkflow'; export {refreshLlamaCppModels,registerLocalLlamaCppModels,gameLlamaReviewer,availableGameLlamaImageModels,gameLlamaLayoutModel,loadLlamaCppUrl,modelProviderLabel} from './gameLlamaReview'; export {loadLocalModelProfiles,saveLocalModelProfiles,labelForModelId} from './modelPresets'; export {gameOllamaNative} from './gameOllama';
    export {readMosaicSettings,saveMosaicSettings} from './gameMosaic';`, resolveDir: fileURLToPath(new URL("../src", import.meta.url)), loader: "ts" },
  bundle: true, write: false, platform: "browser", format: "esm", external: ["fs", "path"],
  define: { "import.meta.env.VITE_API_BASE": '""' },
});
const { presets, prompts, screening, defaults, modelConcurrency, saveModelConcurrency, maximumModelConcurrency, gameTextScreeningResult, unityLanguageScope, refreshLlamaCppModels, registerLocalLlamaCppModels, gameLlamaReviewer, availableGameLlamaImageModels, gameLlamaLayoutModel, loadLlamaCppUrl, loadLocalModelProfiles, saveLocalModelProfiles, gameOllamaNative, modelProviderLabel, labelForModelId,
  readMosaicSettings, saveMosaicSettings } = await import("data:text/javascript;base64," + Buffer.from(result.outputFiles[0].text).toString("base64"));
const { gameDefaultTextModel, gameDefaultOcrModel } = defaults;
assert.deepEqual(gameDefaultTextModel, { id: "hf.co/tencent/Hy-MT2-7B-GGUF:Q4_K_M", concurrency: 2 });
assert.deepEqual(gameDefaultOcrModel, { id: "qwen3-vl:4b-instruct", concurrency: 2 });
const current = {
  text: { options: { source: "en", target: "en", kind: "engine", joinLines: true, wrapMode: "join", lineMode: "model", onlySourceLanguage: false, skipTargetLanguage: false, engines: [] }, roles: {} },
  images: { options: { mode: "english", concurrency: 1, strategy: "full", translation: { source: "en", target: "en", kind: "engine", provider: "bing", engines: [] } }, roles: {} },
  detectedSource: "en",
};
const original = JSON.stringify(current);
const all = presets.builtinGameTestConfigurations(current);
assert.equal(all.length, 3);
assert.equal(new Set(all.map(row => row.id)).size, 3);
for (const availability of [{ review: true, layout: true }, { review: false, layout: true }, { review: true, layout: false }]) {
  for (const [index, preset] of presets.builtinGameTestConfigurations(current, [], availability).entries()) {
    const expected = structuredClone(all[index]);
    if (availability.review) Object.assign(expected.value.images.roles.review, { model: gameLlamaReviewer.model,
      llamaParameters: { reasoning_budget_tokens: 128 } });
    if (availability.layout) Object.assign(expected.value.images.roles.layout, { model: gameLlamaLayoutModel,
      llamaParameters: { reasoning_effort: "none" } });
    assert.deepEqual(preset, expected, "each ready llama.cpp model only changes its assigned image role");
  }
}
for (const preset of all) {
  assert.equal(preset.value.text.options.wrapMode, "natural");
  assert.equal(preset.value.text.options.joinLines, true);
  assert.equal(preset.value.text.options.lineMode, "local");
  assert.equal(preset.value.text.options.lineModel, undefined);
  assert.equal(preset.value.images.roles.layout.model, "qwen3.5:4b");
  assert.equal(preset.value.images.roles.layout.concurrency, 1);
  assert.equal(preset.value.images.options.strategy,"full");
  assert.equal(preset.value.images.options.imageOcrBudget,"adaptive");
  assert.equal(preset.value.images.options.redrawProfile, "auto");
  assert.equal(preset.value.images.options.concurrency, 2);
  assert.equal(preset.value.images.options.confidence, 50);
  assert.deepEqual(preset.value.images.options.refine, { method: "local", mode: "precise", concurrency: 2, confidence: 50 });
  assert.equal(preset.value.images.options.mosaic.scope,"all");
  assert.equal(preset.value.images.options.mosaic.screening.localZoom,true);
  assert.equal(preset.value.images.options.mosaic.refine,true);
  assert.equal(preset.value.images.roles.recognize.model,gameDefaultOcrModel.id);
  assert.equal(preset.value.images.roles.recognize.concurrency,gameDefaultOcrModel.concurrency);
  assert.equal(preset.value.images.roles.image.model,gameDefaultTextModel.id);
  assert.equal(preset.value.images.roles.review.model,"qwen3.5:latest");
  assert.equal(preset.value.text.roles.textReview.model,"qwen3.5:latest");
}
const localImages = { ...current, images: { ...current.images, options: { ...current.images.options, strategy: undefined } } };
assert.ok(presets.builtinGameTestConfigurations(localImages).every(preset =>
  preset.value.images.options.imageOcrBudget === "original" && !preset.value.images.roles.recognize.model));
const q8 = "hf.co/tencent/Hy-MT2-7B-GGUF:Q8_0";
for (const [models, expectedLayout] of [
  [["qwen3.5:9b", "qwen3.5:4b"], "qwen3.5:4b"],
  [["qwen3.5:9b"], "qwen3.5:9b"],
]) {
  for (const { value } of presets.builtinGameTestConfigurations(current, models)) {
    assert.equal(value.images.roles.layout.model, expectedLayout);
    assert.equal(value.images.roles.layout.concurrency, 1);
    assert.equal(value.images.roles.review.model, "qwen3.5:9b");
    assert.equal(value.text.roles.names.model, "qwen3.5:9b");
  }
}
saveLocalModelProfiles({ "qwen3.5:4b": { apiUrl: "http://127.0.0.1:11434/v1/chat/completions", apiKey: "" } });
assert.equal(presets.defaultGameTestConfiguration(current, ["qwen3.5:latest"]).images.roles.layout.model, "qwen3.5:4b");
saveLocalModelProfiles({});
const ocr8b = "qwen3-vl:8b-instruct";
const fallback = presets.builtinGameTestConfigurations(current, [q8, ocr8b])[0].value;
assert.equal(fallback.text.roles.text.model, q8);
assert.equal(fallback.images.roles.image.model, q8);
assert.equal(fallback.images.roles.recognize.model, ocr8b);
const customEndpoint = { apiUrl: "http://127.0.0.1:17814/v1/chat/completions", apiKey: "fixture", runtime: "llama.cpp" };
const ista = "llama-local-Qwen4-35B-A3B-GSQ-RCO-Q2-K-XL";
const sc117 = "Qwen4-35B-A3B-GSQ-RCO-IQ2_S-abliterated-00001-of-00002.gguf";
const oldQ4 = "llama-local-Qwen4-35B-A3B-Uncensored-Q4-K-M";
const qwen4Profile = { ...customEndpoint, vision: true };
const explicitCatalog = { models: [ista, sc117, oldQ4, "unregistered"].map(id => ({ id, source: id, vision: true, registered: id !== "unregistered" })), skipped: [] };
const alternateQ4 = { ...qwen4Profile, apiUrl: "http://127.0.0.1:17824/v1/chat/completions" };
saveLocalModelProfiles({ [oldQ4]: alternateQ4 });
assert.deepEqual(registerLocalLlamaCppModels(customEndpoint.apiUrl, explicitCatalog), [ista, sc117]);
assert.deepEqual(loadLocalModelProfiles()[oldQ4], alternateQ4);
assert.equal(loadLocalModelProfiles().unregistered, undefined);
const preferredPresets = presets.builtinGameTestConfigurations(current, [], { review: true, layout: true });
for (const { id, value } of preferredPresets) {
  const r18 = id === presets.JAPANESE_R18_GAME_TEST_CONFIGURATION_ID;
  const model = r18 ? sc117 : ista;
  assert.equal(value.text.roles.textScreen.model, undefined);
  for (const scene of ["names", "text", "dialogue", "textReview", "line"]) {
    const prompt = id === presets.DEFAULT_GAME_TEST_CONFIGURATION_ID ? "builtin:" + scene : prompts.gameJapanesePromptId(scene, r18);
    assert.deepEqual(value.text.roles[scene], { model, prompt, concurrency: 1,
      llamaParameters: r18 && ["dialogue", "textReview"].includes(scene) ? { reasoning_budget_tokens: 64 } : { reasoning_effort: "none" } });
  }
  for (const scene of ["screen", "refine", "recognize", "image", "review", "layout"]) {
    const prompt = id === presets.DEFAULT_GAME_TEST_CONFIGURATION_ID ? "builtin:" + scene : prompts.gameJapanesePromptId(scene, r18);
    assert.deepEqual(value.images.roles[scene], { model, prompt, concurrency: 1, llamaParameters: { reasoning_effort: "none" } });
  }
  assert.equal(value.images.options.imageOcrBudget, "adaptive");
  assert.equal(value.images.options.concurrency, 1);
  assert.deepEqual(value.images.options.refine, { method: "llm", mode: "precise", concurrency: 1, confidence: 50 });
  assert.equal(value.images.options.mosaic.refine, false);
  assert.equal(value.images.options.mosaic.model, "jasna");
  if (r18) {
    assert.equal(value.images.options.mosaic.refineModel, oldQ4);
    assert.equal(value.images.options.mosaic.refineGuardModel, oldQ4);
    assert.equal(value.images.options.mosaic.refineScope, "selected");
    presets.applyGameTestRoles(value.text.roles, { scope: "qwen4-r18", select() {} });
    const captured = presets.captureGameTestRoles({ text: model, dialogue: model, textReview: model }, { scope: "qwen4-r18", selection: {} });
    assert.deepEqual(captured.text.llamaParameters, { reasoning_effort: "none" });
    assert.deepEqual(captured.dialogue.llamaParameters, { reasoning_budget_tokens: 64 });
    assert.deepEqual(captured.textReview.llamaParameters, { reasoning_budget_tokens: 64 });
  }
  await presets.prepareGameTestModels(value, []);
}
saveLocalModelProfiles({ [sc117]: qwen4Profile, [ista]: { ...qwen4Profile, vision: false } });
const [textOnlyQwen4, , r18WithoutMosaicAssist] = presets.builtinGameTestConfigurations(current);
assert.equal(textOnlyQwen4.value.text.roles.text.model, ista);
assert.equal(textOnlyQwen4.value.images.roles.recognize.model, gameDefaultOcrModel.id);
assert.equal(textOnlyQwen4.value.images.options.refine.method, "local");
assert.equal(r18WithoutMosaicAssist.value.images.options.mosaic.refine, false);
assert.equal(r18WithoutMosaicAssist.value.images.options.mosaic.refineModel, "qwen3.5:latest");
saveLocalModelProfiles({ [sc117]: qwen4Profile });
assert.equal(presets.builtinGameTestConfigurations(current, [ista])[0].value.text.roles.text.model, gameDefaultTextModel.id);
saveLocalModelProfiles({ [ista]: qwen4Profile });
assert.equal(presets.builtinGameTestConfigurations(current, [sc117])[2].value.text.roles.text.model, gameDefaultTextModel.id);
saveLocalModelProfiles({});
console.log("PASS all three built-ins prefer the tested Qwen4 variants, preserve role-level thinking on apply, and require vision for image recognition");
const q4Alias = "Hy-MT2-7B-Q4_K_M.gguf";
const managedQ4 = "llama-local-hf.co_2ftencent_2fHy-MT2-7B-GGUF_3aQ4_5fK_5fM";
const managedQ8 = "llama-local-hf.co_2ftencent_2fHy-MT2-7B-GGUF_3aQ8_5f0";
const managedOcr = "llama-local-qwen3-vl_3a4b-instruct";
assert.equal(defaults.defaultGameImageTranslation([q8, managedQ4]), managedQ4);
assert.equal(defaults.defaultGameImageTranslation([managedQ4, gameDefaultTextModel.id]), gameDefaultTextModel.id);
assert.equal(defaults.defaultGameImageTranslation([managedQ8]), managedQ8);
assert.equal(defaults.defaultGameImageVision([ocr8b, managedOcr]), managedOcr);
for (const role of ["text", "dialogue", "image"]) {
  assert.equal(modelConcurrency("new", role, gameDefaultTextModel.id), 2);
  assert.equal(modelConcurrency("new", role, managedQ4), 2);
  assert.equal(modelConcurrency("new", role, q8), 4);
}
assert.equal(modelConcurrency("new", "recognize", gameDefaultOcrModel.id), 2);
assert.equal(modelConcurrency("new", "recognize", managedOcr), 2);
assert.equal(modelConcurrency("new", "layout", gameDefaultOcrModel.id), 1);
assert.equal(maximumModelConcurrency(), 1);
saveLocalModelProfiles({ [managedQ4]: customEndpoint });
assert.equal(maximumModelConcurrency(), 1, "llama.cpp profiles do not change Ollama startup");
saveLocalModelProfiles({ [gameDefaultTextModel.id]: { apiUrl: "http://127.0.0.1:11434/v1/chat/completions", apiKey: "" } });
assert.equal(maximumModelConcurrency(), 2);
saveModelConcurrency("existing", "text", managedQ4, 3);
assert.equal(modelConcurrency("existing", "text", managedQ4), 3);
assert.equal(maximumModelConcurrency(), 3);
saveLocalModelProfiles({ [q8]: customEndpoint, [q4Alias]: customEndpoint, [ocr8b]: customEndpoint, [gameDefaultOcrModel.id]: customEndpoint });
assert.equal(presets.recommendedGameModels().text, q4Alias);
assert.equal(presets.recommendedGameModels().vision, gameDefaultOcrModel.id);
await presets.prepareGameTestModels(presets.builtinGameTestConfigurations(current)[0].value, ["qwen3.5:latest"], "text");
assert.equal(presets.defaultGameTestConfiguration(current).text.roles.text.concurrency, 2);
assert.deepEqual(loadLocalModelProfiles()[q4Alias], customEndpoint);
assert.deepEqual(loadLocalModelProfiles()[q8], customEndpoint);
saveLocalModelProfiles({});
const japaneseDefault = presets.defaultGameTestConfiguration({
  ...current, detectedSource: "ja", text: { ...current.text, options: { ...current.text.options, source: "auto", target: "zh-CN", onlySourceLanguage: true, skipTargetLanguage: true } },
});
assert.equal(japaneseDefault.text.options.source, "ja");
assert.equal(japaneseDefault.text.options.onlySourceLanguage, false);
assert.equal(japaneseDefault.text.options.skipTargetLanguage, false);
assert.equal(japaneseDefault.text.roles.text.prompt, "builtin:text");
assert.equal(japaneseDefault.images.options.translation.source, "en");
assert.equal(defaults.gameJapaneseTextDefaults("auto", "zh-CN", "zh"), undefined);
const freshEntries = ["鍵を探してください", "準備は終わりました", "橋を渡らないで", "これを持っていますか", "もう少し待っていて", "回復薬", "案内人", "金貨", "旅人"].map((source, id) => ({ source, id: String(id) }));
const fresh = presets.gameTextProjectOptions({}, unityLanguageScope(freshEntries, "auto").language, [q8, gameDefaultTextModel.id, "qwen3.5:latest"]);
assert.equal(fresh.source, "ja");
assert.equal(fresh.model, gameDefaultTextModel.id);
assert.equal(fresh.nameModel, "qwen3.5:latest");
assert.equal(fresh.onlySourceLanguage, false);
assert.equal(fresh.skipTargetLanguage, false);
assert.equal(unityLanguageScope(freshEntries, fresh.source, fresh.onlySourceLanguage).count, freshEntries.length);
const freshSourceFilter = fresh.onlySourceLanguage ? fresh.source : "auto";
for (const entry of freshEntries) assert.equal(gameTextScreeningResult(entry.source, fresh.target, freshSourceFilter, fresh.skipTargetLanguage).unchanged, false);
const customText = { ...fresh, model: q8, reviewModel: "", source: "en", onlySourceLanguage: true, skipTargetLanguage: true };
assert.deepEqual(presets.gameTextProjectOptions(customText, "ja", [gameDefaultTextModel.id]), customText);
assert.equal(presets.gameTextProjectOptions({}, "en", [q8]).source, "auto");
assert.equal(presets.gameTextProjectOptions({}, "en", [q8]).model, q8);
const freshUnity = { source: "auto", target: "zh-CN", onlySourceLanguage: true, skipTargetLanguage: true };
assert.deepEqual(defaults.gameNewUnityTextDefaults(freshUnity, () => unityLanguageScope(freshEntries, "auto").language),
  { source: "ja", onlySourceLanguage: false, skipTargetLanguage: false });
assert.equal(defaults.gameNewUnityTextDefaults(freshUnity, () => "en"), undefined);
for (const options of [{ ...freshUnity, source: "en" }, { ...freshUnity, onlySourceLanguage: false }, { ...freshUnity, skipTargetLanguage: false }]) {
  assert.equal(defaults.gameNewUnityTextDefaults(options, () => assert.fail("preserve custom configuration")), undefined);
}
console.log("PASS new Japanese projects retain shared Han entries and saved project options take precedence");
assert.equal(JSON.stringify(current), original);
const textScenes = ["textScreen", "text", "dialogue", "names", "textReview", "line"];
const imageScenes = ["screen", "refine", "recognize", "image", "review", "layout"];
const catalog = prompts.gamePromptCatalog();
assert.equal(new Set(catalog.map(row => row.id)).size, catalog.length);
for (const r18 of [false, true]) {
  const id = r18 ? presets.JAPANESE_R18_GAME_TEST_CONFIGURATION_ID : presets.JAPANESE_GAME_TEST_CONFIGURATION_ID;
  const value = all.find(row => row.id === id).value;
  for (const [options, filter] of [[value.text.options, false], [value.images.options.translation, true]]) {
    assert.equal(options.source, "ja"); assert.equal(options.target, "zh-CN");
    assert.equal(options.onlySourceLanguage, filter); assert.equal(options.skipTargetLanguage, filter);
  }
  assert.equal(value.detectedSource, "ja");
  assert.equal(value.images.options.mode, "manga");
  assert.equal(value.images.options.refine.method, "local");
  assert.equal(value.text.roles.text.concurrency, gameDefaultTextModel.concurrency);
  assert.equal(value.text.roles.dialogue.concurrency, gameDefaultTextModel.concurrency);
  assert.equal(value.text.roles.names.concurrency, 1);
  assert.equal(value.images.roles.image.concurrency, gameDefaultTextModel.concurrency);
  assert.equal(value.images.roles.recognize.concurrency, 2);
  for (const [part, scenes] of [[value.text, textScenes], [value.images, imageScenes]]) {
    for (const scene of scenes) {
      const role = part.roles[scene]; assert.ok(role, `missing ${scene}`);
      assert.equal(role.prompt, prompts.gameJapanesePromptId(scene, r18));
      const prompt = catalog.find(item => item.id === role.prompt);
      assert.equal(prompt.scene, scene); assert.ok(prompt.name.includes("日语"));
      assert.equal(prompt.tags.includes("R18"), r18);
      assert.ok(/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(prompt.prompt));
      if (r18) assert.ok(prompt.prompt.includes("R18"));
      const text = prompts.gameTaskPrompt(scene, { [scene]: role.prompt }, { source: "ja", target: "简体中文" });
      if (["text", "dialogue", "names", "image", "review"].includes(scene)) assert.ok(text.includes(prompts.GAME_STRUCTURE_PROMPT));
      if (["line", "layout"].includes(scene)) assert.ok(text.includes(prompts.GAME_LAYOUT_STRUCTURE_PROMPT));
      if (["textScreen", "screen", "refine", "recognize"].includes(scene)) assert.ok(!text.includes("只翻译当前正文"), "detection tasks must not inherit translation instructions");
    }
  }
}
assert.equal(presets.builtinGameTestConfigurations({ text: current.text }).find(row => row.id === presets.JAPANESE_R18_GAME_TEST_CONFIGURATION_ID).value.images, undefined);

const user = structuredClone(all.find(row => row.id === presets.JAPANESE_GAME_TEST_CONFIGURATION_ID));
user.id = "user-ja"; user.name = "我的日语配置";
user.value.text.roles.text = { model: "my-model", prompt: "builtin:text", concurrency: 3 };
user.value.text.roles.dialogue.prompt = "custom:dialogue";
user.value.images.roles.image = { model: "my-image-model", prompt: "builtin:image", concurrency: 2 };
delete user.value.text.roles.names;
const adult = structuredClone(user); adult.id = "user-ja-r18"; adult.name = "日语 R18";
const english = { id: "en-custom", name: "英语配置", value: structuredClone(current) };
presets.saveGameTestConfigurations("project", [user, adult, english]);
const expectedEnglish = structuredClone(english);
expectedEnglish.value.images.roles.layout = { model: "qwen3.5:4b", concurrency: 1, prompt: "builtin:layout" };
expectedEnglish.value.images.options.redrawProfile = "auto";
const snapshot = JSON.stringify(expectedEnglish);
presets.refreshSavedGameTestConfigurations();
const migrated = presets.readGameTestConfigurations("project");
const japanese = migrated.find(row => row.id === user.id);
assert.equal(japanese.value.text.roles.text.prompt, prompts.gameJapanesePromptId("text"));
assert.equal(japanese.value.text.roles.text.model, "my-model");
assert.equal(japanese.value.text.roles.text.concurrency, 3);
assert.equal(japanese.value.text.roles.dialogue.prompt, "custom:dialogue");
assert.equal(japanese.value.text.roles.names.prompt, prompts.gameJapanesePromptId("names"));
assert.equal(japanese.value.images.roles.image.prompt, prompts.gameJapanesePromptId("image"));
assert.equal(japanese.value.images.roles.image.model, "my-image-model");
assert.equal(migrated.find(row => row.id === adult.id).value.text.roles.text.prompt, prompts.gameJapanesePromptId("text", true));
assert.equal(JSON.stringify(migrated.find(row => row.id === english.id)), snapshot);
const migratedOnce = JSON.stringify(migrated);
presets.refreshSavedGameTestConfigurations();
assert.equal(JSON.stringify(presets.readGameTestConfigurations("project")), migratedOnce);

const applied = [];
presets.applyGameTestRoles(all.find(row => row.id === presets.JAPANESE_R18_GAME_TEST_CONFIGURATION_ID).value.text.roles, { scope: "test:text", select: (scene, prompt) => applied.push([scene, prompt]) });
assert.equal(applied.length, textScenes.length);
assert.ok(applied.every(([scene, prompt]) => prompt === prompts.gameJapanesePromptId(scene, true)));
console.log("PASS Japanese and R18 built-ins: all scene bindings, Japanese prompts, structure rules, models/concurrency, missing steps, source-language options, saved configuration refresh and role application");

storage.delete("llmchat-game-test-config-semantics-v1");
storage.set("llmchat-game-test-config-japanese-prompts-v2", "1");
const oldDefaults = all.map(preset => {
  const saved = structuredClone(preset);
  Object.assign(saved.value.text.options, { wrapMode: "join", lineMode: "model", lineModel: "old-line-model" });
  return saved;
});
const custom = structuredClone(user);
custom.value.text.options.wrapMode = "keep";
custom.value.text.roles.text.prompt = "builtin:text";
presets.saveGameTestConfigurations("migration", [...oldDefaults, custom]);
const customBefore = JSON.stringify(presets.readGameTestConfigurations("migration").find(row => row.id === custom.id));
presets.refreshSavedGameTestConfigurations();
const updated = presets.readGameTestConfigurations("migration");
for (const preset of updated.filter(row => row.id.startsWith("builtin:"))) {
  assert.equal(preset.value.text.options.wrapMode, "natural");
  assert.equal(preset.value.text.options.lineModel, undefined);
}
assert.equal(JSON.stringify(updated.find(row => row.id === custom.id)), customBefore, "refresh saved defaults while retaining custom wrap settings and prompts");
console.log("PASS all default configurations use integrated natural wrapping and saved defaults update without changing custom configurations");

storage.delete("llmchat-game-test-config-image-layout-v1");
const older = structuredClone(user);
older.id = "custom-layout";
older.value.images.roles.layout = { model: "qwen3.5:latest", prompt: "custom:layout", concurrency: 4 };
const textOnly = { id: "text-only", name: "仅文本", value: { text: structuredClone(current.text) } };
presets.saveGameTestConfigurations("another-game", [older, textOnly]);
const beforeRefresh = presets.readGameTestConfigurations("another-game")[0];
presets.refreshSavedGameTestConfigurations();
const layouts = presets.readGameTestConfigurations("another-game");
assert.deepEqual(layouts, [beforeRefresh, textOnly], "the compatibility migration preserves an explicit layout model, prompt and concurrency");
assert.ok(presets.readGameTestConfigurations("project").every(row => row.value.images.roles.layout.model === "qwen3.5:4b"));
const manuallyAdjusted = structuredClone(layouts);
manuallyAdjusted[0].value.images.roles.layout.model = "my-layout-model";
presets.saveGameTestConfigurations("another-game", manuallyAdjusted);
presets.refreshSavedGameTestConfigurations();
assert.deepEqual(presets.readGameTestConfigurations("another-game"), manuallyAdjusted, "one-time refresh preserves subsequent edits");
console.log("PASS old sheets gain missing layout defaults while explicit layout settings are retained");

storage.delete("llmchat-game-test-config-adaptive-redraw-v1");
const legacySheet = structuredClone(user);
legacySheet.value.images.options.redrawProfile = "2511";
legacySheet.value.images.roles.review = { model: gameLlamaReviewer.model, prompt: "custom:review", concurrency: 2 };
legacySheet.value.images.roles.layout = { model: gameLlamaLayoutModel, prompt: "custom:layout", concurrency: 3, llamaParameters: { max_tokens: 1200 } };
const pinnedSheet = structuredClone(legacySheet);
pinnedSheet.value.images.options.redrawProfile = "turbo";
pinnedSheet.value.images.roles.review.llamaParameters = {};
const textLlama = structuredClone(textOnly);
const localLine = "line-fixture";
textLlama.value.text.roles.line = { model: localLine, prompt: "custom:line", concurrency: 4 };
const previousProfiles = loadLocalModelProfiles();
saveLocalModelProfiles({ ...previousProfiles, [localLine]: { apiUrl: "http://127.0.0.1:17814/v1/chat/completions", apiKey: "", runtime: "llama.cpp" } });
presets.saveGameTestConfigurations("legacy-images", [legacySheet, pinnedSheet]);
presets.saveGameTestConfigurations("legacy-text", [textLlama]);
presets.refreshSavedGameTestConfigurations();
const [legacyUpdated, pinnedUnchanged] = presets.readGameTestConfigurations("legacy-images");
const expectedLegacy = JSON.parse(JSON.stringify(legacySheet));
expectedLegacy.value.images.options.redrawProfile = "auto";
expectedLegacy.value.images.roles.review.llamaParameters = { reasoning_budget_tokens: 128 };
assert.deepEqual(legacyUpdated, expectedLegacy);
assert.deepEqual(pinnedUnchanged, JSON.parse(JSON.stringify(pinnedSheet)));
const expectedText = structuredClone(textLlama);
expectedText.value.text.roles.line.llamaParameters = { reasoning_effort: "none" };
assert.deepEqual(presets.readGameTestConfigurations("legacy-text"), [expectedText]);
legacyUpdated.value.images.options.redrawProfile = "2511";
presets.saveGameTestConfigurations("legacy-images", [legacyUpdated, pinnedUnchanged]);
presets.refreshSavedGameTestConfigurations();
assert.deepEqual(presets.readGameTestConfigurations("legacy-images"), [legacyUpdated, pinnedUnchanged], "a later workflow choice stays saved");

presets.applyGameTestRoles({ line: { ...textLlama.value.text.roles.line, llamaParameters: { max_tokens: 300 } } }, { scope: "line-workspace", select() {} });
presets.applyGameTestRoles(textLlama.value.text.roles, { scope: "line-workspace", select() {} });
assert.deepEqual(presets.captureGameTestRoles({ line: localLine }, { scope: "line-workspace", selection: {} }).line.llamaParameters,
  { max_tokens: 300 }, "a legacy sheet without llama parameters does not clear the workspace settings");
saveLocalModelProfiles(previousProfiles);
console.log("PASS automatic redraw and measured llama defaults migrate once across project scopes while preserving explicit settings");

assert.equal(screening.defaultMosaicScreening.localZoom, true);
assert.equal(screening.normalizeMosaicScreening().localZoom, true);
assert.equal(screening.normalizeMosaicScreening({ localZoom: false }).localZoom, false);
assert.ok(screening.mosaicZoomRegions([0, 0, 640, 480],
  [{ box: [200, 180, 230, 210], score: .1 }], .45, screening.normalizeMosaicScreening()).length > 0);
assert.deepEqual(screening.mosaicZoomRegions([0, 0, 640, 480],
  [{ box: [200, 180, 230, 210], score: .1 }], .45, screening.normalizeMosaicScreening({ localZoom: false })), []);
storage.delete("llmchat-game-test-config-mosaic-quality-v1");
const workflowKey = "llmchat-mosaic-settings:existing-game";
const oldWorkflow = { detector: "anime", scope: "all", concurrency: 2, model: "turbo", steps: 8, protect: true,
  screening: { localZoom: false, presenceThreshold: .37, boxThreshold: .18, modelConcurrency: 2 } };
storage.set(workflowKey, JSON.stringify(oldWorkflow));
const mosaicConfiguration = presets.readGameTestConfigurations("another-game")[0];
mosaicConfiguration.value.images.options.mosaic = structuredClone(oldWorkflow);
presets.saveGameTestConfigurations("quality-game", [mosaicConfiguration, textOnly]);
presets.refreshSavedGameTestConfigurations();
const expectedWorkflow = { ...oldWorkflow, screening: { ...oldWorkflow.screening, localZoom: true } };
assert.deepEqual(JSON.parse(storage.get(workflowKey)), expectedWorkflow);
const qualityConfiguration = presets.readGameTestConfigurations("quality-game");
const expectedConfiguration = structuredClone(mosaicConfiguration);
expectedConfiguration.value.images.options.mosaic = expectedWorkflow;
assert.deepEqual(qualityConfiguration, [expectedConfiguration, textOnly]);
const qualityBuiltins = presets.builtinGameTestConfigurations(mosaicConfiguration.value);
assert.ok(qualityBuiltins.every(row => row.value.images.options.mosaic.screening.localZoom));
storage.set(workflowKey, JSON.stringify(oldWorkflow));
presets.refreshSavedGameTestConfigurations();
assert.deepEqual(JSON.parse(storage.get(workflowKey)), oldWorkflow, "later manual zoom choices remain effective");
console.log("PASS quality-first local zoom for defaults, all saved configurations and existing workspaces");

await presets.prepareGameTestModels(all[0].value,["qwen3.5:latest","qwen3-vl:8b-instruct"],"mosaic");
assert.equal(presets.defaultGameTestConfiguration({...current,images:{...current.images,options:{...current.images.options,mosaic:{model:"jasna"}}}}).images.options.mosaic.model,"jasna");
console.log("PASS mosaic-only model readiness excludes unrelated translators and preserves the chosen restoration engine");

for(const row of presets.builtinGameTestConfigurations({...current,images:{...current.images,options:{...current.images.options,redrawProfile:"turbo"}}}))
  assert.equal(row.value.images.options.redrawProfile,"auto");
console.log("PASS all three built-ins share quality models, full filtering, local zoom, two-lane OCR and automatic style redraw");

for (const row of presets.builtinGameTestConfigurations(current)) {
  const mosaic = row.value.images.options.mosaic;
  const options = mosaic.jasna.options;
  assert.equal(mosaic.model, "jasna", row.name + " uses Jasna for mosaic repair");
  assert.equal(mosaic.steps, 35);
  assert.equal(options.steps, 35);
  assert.equal(options.strength, 0.2);
  assert.equal(options.seed, 111);
  assert.equal(options.detectionMode, "mask-repair");
  assert.equal(options.cli["--detection-model"], "rfdetr-v6");
  assert.equal(options.cli["--detection-score-threshold"], ".25");
  assert.equal(saveMosaicSettings(row.id, mosaic), true);
  assert.deepEqual(readMosaicSettings(row.id).jasna.options, options);
  assert.equal(saveMosaicSettings(row.id, mosaic), false);
}
console.log("PASS all three built-ins save the tuned Jasna mosaic repair settings without a duplicate write");

const originalFetch = globalThis.fetch;
const { model: reviewer, apiUrl: llamaUrl } = gameLlamaReviewer;
const ollamaProfile = { apiUrl: "http://127.0.0.1:11434/v1/chat/completions", apiKey: "" };
saveLocalModelProfiles({ "qwen3.5:latest": ollamaProfile });
try {
  globalThis.fetch = async () => Response.json([]);
  await assert.rejects(refreshLlamaCppModels(llamaUrl), /没有返回可用模型/);
  await assert.rejects(refreshLlamaCppModels(ollamaProfile.apiUrl), /不同的本地服务端口/);
  await assert.rejects(refreshLlamaCppModels("https://example.com/v1"), /本机 llama.cpp 地址/);
  assert.deepEqual(loadLocalModelProfiles(), { "qwen3.5:latest": ollamaProfile });
  globalThis.fetch = async (url) => {
    const target = new URL(url, "http://localhost");
    assert.equal(target.searchParams.get("directory"), "");
    assert.equal(target.searchParams.get("apiUrl"), llamaUrl);
    return Response.json([reviewer, "local-gguf", "qwen3.5:latest", reviewer]);
  };
  const discovered = await refreshLlamaCppModels("http://127.0.0.1:17814/v1");
  const llamaProfile = { apiUrl: llamaUrl, apiKey: "", runtime: "llama.cpp" };
  assert.deepEqual(discovered.imported, [reviewer, "local-gguf"]);
  assert.deepEqual(discovered.skipped, ["qwen3.5:latest"]);
  assert.equal(loadLlamaCppUrl(), llamaUrl);
  assert.deepEqual(loadLocalModelProfiles(), { "qwen3.5:latest": ollamaProfile, [reviewer]: llamaProfile, "local-gguf": llamaProfile });
  globalThis.isTauri = true;
  const importedProfiles = loadLocalModelProfiles();
  saveLocalModelProfiles({ ...importedProfiles, [gameLlamaLayoutModel]: llamaProfile });
  let serviceStatus = { running: true, gameImageReviewerReady: true, gameImageLayoutReady: true };
  let serviceChecks = 0;
  window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
    assert.equal(command, "llama_cpp_status");
    assert.equal(args.port, 17814);
    serviceChecks++;
    return serviceStatus;
  } };
  try {
    assert.deepEqual(await availableGameLlamaImageModels(), { review: true, layout: true });
    assert.equal(serviceChecks, 1, "the native status of a shared port is queried once");
    serviceStatus.gameImageReviewerReady = false;
    assert.deepEqual(await availableGameLlamaImageModels(), { review: false, layout: true });
    serviceStatus.running = false;
    assert.deepEqual(await availableGameLlamaImageModels(), { review: false, layout: false });
    serviceStatus = { running: true, gameImageReviewerReady: true, gameImageLayoutReady: true };
    saveLocalModelProfiles(importedProfiles);
    assert.deepEqual(await availableGameLlamaImageModels(), { review: true, layout: false }, "an advertised but unregistered model is not selected");
  } finally {
    saveLocalModelProfiles(importedProfiles);
    delete globalThis.isTauri;
    delete window.__TAURI_INTERNALS__;
  }
  storage.set("llmchat-ollama-url", llamaUrl);
  assert.equal(gameOllamaNative({ ...ollamaProfile, localModel: true, model: "qwen3.5:latest" }), true);
  assert.equal(gameOllamaNative({ apiUrl: llamaUrl, localModel: true, model: reviewer }), false);
  assert.equal(gameOllamaNative({ apiUrl: llamaUrl, localModel: true, model: "local-gguf" }), false);
  storage.delete("llmchat-ollama-url");
  const conflict = { "qwen3.5:latest": ollamaProfile, [reviewer]: { apiUrl: "http://localhost:17815/v1/chat/completions", apiKey: "" } };
  saveLocalModelProfiles(conflict);
  globalThis.fetch = async () => Response.json([reviewer]);
  const blocked = await refreshLlamaCppModels(llamaUrl);
  assert.deepEqual(blocked.imported, []);
  assert.deepEqual(blocked.skipped, [reviewer]);
  assert.deepEqual(loadLocalModelProfiles(), conflict);
  const catalog = { models: [{ id: reviewer, source: "qwen3.5:latest", vision: true },
    { id: "llama-local-future_3a4b", source: "future:4b", vision: false }], skipped: [] };
  saveLocalModelProfiles({ "qwen3.5:latest": ollamaProfile });
  const pending = await refreshLlamaCppModels(llamaUrl, catalog);
  assert.equal(pending.pending, 1, "a new weight file is not advertised while the running server has only the old catalog");
  assert.equal(pending.profiles[reviewer].vision, true);
  const future = catalog.models[1].id;
  const beforeRestart = loadLocalModelProfiles();
  await assert.rejects(refreshLlamaCppModels(llamaUrl, catalog, async () => { throw Error("启动被拒绝"); }), /启动被拒绝/);
  assert.deepEqual(loadLocalModelProfiles(), beforeRestart);
  const calls = [];
  globalThis.fetch = async () => {
    calls.push("list");
    return Response.json(calls.includes("restart") ? [reviewer, future] : [reviewer]);
  };
  const refreshed = await refreshLlamaCppModels(llamaUrl, catalog, async url => {
    assert.equal(url, llamaUrl);
    assert.equal(loadLocalModelProfiles()[future], undefined);
    calls.push("restart");
    return true;
  });
  assert.deepEqual(calls, ["list", "restart", "list"]);
  assert.equal(refreshed.restarted, true);
  assert.equal(refreshed.pending, 0);
  assert.deepEqual(refreshed.imported, [reviewer, future]);
  const noRestart = async () => { throw Error("must not restart"); };
  assert.equal((await refreshLlamaCppModels(llamaUrl, catalog, noRestart)).restarted, false);
  globalThis.fetch = async () => { throw new Error("offline"); };
  const offline = await refreshLlamaCppModels(llamaUrl, catalog, noRestart);
  assert.equal(offline.served, false);
  assert.equal(offline.profiles[catalog.models[1].id].runtime, "llama.cpp");
  assert.equal(labelForModelId(catalog.models[1].id), "future:4b");
  assert.equal(labelForModelId(reviewer), "Qwen 3.5");
  assert.equal(modelProviderLabel(reviewer, offline.profiles[reviewer]), "llama.cpp");
  assert.equal(modelProviderLabel("qwen3.5:latest", ollamaProfile), "Ollama");
  assert.equal(modelProviderLabel("gpt-model", undefined, "OpenAI"), "OpenAI");
} finally { globalThis.fetch = originalFetch; }
console.log("PASS llama.cpp discovery imports aliases, preserves same-name Ollama models and keeps the two transports separate");
