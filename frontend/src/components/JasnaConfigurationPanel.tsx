import { StatusBadge } from "./StatusBadge";

import { useRef, useState, type Dispatch, type SetStateAction, type ReactNode } from "react";
import { api } from "../api";
import { jasnaCliFields, jasnaFieldBounds, jasnaFieldEnabled, jasnaFieldValue, type JasnaOptions, type JasnaCliField, type JasnaConfig, type JasnaModelStatus, type JasnaView } from "../jasna";
import { jasnaTabs, jasnaDetectionFields, jasnaFieldLevel, type JasnaTab } from "../jasnaLayout";
import { jasnaOfficialHint, jasnaOptionHint, jasnaParameterHint } from "../jasnaHints";
import { importJasnaPresets, isJasnaPresetModified, type JasnaPresetStore } from "../jasnaPresets";
import type { JasnaNumericField } from "../jasnaSession";
import { showAppNotice } from "./AppNotice";
import { getJasnaPreprocess, jasnaPreprocessKeys, jasnaPreprocessFields, jasnaPreprocessBounds } from "../jasnaPreprocess";

export type JasnaConfigurationProps = {
  options:JasnaOptions; readOnly?:boolean; imageOnly?:boolean; busy?:boolean; view:JasnaView; tab:JasnaTab;
  setView:Dispatch<SetStateAction<JasnaView>>; setTab:Dispatch<SetStateAction<JasnaTab>>;
  setOptions?:Dispatch<SetStateAction<JasnaOptions>>; numericId?:string; config?:JasnaConfig;
  drafts?:Record<JasnaNumericField,string>; errors?:Partial<Record<JasnaNumericField,string>>;
  cliErrors?:Record<string,string>; setCliErrors?:Dispatch<SetStateAction<Record<string,string>>>;
  editNumber?:(field:JasnaNumericField,text:string)=>void; finishNumber?:(field:JasnaNumericField)=>void;
  changeCli?:(flag:string,value:string|boolean)=>void; finishCliNumber?:(field:JasnaCliField)=>void;
  models?:JasnaModelStatus; loaded?:boolean; checkingModels?:boolean; modelError?:string;
  refreshModels?:(notify?:boolean)=>Promise<void>; setImageWorkbench?:(value:boolean)=>void;
  downloadingDetector?:string; downloadDetector?:(name:string)=>Promise<void>;
  preset?:{store:JasnaPresetStore; name:string; temporary?:boolean; onName:(name:string)=>void; onSelect:(id:string)=>void;
    onSave:(update:boolean)=>void; onDelete:()=>void; onImport:(store:JasnaPresetStore)=>void};
};

export const numericFields = ["steps", "strength", "seed"] as const;
export const numericSettings = {
  steps: { label: "步数", min: 5, max: 60, integer: true, help: "控制图片重绘的采样迭代次数，增加步数通常会增加处理耗时。范围 5–60，整数。" },
  strength: { label: "强度", min: .1, max: .7, integer: false, help: "控制图片重绘对原图的改动幅度。值越低越贴近原图，值越高越允许重新生成细节。范围 0.10–0.70。" },
  seed: { label: "种子", min: 0, max: 4294967295, integer: true, help: "固定随机数起点，在相同输入、模型和参数下便于复现结果；更换种子可得到不同候选。用于图片；LTX 视频使用单独的种子参数。范围 0–4294967295，整数。" },
};
export function numericError(field: JasnaNumericField, text: string) {
  if (!text.trim()) return "请填写数字";
  const value = Number(text), setting = numericSettings[field];
  if (!Number.isFinite(value)) return "请输入有效数字";
  if (value < setting.min || value > setting.max || (setting.integer && !Number.isInteger(value)))
    return "请输入 " + setting.min + "–" + setting.max + " 之间的" + (setting.integer ? "整数" : "数字");
  return "";
}
const parameterTabs=(view:JasnaView,imageOnly=false)=>jasnaTabs.filter(name=>
  (!imageOnly||["预处理","检测","图片"].includes(name)||name==="模型"&&view==="expert")&&(view!=="simple"||name!=="检测"));
