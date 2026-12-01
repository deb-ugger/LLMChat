import { jasnaMaskOptions, defaultJasnaOptions, jasnaCliFields, jasnaFieldValue, jasnaFieldBounds, jasnaVideoModels, validateJasnaDetection, type JasnaOptions } from "./jasna";
import { getJasnaPreprocess, jasnaPreprocessFields, validateJasnaPreprocess } from "./jasnaPreprocess";

export type JasnaPreset = { id: string; name: string; options: JasnaOptions };
export type JasnaPresetStore = { selected: string; presets: JasnaPreset[] };
const key = "llmchat-jasna-presets";
export function readJasnaPresets(): JasnaPresetStore {
  const stored = localStorage.getItem(key);
  return stored ? JSON.parse(stored) as JasnaPresetStore : { selected: "mask-detect", presets: [] };
}
export function writeJasnaPresets(store: JasnaPresetStore) { localStorage.setItem(key, JSON.stringify(store)); }
export function jasnaPresetOptions(store: JasnaPresetStore, id: string): JasnaOptions {
  if (id === "mask-detect" || id === "mask-repair") return jasnaMaskOptions(id);
  const options = id === "default" ? defaultJasnaOptions : store.presets.find(preset => preset.id === id)?.options;
  if (!options) throw new Error("所选预设不存在");
  return structuredClone(options);
}
export function saveJasnaPreset(store: JasnaPresetStore, name: string, options: JasnaOptions, id: string = crypto.randomUUID()): JasnaPresetStore {
  name = name.trim();
  if (!name || name === "Default" || name === "默认") throw new Error("请填写其他预设名称");
  if (["default","mask-detect","mask-repair"].includes(id)) throw new Error("默认预设不能覆盖，请另存为新预设");
  if (store.presets.some(preset => preset.id !== id && preset.name === name)) throw new Error("已存在同名预设");
  const preset = { id, name, options: structuredClone(options) };
  const exists = store.presets.some(item => item.id === id);
  const next = { selected: id, presets: exists ? store.presets.map(item => item.id === id ? preset : item) : [...store.presets, preset] };
  writeJasnaPresets(next); return next;
}

export function jasnaOptionsSignature(options:JasnaOptions) {
  const base={...defaultJasnaOptions,...options,cli:undefined};
  const preprocess=Object.fromEntries(Object.entries(getJasnaPreprocess(options.preprocess)).map(([key,value])=>[key,key==="mode"||key==="context"||key==="smallRegionRetry"||key==="gridRetry"||key==="remosaicFallback"||String(value).trim()===""?value:Number(value)]));
  return JSON.stringify([Object.entries({...base,preprocess}).filter(([,value])=>value!==undefined).sort(([a],[b])=>a.localeCompare(b)),
    jasnaCliFields.map(field=>{const value=jasnaFieldValue(field,options);return [field.flag,(field.type==="integer"||field.type==="number")&&value!==""?Number(value):value];})]);
}
export function isJasnaPresetModified(store: JasnaPresetStore, options: JasnaOptions) {
  return jasnaOptionsSignature(jasnaPresetOptions(store,store.selected))!==jasnaOptionsSignature(options);
}

function presetObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("配置必须是对象");
  return value as Record<string, unknown>;
}
function importedOptions(raw: unknown): JasnaOptions {
  const source = presetObject(raw);
  const allowed = ["steps", "strength", "seed", "model", "secondary", "ltxModel", "ltxSplitThreshold", "fileConflict", "outdatedProgress", "sameAsInput", "decoder", "cli", "operation", "preprocess","detectionMode","queryRefine"];
  for (const key of Object.keys(source)) if (!allowed.includes(key)) throw new Error("未知配置项：" + key);
  const options = { ...structuredClone(defaultJasnaOptions), ...source } as JasnaOptions;
  for (const [key, flag, min, max] of [["steps", "--sd15-steps", 5, 60], ["strength", "--sd15-strength", .1, .7], ["seed", "种子", 0, 4294967295]] as const) {
    const value = options[key];
    if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max || key !== "strength" && !Number.isInteger(value))
      throw new Error(flag + "需为 " + min + "–" + max + " 的" + (key === "strength" ? "数字" : "整数"));
  }
  const enums: Record<string, readonly (string | number)[]> = {
    model: jasnaVideoModels, secondary: jasnaCliFields.find(field => field.flag === "--secondary-restoration")!.choices!,
    fileConflict: ["auto_rename", "overwrite", "skip"], outdatedProgress: ["ask", "start_over", "skip"],
    decoder: ["auto", "vali", "pyav-hw", "pyav-sw"], operation: ["process", "stream", "benchmark"],detectionMode:["off","detect","repair","mask-detect","mask-repair"],
  };
  for (const [key, choices] of Object.entries(enums)) if (!choices.includes(options[key as keyof JasnaOptions] as string)) throw new Error(key + "选项无效");
  if (typeof options.sameAsInput !== "boolean") throw new Error("sameAsInput 需为布尔值");
  if(typeof options.queryRefine!=="boolean")throw new Error("小查询补检需为布尔值");
  const detectionError=validateJasnaDetection(options);if(detectionError)throw new Error(detectionError.message);
  for (const key of ["ltxModel", "ltxSplitThreshold"] as const) if (source[key] !== undefined && typeof source[key] !== "string") throw new Error(key + "需为文本");
  if (source.preprocess !== undefined) {
    const value = presetObject(source.preprocess);
    for (const [key, number] of Object.entries(value)) {
      if (key === "mode" || key === "context") continue;
      if (key === "smallRegionRetry" || key === "gridRetry" || key === "remosaicFallback") {
        if (typeof number !== "boolean") throw new Error(key+"需为布尔值");
        continue;
      }
      const field = Object.prototype.hasOwnProperty.call(jasnaPreprocessFields, key) ? jasnaPreprocessFields[key as keyof typeof jasnaPreprocessFields] : undefined;
      if (!field || !["number", "string"].includes(typeof number) || String(number).trim() === "" || !Number.isInteger(Number(number)) || Number(number) < field.min || Number(number) > field.max)
        throw new Error("预处理参数无效：" + key);
    }
    const error = validateJasnaPreprocess(options.preprocess);
    if (error) throw new Error(error.message);
  }
  options.cli = { ...defaultJasnaOptions.cli };
  if (source.cli !== undefined) {
    const cli = presetObject(source.cli);
    for (const [flag, value] of Object.entries(cli)) {
      const field = jasnaCliFields.find(field => field.flag === flag);
      if (!field) throw new Error("未知 CLI 参数：" + flag);
      if (field.type === "boolean") {
        if (typeof value !== "boolean") throw new Error(field.label + "需为布尔值");
      } else {
        if (typeof value !== "string" && typeof value !== "number") throw new Error(field.label + "格式无效");
        if (field.choices && !field.choices.some(choice => String(choice) === String(value)) && !(flag === "--codec" && value === "source")) throw new Error(field.label + "选项无效");
        if (["integer", "number"].includes(field.type) && !(value === "" && field.default === null)) {
          const number = Number(value);
          if (String(value).trim() === "" || !Number.isFinite(number) || field.type === "integer" && !Number.isInteger(number) || field.min !== undefined && number < field.min || field.max !== undefined && number > field.max)
            throw new Error(field.label + "超出允许范围");
        }
      }
      options.cli[flag] = typeof value === "boolean" ? value : String(value);
    }
    for (const field of jasnaCliFields.filter(field => field.flag in cli && ["integer", "number"].includes(field.type))) {
      if (options.cli[field.flag] === "" && field.default === null) continue;
      const bounds = jasnaFieldBounds(field, options), value = Number(options.cli[field.flag]);
      if (bounds.min !== undefined && value < bounds.min || bounds.max !== undefined && value > bounds.max) throw new Error(field.label + "超出当前配置允许范围");
    }
  }
  return options;
}

export function readJasnaPresetFile(raw: unknown): Pick<JasnaPreset, "name" | "options">[] {
  const file = presetObject(raw);
  if (file.format !== "llmchat-jasna-presets" || file.version !== 1 || !Array.isArray(file.presets) || !file.presets.length)
    throw new Error("请选择 LLMChat Jasna 预设文件（版本 1）");
  return file.presets.map((raw, index) => {
    try {
      const preset = presetObject(raw), name = typeof preset.name === "string" ? preset.name.trim() : "";
      if (!name || name === "Default" || name === "默认") throw new Error("预设名称无效");
      return { name, options: importedOptions(preset.options) };
    } catch (error) { throw new Error("第 " + (index + 1) + " 个预设：" + (error instanceof Error ? error.message : String(error))); }
  });
}

/** Validate the whole file before persisting; importing never switches the active form. */
export function importJasnaPresets(raw: unknown, store: JasnaPresetStore): { store: JasnaPresetStore; added: number; skipped: number } {
  const incoming = readJasnaPresetFile(raw);
  const presets = [...store.presets];
  let skipped = 0;
  for (const item of incoming) {
    const signature = jasnaOptionsSignature(item.options);
    if (presets.some(preset => (preset.name === item.name || preset.name.startsWith(item.name + "（导入 ")) && jasnaOptionsSignature(preset.options) === signature)) { skipped++; continue; }
    let name = item.name, suffix = 2;
    while (presets.some(preset => preset.name === name)) name = item.name + "（导入 " + suffix++ + "）";
    presets.push({ id: crypto.randomUUID(), name, options: item.options });
  }
  const next = { ...store, presets }, added = presets.length - store.presets.length;
  if (added) writeJasnaPresets(next);
  return { store: next, added, skipped };
}
