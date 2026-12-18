import { defaultMosaicSettings } from "./gameMosaic";
import { jasnaMaskOptions } from "./jasna";
import { api, type OcrMode, type TranslateProvider } from "./api";
import { labelForModelId, loadLocalModelProfiles, saveLocalModelProfiles } from "./modelPresets";
import { modelConcurrency, saveModelConcurrency } from "./gameModelPerformance";
import { defaultGameImageReview, defaultGameImageTranslation, defaultGameImageVision, gameDefaultOcrModel, gameDefaultTextModel,
  gameJapaneseTextDefaults, gameTranslationDefaultConcurrency, gameVisionDefaultConcurrency } from "./gameModelDefaults";
import { gameJapanesePromptId, type GamePromptScene, type GamePromptSelection } from "./gamePrompts";
import type { GameTextOptions } from "./gameTextProject";
import { loadUnityEngines, normalizeUnityEngines, UNITY_ENGINE_CHOICES_KEY, type UnityEngineChoice } from "./unityEnginePool";
import type { UnityLineMode } from "./unityLineLayout";
import { GAME_IMAGE_SCREENING_LANES } from "./gameImageScreening";
import type { GameOcrInputBudget } from "./gameImageRecognitionInput";
import { gameLlamaLayoutModel, gameLlamaReviewer, isLlamaCppProfile, type GameLlamaImageModels } from "./gameLlamaReview";
import { defaultGameLlamaParameters, loadGameLlamaParameters, saveGameLlamaParameters, type GameLlamaParameters } from "./gameLlamaParameters";

const defaultReviewModel = "qwen3.5:latest";
const imageLayoutModel = "qwen3.5:4b";
const qwen4Aligned = /^qwen4-35b-a3b-gsq-rco-q2[-_]k[-_]xl(?:-00001-of-\d{5})?(?:\.gguf)?$/i;
const qwen4Uncensored = /^qwen4-35b-a3b-gsq-rco-iq2[-_]s-abliterated(?:-00001-of-\d{5})?(?:\.gguf)?$/i;
const qwen4MosaicAssist = /^qwen4-35b-a3b-(?:open)?uncensored-q4[-_]k[-_]m(?:\.gguf)?$/i;

