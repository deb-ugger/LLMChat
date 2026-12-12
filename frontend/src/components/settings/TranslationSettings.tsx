import { useMemo, useState, type ReactNode, type RefObject } from "react";
import type { OcrMode, Settings, TranslateProvider } from "../../api";
import { toFriendlyError } from "../../friendlyError";
import type { ModelPreset } from "../../modelPresets";
import { OCR_MODE_LABELS, OCR_MODE_OPTIONS } from "../../ocr/modes";
import { useOcrModels } from "../../ocr/useOcrModels";
import { getEngineInfo, sortedClassicEngines, type EngineKeysMap } from "../../translateEngines";
import { ConfirmDialog } from "../ConfirmDialog";
import { OcrModeTable } from "../OcrModeTable";
import { OutputDirectoryField } from "../OutputDirectoryField";
import { TextOutputSettings } from "../TextOutputSettings";
import { FeatureModelSelect, StatusSelect, type ConfigStatusKind } from "../SettingsModelSelectors";
import type { useConnectionTests, TranslationFeature, TranslationChannel, TestResult } from "./useConnectionTests";
import { LiteratureRules, TextRules, MaxLengthInput, type FormEditor } from "./TranslationRules";

function SettingToggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      className={`settings-toggle${checked ? " is-on" : ""}`}
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
    >
      <span className="settings-toggle-track" aria-hidden>
        <span className="settings-toggle-thumb" />
      </span>
      <span className="settings-toggle-label">{label}</span>
    </button>
  );
}

/** Allows clearing while editing; empty restores the previous value on blur. */
function ModeSectionHead({
  title,
  enabled,
  testing,
  onTest,
}: {
  title: string;
  enabled: boolean;
  testing: boolean;
  onTest: () => void;
}) {
  return (
    <div className="settings-card-head settings-mode-head">
      <div className="settings-mode-title">
        <h3 className="settings-mode-subhead">{title}</h3>
        <span
          className={
            "settings-mode-badge" + (enabled ? " is-on" : "")
          }
        >
          {enabled ? "已选中" : "点击选用"}
        </span>
      </div>
      <div className="settings-mode-actions">
        <button
          type="button"
          className="settings-test-btn"
          disabled={testing}
          onClick={(e) => {
            e.stopPropagation();
            onTest();
          }}
        >
          {testing ? "测试中" : "测试连接"}
        </button>
      </div>
    </div>
  );
}

function ModePanel({
  enabled,
  onSelect,
  children,
}: {
  enabled: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <div
      className={
        "settings-mode-panel" + (enabled ? " is-active" : " is-idle")
      }
      role="button"
      tabIndex={0}
      aria-pressed={enabled}
      onClick={(e) => {
        const t = e.target as HTMLElement;
        if (t.closest("select, textarea, input, button, a, label, .status-select"))
          return;
        if (!enabled) onSelect();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        const t = e.target as HTMLElement;
        if (t.closest("select, textarea, input, button, a, label, .status-select"))
          return;
        if (!enabled) {
          e.preventDefault();
          onSelect();
        }
      }}
    >
      {children}
    </div>
  );
}

