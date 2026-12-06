import { ConfirmDialog, confirmAction } from "./ConfirmDialog";
import { writeOutput } from "../appOutput";
import { normalizeProvider, ocrLangToTranslateSource, withDefaults } from "../settingsDefaults";
import { LlmRuntimeSettings } from "./LlmRuntimeSettings";
import { TrainingPythonSettings } from "./TrainingPythonSettings";
import { FeatureIcon } from "./FeatureIcon";
import { GamePromptPoolPanel } from "./GamePromptPoolPanel";
import { createPortal } from "react-dom";
import { OllamaServiceControl } from "./OllamaServiceControl";
import { gameLlamaReviewer, isLlamaCppProfile, llamaCppContextKey, llamaCppDirectoryKey, llamaCppSlotsKey, loadLlamaCppSlots, loadLlamaCppUrl,
localLlamaCppUrl, maxLlamaCppContext, refreshLlamaCppModels, startLlamaCppService, validLlamaCppContext, type LlamaCppCatalog } from "../gameLlamaReview";
import { LlamaCppServiceControl } from "./LlamaCppServiceControl";
import { LocalModelSettingsButton, LocalModelSettingsDialog } from "./LocalModelSettingsDialog";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { requestGameModelJson } from "../gameModelRequest";
import { localModelConnectionError, prepareLocalModelService } from "../localModelService";
import { showAppNotice } from "./AppNotice";
import { loadOllamaContext, maxOllamaContext, saveOllamaContext, validOllamaContext } from "../ollamaContext";
import { useEffect,useLayoutEffect,useMemo,useRef,useState,type ChangeEvent,type FocusEvent,type MouseEvent,type ReactNode } from "react";
import {
api,
type OcrMode,
type Settings,
type TranslateOptions,
type TranslateProvider,
} from "../api";
import { toFriendlyError } from "../friendlyError";
import { ModelDirectorySelect, modelDirectoryKey, uniqueModelDirectories } from "./ModelDirectorySelect";
import {
DEFAULT_LIT_PROMPT_GENERAL,
GENERAL_PROMPT_ID,
resolveLiteraturePromptState,
stringifyLiteraturePromptCatalog,
} from "../literaturePrompt";
import {
defaultApiUrlForVendor,
effectivePresets,
groupModelPresets,
labelForModelId,
compareModelLabels,
loadLocalModelProfiles,
loadVendorProfiles,
resolveFeatureLlm,
resolveModelApi,
saveLocalModelProfiles,
saveVendorProfiles,
setVendorModelsOverrideCache,
vendorOfModel,
type ModelProfile,
type VendorModelEntry,
type VendorModelsOverride,
type VendorProfile
} from "../modelPresets";
import { chatModelCatalog, chatModelChoices } from "../chatModels";
import { OCR_MODE_LABELS,OCR_MODE_OPTIONS } from "../ocr/modes";
import { useOcrModels } from "../ocr/useOcrModels";
import {
readCardTestResults,
readSectionTestResults,
writeCardTestResults,
writeSectionTestResults,
} from "../settingsTestSession";
import {
DEFAULT_MTOOL_PROMPT,
DEFAULT_SUBTITLE_PROMPT,
DEFAULT_SUBTITLE_RETIME_TRANSLATE_PROMPT,
DEFAULT_TEXT_PROMPT,
parseJsonArray,
stringifyRules,
type GlossaryEntry,
type ReplaceRule,
} from "../textTranslate";
import {
TRANSLATE_ENGINES,
classicEngines,
engineConfigStatusLabel,
getEngineInfo,
parseEngineKeys,
sortedClassicEngines,
stringifyEngineKeys,
type EngineKeysMap,
} from "../translateEngines";
import { LiteraturePromptPanel } from "./LiteraturePromptPanel";
import { OcrModeTable } from "./OcrModeTable";
import { OutputDirectoryField } from "./OutputDirectoryField";
import {
PricingPanel,
type PricingPanelHandle,
} from "./PricingPanel";
import { FeatureModelSelect,StatusSelect,ConfigurationStatusBadge,type ConfigStatusKind } from "./SettingsModelSelectors";
import { SpeechModelPanel } from "./SpeechModelPanel";
import { StoragePanel } from "./StoragePanel";
import { TextOutputSettings } from "./TextOutputSettings";
import {
UnitySettingsPanel,
type UnitySettingsPanelHandle,
type UnitySettingsTarget,
} from "./UnitySettingsPanel";

/** Settings connection tests always attribute usage to settings_test. */
function settingsTranslate(
  text: string,
  init?: RequestInit,
  opts?: TranslateOptions,
): ReturnType<typeof api.translate> {
  return api.translate(text, init, { feature: "settings_test", ...opts });
}





type FeaturePage = "chat" | "literature" | "image" | "speech" | "text" | "unity";

type SettingsTab =
  | "general"
  | "chat"
  | "literature"
  | "image"
  | "speech"
  | "text"
  | "unity"
  | "pricing"
  | "storage";

type Props = {
  settings: Settings;
  onSave: (settings: Settings) => void | Promise<void>;
  onNavigate?: (page: FeaturePage) => void;
  initialTab?: SettingsTab;
  active?: boolean;
};

const CUSTOM_MODEL = "__custom__";

const TAB_LABELS: Record<SettingsTab, string> = {
  general: "通用",
  chat: "对话",
  literature: "文献翻译",
  image: "图片文字识别",
  speech: "语音转文字",
  text: "翻译工程",
  unity: "游戏翻译",
  pricing: "计费",
  storage: "存储",
};

const TAB_NAV: Partial<
  Record<SettingsTab, { page: FeaturePage; label: string }>
> = {
  chat: { page: "chat", label: "前往对话" },
  literature: { page: "literature", label: "前往文献翻译" },
  image: { page: "image", label: "前往图片识别" },
  speech: { page: "speech", label: "前往语音转文字" },
  text: { page: "text", label: "前往翻译工程" },
  unity: { page: "unity", label: "前往游戏翻译" },
};

const TAB_FIELDS: Record<SettingsTab, (keyof Settings)[]> = {
  general: [
    "proxyMode",
    "httpProxy",
    "apiUrl",
    "apiKey",
    "model",
    "translateEngineKeys",
  ],
  chat: ["model", "apiUrl", "apiKey", "messagePageSize", "chatModelChoices"],
  literature: [
    "ocrMode",
    "translateProvider",
    "translateSource",
    "translateTarget",
    "translateModel",
    "translatePromptId",
    "translatePromptCatalog",
    "translatePromptKind",
    "translatePrompt",
    "translateMaxLength",
    "translateAutoChunk",
    "translateClearLineBreaks",
    "translateContextParagraphs",
    "translateGlossary",
  ],
  image: [
    "ocrLang",
    "imageOcrMode",
    "ocrAutoTranslate",
    "ocrTranslateProvider",
    "ocrTranslateSource",
    "ocrTranslateTarget",
    "ocrTranslateModel",
    "ocrTranslateMaxLength",
    "ocrTranslateAutoChunk",
  ],
  text: [
    "textTranslateSource",
    "textTranslateTarget",
    "textTranslateProvider",
    "textTranslateModel",
    "textTranslatePrompt",
    "textPromptMtool",
    "textPromptSubtitle",
    "textPromptSubtitleRetime",
    "textGlossary",
    "textPreReplace",
    "textPostReplace",
    "textProjectsDir",
  ],
  unity: [],
  speech: [],
  pricing: [],
  storage: [],
};

type TestResult = {
  ok: boolean;
  message: string;
};

const USAGE_META = [
  { id: "chat", label: "对话模型", className: "is-chat" },
  { id: "lit", label: "文献翻译", className: "is-lit" },
  { id: "ocr", label: "图片文字识别", className: "is-ocr" },
  { id: "text", label: "文本翻译工程", className: "is-text" },
] as const;

type UsageId = (typeof USAGE_META)[number]["id"];

function featureModelId(s: Settings, which: "lit" | "ocr" | "text"): string {
  if (which === "lit") return (s.translateModel || s.model || "").trim();
  if (which === "ocr") return (s.ocrTranslateModel || s.model || "").trim();
  return (s.textTranslateModel || s.model || "").trim();
}

function modelUsageIds(s: Settings, model: string): UsageId[] {
  const out: UsageId[] = [];
  if (s.model === model) out.push("chat");
  if (s.translateProvider === "llm" && featureModelId(s, "lit") === model) {
    out.push("lit");
  }
  if (s.ocrTranslateProvider === "llm" && featureModelId(s, "ocr") === model) {
    out.push("ocr");
  }
  if (s.textTranslateProvider === "llm" && featureModelId(s, "text") === model) {
    out.push("text");
  }
  return out;
}

function engineUsageIds(s: Settings, engineId: string): UsageId[] {
  const out: UsageId[] = [];
  if (s.translateProvider === engineId) out.push("lit");
  if (s.ocrTranslateProvider === engineId) out.push("ocr");
  if (s.textTranslateProvider === engineId) out.push("text");
  return out;
}

function UsageBadges({ ids }: { ids: UsageId[] }) {
  if (ids.length === 0) return null;
  return (
    <span className="settings-usage-row" aria-label="当前用途">
      {ids.map((id) => {
        const meta = USAGE_META.find((m) => m.id === id)!;
        return (
          <em
            key={id}
            className={`settings-usage-badge ${meta.className}`}
          >
            {meta.label}
          </em>
        );
      })}
    </span>
  );
}

function renderToastMessage(message: string): ReactNode {
  const parts = message.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={i}>{part.slice(2, -2)}</strong>;
    }
    return <span key={i}>{part}</span>;
  });
}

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
function MaxLengthInput({
  value,
  onCommit,
  min = 0,
  max = 50000,
}: {
  value: number;
  onCommit: (n: number) => void;
  min?: number;
  max?: number;
}) {
  const [draft, setDraft] = useState(() => String(value));
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!focusedRef.current) setDraft(String(value));
  }, [value]);

  const normalize = (raw: string, fallback: number) => {
    const trimmed = raw.trim();
    if (!trimmed) return fallback;
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
  };

  return (
    <input
      type="text"
      inputMode="numeric"
      autoComplete="off"
      spellCheck={false}
      value={draft}
      onFocus={() => {
        focusedRef.current = true;
      }}
      onChange={(e) => {
        const next = e.target.value;
        if (next === "" || /^\d+$/.test(next)) setDraft(next);
      }}
      onBlur={() => {
        focusedRef.current = false;
        const n = normalize(draft, value);
        setDraft(String(n));
        if (n !== value) onCommit(n);
      }}
    />
  );
}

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

function engineStatusMeta(
  keys: EngineKeysMap,
  id: string,
  result?: TestResult,
): { status: ConfigStatusKind; statusText: string } {
  const statusText = engineConfigStatusLabel(keys, id, result?.ok);
  if (statusText === "无需配置") return { status: "free", statusText };
  if (statusText === "连接正常") return { status: "ok", statusText };
  if (statusText === "已填写") return { status: "pending", statusText };
  return { status: "warn", statusText };
}