export type GameTestRole = { model?: string; prompt: string; concurrency: number; llamaParameters?: GameLlamaParameters };
export type GameTestRoles = Partial<Record<GamePromptScene, GameTestRole>>;
export type GameTestPart<T> = { options: T; roles: GameTestRoles };
export type GameTestTextOptions = Omit<GameTextOptions, "model" | "screeningModel" | "dialogueModel" | "nameModel" | "reviewModel"> & {
  engines: UnityEngineChoice[]; lineMode?: UnityLineMode;
};
export type GameTestImageOptions = {
  mosaic?: import("./gameMosaic").MosaicSettings;
  redrawProfile?: import("./gameImagePlacement").GameImageRedrawProfileId;
  mode: OcrMode; concurrency: number; confidence?: number; strategy?: "staged" | "full"; imageOcrBudget?: GameOcrInputBudget;
  refine?: { method: "local" | "llm" | "off"; mode: Exclude<OcrMode, "manga" | "native">; concurrency: number; confidence: number };
  translation?: Pick<GameTextOptions, "source" | "target" | "onlySourceLanguage" | "skipTargetLanguage" | "kind"> & {
    provider: TranslateProvider; engines: UnityEngineChoice[];
  };
};
export type GameTestConfiguration = { text: GameTestPart<GameTestTextOptions>; images?: GameTestPart<GameTestImageOptions>; detectedSource?: string };
export type GameTestConfigurationPart = "text" | "images" | "mosaic";
export const gameTestPartLabels: Record<GameTestConfigurationPart, string> = {
  text: "文本翻译", images: "图片翻译", mosaic: "图片去码",
};
export type GameTestApplyPlan = {
  allowed: GameTestConfigurationPart[];
  blocked: { part: GameTestConfigurationPart; reason: string }[];
};
export type GameTestConfigurationAccess = {
  scope: string; models: string[]; capture: () => GameTestConfiguration;
  blockedParts?: () => Partial<Record<GameTestConfigurationPart, string>>;
  apply: (value: GameTestConfiguration, part?: GameTestConfigurationPart, parts?: GameTestConfigurationPart[]) => Promise<void>;
};
export function planGameTestApply(value: GameTestConfiguration, blocked: Partial<Record<GameTestConfigurationPart, string>>,
  part?: GameTestConfigurationPart): GameTestApplyPlan {
  const requested: GameTestConfigurationPart[] = part ? [part] : ["text",
    ...(value.images ? ["images" as const] : []), ...(value.images?.options.mosaic ? ["mosaic" as const] : [])];
  const plan: GameTestApplyPlan = { allowed: [], blocked: [] };
  for (const key of requested) {
    const present = key === "text" || key === "images" && !!value.images || key === "mosaic" && !!value.images?.options.mosaic;
    const reason = !present ? "配置单中没有这部分配置" : blocked[key];
    if (reason) plan.blocked.push({ part: key, reason });
    else plan.allowed.push(key);
  }
  return plan;
}
export type SavedGameTestConfiguration = { id: string; name: string; value: GameTestConfiguration };
export const DEFAULT_GAME_TEST_CONFIGURATION_ID = "builtin:default";
export const JAPANESE_GAME_TEST_CONFIGURATION_ID = "builtin:japanese";
export const JAPANESE_R18_GAME_TEST_CONFIGURATION_ID = "builtin:japanese-r18";
export function isBuiltinGameTestConfiguration(id: string) {
  return id === DEFAULT_GAME_TEST_CONFIGURATION_ID || id === JAPANESE_GAME_TEST_CONFIGURATION_ID ||
    id === JAPANESE_R18_GAME_TEST_CONFIGURATION_ID;
}

const configurationsPrefix = "llmchat-game-test-configurations:";
const configurationsKey = (scope: string) => configurationsPrefix + scope.replaceAll("\\", "/").toLowerCase();
export function readGameTestConfigurations(scope: string): SavedGameTestConfiguration[] {
  try {
    const value = JSON.parse(localStorage.getItem(configurationsKey(scope)) || "[]");
    return Array.isArray(value) ? value.filter(row => row?.id && row.name && row.value?.text?.options && row.value.text.roles) : [];
  } catch { return []; }
}
export function saveGameTestConfigurations(scope: string, rows: SavedGameTestConfiguration[]) {
  localStorage.setItem(configurationsKey(scope), JSON.stringify(rows));
}

export function saveGameTestConfiguration(scope: string, row: SavedGameTestConfiguration) {
  if (!row.id || isBuiltinGameTestConfiguration(row.id)) throw new Error("内置配置单不能覆盖，请另存为自定义配置单");
  const name = row.name.trim();
  if (!name || name.length > 80) throw new Error("配置单名称须为 1 至 80 个字符");
  const rows = readGameTestConfigurations(scope);
  if (rows.some(saved => saved.id !== row.id && saved.name === name)) throw new Error("已存在同名配置单");
  const index = rows.findIndex(saved => saved.id === row.id);
  rows[index < 0 ? rows.length : index] = { ...row, name };
  saveGameTestConfigurations(scope, rows);
  return rows;
}

const gameEngineChoicesKey = (scope: string) => UNITY_ENGINE_CHOICES_KEY + ":" + scope;
export function loadGameWorkflowEngines(scope: string) {
  const saved = localStorage.getItem(gameEngineChoicesKey(scope));
  if (saved === null) return loadUnityEngines();
  try { return normalizeUnityEngines(JSON.parse(saved)); } catch { return loadUnityEngines(); }
}
export function saveGameWorkflowEngines(scope: string, engines: UnityEngineChoice[]) {
  localStorage.setItem(gameEngineChoicesKey(scope), JSON.stringify(engines));
}