export function ImageOcrSettings({formRef,commitForm,notify}: {
  formRef: RefObject<Settings>; commitForm: FormEditor["commitForm"]; notify: (message:string,ok?:boolean)=>void;
}) {
  const { status: ocrModelStatus, error: ocrStatusError, refresh: refreshOcrModelStatus, ensure: ensureOcrMode, remove: removeOcrMode } = useOcrModels();
  const [ocrModelBusy, setOcrModelBusy] = useState<
    OcrMode | `remove-${Exclude<OcrMode, "fast">}` | null
  >(null);
  const [ocrUninstallConfirm, setOcrUninstallConfirm] = useState<{
    mode: Exclude<OcrMode, "fast">;
  } | null>(null);
  const chooseOcrMode = async (
    mode: OcrMode,
  ) => {
    if (ocrModelBusy) return;
    if (mode === "fast") {
      commitForm({ ...formRef.current, imageOcrMode: mode });
      return;
    }
    const installed = ocrModelStatus?.modes.find((item) => item.id === mode)?.installed;
    if (!installed) {
      setOcrModelBusy(mode);
      try {
        await ensureOcrMode(mode);
        const label = OCR_MODE_LABELS[mode];
        notify(`${label}模型已下载并缓存`);
      } catch (e) {
        notify(toFriendlyError(e, "扩展 OCR 模型下载失败"), false);
        return;
      } finally {
        void refreshOcrModelStatus();
        setOcrModelBusy(null);
      }
    }
    commitForm({ ...formRef.current, imageOcrMode: mode });
  };

  const uninstallOcrMode = async (mode: Exclude<OcrMode, "fast">) => {
    if (ocrModelBusy) return;
    const label = OCR_MODE_LABELS[mode];
    setOcrUninstallConfirm(null);
    setOcrModelBusy(`remove-${mode}`);
    try {
      const nextStatus = await removeOcrMode(mode);
      if (formRef.current.ocrMode === mode) {
        commitForm({ ...formRef.current, ocrMode: "fast" });
      }
      if (formRef.current.imageOcrMode === mode) {
        commitForm({ ...formRef.current, imageOcrMode: "fast" });
      }
      const remainingSharedModes = nextStatus.modes.filter(
        (item) =>
          item.id !== "fast" &&
          item.id !== mode &&
          item.installed,
      );
      if (remainingSharedModes.length) {
        notify(`“${label}”模式已卸载。其他已安装模式共享的检测模型已保留。`);
      } else {
        notify(`“${label}”OCR 模型已卸载`);
      }
    } catch (e) {
      notify(toFriendlyError(e, `卸载“${label}”OCR 模型失败`), false);
    } finally {
      setOcrModelBusy(null);
    }
  };


  return <>
    {ocrUninstallConfirm && <ConfirmDialog
      title="卸载本地模型"
      description={`卸载“${OCR_MODE_OPTIONS.find(option => option.id === ocrUninstallConfirm.mode)?.title ?? ocrUninstallConfirm.mode}”模式会删除其专用模型。其他模式需要的共享文件将保留。再次使用时需重新下载。`}
      tone="danger" confirmLabel="确认卸载"
      onConfirm={() => void uninstallOcrMode(ocrUninstallConfirm.mode)} onCancel={() => setOcrUninstallConfirm(null)} />}
    <OcrModeTable context="image" selectedMode={formRef.current.imageOcrMode}
      status={ocrModelStatus} busy={ocrModelBusy} error={ocrStatusError}
      onRetry={() => void refreshOcrModelStatus()}
      onChoose={(mode) => void chooseOcrMode(mode)}
      onUninstall={(mode) => setOcrUninstallConfirm({ mode })} />
  </>;
}

type TranslationProps = FormEditor & {
  feature: TranslationFeature;
  channel: TranslationChannel;
  customModels: string[];
  activePresets: ModelPreset[];
  modelConfigured: (model:string)=>boolean;
  engineKeys: EngineKeysMap;
  engineStatus: (id:string)=>{status:ConfigStatusKind;statusText:string};
  tests: Pick<ReturnType<typeof useConnectionTests>, "runTest" | "testMsg" | "isTesting">;
  children?: ReactNode;
};

const featureCopy = {
  lit: {title:"文献翻译", hint:"使用「通用」中已配置的厂商凭证。先选厂商，再选文献翻译所用模型。"},
  ocr: {title:"图片识别", hint:"使用「通用」中已配置的厂商凭证。先选厂商，再选图片翻译所用模型。"},
  text: {title:"文本翻译", hint:"使用「通用」中已配置的厂商凭证。先选厂商，再选文本翻译所用模型。各场景提示词请在下方「翻译提示词」中配置。"},
};

function TestMessage({result}: {result?: TestResult}) {
  return result && <p className={result.ok ? "settings-test-ok" : "settings-test-fail"}>{result.message}</p>;
}