function ReplaceTable({
  title,
  hint,
  rows,
  onChange,
  showInfo,
  showEnabled,
}: {
  title: string;
  hint: string;
  rows: GlossaryEntry[];
  onChange: (rows: GlossaryEntry[]) => void;
  showInfo?: boolean;
  showEnabled?: boolean;
}) {
  const rowClass = [
    showEnabled ? "has-enabled" : "",
    showInfo ? "has-info" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="settings-rule-block">
      <div className="settings-rule-head">
        <h3>{title}</h3>
        <button
          type="button"
          className="settings-test-btn"
          onClick={() =>
            onChange([
              ...rows,
              {
                src: "",
                dst: "",
                info: "",
                enabled: true,
              },
            ])
          }
        >
          添加行
        </button>
      </div>
      <p className="hint">{hint}</p>
      {rows.length === 0 ? (
        <p className="hint">暂无条目</p>
      ) : (
        <div className="settings-rule-table-wrap">
          <table className={`settings-rule-table ${rowClass}`.trim()}>
            <thead>
              <tr>
                {showEnabled && <th className="settings-rule-enabled-col">启用</th>}
                <th>原文</th>
                <th>译文</th>
                {showInfo && <th>备注</th>}
                <th className="settings-rule-action-col" aria-label="操作" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr
                  key={i}
                  className={showEnabled && row.enabled === false ? "is-disabled" : undefined}
                >
                  {showEnabled && (
                    <td className="settings-rule-enabled-col">
                      <input
                        type="checkbox"
                        className="settings-rule-enable"
                        checked={row.enabled !== false}
                        data-tooltip={row.enabled === false ? "启用此术语" : "停用此术语"}
                        aria-label="启用此术语"
                        onChange={(e) => {
                          const next = [...rows];
                          next[i] = { ...next[i], enabled: e.target.checked };
                          onChange(next);
                        }}
                      />
                    </td>
                  )}
                  <td>
                    <input
                      value={row.src}
                      placeholder="原文"
                      onChange={(e) => {
                        const next = [...rows];
                        next[i] = { ...next[i], src: e.target.value };
                        onChange(next);
                      }}
                    />
                  </td>
                  <td>
                    <input
                      value={row.dst}
                      placeholder="译文"
                      onChange={(e) => {
                        const next = [...rows];
                        next[i] = { ...next[i], dst: e.target.value };
                        onChange(next);
                      }}
                    />
                  </td>
                  {showInfo && (
                    <td>
                      <input
                        value={row.info ?? ""}
                        placeholder="可选"
                        onChange={(e) => {
                          const next = [...rows];
                          next[i] = { ...next[i], info: e.target.value };
                          onChange(next);
                        }}
                      />
                    </td>
                  )}
                  <td className="settings-rule-action-col">
                    <button
                      type="button"
                      className="settings-rule-del"
                      data-tooltip="删除此行"
                      aria-label="删除此行"
                      onClick={() => onChange(rows.filter((_, j) => j !== i))}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5" />
                      </svg>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function RetainedSettingsTab({active,children}:{active:boolean;children:ReactNode}) {
  const [visited,setVisited]=useState(active);
  useEffect(()=>{if(active)setVisited(true);},[active]);
  return active||visited?<div className="settings-retained-tab" hidden={!active}>{children}</div>:null;
}

function foldServiceHeader(event: MouseEvent<HTMLDivElement>, toggle: () => void) {
  const target = event.target;
  if (target instanceof Element && event.currentTarget.contains(target) && !target.closest("button, input, select, a")) toggle();
}

export function SettingsView({
  settings,
  onSave,
  onNavigate,
  initialTab,
  active = true,
}: Props) {
  const settingsBody=useRef<HTMLDivElement>(null),scrollPositions=useRef<Partial<Record<SettingsTab,number>>>({});
  const [tab, setTab] = useState<SettingsTab>(initialTab ?? "general");
  useLayoutEffect(()=>{if(active&&settingsBody.current)settingsBody.current.scrollTop=scrollPositions.current[tab]||0;},[active,tab]);
  const unityPanelRef = useRef<UnitySettingsPanelHandle>(null);
  const pricingPanelRef = useRef<PricingPanelHandle>(null);
  const [pricingScrollbarHost, setPricingScrollbarHost] =
    useState<HTMLDivElement | null>(null);
  const [pricingDirty, setPricingDirty] = useState(false);
  const [unityDirty, setUnityDirty] = useState(false);
  const [unityTarget, setUnityTarget] = useState<UnitySettingsTarget>({
    hasGame: false,
    gameDir: "",
  });
  const [form, setForm] = useState<Settings>(() => withDefaults(settings));
  const [profiles, setProfiles] = useState<Record<string, ModelProfile>>(() =>
    loadLocalModelProfiles(),
  );
  const [vendorProfiles, setVendorProfiles] = useState<
    Record<string, VendorProfile>
  >(() => loadVendorProfiles());
  const [vendorModelsOverride, setVendorModelsOverride] =
    useState<VendorModelsOverride>({});
  const [addModelDraft, setAddModelDraft] = useState({
    model: "",
    label: "",
  });
  const activePresets = useMemo(
    () => effectivePresets(vendorModelsOverride),
    [vendorModelsOverride],
  );
  const [toast, setToast] = useState<{ message: string; ok: boolean } | null>(
    null,
  );
  const toastTimerRef = useRef<number | null>(null);
  const [customDraft, setCustomDraft] = useState("");
  const [chatModelSearch, setChatModelSearch] = useState("");
  const [pickingCustom, setPickingCustom] = useState(false);
  /** Concurrent in-flight test/refresh keys (multi-test allowed). */
  const [testingKeys, setTestingKeys] = useState<string[]>([]);
  const testingKeysRef = useRef<Set<string>>(new Set());
  const [testMsg, setTestMsgState] = useState<{
    llm?: TestResult;
    lit?: TestResult;
    litLlm?: TestResult;
    ocr?: TestResult;
    ocrLlm?: TestResult;
    text?: TestResult;
    textLlm?: TestResult;
  }>(() => readSectionTestResults());
  const [cardTestMsg, setCardTestMsgState] = useState<
    Record<string, TestResult>
  >(() => readCardTestResults());
  const [modelTestStatus, setModelTestStatus] = useState<Record<string, string>>({});
  const [batchProgress, setBatchProgress] = useState<Record<string, string>>(
    {},
  );
  const [generalOpen, setGeneralOpen] = useState({
    proxy: true,
    llm: true,
    local: true,
    engine: true,
  });
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);
  const [ollamaOpen, setOllamaOpen] = useState(true);
  const [ollamaDirectory, setOllamaDirectory] = useState(() => localStorage.getItem("llmchat-ollama-directory") || "");
  const [ollamaDirectories, setOllamaDirectories] = useState<string[]>(() => {
    let stored: unknown;
    try { stored = JSON.parse(localStorage.getItem("llmchat-ollama-directories") || "[]"); } catch { stored = []; }
    const paths = [localStorage.getItem("llmchat-ollama-directory") || "", ...(Array.isArray(stored) ? stored.filter((path): path is string => typeof path === "string") : [])];
    return uniqueModelDirectories(paths);
  });
  const [ollamaPathBusy, setOllamaPathBusy] = useState(false);
  const [searchingModelDirectories, setSearchingModelDirectories] = useState(false);
  const directorySearchInFlight = useRef(false);
  const updateOllamaDirectories = (paths: string[], removed = "") => setOllamaDirectories(previous => {
    const next = uniqueModelDirectories([...previous.filter(path => !removed || modelDirectoryKey(path) !== modelDirectoryKey(removed)), ...paths]);
    localStorage.setItem("llmchat-ollama-directories", JSON.stringify(next));
    return next;
  });
  const discoverModelDirectories = async () => {
    if (directorySearchInFlight.current) return;
    directorySearchInFlight.current = true;
    setSearchingModelDirectories(true);
    try {
      const result = await api.ollamaDirectories();
      updateOllamaDirectories(result.directories);
    } catch (error) { notify(error instanceof Error ? error.message : String(error), false); }
    finally {
      directorySearchInFlight.current = false;
      setSearchingModelDirectories(false);
    }
  };
  const validateOllamaDirectory = async (directory: string) => {
    const path = directory.trim();
    if (!path) { setOllamaDirectory(""); localStorage.removeItem("llmchat-ollama-directory"); return ""; }
    setOllamaPathBusy(true);
    try {
      const result = await api.ollamaDirectories(path);
      if (!result.valid) {
        updateOllamaDirectories([], path);
        setOllamaDirectory("");
        localStorage.removeItem("llmchat-ollama-directory");
        setOllamaModels([]);
        notify(`${result.error || "目录无效"} 已从候选中移除：${path}`, false);
        return null;
      }
      const canonical = result.directories[0];
      updateOllamaDirectories([canonical], path);
      setOllamaDirectory(canonical);
      localStorage.setItem("llmchat-ollama-directory", canonical);
      setOllamaModels([]);
      return canonical;
    } finally { setOllamaPathBusy(false); }
  };
  const selectOllamaDirectory = async (path: string) => {
    try { await validateOllamaDirectory(path); }
    catch (error) { notify(error instanceof Error ? error.message : String(error), false); }
  };
  const [ollamaUrl, setOllamaUrl] = useState(() => localStorage.getItem("llmchat-ollama-url") || "http://127.0.0.1:11434/v1/chat/completions");
  const [savedOllamaUrl, setSavedOllamaUrl] = useState(ollamaUrl);
  const [ollamaContext, setOllamaContext] = useState(() => String(loadOllamaContext()));
  const [savedOllamaContext, setSavedOllamaContext] = useState(loadOllamaContext);
  const [llamaUrl, setLlamaUrl] = useState(loadLlamaCppUrl);
  const [llamaOpen, setLlamaOpen] = useState(false);
  const [llamaBusy, setLlamaBusy] = useState(false);
  const [llamaDirectory, setLlamaDirectory] = useState(() => localStorage.getItem(llamaCppDirectoryKey) ?? ollamaDirectory);
  const [llamaContext, setLlamaContext] = useState(() => localStorage.getItem(llamaCppContextKey) || "8192");
  const [llamaSlots, setLlamaSlots] = useState(loadLlamaCppSlots);
  const [savedLlama, setSavedLlama] = useState(() => ({ apiUrl: llamaUrl, directory: llamaDirectory, context: llamaContext, slots: llamaSlots }));
  const [localModelSettings, setLocalModelSettings] = useState<{ engine: "Ollama" | "llama.cpp"; model: string } | null>(null);
  const [llamaSkipped, setLlamaSkipped] = useState<string[]>([]);
  const llamaEntries = Object.keys(profiles).filter(model => isLlamaCppProfile(model, profiles[model])).sort(compareModelLabels);
  const llamaDirty = llamaUrl.trim() !== savedLlama.apiUrl || llamaDirectory !== savedLlama.directory ||
    llamaContext !== savedLlama.context || llamaSlots !== savedLlama.slots;
  const readLlamaCatalog = () => {
    if (!isTauri()) return;
    return invoke<LlamaCppCatalog>("llama_cpp_catalog", { directory: llamaDirectory });
  };
  const validatedLlamaContext = () => {
    const size = Number(llamaContext);
    if (!llamaContext.trim() || !validLlamaCppContext(size))
      throw new Error(`每槽上下文长度请填写 0 或 1024–${maxLlamaCppContext} 之间的整数`);
    return size;
  };
  const storeLlamaSettings = (apiUrl: string, size: number) => {
    localStorage.setItem(llamaCppDirectoryKey, llamaDirectory);
    localStorage.setItem(llamaCppContextKey, String(size));
    localStorage.setItem(llamaCppSlotsKey, String(llamaSlots));
    localStorage.setItem("llmchat-llama-cpp-url", apiUrl);
    setLlamaUrl(apiUrl);
    setLlamaContext(String(size));
    setSavedLlama({ apiUrl, directory: llamaDirectory, context: String(size), slots: llamaSlots });
  };
  const saveLlama = async () => {
    if (!llamaDirty) return;
    setLlamaBusy(true);
    try {
      const apiUrl = localLlamaCppUrl(llamaUrl);
      const size = validatedLlamaContext();
      const catalog = await readLlamaCatalog();
      setLlamaSkipped(catalog?.skipped ?? []);
      storeLlamaSettings(apiUrl, size);
      notify("llama.cpp 设置已保存，下次启动或重启时生效");
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), false);
    } finally { setLlamaBusy(false); }
  };
  const refreshLlama = async () => {
    setLlamaBusy(true);
    try {
      const catalog = await readLlamaCatalog();
      setLlamaSkipped(catalog?.skipped ?? []);
      const restart = catalog?.models.length ? async (apiUrl: string) => {
        const contextSize = validatedLlamaContext();
        if (!await confirmAction({
          title: "重启 llama.cpp 服务",
          description: "模型目录里有新模型。重启会中断正在使用 llama.cpp 的请求，并应用当前槽数和每槽上下文。",
          confirmLabel: "重启服务",
        })) return false;
        await startLlamaCppService({ port: Number(new URL(apiUrl).port), directory: llamaDirectory, contextSize, slots: llamaSlots, restart: true });
        storeLlamaSettings(apiUrl, contextSize);
        return true;
      } : undefined;
      const { apiUrl, imported, skipped, profiles: next, served, pending, restarted } = await refreshLlamaCppModels(llamaUrl, catalog, restart);
      setProfiles(next);
      if (imported.length) {
        setLlamaUrl(apiUrl);
        setSavedLlama(previous => ({ ...previous, apiUrl }));
      }
      const conflicts = skipped.length ? "；同名模型保留原服务：" + skipped.join("、") : "";
      const state = pending ? `；${restarted ? "重启后仍有" : "还有"} ${pending} 个目录模型待服务加载` : !served ? "；启动服务后可用" : "";
      notify(`llama.cpp ${restarted ? "已重启并" : "已"}读取 ${imported.length} 个模型${state}${conflicts}`, !!imported.length && !pending);
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), false);
    } finally { setLlamaBusy(false); }
  };
  const ollamaDirty = ollamaUrl.trim() !== savedOllamaUrl.trim() || !ollamaContext.trim() || Number(ollamaContext) !== savedOllamaContext;
  const isOllamaModel = (model: string) => {
    if (isLlamaCppProfile(model, profiles[model])) return false;
    const url = profiles[model]?.apiUrl?.trim();
    return ollamaModels.includes(model) || !!url && (
      url === ollamaUrl.trim() || url === localStorage.getItem("llmchat-ollama-url") || url.includes(":11434/")
    );
  };
  const ollamaEntries = Object.keys(profiles).filter(model => !vendorOfModel(model, activePresets) && isOllamaModel(model))
    .sort(compareModelLabels);
  const validatedOllamaUrl = () => {
    const value = ollamaUrl.trim();
    try {
      const endpoint = new URL(value);
      if (endpoint.protocol === "http:" || endpoint.protocol === "https:") return value;
    } catch { /* Report the same actionable message for malformed URLs. */ }
    throw new Error("请填写完整的 HTTP 或 HTTPS Ollama 服务地址");
  };
  const saveOllama = async () => {
    if (!ollamaDirty || ollamaPathBusy || ollamaBusy) return;
    try {
      validatedOllamaUrl();
      const contextLength = Number(ollamaContext);
      if (!ollamaContext.trim() || !validOllamaContext(contextLength)) throw new Error(`上下文长度请填 0 或 1024–${maxOllamaContext} 之间的整数`);
      if (await validateOllamaDirectory(ollamaDirectory) === null) return;
      localStorage.setItem("llmchat-ollama-url", ollamaUrl.trim());
      const next = loadLocalModelProfiles();
      for (const model of ollamaEntries)
        if (next[model] && !isLlamaCppProfile(model, next[model])) next[model] = { ...next[model], apiUrl: ollamaUrl.trim() };
      saveLocalModelProfiles(next); setProfiles(next);
      saveOllamaContext(contextLength);
      setSavedOllamaContext(contextLength);
      setSavedOllamaUrl(ollamaUrl.trim());
      showAppNotice(contextLength === savedOllamaContext ? "Ollama 设置已保存" : "上下文长度已保存，下次请求生效，无需重启 Ollama");
    } catch (error) { notify(error instanceof Error ? error.message : String(error), false); }
  };
  const [ollamaBusy, setOllamaBusy] = useState(false);
  const ollamaRefreshInFlight = useRef(false);
  const lastOllamaCatalog = useRef("");
  const refreshOllama = async () => {
    if (ollamaRefreshInFlight.current) return;
    ollamaRefreshInFlight.current = true;
    setOllamaBusy(true);
    try {
      const directory = await validateOllamaDirectory(ollamaDirectory);
      if (directory === null) return;
      const endpoint = validatedOllamaUrl();
      const models = [...new Set(await api.listOllamaModels(directory, endpoint))].sort();
      setOllamaModels(models);
      const current = loadLocalModelProfiles();
      const next = { ...current };
      for (const model of models) {
        if (!isLlamaCppProfile(model, next[model]) && !vendorOfModel(model, activePresets) && (!next[model]?.apiUrl || isOllamaModel(model)))
          next[model] = { apiUrl: endpoint, apiKey: "" };
      }
      const changedProfiles = JSON.stringify(next) !== JSON.stringify(current);
      if (changedProfiles) saveLocalModelProfiles(next);
      setProfiles(next);
      localStorage.setItem("llmchat-ollama-url", endpoint);
      setSavedOllamaUrl(endpoint);
      const catalog = JSON.stringify([directory, endpoint, models]);
      if (changedProfiles || lastOllamaCatalog.current !== catalog) {
        notify(models.length ? "已更新 Ollama 模型列表，共 " + models.length + " 个" : "未找到已安装的 Ollama 模型");
      } else {
        showAppNotice("Ollama 模型列表无变化");
      }
      lastOllamaCatalog.current = catalog;
    } catch (error) {
      lastOllamaCatalog.current = "";
      notify(error instanceof Error ? error.message : String(error), false);
    } finally {
      ollamaRefreshInFlight.current = false;
      setOllamaBusy(false);
    }
  };
  const testOllamaModels = async () => {
    const key = "ollama-all";
    if (!beginTest(key)) return;
    try {
      for (const model of ollamaEntries) await testOneModel(model);
    } finally { endTest(key); }
  };
  const testLlamaModels = async () => {
    const key = "llama-all";
    if (!beginTest(key)) return;
    try { for (const model of llamaEntries) await testOneModel(model); }
    finally { endTest(key); }
  };
  const toggleGeneral = (key: keyof typeof generalOpen) => {
    setGeneralOpen((prev) => ({ ...prev, [key]: !prev[key] }));
  };
  type PromptTab =
    | "plain"
    | "mtool"
    | "subtitle"
    | "subtitleRetime";
  const [promptTab, setPromptTab] = useState<PromptTab>("plain");
  const [expandedEngine, setExpandedEngine] = useState<TranslateProvider | null>(
    null,
  );
  const [panelSnap, setPanelSnap] = useState<{
    kind: "vendor" | "model" | "engine";
    id: string;
    apiUrl?: string;
    apiKey?: string;
    engineRow?: Partial<
      Record<"appId" | "secret" | "apiKey" | "note", string>
    >;
  } | null>(null);
  const [litClassicProvider, setLitClassicProvider] = useState<TranslateProvider>(
    () => {
      const p = normalizeProvider(settings.translateProvider);
      return p === "llm" ? "bing" : p;
    },
  );
  const [ocrClassicProvider, setOcrClassicProvider] = useState<TranslateProvider>(
    () => {
      const p = normalizeProvider(settings.ocrTranslateProvider || "bing");
      return p === "llm" ? "bing" : p;
    },
  );
  const [textClassicProvider, setTextClassicProvider] =
    useState<TranslateProvider>(() => {
      const p = normalizeProvider(settings.textTranslateProvider || "llm");
      return p === "llm" ? "bing" : p;
    });
  const [expandedModel, setExpandedModel] = useState<string | null>(null);
  const [expandedVendor, setExpandedVendor] = useState<string | null>(null);
  const [modelDraft, setModelDraft] = useState({ apiUrl: "", apiKey: "" });
  const [saving, setSaving] = useState(false);
  const [panelSaving, setPanelSaving] = useState(false);
  const { status: ocrModelStatus, error: ocrStatusError, refresh: refreshOcrModelStatus, ensure: ensureOcrMode, remove: removeOcrMode } = useOcrModels();
  const [ocrModelBusy, setOcrModelBusy] = useState<
    OcrMode | `remove-${Exclude<OcrMode, "fast">}` | null
  >(null);
  const [ocrUninstallConfirm, setOcrUninstallConfirm] = useState<{
    mode: Exclude<OcrMode, "fast">;
  } | null>(null);
  const prevModelRef = useRef(form.model);
  const customInputRef = useRef<HTMLInputElement>(null);
  const formRef = useRef(form);
  const persistLockRef = useRef(false);
  const settingsRef = useRef(settings);
  formRef.current = form;
  settingsRef.current = settings;

  const notify = (message: string, ok = true) => {
    setToast({ message, ok });
    writeOutput(["设置", TAB_LABELS[tab]], message, ok ? "success" : "error");
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 2800);
  };

  const isTesting = (key: string) =>
    testingKeysRef.current.has(key) || testingKeys.includes(key);

  /** Start a concurrent test slot; returns false if already running. */
  const beginTest = (key: string): boolean => {
    if (testingKeysRef.current.has(key)) return false;
    testingKeysRef.current.add(key);
    setTestingKeys([...testingKeysRef.current]);
    return true;
  };

  const endTest = (key: string) => {
    if (!testingKeysRef.current.has(key)) return;
    testingKeysRef.current.delete(key);
    setTestingKeys([...testingKeysRef.current]);
  };

  const isCardTesting = (key: string) => isTesting(key);

  const setTestMsg: typeof setTestMsgState = (updater) => {
    setTestMsgState((prev) => {
      const next =
        typeof updater === "function"
          ? (
              updater as (
                p: typeof prev,
              ) => typeof prev
            )(prev)
          : updater;
      writeSectionTestResults(next);
      return next;
    });
  };

  const setCardTestMsg: typeof setCardTestMsgState = (updater) => {
    setCardTestMsgState((prev) => {
      const next =
        typeof updater === "function"
          ? (
              updater as (
                p: Record<string, TestResult>,
              ) => Record<string, TestResult>
            )(prev)
          : updater;
      writeCardTestResults(next);
      return next;
    });
  };

  const engineKeys = useMemo(
    () => parseEngineKeys(form.translateEngineKeys),
    [form.translateEngineKeys],
);
  const panelDirty = (() => {
    if (pickingCustom || expandedModel === CUSTOM_MODEL) return !!customDraft.trim();
    if (!panelSnap) return false;
    if (panelSnap.kind === "engine") {
      const saved = parseEngineKeys(settings.translateEngineKeys)[panelSnap.id] || {};
      const draft = engineKeys[panelSnap.id] || {};
      return (["appId", "secret", "apiKey", "note"] as const).some(key => (draft[key] || "") !== (saved[key] || ""));
    }
    return modelDraft.apiUrl !== (panelSnap.apiUrl || "") || modelDraft.apiKey !== (panelSnap.apiKey || "");
  })();
  const setEngineKeyField = (
    engineId: string,
    field: "appId" | "secret" | "apiKey" | "note",
    value: string,
  ) => {
    if (field !== "note" && value !== (engineKeys[engineId]?.[field] || "")) {
      setCardTestMsg((previous) => {
        const next = { ...previous };
        delete next[`engine:${engineId}`];
        return next;
      });
    }
    const next: EngineKeysMap = {
      ...engineKeys,
      [engineId]: { ...(engineKeys[engineId] || {}), [field]: value },
    };
    setForm({ ...form, translateEngineKeys: stringifyEngineKeys(next) });
  };

  const onEngineCardClick = (id: TranslateProvider) => {
    setExpandedEngine((cur) => {
      if (cur === id) {
        setPanelSnap(null);
        return null;
      }
      const keys = parseEngineKeys(form.translateEngineKeys);
      setPanelSnap({
        kind: "engine",
        id,
        engineRow: { ...(keys[id] || {}) },
      });
      return id;
    });
    setExpandedModel(null);
    setExpandedVendor(null);
  };

  const vendorsWithCurrent = (): Record<string, VendorProfile> => {
    const next = { ...vendorProfiles };
    const chatVendor = vendorOfModel(form.model, activePresets);
    if (chatVendor) {
      next[chatVendor] = { apiUrl: form.apiUrl, apiKey: form.apiKey };
    }
    return next;
  };

  const localsWithCurrent = (): Record<string, ModelProfile> => {
    const next = { ...profiles };
    if (!vendorOfModel(form.model, activePresets) && form.model) {
      next[form.model] = { ...next[form.model], apiUrl: form.apiUrl, apiKey: form.apiKey };
    }
    return next;
  };

  const profilesWithCurrent = () => localsWithCurrent();

  const vendorConfigured = (group: string) => {
    const v = vendorsWithCurrent()[group];
    return !!(v?.apiKey || "").trim();
  };

  const modelConfigured = (model: string) => {
    const vendor = vendorOfModel(model, activePresets);
    if (vendor) return vendorConfigured(vendor);
    if (model === form.model) return !!(form.apiUrl || "").trim();
    return !!(profiles[model]?.apiUrl || "").trim();
  };

  const credsForModel = (model: string) => {
    if (model === form.model) {
      return { apiUrl: form.apiUrl, apiKey: form.apiKey };
    }
    return resolveModelApi(
      model,
      localsWithCurrent(),
      vendorsWithCurrent(),
      activePresets,
    );
  };

  const credsForVendor = (group: string) => {
    if (vendorOfModel(form.model, activePresets) === group) {
      return { apiUrl: form.apiUrl, apiKey: form.apiKey };
    }
    const v = vendorProfiles[group];
    return {
      apiUrl: (v?.apiUrl || "").trim() || defaultApiUrlForVendor(group),
      apiKey: v?.apiKey ?? "",
    };
  };

  const reloadVendorModels = async () => {
    try {
      const res = await api.getVendorModels();
      const vendors = res.vendors || {};
      setVendorModelsOverride(vendors);
      setVendorModelsOverrideCache(vendors);
    } catch {
      // keep built-in presets when backend unavailable
    }
  };

  useEffect(() => {
    void reloadVendorModels();
  }, []);


  useEffect(() => {
    if (persistLockRef.current) return;
    const next = withDefaults(settings);
    setForm(next);
    formRef.current = next;
    setProfiles(loadLocalModelProfiles());
    let vendors = loadVendorProfiles();
    const chatVendor = vendorOfModel(next.model, activePresets);
    if (chatVendor && (next.apiKey || "").trim()) {
      vendors = {
        ...vendors,
        [chatVendor]: {
          apiUrl: (next.apiUrl || "").trim() || defaultApiUrlForVendor(chatVendor),
          apiKey: next.apiKey,
        },
      };
      saveVendorProfiles(vendors);
    }
    setVendorProfiles(vendors);
    prevModelRef.current = settings.model;
    setPickingCustom(false);
    setCustomDraft("");
    const classic =
      next.translateProvider === "llm" ? "bing" : next.translateProvider;
    setLitClassicProvider(classic);
    const ocrClassic =
      next.ocrTranslateProvider === "llm" ? "bing" : next.ocrTranslateProvider;
    setOcrClassicProvider(ocrClassic);
    const textClassic =
      next.textTranslateProvider === "llm"
        ? "bing"
        : next.textTranslateProvider;
    setTextClassicProvider(textClassic);
  }, [settings]);

  const prepareForm = (base: Settings): Settings => {
    const projectsDir =
      base.textProjectsDir.trim() ||
      base.textProjectsDirResolved ||
      (base.dataDir ? `${base.dataDir}\\text-projects` : "");
    return {
      ...base,
      ocrTranslateSource:
        base.ocrTranslateSource || ocrLangToTranslateSource(base.ocrLang),
      textProjectsDir: projectsDir,
    };
  };

  const mergeTabIntoSettings = (prepared: Settings, which: SettingsTab) => {
    const merged: Settings = { ...withDefaults(settingsRef.current) };
    for (const key of TAB_FIELDS[which]) {
      (merged as Record<string, unknown>)[key] = (
        prepared as Record<string, unknown>
      )[key];
    }
    if (which === "image") {
      merged.ocrTranslateSource = prepared.ocrTranslateSource;
    }
    if (which === "text") {
      merged.textProjectsDir = prepared.textProjectsDir;
      merged.textProjectsDirResolved = prepared.textProjectsDirResolved;
    }
    merged.dataDir = prepared.dataDir ?? merged.dataDir;
    return merged;
  };

  const tabIsDirty = (which: SettingsTab, snapshot: Settings) => {
    if (which === "unity" || which === "pricing") return false;
    const base = prepareForm(withDefaults(settingsRef.current));
    const prepared = prepareForm(snapshot);
    return TAB_FIELDS[which].some((key) => {
      const a = (prepared as Record<string, unknown>)[key];
      const b = (base as Record<string, unknown>)[key];
      return JSON.stringify(a ?? null) !== JSON.stringify(b ?? null);
    });
  };

  const currentPageDirty =
    tab === "pricing"
      ? pricingDirty
      : tab === "unity"
        ? unityDirty
        : tabIsDirty(tab, form);

  const persistTab = async (
    nextForm: Settings,
    which: SettingsTab,
    successMsg?: string | null,
  ) => {
    const prepared = prepareForm(nextForm);
    const toSave = mergeTabIntoSettings(prepared, which);
    if (which === "general" || which === "chat") {
      const chatVendor = vendorOfModel(prepared.model, activePresets);
      if (chatVendor) {
        const nextVendors = {
          ...vendorProfiles,
          [chatVendor]: {
            apiUrl: prepared.apiUrl,
            apiKey: prepared.apiKey,
          },
        };
        setVendorProfiles(nextVendors);
        saveVendorProfiles(nextVendors);
      } else if (prepared.model) {
        const nextProfiles = {
          ...profiles,
          [prepared.model]: {
            apiUrl: prepared.apiUrl,
            apiKey: prepared.apiKey,
          },
        };
        setProfiles(nextProfiles);
        saveLocalModelProfiles(nextProfiles);
      }
    }
    persistLockRef.current = true;
    setSaving(true);
    try {
      await onSave(toSave);
      settingsRef.current = toSave;
      const kept = {
        ...prepared,
        textProjectsDir:
          toSave.textProjectsDir ||
          prepared.textProjectsDirResolved ||
          prepared.textProjectsDir,
        textProjectsDirResolved:
          toSave.textProjectsDirResolved || prepared.textProjectsDirResolved,
        dataDir: toSave.dataDir || prepared.dataDir,
      };
      // Keep other tabs' local edits; sync saved tab + resolved paths.
      setForm((prev) => {
        const next = { ...prev };
        for (const key of TAB_FIELDS[which]) {
          (next as Record<string, unknown>)[key] = (
            kept as Record<string, unknown>
          )[key];
        }
        next.textProjectsDir = kept.textProjectsDir;
        next.textProjectsDirResolved = kept.textProjectsDirResolved;
        next.dataDir = kept.dataDir;
        formRef.current = next;
        return next;
      });
      if (successMsg) notify(successMsg);
      return toSave;
    } catch (e) {
      notify(e instanceof Error ? e.message : "保存失败", false);
      throw e;
    } finally {
      setSaving(false);
      window.setTimeout(() => {
        persistLockRef.current = false;
      }, 0);
    }
  };

  const saveCurrentPage = async () => {
    if (!currentPageDirty || saving) return;
    if (tab === "unity") {
      setSaving(true);
      try {
        await unityPanelRef.current?.save();
      } finally {
        setSaving(false);
      }
      return;
    }
    if (tab === "pricing") {
      setSaving(true);
      try {
        await pricingPanelRef.current?.save();
      } catch (e) {
        notify(toFriendlyError(e, "保存价目表失败"), false);
      } finally {
        setSaving(false);
      }
      return;
    }
    await persistTab(
      formRef.current,
      tab,
      `已保存「${TAB_LABELS[tab]}」设置`,
    );
  };

  const discardPricingChanges = async () => {
    if (!pricingPanelRef.current?.isDirty()) {
      notify("当前没有未保存的修改");
      return;
    }
    if (!await confirmAction({
      title: "放弃价目表修改",
      description: "未保存的价目表改动将丢失。",
      confirmLabel: "放弃修改", tone: "danger",
    })) return;
    setSaving(true);
    try {
      await pricingPanelRef.current.discard();
    } catch (e) {
      notify(toFriendlyError(e, "取消修改失败"), false);
    } finally {
      setSaving(false);
    }
  };

  const autoSaveTab = (
    nextForm: Settings,
    which: SettingsTab = tab,
    successMsg: string | null = "已自动保存",
  ) => {
    formRef.current = nextForm;
    if (persistLockRef.current) return;
    if (!tabIsDirty(which, nextForm)) return;
    void persistTab(nextForm, which, successMsg);
  };

  const commitForm = (
    next: Settings,
    autoSave = true,
    successMsg?: string | null,
  ) => {
    formRef.current = next;
    setForm(next);
    if (autoSave) {
      autoSaveTab(
        next,
        tab,
        successMsg === undefined ? "已自动保存" : successMsg,
      );
    }
  };


  const chooseOcrMode = async (
    mode: OcrMode,
    context: "literature" | "image",
  ) => {
    if (ocrModelBusy) return;
    const modeField = context === "literature" ? "ocrMode" : "imageOcrMode";
    if (mode === "fast") {
      commitForm({ ...formRef.current, [modeField]: mode });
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
    commitForm({ ...formRef.current, [modeField]: mode });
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


  const selectTab = (next: SettingsTab) => {
    if (next === tab) return;
    const current = formRef.current;
    if (tabIsDirty(tab, current)) {
      void (async () => {
        try {
          await persistTab(current, tab, null);
          setTab(next);
        } catch {
          /* keep current tab on failure */
        }
      })();
      return;
    }
    setTab(next);
  };

  const onSettingsAutoSave = (
    e: ChangeEvent<HTMLElement> | FocusEvent<HTMLElement>,
  ) => {
    const el = e.target as HTMLElement;
    if (el.closest(".settings-engine-panel, .storage-panel")) return;
    if (e.type === "change") {
      if (el.tagName !== "SELECT") return;
      window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => {
          autoSaveTab(formRef.current, tab);
        });
      });
      return;
    }
    if (e.type === "blur") {
      if (el.tagName !== "INPUT" && el.tagName !== "TEXTAREA") return;
      const input = el as HTMLInputElement;
      if (input.type === "checkbox" || input.type === "radio") return;
      window.requestAnimationFrame(() => {
        autoSaveTab(formRef.current, tab);
      });
    }
  };

  const customModels = useMemo(() => {
    const fromProfiles = Object.keys(profiles).filter(model => !vendorOfModel(model, activePresets));
    const extra = form.model && !vendorOfModel(form.model, activePresets) && !fromProfiles.includes(form.model) ? [form.model] : [];
    return [...new Set([...fromProfiles, ...extra])].sort();
  }, [form.model, profiles, activePresets]);

  const ocrSource = form.ocrTranslateSource || "en";
  const litClassicEngines = useMemo(
    () =>
      sortedClassicEngines(
        form.translateSource,
        form.translateTarget,
        engineKeys,
      ),
    [form.translateSource, form.translateTarget, engineKeys],
  );
  const catalogEngines = useMemo(() => classicEngines(TRANSLATE_ENGINES), []);
  const textClassicEngines = useMemo(
    () =>
      sortedClassicEngines(
        form.textTranslateSource,
        form.textTranslateTarget,
        engineKeys,
      ),
    [form.textTranslateSource, form.textTranslateTarget, engineKeys],
  );
  const ocrClassicEngines = useMemo(
    () =>
      sortedClassicEngines(ocrSource, form.ocrTranslateTarget, engineKeys),
    [ocrSource, form.ocrTranslateTarget, engineKeys],
  );

  const selectedEngine = getEngineInfo(
    form.translateProvider === "llm"
      ? litClassicProvider
      : form.translateProvider,
  );
  const selectedTextEngine = getEngineInfo(
    form.textTranslateProvider === "llm"
      ? textClassicProvider
      : form.textTranslateProvider,
  );
  const selectedOcrEngine = getEngineInfo(
    form.ocrTranslateProvider === "llm"
      ? ocrClassicProvider
      : form.ocrTranslateProvider,
  );
  const litUsesLlm = form.translateProvider === "llm";
  const ocrUsesLlm = form.ocrTranslateProvider === "llm";
  const textUsesLlm = form.textTranslateProvider === "llm";
  const showChunkOption =
    !litUsesLlm &&
    !!selectedEngine &&
    selectedEngine.supportsChunk;
  const showOcrChunkOption =
    !ocrUsesLlm &&
    !!selectedOcrEngine &&
    selectedOcrEngine.supportsChunk;

  const glossaryRows = useMemo(
    () => parseJsonArray<GlossaryEntry>(form.textGlossary, []),
    [form.textGlossary],
  );
  const litGlossaryRows = useMemo(
    () => parseJsonArray<GlossaryEntry>(form.translateGlossary, []),
    [form.translateGlossary],
  );
  const preRows = useMemo(
    () => parseJsonArray<ReplaceRule>(form.textPreReplace, []),
    [form.textPreReplace],
  );
  const postRows = useMemo(
    () => parseJsonArray<ReplaceRule>(form.textPostReplace, []),
    [form.textPostReplace],
  );

  const applyModel = (model: string, baseForm: Settings = form) => {
    const name = model.trim();
    if (!name) return baseForm;
    const prev = prevModelRef.current;
    const prevVendor = vendorOfModel(prev, activePresets);
    let nextVendors = { ...vendorProfiles };
    let nextLocals = { ...profiles };
    if (prevVendor) {
      nextVendors[prevVendor] = {
        apiUrl: baseForm.apiUrl,
        apiKey: baseForm.apiKey,
      };
    } else if (prev) {
      nextLocals[prev] = {
        ...nextLocals[prev],
        apiUrl: baseForm.apiUrl,
        apiKey: baseForm.apiKey,
      };
    }
    if (!activePresets.some((p) => p.model === name) && !nextLocals[name]) {
      nextLocals[name] = {
        apiUrl: baseForm.apiUrl,
        apiKey: baseForm.apiKey,
      };
    }
    const resolved = resolveModelApi(name, nextLocals, nextVendors, activePresets);
    setVendorProfiles(nextVendors);
    saveVendorProfiles(nextVendors);
    setProfiles(nextLocals);
    saveLocalModelProfiles(nextLocals);
    prevModelRef.current = name;
    setPickingCustom(false);
    setCustomDraft("");
    const next = {
      ...baseForm,
      model: name,
      apiUrl: resolved.apiUrl,
      apiKey: resolved.apiKey,
    };
    formRef.current = next;
    setForm(next);
    return next;
  };

  const selectedChatModels = chatModelChoices(form);
  const chatModelOptions = tab === "chat"
    ? chatModelCatalog(form, activePresets, localsWithCurrent(), vendorsWithCurrent()) : [];
  const visibleChatModels = chatModelOptions.filter(option =>
    `${option.label} ${option.id} ${option.provider}`.toLocaleLowerCase().includes(chatModelSearch.trim().toLocaleLowerCase()));
  const defaultChatOptions = chatModelOptions.filter(option => selectedChatModels.includes(option.id));
  const defaultChatModel = selectedChatModels.includes(form.model) ? form.model
    : defaultChatOptions.find(option => option.configured)?.id ?? "";
  const toggleChatModel = (model: string, checked: boolean) => {
    const selected = checked ? [...selectedChatModels, model] : selectedChatModels.filter(id => id !== model);
    if (!selected.length) return;
    const next = { ...form, chatModelChoices: JSON.stringify(selected) };
    const nextDefault = selected.includes(form.model) ? form.model
      : chatModelOptions.find(option => selected.includes(option.id) && option.configured)?.id;
    if (nextDefault && nextDefault !== form.model) applyModel(nextDefault, next);
    else commitForm(next, false);
  };

  const onVendorCardClick = (group: string) => {
    if (expandedVendor === group) {
      setExpandedVendor(null);
      setPanelSnap(null);
      return;
    }
    const creds = credsForVendor(group);
    setModelDraft({ apiUrl: creds.apiUrl, apiKey: creds.apiKey });
    setAddModelDraft({ model: "", label: "" });
    setExpandedVendor(group);
    setExpandedModel(null);
    setExpandedEngine(null);
    setPickingCustom(false);
    setPanelSnap({
      kind: "vendor",
      id: group,
      apiUrl: creds.apiUrl,
      apiKey: creds.apiKey,
    });
  };

  const onModelCardClick = (model: string) => {
    if (expandedModel === model) {
      setExpandedModel(null);
      setPanelSnap(null);
      return;
    }
    const creds = credsForModel(model);
    setModelDraft({ apiUrl: creds.apiUrl, apiKey: creds.apiKey });
    setExpandedModel(model);
    setExpandedVendor(null);
    setExpandedEngine(null);
    setPickingCustom(false);
    setPanelSnap({
      kind: "model",
      id: model,
      apiUrl: creds.apiUrl,
      apiKey: creds.apiKey,
    });
  };

  const commitCustomModel = () => {
    const name = customDraft.trim();
    if (!name) return;
    const nextProfiles = {
      ...profiles,
      [name]: {
        apiUrl: modelDraft.apiUrl,
        apiKey: modelDraft.apiKey,
      },
    };
    setProfiles(nextProfiles);
    saveLocalModelProfiles(nextProfiles);
    setExpandedModel(name);
    setExpandedVendor(null);
    setPickingCustom(false);
    setCustomDraft("");
    setPanelSnap({
      kind: "model",
      id: name,
      apiUrl: nextProfiles[name].apiUrl,
      apiKey: nextProfiles[name].apiKey,
    });
    setModelDraft({
      apiUrl: nextProfiles[name].apiUrl,
      apiKey: nextProfiles[name].apiKey,
    });
  };

  const savePanel = async () => {
    if (saving || panelSaving || !panelDirty) return;
    const snapModel = expandedModel;
    const snapVendor = expandedVendor;
    const snapEngine = expandedEngine;
    const addingCustom = pickingCustom || snapModel === CUSTOM_MODEL;
    const customName = customDraft.trim();
    let successMsg = "保存成功";
    let nextForm = form;
    let nextProfiles = { ...profiles };
    let nextVendors = { ...vendorProfiles };

    if (addingCustom && customName) {
      successMsg = `添加本地模型「${customName}」成功`;
      nextProfiles = {
        ...nextProfiles,
        [customName]: {
          apiUrl: modelDraft.apiUrl,
          apiKey: modelDraft.apiKey,
        },
      };
    } else if (snapVendor) {
      successMsg = `保存厂商「${snapVendor}」成功`;
      nextVendors = {
        ...nextVendors,
        [snapVendor]: {
          apiUrl: modelDraft.apiUrl,
          apiKey: modelDraft.apiKey,
        },
      };
      if (vendorOfModel(form.model, activePresets) === snapVendor) {
        nextForm = {
          ...form,
          apiUrl: modelDraft.apiUrl,
          apiKey: modelDraft.apiKey,
        };
      }
    } else if (snapModel && snapModel !== CUSTOM_MODEL) {
      const label =
        activePresets.find((p) => p.model === snapModel)?.label || snapModel;
      successMsg = `保存模型「${label}」成功`;
      nextProfiles = {
        ...nextProfiles,
        [snapModel]: {
          apiUrl: modelDraft.apiUrl,
          apiKey: modelDraft.apiKey,
        },
      };
      if (form.model === snapModel) {
        nextForm = {
          ...form,
          apiUrl: modelDraft.apiUrl,
          apiKey: modelDraft.apiKey,
        };
      }
    } else if (snapEngine) {
      const label = getEngineInfo(snapEngine)?.label || snapEngine;
      successMsg = `保存引擎「${label}」成功`;
    }

    setProfiles(nextProfiles);
    saveLocalModelProfiles(nextProfiles);
    setVendorProfiles(nextVendors);
    saveVendorProfiles(nextVendors);
    setForm(nextForm);

    setPanelSaving(true);
    try {
      await onSave(nextForm);
      notify(successMsg);
      if (addingCustom && customName) {
        setExpandedModel(customName);
        setPickingCustom(false);
        setCustomDraft("");
        setPanelSnap({
          kind: "model",
          id: customName,
          apiUrl: modelDraft.apiUrl,
          apiKey: modelDraft.apiKey,
        });
      } else if (snapVendor) {
        setPanelSnap({
          kind: "vendor",
          id: snapVendor,
          apiUrl: modelDraft.apiUrl,
          apiKey: modelDraft.apiKey,
        });
      } else if (snapModel && snapModel !== CUSTOM_MODEL) {
        setPanelSnap({
          kind: "model",
          id: snapModel,
          apiUrl: modelDraft.apiUrl,
          apiKey: modelDraft.apiKey,
        });
      } else if (snapEngine) {
        const keys = parseEngineKeys(nextForm.translateEngineKeys);
        setPanelSnap({
          kind: "engine",
          id: snapEngine,
          engineRow: { ...(keys[snapEngine] || {}) },
        });
      }
    } catch (e) {
      notify(e instanceof Error ? e.message : "保存失败", false);
    } finally {
      setPanelSaving(false);
    }
  };

  const cancelPanel = () => {
    if (!panelSnap) {
      setExpandedEngine(null);
      setExpandedModel(null);
      setExpandedVendor(null);
      setPickingCustom(false);
      return;
    }
    if (panelSnap.kind === "vendor") {
      const nextVendors = {
        ...vendorProfiles,
        [panelSnap.id]: {
          apiUrl: panelSnap.apiUrl || "",
          apiKey: panelSnap.apiKey || "",
        },
      };
      setVendorProfiles(nextVendors);
      saveVendorProfiles(nextVendors);
      if (vendorOfModel(form.model, activePresets) === panelSnap.id) {
        setForm({
          ...form,
          apiUrl: panelSnap.apiUrl || "",
          apiKey: panelSnap.apiKey || "",
        });
      }
      setModelDraft({
        apiUrl: panelSnap.apiUrl || "",
        apiKey: panelSnap.apiKey || "",
      });
      setExpandedVendor(null);
    } else if (panelSnap.kind === "model") {
      const nextProfiles = {
        ...profiles,
        [panelSnap.id]: {
          apiUrl: panelSnap.apiUrl || "",
          apiKey: panelSnap.apiKey || "",
        },
      };
      setProfiles(nextProfiles);
      saveLocalModelProfiles(nextProfiles);
      if (form.model === panelSnap.id) {
        setForm({
          ...form,
          apiUrl: panelSnap.apiUrl || "",
          apiKey: panelSnap.apiKey || "",
        });
      }
      setModelDraft({
        apiUrl: panelSnap.apiUrl || "",
        apiKey: panelSnap.apiKey || "",
      });
      setExpandedModel(null);
    } else {
      const keys = parseEngineKeys(form.translateEngineKeys);
      const next: EngineKeysMap = { ...keys };
      if (panelSnap.engineRow && Object.keys(panelSnap.engineRow).length > 0) {
        next[panelSnap.id] = { ...panelSnap.engineRow };
      } else {
        delete next[panelSnap.id];
      }
      setForm({
        ...form,
        translateEngineKeys: stringifyEngineKeys(next),
      });
      setExpandedEngine(null);
    }
    setPanelSnap(null);
    setPickingCustom(false);
  };

  const deleteLocalModel = async (model: string) => {
    const presetIds = new Set(activePresets.map((p) => p.model));
    if (presetIds.has(model)) return;

    const nextProfiles = { ...profiles };
    delete nextProfiles[model];

    let nextForm = { ...form };
    if (form.model === model) {
      const fallback =
        activePresets[0]?.model ||
        Object.keys(nextProfiles).find((m) => !presetIds.has(m)) ||
        "";
      const resolved = resolveModelApi(
        fallback,
        nextProfiles,
        vendorProfiles,
        activePresets,
      );
      nextForm = {
        ...form,
        model: fallback,
        apiUrl: resolved.apiUrl,
        apiKey: resolved.apiKey,
      };
      prevModelRef.current = fallback;
    }

    setProfiles(nextProfiles);
    saveLocalModelProfiles(nextProfiles);
    setForm(nextForm);
    setExpandedModel(null);
    setPanelSnap(null);
    setPickingCustom(false);
    setCustomDraft("");
    setCardTestMsg((m) => {
      const next = { ...m };
      delete next[`model:${model}`];
      return next;
    });

    try {
      await onSave(nextForm);
      notify(`删除本地模型「${model}」成功`);
    } catch (e) {
      notify(e instanceof Error ? e.message : "删除失败", false);
    }
  };

  const runTest = async (
    kind: "llm" | "lit" | "litLlm" | "ocr" | "ocrLlm" | "text" | "textLlm",
  ) => {
    if (!beginTest(kind)) return;
    setTestMsg((m) => ({ ...m, [kind]: undefined }));
    const t0 = performance.now();
    const ac = new AbortController();
    const timer = window.setTimeout(() => ac.abort(), 15000);
    let provider: TranslateProvider = "llm";
    try {
      let options: TranslateOptions;
      if (kind === "llm") {
        await onSave(form);
        if (!form.apiUrl.trim()) throw new Error("请先填写 API URL");
        options = { provider, source: "en", target: "zh-CN", apiUrl: form.apiUrl, apiKey: form.apiKey,
          model: form.model, maxLength: 32, autoChunk: false };
      } else {
        const configs = {
          lit: { field: "translateProvider", classic: litClassicProvider, remember: setLitClassicProvider,
            source: form.translateSource, target: form.translateTarget, model: form.translateModel,
            maxLength: form.translateMaxLength || 200, autoChunk: form.translateAutoChunk },
          ocr: { field: "ocrTranslateProvider", classic: ocrClassicProvider, remember: setOcrClassicProvider,
            source: form.ocrTranslateSource || "en", target: form.ocrTranslateTarget, model: form.ocrTranslateModel,
            maxLength: form.ocrTranslateMaxLength || 200, autoChunk: form.ocrTranslateAutoChunk },
          text: { field: "textTranslateProvider", classic: textClassicProvider, remember: setTextClassicProvider,
            source: form.textTranslateSource, target: form.textTranslateTarget, model: form.textTranslateModel,
            maxLength: 200, autoChunk: true },
        } as const;
        const feature = kind === "litLlm" ? "lit" : kind === "ocrLlm" ? "ocr" : kind === "textLlm" ? "text" : kind;
        const config = configs[feature];
        if (kind === feature) {
          const selected = form[config.field];
          provider = selected === "llm" ? config.classic : selected;
          config.remember(provider);
        }
        const nextForm = { ...form, [config.field]: provider };
        setForm(nextForm);
        await onSave(nextForm);
        options = { provider, source: config.source, target: config.target, maxLength: config.maxLength, autoChunk: config.autoChunk };
        if (kind !== feature) {
          const llm = resolveFeatureLlm(nextForm, config.model, profilesWithCurrent(), vendorsWithCurrent(), activePresets);
          if (!llm.apiUrl.trim()) throw new Error("请先在「通用」为所选模型填写 API URL");
          Object.assign(options, { apiUrl: llm.apiUrl, apiKey: llm.apiKey, model: llm.model, autoChunk: feature === "text" });
          if (feature === "text") options.prompt = nextForm.textTranslatePrompt;
          if (feature === "lit" && nextForm.translatePromptId !== GENERAL_PROMPT_ID &&
              nextForm.translatePrompt?.trim() && !nextForm.translatePrompt.includes("【内置，不可修改】"))
            options.prompt = nextForm.translatePrompt;
        }
      }
      const res = await settingsTranslate(kind === "llm" ? "ping" : "Hello", { signal: ac.signal }, options);
      if (!(res.translation || "").trim())
        throw new Error(kind === "lit" ? "引擎返回空译文，请换引擎或检查网络/代理" : "引擎返回空译文");
      const ms = Math.round(performance.now() - t0);
      setTestMsg((m) => ({
        ...m,
        [kind]: { ok: true, message: `连接正常 · 延迟 ${ms} ms` },
      }));
    } catch (e) {
      const ms = Math.round(performance.now() - t0);
      const aborted = ac.signal.aborted;
      let msg = toFriendlyError(e, "Test failed（测试失败）");
      if (aborted) {
        msg =
          provider === "google"
            ? "Timed out after 15s（连接超时；谷歌翻译在国内通常需要系统代理，建议改用 Bing/有道）"
            : "Timed out after 15s（连接超时，请检查网络或稍后重试）";
      } else if (
        provider === "google" &&
        /timeout|proxy|googleapis|无法连接|超时|代理/i.test(msg) &&
        !/（/.test(msg)
      ) {
        msg = `${msg}（谷歌翻译在国内通常需要系统代理）`;
      }
      setTestMsg((m) => ({
        ...m,
        [kind]: { ok: false, message: `${msg} · ${ms} ms` },
      }));
    } finally {
      window.clearTimeout(timer);
      endTest(kind);
    }
  };

  const testOneVendor = async (group: string) => {
    const models = activePresets.filter((p) => p.group === group);
    const model =
      models.find((m) => m.model === form.model)?.model ||
      models[0]?.model ||
      "";
    if (!model) return;
    const key = `vendor:${group}`;
    if (!beginTest(key)) return;
    setCardTestMsg((m) => {
      const next = { ...m };
      delete next[key];
      return next;
    });
    const t0 = performance.now();
    const ac = new AbortController();
    const timer = window.setTimeout(() => ac.abort(), 15000);
    try {
      const creds = expandedVendor === group ? modelDraft : credsForVendor(group);
      if (!creds.apiUrl.trim()) {
        throw new Error("请先填写 API URL");
      }
      const res = await settingsTranslate("ping", { signal: ac.signal }, {
        provider: "llm",
        source: "en",
        target: "zh-CN",
        apiUrl: creds.apiUrl,
        apiKey: creds.apiKey,
        model,
        maxLength: 32,
        autoChunk: false,
      });
      if (!(res.translation || "").trim()) {
        throw new Error("引擎返回空译文");
      }
      const ms = Math.round(performance.now() - t0);
      notify(group + " 连接正常 · " + ms + " ms");
      setCardTestMsg((m) => ({
        ...m,
        [key]: { ok: true, message: `连接正常 · ${ms} ms` },
      }));
    } catch (e) {
      const ms = Math.round(performance.now() - t0);
      const msg = ac.signal.aborted
        ? "连接超时"
        : toFriendlyError(e, "测试失败");
      notify(group + " · " + msg, false);
      setCardTestMsg((m) => ({
        ...m,
        [key]: { ok: false, message: `${msg} · ${ms} ms` },
      }));
    } finally {
      window.clearTimeout(timer);
      endTest(key);
    }
  };

  const testOneModel = async (model: string) => {
    const key = `model:${model}`;
    if (!beginTest(key)) return;
    setCardTestMsg((m) => {
      const next = { ...m };
      delete next[key];
      return next;
    });
    const local = !!profiles[model] && !vendorOfModel(model, activePresets);
    const ollama = isOllamaModel(model);
    const llama = isLlamaCppProfile(model, profiles[model]);
    const llamaVision = llama && profiles[model]?.vision;
    const t0 = performance.now();
    const ac = new AbortController();
    const timer = window.setTimeout(() => ac.abort(), ollama ? 310000 : local ? 120000 : 15000);
    try {
      const creds = isOllamaModel(model) ? { apiUrl: ollamaUrl.trim(), apiKey: "" } : expandedModel === model ? modelDraft : credsForModel(model);
      if (!creds.apiUrl.trim()) {
        throw new Error("请先填写 API URL");
      }
      const apiUrl = ollama ? validatedOllamaUrl() : creds.apiUrl;
      await prepareLocalModelService({ ...creds, apiUrl, model }, message =>
        setModelTestStatus(current => ({ ...current, [key]: message })), ac.signal);
      if (llamaVision) {
        const canvas = document.createElement("canvas");
        canvas.width = 240; canvas.height = 72;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("无法准备视觉测试图");
        ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, 240, 72);
        ctx.fillStyle = "#111"; ctx.font = "32px sans-serif"; ctx.fillText("SAVE GAME", 14, 46);
        const result = await requestGameModelJson({ ...form, ...creds, model }, model,
          '按原样抄录图上的英文。JSON 格式：{"regions":[{"text":"原文","confidence":99,"x0":0,"y0":0,"x1":1000,"y1":1000}]}。',
          ac.signal, canvas.toDataURL("image/png"), "game-images", undefined, { role: "recognize", maxOutputTokens: 256 });
        const lines = (result as { regions?: { text?: string }[] })?.regions;
        if (!Array.isArray(lines) || !lines.some(line => /SAVE\s+GAME/i.test(line?.text || ""))) throw new Error("视觉测试未正确识别 SAVE GAME");
      }
      const res = llamaVision ? { translation: "SAVE GAME" } : ollama ? { translation: (await api.testOllamaModel(apiUrl, model, ac.signal)).content } : await settingsTranslate("ping", { signal: ac.signal }, {
        provider: "llm",
        localModel: local,
        ...(llama ? { llamaCpp: true } : {}),
        source: "en",
        target: "zh-CN",
        apiUrl,
        apiKey: creds.apiKey,
        model,
        maxLength: 32,
        autoChunk: false,
      });
      if (!(res.translation || "").trim()) {
        throw new Error("引擎返回空译文");
      }
      const ms = Math.round(performance.now() - t0);
      notify(labelForModelId(model) + " 测试成功 · " + ms + " ms");
      setCardTestMsg((m) => ({
        ...m,
        [key]: { ok: true, message: `模型可生成输出 · ${ms} ms` },
      }));
    } catch (e) {
      const ms = Math.round(performance.now() - t0);
      const msg = ac.signal.aborted
        ? ollama ? "模型加载或测试超过 5 分钟，请检查 Ollama 日志和显存占用" : local ? "模型测试超过 120 秒，请检查模型加载和本机资源" : "连接超时"
        : localModelConnectionError(e, llama ? "llama.cpp" : ollama ? "Ollama" : undefined) ?? toFriendlyError(e, "测试失败");
      notify(labelForModelId(model) + " · " + msg, false);
      setCardTestMsg((m) => ({
        ...m,
        [key]: { ok: false, message: `${msg} · ${ms} ms` },
      }));
    } finally {
      window.clearTimeout(timer);
      setModelTestStatus(current => {
        const next = { ...current };
        delete next[key];
        return next;
      });
      endTest(key);
    }
  };

  const confirmBatchTest = (title: string) => confirmAction({
    title,
    description: "将使用当前配置发送实际测试请求，可能消耗 API 额度或产生费用。",
    confirmLabel: "开始测试",
  });

  const testAllModels = async () => {
    if (isTesting("llm-all") || !await confirmBatchTest("测试全部大模型")) return;
    if (!beginTest("llm-all")) return;
    setTestMsg((m) => ({ ...m, llm: undefined }));
    const vendorGroups = groupModelPresets(activePresets).map((g) => g.group);
    const targets: { key: string; kind: "vendor" | "model"; id: string }[] = [
      ...vendorGroups.map((g) => ({
        key: `vendor:${g}`,
        kind: "vendor" as const,
        id: g,
      })),
      ...customModels.map((m) => ({
        key: `model:${m}`,
        kind: "model" as const,
        id: m,
      })),
    ];
    const total = targets.length;
    let done = 0;
    let ok = 0;
    let fail = 0;
    setBatchProgress((p) => ({ ...p, "llm-all": `0/${total}` }));

    await Promise.all(
      targets.map(async (t) => {
        if (!beginTest(t.key)) {
          done += 1;
          setBatchProgress((p) => ({
            ...p,
            "llm-all": `${done}/${total}`,
          }));
          return;
        }
        setCardTestMsg((m) => {
          const next = { ...m };
          delete next[t.key];
          return next;
        });
        const t0 = performance.now();
        const ac = new AbortController();
        const timer = window.setTimeout(() => ac.abort(), 12000);
        try {
          let model = t.id;
          let creds = { apiUrl: "", apiKey: "" };
          if (t.kind === "vendor") {
            const models = activePresets.filter((p) => p.group === t.id);
            model =
              models.find((m) => m.model === formRef.current.model)?.model ||
              models[0]?.model ||
              "";
            creds = credsForVendor(t.id);
          } else {
            creds = credsForModel(t.id);
          }
          if (!model || !creds.apiUrl.trim()) {
            throw new Error("未填写 API URL");
          }
          const res = await settingsTranslate("ping", { signal: ac.signal }, {
            provider: "llm",
            source: "en",
            target: "zh-CN",
            apiUrl: creds.apiUrl,
            apiKey: creds.apiKey,
            model,
            maxLength: 32,
            autoChunk: false,
          });
          if (!(res.translation || "").trim()) {
            throw new Error("空译文");
          }
          const ms = Math.round(performance.now() - t0);
          setCardTestMsg((m) => ({
            ...m,
            [t.key]: { ok: true, message: `连接正常 · ${ms} ms` },
          }));
          ok += 1;
        } catch (e) {
          const ms = Math.round(performance.now() - t0);
          const msg = ac.signal.aborted
            ? "连接超时"
            : toFriendlyError(e, "失败");
          setCardTestMsg((m) => ({
            ...m,
            [t.key]: { ok: false, message: `${msg} · ${ms} ms` },
          }));
          fail += 1;
        } finally {
          window.clearTimeout(timer);
          endTest(t.key);
          done += 1;
          setBatchProgress((p) => ({
            ...p,
            "llm-all": `${done}/${total}`,
          }));
        }
      }),
    );

    setTestMsg((m) => ({
      ...m,
      llm: {
        ok: fail === 0 && ok > 0,
        message: `全部测试完成：成功 ${ok}，失败 ${fail}`,
      },
    }));
    setBatchProgress((p) => {
      const next = { ...p };
      delete next["llm-all"];
      return next;
    });
    endTest("llm-all");
  };

  const testOneEngine = async (engineId: TranslateProvider) => {
    const key = `engine:${engineId}`;
    if (!beginTest(key)) return;
    setCardTestMsg((m) => {
      const next = { ...m };
      delete next[key];
      return next;
    });
    const t0 = performance.now();
    const ac = new AbortController();
    const timer = window.setTimeout(() => ac.abort(), 15000);
    try {
      await onSave(formRef.current);
      const res = await settingsTranslate("Hello", { signal: ac.signal }, {
        provider: engineId,
        source: formRef.current.translateSource || "en",
        target: formRef.current.translateTarget || "zh-CN",
        maxLength: 200,
        autoChunk: true,
      });
      if (!(res.translation || "").trim()) {
        throw new Error("引擎返回空译文");
      }
      const ms = Math.round(performance.now() - t0);
      notify((getEngineInfo(engineId)?.label || engineId) + " 测试成功 · " + ms + " ms");
      setCardTestMsg((m) => ({
        ...m,
        [key]: { ok: true, message: `连接正常 · ${ms} ms` },
      }));
    } catch (e) {
      const ms = Math.round(performance.now() - t0);
      let msg = ac.signal.aborted
        ? "连接超时"
        : toFriendlyError(e, "测试失败");
      if (
        engineId === "google" &&
        /timeout|proxy|googleapis|无法连接|超时|代理/i.test(msg) &&
        !/（/.test(msg)
      ) {
        msg = `${msg}（谷歌翻译在国内通常需要系统代理）`;
      }
      notify((getEngineInfo(engineId)?.label || engineId) + " · " + msg, false);
      setCardTestMsg((m) => ({
        ...m,
        [key]: { ok: false, message: `${msg} · ${ms} ms` },
      }));
    } finally {
      window.clearTimeout(timer);
      endTest(key);
    }
  };

  const testAllEngines = async () => {
    if (isTesting("engine-all") || !await confirmBatchTest("测试全部引擎")) return;
    if (!beginTest("engine-all")) return;
    setTestMsg((m) => ({ ...m, lit: undefined }));
    const list = catalogEngines;
    await onSave(formRef.current);
    const total = list.length;
    let done = 0;
    let ok = 0;
    let fail = 0;
    setBatchProgress((p) => ({ ...p, "engine-all": `0/${total}` }));

    await Promise.all(
      list.map(async (e) => {
        const key = `engine:${e.id}`;
        if (!beginTest(key)) {
          done += 1;
          setBatchProgress((p) => ({
            ...p,
            "engine-all": `${done}/${total}`,
          }));
          return;
        }
        setCardTestMsg((m) => {
          const next = { ...m };
          delete next[key];
          return next;
        });
        const t0 = performance.now();
        const ac = new AbortController();
        const timer = window.setTimeout(() => ac.abort(), 12000);
        try {
          const res = await settingsTranslate("Hello", { signal: ac.signal }, {
            provider: e.id,
            source: formRef.current.translateSource || "en",
            target: formRef.current.translateTarget || "zh-CN",
            maxLength: 200,
            autoChunk: true,
          });
          if (!(res.translation || "").trim()) {
            throw new Error("空译文");
          }
          const ms = Math.round(performance.now() - t0);
          setCardTestMsg((m) => ({
            ...m,
            [key]: { ok: true, message: `连接正常 · ${ms} ms` },
          }));
          ok += 1;
        } catch (err) {
          const ms = Math.round(performance.now() - t0);
          let msg = ac.signal.aborted
            ? "连接超时"
            : toFriendlyError(err, "失败");
          if (
            e.id === "google" &&
            /timeout|proxy|googleapis|无法连接|超时|代理/i.test(msg) &&
            !/（/.test(msg)
          ) {
            msg = `${msg}（谷歌翻译在国内通常需要系统代理）`;
          }
          setCardTestMsg((m) => ({
            ...m,
            [key]: { ok: false, message: `${msg} · ${ms} ms` },
          }));
          fail += 1;
        } finally {
          window.clearTimeout(timer);
          endTest(key);
          done += 1;
          setBatchProgress((p) => ({
            ...p,
            "engine-all": `${done}/${total}`,
          }));
        }
      }),
    );

    setTestMsg((m) => ({
      ...m,
      lit: {
        ok: fail === 0 && ok > 0,
        message: `全部测试完成：成功 ${ok}，失败 ${fail}`,
      },
    }));
    setBatchProgress((p) => {
      const next = { ...p };
      delete next["engine-all"];
      return next;
    });
    endTest("engine-all");
  };

  const modelGroups = useMemo(() => {
    const groups = groupModelPresets(activePresets);
    if (customModels.length > 0) {
      groups.push({
        group: "本地模型",
        models: customModels.map((m) => ({
          model: m,
          label: labelForModelId(m),
          apiUrl: resolveModelApi(
            m,
            localsWithCurrent(),
            vendorsWithCurrent(),
          ).apiUrl,
          group: "本地模型",
        })),
      });
    }
    return groups;
  }, [customModels, form.model, form.apiUrl, form.apiKey, profiles, vendorProfiles, activePresets]);

  const modelsForVendorGroup = (group: string): VendorModelEntry[] => {
    const over = vendorModelsOverride[group];
    if (over && over.length > 0) {
      return over.map((m) => ({
        ...m,
        // Legacy rows without source are treated as API (not deletable)
        source: m.source === "manual" ? "manual" : "api",
      }));
    }
    return activePresets
      .filter((p) => p.group === group)
      .map((p) => ({ model: p.model, label: p.label, source: "api" as const }));
  };

  const refreshVendorModelList = async (group: string) => {
    const key = `vendor-refresh:${group}`;
    if (!beginTest(key)) return;
    try {
      const creds =
        expandedVendor === group ? modelDraft : credsForVendor(group);
      if (!creds.apiUrl.trim()) throw new Error("请先填写 API URL");
      if (!creds.apiKey.trim()) throw new Error("请先填写 API Key");
      const res = await api.refreshVendorModels(group, {
        apiUrl: creds.apiUrl,
        apiKey: creds.apiKey,
        proxyMode: form.proxyMode,
        httpProxy: form.httpProxy,
      });
      setVendorModelsOverride((prev) => {
        const mapped = (res.models || []).map((m) => ({
          model: m.model,
          label: labelForModelId(m.model, group) || m.label || m.model,
          source: (m.source === "manual" ? "manual" : "api") as
            | "api"
            | "manual",
        }));
        const next = { ...prev, [group]: mapped };
        setVendorModelsOverrideCache(next);
        return next;
      });
      notify(`已更新「${group}」模型列表（${res.count ?? res.models?.length ?? 0} 个）`);
    } catch (e) {
      notify(
        (e instanceof Error ? e.message : "更新失败") +
          "。可在下方手动添加模型。",
        false,
      );
    } finally {
      endTest(key);
    }
  };

  const persistVendorModelList = async (
    group: string,
    models: VendorModelEntry[],
    successMsg?: string,
  ) => {
    try {
      const res = await api.putVendorModels(group, models);
      setVendorModelsOverride((prev) => {
        const next = {
          ...prev,
          [group]: (res.models || models).map((m) => ({
            model: m.model,
            label: m.label || m.model,
            source: (m.source === "manual" ? "manual" : m.source === "api" ? "api" : (models.find((x) => x.model === m.model)?.source || "manual")) as
              | "api"
              | "manual",
          })),
        };
        setVendorModelsOverrideCache(next);
        return next;
      });
      notify(successMsg || `已保存「${group}」模型列表`);
    } catch (e) {
      notify(e instanceof Error ? e.message : "保存模型列表失败", false);
    }
  };

  const removeVendorModel = async (group: string, entry: VendorModelEntry) => {
    if (entry.source !== "manual") {
      notify("官方更新的模型不能删除", false);
      return;
    }
    const label = entry.label && entry.label !== entry.model
      ? `${entry.label}（${entry.model}）`
      : entry.model;
    if (!await confirmAction({
      title: "删除模型",
      description: `删除手动添加的模型「${label}」？`,
      confirmLabel: "删除模型", tone: "danger",
    })) return;
    const next = modelsForVendorGroup(group).filter(
      (m) => m.model !== entry.model,
    );
    void persistVendorModelList(group, next, `已删除模型「${entry.model}」`);
  };

  const addVendorModel = (group: string) => {
    const id = addModelDraft.model.trim();
    if (!id) {
      notify("请填写模型 ID", false);
      return;
    }
    const list = modelsForVendorGroup(group);
    if (list.some((m) => m.model === id)) {
      notify("该模型已存在", false);
      return;
    }
    const next = [
      ...list,
      {
        model: id,
        label: addModelDraft.label.trim() || id,
        source: "manual" as const,
      },
    ];
    setAddModelDraft({ model: "", label: "" });
    void persistVendorModelList(group, next, `已添加模型「${id}」`);
  };

  const tabs: { id: SettingsTab; label: string; priority?: boolean }[] = [
    { id: "general", label: "通用", priority: true },
    { id: "chat", label: "对话" },
    { id: "literature", label: "文献翻译" },
    { id: "image", label: "图片文字识别" },
    { id: "speech", label: "语音转文字" },
    { id: "text", label: "翻译工程" },
    { id: "unity", label: "游戏翻译" },
    { id: "pricing", label: "计费" },
    { id: "storage", label: "存储" },
  ];

  useEffect(() => {
    if (initialTab && initialTab !== tab) {
      setTab(initialTab);
    }
    // Only react to external open requests
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTab]);

  return (
    <div className="settings-page">
      {toast && createPortal(
        <div className={"settings-toast" + (toast.ok ? " is-ok" : " is-fail")} role="status" aria-live="polite">
          <span className="settings-toast-mark" aria-hidden="true">{toast.ok ? "✓" : "!"}</span>
          <div>{renderToastMessage(toast.message)}</div>
        </div>, document.body
      )}
      {ocrUninstallConfirm && <ConfirmDialog
        title="卸载本地模型"
        description={`卸载“${OCR_MODE_OPTIONS.find(option => option.id === ocrUninstallConfirm.mode)?.title ?? ocrUninstallConfirm.mode}”模式会删除其专用模型。其他模式需要的共享文件将保留。再次使用时需重新下载。`}
        tone="danger" confirmLabel="确认卸载"
        onConfirm={() => void uninstallOcrMode(ocrUninstallConfirm.mode)} onCancel={() => setOcrUninstallConfirm(null)} />}
      {localModelSettings && <LocalModelSettingsDialog
        model={localModelSettings.model}
        {...(localModelSettings.engine === "Ollama"
          ? { engine: "Ollama", commonContext: savedOllamaContext }
          : { engine: "llama.cpp", commonContext: Number(savedLlama.context), commonSlots: savedLlama.slots })}
        onCancel={() => setLocalModelSettings(null)}
        onSaved={() => { setLocalModelSettings(null); showAppNotice("模型设置已保存"); }}
        onError={error => showAppNotice(error, "error")} />}
      <div className="settings-tabs" role="tablist" data-tauri-drag-region="deep">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={[
              "settings-tab",
              tab === t.id ? "active" : "",
              t.priority ? "is-priority" : "",
            ]
              .filter(Boolean)
              .join(" ")}
            onClick={() => selectTab(t.id)}
          >
            <FeatureIcon feature={t.id}/>{t.label}
            {t.priority ? <span className="settings-tab-badge">重要</span> : null}
          </button>
        ))}
      </div>

      <div
        className="settings-tab-body"
        ref={settingsBody}
        onScroll={event=>{if(active)scrollPositions.current[tab]=event.currentTarget.scrollTop;}}
        onChange={onSettingsAutoSave}
        onBlur={onSettingsAutoSave}
      >
        <RetainedSettingsTab active={tab === "general"}>{<>
            <div className="settings-priority-banner">
              <strong>通用</strong>
              <span>
                代理与大模型 API 是全软件共用配置，请优先在此完成连接测试。
              </span>
            </div>
            <section
              className={
                "settings-card settings-fold" +
                (generalOpen.proxy ? "" : " is-collapsed")
              }
            >
              <div className="settings-card-head settings-fold-head">
                <button
                  type="button"
                  className="settings-fold-toggle"
                  aria-expanded={generalOpen.proxy}
                  onClick={() => toggleGeneral("proxy")}
                >
                  <span className="settings-fold-chevron" aria-hidden>
                    {generalOpen.proxy ? "▾" : "▸"}
                  </span>
                  <h2>网络代理</h2>
                </button>
              </div>
              {generalOpen.proxy && (
                <div className="settings-fold-body">
              <p className="hint settings-engine-rank-hint">
                浏览器能上网不代表本软件走同一通道。若出现「无法解析域名」或国内引擎全挂，请先试「直连」；要用谷歌且
                Clash 已开启时，选「自定义」并填本地端口（常见
                127.0.0.1:7890）。
              </p>
              <div className="settings-row settings-row-half">
                <label className="settings-half">
                  代理模式
                  <select
                    value={form.proxyMode || "direct"}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        proxyMode: e.target.value,
                      })
                    }
                  >
                    <option value="direct">直连（推荐先试）</option>
                    <option value="auto">跟随系统代理 / PAC</option>
                    <option value="custom">自定义代理</option>
                  </select>
                </label>
                <label className="settings-half">
                  自定义代理地址
                  <input
                    type="text"
                    placeholder="127.0.0.1:7890"
                    value={form.httpProxy || ""}
                    disabled={(form.proxyMode || "direct") !== "custom"}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        httpProxy: e.target.value,
                      })
                    }
                  />
                </label>
              </div>
                </div>
              )}
            </section>

            <section
              className={
                "settings-card settings-fold" +
                (generalOpen.llm ? "" : " is-collapsed")
              }
            >
              <div className="settings-card-head settings-fold-head">
                <button
                  type="button"
                  className="settings-fold-toggle"
                  aria-expanded={generalOpen.llm}
                  onClick={() => toggleGeneral("llm")}
                >
                  <span className="settings-fold-chevron" aria-hidden>
                    {generalOpen.llm ? "▾" : "▸"}
                  </span>
                  <h2>大模型 API</h2>
                </button>
              </div>
              {generalOpen.llm && (
                <div className="settings-fold-body">
                  <div className="settings-fold-toolbar">
                    <button
                      type="button"
                      className="settings-test-btn"
                      data-tooltip="向每个厂商的一个模型及各自定义模型发送短文本，检查生成是否正常。" aria-label="向每个厂商的一个模型及各自定义模型发送短文本，检查生成是否正常。"
                      disabled={isTesting("llm-all")}
                      onClick={() => void testAllModels()}
                    >
                      {isTesting("llm-all")
                        ? `测试中${batchProgress["llm-all"] ? ` ${batchProgress["llm-all"]}` : ""}`
                        : "测试全部大模型"}
                    </button>
                  </div>
              {testMsg.llm && (
                <p
                  className={
                    testMsg.llm.ok
                      ? "settings-test-ok"
                      : "settings-test-fail"
                  }
                >
                  {testMsg.llm.message}
                </p>
              )}
              <p className="hint">
                按厂商填写一份 API URL / Key，该厂商下所有模型共用。点开卡片可查看可用模型；对话 / 文献 / 图片 / 文本页再选择具体模型。
              </p>
              <div className="settings-model-groups">
                <div className="settings-engine-catalog settings-vendor-catalog">
                  {modelGroups
                    .filter((g) => g.group !== "本地模型")
                    .map((g) => {
                      const open = expandedVendor === g.group;
                      const configured = vendorConfigured(g.group);
                      const usage = [
                        ...new Set(
                          g.models.flatMap((m) =>
                            modelUsageIds(form, m.model),
                          ),
                        ),
                      ];
                      const testKey = `vendor:${g.group}`;
                      const cardResult = cardTestMsg[testKey];
                      const busy = isCardTesting(testKey);
                      return (
                        <div
                          key={g.group}
                          className={
                            "settings-engine-card" +
                            (open ? " is-open is-span-full" : "") +
                            (usage.length > 0 ? " is-in-use" : "")
                          }
                        >
                          <div className="settings-engine-card-top">
                            <button
                              type="button"
                              className="settings-engine-card-btn"
                              onClick={() => onVendorCardClick(g.group)}
                            >
                              <span className="settings-engine-card-title">
                                <ConfigurationStatusBadge status={configured ? "ok" : "warn"}>
                                  {configured ? "已配置" : "未配置"}
                                </ConfigurationStatusBadge>
                                <strong>{g.group}</strong>
                              </span>
                              <span className="settings-engine-card-hint">
                                {modelsForVendorGroup(g.group).length} 个模型 ·
                                URL / Key 共用一份
                              </span>
                              <UsageBadges ids={usage} />
                            </button>
                            <button
                              type="button"
                              className="settings-card-mini-test is-refresh"
                              data-tooltip="从该厂商接口更新可选模型，保留手动添加的模型；不会下载模型。" aria-label="从该厂商接口更新可选模型，保留手动添加的模型；不会下载模型。"
                              disabled={isTesting(`vendor-refresh:${g.group}`)}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                void refreshVendorModelList(g.group);
                              }}
                            >
                              {isTesting(`vendor-refresh:${g.group}`)
                                ? "更新中"
                                : "更新模型列表"}
                            </button>
                            <button
                              type="button"
                              className="settings-card-mini-test is-test"
                              data-tooltip="用该厂商当前模型或列表首个模型发送短文本，检查地址、凭证和生成是否正常。" aria-label="用该厂商当前模型或列表首个模型发送短文本，检查地址、凭证和生成是否正常。"
                              disabled={busy}
                              onClick={(ev) => {
                                ev.stopPropagation();
                                void testOneVendor(g.group);
                              }}
                            >
                              {busy ? "测试中" : "测试连接"}
                            </button>
                          </div>
                          {cardResult && (
                            <p
                              className={
                                cardResult.ok
                                  ? "settings-card-test-ok"
                                  : "settings-card-test-fail"
                              }
                            >
                              {cardResult.message}
                            </p>
                          )}
                          {open && (
                            <div className="settings-engine-panel">
                              <label className="settings-engine-field">
                                API URL
                                <input
                                  value={modelDraft.apiUrl}
                                  onChange={(e) =>
                                    setModelDraft({
                                      ...modelDraft,
                                      apiUrl: e.target.value,
                                    })
                                  }
                                  placeholder="该厂商共用接口地址"
                                  autoComplete="off"
                                />
                              </label>
                              <label className="settings-engine-field">
                                API Key
                                <input
                                  type="password"
                                  value={modelDraft.apiKey}
                                  onChange={(e) =>
                                    setModelDraft({
                                      ...modelDraft,
                                      apiKey: e.target.value,
                                    })
                                  }
                                  placeholder="该厂商共用密钥"
                                  autoComplete="off"
                                />
                              </label>
                              <div className="settings-vendor-models">
                                <div className="settings-vendor-models-title">
                                  可用模型
                                </div>
                                <ul className="settings-vendor-models-list">
                                  {modelsForVendorGroup(g.group).map((m) => {
                                    const canDelete = m.source === "manual";
                                    return (
                                      <li
                                        key={m.model}
                                        className={
                                          canDelete
                                            ? "is-manual"
                                            : "is-api"
                                        }
                                      >
                                        <div className="settings-vendor-model-meta">
                                          <strong>
                                            {m.label && m.label !== m.model
                                              ? m.label
                                              : m.model}
                                          </strong>
                                          {m.label && m.label !== m.model ? (
                                            <span>{m.model}</span>
                                          ) : null}
                                          {!canDelete ? (
                                            <em className="settings-vendor-model-tag">
                                              官方
                                            </em>
                                          ) : (
                                            <em className="settings-vendor-model-tag is-manual">
                                              手动
                                            </em>
                                          )}
                                        </div>
                                        {canDelete ? (
                                          <button
                                            type="button"
                                            className="settings-panel-delete"
                                            onClick={() =>
                                              removeVendorModel(g.group, m)
                                            }
                                          >
                                            删除
                                          </button>
                                        ) : null}
                                      </li>
                                    );
                                  })}
                                  <li className="settings-vendor-model-add"><div className="settings-vendor-add-row" data-tooltip="添加自定义模型 ID 和显示名称">
                                  <input
                                    value={
                                      expandedVendor === g.group
                                        ? addModelDraft.model
                                        : ""
                                    }
                                    onChange={(e) =>
                                      setAddModelDraft({
                                        ...addModelDraft,
                                        model: e.target.value,
                                      })
                                    }
                                    placeholder="模型 ID，如 deepseek-v4-flash"
                                    autoComplete="off"
                                  />
                                  <input
                                    value={
                                      expandedVendor === g.group
                                        ? addModelDraft.label
                                        : ""
                                    }
                                    onChange={(e) =>
                                      setAddModelDraft({
                                        ...addModelDraft,
                                        label: e.target.value,
                                      })
                                    }
                                    placeholder="显示名（可选）"
                                    autoComplete="off"
                                  />
                                  <button
                                    type="button"
                                    className="settings-panel-save"
                                    onClick={() => addVendorModel(g.group)}
                                  >
                                    添加
                                  </button>
                                </div></li>
                                </ul>


                              </div>
                              <div className="settings-engine-panel-actions">
                                <button
                                  type="button"
                                  className="settings-panel-save"
                                  disabled={saving || panelSaving || !panelDirty}
                                  onClick={() => void savePanel()}
                                >
                                  保存凭证
                                </button>
                                <button
                                  type="button"
                                  className="settings-panel-cancel"
                                  onClick={cancelPanel}
                                >
                                  取消
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                </div>
              </div>
                </div>
              )}
            </section>

            <section className={"settings-card settings-fold" + (generalOpen.local ? "" : " is-collapsed")}>
              <div className="settings-card-head settings-fold-head">
                <button type="button" className="settings-fold-toggle" aria-expanded={generalOpen.local} onClick={() => toggleGeneral("local")}>
                  <span className="settings-fold-chevron" aria-hidden>{generalOpen.local ? "▾" : "▸"}</span>
                  <h2>本地大模型</h2>
                </button>
              </div>
              {generalOpen.local && (
                <div className="settings-fold-body">
                  <div className="settings-model-groups">
                    <div className="settings-engine-catalog settings-vendor-catalog">
                      <div className={`settings-engine-card${ollamaOpen ? " is-open is-span-full" : ""}`}>
                        <div className="settings-engine-card-top settings-ollama-card-top"
                          onClick={event => foldServiceHeader(event, () => setOllamaOpen(value => !value))}>
                          <div className="settings-ollama-heading">
                            <button type="button" className="settings-ollama-toggle" onClick={() => setOllamaOpen(value => !value)} aria-expanded={ollamaOpen}>
                              <span className="settings-engine-card-title">
                                <ConfigurationStatusBadge status={ollamaEntries.length ? "ok" : "warn"}>{ollamaEntries.length ? "已配置" : "未配置"}</ConfigurationStatusBadge>
                                <strong>Ollama</strong>
                              </span>
                              <span className="settings-engine-card-hint">{ollamaEntries.length} 个模型 · 共用服务地址</span>
                            </button>
                            <OllamaServiceControl apiUrl={ollamaUrl.trim()} directory={ollamaDirectory} notify={notify} active={active && tab === "general"} />
                          </div>
                          <div className="settings-ollama-header-actions">
                            <button type="button" className="settings-card-mini-test is-refresh" disabled={ollamaBusy || ollamaPathBusy} data-tooltip="从所选目录或服务地址更新可选模型；不会下载或加载模型。" aria-label="从所选目录或服务地址更新可选模型；不会下载或加载模型。" onClick={event => { event.stopPropagation(); void refreshOllama(); }}>{ollamaBusy ? "更新中…" : "更新模型列表"}</button>
                            <button type="button" className="settings-card-mini-test is-test" disabled={!ollamaEntries.length || isTesting("ollama-all") || ollamaEntries.some(model => isCardTesting("model:" + model))} data-tooltip="依次测试全部 Ollama 模型；会加载模型并生成短文本，结果显示在各模型卡片中。" aria-label="依次测试全部 Ollama 模型；会加载模型并生成短文本，结果显示在各模型卡片中。" onClick={event => { event.stopPropagation(); void testOllamaModels(); }}>{isTesting("ollama-all") ? "测试中…" : "测试全部模型"}</button>
                          </div>
                        </div>
                        {ollamaOpen && <div className="settings-engine-panel settings-ollama-panel"><div className="settings-ollama-config">
                          <div className="settings-engine-field">
                            <span>Ollama 模型目录</span>
                            <div className="settings-vendor-add-row">
                              <ModelDirectorySelect label="Ollama 模型目录" value={ollamaDirectory} directories={ollamaDirectories}
                                searching={searchingModelDirectories} onSearch={discoverModelDirectories} disabled={ollamaPathBusy || ollamaBusy}
                                serviceDescription="向正在运行的 Ollama 获取模型列表，无需指定模型目录。"
                                onChange={selectOllamaDirectory} onError={error => notify(String(error), false)} />
                            </div>
                          </div>
                          <label className="settings-engine-field">服务地址<input value={ollamaUrl} onChange={event => setOllamaUrl(event.target.value)} placeholder="http://127.0.0.1:11434/v1/chat/completions" /></label>
                          <label className="settings-engine-field">通用上下文长度（token）
                            <input type="number" min={0} max={maxOllamaContext} step={1} value={ollamaContext} onChange={event => setOllamaContext(event.target.value)} />
                            <span className="settings-engine-card-hint">0 使用 Ollama 默认值。保存后从下一次请求起生效。</span>
                          </label>
                          <div className="settings-engine-panel-actions"><button type="button" className="settings-panel-save" disabled={!ollamaDirty || ollamaPathBusy || ollamaBusy} onClick={() => void saveOllama()}>保存设置</button></div>
                          </div><div className="settings-vendor-models"><div className="settings-vendor-models-title">可用模型</div><ul className="settings-vendor-models-list">{ollamaEntries.map(model => <li key={model} className="settings-local-model" data-tooltip={model}>
                            <div className="settings-vendor-model-meta"><strong>{labelForModelId(model)}</strong>{labelForModelId(model) !== model && <span>{model}</span>}</div>
                            <div className="settings-model-actions">
                              <LocalModelSettingsButton model={model} onClick={() => setLocalModelSettings({ engine: "Ollama", model })} />
                              <button type="button" className="settings-model-action is-test" data-tooltip="按模型能力测试短文本或图片；关闭思考，限制输出，测试后释放模型。首次加载最多等待 5 分钟。" aria-label="按模型能力测试短文本或图片；关闭思考，限制输出，测试后释放模型。首次加载最多等待 5 分钟。" disabled={isTesting("ollama-all") || isCardTesting("model:" + model)} onClick={event => { event.stopPropagation(); void testOneModel(model); }}>{isCardTesting("model:" + model) ? modelTestStatus["model:" + model] || "测试中…" : "测试模型"}</button>
                              <button type="button" className="settings-model-action is-danger" data-tooltip="从软件配置移除模型，保留 Ollama 中的模型文件" aria-label="从软件配置移除模型，保留 Ollama 中的模型文件" onClick={event => { event.stopPropagation(); void deleteLocalModel(model); }}>移除</button>
                            </div>
                            {cardTestMsg["model:" + model] && <p className={cardTestMsg["model:" + model].ok ? "settings-card-test-ok" : "settings-card-test-fail"}>{cardTestMsg["model:" + model].message}</p>}
                          </li>)}</ul></div>
                        </div>}
                      </div>
                      <div className={`settings-engine-card${llamaOpen ? " is-open is-span-full" : ""}`}>
                        <div className="settings-engine-card-top settings-ollama-card-top"
                          onClick={event => foldServiceHeader(event, () => setLlamaOpen(value => !value))}>
                          <div className="settings-ollama-heading">
                            <button type="button" className="settings-ollama-toggle" onClick={() => setLlamaOpen(value => !value)} aria-expanded={llamaOpen}>
                              <span className="settings-engine-card-title">
                                <ConfigurationStatusBadge status={llamaEntries.length ? "ok" : "warn"}>{llamaEntries.length ? "已配置" : "未配置"}</ConfigurationStatusBadge>
                                <strong>llama.cpp</strong>
                              </span>
                              <span className="settings-engine-card-hint">{llamaEntries.length} 个模型 · 共用服务地址</span>
                            </button>
                            <LlamaCppServiceControl apiUrl={savedLlama.apiUrl} directory={savedLlama.directory}
                              contextSize={Number(savedLlama.context)} slots={savedLlama.slots} active={active && tab === "general"} notify={notify}
                              disabled={llamaBusy || isTesting("llama-all") || llamaEntries.some(model => isCardTesting("model:" + model))} />
                          </div>
                          <div className="settings-ollama-header-actions">
                            <button type="button" className="settings-card-mini-test is-refresh"
                              disabled={llamaBusy || isTesting("llama-all") || llamaEntries.some(model => isCardTesting("model:" + model))}
                              data-tooltip="目录里有新模型时，可确认重启 llama.cpp 以加载模型。"
                              aria-label="更新 llama.cpp 模型列表" onClick={() => { setLlamaOpen(true); void refreshLlama(); }}>
                              {llamaBusy ? "更新中…" : "更新模型列表"}
                            </button>
                            <button type="button" className="settings-card-mini-test is-test"
                              disabled={llamaBusy || !llamaEntries.length || isTesting("llama-all") || llamaEntries.some(model => isCardTesting("model:" + model))}
                              aria-label="测试全部 llama.cpp 模型" onClick={() => { setLlamaOpen(true); void testLlamaModels(); }}>
                              {isTesting("llama-all") ? "测试中…" : "测试全部模型"}
                            </button>
                          </div>
                        </div>
                        {llamaOpen && <div className="settings-engine-panel settings-ollama-panel">
                          <div className="settings-ollama-config">
                            <div className="settings-engine-field">
                              <span>llama.cpp 模型目录</span>
                              <div className="settings-vendor-add-row">
                                <ModelDirectorySelect label="llama.cpp 模型目录" value={llamaDirectory}
                                  directories={[...ollamaDirectories, ollamaDirectory]} searching={searchingModelDirectories}
                                  onSearch={discoverModelDirectories} disabled={llamaBusy}
                                  onChange={setLlamaDirectory} onError={error => notify(String(error), false)} />
                              </div>
                            </div>
                            <label className="settings-engine-field">服务地址
                              <input aria-label="llama.cpp 服务地址" value={llamaUrl} onChange={event => setLlamaUrl(event.target.value)}
                                placeholder={gameLlamaReviewer.apiUrl} disabled={llamaBusy} />
                            </label>
                            <label className="settings-engine-field">通用并行槽数
                              <select value={llamaSlots} disabled={llamaBusy} onChange={event => setLlamaSlots(event.target.value === "2" ? 2 : 1)}>
                                <option value={1}>1 槽</option>
                                <option value={2}>2 槽</option>
                              </select>
                            </label>
                            <label className="settings-engine-field">通用每槽上下文长度（token）
                              <input type="number" min={0} max={maxLlamaCppContext} step={1} value={llamaContext} disabled={llamaBusy}
                                onChange={event => setLlamaContext(event.target.value)} />
                              <span className="settings-engine-card-hint">0 由模型决定。双槽按此长度分别分配上下文，保存后重启服务生效。</span>
                            </label>
                            <div className="settings-engine-panel-actions">
                              <button type="button" className="settings-panel-save" disabled={!llamaDirty || llamaBusy} onClick={() => void saveLlama()}>保存设置</button>
                            </div>
                          </div>
                          <div className="settings-vendor-models">
                            <div className="settings-vendor-models-title">已配置模型</div>
                            {!llamaEntries.length && <p className="settings-engine-card-hint">填写服务地址后更新模型列表。</p>}
                            <ul className="settings-vendor-models-list">{llamaEntries.map(model => {
                              const key = "model:" + model;
                              const result = cardTestMsg[key];
                              return <li key={model} className="settings-local-model" data-tooltip={profiles[model]?.apiUrl}>
                                <div className="settings-vendor-model-meta"><strong>{labelForModelId(model)}</strong></div>
                                <div className="settings-model-actions">
                                  <LocalModelSettingsButton model={model} onClick={() => setLocalModelSettings({ engine: "llama.cpp", model })} />
                                  <button type="button" className="settings-model-action is-test" disabled={llamaBusy || isTesting("llama-all") || isCardTesting(key)}
                                    onClick={() => void testOneModel(model)}>{isCardTesting(key) ? modelTestStatus[key] || "测试中…" : "测试模型"}</button>
                                  <button type="button" className="settings-model-action is-danger" aria-label={"移除模型配置 " + model}
                                    onClick={() => void deleteLocalModel(model)}>移除</button>
                                </div>
                                {result && <p className={result.ok ? "settings-card-test-ok" : "settings-card-test-fail"}>{result.message}</p>}
                              </li>;
                            })}</ul>
                            {!!llamaSkipped.length && <details><summary>无法复用的模型 · {llamaSkipped.length}</summary>
                              <ul>{llamaSkipped.map(item => <li key={item}>{item}</li>)}</ul></details>}
                          </div>
                        </div>}
                      </div>
                    </div>
                {modelGroups
                  .filter((g) => g.group === "本地模型")
                  .map(g => ({ ...g, models: g.models.filter(model => !isOllamaModel(model.model) && !isLlamaCppProfile(model.model, profiles[model.model])) }))
                  .filter(g => g.models.length > 0)
                  .map((g) => (
                    <div key={g.group} className="settings-model-group is-flat">
                      <div className="settings-model-group-title">
                        {g.group}
                      </div>
                      <div className="settings-engine-catalog settings-vendor-catalog">
                        {g.models.map((p) => {
                          const open = expandedModel === p.model;
                          const configured = modelConfigured(p.model);
                          const usage = modelUsageIds(form, p.model);
                          const testKey = `model:${p.model}`;
                          const cardResult = cardTestMsg[testKey];
                          const busy = isCardTesting(testKey);
                          return (
                            <div
                              key={p.model}
                              className={
                                "settings-engine-card" +
                                (open ? " is-open is-span-full" : "") +
                                (usage.length > 0 ? " is-in-use" : "")
                              }
                            >
                              <div className="settings-engine-card-top">
                                <button
                                  type="button"
                                  className="settings-engine-card-btn"
                                  onClick={() => onModelCardClick(p.model)}
                                >
                                  <span className="settings-engine-card-title">
                                    <ConfigurationStatusBadge status={configured ? "ok" : "warn"}>
                                      {configured ? "已配置" : "未配置"}
                                    </ConfigurationStatusBadge>
                                    <strong>{p.label}</strong>
                                  </span>
                                  <span className="settings-engine-card-hint">
                                    {p.model}
                                  </span>
                                  <UsageBadges ids={usage} />
                                </button>
                                <button
                                  type="button"
                                  className="settings-card-mini-test is-test"
                                  data-tooltip="向此模型发送短文本，检查接口和生成是否正常；最多等待 120 秒。" aria-label="向此模型发送短文本，检查接口和生成是否正常；最多等待 120 秒。"
                                  disabled={busy}
                                  onClick={(ev) => {
                                    ev.stopPropagation();
                                    void testOneModel(p.model);
                                  }}
                                >
                                  {busy ? "测试中" : "测试连接"}
                                </button>
                              </div>
                              {cardResult && (
                                <p
                                  className={
                                    cardResult.ok
                                      ? "settings-card-test-ok"
                                      : "settings-card-test-fail"
                                  }
                                >
                                  {cardResult.message}
                                </p>
                              )}
                              {open && (
                                <div className="settings-engine-panel">
                                  <label className="settings-engine-field">
                                    API URL
                                    <input
                                      value={modelDraft.apiUrl}
                                      onChange={(e) =>
                                        setModelDraft({
                                          ...modelDraft,
                                          apiUrl: e.target.value,
                                        })
                                      }
                                      placeholder="该模型对应的接口地址"
                                      autoComplete="off"
                                    />
                                  </label>
                                  <label className="settings-engine-field">
                                    API Key
                                    <input
                                      type="password"
                                      value={modelDraft.apiKey}
                                      onChange={(e) =>
                                        setModelDraft({
                                          ...modelDraft,
                                          apiKey: e.target.value,
                                        })
                                      }
                                      placeholder="本地模型独立保存"
                                      autoComplete="off"
                                    />
                                  </label>
                                  <div className="settings-engine-panel-actions">
                                    <button
                                      type="button"
                                      className="settings-panel-save"
                                      disabled={saving || panelSaving || !panelDirty}
                                      onClick={() => void savePanel()}
                                    >
                                      保存
                                    </button>
                                    <button
                                      type="button"
                                      className="settings-panel-delete"
                                      onClick={() =>
                                        void deleteLocalModel(p.model)
                                      }
                                    >
                                      删除
                                    </button>
                                    <button
                                      type="button"
                                      className="settings-panel-cancel"
                                      onClick={cancelPanel}
                                    >
                                      取消
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                <div className="settings-model-group is-flat">
                  <div className="settings-model-group-title">新增本地模型</div>
                  <div className="settings-engine-catalog">
                    <div
                      className={
                        "settings-engine-card" +
                        (pickingCustom || expandedModel === CUSTOM_MODEL
                          ? " is-open"
                          : "")
                      }
                    >
                      <button
                        type="button"
                        className="settings-engine-card-btn"
                        onClick={() => {
                          const open =
                            pickingCustom || expandedModel === CUSTOM_MODEL;
                          if (open) {
                            setPickingCustom(false);
                            setExpandedModel(null);
                            setPanelSnap(null);
                            setCustomDraft("");
                            return;
                          }
                          setPickingCustom(true);
                          setExpandedModel(CUSTOM_MODEL);
                          setExpandedVendor(null);
                          setExpandedEngine(null);
                          setModelDraft({
                            apiUrl: "",
                            apiKey: "",
                          });
                          setPanelSnap({
                            kind: "model",
                            id: CUSTOM_MODEL,
                            apiUrl: "",
                            apiKey: "",
                          });
                          window.setTimeout(
                            () => customInputRef.current?.focus(),
                            0,
                          );
                        }}
                      >
                        <span className="settings-engine-card-title">
                          <strong>新增自定义模型</strong>
                        </span>
                        <span className="settings-engine-card-hint">
                          输入模型 ID 并填写 API URL / Key
                        </span>
                      </button>
                      {(pickingCustom || expandedModel === CUSTOM_MODEL) && (
                        <div className="settings-engine-panel">
                          <label className="settings-engine-field">
                            自定义模型名
                            <input
                              ref={customInputRef}
                              value={customDraft}
                              onChange={(e) => {
                                setPickingCustom(true);
                                setCustomDraft(e.target.value);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  commitCustomModel();
                                  if (customDraft.trim()) {
                                    setExpandedModel(customDraft.trim());
                                  }
                                }
                              }}
                              onBlur={() => {
                                if (customDraft.trim()) {
                                  commitCustomModel();
                                  setExpandedModel(customDraft.trim());
                                }
                              }}
                              placeholder="输入新模型 ID，回车保存"
                              autoComplete="off"
                            />
                          </label>
                          <label className="settings-engine-field">
                            API URL
                            <input
                              value={modelDraft.apiUrl}
                              onChange={(e) =>
                                setModelDraft({
                                  ...modelDraft,
                                  apiUrl: e.target.value,
                                })
                              }
                              placeholder="该模型对应的接口地址"
                              autoComplete="off"
                            />
                          </label>
                          <label className="settings-engine-field">
                            API Key
                            <input
                              type="password"
                              value={modelDraft.apiKey}
                              onChange={(e) =>
                                setModelDraft({
                                  ...modelDraft,
                                  apiKey: e.target.value,
                                })
                              }
                              placeholder="各模型独立保存"
                              autoComplete="off"
                            />
                          </label>
                          <div className="settings-engine-panel-actions">
                            <button
                              type="button"
                              className="settings-panel-save"
                              disabled={saving || panelSaving || !panelDirty}
                              onClick={() => void savePanel()}
                            >
                              添加
                            </button>
                            <button
                              type="button"
                              className="settings-panel-cancel"
                              onClick={cancelPanel}
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
                </div>
              )}
            </section>

            <section
              className={
                "settings-card settings-fold" +
                (generalOpen.engine ? "" : " is-collapsed")
              }
            >
              <div className="settings-card-head settings-fold-head">
                <button
                  type="button"
                  className="settings-fold-toggle"
                  aria-expanded={generalOpen.engine}
                  onClick={() => toggleGeneral("engine")}
                >
                  <span className="settings-fold-chevron" aria-hidden>
                    {generalOpen.engine ? "▾" : "▸"}
                  </span>
                  <h2>翻译引擎</h2>
                </button>
              </div>
              {generalOpen.engine && (
                <div className="settings-fold-body">
                  <div className="settings-fold-toolbar">
                    <button
                      type="button"
                      className="settings-test-btn"
                      data-tooltip="使用当前配置向各翻译引擎发送短文本，检查翻译是否正常。" aria-label="使用当前配置向各翻译引擎发送短文本，检查翻译是否正常。"
                      disabled={isTesting("engine-all")}
                      onClick={() => void testAllEngines()}
                    >
                      {isTesting("engine-all")
                        ? `测试中${batchProgress["engine-all"] ? ` ${batchProgress["engine-all"]}` : ""}`
                        : "测试全部引擎"}
                    </button>
                  </div>
              {testMsg.lit && tab === "general" && (
                <p
                  className={
                    testMsg.lit.ok
                      ? "settings-test-ok"
                      : "settings-test-fail"
                  }
                >
                  {testMsg.lit.message}
                </p>
              )}
              <p className="hint">
                配置翻译引擎凭证；文献、图片和文本翻译在各自页面选择引擎。
              </p>
              <div className="settings-engine-catalog">
                {catalogEngines.map((e) => {
                  const open = expandedEngine === e.id;
                  const usage = engineUsageIds(form, e.id);
                  const testKey = `engine:${e.id}`;
                  const cardResult = cardTestMsg[testKey];
                  const busy = isCardTesting(testKey);
                  const status = engineStatusMeta(engineKeys, e.id, cardResult);
                  return (
                    <div
                      key={e.id}
                      className={
                        "settings-engine-card" +
                        (open ? " is-open" : "") +
                        (usage.length > 0 ? " is-in-use" : "")
                      }
                    >
                      <div className="settings-engine-card-top">
                        <button
                          type="button"
                          className="settings-engine-card-btn"
                          onClick={() => onEngineCardClick(e.id)}
                        >
                          <span className="settings-engine-card-title">
                            <ConfigurationStatusBadge status={status.status}>
                              {status.statusText}
                            </ConfigurationStatusBadge>
                            <strong>{e.label}</strong>
                          </span>
                          <span className="settings-engine-card-hint">
                            {e.hint}
                          </span>
                          <UsageBadges ids={usage} />
                        </button>
                        <button
                          type="button"
                          className="settings-card-mini-test"
                          data-tooltip="使用当前配置向此引擎发送短文本，检查翻译是否正常。" aria-label="使用当前配置向此引擎发送短文本，检查翻译是否正常。"
                          disabled={busy}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            void testOneEngine(e.id);
                          }}
                        >
                          {busy ? "测试中" : "测试连接"}
                        </button>
                      </div>
                      {cardResult && (
                        <p
                          className={
                            cardResult.ok
                              ? "settings-card-test-ok"
                              : "settings-card-test-fail"
                          }
                        >
                          {cardResult.message}
                        </p>
                      )}
                      {open && (
                        <div className="settings-engine-panel">
                          {(e.credentialFields || []).map((field) => (
                            <label
                              key={field.key}
                              className="settings-engine-field"
                            >
                              {field.label}
                              <input
                                type={field.password ? "password" : "text"}
                                disabled={busy}
                                value={engineKeys[e.id]?.[field.key] || ""}
                                placeholder={field.placeholder || ""}
                                onChange={(ev) =>
                                  setEngineKeyField(
                                    e.id,
                                    field.key,
                                    ev.target.value,
                                  )
                                }
                                autoComplete="off"
                              />
                            </label>
                          ))}
                          {e.id === "google" && (
                            <p className="hint">
                              若直连超时，请到上方「网络代理」填写 Clash 等本地端口。
                            </p>
                          )}
                          <div className="settings-engine-panel-actions">
                            <button
                              type="button"
                              className="settings-panel-save"
                              disabled={saving || panelSaving || !panelDirty}
                              onClick={() => void savePanel()}
                            >
                              保存
                            </button>
                            <button
                              type="button"
                              className="settings-panel-cancel"
                              onClick={cancelPanel}
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
                </div>
              )}
            </section>
          </>}</RetainedSettingsTab>

        <RetainedSettingsTab active={tab === "chat"}>{<section className="settings-card">
            <div className="settings-card-head">
              <h2>对话</h2>
              <button
                type="button"
                className="settings-test-btn"
                disabled={isTesting("llm")}
                onClick={() => void runTest("llm")}
              >
                {isTesting("llm") ? "测试中" : "测试连接"}
              </button>
            </div>
            {testMsg.llm && (
              <p
                className={
                  testMsg.llm.ok
                    ? "settings-test-ok"
                    : "settings-test-fail"
                }
              >
                {testMsg.llm.message}
              </p>
            )}
            <div className="chat-setting-default">
              <label>默认模型
                <select value={defaultChatModel} onChange={event => applyModel(event.target.value)}>
                  {!defaultChatModel && <option value="" disabled>请选择模型</option>}
                  {defaultChatOptions.map(option => <option key={option.id} value={option.id} disabled={!option.configured}>
                    {option.label}{option.configured ? "" : " · 未配置"}
                  </option>)}
                </select>
              </label>
              <p className="hint">新建对话时使用。</p>
            </div>
            <section className="chat-setting-models" aria-label="对话可选模型">
              <header><h3>对话可选模型</h3><span>已选 {selectedChatModels.length} 个</span></header>
              <p className="hint">勾选要在输入框旁快速切换的模型。</p>
              <label className="chat-search chat-settings-search">
                <FeatureIcon feature="search" size={16} />
                <input type="search" aria-label="搜索已配置模型" placeholder="搜索已配置模型"
                  value={chatModelSearch} onChange={event => setChatModelSearch(event.target.value)} />
              </label>
              <div className="chat-setting-model-groups">
                {[false, true].map(local => {
                  const options = visibleChatModels.filter(option => option.local === local);
                  if (!options.length) return null;
                  const label = local ? "本地模型" : "在线模型";
                  return <section key={label} aria-label={label}>
                    <h4>{label}</h4>
                    {options.map(option => {
                      const checked = selectedChatModels.includes(option.id);
                      return <label key={option.id} className="chat-setting-model-option">
                        <input type="checkbox" checked={checked} disabled={checked && selectedChatModels.length === 1}
                          onChange={event => toggleChatModel(option.id, event.target.checked)} />
                        <span>{option.label}<small>{option.configured ? option.provider : "未配置"}</small></span>
                      </label>;
                    })}
                  </section>;
                })}
                {!visibleChatModels.length && <p className="hint">没有匹配的模型。</p>}
              </div>
            </section>
            <label>
              每次加载消息数
              <input
                type="number"
                min={10}
                max={500}
                step={10}
                value={form.messagePageSize}
                onChange={(e) =>
                  setForm({
                    ...form,
                    messagePageSize: Number(e.target.value) || 30,
                  })
                }
              />
            </label>
            <p className="hint">
              当前 API：{form.apiUrl || "（未配置）"}
            </p>
          </section>}</RetainedSettingsTab>

        <RetainedSettingsTab active={tab === "literature"}>{<>
            <section className="settings-card">
              <h2>文献翻译</h2>
              <OutputDirectoryField module="literature" label="图片导出目录" />
              <p className="hint">
                API 凭证和网络代理在「通用」配置。
              </p>
              <div className="settings-field">
                <span className="settings-field-label">
                  每次翻译最大长度（字符，0=
                  {litUsesLlm
                    ? "不限制"
                    : selectedEngine?.defaultMaxChars
                      ? `引擎默认≈${selectedEngine.defaultMaxChars}`
                      : "引擎默认"}
                  ）
                </span>
                <div className="settings-row settings-row-controls">
                  <MaxLengthInput
                    value={form.translateMaxLength}
                    onCommit={(n) => {
                      const next = { ...form, translateMaxLength: n };
                      formRef.current = next;
                      setForm(next);
                    }}
                  />
                  {showChunkOption ? (
                    <SettingToggle
                      checked={form.translateAutoChunk}
                      onChange={(v) =>
                        commitForm({ ...form, translateAutoChunk: v })
                      }
                      label="超过最大长度时自动分段并拼接"
                    />
                  ) : (
                    <div />
                  )}
                </div>
              </div>
            </section>

            <section className="settings-card">
              <div className="settings-mode-choice">
                <div className="settings-mode-choice-head">
                  <h2>翻译方式</h2>
                </div>

              <ModePanel
                enabled={!litUsesLlm}
                onSelect={() => {
                  const classic =
                    form.translateProvider !== "llm"
                      ? form.translateProvider
                      : litClassicProvider;
                  setLitClassicProvider(classic);
                  commitForm(
                    { ...form, translateProvider: classic },
                    true,
                    "**文献翻译** 翻译方式已切换为 **翻译引擎**",
                  );
                }}
              >
                <ModeSectionHead
                  title="翻译引擎"
                  enabled={!litUsesLlm}
                  testing={isTesting("lit")}
                  onTest={() => void runTest("lit")}
                />
                {testMsg.lit && (
                  <p
                    className={
                      testMsg.lit.ok
                        ? "settings-test-ok"
                        : "settings-test-fail"
                    }
                  >
                    {testMsg.lit.message}
                  </p>
                )}
                <div className="settings-field">
                  <span className="settings-field-label">选择引擎</span>
                  <div className="settings-engine-row">
                    <StatusSelect
                      className="settings-engine-status-select"
                      value={
                        form.translateProvider !== "llm"
                          ? form.translateProvider
                          : litClassicProvider
                      }
                      groups={[
                        {
                          label: "翻译引擎（可用优先）",
                          options: litClassicEngines.map((p) => {
                            const meta = engineStatusMeta(engineKeys, p.id, cardTestMsg[`engine:${p.id}`]);
                            return {
                              value: p.id,
                              title: p.label,
                              status: meta.status,
                              statusText: meta.statusText,
                            };
                          }),
                        },
                      ]}
                      onChange={(id) => {
                        const nextId = id as TranslateProvider;
                        setLitClassicProvider(nextId);
                        const next = { ...form, translateProvider: nextId };
                        formRef.current = next;
                        setForm(next);
                        autoSaveTab(next);
                      }}
                    />
                    {selectedEngine && (
                      <p className="engine-hint settings-engine-side-hint">
                        {selectedEngine.hint}
                      </p>
                    )}
                  </div>
                </div>
              </ModePanel>

              <ModePanel
                enabled={litUsesLlm}
                onSelect={() =>
                  commitForm(
                    { ...form, translateProvider: "llm" },
                    true,
                    "**文献翻译** 翻译方式已切换为 **大模型**",
                  )
                }
              >
                <ModeSectionHead
                  title="大模型翻译"
                  enabled={litUsesLlm}
                  testing={isTesting("litLlm")}
                  onTest={() => void runTest("litLlm")}
                />
                {testMsg.litLlm && (
                  <p
                    className={
                      testMsg.litLlm.ok
                        ? "settings-test-ok"
                        : "settings-test-fail"
                    }
                  >
                    {testMsg.litLlm.message}
                  </p>
                )}
                <p className="hint">
                  使用「通用」中已配置的厂商凭证。先选厂商，再选文献翻译所用模型。
                </p>
                <FeatureModelSelect
                  value={form.translateModel || form.model}
                  customModels={customModels}
                  isConfigured={modelConfigured}
                  presets={activePresets}
                  onChange={(model) => {
                    const next = {
                      ...form,
                      translateModel: model,
                      translateProvider: "llm" as const,
                    };
                    formRef.current = next;
                    setForm(next);
                    autoSaveTab(next);
                  }}
                />
                {litUsesLlm ? (
                  <div
                    className="settings-mode-llm-extra"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="settings-field">
                      <span className="settings-field-label">
                        上下文段落数（0=关闭）
                      </span>
                      <p className="hint">
                        将本次阅读中已翻译的前 N
                        段原文与译文一并发送，便于术语与文风衔接。切换文档后会清空历史。
                      </p>
                      <div className="settings-row settings-row-controls">
                        <MaxLengthInput
                          value={form.translateContextParagraphs}
                          min={0}
                          max={20}
                          onCommit={(n) => {
                            const next = {
                              ...form,
                              translateContextParagraphs: n,
                            };
                            formRef.current = next;
                            setForm(next);
                          }}
                        />
                      </div>
                    </div>
                    <ReplaceTable
                      title="文献术语表"
                      hint="注入大模型提示词，保证整篇文档专有名词译法一致。与「文本翻译」术语表相互独立。"
                      showInfo
                      showEnabled
                      rows={litGlossaryRows}
                      onChange={(rows) => {
                        const next = {
                          ...form,
                          translateGlossary: stringifyRules(rows),
                        };
                        formRef.current = next;
                        setForm(next);
                        if (rows.length !== litGlossaryRows.length) {
                          autoSaveTab(next);
                        }
                      }}
                    />
                    <div className="settings-rule-block">
                      <div className="settings-rule-head">
                        <h3>文献翻译提示词</h3>
                      </div>
                      <p className="hint">
                        选择类型即可切换；修改内容后需点「保存」，自定义需填写标题后点「新增」。文献页工具栏「提示词」按钮可同样管理。
                      </p>
                      <LiteraturePromptPanel
                        catalog={
                          resolveLiteraturePromptState({
                            catalogRaw: form.translatePromptCatalog,
                            activeIdRaw: form.translatePromptId,
                            legacyKind: form.translatePromptKind,
                            legacyPrompt: form.translatePrompt,
                          }).catalog
                        }
                        activeId={
                          resolveLiteraturePromptState({
                            catalogRaw: form.translatePromptCatalog,
                            activeIdRaw: form.translatePromptId,
                            legacyKind: form.translatePromptKind,
                            legacyPrompt: form.translatePrompt,
                          }).activeId
                        }
                        onCommit={({ catalog, activeId }) => {
                          const prompt =
                            catalog.find((c) => c.id === activeId)?.prompt ||
                            DEFAULT_LIT_PROMPT_GENERAL;
                          commitForm(
                            {
                              ...form,
                              translatePromptCatalog:
                                stringifyLiteraturePromptCatalog(catalog),
                              translatePromptId: activeId,
                              translatePromptKind: activeId,
                              translatePrompt: prompt,
                            },
                            true,
                            null,
                          );
                        }}
                      />
                    </div>
                  </div>
                ) : null}
              </ModePanel>
              </div>
            </section>
          </>}</RetainedSettingsTab>

        <RetainedSettingsTab active={tab === "image"}>{<>
            <section className="settings-card">
              <OcrModeTable context="image" selectedMode={form.imageOcrMode}
                status={ocrModelStatus} busy={ocrModelBusy} error={ocrStatusError}
                onRetry={() => void refreshOcrModelStatus()}
                onChoose={(mode) => void chooseOcrMode(mode, "image")}
                onUninstall={(mode) => setOcrUninstallConfirm({ mode })} />
              <h2 className="ocr-image-settings-title">图片文字识别</h2>
              <p className="hint">API 凭证与代理在「通用」配置。</p>
              <div className="settings-field">
                <span className="settings-field-label">
                  每次翻译最大长度（字符，0=
                  {ocrUsesLlm
                    ? "不限制"
                    : selectedOcrEngine?.defaultMaxChars
                      ? `引擎默认≈${selectedOcrEngine.defaultMaxChars}`
                      : "引擎默认"}
                  ）
                </span>
                <div className="settings-row settings-row-ocr-opts settings-row-controls">
                  <MaxLengthInput
                    value={form.ocrTranslateMaxLength}
                    onCommit={(n) => {
                      const next = { ...form, ocrTranslateMaxLength: n };
                      formRef.current = next;
                      setForm(next);
                    }}
                  />
                  {showOcrChunkOption ? (
                    <SettingToggle
                      checked={form.ocrTranslateAutoChunk}
                      onChange={(v) =>
                        commitForm({ ...form, ocrTranslateAutoChunk: v })
                      }
                      label="超过最大长度时自动分段并拼接"
                    />
                  ) : (
                    <div />
                  )}
                </div>
              </div>
              <p className="hint">
                源语言与目标语言用于翻译。
              </p>
            </section>

            <section className="settings-card">
              <div className="settings-mode-choice">
                <div className="settings-mode-choice-head">
                  <h2>翻译方式</h2>
                </div>

              <ModePanel
                enabled={!ocrUsesLlm}
                onSelect={() => {
                  const classic =
                    form.ocrTranslateProvider !== "llm"
                      ? form.ocrTranslateProvider
                      : ocrClassicProvider;
                  setOcrClassicProvider(classic);
                  commitForm(
                    { ...form, ocrTranslateProvider: classic },
                    true,
                    "**图片识别** 翻译方式已切换为 **翻译引擎**",
                  );
                }}
              >
                <ModeSectionHead
                  title="翻译引擎"
                  enabled={!ocrUsesLlm}
                  testing={isTesting("ocr")}
                  onTest={() => void runTest("ocr")}
                />
                {testMsg.ocr && (
                  <p
                    className={
                      testMsg.ocr.ok
                        ? "settings-test-ok"
                        : "settings-test-fail"
                    }
                  >
                    {testMsg.ocr.message}
                  </p>
                )}
                <div className="settings-field">
                  <span className="settings-field-label">选择引擎</span>
                  <div className="settings-engine-row">
                    <StatusSelect
                      className="settings-engine-status-select"
                      value={
                        form.ocrTranslateProvider !== "llm"
                          ? form.ocrTranslateProvider
                          : ocrClassicProvider
                      }
                      groups={[
                        {
                          label: "翻译引擎（可用优先）",
                          options: ocrClassicEngines.map((p) => {
                            const meta = engineStatusMeta(engineKeys, p.id, cardTestMsg[`engine:${p.id}`]);
                            return {
                              value: p.id,
                              title: p.label,
                              status: meta.status,
                              statusText: meta.statusText,
                            };
                          }),
                        },
                      ]}
                      onChange={(id) => {
                        const nextId = id as TranslateProvider;
                        setOcrClassicProvider(nextId);
                        const next = { ...form, ocrTranslateProvider: nextId };
                        formRef.current = next;
                        setForm(next);
                        autoSaveTab(next);
                      }}
                    />
                    {selectedOcrEngine && (
                      <p className="engine-hint settings-engine-side-hint">
                        {selectedOcrEngine.hint}
                      </p>
                    )}
                  </div>
                </div>
              </ModePanel>

              <ModePanel
                enabled={ocrUsesLlm}
                onSelect={() =>
                  commitForm(
                    { ...form, ocrTranslateProvider: "llm" },
                    true,
                    "**图片识别** 翻译方式已切换为 **大模型**",
                  )
                }
              >
                <ModeSectionHead
                  title="大模型翻译"
                  enabled={ocrUsesLlm}
                  testing={isTesting("ocrLlm")}
                  onTest={() => void runTest("ocrLlm")}
                />
                {testMsg.ocrLlm && (
                  <p
                    className={
                      testMsg.ocrLlm.ok
                        ? "settings-test-ok"
                        : "settings-test-fail"
                    }
                  >
                    {testMsg.ocrLlm.message}
                  </p>
                )}
                <p className="hint">
                  使用「通用」中已配置的厂商凭证。先选厂商，再选图片翻译所用模型。
                </p>
                <FeatureModelSelect
                  value={form.ocrTranslateModel || form.model}
                  customModels={customModels}
                  isConfigured={modelConfigured}
                  presets={activePresets}
                  onChange={(model) => {
                    const next = {
                      ...form,
                      ocrTranslateModel: model,
                      ocrTranslateProvider: "llm" as const,
                    };
                    formRef.current = next;
                    setForm(next);
                    autoSaveTab(next);
                  }}
                />
              </ModePanel>
              </div>
            </section>
          </>}</RetainedSettingsTab>

        <RetainedSettingsTab active={tab === "text"}>{<>
            <TextOutputSettings />

            <section className="settings-card">
              <div className="settings-mode-choice">
                <div className="settings-mode-choice-head">
                  <h2>翻译方式</h2>
                  <p className="hint">API 凭证和网络代理在「通用」配置。</p>
                </div>

              <ModePanel
                enabled={!textUsesLlm}
                onSelect={() => {
                  const classic =
                    form.textTranslateProvider !== "llm"
                      ? form.textTranslateProvider
                      : textClassicProvider;
                  setTextClassicProvider(classic);
                  commitForm(
                    { ...form, textTranslateProvider: classic },
                    true,
                    "**文本翻译** 翻译方式已切换为 **翻译引擎**",
                  );
                }}
              >
                <ModeSectionHead
                  title="翻译引擎"
                  enabled={!textUsesLlm}
                  testing={isTesting("text")}
                  onTest={() => void runTest("text")}
                />
                {testMsg.text && (
                  <p
                    className={
                      testMsg.text.ok
                        ? "settings-test-ok"
                        : "settings-test-fail"
                    }
                  >
                    {testMsg.text.message}
                  </p>
                )}
                <div className="settings-field">
                  <span className="settings-field-label">选择引擎</span>
                  <div className="settings-engine-row">
                    <StatusSelect
                      className="settings-engine-status-select"
                      value={
                        form.textTranslateProvider !== "llm"
                          ? form.textTranslateProvider
                          : textClassicProvider
                      }
                      groups={[
                        {
                          label: "翻译引擎（可用优先）",
                          options: textClassicEngines.map((p) => {
                            const meta = engineStatusMeta(engineKeys, p.id, cardTestMsg[`engine:${p.id}`]);
                            return {
                              value: p.id,
                              title: p.label,
                              status: meta.status,
                              statusText: meta.statusText,
                            };
                          }),
                        },
                      ]}
                      onChange={(id) => {
                        const nextId = id as TranslateProvider;
                        setTextClassicProvider(nextId);
                        const next = { ...form, textTranslateProvider: nextId };
                        formRef.current = next;
                        setForm(next);
                        autoSaveTab(next);
                      }}
                    />
                    {selectedTextEngine && (
                      <p className="engine-hint settings-engine-side-hint">
                        {selectedTextEngine.hint}
                      </p>
                    )}
                  </div>
                </div>
              </ModePanel>

              <ModePanel
                enabled={textUsesLlm}
                onSelect={() =>
                  commitForm(
                    { ...form, textTranslateProvider: "llm" },
                    true,
                    "**文本翻译** 翻译方式已切换为 **大模型**",
                  )
                }
              >
                <ModeSectionHead
                  title="大模型翻译"
                  enabled={textUsesLlm}
                  testing={isTesting("textLlm")}
                  onTest={() => void runTest("textLlm")}
                />
                {testMsg.textLlm && (
                  <p
                    className={
                      testMsg.textLlm.ok
                        ? "settings-test-ok"
                        : "settings-test-fail"
                    }
                  >
                    {testMsg.textLlm.message}
                  </p>
                )}
                <p className="hint">
                  使用「通用」中已配置的厂商凭证。先选厂商，再选文本翻译所用模型。各场景提示词请在下方「翻译提示词」中配置。
                </p>
                <FeatureModelSelect
                  value={form.textTranslateModel || form.model}
                  customModels={customModels}
                  isConfigured={modelConfigured}
                  presets={activePresets}
                  onChange={(model) => {
                    const next = {
                      ...form,
                      textTranslateModel: model,
                      textTranslateProvider: "llm" as const,
                    };
                    formRef.current = next;
                    setForm(next);
                    autoSaveTab(next);
                  }}
                />
              </ModePanel>
              </div>
            </section>

            <section className="settings-card">
              <h2>翻译提示词</h2>
              <p className="hint">
                按导入场景分别配置系统提示词。新建工程时会写入对应场景；字幕开启「重组时间轴」后使用重组专用提示词。
              </p>
              {(() => {
                const promptItems = [
                  {
                    id: "plain" as const,
                    key: "textTranslatePrompt" as const,
                    title: "纯文本",
                    hint: "用于 .txt 等普通文本分段翻译。",
                    fallback: DEFAULT_TEXT_PROMPT,
                  },
                  {
                    id: "mtool" as const,
                    key: "textPromptMtool" as const,
                    title: "MTool",
                    hint: "用于 JSON 字串表；请强调占位符与转义符原样保留。",
                    fallback: DEFAULT_MTOOL_PROMPT,
                  },
                  {
                    id: "subtitle" as const,
                    key: "textPromptSubtitle" as const,
                    title: "字幕（不重组）",
                    hint: "用于 SRT/ASS 按原时间轴翻译（可能含 ASR 碎句/多行并译）。",
                    fallback: DEFAULT_SUBTITLE_PROMPT,
                  },
                  {
                    id: "subtitleRetime" as const,
                    key: "textPromptSubtitleRetime" as const,
                    title: "字幕（重组后）",
                    hint: "用于已完成时间轴重组、每行已是完整句子后的字幕翻译。",
                    fallback: DEFAULT_SUBTITLE_RETIME_TRANSLATE_PROMPT,
                  },
                ];
                const active =
                  promptItems.find((item) => item.id === promptTab) ||
                  promptItems[0];
                return (
                  <>
                    <div className="settings-subtabs" role="tablist">
                      {promptItems.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          role="tab"
                          aria-selected={promptTab === item.id}
                          className={
                            "settings-subtab" +
                            (promptTab === item.id ? " active" : "")
                          }
                          onClick={() => setPromptTab(item.id)}
                        >
                          {item.title}
                        </button>
                      ))}
                    </div>
                    <div className="settings-subtab-panel" role="tabpanel">
                      <div className="settings-subtab-panel-head">
                        <p className="hint">{active.hint}</p>
                        <button
                          type="button"
                          className="settings-test-btn"
                          onClick={() =>
                            commitForm({
                              ...form,
                              [active.key]: active.fallback,
                            })
                          }
                        >
                          恢复默认
                        </button>
                      </div>
                      <textarea
                        className="settings-prompt"
                        rows={7}
                        value={form[active.key]}
                        onChange={(e) => {
                          const next = {
                            ...form,
                            [active.key]: e.target.value,
                          };
                          formRef.current = next;
                          setForm(next);
                        }}
                      />
                    </div>
                  </>
                );
              })()}
            </section>

            <ReplaceTable
              title="术语表"
              hint="翻译时注入大模型提示，保证专有名词一致。"
              showInfo
              rows={glossaryRows}
              onChange={(rows) => {
                const next = {
                  ...form,
                  textGlossary: stringifyRules(
                    rows.filter((r) => r.src.trim() || r.dst.trim()),
                  ),
                };
                formRef.current = next;
                setForm(next);
                if (rows.length !== glossaryRows.length) autoSaveTab(next);
              }}
            />
            <ReplaceTable
              title="译前替换"
              hint="翻译前对原文做精确替换（按词长优先）。"
              rows={preRows}
              onChange={(rows) => {
                const next = {
                  ...form,
                  textPreReplace: stringifyRules(
                    rows.filter((r) => r.src.trim() || r.dst.trim()),
                  ),
                };
                formRef.current = next;
                setForm(next);
                if (rows.length !== preRows.length) autoSaveTab(next);
              }}
            />
            <ReplaceTable
              title="译后替换"
              hint="翻译完成后对译文做精确替换。"
              rows={postRows}
              onChange={(rows) => {
                const next = {
                  ...form,
                  textPostReplace: stringifyRules(
                    rows.filter((r) => r.src.trim() || r.dst.trim()),
                  ),
                };
                formRef.current = next;
                setForm(next);
                if (rows.length !== postRows.length) autoSaveTab(next);
              }}
            />
          </>}</RetainedSettingsTab>
        <RetainedSettingsTab active={tab === "unity"}>{<><TrainingPythonSettings/><LlmRuntimeSettings/><GamePromptPoolPanel notify={notify}/>
          <UnitySettingsPanel
            ref={unityPanelRef}
            active={active && tab === "unity"}
            notify={notify}
            onTargetChange={setUnityTarget}
            onDirtyChange={setUnityDirty}
          /></>}</RetainedSettingsTab>
        <RetainedSettingsTab active={tab === "pricing"}>{<PricingPanel
            ref={pricingPanelRef}
            active={active && tab === "pricing"}
            vendorModelsOverride={vendorModelsOverride}
            scrollbarHost={pricingScrollbarHost}
            notify={notify}
            onDirtyChange={setPricingDirty}
          />}</RetainedSettingsTab>
        <RetainedSettingsTab active={tab === "speech"}>{<SpeechModelPanel />}</RetainedSettingsTab>
        <StoragePanel active={active && tab === "storage"} />
      </div>

      {tab === "pricing" ? (
        <div
          ref={setPricingScrollbarHost}
          className="settings-pricing-scrollbar-slot"
        />
      ) : null}

      {tab === "speech" && TAB_NAV.speech && onNavigate && <div className="settings-save-bar"><button className="settings-goto-page" onClick={() => onNavigate("speech")}>前往语音转文字</button></div>}
      {tab !== "storage" && tab !== "speech" && <div className="settings-save-bar">
        <div className="settings-save-bar-text">
          <strong>保存当前页</strong>
          <span>
            {tab === "unity"
              ? unityTarget.hasGame
                ? "写入当前游戏 Config.ini，并同步更新通用模板。"
                : "当前无选中游戏：保存为通用 AutoTranslator 模板（各游戏格式相同）。"
              : tab === "pricing"
                ? "保存模型单价与日期区间到 pricing.json；统计页按事件日期估算费用。"
                : `仅保存「${TAB_LABELS[tab]}」；下拉即时保存，输入框失焦后自动保存。`}
          </span>
        </div>
        <div className="settings-save-bar-actions">
          {TAB_NAV[tab] && onNavigate ? (
            <button
              type="button"
              className="settings-goto-page"
              onClick={() => onNavigate(TAB_NAV[tab]!.page)}
            >
              {TAB_NAV[tab]!.label}
            </button>
          ) : null}
          {tab === "pricing" && pricingDirty ? (
            <button
              type="button"
              className={
                "settings-discard-current" + (saving ? " is-saving" : "")
              }
              disabled={saving}
              onClick={() => void discardPricingChanges()}
            >
              取消修改
            </button>
          ) : null}
          <button
            type="button"
            className={
              "settings-save-current" + (saving ? " is-saving" : "")
            }
            disabled={
              saving || !currentPageDirty
            }
            data-tooltip={
              !currentPageDirty
                ? `${TAB_LABELS[tab]}无修改，无需保存`
                : undefined
            } aria-label={
              !currentPageDirty
                ? `${TAB_LABELS[tab]}无修改，无需保存`
                : undefined
            }
            onClick={() => void saveCurrentPage()}
          >
            {saving
              ? "保存中…"
              : tab === "unity"
                ? unityTarget.hasGame
                  ? "保存到当前游戏"
                  : "保存通用模板"
                : tab === "pricing"
                  ? "保存价目表"
                  : `保存「${TAB_LABELS[tab]}」设置`}
          </button>
        </div>
      </div>}
    </div>
  );
}