export function captureGameTestRoles(models: Partial<Record<GamePromptScene, string | undefined>>, prompts: { scope: string; selection: GamePromptSelection }, effectiveModels = models) {
  const roles: GameTestRoles = {};
  const profiles = loadLocalModelProfiles();
  for (const scene of Object.keys(models) as GamePromptScene[]) {
    const model = effectiveModels[scene] || "";
    roles[scene] = { model: models[scene], prompt: prompts.selection[scene] || "builtin:" + scene,
      concurrency: modelConcurrency(prompts.scope, scene, model),
      ...(model && isLlamaCppProfile(model, profiles[model]) ? { llamaParameters: loadGameLlamaParameters(prompts.scope, scene, model) } : {}) };
  }
  return roles;
}

export function applyGameTestRoles(roles: GameTestRoles, prompts: { scope: string; select: (scene: GamePromptScene, id: string) => void }, effectiveModels: Partial<Record<GamePromptScene, string>> = {}) {
  const profiles = loadLocalModelProfiles();
  for (const scene of Object.keys(roles) as GamePromptScene[]) {
    const role = roles[scene];
    if (!role) continue;
    prompts.select(scene, role.prompt);
    const model = effectiveModels[scene] ?? role.model;
    if (model) saveModelConcurrency(prompts.scope, scene, model, role.concurrency);
    if (model && role.llamaParameters !== undefined && isLlamaCppProfile(model, profiles[model]))
      saveGameLlamaParameters(prompts.scope, scene, model, role.llamaParameters);
  }
}

const gameOllamaEndpoint = () => localStorage.getItem("llmchat-ollama-url") || "http://127.0.0.1:11434/v1/chat/completions";
export function listGameTestOllamaModels() {
  return api.listOllamaModels(localStorage.getItem("llmchat-ollama-directory") || "", gameOllamaEndpoint());
}

export async function prepareGameTestModels(value: GameTestConfiguration, available: string[], part?: GameTestConfigurationPart) {
  const text = part === undefined || part === "text" ? value.text : undefined;
  const images = part === undefined || part === "images" ? value.images : undefined;
  const roles: (GameTestRole | undefined)[] = [];
  if (text) {
    roles.push(text.roles.textScreen);
    if (text.options.kind !== "engine") roles.push(text.roles.text, text.roles.dialogue, text.roles.names);
    if (text.options.kind !== "engine" && (text.options.semanticReview !== false || text.options.sceneAware !== false)) roles.push(text.roles.textReview);
    if (text.options.joinLines && text.options.wrapMode !== "natural" && text.options.lineMode === "model") roles.push(text.roles.line);
  }
  if (images) {
    roles.push(images.roles.screen, images.roles.recognize, images.roles.layout);
    if (images.options.refine?.method === "llm") roles.push(images.roles.refine);
    const modelTranslation = (images.options.translation?.kind ?? value.text.options.kind) !== "engine";
    if (modelTranslation) roles.push(images.roles.image);
    if (modelTranslation || images.options.translation) roles.push(images.roles.review);
  }
  const mosaic = part === undefined || part === "mosaic" ? value.images?.options.mosaic : undefined;
  if (mosaic && mosaic.refine !== false) {
    for (const model of [mosaic.refineModel, mosaic.refineGuardModel])
      if (model) roles.push({ model, prompt: "", concurrency: mosaic.refineConcurrency ?? 1 });
  }
  const profiles = loadLocalModelProfiles();
  const missing = [...new Set(roles.flatMap(role => role?.model && !available.includes(role.model) && !profiles[role.model]?.apiUrl?.trim() ? [role.model] : []))];
  if (!missing.length) return;
  const installed = await listGameTestOllamaModels();
  const unavailable = missing.filter(model => !installed.includes(model));
  if (unavailable.length) throw new Error(`模型未安装或未配置：${unavailable.join("、")}`);
  const latest = loadLocalModelProfiles();
  for (const model of missing) if (!latest[model]?.apiUrl?.trim()) latest[model] = { apiUrl: gameOllamaEndpoint(), apiKey: "" };
  saveLocalModelProfiles(latest);
  if (missing.some(model => !loadLocalModelProfiles()[model]?.apiUrl)) throw new Error("Ollama 模型配置保存失败");
}