export function createJasnaParameterControls(props: JasnaConfigurationProps) {
  const {options,view,readOnly=false,models,loaded=false,checkingModels=false,modelError=""} = props;
  const tab=parameterTabs(view,props.imageOnly).includes(props.tab)?props.tab:"图片";
  const busy=readOnly || !!props.busy, advanced=view !== "simple";
  const numericId=props.numericId ?? "jasna-configuration";
  const config=props.config ?? {executable:"",python:"",outputDirectory:""};
  const drafts=props.drafts ?? {steps:String(options.steps),strength:String(options.strength),seed:String(options.seed)};
  const errors=props.errors ?? {}, cliErrors=props.cliErrors ?? {};
  const setOptions=props.setOptions ?? (()=>{}), setCliErrors=props.setCliErrors ?? (()=>{});
  const editNumber=props.editNumber ?? (()=>{}), finishNumber=props.finishNumber ?? (()=>{});
  const changeCli=props.changeCli ?? (()=>{}), finishCliNumber=props.finishCliNumber ?? (()=>{});
  const refreshModels=props.refreshModels ?? (async()=>{}), setImageWorkbench=props.setImageWorkbench ?? (()=>{});
  const effectiveOptions=options;
  const choiceLabel = (value: string | number) => ({ none: "关闭", auto: "自动", low: "低", medium: "中", high: "高", ultra: "最高", full: "完整", half: "半量", max: "极速", default: "自动选择", hevc: "HEVC (H.265)", h264: "H.264 (AVC)", av1: "AV1", natural: "自然", cinematic: "电影", shutdown: "关机", command: "执行命令", off: "关闭", debug: "调试", info: "信息", warning: "警告", error: "错误", sbs: "左右", "sbs-fisheye": "左右鱼眼", tb: "上下" }[value] ?? String(value));
  function helpDescription(field: JasnaCliField, label = field.label) {
    const bounds = jasnaFieldBounds(field, options);
    const range = field.choices ? "可选项：" + field.choices.map(choiceLabel).join("、") : field.type === "boolean" ? "可选项：开启、关闭" :
      bounds.min !== undefined ? `范围：${bounds.min}–${bounds.max ?? "未设固定上限"}${field.type === "integer" ? "，整数" : ""}` : "范围：文本或路径参数，不适用数值上下限，由官方校验格式";
    const effect = jasnaParameterHint(field, options, label);
    return [label, effect, range,
      ...(advanced && field.flag.startsWith("--") ? [field.flag] : []),
    ].join("\n");
  }
  function renderHelp(field: JasnaCliField, label = field.label) {
    const description = helpDescription(field, label);
    return <span className="jasna-help-wrap">
      <button type="button" className="jasna-help-button" aria-label={label + "说明"} title="" data-tooltip={description}
        onClick={event => event.stopPropagation()}>?</button>
    </span>;
  }

  function renderLabel(field: JasnaCliField, label = field.label) {
    return <span className="jasna-label-row" data-tooltip={helpDescription(field, label)}>{label}{renderHelp(field, label)}</span>;
  }
  function renderInfo(label: string, description: string, range = "按所选官方程序与本地路径校验", defaultValue: string | boolean | null = null, caption = true) {
    const field: JasnaCliField = { flag: label, label, type: typeof defaultValue === "boolean" ? "boolean" : "string", default: defaultValue, group: "设置", scope: "common", description: description + " 可用值：" + range, choices: range.includes("、") ? range.split("、") : undefined };
    return caption ? renderLabel(field, label) : renderHelp(field, label);
  }
  function renderSelect(label: string, description: string, value: string, choices: string[][], change: (value: string) => void) {
    const field: JasnaCliField = { flag: label, label, type: "string", default: choices[0][1], group: "本地选项", scope: label === "视频解码器" ? "video" : "common", description, choices: choices.map(choice => choice[1]) };
    return <label className="jasna-field">{renderLabel(field)}
      <select aria-label={label} data-tooltip="" value={value} disabled={readOnly || busy && label !== "队列完成后"} onChange={event => change(event.target.value)}>{choices.map(([key,text]) => <option key={key} value={key} {...optionAttributes(field, key)}>{text}</option>)}</select>
    </label>;
  }
  function optionAttributes(field: JasnaCliField, value: string) {
    const description = jasnaOptionHint(field, value, options) || undefined;
    return { "data-tooltip": "", "data-description": description, "aria-description": description };
  }
  function openOfficial(url: string) {
    void api.openPath(url).catch(error => showAppNotice(String(error), "error"));
  }
  function installChip(status: string) {
    return <StatusBadge className="jasna-install-chip" dot tone={status === "已安装" ? "success" : status === "未检查" ? "neutral" : "warning"}>{status}</StatusBadge>;
  }
  function automaticPath(field: JasnaCliField) {
    if (field.flag === "--detection-model-path") {
      const name = String(options.cli?.["--detection-model"] || "rfdetr-v6");
      return models?.detectionCatalog?.find(model => model.name === name)?.path;
    }
    if (field.flag === "--restoration-model-path") return models?.defaults?.restorationPath;
    if (field.flag === "--working-directory" && config.outputDirectory) {
      const root = config.stateDirectory || config.outputDirectory.replace(/[/\\]$/, "") + "/.jasna-state";
      return root + "（内部状态根目录；工作子目录在创建任务或批次时确定）";
    }
  }
  function emptyHint(field: JasnaCliField) {
    if (field.flag === "--detection-model-path" || field.flag === "--restoration-model-path")
      return automaticPath(field) ? "自动（路径见下方）" : "检查模型后显示默认路径";
    if (field.flag === "--batch-size") return models?.defaults ? "自动：" + models.defaults.detectionBatchSize : "检查模型后显示默认批量";
    return ({"--segments":"留空处理整个视频", "--working-directory":"按任务创建工作子目录",
      "--cq":"运行时按显卡与编码确定", "--lut":"不使用色彩 LUT", "--encoder-settings":"使用官方编码参数",
      "--post-export-command":"请输入要执行的命令", "--post-export-video-command":"不执行额外命令",
      "--tvai-ffmpeg-path":"请输入 Topaz ffmpeg 路径", "--output-pattern":"{original}_restored.mp4"} as Record<string,string>)[field.flag];
  }
  function renderSeedControl(input: ReactNode, type: "image" | "video", disabled: boolean) {
    const bounds = type === "image" ? numericSettings.seed : jasnaCliFields.find(field => field.flag === "--ltx-seed")!;
    return <span className="jasna-seed-control">{input}
      <button type="button" className="jasna-random-seed" aria-label="随机种子" title="" disabled={disabled}
        data-tooltip={`生成 ${bounds.min}–${bounds.max} 范围内的随机整数，只更改${type === "image" ? "图片" : "LTX"}种子，下次处理时使用。`}
        onClick={() => {
          const fraction = crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;
          const value = String(bounds.min! + Math.floor(fraction * (bounds.max! - bounds.min! + 1)));
          if (type === "image") editNumber("seed", value);else changeCli("--ltx-seed", value);
        }}>↻</button>
    </span>;
  }
  function renderDetectionModel(field: JasnaCliField) {
    const value = String(jasnaFieldValue(field, options));
    const names = [...new Set(["rfdetr-v6", "rfdetr-v6-large", "rfdetr-vr-v1", "lada-yolo-v4", "zelefans-vr-yolo-v2",
      ...(models?.detectionModels ?? []), value])];
    const selected = models?.detectionCatalog?.find(model => model.name === value);
    const status = (name: string) => {
      if (props.downloadingDetector === name) return "下载中";
      if (!models) return checkingModels ? "检查中…" : "未检查";
      const installed = models.detectionCatalog?.find(model => model.name === name)?.installed ?? models.detectionModels?.includes(name);
      return installed ? "已安装" : "未下载";
    };
    return <label className="jasna-field" data-cli={field.flag}>{renderLabel({ ...field, choices: names })}
      <span className="jasna-detector-control">
        <select aria-label={field.label} value={value} disabled={busy || readOnly} data-tooltip=""
          className="jasna-detector-select" onChange={event => changeCli(field.flag, event.target.value)}>
          {names.map(name => <option key={name} value={name} data-install={status(name)} data-tone={status(name) === "已安装" ? "ok" : "warn"} aria-label={name + "，" + status(name)} {...optionAttributes(field, name)}>{name}</option>)}
        </select>
        {installChip(status(value))}
        {!readOnly && selected && !selected.installed && props.downloadDetector && <button type="button" className="unity-btn"
          disabled={busy || checkingModels || !loaded} aria-label={"下载检测模型 " + value}
          onClick={() => void props.downloadDetector!(value)}>
          {props.downloadingDetector === value ? "下载中…" : selected.downloadUrl
            ? "下载" + (selected.size ? " · " + (selected.size / 1048576).toFixed(0) + " MiB" : "") : "官方安装包"}
        </button>}
      </span>
    </label>;
  }
  function renderCli(field: JasnaCliField) {
    if(props.imageOnly&&!['common','image','folder'].includes(field.scope))return null;
    if (field.flag === "--detection-model") return renderDetectionModel(field);
    if (field.flag === "--tvai-model") field = { ...field, choices: [...new Set(["iris-2","prob-4","iris-3","nyx-1", String(jasnaFieldValue(field,options))])] };
    const value = field.flag === "--codec" && options.operation === "stream" ? "h264" : jasnaFieldValue(field, options);
    const disabled = readOnly || busy && field.flag !== "--post-export-command" || !jasnaFieldEnabled(field, effectiveOptions);
    const full = field.type === "lines" || /(?:path|directory|settings|command|args|segments|pattern)$/.test(field.flag);
    const bounds = jasnaFieldBounds(field, options);
    // Only small, integer domains have a defined step; optional automatic values stay editable.
    const slider = field.type === "integer" && !field.choices && field.default !== null &&
      bounds.min !== undefined && bounds.max !== undefined && bounds.max - bounds.min <= 60;
    const input = (<input aria-label={field.label} disabled={disabled} value={String(value)} inputMode={field.type === "integer" || field.type === "number" ? "decimal" : "text"}
          placeholder={emptyHint(field)} aria-invalid={!!cliErrors[field.flag]}
          aria-describedby={cliErrors[field.flag] ? numericId + field.flag + "-error" : undefined}
          onChange={event => {
            const text = event.target.value;
            if (field.type === "integer" && !/^\d*$/.test(text) || field.type === "number" && !/^\d*(?:\.\d*)?$/.test(text)) return;
            changeCli(field.flag, text);
          }} onBlur={() => { if (field.type === "integer" || field.type === "number") finishCliNumber(field); }} />);
    return <label className={"jasna-field" + (full ? " jasna-field-full" : "") + (field.type === "integer" || field.type === "number" ? " jasna-field-numeric" : "")} key={field.flag} data-cli={field.flag}>
      {renderLabel(field)}
      {field.type === "boolean" ? <select aria-label={field.label} data-tooltip="" disabled={disabled} value={String(value)} onChange={event => changeCli(field.flag, event.target.value === "true")}>
        <option value="true" data-tooltip="">开启</option><option value="false" data-tooltip="">关闭</option>
      </select> : field.choices ? <select aria-label={field.label} data-tooltip="" disabled={disabled} value={String(value)} aria-invalid={!!cliErrors[field.flag]} onChange={event => {
          if (field.flag === "--codec" && event.target.value === "source") setOptions(previous => { const cli = { ...previous.cli };delete cli[field.flag];return { ...previous, cli }; });
          else changeCli(field.flag, event.target.value);
        }}>
        {value !== "source" && !field.choices.some(choice => String(choice) === String(value)) && <option value={String(value)} data-tooltip="">无效选项：{String(value)}</option>}
        {field.flag === "--codec" && (value === "source" || !!options.cli?.["--segments"] || options.model.startsWith("ltx") && !!options.cli?.["--ltx-auto-split"]) && <option value="source" {...optionAttributes(field, "source")}>保持原视频编码</option>}
        {field.choices.map(choice => <option key={choice} value={String(choice)} {...optionAttributes(field, String(choice))}>{choice === "default" && field.flag === "--upscale-dlss5-style" ? "标准" : choice === "auto" && field.flag === "--vr-mode" ? "自动（推荐）" : choice === "auto" && ["--ltx-vae-encoder", "--ltx-vae-decoder"].includes(field.flag)
            ? "自动（" + choiceLabel(options.model === "ltx-basic" ? field.flag === "--ltx-vae-encoder" ? "half" : "max" : "full") + "）" : choiceLabel(choice)}</option>)}
      </select> : slider ? <span className="jasna-field-range">
        <input type="range" aria-label={field.label} min={bounds.min} max={bounds.max} step={1} value={String(value)}
          aria-valuetext={String(value)} disabled={disabled} aria-invalid={!!cliErrors[field.flag]}
          aria-describedby={cliErrors[field.flag] ? numericId + field.flag + "-error" : undefined}
          onInput={event => changeCli(field.flag, event.currentTarget.value)} onBlur={() => finishCliNumber(field)} />
        <span className="jasna-range-value" aria-hidden="true">{String(value)}</span>
      </span> : field.type === "lines" ? <textarea aria-label={field.label} disabled={disabled} value={String(value)} onChange={event => changeCli(field.flag, event.target.value)} />
        : field.flag === "--ltx-seed" ? renderSeedControl(input, "video", disabled) : input}
      {!String(value).trim() && automaticPath(field) && <small className="jasna-resolved-value">自动路径：{automaticPath(field)}</small>}
      {cliErrors[field.flag] && <small id={numericId + field.flag + "-error"} className="jasna-field-error" role="alert">{cliErrors[field.flag]}</small>}
    </label>;
  }
  const cliField = (flag: string) => jasnaCliFields.find(field => field.flag === flag)!;
  const offered = (field: JasnaCliField) => ["simple", "advanced", "expert"].indexOf(jasnaFieldLevel(field)) <= ["simple", "advanced", "expert"].indexOf(view);
  function renderFields(flags: string[]) {
    const fields = flags.map(cliField).filter(field => (!props.imageOnly||['common','image','folder'].includes(field.scope)) && offered(field) && (jasnaFieldEnabled(field, effectiveOptions) || field.flag === "--scene-detection"));
    return fields.length ? <div className="jasna-fields">{fields.map(renderCli)}</div> : null;
  }
  function imageNumber(field: JasnaNumericField) {
    const flag = field === "steps" ? "--sd15-steps" : field === "strength" ? "--sd15-strength" : "--sd15-seed";
    if (!offered(cliField(flag))) return null;
    const input = field === "steps" ? <span className="jasna-field-range">
      <input aria-label={numericSettings.steps.label} type="range" min={numericSettings.steps.min} max={numericSettings.steps.max}
        step={numericSettings.steps.integer ? 1 : "any"} value={drafts.steps} disabled={busy} aria-valuetext={drafts.steps}
        aria-invalid={!!errors.steps} aria-describedby={errors.steps ? numericId + "steps-error" : undefined}
        onInput={event => editNumber("steps", event.currentTarget.value)} onPointerUp={() => finishNumber("steps")}
        onKeyUp={() => finishNumber("steps")} onBlur={() => finishNumber("steps")} />
      <span className="jasna-range-value" aria-hidden="true">{drafts.steps}</span>
    </span> : <input aria-label={numericSettings[field].label} type="text" inputMode={field === "strength" ? "decimal" : "numeric"} value={drafts[field]} disabled={busy}
        aria-invalid={!!errors[field]} aria-describedby={errors[field] ? numericId + field + "-error" : undefined}
        onChange={event => editNumber(field, event.target.value)} onBlur={() => finishNumber(field)} />;
    return <label className="jasna-field" key={field} data-cli={flag}>{renderLabel(cliField(flag), numericSettings[field].label)}
      {field === "seed" ? renderSeedControl(input, "image", busy) : input}
      {errors[field] && <small className="jasna-field-error" id={numericId + field + "-error"} role="alert">{errors[field]}</small>}
    </label>;
  }
  function variantsRange() {
    const field = cliField("--sd15-variants"), bounds = jasnaFieldBounds(field, options);
    const value = String(jasnaFieldValue(field, options));
    return <label className="jasna-field" data-cli={field.flag}>
      {renderLabel(field)}
      <span className="jasna-field-range">
        <input type="range" aria-label={field.label} min={bounds.min} max={bounds.max} step={1} value={value} aria-valuetext={value}
          disabled={busy || !jasnaFieldEnabled(field, effectiveOptions)} aria-invalid={!!cliErrors[field.flag]}
          aria-describedby={cliErrors[field.flag] ? numericId + field.flag + "-error" : undefined}
          onInput={event => changeCli(field.flag, event.currentTarget.value)} onBlur={() => finishCliNumber(field)} />
        <span className="jasna-range-value" aria-hidden="true">{value}</span>
      </span>
      {cliErrors[field.flag] && <small id={numericId + field.flag + "-error"} className="jasna-field-error" role="alert">{cliErrors[field.flag]}</small>}
    </label>;
  }
  function renderSplit() {
    const field = cliField("--ltx-auto-split"), enabled = Object.hasOwn(options.cli ?? {}, field.flag);
    const value = enabled ? String(options.cli![field.flag]) : options.ltxSplitThreshold ?? "12";
    return <label className="jasna-field jasna-field-full">{renderLabel(field)}
      <span className="jasna-split-control"><input type="checkbox" aria-label={field.label} checked={enabled} disabled={busy} onChange={event => {
        const next = event.target.checked;
        setOptions(previous => { const cli = { ...previous.cli }; if (next) cli[field.flag] = value;else delete cli[field.flag];return { ...previous, cli, ltxSplitThreshold: value }; });
        setCliErrors(previous => ({ ...previous, [field.flag]: "" }));
      }} />
      <input type="text" aria-label="仅大马赛克用 LTX 比例" inputMode="decimal" value={value} disabled={busy || !enabled} aria-invalid={!!cliErrors[field.flag]}
        onChange={event => { if (/^\d*(?:\.\d*)?$/.test(event.target.value)) changeCli(field.flag,event.target.value); }} onBlur={() => finishCliNumber(field)} /><span>%</span></span>
      {cliErrors[field.flag] && <small className="jasna-field-error" role="alert">{cliErrors[field.flag]}</small>}
    </label>;
  }
  function renderGroup(title: string, content: ReactNode) {
    return content ? <section className="jasna-parameter-group" aria-label={title}><h3>{title}</h3>{content}</section> : null;
  }
  function renderTypeBlock(type: "video" | "image", content: ReactNode, title?: string) {
    if(props.imageOnly&&type==="video")return null;
    const label = type === "video" ? "视频" : "图片";
    return <section className={"jasna-type-block jasna-type-block-" + type} aria-label={label + "参数"}>
      <h3>{title ?? label}</h3>{content}
    </section>;
  }
  function renderParameters() {
    if(tab==="预处理") {
      const settings=getJasnaPreprocess(options.preprocess);
      return <section className="jasna-official-section">
        {renderGroup("检测与蒙版补检",<>
          {renderSelect("处理方式","蒙版优先：逐个目标先检测原图，未识别再对原蒙版临时打码，仍未识别才外扩打码重检。只推进未命中目标，固定上下文，最多三阶段。需有蒙版的数据集或方案测试编辑区；有效检测框与实际分割须对应本目标。绿框已识别、红框未识别；覆盖与IoU只作定位复核，不作高精度命中门槛。使用官方v6 FP16/0.25，需要Python3.13 CUDA PyTorch/OpenCV、首张NVIDIA GPU及v6缓存，当前1变体。",options.detectionMode??"off",
            [["off","关闭"],["mask-detect","蒙版优先：仅检测"],["mask-repair","蒙版优先：检测并修复"],["detect","无蒙版：自动检测"],["repair","无蒙版：整图修复后补检"]],value=>setOptions(previous=>({...previous,detectionMode:value as JasnaOptions['detectionMode']})))}
          {options.detectionMode?.startsWith('mask-')&&<>
            <p className="hint">原图 → 蒙版内重打码 → 外扩重打码；命中即停止该目标重检，未命中保留待复核。仅修改临时输入。</p>
            <div className="jasna-fields">{([['mosaicBlockSize','重打码块大小',2],['mosaicRetryExpansion','仍未命中时外扩',1]] as const).map(([key,label,min])=><label className="jasna-field" key={key} title={key==='mosaicBlockSize'?'按原色均值像素化，只改临时输入；范围2–128像素。':'仍未识别本目标时，将临时打码范围向外扩展；范围1–128像素，只重试一次。'}>
              <span>{label}</span><input aria-label={label} inputMode="numeric" value={settings[key]} disabled={busy} aria-invalid={!!cliErrors['preprocess.'+key]}
                onChange={event=>{if(/^\d*$/.test(event.target.value)){const value=event.target.value;setOptions(previous=>({...previous,preprocess:{...getJasnaPreprocess(previous.preprocess),[key]:value}}));setCliErrors(previous=>({...previous,['preprocess.'+key]:''}));}}}
                onBlur={()=>{const value=String(settings[key]);if(!value.trim()){setCliErrors(previous=>({...previous,['preprocess.'+key]:'请填写数字'}));return;}setOptions(previous=>({...previous,preprocess:{...getJasnaPreprocess(previous.preprocess),[key]:Math.max(min,Math.min(128,Number(value)))}}));}}/>
              {cliErrors['preprocess.'+key]&&<small className="jasna-field-error" role="alert">{cliErrors['preprocess.'+key]}</small>}
            </label>)}</div>
          </>}
          {options.detectionMode&&options.detectionMode!=="off"&&!options.detectionMode.startsWith('mask-')&&renderSelect("小查询256补检","未接受的小查询只提名256窗口，必须重新通过0.25确认并关联原查询；上下文中的其他目标和重复框不追加。保留已有检测与首轮已改像素。",String(options.queryRefine!==false),[["true","开启"],["false","关闭"]],value=>setOptions(previous=>({...previous,queryRefine:value==="true"})))}
        </>)}
        {(!options.detectionMode||options.detectionMode==="off")&&<>
        <p className="jasna-model-note">{settings.mode==="remosaic"?"按选定上下文裁块，对已有蒙版制作保色方块马赛克再检测重绘。弱响应可外扩蒙版重试一次，窗口不变；临时打码不计为修复。":"仅处理图片。裁块保留原始像素与上下文，使用 Jasna 自动检测修复，再融合回原图。独立分块仍可能存在细节差异。"}</p>
        {renderGroup("图片预处理",<>
          {renderSelect("预处理方式",settings.mode==="remosaic"?"需要已有蒙版。网格上下文从未重新打码的原图扫描；先按选定窗口裁块再检测。弱响应按任一RGB通道差大于8的像素占比不超过1%判定。外扩只改变临时蒙版，沿用首轮窗口；两轮都从原图制作输入，保留已有改动。":"整图先按当前检测参数处理，再仅对未改动框逐框补检一次，仍未改动则待复核；已有改动像素保留。无已有框时只处理整图。",settings.mode,
            [["none","原生整图"],["tiles","重叠分块"],["regions","现有区域局部补修"],["hybrid","整图优先补检"],["remosaic","蒙版区域重新打码"]],mode=>setOptions(previous=>({...previous,preprocess:{...getJasnaPreprocess(previous.preprocess),mode:mode as typeof settings.mode,remosaicFallback:false,context:mode==="remosaic"?"grid":"regions"}})))}
          {(settings.mode==="regions"||settings.mode==="remosaic")&&renderSelect("裁块上下文",
            "网格候选从原图扫描，窗口固定扩边96、最小256；没有相交候选时保留原内容。已有框上下文按区域扩边和最小裁块设置裁剪。相同上下文可对照原输入与重新打码输入。",
            settings.context,[["regions","已有框窗口"],["grid","网格候选窗口"]],context=>setOptions(previous=>({...previous,preprocess:{...getJasnaPreprocess(previous.preprocess),context:context as typeof settings.context,remosaicFallback:false,smallRegionRetry:false,gridRetry:false}})))}
          {settings.mode==="regions"&&settings.context==="regions"&&renderSelect("弱框重打码补检",
            "先按已有框窗口处理原图，仅对通道差大于8的像素占比不超过1%的弱响应框，使用同一窗口从原图临时打码补检一次。没有网格候选也会检查已有框。0外扩表示不扩大蒙版，仍补检；保留此前所有改动、透明通道和其他蒙版。此模式不叠加小区域或网格补检。",
            String(settings.remosaicFallback),[["false","关闭"],["true","开启"]],value=>setOptions(previous=>({...previous,preprocess:{...getJasnaPreprocess(previous.preprocess),remosaicFallback:value==="true",smallRegionRetry:false,gridRetry:false}})))}
          <div className="jasna-fields">{jasnaPreprocessKeys(settings).map(key=>{
            const field=jasnaPreprocessFields[key],bounds=jasnaPreprocessBounds(key,settings),errorKey="preprocess."+key;
            return <label className="jasna-field" key={key}>{renderLabel({flag:"preprocess."+key,label:field.label,type:"integer",default:Number(settings[key]),group:"预处理",scope:"image",description:field.help,min:bounds.min,max:bounds.max})}
              <input aria-label={field.label} inputMode="numeric" value={settings[key]} disabled={busy} aria-invalid={!!cliErrors[errorKey]}
                onChange={event=>{if(/^\d*$/.test(event.target.value)){const text=event.target.value;setOptions(previous=>({...previous,preprocess:{...getJasnaPreprocess(previous.preprocess),[key]:text}}));setCliErrors(previous=>({...previous,[errorKey]:""}));}}}
                onBlur={()=>{const raw=String(settings[key]);if(!raw.trim()){setCliErrors(previous=>({...previous,[errorKey]:"请填写数字"}));return;}
                  const number=Number(raw);if(!Number.isFinite(number)){setCliErrors(previous=>({...previous,[errorKey]:"请输入有效整数"}));return;}
                  setOptions(previous=>({...previous,preprocess:{...getJasnaPreprocess(previous.preprocess),[key]:Math.min(bounds.max,Math.max(bounds.min,number))}}));}}/>
              {cliErrors[errorKey]&&<small className="jasna-field-error" role="alert">{cliErrors[errorKey]}</small>}</label>;
          })}</div>
          {(settings.mode==="regions"&&settings.context==="regions"&&!settings.remosaicFallback||settings.mode==="hybrid")&&renderSelect("小区域256补检",
            "先按原尺度处理，仅对最长边不超过96像素、通道差大于8的变化像素占比不超过1%的已有框，再用最小256裁块补检一次。保留此前已改动像素和其他标注区域；仍无明显响应则待复核。尺寸规则不区分饰物种类。",
            String(settings.smallRegionRetry),[["false","关闭"],["true","开启"]],value=>setOptions(previous=>({...previous,preprocess:{...getJasnaPreprocess(previous.preprocess),smallRegionRetry:value==="true"}})))}
          {(settings.mode==="regions"&&settings.context==="regions"&&!settings.remosaicFallback||settings.mode==="hybrid")&&renderSelect("网格候选v6补检",
            "在原尺度和小区域补检之后，扫描原图网格纹理。仅对仍弱响应且与候选相交的已有框，用扩边96、最小256的候选窗口交给官方v6（阈值0.25）确认和处理一次。保留所有此前已改动像素及其他标注区域；没有候选或仍无改动则待复核。网格纹理本身不代表检出。",
            String(settings.gridRetry),[["false","关闭"],["true","开启"]],value=>setOptions(previous=>({...previous,preprocess:{...getJasnaPreprocess(previous.preprocess),gridRetry:value==="true"}})))}
        </>)}
        </>}
      </section>;
    }
    if (tab === "模型") return <section className="jasna-official-section">
      {renderGroup("计算精度", renderFields(["--fp16"]))}
      {props.imageOnly&&renderGroup("设备与性能",renderFields(["--device","--batch-size"]))}
      {renderTypeBlock("video", <>
      <div className="jasna-model-choices" role="radiogroup" aria-label="模型类型">
        <button type="button" role="radio" className="jasna-model-choice" aria-checked={options.model === "basicvsrpp"} disabled={busy} data-tooltip=""
          onClick={() => setOptions(previous => ({ ...previous,ltxModel:previous.model.startsWith("ltx") ? previous.model : previous.ltxModel,model:"basicvsrpp" }))}><strong>BasicVSR++</strong><small>{jasnaOfficialHint("model_basicvsrpp")}</small></button>
        <button type="button" role="radio" className="jasna-model-choice" aria-checked={options.model.startsWith("ltx")} disabled={busy || options.operation === "stream"} data-tooltip=""
          onClick={() => setOptions(previous => ({ ...previous,model:previous.ltxModel ?? (previous.model.startsWith("ltx") ? previous.model : "ltx") }))}><strong>LTX</strong><small>{jasnaOfficialHint("model_ltx")}</small></button>
      </div>
      {options.model.startsWith("ltx") && options.operation !== "stream" ? <>
        {renderSelect("模型", jasnaOfficialHint("ltx_model")!, options.model, [["ltx-basic","基础画质"],["ltx","标准画质（推荐）"],["ltx-4step","良好画质"],["ltx-8step","高画质"],["ltx-undistilled","顶级画质"]], value => setOptions(previous => ({ ...previous,model:value,ltxModel:value })))}
        {renderFields(["--ltx-seed","--ltx-large-canvas"])}
        {renderSplit()}
        {renderFields(["--ltx-overlap","--ltx-vae-encoder","--ltx-vae-decoder","--ltx-trial"])}
        {models?.models.find(model => model.name === "LTX" && !model.installed) && <p className="hint">LTX 模型需要下载或更新。可在“其他”页进入官方模型管理。</p>}
      </> : renderFields(["--temporal-overlap","--denoise","--max-clip-size"])}
      {view === "expert" && renderSelect("视频解码器", jasnaOfficialHint("decode_backend")!, options.decoder ?? "auto", [["auto","自动"],["vali","VALI"],["pyav-hw","PyAV 硬件"],["pyav-sw","CPU"]], value => setOptions(previous => ({ ...previous,decoder:value as JasnaOptions["decoder"] })))}
      {options.model === "basicvsrpp" && renderFields(["--compile-basicvsrpp"])}
      </>, "视频修复")}
    </section>;
    if (tab === "检测") return <section className="jasna-official-section">
      {renderGroup("检测模型与阈值", renderFields(jasnaDetectionFields.filter(flag => cliField(flag).scope === "common")))}
      {props.imageOnly&&renderFields(["--detection-model-path"])}
      {renderTypeBlock("video", renderFields(jasnaDetectionFields.filter(flag => cliField(flag).scope === "video")), "视频跟踪")}
    </section>;
    if (tab === "放大") return <section className="jasna-official-section">
      {renderTypeBlock("video", <>
      <section aria-label="整个视频"><h3>整个视频</h3><div className="jasna-fields">{renderCli(cliField("--upscale"))}</div>{renderFields(["--upscale-height","--upscale-strength","--upscale-rtx-quality","--upscale-rtx-denoise","--upscale-rtx-deblur","--upscale-dlss5-preset","--upscale-dlss5-style","--upscale-dlss5-intensity"])}</section>
      <section aria-label="修复区域"><h3>{renderLabel(cliField("--secondary-restoration"), "修复区域")}</h3>
      <div className="jasna-secondary-choices" role="radiogroup" aria-label="修复区域">{[
        ["none","无"],["unet-4x","UNet 4x"],["tvai","Topaz TVAI"],["rtx-super-res","RTX Super Res"],
      ].map(([key,label]) => <button type="button" role="radio" key={key} className="unity-btn" aria-checked={options.secondary === key} data-tooltip=""
        disabled={busy || options.model.startsWith("ltx") && !options.cli?.["--ltx-auto-split"] && !["none","rtx-super-res"].includes(key)} onClick={() => setOptions(previous => ({ ...previous,secondary:key }))}><strong>{label}</strong><small>{jasnaOptionHint(cliField("--secondary-restoration"), key, options)}</small></button>)}</div>
      {renderFields(["--rtx-scale","--rtx-quality","--rtx-denoise","--rtx-deblur","--tvai-ffmpeg-path","--tvai-model","--tvai-scale","--tvai-workers","--tvai-denoise"])}</section>
      </>, "视频放大与增强")}
    </section>;
    if (tab === "输出") return <section className="jasna-official-section">
      {renderGroup("文件与队列", <>
      <div className="jasna-fields">
        {renderSelect("文件冲突", jasnaOfficialHint("file_conflict")!, options.fileConflict ?? "auto_rename", [["auto_rename","自动重命名"],["overwrite","覆盖"],["skip","跳过"]], value => setOptions(previous => ({ ...previous,fileConflict:value as JasnaOptions["fileConflict"] })))}
        {!props.imageOnly && view !== "simple" && renderSelect("过时的进度", jasnaOfficialHint("saved_progress_conflict")! + "\n旧检查点保留在原工作目录，重新开始使用新的工作子目录。", options.outdatedProgress ?? "ask", [["ask","询问"],["start_over","重新开始"],["skip","跳过"]], value => setOptions(previous => ({ ...previous,outdatedProgress:value as JasnaOptions["outdatedProgress"] })))}
      </div>
      {renderSelect("队列完成后", jasnaOfficialHint("post_export_action")! + "\n没有成功导出文件、停止或取消队列时不执行。", String(options.cli?.["--post-export-action"] || "none"), [["none","无"],["shutdown","关闭电脑"],["command","自定义命令"]], value => changeCli("--post-export-action", value))}
      {options.cli?.["--post-export-action"] === "command" && renderCli(cliField("--post-export-command"))}
      </>)}
      {renderTypeBlock("video", <>
        {renderFields(["--codec","--cq","--sharpen","--retarget-high-fps","--frame-generation","--fmp4","--lut","--encoder-settings","--working-directory","--post-export-video-command"])}
      </>, "视频编码与导出")}
    </section>;
    if (tab === "图片") {
      const model = models?.models.find(item => item.name === "SD 1.5");
      return <section className="jasna-official-section">
        <section className="jasna-type-block jasna-type-block-image" aria-label="图片参数">
          <header className="jasna-image-list-head">
            <div><h3>图片处理</h3><StatusBadge className="jasna-install-chip" role="status" dot
              tone={model ? model.installed ? "success" : "warning" : checkingModels ? "info" : "neutral"}
              data-tooltip={model && !model.installed ? "缺少：" + model.missing.join("、") : undefined}>
              {model ? model.installed ? "SD 1.5 文件已安装" : "SD 1.5 需下载或更新" : checkingModels ? "SD 1.5 检查中…" : "SD 1.5 尚未检查"}
            </StatusBadge></div>
            {props.setImageWorkbench && <button type="button" className="unity-btn unity-btn-primary" disabled={busy || !loaded} onClick={() => setImageWorkbench(true)}>交互式处理图片</button>}
          </header>
          <div className="jasna-image-list">
            {offered(cliField("--sd15-steps")) && <div className="jasna-image-list-row" data-field="steps">{imageNumber("steps")}</div>}
            {offered(cliField("--sd15-variants")) && <div className="jasna-image-list-row" data-field="variants">{variantsRange()}</div>}
            {offered(cliField("--sd15-strength")) && <div className="jasna-image-list-row" data-field="strength">{imageNumber("strength")}</div>}
            {offered(cliField("--sd15-freeu")) && <div className="jasna-image-list-row" data-field="freeu">{renderCli(cliField("--sd15-freeu"))}</div>}
            {offered(cliField("--sd15-seed")) && <div className="jasna-image-list-row" data-field="seed">{imageNumber("seed")}</div>}
          </div>
        </section>
      </section>;
    }
    return <section className="jasna-official-section">
      {renderGroup("文件输出", <>
        {renderSelect("输出位置", jasnaOfficialHint("output_location")! + "\n指定目录在 Jasna 设置中长期保存。", options.sameAsInput ? "input" : "directory", [["directory","指定目录"],["input","与输入相同"]], value => setOptions(previous => ({ ...previous,sameAsInput:value === "input" })))}
        {renderCli(cliField("--output-pattern"))}
      </>)}
      {renderGroup("设备与性能", <div className="jasna-fields">{["--device", "--batch-size"].map(flag => renderCli(cliField(flag)))}</div>)}
      {renderGroup("模型管理", <>
      <div className="jasna-model-management">
        {(props.imageOnly?["SD 1.5"]:["SD 1.5", "BasicVSR++", "LTX"]).map(name => {
          const model = models?.models.find(item => item.name === name);
          return <div className="jasna-model-record" key={name}>
            <div className="jasna-model-record-heading"><strong>{name}</strong>{installChip(model ? model.installed ? "已安装" : "缺少文件" : "未检查")}
              {model?.downloadPage && <button type="button" className="unity-btn" onClick={() => openOfficial(model.downloadPage!)}>官方下载页</button>}
            </div>
            {model?.path && <div className="jasna-model-path">{name === "BasicVSR++" ? "模型文件：" : "安装目录："}{model.path}</div>}
            {model && !model.installed && <div className="jasna-missing-files"><span>缺少文件</span><ul>{model.missing.map(file => <li key={file}>{file}</li>)}</ul></div>}
          </div>;
        })}
        <div className="jasna-model-management-actions"><button type="button" className="unity-btn" disabled={busy || !loaded || checkingModels} aria-busy={checkingModels} onClick={() => void refreshModels(true)}>{checkingModels ? "检查中…" : "检查模型"}</button><button type="button" className="unity-btn" disabled={busy} onClick={() => openOfficial(config.executable)}>官方模型管理</button>
          <span className="hint">下载文件放入对应位置后，点击检查模型。{props.imageOnly?"SD 1.5":"SD 1.5 与 LTX"}的使用需由官方程序验证许可证。</span>
        </div>
      </div>
      {modelError && <p className="jasna-field-error" role="alert">{modelError}</p>}
      {renderCli(cliField("--detection-model-path"))}
      </>)}
      {renderGroup("日志与显示", <div className="jasna-fields">{["--log-level", "--no-progress"].map(flag => renderCli(cliField(flag)))}</div>)}
      {renderTypeBlock("video", <>
        <section aria-label="视频模型与处理范围"><h3>模型与处理范围</h3><div className="jasna-fields">{["--restoration-model-path", "--ltx-fast", "--segments"].map(flag => renderCli(cliField(flag)))}</div></section>
        <section aria-label="视频流媒体"><h3>流媒体</h3><div className="jasna-fields">{["--stream-port", "--stream-segment-duration", "--no-browser"].map(flag => renderCli(cliField(flag)))}</div></section>
      </>, "视频配置")}
    </section>;
  }
  return {renderInfo,renderCli,renderParameters};
}

