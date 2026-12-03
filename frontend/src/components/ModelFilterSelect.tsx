import { getLayoutRect, getLayoutViewport } from "../viewportLayout";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { currentEffectivePresets, labelForModelId, loadLocalModelProfiles, vendorOfModel } from "../modelPresets";
import { SearchableSelect } from "./SearchableSelect";
import { modelProviderLabel } from "../gameLlamaReview";
export type ModelFilter = { excluded: string[]; local: boolean; online: boolean };
export const defaultModelFilter: ModelFilter = { excluded: [], local: true, online: true };
export function readModelFilter(key: string): ModelFilter {
  try {
    const value = JSON.parse(localStorage.getItem("llmchat-game-model-filter:" + key) || "null");
    if (value && Array.isArray(value.excluded) && value.excluded.every((item: unknown) => typeof item === "string") &&
        typeof value.local === "boolean" && typeof value.online === "boolean") return value;
  } catch { /* Use the default filter. */ }
  return defaultModelFilter;
}
export function saveModelFilter(key: string, filter: ModelFilter) {
  localStorage.setItem("llmchat-game-model-filter:" + key, JSON.stringify(filter));
}
export function usePersistedModelFilter(key: string) {
  const [filter, setFilterState] = useState<ModelFilter>(() => readModelFilter(key));
  const setFilter = (next: ModelFilter) => {
    setFilterState(next);
    saveModelFilter(key, next);
  };
  return [filter, setFilter] as const;
}

export function ModelFilterSelect({label,value,models,disabled,onChange,optionalValue,filter,setFilter}:{label:string;value:string;models:string[];disabled:boolean;onChange:(value:string)=>void;optionalValue?:string;filter:ModelFilter;setFilter:(filter:ModelFilter)=>void}){
  const id=useId(),menu=useRef<HTMLDivElement>(null),trigger=useRef<HTMLButtonElement>(null),[open,setOpen]=useState(false);
  const rows=useMemo(()=>{const profiles=loadLocalModelProfiles(),presets=currentEffectivePresets();return [...new Set(models)].map(model=>{const vendor=vendorOfModel(model,presets),profile=profiles[model];return {model,local:!vendor&&!!profile,vendor:modelProviderLabel(model,profile,vendor)};});},[models]);
  const vendors=[...new Set(rows.map(row=>row.vendor))].sort((a,b)=>a.localeCompare(b,"zh-CN"));
  const filtered=rows.filter(row=>!filter.excluded.includes(row.vendor)&&(row.local?filter.local:filter.online));
  const close=()=>{menu.current?.hidePopover();setOpen(false);};
  useEffect(()=>{if(!open)return;const hide=(event:PointerEvent)=>{if(!menu.current?.contains(event.target as Node)&&!trigger.current?.contains(event.target as Node))close();};const scroll=(event:Event)=>{if(event.target!==menu.current)close();};const key=(event:KeyboardEvent)=>{if(event.key==="Escape")close();};document.addEventListener("pointerdown",hide);document.addEventListener("keydown",key);window.addEventListener("resize",close);window.addEventListener("scroll",scroll,true);return()=>{document.removeEventListener("pointerdown",hide);document.removeEventListener("keydown",key);window.removeEventListener("resize",close);window.removeEventListener("scroll",scroll,true);};},[open]);
  const toggle = () => {
    if (open) { close(); return; }
    const viewport = getLayoutViewport();
    const box = getLayoutRect(trigger.current!.getBoundingClientRect(), viewport.scale);
    const width = Math.min(280, viewport.width - 24);
    const below = viewport.height - box.bottom - 20;
    const above = box.top - 20;
    const upwards = below < 300 && above > below;
    const px = (value: number) => value + "px";
    Object.assign(menu.current!.style, {
      left: px(Math.max(12, Math.min(box.left, viewport.width - width - 12))),
      top: upwards ? "auto" : px(box.bottom + 6),
      bottom: upwards ? px(viewport.height - box.top + 6) : "auto",
      width: px(width),
      maxHeight: px(Math.max(60, Math.min(420, upwards ? above : below))),
    });
    menu.current!.showPopover();
    setOpen(true);
  };
  return <div className="model-filter-select"><button ref={trigger} type="button" className={"model-filter-trigger"+(filter.excluded.length||!filter.local||!filter.online?" is-filtered":"")} disabled={disabled} aria-label={label+"筛选"} aria-expanded={open} aria-haspopup="dialog" aria-controls={id} data-tooltip="筛选模型服务商及本地、在线模型" onClick={toggle}><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3.5 5.5h13M6.1 10h7.8m-5.4 4.5h3"/></svg></button>
    <SearchableSelect aria-label={label} value={value} displayValue={models.includes(value)?labelForModelId(value):undefined}
      optionBadges={Object.fromEntries(rows.map(row=>[row.model,row.vendor]))}
      disabled={disabled} placeholder="请选择模型" emptyLabel="没有符合筛选条件的模型" onChange={event=>onChange(event.target.value)}>{optionalValue&&<option value={optionalValue}>取消单独指定</option>}{filtered.map(row=><option key={row.model} value={row.model}>{labelForModelId(row.model)}</option>)}</SearchableSelect>
    <div ref={menu} id={id} popover="manual" className="model-filter-menu" role="dialog" aria-label={label+"筛选条件"}><div className="model-filter-bulk"><button type="button" onClick={()=>setFilter({excluded:[],local:true,online:true})}>全选</button><button type="button" onClick={()=>setFilter({excluded:vendors,local:false,online:false})}>全不选</button></div><div className="model-filter-types"><label><input type="checkbox" checked={filter.local} onChange={event=>setFilter({...filter,local:event.target.checked})}/>本地模型</label><label><input type="checkbox" checked={filter.online} onChange={event=>setFilter({...filter,online:event.target.checked})}/>在线模型</label></div><div className="model-filter-vendors">{vendors.map(vendor=><label key={vendor}><input type="checkbox" checked={!filter.excluded.includes(vendor)} onChange={event=>setFilter({...filter,excluded:event.target.checked?filter.excluded.filter(name=>name!==vendor):[...filter.excluded,vendor]})}/>{vendor}</label>)}</div></div>
  </div>;
}