export function recommendedGameModels(available: readonly string[] = []) {
  const configured = Object.entries(loadLocalModelProfiles()).filter(([, profile]) => profile.apiUrl?.trim()).map(([model]) => model);
  const models = [...configured, ...available];
  const text = defaultGameImageTranslation(models);
  const review = defaultGameImageReview(models);
  const vision = defaultGameImageVision(models);
  const layout = !models.length || models.includes(imageLayoutModel) ? imageLayoutModel : review;
  return { text, dialogue: text, names: review, review, vision, layout };
}

export function gameTextProjectOptions(saved: Partial<GameTextOptions>, detectedSource: string, available: readonly string[]): GameTextOptions {
  const models = recommendedGameModels(available);
  const fresh = Object.keys(saved).length === 0;
  return {
    kind: "llm", source: "auto", target: "zh-CN", joinLines: true, skipTargetLanguage: true, onlySourceLanguage: true, includeContext: true,
    model: models.text ?? "", reviewModel: models.review,
    ...(fresh && { nameModel: models.names, ...gameJapaneseTextDefaults("auto", "zh-CN", detectedSource) }),
    ...saved,
  };
}

export function fallbackGameTestReviewModel(available?: readonly string[]) {
  return recommendedGameModels(available).review ?? defaultReviewModel;
}

export function fallbackGameTestLayoutModel(available?: readonly string[]) {
  return recommendedGameModels(available).layout ?? defaultReviewModel;
}

