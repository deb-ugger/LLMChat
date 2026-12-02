import { useEffect, useId, useRef, useState } from "react";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as choose } from "@tauri-apps/plugin-dialog";
import { defaultJasnaOptions, jasnaCliFields, jasnaFieldBounds, jasnaFieldEnabled, jasnaFieldValue, inspectJasnaModels, type JasnaConfig, type JasnaOptions, type JasnaView, type JasnaModelStatus } from "../jasna";
import { requestJasnaScheme, jasnaSchemeScope, jasnaSchemeTitle, jasnaMosaicConfiguration } from "../jasnaSchemeConfiguration";
import { readJasnaPresets, saveJasnaPreset, writeJasnaPresets, jasnaPresetOptions, jasnaOptionsSignature } from "../jasnaPresets";
import type { JasnaNumericField } from "../jasnaSession";
import type { JasnaTab } from "../jasnaLayout";
import { JasnaConfigurationPanel, numericError } from "./JasnaConfigurationPanel";
import { AuxiliaryWindowChrome } from "./WindowControls";
import { showAppNotice } from "./AppNotice";
import { validateJasnaPreprocess } from "../jasnaPreprocess";
import { validateJasnaDetection } from "../jasna";
import { fileStat } from "../localDocFile";
import { PythonEnvironmentSelect } from "./PythonEnvironmentSelect";
import { SearchableSelect } from "./SearchableSelect";
import "../styles/jasna.css";