export function TranslationSettings({feature,channel,form,commitForm,engineKeys,engineStatus,customModels,
  activePresets,modelConfigured,tests,children}: TranslationProps) {
  const {field,modelField,source,target,classic,remember} = channel;
  const provider = form[field];
  const useLlm = provider === "llm";
  const selected = useLlm ? classic : provider;
  const engine = getEngineInfo(selected);
  const engines = useMemo(() => sortedClassicEngines(source,target,engineKeys), [source,target,engineKeys]);
  const llmKey = (feature + "Llm") as "litLlm" | "ocrLlm" | "textLlm";
  const {title,hint} = featureCopy[feature];
  const chooseClassic = (id: TranslateProvider, message?:string) => {
    remember(id);
    commitForm({...form,[field]:id},true,message);
  };
  const image = feature === "ocr";
  const lengthField = image ? "ocrTranslateMaxLength" : "translateMaxLength";
  const chunkField = image ? "ocrTranslateAutoChunk" : "translateAutoChunk";
  return <>
    {feature === "text" ? <TextOutputSettings /> : <section className="settings-card">
      {children}
      {image ? <h2 className="ocr-image-settings-title">图片文字识别</h2> : <>
        <h2>文献翻译</h2>
        <OutputDirectoryField module="literature" label="图片导出目录" />
      </>}
      <p className="hint">{image ? "API 凭证与代理在「通用」配置。" : "API 凭证和网络代理在「通用」配置。"}</p>
      <div className="settings-field">
        <span className="settings-field-label">每次翻译最大长度（字符，0={useLlm ? "不限制"
          : engine?.defaultMaxChars ? "引擎默认≈" + engine.defaultMaxChars : "引擎默认"}）</span>
        <div className={image ? "settings-row settings-row-ocr-opts settings-row-controls" : "settings-row settings-row-controls"}>
          <MaxLengthInput value={form[lengthField]} onCommit={n=>commitForm({...form,[lengthField]:n},false)} />
          {!useLlm && engine?.supportsChunk ? <SettingToggle checked={form[chunkField]}
            onChange={v=>commitForm({...form,[chunkField]:v})} label="超过最大长度时自动分段并拼接" /> : <div />}
        </div>
      </div>
      {image && <p className="hint">源语言与目标语言用于翻译。</p>}
    </section>}
    <section className="settings-card">
      <div className="settings-mode-choice">
        <div className="settings-mode-choice-head"><h2>翻译方式</h2>
          {feature === "text" && <p className="hint">API 凭证和网络代理在「通用」配置。</p>}
        </div>
        <ModePanel enabled={!useLlm} onSelect={()=>chooseClassic(selected, "**"+title+"** 翻译方式已切换为 **翻译引擎**")}>
          <ModeSectionHead title="翻译引擎" enabled={!useLlm} testing={tests.isTesting(feature)} onTest={()=>void tests.runTest(feature)} />
          <TestMessage result={tests.testMsg[feature]} />
          <div className="settings-field">
            <span className="settings-field-label">选择引擎</span>
            <div className="settings-engine-row">
              <StatusSelect className="settings-engine-status-select" value={selected}
                groups={[{label:"翻译引擎（可用优先）",options:engines.map(p=>({value:p.id,title:p.label,...engineStatus(p.id)}))}]}
                onChange={id=>chooseClassic(id as TranslateProvider)} />
              {engine && <p className="engine-hint settings-engine-side-hint">{engine.hint}</p>}
            </div>
          </div>
        </ModePanel>
        <ModePanel enabled={useLlm} onSelect={()=>commitForm({...form,[field]:"llm"},true,"**"+title+"** 翻译方式已切换为 **大模型**")}>
          <ModeSectionHead title="大模型翻译" enabled={useLlm} testing={tests.isTesting(llmKey)} onTest={()=>void tests.runTest(llmKey)} />
          <TestMessage result={tests.testMsg[llmKey]} />
          <p className="hint">{hint}</p>
          <FeatureModelSelect value={form[modelField] || form.model} customModels={customModels} isConfigured={modelConfigured}
            presets={activePresets} onChange={model=>commitForm({...form,[modelField]:model,[field]:"llm"})} />
          {feature === "lit" && useLlm && <LiteratureRules form={form} commitForm={commitForm} />}
        </ModePanel>
      </div>
    </section>
    {feature === "text" && <TextRules form={form} commitForm={commitForm} />}
  </>;
}