export function defaultGameTestConfiguration(current: GameTestConfiguration, available?: readonly string[], llamaImages?: GameLlamaImageModels,
  r18 = false): GameTestConfiguration {
  const value = structuredClone(current);
  const models = recommendedGameModels(available);
  const profiles = loadLocalModelProfiles();
  const localModels = Object.keys(profiles).filter(model => profiles[model].apiUrl?.trim() && isLlamaCppProfile(model, profiles[model]));
  const preferred = r18 ? qwen4Uncensored : qwen4Aligned;
  const qwen4Vision = localModels.find(model => profiles[model].vision && preferred.test(labelForModelId(model)));
  const qwen4 = qwen4Vision ?? localModels.find(model => preferred.test(labelForModelId(model)));
  const normal = qwen4 ?? models.text ?? gameDefaultTextModel.id;
  const review = qwen4 ?? models.review ?? defaultReviewModel;
  const vision = qwen4Vision ?? models.vision ?? gameDefaultOcrModel.id;
  const translationConcurrency = gameTranslationDefaultConcurrency(normal);
  const setRole = (roles: GameTestRoles, scene: GamePromptScene, model?: string, concurrency = 1) => {
    const role: GameTestRole = { model, concurrency, prompt: "builtin:" + scene };
    if (model && model === qwen4) {
      const limited = r18 && (scene === "dialogue" || scene === "textReview");
      role.llamaParameters = limited ? { reasoning_budget_tokens: 64 } : { reasoning_effort: "none" };
    } else if (model && (model === gameLlamaLayoutModel || model === gameLlamaReviewer.model || isLlamaCppProfile(model, profiles[model]))) {
      role.llamaParameters = defaultGameLlamaParameters(scene, model);
    }
    roles[scene] = role;
  };
  const text = value.text;
  Object.assign(text.options, gameJapaneseTextDefaults(text.options.source, text.options.target, value.detectedSource));
  text.options.kind = "llm";
  text.options.includeContext = true;
  text.options.semanticReview = true;
  text.options.reviewSamplePercent = 20;
  text.options.sceneAware = true;
  text.options.wrapMode = "natural";
  text.options.joinLines = true;
  text.options.lineMode = "local";
  delete text.options.lineModel;
  setRole(text.roles, "textScreen"); setRole(text.roles, "line", qwen4);
  for (const scene of ["text", "dialogue"] as const)
    setRole(text.roles, scene, normal, translationConcurrency);
  setRole(text.roles, "names", review);
  setRole(text.roles, "textReview", review);
  const images = value.images;
  if (!images) return value;
  const mosaicAssist = r18 ? localModels.find(model => profiles[model].vision && qwen4MosaicAssist.test(labelForModelId(model))) : undefined;
  const jasnaOptions = { ...jasnaMaskOptions("mask-repair"), strength: 0.2 };
  images.options.mosaic = { ...structuredClone(defaultMosaicSettings), ...images.options.mosaic,
    model: "jasna", steps: jasnaOptions.steps, jasna: { options: jasnaOptions, config: images.options.mosaic?.jasna?.config },
    scope: "all", refine: !qwen4Vision && !mosaicAssist, refineConcurrency: 1,
    ...(mosaicAssist && { refineModel: mosaicAssist, refineGuardModel: mosaicAssist, refineScope: "selected" }),
    screening: { ...defaultMosaicSettings.screening, ...images.options.mosaic?.screening, localZoom: true } };
  images.options.redrawProfile = "auto";
  const imageLanguage = images.options.translation ?? text.options;
  const hasScreeningStep = images.options.strategy !== undefined;
  const imageScreenModel = hasScreeningStep ? qwen4Vision : undefined;
  images.options.mode = hasScreeningStep ? (imageLanguage.source === "ja" || imageLanguage.source === "auto" ? "manga" : "precise") : "fast";
  images.options.imageOcrBudget = hasScreeningStep ? "adaptive" : "original";
  images.options.concurrency = GAME_IMAGE_SCREENING_LANES;
  if (hasScreeningStep) {
    images.options.strategy = "full";
    images.options.confidence = 50;
    images.options.concurrency = imageScreenModel ? 1 : 2;
  }
  if (hasScreeningStep || images.options.refine) images.options.refine = { method: imageScreenModel ? "llm" : "local", mode: "precise",
    concurrency: imageScreenModel ? 1 : 2, confidence: 50 };
  if (images.options.translation) Object.assign(images.options.translation, { kind: "llm", provider: "llm" });
  setRole(images.roles, "screen", imageScreenModel); setRole(images.roles, "refine", imageScreenModel);
  setRole(images.roles, "layout", qwen4 ?? (llamaImages?.layout ? gameLlamaLayoutModel : models.layout ?? defaultReviewModel));
  setRole(images.roles, "recognize", hasScreeningStep ? vision : undefined, hasScreeningStep ? gameVisionDefaultConcurrency(vision) : 1);
  setRole(images.roles, "image", normal, translationConcurrency);
  setRole(images.roles, "review", qwen4 ?? (llamaImages?.review ? gameLlamaReviewer.model : review));
  return value;
}

export function japaneseGameTestConfiguration(current: GameTestConfiguration, r18 = false, available?: readonly string[], llamaImages?: GameLlamaImageModels): GameTestConfiguration {
  const value = defaultGameTestConfiguration(current, available, llamaImages, r18);
  const language = { source: "ja", target: "zh-CN" };
  Object.assign(value.text.options, language, gameJapaneseTextDefaults(language.source, language.target));
  if (value.images?.options.translation) Object.assign(value.images.options.translation, language, { onlySourceLanguage: true, skipTargetLanguage: true });
  if (value.images?.options.strategy) value.images.options.mode = "manga";
  value.detectedSource = "ja";
  for (const part of [value.text, value.images]) if (part) {
    for (const [scene, role] of Object.entries(part.roles) as [GamePromptScene, GameTestRole][]) role.prompt = gameJapanesePromptId(scene, r18);
  }
  return value;
}

