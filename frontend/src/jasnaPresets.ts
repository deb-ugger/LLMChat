import { defaultJasnaOptions, jasnaCliFields, jasnaFieldValue, type JasnaOptions } from "./jasna";
import { getJasnaPreprocess } from "./jasnaPreprocess";

export type JasnaPreset = { id: string; name: string; options: JasnaOptions };
export type JasnaPresetStore = { selected: string; presets: JasnaPreset[] };
const key = "llmchat-jasna-presets";
export function readJasnaPresets(): JasnaPresetStore {
  const stored = localStorage.getItem(key);
  return stored ? JSON.parse(stored) as JasnaPresetStore : { selected: "default", presets: [] };
}
export function writeJasnaPresets(store: JasnaPresetStore) { localStorage.setItem(key, JSON.stringify(store)); }
export function jasnaPresetOptions(store: JasnaPresetStore, id: string): JasnaOptions {
  const options = id === "default" ? defaultJasnaOptions : store.presets.find(preset => preset.id === id)?.options;
  if (!options) throw new Error("所选预设不存在");
  return structuredClone(options);
}
export function saveJasnaPreset(store: JasnaPresetStore, name: string, options: JasnaOptions, id: string = crypto.randomUUID()): JasnaPresetStore {
  name = name.trim();
  if (!name || name === "Default" || name === "默认") throw new Error("请填写其他预设名称");
  if (id === "default") throw new Error("默认预设不能覆盖，请另存为新预设");
  if (store.presets.some(preset => preset.id !== id && preset.name === name)) throw new Error("已存在同名预设");
  const preset = { id, name, options: structuredClone(options) };
  const exists = store.presets.some(item => item.id === id);
  const next = { selected: id, presets: exists ? store.presets.map(item => item.id === id ? preset : item) : [...store.presets, preset] };
  writeJasnaPresets(next); return next;
}

export function jasnaOptionsSignature(options:JasnaOptions) {
  const base={...defaultJasnaOptions,...options,cli:undefined};
  const preprocess=Object.fromEntries(Object.entries(getJasnaPreprocess(options.preprocess)).map(([key,value])=>[key,key==="mode"||String(value).trim()===""?value:Number(value)]));
  return JSON.stringify([Object.entries({...base,preprocess}).filter(([,value])=>value!==undefined).sort(([a],[b])=>a.localeCompare(b)),
    jasnaCliFields.map(field=>{const value=jasnaFieldValue(field,options);return [field.flag,(field.type==="integer"||field.type==="number")&&value!==""?Number(value):value];})]);
}
export function isJasnaPresetModified(store: JasnaPresetStore, options: JasnaOptions) {
  return jasnaOptionsSignature(jasnaPresetOptions(store,store.selected))!==jasnaOptionsSignature(options);
}
