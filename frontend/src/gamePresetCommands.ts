import { registerAppCommands, type AppArgs } from "./appCommands";
import { gameFlowGroups } from "./gameFlowStages";
import { gameTestScopes, gameTestSource } from "./gameAuxWindows";
import { builtinGameTestConfigurations, gameTestPartLabels, isBuiltinGameTestConfiguration, planGameTestApply,
  readGameTestConfigurations, saveGameTestConfiguration, type GameTestConfiguration, type GameTestConfigurationAccess,
  type GameTestConfigurationPart, type SavedGameTestConfiguration } from "./gameModelPreset";
import { gameReviewSampleRates } from "./gameTextSemantics";
import { OCR_MODE_LABELS } from "./ocr/modes";
import { availableGameLlamaImageModels } from "./gameLlamaReview";
import { isTauri } from "@tauri-apps/api/core";

type Part = GameTestConfigurationPart;
type Apply = (scope: string, row: SavedGameTestConfiguration, parts: Part[]) => Promise<unknown>;
const record = (value: unknown): value is AppArgs => !!value && typeof value === "object" && !Array.isArray(value);
const nonempty = (value: unknown): value is string => typeof value === "string" && !!value.trim();
const sensitive = /^(?:api[_-]?key|authorization|password|secret|token|(?:access|refresh)[_-]?token|proxyPassword|translateEngineKeys)$/i;

function parameters(args: AppArgs, ...allowed: string[]) {
  if (Object.keys(args).some(key => key !== "scope" && !allowed.includes(key))) throw new Error("配置单参数无效，请查询 describe");
}

function validate(value: unknown): asserts value is GameTestConfiguration {
  if (!record(value) || !record(value.text)) throw new Error("缺少文本配置");
  const checkParts = {text:["textScreen","text","dialogue","names","textReview","line"],
    images:["screen","refine","recognize","image","review","layout"]};
  for (const [part, names] of Object.entries(checkParts)) {
    const data = value[part];
    if (part === "images" && data === undefined) continue;
    if (!record(data) || !record(data.options) || !record(data.roles)) throw new Error("配置须包含 options 和 roles");
    for (const [scene, role] of Object.entries(data.roles)) {
      if (!names.includes(scene) || !record(role) || !nonempty(role.prompt) ||
          role.model !== undefined && typeof role.model !== "string" ||
          typeof role.concurrency !== "number" || ![1,2,3,4].includes(role.concurrency))
        throw new Error("角色、模型、提示词或并发设置无效");
    }
    const options = data.options;
    const translation = part === "text" ? options : options.translation;
    if (translation !== undefined && (!record(translation) || !nonempty(translation.source) || !nonempty(translation.target)
      || !["llm","local","engine"].includes(String(translation.kind)) || !Array.isArray(translation.engines)
      || translation.engines.some(engine => !record(engine) || !nonempty(engine.id) || typeof engine.enabled !== "boolean")))
      throw new Error("语言、翻译方式或引擎设置无效");
    if (part === "text" && (typeof options.joinLines !== "boolean" || options.reviewSamplePercent !== undefined &&
      !gameReviewSampleRates.includes(options.reviewSamplePercent as number))) throw new Error("换行或抽检比例无效");
    if (part === "images" && (!nonempty(options.mode) || !Object.hasOwn(OCR_MODE_LABELS,options.mode) || !Number.isInteger(options.concurrency) ||
        Number(options.concurrency) < 1 || Number(options.concurrency) > 8 ||
        options.mosaic !== undefined && !record(options.mosaic))) throw new Error("图片识别或去码参数无效");
  }
}

function resolveSource(args: AppArgs) {
  const scopes = gameTestScopes();
  if (!scopes.length) throw new Error("请先打开游戏工程");
  const scope = args.scope === undefined && scopes.length === 1 ? scopes[0] : args.scope;
  if (typeof scope !== "string" || !scopes.includes(scope)) throw new Error("请从 status 选择已打开工程的 scope");
  return gameTestSource(scope);
}

async function builtins(source: GameTestConfigurationAccess) {
  const current = source.capture();
  const llama = isTauri() && current.images ? await availableGameLlamaImageModels() : undefined;
  return builtinGameTestConfigurations(current,source.models,llama);
}