function refreshSavedConfigurationsOnce(revision: string, update: (value: GameTestConfiguration) => GameTestConfiguration) {
  if (localStorage.getItem(revision) !== null) return;
  const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index));
  let refreshed = 0;
  for (const key of keys) {
    if (!key?.startsWith(configurationsPrefix)) continue;
    let rows: SavedGameTestConfiguration[];
    try { rows = JSON.parse(localStorage.getItem(key) || "[]"); }
    catch { continue; }
    if (!Array.isArray(rows)) continue;
    let changed = false;
    const next = rows.map(row => {
      if (!row?.id || !row.name || !row.value?.text?.options || !row.value.text.roles) return row;
      const value = update(row.value);
      if (value === row.value) return row;
      changed = true;
      refreshed++;
      return { ...row, value };
    });
    if (changed) localStorage.setItem(key, JSON.stringify(next));
  }
  localStorage.setItem(revision, String(refreshed));
}

function refreshSavedImageLayoutConfigurations() {
  refreshSavedConfigurationsOnce("llmchat-game-test-config-image-layout-v1", value => {
    const images = value.images;
    if (!images?.roles || images.roles.layout) return value;
    return { ...value, images: { ...images, roles: { ...images.roles,
      layout: { model: imageLayoutModel, concurrency: 1, prompt: "builtin:layout" },
    } } };
  });
}

function refreshSavedAdaptiveConfigurations() {
  if (localStorage.getItem("llmchat-game-test-config-adaptive-redraw-v1") !== null) return;
  const profiles = loadLocalModelProfiles();
  const addLlamaDefaults = (roles: GameTestRoles) => {
    let updated = roles;
    for (const scene of Object.keys(roles) as GamePromptScene[]) {
      const role = roles[scene];
      if (!role?.model || role.llamaParameters !== undefined) continue;
      const model = role.model;
      if (model !== gameLlamaLayoutModel && model !== gameLlamaReviewer.model && !isLlamaCppProfile(model, profiles[model])) continue;
      const llamaParameters = defaultGameLlamaParameters(scene, model);
      if (Object.keys(llamaParameters).length)
        updated = { ...updated, [scene]: { ...role, llamaParameters } };
    }
    return updated;
  };
  refreshSavedConfigurationsOnce("llmchat-game-test-config-adaptive-redraw-v1", value => {
    const textRoles = addLlamaDefaults(value.text.roles);
    let updated = textRoles === value.text.roles ? value : { ...value, text: { ...value.text, roles: textRoles } };
    const images = value.images;
    if (!images?.options || !images.roles) return updated;
    const imageRoles = addLlamaDefaults(images.roles);
    const redraw = images.options.redrawProfile;
    const imageOptions = redraw === undefined || redraw === "2511"
      ? { ...images.options, redrawProfile: "auto" as const } : images.options;
    if (imageOptions !== images.options || imageRoles !== images.roles)
      updated = { ...updated, images: { ...images, options: imageOptions, roles: imageRoles } };
    return updated;
  });
}

function refreshSavedMosaicQualityConfigurations() {
  const revision = "llmchat-game-test-config-mosaic-quality-v1";
  if (localStorage.getItem(revision) !== null) return;
  const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index));
  for (const key of keys) {
    const workflow = key?.startsWith("llmchat-mosaic-settings:");
    if (!key || !workflow && !key.startsWith(configurationsPrefix)) continue;
    let saved: unknown;
    try { saved = JSON.parse(localStorage.getItem(key) || "null"); }
    catch { continue; }
    if (workflow) {
      if (!saved || typeof saved !== "object" || Array.isArray(saved)) continue;
      const settings = saved as Partial<import("./gameMosaic").MosaicSettings>;
      if (settings.screening?.localZoom === true) continue;
      localStorage.setItem(key, JSON.stringify({ ...settings, screening: { ...settings.screening, localZoom: true } }));
    } else {
      if (!Array.isArray(saved)) continue;
      let changed = false;
      const next = (saved as SavedGameTestConfiguration[]).map(row => {
        const images = row?.value?.images;
        const mosaic = images?.options?.mosaic;
        if (!images || !mosaic || mosaic.screening?.localZoom === true) return row;
        changed = true;
        return { ...row, value: { ...row.value, images: { ...images, options: { ...images.options,
          mosaic: { ...mosaic, screening: { ...mosaic.screening, localZoom: true } },
        } } } };
      });
      if (changed) localStorage.setItem(key, JSON.stringify(next));
    }
  }
  localStorage.setItem(revision, "1");
}