export function JasnaSchemeConfigurationWindow() {
  const [options,setOptions]=useState<JasnaOptions>(()=>structuredClone(defaultJasnaOptions));
  const [config,setConfig]=useState<JasnaConfig>({executable:"",python:"",outputDirectory:""});
  const [view,setView]=useState<JasnaView>("expert"),[tab,setTab]=useState<JasnaTab>("图片");
  const [drafts,setDrafts]=useState({steps:"25",strength:"0.6",seed:"1"});
  const [errors,setErrors]=useState<Partial<Record<JasnaNumericField,string>>>({}),[cliErrors,setCliErrors]=useState<Record<string,string>>({});
  const [loaded,setLoaded]=useState(false),[pending,setPending]=useState(false),[error,setError]=useState("");
  const [models,setModels]=useState<JasnaModelStatus>(),[modelError,setModelError]=useState(""),[checkingModels,setCheckingModels]=useState(false);
  const [programs,setPrograms]=useState<string[]>([]),[pythons,setPythons]=useState<string[]>([]),[globalPython,setGlobalPython]=useState<string|null>();
  const [baseline,setBaseline]=useState("");
  const signature=(value:JasnaOptions,runtime:JasnaConfig)=>JSON.stringify([jasnaOptionsSignature(value),Object.entries(runtime).filter(([,value])=>value!==undefined).sort(([a],[b])=>a.localeCompare(b))]);
  const dirty=loaded && signature({...options,steps:drafts.steps.trim()?Number(drafts.steps):NaN,strength:drafts.strength.trim()?Number(drafts.strength):NaN,seed:drafts.seed.trim()?Number(drafts.seed):NaN},config)!==baseline;
  const modelCheck=useRef(0);
  const [presetStore,setPresetStore]=useState(readJasnaPresets),[presetName,setPresetName]=useState("");
  const numericId=useId();
  function apply(next:JasnaOptions) {setOptions(structuredClone(next));setDrafts({steps:String(next.steps),strength:String(next.strength),seed:String(next.seed)});setErrors({});setCliErrors({});}
  useEffect(()=>{
    let live=true;
    void requestJasnaScheme("load").then(value=>{if(live&&value){apply(value.options);setConfig(value.config);setBaseline(signature(value.options,value.config));setLoaded(true);}})
      .catch(error=>{if(live)setError(String(error));});
    return()=>{live=false;};
  },[]);
  useEffect(()=>{
    if(!loaded)return;
    setModels(undefined);setModelError("");setCheckingModels(true);
    const timer=window.setTimeout(()=>void refreshModels(),250);
    return()=>{window.clearTimeout(timer);modelCheck.current++;};
  },[loaded,config.executable,config.python,options.model,options.cli?.["--ltx-fast"],options.cli?.["--ltx-vae-encoder"],options.cli?.["--ltx-vae-decoder"],options.cli?.["--restoration-model-path"],options.cli?.["--detection-model-path"],options.cli?.["--device"]]);
  async function discover() {
    try {
      const inventory=await invoke<{environments:Record<string,{python?:string;executable?:string}>;training?:{python?:string};globalPython?:string|null}>("run_style_redraw",{directory:"",image:"",steps:1,regions:[],mode:"scheme-environments",profile:{},progress:new Channel<string>()});
      const available=async(paths:(string|undefined)[])=>{
        const found=await Promise.allSettled([...new Set(paths.filter((path):path is string=>!!path))].map(async path=>{await fileStat(path);return path;}));
        return found.flatMap(value=>value.status==="fulfilled"?[value.value]:[]);
      };
      const [executables,interpreters]=await Promise.all([available([inventory.environments.jasna?.executable]),available([...Object.values(inventory.environments).map(item=>item.python),inventory.training?.python])]);
      setPrograms(executables);setPythons(interpreters);setGlobalPython(inventory.globalPython);
    }catch(error){setError("自动检测程序失败："+String(error));}
  }
  useEffect(()=>{void discover();},[]);
  function editNumber(field:JasnaNumericField,text:string) {
    if(!(field==="strength"?/^\d*(?:\.\d*)?$/:/^\d*$/).test(text))return;
    setDrafts(previous=>({...previous,[field]:text}));setErrors(previous=>({...previous,[field]:""}));
    if(!numericError(field,text))setOptions(previous=>({...previous,[field]:Number(text)}));
  }
  function finishNumber(field:JasnaNumericField) {
    if(!drafts[field].trim()){setErrors(previous=>({...previous,[field]:"请填写数字"}));return;}
    const flag=field==="steps"?"--sd15-steps":field==="strength"?"--sd15-strength":"--sd15-seed";
    const definition=jasnaCliFields.find(item=>item.flag===flag)!;
    editNumber(field,String(Math.min(definition.max!,Math.max(definition.min!,Number(drafts[field])))));
  }
  function changeCli(flag:string,value:string|boolean) {setOptions(previous=>({...previous,cli:{...previous.cli,[flag]:value}}));setCliErrors(previous=>({...previous,[flag]:""}));}
  function finishCliNumber(field:typeof jasnaCliFields[number]) {
    const value=options.cli?.[field.flag];if(value===undefined)return;
    if(!String(value).trim()){setCliErrors(previous=>({...previous,[field.flag]:"请填写数字"}));return;}
    const bounds=jasnaFieldBounds(field,options);
    changeCli(field.flag,String(Math.min(bounds.max??Infinity,Math.max(bounds.min??-Infinity,Number(value)))));
  }
  async function refreshModels() {
    const check=++modelCheck.current;
    setCheckingModels(true);setModelError("");
    try {
      if(!config.executable)throw new Error("请先选择 Jasna 程序");
      const value=await inspectJasnaModels(config,options);
      if(check===modelCheck.current)setModels(value);
    } catch(error) {
      if(check===modelCheck.current){setModels(undefined);setModelError("模型检查失败："+String(error));}
    } finally {if(check===modelCheck.current)setCheckingModels(false);}
  }
  function validated() {
    const next={...options,steps:Number(drafts.steps),strength:Number(drafts.strength),seed:Number(drafts.seed),operation:"process" as const};
    const invalid=Object.fromEntries((["steps","strength","seed"] as const).map(field=>[field,numericError(field,drafts[field])]));
    setErrors(invalid);if(Object.values(invalid).some(Boolean)){setTab("图片");return;}
    const preprocessing=next.detectionMode&&next.detectionMode!=='off'?validateJasnaDetection(next):validateJasnaPreprocess(next.preprocess);
    if(preprocessing){setTab("预处理");setCliErrors(previous=>({...previous,["preprocess."+preprocessing.key]:preprocessing.message}));return;}
    for(const field of jasnaCliFields) {
      if(!["common","image","folder"].includes(field.scope)||!jasnaFieldEnabled(field,next))continue;
      const value=jasnaFieldValue(field,next),bounds=jasnaFieldBounds(field,next);
      if((field.type==="integer"||field.type==="number")&&value!=="") {
        const number=Number(value);
        if(!Number.isFinite(number)||field.type==="integer"&&!Number.isInteger(number)||number<(bounds.min??-Infinity)||number>(bounds.max??Infinity)) {
          setCliErrors(previous=>({...previous,[field.flag]:"请输入范围内的有效数字"}));return;
        }
      }
    }
    if(!jasnaSchemeScope&&Number(next.cli?.["--sd15-variants"]??1)!==1) {setTab("图片");setError("方案测试每次比较一张结果，请将变体数量设为 1");return;}
    return next;
  }
  async function save() {
    const next=validated();if(!next)return;setPending(true);setError("");
    try{await requestJasnaScheme("save",{options:next,config});apply(next);setBaseline(signature(next,config));showAppNotice("Jasna 配置已保存");}
    catch(error){setError(String(error));}finally{setPending(false);}
  }
  async function browse(field:"executable"|"python") {
    try{const value=await choose({multiple:false,title:field==="executable"?"选择 Jasna 程序":"选择 Python 程序",filters:[{name:"程序",extensions:["exe"]}]});if(typeof value==="string")setConfig(previous=>({...previous,[field]:value}));}
    catch(error){setError(String(error));}
  }
  const close=()=>{if(isTauri())void getCurrentWindow().close();else window.close();};
  return <AuxiliaryWindowChrome title={jasnaSchemeTitle}><main className="jasna-history-window">
    <header className="jasna-history-metadata"><p>{jasnaMosaicConfiguration ? "使用当前蒙版交给 Jasna 补检与修复。" : jasnaSchemeScope ? "使用官方 Jasna 图片批处理，支持按当前配置生成多个变体。" : "使用 SD 1.5 自动检测修复，无需预先添加蒙版。预处理可选重叠分块或现有区域补修；局部补修无框时使用原生整图。每次比较一张结果。"}</p>
      <p>{jasnaMosaicConfiguration ? "参数保存在对应工程或配置单中，运行中的任务保持原配置。" : jasnaSchemeScope ? "仅修改当前任务的临时配置，不改变 Jasna 页面、程序设置或已保存预设。任务输出和运行目录按配置、轮次独立归档。" : "Jasna 使用方案测试页面顶部的“测试种子”；在此修改种子并保存后，会同步更新测试页的种子。"}</p>
      <div className="jasna-runtime-fields">
        <label>Jasna 程序<SearchableSelect aria-label="Jasna 测试程序" value={config.executable} disabled={pending} preserveOrder placeholder="选择 Jasna 程序" onOpen={()=>void discover()}
          onChange={event=>{const path=event.target.value;if(path==="__manual__")void browse("executable");else setConfig(previous=>({...previous,executable:path}));}}>
          {[...new Set([...programs,config.executable].filter(Boolean))].map(path=><option key={path} value={path}>{path}</option>)}<option value="__manual__">手动选择程序…</option>
        </SearchableSelect></label>
        <label>Python 程序<PythonEnvironmentSelect aria-label="Jasna 测试 Python" value={config.python} paths={pythons} globalPython={globalPython} disabled={pending} onRefresh={()=>void discover()} onBrowse={()=>void browse("python")} onChange={python=>setConfig(previous=>({...previous,python}))}/></label>
      </div>
    </header>
    <section className="jasna-params jasna-history-configuration" aria-label="Jasna 测试参数">
      {loaded&&<JasnaConfigurationPanel options={options} imageOnly loaded={loaded} busy={pending} view={view} tab={tab} setView={setView} setTab={setTab} setOptions={setOptions} numericId={numericId}
        drafts={drafts} errors={errors} cliErrors={cliErrors} setCliErrors={setCliErrors} editNumber={editNumber} finishNumber={finishNumber} changeCli={changeCli} finishCliNumber={finishCliNumber}
        config={config} models={models} modelError={modelError} checkingModels={checkingModels} refreshModels={refreshModels}
        preset={{store:presetStore,name:presetName,temporary:!!jasnaSchemeScope,onName:setPresetName,onImport:setPresetStore,onSelect:id=>{apply(jasnaPresetOptions(presetStore,id));const next={...presetStore,selected:id};if(!jasnaSchemeScope)writeJasnaPresets(next);setPresetStore(next);},
          onSave:update=>{const next=validated();if(!next)return;try{setPresetStore(saveJasnaPreset(presetStore,update?presetStore.presets.find(item=>item.id===presetStore.selected)?.name??"":presetName,next,update?presetStore.selected:undefined));setPresetName("");showAppNotice("预设已保存");}catch(error){setError(String(error));}},
          onDelete:()=>{const next={selected:"default",presets:presetStore.presets.filter(item=>item.id!==presetStore.selected)};writeJasnaPresets(next);setPresetStore(next);}}}/>}
    </section>
    {modelError&&tab!=="其他"&&<p className="jasna-field-error" role="alert">{modelError}</p>}
    {error&&<p className="jasna-field-error" role="alert">{error}</p>}
    <footer className="jasna-history-footer"><button type="button" className="unity-btn" disabled={!loaded||pending||!dirty} onClick={()=>void save()}>保存配置</button><button type="button" className="unity-btn" onClick={close}>关闭</button></footer>
  </main></AuxiliaryWindowChrome>;
}