export function JasnaConfigurationPanel(props:JasnaConfigurationProps) {
  const {options,view,setView,setTab,readOnly=false,preset}=props;
  const tab=parameterTabs(view,props.imageOnly).includes(props.tab)?props.tab:"图片";
  const importInput=useRef<HTMLInputElement>(null);
  const [importing,setImporting]=useState(false);
  const busy=readOnly || !!props.busy || importing;
  async function importFile(file:File) {
    if(!preset)return;
    setImporting(true);
    try {
      const result=importJasnaPresets(JSON.parse(await file.text()),preset.store);
      preset.onImport(result.store);
      showAppNotice(`已导入 ${result.added} 个预设${result.skipped ? `，跳过 ${result.skipped} 个重复预设` : ""}。从预设列表选择后应用。`);
    } catch(error) {showAppNotice("导入预设失败："+(error instanceof Error?error.message:String(error)),"error");}
    finally {setImporting(false);}
  }
  const numericId=props.numericId ?? "jasna-configuration";
  const drafts=props.drafts ?? {steps:String(options.steps),strength:String(options.strength),seed:String(options.seed)};
  const {renderInfo,renderParameters}=createJasnaParameterControls(props);
  return <div className="jasna-configuration" data-readonly={readOnly}>
    {preset ? <>
            <div className="jasna-preset-bar">
              <label>{renderInfo("预设", "按名称切换整组图片、视频和输出参数。Default 为只读出厂预设；自定义预设可保存、恢复或删除，不包含许可证码与程序路径。", "Default、自定义预设")}<select data-tooltip="" aria-label="预设" value={preset.store.selected} disabled={busy} onChange={event => preset.onSelect(event.target.value)}><option value="default" data-tooltip="" data-description="使用出厂参数。" aria-description="使用出厂参数。">Default</option><option value="mask-detect">蒙版优先：仅检测</option><option value="mask-repair">蒙版优先：检测并修复</option>{preset.store.presets.map(preset => <option key={preset.id} value={preset.id} data-tooltip="" data-description="应用此预设保存的图片、视频和输出参数。" aria-description="应用此预设保存的图片、视频和输出参数。">{preset.name}</option>)}</select></label>
              {(isJasnaPresetModified(preset.store, options) || numericFields.some(field => drafts[field] !== String(options[field]))) && <span className="hint">已修改</span>}
              {!preset.temporary && <div className="jasna-preset-icons" role="group" aria-label="预设操作">
                <input ref={importInput} hidden type="file" accept=".json,application/json" aria-label="选择预设文件" disabled={busy} onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value="";if(file)void importFile(file);}}/>
                <button type="button" className="jasna-preset-icon" aria-label="导入预设" data-tooltip="导入 LLMChat Jasna JSON 预设文件，保留现有预设与当前参数" disabled={busy} onClick={()=>importInput.current?.click()}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/></svg></button>
                <button type="button" className="jasna-preset-icon" aria-label="保存预设" data-tooltip="保存当前参数到所选预设" disabled={busy || ["default","mask-detect","mask-repair"].includes(preset.store.selected)} onClick={()=>preset.onSave(true)}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M4 3h13l4 4v14H3V3Zm3 0v6h10V3M7 21v-8h10v8"/></svg></button>
                <button type="button" className="jasna-preset-icon" aria-label="删除预设" data-tooltip="删除所选预设，保留当前参数" disabled={busy || ["default","mask-detect","mask-repair"].includes(preset.store.selected)} onClick={preset.onDelete}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7"/></svg></button>
              </div>}
              <button type="button" className="unity-btn" disabled={busy} onClick={() => preset.onSelect(preset.store.selected)}>恢复预设</button>
              {!preset.temporary && <><input data-tooltip="输入新的预设名称后另存。名称不能与现有预设重复，Default 出厂预设不能覆盖。" aria-label="新预设名称" placeholder="新预设名称" value={preset.name} disabled={busy} onChange={event => preset.onName(event.target.value)} />
              <button type="button" className="unity-btn" disabled={busy || !preset.name.trim()} onClick={() => preset.onSave(false)}>另存预设</button></>}

            </div>
    </> : <div className="jasna-preset-bar"><strong>历史配置</strong><span>只读</span></div>}

            <div className="jasna-tabbar">
            <div className="jasna-tabs" role="tablist" aria-label="参数分类">{parameterTabs(view,props.imageOnly).map(name => <button key={name} type="button" role="tab" id={numericId + "-tab-" + name} aria-controls={numericId + "-panel"} aria-selected={tab === name}
              onClick={() => setTab(name)}>{name}</button>)}</div>
            <div className="jasna-view-bar" role="group" aria-label="参数显示级别">{([["simple","简洁"],["advanced","高级"],["expert","专家"]] as const).map(([level,label]) => <button type="button" className="jasna-view-level" data-level={level} key={level} aria-pressed={view === level} onClick={() => { setView(level);if (!readOnly && !preset?.temporary) localStorage.setItem("llmchat-jasna-view",level);if(level === "simple" && tab === "检测")setTab("模型"); }}>{label}</button>)}{renderInfo("参数显示级别", "简洁显示主要选择，高级显示更多功能，专家包含速度与排障配置。隐藏参数仍保留并按任务适用条件生效。", "简洁、高级、专家", "专家", false)}</div>
            </div>
            <div role="tabpanel" id={numericId + "-panel"} aria-labelledby={numericId + "-tab-" + tab}>
              {renderParameters()}
            </div>
  </div>;
}