export function refreshSavedGameTestConfigurations() {
  refreshSavedMosaicQualityConfigurations();
  refreshSavedImageLayoutConfigurations();
  refreshSavedAdaptiveConfigurations();
  const revision = "llmchat-game-test-config-semantics-v1";
  if (localStorage.getItem(revision) !== null) return;
  const updateCustomPrompts = localStorage.getItem("llmchat-game-test-config-japanese-prompts-v2") === null;
  const keys = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index));
  let refreshed = 0;
  for (const key of keys) {
    if (!key?.startsWith(configurationsPrefix)) continue;
    let rows: SavedGameTestConfiguration[];
    try { rows = JSON.parse(localStorage.getItem(key) || "[]"); }
    catch { continue; }
    if (!Array.isArray(rows)) continue;
    const next = rows.map(row => {
      if (!row?.id || !row.name || !row.value?.text?.options || !row.value.text.roles) return row;
      if (row.id === DEFAULT_GAME_TEST_CONFIGURATION_ID) { refreshed++; return { ...row, value: defaultGameTestConfiguration(row.value) }; }
      if (row.id === JAPANESE_GAME_TEST_CONFIGURATION_ID || row.id === JAPANESE_R18_GAME_TEST_CONFIGURATION_ID) {
        refreshed++; return { ...row, value: japaneseGameTestConfiguration(row.value, row.id === JAPANESE_R18_GAME_TEST_CONFIGURATION_ID) };
      }
      if (!updateCustomPrompts) return row;
      const r18 = /r18/i.test(row.name) || [row.value.text, row.value.images].some(part => Object.values(part?.roles || {}).some(role => role?.prompt?.startsWith("builtin:ja-zh-cn-r18:")));
      const fallback = japaneseGameTestConfiguration(row.value, r18);
      const value = structuredClone(row.value);
      let changed = false;
      for (const partName of ["text", "images"] as const) {
        const part = value[partName], defaults = fallback[partName];
        const language = partName === "text" ? value.text.options : value.images?.options.translation || value.text.options;
        if (!part || !defaults || language?.source !== "ja" || language.target !== "zh-CN") continue;
        for (const [scene, defaultRole] of Object.entries(defaults.roles) as [GamePromptScene, GameTestRole][]) {
          const role = part.roles[scene];
          if (!role) { part.roles[scene] = { ...defaultRole }; changed = true; continue; }
          if (role.prompt !== "builtin:" + scene && !role.prompt?.startsWith("builtin:ja-zh-cn")) continue;
          const prompt = gameJapanesePromptId(scene, r18);
          if (role.prompt !== prompt) { role.prompt = prompt; changed = true; }
        }
      }
      if (changed) { refreshed++; return { ...row, value }; }
      return row;
    });
    localStorage.setItem(key, JSON.stringify(next));
  }
  localStorage.setItem(revision, String(refreshed));
}

export function builtinGameTestConfigurations(current: GameTestConfiguration, available?: readonly string[], llamaImages?: GameLlamaImageModels): SavedGameTestConfiguration[] {
  const value = defaultGameTestConfiguration(current, available, llamaImages);
  return [
    { id: DEFAULT_GAME_TEST_CONFIGURATION_ID, name: "默认配置", value },
    { id: JAPANESE_GAME_TEST_CONFIGURATION_ID, name: "日语配置", value: japaneseGameTestConfiguration(current, false, available, llamaImages) },
    { id: JAPANESE_R18_GAME_TEST_CONFIGURATION_ID, name: "日语 R18 配置", value: japaneseGameTestConfiguration(current, true, available, llamaImages) },
  ];
}