async function lookup(source: GameTestConfigurationAccess, id: unknown) {
  if (!nonempty(id)) throw new Error("请指定配置单 id");
  const rows = isBuiltinGameTestConfiguration(id) ? await builtins(source) : readGameTestConfigurations(source.scope);
  const row = rows.find(item => item.id === id);
  if (!row) throw new Error("此工程中找不到指定配置单");
  return row;
}

export function registerPresetCommands(apply: Apply) {
  const applyPlan = async (args: AppArgs, execute: boolean) => {
    parameters(args,"id","part","parts","allowPartial");
    const source = resolveSource(args);
    const {scope} = source;
    const row = await lookup(source,args.id);
    const requested = args.parts !== undefined ? args.parts : args.part === undefined ? planGameTestApply(row.value,{}).allowed : [args.part];
    if (args.parts !== undefined && args.part !== undefined || !Array.isArray(requested) || !requested.length ||
      requested.some(part => typeof part !== "string" || !Object.hasOwn(gameTestPartLabels,part)) ||
      new Set(requested).size !== requested.length) throw new Error("应用范围无效，请指定 part 或不重复的 parts 数组");
    if (args.allowPartial !== undefined && typeof args.allowPartial !== "boolean") throw new Error("allowPartial 须为布尔值");
    const current = gameTestSource(scope);
    const blockedParts = current.blockedParts?.() ?? {};
    const plans = requested.map(part => planGameTestApply(row.value,blockedParts,part));
    const allowed = plans.flatMap(plan => plan.allowed), blocked = plans.flatMap(plan => plan.blocked);
    if (!execute) return {scope,id:row.id,allowed,blocked};
    if (!allowed.length || blocked.length && !args.allowPartial)
      throw new Error(blocked.map(item => gameTestPartLabels[item.part] + "：" + item.reason).join("；"));
    const replacements = await apply(scope,row,allowed);
    return {scope,id:row.id,applied:allowed,blocked,replacements};
  };
  return registerAppCommands("presets", {
    status: () => ({scopes:gameTestScopes()}),
    describe: () => ({
      scope:"使用 status 返回的工程标识。只打开一个工程时可省略。",
      list:"列出内置及自定义配置单",read:"传 id 读取配置单，省略时读取工程当前配置",
      save:"name 必填。value 为完整配置，省略时捕获当前配置。传 id 覆盖本工程已有自定义配置，否则新建。",
      "check-apply":"传 id 预检可应用与受阻部分，不写入工程",
      apply:"传 id，默认应用整份。可指定 part 或 parts。存在受阻部分时须显式指定 allowPartial=true 才应用其余部分。",
      parts:gameTestPartLabels,flowGroups:gameFlowGroups,reviewSamplePercent:gameReviewSampleRates,
    }),
    list: async args => {
      parameters(args);
      const source = resolveSource(args);
      const rows = [...await builtins(source), ...readGameTestConfigurations(source.scope).filter(row=>!isBuiltinGameTestConfiguration(row.id))];
      return {scope:source.scope,items:rows.map(row=>({id:row.id,name:row.name,builtin:isBuiltinGameTestConfiguration(row.id),
        parts:planGameTestApply(row.value,{}).allowed}))};
    },
    read: async args => {
      parameters(args,"id");
      const source = resolveSource(args);
      const row = args.id === undefined ? {value:source.capture()} : await lookup(source,args.id);
      return JSON.parse(JSON.stringify({scope:source.scope,...row},(key,item)=>sensitive.test(key)?undefined:item));
    },
    save: args => {
      parameters(args,"id","name","value");
      const source = resolveSource(args);
      const {scope}=source;
      if (!nonempty(args.name)) throw new Error("请填写配置单名称");
      const id = args.id === undefined ? crypto.randomUUID() : args.id;
      if (!nonempty(id) || args.id !== undefined && !readGameTestConfigurations(scope).some(item=>item.id===id && !isBuiltinGameTestConfiguration(id)))
        throw new Error("只能覆盖本工程已有的自定义配置单");
      const value = args.value === undefined ? source.capture() : args.value;
      validate(value);
      JSON.stringify(value,(key,item)=>{ if(sensitive.test(key)) throw new Error("配置单不能包含凭证"); return item; });
      const name=args.name.trim();
      saveGameTestConfiguration(scope,{id,name,value});
      return {scope,id,name};
    },
    "check-apply": args=>applyPlan(args,false),
    apply: args=>applyPlan(args,true),
  });
}
