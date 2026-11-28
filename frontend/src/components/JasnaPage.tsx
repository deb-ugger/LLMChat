import { useEffect, useId, useMemo, useRef, useState } from "react";
import { open as choose } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { Channel, invoke } from "@tauri-apps/api/core";
import { cancelJasna, inspectJasna, isJasnaImage, loadJasnaConfig, processJasna, saveJasnaConfig, queryJasna, jasnaCliFields, jasnaFieldEnabled, jasnaFieldBounds, jasnaVideoModels, jasnaModelLabels, type JasnaCliField, type JasnaConfig, type JasnaOptions } from "../jasna";
import { fileStat, readFileBytes } from "../localDocFile";
import { readJasnaSession, saveJasnaSession, type JasnaSession, type JasnaItem as Item, type JasnaNumericField } from "../jasnaSession";
import { registerAppCloseGuard } from "../appClose";
import { GameImageViewer, type GameImageViews } from "./GameImageViewer";
import { showAppNotice } from "./AppNotice";
import { useDatasetListSplit } from "../hooks/useDatasetListSplit";
import { jasnaFieldPlacement, jasnaOptionsForInput, jasnaTabs, type JasnaTab } from "../jasnaLayout";
import "../styles/jasna.css";

const filename = (path: string) => path.split(/[\\/]/).at(-1) || path;
const states = { queued: "待处理", running: "处理中", done: "完成", failed: "失败", stopped: "已停止" };
const defaultOptions: JasnaOptions = { steps: 25, strength: .6, seed: 1, model: "basicvsrpp", secondary: "none" };
const numericFields = ["steps", "strength", "seed"] as const;
const numericSettings = {
  steps: { label: "采样步数", min: 1, max: 100, integer: true, help: "控制图片重绘的采样迭代次数，增加步数通常会增加处理耗时。范围 1–100，整数。" },
  strength: { label: "去噪强度", min: .05, max: .7, integer: false, help: "控制图片重绘对原图的改动幅度。值越低越贴近原图，值越高越允许重新生成细节。范围 0.05–0.70。" },
  seed: { label: "随机种子", min: 0, max: 4294967295, integer: true, help: "固定随机数起点，在相同输入、模型和参数下便于复现结果；更换种子可得到不同候选。用于图片；LTX 视频使用单独的种子参数。范围 0–4294967295，整数。" },
};
function numericError(field: JasnaNumericField, text: string) {
  if (!text.trim()) return "请填写数字";
  const value = Number(text), setting = numericSettings[field];
  if (!Number.isFinite(value)) return "请输入有效数字";
  if (value < setting.min || value > setting.max || (setting.integer && !Number.isInteger(value)))
    return "请输入 " + setting.min + "–" + setting.max + " 之间的" + (setting.integer ? "整数" : "数字");
  return "";
}
function pythonEnvironmentName(path: string) {
  const parts = path.replaceAll("\\", "/").split("/").filter(Boolean);
  const parent = parts.at(-2);
  return /^(scripts|bin)$/i.test(parent || "") ? parts.at(-3) || "Python" : parent || "Python";
}

export function JasnaPage({ active, onRunningChange }: { active: boolean; onRunningChange?: (running: boolean) => void }) {
  const [session, setSession] = useState<JasnaSession | null>();
  const [error, setError] = useState(""), [retry, setRetry] = useState(0);
  useEffect(() => {
    let live = true;
    void readJasnaSession().then(value => { if (live) setSession(value); }).catch(error => { if (live) setError(String(error)); });
    return () => { live = false; };
  }, [retry]);
  if (error) return <section className="jasna-page"><p role="alert">恢复 Jasna 处理记录失败：{error}</p>
    <button type="button" className="unity-btn" onClick={() => { setError(""); setRetry(value => value + 1); }}>重试</button></section>;
  if (session === undefined) return <p className="hint" role="status">正在恢复 Jasna 处理记录…</p>;
  return <JasnaWorkspace active={active} onRunningChange={onRunningChange} initial={session} />;
}

function JasnaWorkspace({ active, onRunningChange, initial }: { active: boolean; onRunningChange?: (running: boolean) => void; initial: JasnaSession | null }) {
  const numericId = useId();
  const [config, setConfig] = useState<JasnaConfig>({ executable: "", python: "", outputDirectory: "" });
  const [loaded, setLoaded] = useState(false), [checking, setChecking] = useState(false);
  const [authorization, setAuthorization] = useState("尚未检查");
  const [authorizationTone, setAuthorizationTone] = useState<"idle" | "ok" | "warn">("idle");
  const [programs, setPrograms] = useState<string[]>([]), [selectingProgram, setSelectingProgram] = useState(false);
  const [pythons, setPythons] = useState<string[]>([]);
  const discovering = useRef(false);
  const [options, setOptions] = useState<JasnaOptions>(() => ({ ...defaultOptions, ...initial?.options,
    operation: initial?.options.operation === "stream" ? "stream" : "process",
    cli: initial?.options.cli ?? (initial ? { "--ltx-seed": String(initial.options.seed) } : {}) }));
  const [settingsPage, setSettingsPage] = useState(false), [benchmarkPage, setBenchmarkPage] = useState(false);
  const [tab, setTab] = useState<JasnaTab>("修复"), [advanced, setAdvanced] = useState(false);
  const [resultsOpen, setResultsOpen] = useState(!!initial?.selected);
  const queueSplit = useDatasetListSplit(active, { storageKey: "llmchat-jasna-queue-width", defaultWidth: 280,
    minWidth: 220, reserveDetail: 370, dividerLabel: "调整文件队列宽度",
    resetTooltip: "拖动调整队列宽度；双击恢复280px；方向键调整，Home/End到边界" });
  const [officialInfo, setOfficialInfo] = useState(""), [licenseCode, setLicenseCode] = useState(""), [online, setOnline] = useState(false);
  const [resultIndex, setResultIndex] = useState(0);
  const [cliErrors, setCliErrors] = useState<Record<string, string>>({});
  const baseFlags = new Set(["--sd15-steps", "--sd15-strength", "--sd15-seed", "--restoration-model-name", "--secondary-restoration"]);
  const extraFields = jasnaCliFields.filter(field => !baseFlags.has(field.flag));
  const effectiveOptions = { ...options, operation: benchmarkPage ? "benchmark" as const : options.operation };
  function revealField(field: JasnaCliField) {
    const place = jasnaFieldPlacement(field);
    setSettingsPage(place.tab === "设置"); setBenchmarkPage(place.tab === "测试");
    if (place.tab !== "设置" && place.tab !== "测试") setTab(place.tab);
    if (place.advanced) setAdvanced(true);
  }
  function changeCli(flag: string, value: string | boolean) {
    setOptions(previous => ({ ...previous, cli: { ...previous.cli, [flag]: value } }));
    setCliErrors(previous => ({ ...previous, [flag]: "" }));
  }
  function finishCliNumber(field: typeof jasnaCliFields[number]) {
    const text = options.cli?.[field.flag];
    if (text === undefined) return;
    const error = String(text).trim() === "" ? "请填写数字" : !Number.isFinite(Number(text)) ? "请输入有效数字" :
      field.type === "integer" && !Number.isInteger(Number(text)) ? "请输入整数" : "";
    const bounds = jasnaFieldBounds(field, options);
    if (!error) changeCli(field.flag, String(Math.min(bounds.max ?? Infinity, Math.max(bounds.min ?? -Infinity, Number(text)))));
    setCliErrors(previous => ({ ...previous, [field.flag]: error }));
  }
  async function officialQuery(operation: "help" | "version" | "activation-status" | "activate") {
    setChecking(true);
    try {
      const result = await queryJasna(config, operation, licenseCode, online);
      setOfficialInfo(result.log);
      if (operation === "activate" || operation === "activation-status") {
        setAuthorization(result.log.trim()); setAuthorizationTone("ok");
      }
      if (operation === "activate") { setLicenseCode(""); showAppNotice("官方激活完成"); }
    } catch (error) { showAppNotice(String(error), "error"); }
    finally { setChecking(false); }
  }
  const [drafts, setDrafts] = useState<Record<JasnaNumericField, string>>(initial?.drafts ?? {
    steps: String(options.steps), strength: String(options.strength), seed: String(options.seed),
  });
  const [errors, setErrors] = useState<Partial<Record<JasnaNumericField, string>>>(() => initial ?
    Object.fromEntries(numericFields.map(field => [field, numericError(field, initial.drafts[field])])) : {});
  const [items, setItems] = useState<Item[]>(() => (initial?.items ?? []).map(item => item.state === "running" ?
    { ...item, state: "stopped", error: "上次处理未完成，可重新开始" } : item));
  const [busy, setBusy] = useState(false), [status, setStatus] = useState(initial?.items.some(item => item.state === "running") ? "已恢复处理记录，未完成项可重新开始" : initial?.status ?? "");
  const [selected, setSelected] = useState(initial?.selected ?? "");
  const [viewer, setViewer] = useState<{ name: string; views: GameImageViews }>();
  const task = useRef<{ controller: AbortController; promptId?: string } | undefined>(undefined);
  const persistedStatus = busy ? "上次处理未完成" : status;
  const snapshot = useMemo<JasnaSession>(() => ({ items, selected, options, drafts, status: persistedStatus }), [items, selected, options, drafts, persistedStatus]);
  const latestSession = useRef(snapshot); latestSession.current = snapshot;
  useEffect(() => { void saveJasnaSession(snapshot).catch(error => showAppNotice("保存 Jasna 处理记录失败：" + String(error), "error")); }, [snapshot]);
  useEffect(() => {
    let live = true, unregister: (() => void) | undefined;
    void registerAppCloseGuard(async () => { await saveJasnaSession(latestSession.current); return true; })
      .then(remove => { if (live) unregister = remove; else remove(); }).catch(error => showAppNotice("注册 Jasna 保存流程失败：" + String(error), "error"));
    return () => { live = false; unregister?.(); };
  }, []);
  useEffect(() => { onRunningChange?.(busy); return () => onRunningChange?.(false); }, [busy, onRunningChange]);
  useEffect(() => {
    if (!active || loaded) return;
    let live = true;
    void loadJasnaConfig().then(value => { if (live) { setConfig(value); setLoaded(true); } })
      .catch(error => { if (live) { setStatus("读取本地配置失败 · " + String(error)); setLoaded(true); } });
    return () => { live = false; };
  }, [active, loaded]);
  useEffect(() => { if (active && loaded) void refreshInstallations(); }, [active, loaded]);
  useEffect(() => () => {
    task.current?.controller.abort();
    if (task.current?.promptId) void cancelJasna(task.current.promptId).catch(console.error);
  }, []);
  function changeConfig(patch: Partial<JasnaConfig>) {
    const next = { ...config, ...patch }; setConfig(next); saveJasnaConfig(next);
    if (patch.executable !== undefined || patch.python !== undefined) { setAuthorization("尚未检查"); setAuthorizationTone("idle"); }
  }
  async function browse(field: "executable" | "outputDirectory") {
    try {
      const value = await choose(field === "executable" ? { directory: true, multiple: false, title: "选择官方 Jasna 程序目录", defaultPath: config.executable.replace(/[^/\\]+$/, "") || undefined }
        : { directory: true, multiple: false, defaultPath: config.outputDirectory || undefined });
      if (typeof value !== "string") return;
      if (field === "executable") {
        const executable = value.replace(/[\\/]$/, "") + "/jasna.exe";
        try { await fileStat(executable); } catch { throw new Error("所选目录中没有找到 jasna.exe，请选择官方程序所在目录"); }
        changeConfig({ executable });
      } else changeConfig({ outputDirectory: value });
    } catch (error) { showAppNotice(String(error), "error"); }
  }
  async function refreshInstallations() {
    if (discovering.current || busy || checking || selectingProgram) return;
    discovering.current = true;
    try {
      const discovery = await invoke<{ environments: Record<string, { executable?: string; python?: string }>; training?: { python?: string } }>("run_style_redraw", {
        directory: "", image: "", steps: 1, regions: [], mode: "scheme-environments", profile: {}, progress: new Channel<string>(),
      });
      const existing = async (paths: (string | undefined)[]) => {
        const checked = await Promise.all([...new Set(paths.filter((path): path is string => !!path))].map(async path => {
          try { await fileStat(path); return path; } catch { return undefined; }
        }));
        return checked.filter((path): path is string => !!path);
      };
      const [foundPrograms, foundPythons] = await Promise.all([
        existing([discovery.environments.jasna?.executable]),
        existing([...Object.values(discovery.environments).map(environment => environment.python), discovery.training?.python]),
      ]);
      setPrograms(foundPrograms); setPythons(foundPythons);
    } catch (error) { showAppNotice("读取安装清单失败：" + String(error), "error"); }
    finally { discovering.current = false; }
  }
  async function chooseRuntime(field: "executable" | "python", value: string) {
    if (value !== "__manual__") { changeConfig({ [field]: value }); return; }
    setSelectingProgram(true);
    try {
      if (field === "executable") { await browse("executable"); return; }
      const python = await choose({ multiple: false, title: "选择 Python 程序", defaultPath: config.python || undefined,
        filters: [{ name: "Python 程序", extensions: ["exe"] }] });
      if (typeof python === "string") { await fileStat(python); changeConfig({ python }); }
    } catch (error) { showAppNotice("选择 Python 程序失败：" + String(error), "error"); }
    finally { setSelectingProgram(false); }
  }
  async function addFiles(folder = false) {
    try {
      const paths = await choose({ multiple: true, directory: folder, filters: [{ name: "图片和视频", extensions: ["png","jpg","jpeg","webp","bmp","tif","tiff","mp4","mkv","avi","mov","wmv","flv","webm"] }] });
      if (!paths) return;
      const values = typeof paths === "string" ? [paths] : paths;
      setItems(previous => [...previous, ...values.filter(input => !previous.some(item => item.input === input)).map(input => ({ id: crypto.randomUUID(), input, kind: folder ? "folder" as const : undefined, state: "queued" as const }))]);
    } catch (error) { showAppNotice(String(error), "error"); }
  }
  async function check() {
    setChecking(true); setAuthorization("检查中…"); setAuthorizationTone("idle");
    try {
      const value = await inspectJasna(config);
      setAuthorization(value.ready ? (value.authorization || "官方程序就绪") : value.missing.join("、"));
      setAuthorizationTone(value.ready ? "ok" : "warn");
    } catch (error) { setAuthorization(String(error)); setAuthorizationTone("warn"); }
    finally { setChecking(false); }
  }
  function editNumber(field: JasnaNumericField, text: string) {
    if (!(field === "strength" ? /^\d*(?:\.\d*)?$/ : /^\d*$/).test(text)) return;
    setDrafts(previous => ({ ...previous, [field]: text }));
    setErrors(previous => ({ ...previous, [field]: "" }));
    if (!numericError(field, text)) setOptions(previous => ({ ...previous, [field]: Number(text) }));
  }
  function finishNumber(field: JasnaNumericField) {
    const text = drafts[field], setting = numericSettings[field];
    if (!text.trim() || !Number.isFinite(Number(text))) {
      setErrors(previous => ({ ...previous, [field]: !text.trim() ? "请填写数字" : "请输入有效数字" }));
      return;
    }
    const value = Math.min(setting.max, Math.max(setting.min, Number(text)));
    setErrors(previous => ({ ...previous, [field]: "" }));
    setDrafts(previous => ({ ...previous, [field]: String(value) }));
    setOptions(previous => ({ ...previous, [field]: value }));
  }
  function validatedOptions(targets: Item[], operation: JasnaOptions["operation"]): JasnaOptions | undefined {
    const images = operation === "process" && targets.some(item => item.kind === "folder" || isJasnaImage(item.input));
    const videos = operation !== "benchmark" && targets.some(item => item.kind === "folder" || !isJasnaImage(item.input));
    if (videos && options.model.startsWith("ltx") && operation === "stream") {
      setTab("修复"); showAppNotice("LTX 不支持流媒体，请选择 BasicVSR++", "error"); return;
    }
    if (videos && options.model.startsWith("ltx") && !options.cli?.["--ltx-auto-split"] && !["none", "rtx-super-res"].includes(options.secondary)) {
      setTab("增强"); showAppNotice("LTX 局部增强仅支持关闭或 RTX Super Resolution", "error"); return;
    }
    const nextErrors = Object.fromEntries(numericFields.map(field => [field, images ? numericError(field, drafts[field]) : ""]));
    setErrors(nextErrors);
    if (Object.values(nextErrors).some(Boolean)) { setSettingsPage(false); setBenchmarkPage(false); setTab("修复"); return; }
    for (const field of extraFields) {
      const value = options.cli?.[field.flag];
      if (value === undefined || !jasnaFieldEnabled(field, { ...options, operation })) continue;
      if (field.scope === "image" && !images) continue;
      if (field.scope === "stream" && operation !== "stream") continue;
      if (field.scope === "benchmark" && operation !== "benchmark") continue;
      if (field.scope === "video" && (operation === "benchmark" || targets.every(item => isJasnaImage(item.input) && item.kind !== "folder"))) continue;
      if (field.choices && value !== "" && !field.choices.some(choice => String(choice) === String(value))) {
        setCliErrors(previous => ({ ...previous, [field.flag]: "请选择有效选项" })); revealField(field); return;
      }
      if (field.type === "integer" || field.type === "number") {
        const number = Number(value), bounds = jasnaFieldBounds(field, options);
        if (String(value).trim() === "" || !Number.isFinite(number) || (field.type === "integer" && !Number.isInteger(number)) ||
          (bounds.min !== undefined && number < bounds.min) || (bounds.max !== undefined && number > bounds.max)) {
          setCliErrors(previous => ({ ...previous, [field.flag]: String(value).trim() === "" ? "请填写数字" : "请输入范围内的有效数字" }));
          revealField(field); return;
        }
      }
    }
    return { ...options, operation, ...(images ? { steps: Number(drafts.steps), strength: Number(drafts.strength), seed: Number(drafts.seed) } : {}) };
  }
  async function run() {
    if (task.current) return;
    const operation = benchmarkPage ? "benchmark" : options.operation ?? "process";
    const pending = items.filter(item => item.state !== "done");
    let targets = pending.length ? pending : items;
    if (operation === "benchmark") {
      const item: Item = { id: crypto.randomUUID(), input: "Jasna 性能测试", kind: "benchmark", state: "queued" };
      targets = [item];
    } else targets = targets.filter(item => item.kind !== "benchmark");
    if (operation === "stream") targets = targets.filter(item => item.kind !== "folder" && !isJasnaImage(item.input));
    if (!targets.length) { showAppNotice("请添加待处理文件"); return; }
    const settings = validatedOptions(targets, operation); if (!settings) return;
    if (!config.executable || !config.python || ((settings.operation ?? "process") === "process" && !config.outputDirectory)) { showAppNotice("请完成程序、调度环境及输出目录配置"); return; }
    if (settings.operation === "benchmark") setItems(previous => [...previous, ...targets]);
    const current = { controller: new AbortController(), promptId: undefined as string | undefined };
    const environment = { ...config };
    task.current = current; setBusy(true);
    const update = (id: string, patch: Partial<Item>) => setItems(previous => previous.map(item => item.id === id ? { ...item, ...patch } : item));
    try {
      for (const item of targets) {
        if (current.controller.signal.aborted) break;
        const promptId = crypto.randomUUID(); current.promptId = promptId;
        const resume = (item.state === "stopped" || item.state === "failed") && !!item.outputToken &&
          JSON.stringify(item.configuration) === JSON.stringify(settings) && item.outputDirectory === environment.outputDirectory;
        const outputToken = resume ? item.outputToken! : crypto.randomUUID();
        const itemSettings = jasnaOptionsForInput(settings, jasnaCliFields, item.input, item.kind);
        const started = performance.now(); setSelected(item.id);
        const parameters = isJasnaImage(item.input) ? `SD 1.5 · ${settings.steps} 步 · 去噪 ${settings.strength} · 种子 ${settings.seed}`
          : `${settings.model} · ${settings.secondary}`;
        update(item.id, { state: "running", outputToken, configuration: settings, outputDirectory: environment.outputDirectory, unchanged: undefined, error: undefined, output: undefined, outputs: undefined, log: undefined, parameters: (settings.operation ?? "process") + " · " + parameters });
        setStatus("正在处理 · " + filename(item.input));
        try {
          const value = await processJasna(environment, item.input, itemSettings, promptId, message => {
            if (!current.controller.signal.aborted) {
              setStatus(filename(item.input) + " · " + message);
              setItems(previous => previous.map(entry => entry.id === item.id ? { ...entry, log: ((entry.log ?? "") + message + "\n").slice(-65536) } : entry));
            }
          }, { outputToken, resume });
          current.controller.signal.throwIfAborted();
          update(item.id, { state: "done", output: value.path || undefined, outputs: value.paths, unchanged: value.unchanged, log: value.log, seconds: (performance.now()-started)/1000 });
        } catch (error) {
          setResultsOpen(true);
          update(item.id, { state: current.controller.signal.aborted ? "stopped" : "failed", error: String(error), seconds: (performance.now()-started)/1000 });
        }
      }
    } finally { task.current = undefined; setBusy(false); setStatus(current.controller.signal.aborted ? "已停止" : "队列处理完成"); }
  }
  async function stop() {
    const current = task.current; if (!current) return;
    current.controller.abort(); setStatus("正在停止官方任务…");
    if (current.promptId) try { await cancelJasna(current.promptId); } catch (error) { showAppNotice(String(error), "error"); }
  }
  async function preview(item: Item, resultPath = item.outputs?.[resultIndex] || item.output) {
    if (!isJasnaImage(item.input)) { if (item.output) void api.openPath(item.output).catch(error => showAppNotice(String(error), "error")); return; }
    try {
      const paths = resultPath ? [item.input, resultPath] : [item.input];
      const views = await Promise.all(paths.map(async (path, index) => {
        const blob = new Blob([await readFileBytes(path)]), bitmap = await createImageBitmap(blob);
        const view = { label: index ? "Jasna 结果" : "原图", width: bitmap.width, height: bitmap.height, src: blob };
        bitmap.close(); return view;
      }));
      setViewer({ name: filename(item.input), views: [views[0], ...views.slice(1)] });
    } catch (error) { showAppNotice(String(error), "error"); }
  }
  const detail = items.find(item => item.id === selected);
  function selectItem(id: string) { setSelected(id); setResultIndex(0); setResultsOpen(true); }
  const defaultDescription = (value: string | number | boolean | null) => value === null || value === "" ? "官方自动" : typeof value === "boolean" ? (value ? "开启" : "关闭") : String(value);
  const choiceLabel = (value: string | number) => ({ none: "关闭", auto: "自动", low: "低", medium: "中", high: "高", ultra: "最高", full: "完整", half: "一半", max: "最快", default: "默认", natural: "自然", cinematic: "电影", shutdown: "关机", command: "执行命令", off: "关闭", sbs: "左右", "sbs-fisheye": "左右鱼眼", tb: "上下" }[value] ?? String(value));
  function renderHelp(field: JasnaCliField, label = field.label) {
    const id = numericId + "-help-" + field.flag + "-" + label;
    const bounds = jasnaFieldBounds(field, options);
    const scope = field.scope === "image" ? "图片" : field.scope === "video" ? "视频" : field.scope === "stream" ? "视频流媒体" : field.scope === "folder" ? "文件夹批处理" : field.scope === "benchmark" ? "独立性能测试" : "图片与视频";
    const range = field.choices ? "可选项：" + field.choices.map(choiceLabel).join("、") : field.type === "boolean" ? "可选项：开启、关闭" :
      bounds.min !== undefined ? `范围：${bounds.min}–${bounds.max ?? "未设固定上限"}${field.type === "integer" ? "，整数" : ""}` : "范围：文本或路径参数，不适用数值上下限，由官方校验格式";
    return <span className="jasna-help-wrap">
      <button type="button" className="jasna-help-button" aria-label={"查看" + label + "说明"} popoverTarget={id} data-tooltip={"查看" + label + "的作用、适用条件和范围"} onClick={event => event.stopPropagation()}>?</button>
      <span id={id} popover="auto" className="jasna-help-popover" role="note" aria-label={label + "说明"}>
        <strong>{label}</strong><span>{field.description}</span>
        <span>适用：{scope}</span><span>{range}</span><span>{field.flag.startsWith("--") ? "官方默认" : "默认"}：{!field.flag.startsWith("--") && field.default === null ? "按已保存配置或安装清单" : defaultDescription(field.default)}</span>
        {field.flag === "--log-level" && <span>本地处理默认使用信息日志，以显示阶段和检测结果。</span>}
        {advanced && field.flag.startsWith("--") && <code>{field.flag}</code>}
      </span>
    </span>;
  }
  function renderInfo(label: string, description: string, range = "按所选官方程序与本地路径校验", defaultValue: string | boolean | null = null) {
    return renderHelp({ flag: label, label, type: typeof defaultValue === "boolean" ? "boolean" : "string", default: defaultValue, group: "设置", scope: "common", description: description + " 可用值：" + range, choices: range.includes("、") ? range.split("、") : undefined }, label);
  }
  function renderCli(field: JasnaCliField) {
    const value = options.cli?.[field.flag] ?? "", bounds = jasnaFieldBounds(field, options);
    const help = `${field.flag} · 默认：${defaultDescription(field.default)}` +
      (bounds.min !== undefined ? ` · 范围：${bounds.min}–${bounds.max ?? "不限"}` : "");
    const disabled = busy || (jasnaFieldPlacement(field).tab !== "设置" && !jasnaFieldEnabled(field, effectiveOptions));
    const full = field.type === "lines" || /(?:path|directory|settings|command|args|segments|pattern)$/.test(field.flag);
    return <label className={"jasna-field" + (full ? " jasna-field-full" : "")} key={field.flag} title={help} data-cli={field.flag}>
      <span className="jasna-label-row">{field.flag === "--sd15-variants" ? "候选数量" : field.flag === "--sd15-freeu" ? "FreeU" : field.flag === "--ltx-seed" ? "LTX 种子" : field.label}{renderHelp(field)}</span>
      {field.type === "boolean" ? <select aria-label={field.label} disabled={disabled} value={String(value)} onChange={event => changeCli(field.flag, event.target.value === "" ? "" : event.target.value === "true")}>
        <option value="">默认：{defaultDescription(field.default)}</option><option value="true">开启</option><option value="false">关闭</option>
      </select> : field.choices ? <select aria-label={field.label} disabled={disabled} value={String(value)} aria-invalid={!!cliErrors[field.flag]} onChange={event => changeCli(field.flag, event.target.value)}>
        {value !== "" && !field.choices.some(choice => String(choice) === String(value)) && <option value={String(value)}>无效选项：{String(value)}</option>}
        <option value="">默认：{defaultDescription(field.default)}</option>{field.choices.map(choice => <option key={choice} value={String(choice)}>{choiceLabel(choice)}</option>)}
      </select> : field.type === "lines" ? <textarea aria-label={field.label} disabled={disabled} value={String(value)} onChange={event => changeCli(field.flag, event.target.value)} />
        : <input aria-label={field.label} disabled={disabled} value={String(value)} inputMode={field.type === "integer" || field.type === "number" ? "decimal" : "text"}
          placeholder={defaultDescription(field.default)} title={help} aria-invalid={!!cliErrors[field.flag]}
          aria-describedby={cliErrors[field.flag] ? numericId + field.flag + "-error" : undefined}
          onChange={event => {
            const text = event.target.value;
            if (field.type === "integer" && !/^\d*$/.test(text) || field.type === "number" && !/^\d*(?:\.\d*)?$/.test(text)) return;
            changeCli(field.flag, text);
          }} onBlur={() => { if (field.type === "integer" || field.type === "number") finishCliNumber(field); }} />}
      {cliErrors[field.flag] && <small id={numericId + field.flag + "-error"} className="jasna-field-error" role="alert">{cliErrors[field.flag]}</small>}
      {Object.hasOwn(options.cli ?? {}, field.flag) && <button type="button" className="jasna-default-button" disabled={busy} onClick={() => {
        setOptions(previous => { const cli = { ...previous.cli }; delete cli[field.flag]; return { ...previous, cli }; });
        setCliErrors(previous => ({ ...previous, [field.flag]: "" }));
      }}>使用默认</button>}
      {field.flag === "--output-pattern" && <small className="hint">用于文件夹批处理</small>}
    </label>;
  }
  function renderBlock(scope: "common" | "image" | "video") {
    if (options.operation === "stream" && scope === "image") return null;
    const repairImage = tab === "修复" && scope === "image", repairVideo = tab === "修复" && scope === "video";
    const fields = extraFields.filter(field => {
      const place = jasnaFieldPlacement(field);
      if (place.tab !== tab || place.scope !== scope || (!advanced && place.advanced)) return false;
      if (field.flag === "--image-restoration-model-name" || repairVideo && field.flag === "--ltx-seed") return false;
      if (options.operation === "stream" && field.group === "整幅放大") return false;
      if (field.scope === "stream") return options.operation === "stream";
      if (options.operation === "stream" && tab === "输出") return false;
      return jasnaFieldEnabled(field, effectiveOptions) || field.flag === "--upscale";
    });
    const enhanceVideo = tab === "增强" && scope === "video";
    const outputCommon = tab === "输出" && scope === "common" && options.operation !== "stream";
    if (!fields.length && !repairImage && !repairVideo && !enhanceVideo && !outputCommon) return null;
    const sections = [...new Set(fields.map(field => jasnaFieldPlacement(field).section ?? ""))];
    return <section className={"jasna-block jasna-block-" + scope} key={scope} aria-label={scope === "image" ? "图片参数" : scope === "video" ? "视频参数" : "通用参数"}>
      {scope !== "common" && <h3>{scope === "image" ? "图片" : "视频"}</h3>}
      {repairImage && <>
        <p className="jasna-model-note jasna-label-row">SD 1.5 · 需支持者授权{renderHelp(jasnaCliFields.find(field => field.flag === "--image-restoration-model-name")!)}</p>
        <div className="jasna-fields jasna-param-grid">{numericFields.map(field => <label className="jasna-field" key={field} title={numericSettings[field].help} data-cli={field === "steps" ? "--sd15-steps" : field === "strength" ? "--sd15-strength" : "--sd15-seed"}>
          <span className="jasna-label-row">{numericSettings[field].label}{renderHelp(jasnaCliFields.find(entry => entry.flag === (field === "steps" ? "--sd15-steps" : field === "strength" ? "--sd15-strength" : "--sd15-seed"))!, numericSettings[field].label)}</span>
          <input id={numericId + "-" + field} aria-label={numericSettings[field].label} type="text" inputMode={field === "strength" ? "decimal" : "numeric"}
            value={drafts[field]} disabled={busy} title={numericSettings[field].help} aria-invalid={!!errors[field]}
            aria-describedby={errors[field] ? numericId + "-" + field + "-error" : undefined}
            onChange={event => editNumber(field, event.target.value)} onBlur={() => finishNumber(field)} />
          {errors[field] && <small id={numericId + "-" + field + "-error"} className="jasna-field-error" role="alert">{errors[field]}</small>}
        </label>)}</div>
      </>}
      {repairVideo && <>
        <div className="jasna-label-row jasna-model-label">修复模型{renderHelp(jasnaCliFields.find(field => field.flag === "--restoration-model-name")!)}</div>
        <div className="jasna-model-choices" role="radiogroup" aria-label="修复模型">
          <button type="button" className="jasna-model-choice" role="radio" aria-checked={options.model === "basicvsrpp"} disabled={busy} onClick={() => setOptions(previous => ({ ...previous, ltxModel: previous.model.startsWith("ltx") ? previous.model : previous.ltxModel, model: "basicvsrpp" }))}>
            <strong>BasicVSR++</strong><small>较快 · 免费</small>
          </button>
          <button type="button" className="jasna-model-choice" role="radio" aria-checked={options.model.startsWith("ltx")} disabled={busy || options.operation === "stream"}
            onClick={() => setOptions(previous => ({ ...previous, model: previous.ltxModel ?? (previous.model.startsWith("ltx") ? previous.model : "ltx") }))}>
            <strong>LTX</strong><small>更多细节 · 需支持者授权</small>
          </button>
        </div>
        {options.operation === "stream" && <p className="hint">流媒体仅支持 BasicVSR++。</p>}
        {options.model.startsWith("ltx") && options.operation !== "stream" && <div className="jasna-fields">
          <label className="jasna-field"><span className="jasna-label-row">LTX 质量{renderHelp({ ...jasnaCliFields.find(field => field.flag === "--restoration-model-name")!, choices: jasnaModelLabels.slice(1), default: "标准（ltx）", description: "仅用于 LTX 视频。基础、标准、良好、高、最高分别对应 ltx-basic、ltx、ltx-4step、ltx-8step、ltx-undistilled，档位提高通常增加细节和耗时；标准为 LTX 的默认质量。" }, "LTX 质量")}</span><select aria-label="LTX 质量" value={options.model} disabled={busy}
            onChange={event => setOptions(previous => ({ ...previous, model: event.target.value, ltxModel: event.target.value }))}>
            {jasnaVideoModels.slice(1).map((model, index) => <option key={model} value={model}>{jasnaModelLabels[index + 1].replace("LTX · ", "")}</option>)}
          </select></label>
          {renderCli(jasnaCliFields.find(field => field.flag === "--ltx-seed")!)}
        </div>}
      </>}
      {outputCommon && <div className="jasna-output-location"><span>结果目录</span><span className="jasna-path" title={config.outputDirectory}>{config.outputDirectory}</span></div>}
      {enhanceVideo && <>
        <h4>局部增强</h4><div className="jasna-fields"><label className="jasna-field"><span className="jasna-label-row">局部增强{renderHelp(jasnaCliFields.find(field => field.flag === "--secondary-restoration")!)}</span><select aria-label="局部增强" value={options.secondary} disabled={busy}
          onChange={event => setOptions(previous => ({ ...previous, secondary: event.target.value }))}>
          <option value="none">关闭</option><option value="unet-4x" disabled={options.model.startsWith("ltx") && !options.cli?.["--ltx-auto-split"]}>UNet 4x · 支持者授权</option>
          <option value="tvai" disabled={options.model.startsWith("ltx") && !options.cli?.["--ltx-auto-split"]}>Topaz Video · 需另行安装</option><option value="rtx-super-res">RTX Super Resolution · NVIDIA</option>
        </select></label></div>
        {options.model.startsWith("ltx") && !options.cli?.["--ltx-auto-split"] && <p className="hint">LTX 局部增强仅支持 RTX；放大倍数固定为 2。</p>}
      </>}
      {sections.map(section => <div className="jasna-field-section" key={section}>
        {section && <h4>{section}</h4>}
        <div className="jasna-fields">{fields.filter(field => (jasnaFieldPlacement(field).section ?? "") === section).map(renderCli)}</div>
      </div>)}
      {enhanceVideo && (options.operation === "stream" || options.model.startsWith("ltx") && !!options.cli?.["--ltx-auto-split"] || !!options.cli?.["--segments"]) &&
        <p className="hint">当前播放、自动分流或时间范围模式不支持整幅放大。</p>}
      {tab === "输出" && scope === "video" && advanced && options.cli?.["--post-export-action"] && options.cli["--post-export-action"] !== "none" &&
        <p className="hint">导出后操作针对单个文件或一次文件夹批处理，不代表整个本地队列。</p>}
    </section>;
  }
  return <section className="jasna-page" aria-label="Jasna">
    <header className="jasna-toolbar">
      <strong>Jasna</strong>
      <label className="jasna-mode">任务方式{renderInfo("任务方式", "文件导出保存图片或视频结果；流媒体只播放视频，不输出处理后的文件，并且不支持 LTX。性能测试从独立入口运行。", "文件导出、流媒体播放", "文件导出")}<select aria-label="处理方式" value={options.operation ?? "process"} disabled={busy}
        onChange={event => setOptions(previous => ({ ...previous, operation: event.target.value as JasnaOptions["operation"] }))}>
        <option value="process">文件导出</option><option value="stream">流媒体播放</option>
      </select></label>
      <div className="jasna-toolbar-tools">
        <button type="button" className="unity-btn" aria-pressed={benchmarkPage} disabled={busy} onClick={() => { setBenchmarkPage(value => !value); setSettingsPage(false); }}>性能测试</button>
        <button type="button" className="unity-btn" aria-pressed={settingsPage} onClick={() => { setSettingsPage(value => !value); setBenchmarkPage(false); }}>{settingsPage ? "返回处理" : "Jasna 设置"}</button>
      </div>
    </header>
    <div className="jasna-workspace" ref={queueSplit.workspaceRef}>
      <div className="jasna-layout" style={{ gridTemplateColumns: `${queueSplit.width}px 10px minmax(0, 1fr)` }}>
        <aside className="jasna-queue" aria-label="文件队列">
          <div className="jasna-queue-head"><h3>文件队列</h3><span>{items.length} 项</span></div>
          <div className="jasna-buttons jasna-queue-actions">
            <button type="button" className="unity-btn" disabled={busy || !loaded} onClick={() => void addFiles()}>添加文件</button>
            <button type="button" className="unity-btn" disabled={busy || !loaded || options.operation === "stream"} onClick={() => void addFiles(true)}>文件夹</button>
          </div>
          <div className="jasna-queue-list">
            {!items.length && <p className="hint">添加图片、视频或文件夹。</p>}
            {items.map(item => <article key={item.id} className="jasna-queue-item" data-selected={item.id === selected}>
              <button type="button" className="jasna-file" title={item.input} onClick={() => selectItem(item.id)}>{filename(item.input)}</button>
              <div className="jasna-file-meta"><span className={"jasna-type jasna-type-" + (item.kind ?? (isJasnaImage(item.input) ? "image" : "video"))}>{item.kind === "folder" ? "文件夹" : item.kind === "benchmark" ? "性能测试" : isJasnaImage(item.input) ? "图片" : "视频"}</span>
                <span className="jasna-item-state">{states[item.state]}</span>{item.seconds !== undefined && <span>{item.seconds.toFixed(1)} 秒</span>}</div>
              {(isJasnaImage(item.input) || item.output) && <div className="jasna-buttons jasna-file-actions">
                {isJasnaImage(item.input) && <button type="button" className="unity-btn" onClick={() => void preview(item, item.outputs?.[0] || item.output)}>对比</button>}
                {item.output && <button type="button" className="unity-btn" onClick={() => void api.openPath(item.output!).catch(error => showAppNotice(String(error), "error"))}>打开结果</button>}
              </div>}
            </article>)}
          </div>
          <div className="jasna-buttons jasna-queue-footer"><button type="button" className="unity-btn" disabled={busy || !items.length} onClick={() => { setItems([]); setSelected(""); setStatus(""); }}>清空列表</button></div>
        </aside>
        <button {...queueSplit.dividerProps} className="jasna-queue-divider" />
        <main className="jasna-params" aria-label={settingsPage ? "Jasna 设置" : benchmarkPage ? "性能测试参数" : "处理参数"}>
          {settingsPage ? <div className="jasna-settings">        <details className="jasna-settings-card" open>
          <summary className="jasna-card-head"><h3>官方程序与授权</h3></summary>
          <div className="jasna-card-body">
            <label><span className="jasna-label-row">选择程序{renderInfo("选择程序", "选择官方 Jasna Release 所在目录，目录内必须包含 jasna.exe 及配套资源。模型运行和授权由该程序负责。")}</span><select aria-label="选择 Jasna 程序" value={config.executable || ""} title={config.executable}
              disabled={busy || checking || selectingProgram || !loaded} onFocus={() => void refreshInstallations()} onPointerDown={() => void refreshInstallations()}
              onChange={event => void chooseRuntime("executable", event.target.value)}>
              {!config.executable && <option value="" disabled>尚未选择程序</option>}
              {[...new Set([...programs, config.executable].filter(Boolean))].map(program => <option key={program} value={program}>{program}</option>)}
              <option value="__manual__">自己选目录…</option>
            </select></label>
            <label><span className="jasna-label-row">Jasna 程序路径{renderInfo("Jasna 程序路径", "官方 Jasna 可执行文件的绝对路径。修改此项会覆盖自动发现的程序选择，不会移动程序或资源。")}</span><input aria-label="Jasna 程序路径" value={config.executable} title={config.executable} disabled={busy || checking || selectingProgram}
              onChange={event => changeConfig({ executable: event.target.value })} /></label>
            <div className="jasna-buttons"><button type="button" className="unity-btn" disabled={busy || !config.executable}
              onClick={() => void api.openPath(config.executable).catch(error => showAppNotice(String(error), "error"))}>打开官方界面</button></div>
            <button type="button" className="jasna-auth-chip" data-tone={authorizationTone} aria-label={"检查授权：" + authorization} aria-busy={checking}
              title="点击检查授权" disabled={busy || checking || selectingProgram || !config.executable || !config.python} onClick={() => void check()}>
              <span role="status">{authorization}</span>
            </button>
            <div className="jasna-buttons">
              <button type="button" className="unity-btn" disabled={busy || checking || !loaded} onClick={() => void officialQuery("version")}>查询版本</button>
              <button type="button" className="unity-btn" disabled={busy || checking || !loaded} onClick={() => void officialQuery("help")}>官方 CLI 帮助</button>
              <button type="button" className="unity-btn" disabled={busy || checking || !loaded} onClick={() => void officialQuery("activation-status")}>授权与设备详情</button>
            </div>
            <label><span className="jasna-label-row">许可证码{renderInfo("许可证码", "提交到官方程序进行激活，不写入本地处理历史和保存配置。不同支持者模型的可用性由官方授权判定。", "官方颁发的许可证码", "不保存，需手动输入")}</span><input aria-label="许可证码" type="password" autoComplete="off" value={licenseCode} disabled={busy || checking} onChange={event => setLicenseCode(event.target.value)} /></label>
            <label><span className="jasna-label-row">激活方式{renderInfo("激活方式", "个人电脑由官方判断离线授权能力；租用或共享电脑选择在线验证。该选择随许可证码一起提交官方。", "个人电脑、租用或共享电脑", "个人电脑")}</span><select aria-label="激活方式" value={online ? "online" : "personal"} disabled={busy || checking} onChange={event => setOnline(event.target.value === "online")}>
              <option value="personal">个人电脑（由官方判断离线能力）</option><option value="online">租用或共享电脑（在线验证）</option></select></label>
            <button type="button" className="unity-btn" disabled={busy || checking || !licenseCode.trim()} onClick={() => void officialQuery("activate")}>提交官方激活</button>
            <details className="jasna-dispatch" open><summary>调度环境</summary>
              <label><span className="jasna-label-row">Python{renderInfo("Python", "运行本地调度脚本的 Python，需要 NumPy 与 Pillow 等脚本依赖。实际 GPU 推理由官方 Jasna 负责，与此处的 Python 环境分开。")}</span><select className="jasna-python-select" aria-label="Python" value={config.python} title={config.python ? pythonEnvironmentName(config.python) + "\n" + config.python : undefined} disabled={busy || checking || selectingProgram || !loaded}
                onFocus={() => void refreshInstallations()} onPointerDown={() => void refreshInstallations()} onChange={event => void chooseRuntime("python", event.target.value)}>
                {!config.python && <option value="" disabled>请选择 Python 程序</option>}
                {[...new Set([...pythons, config.python].filter(Boolean))].map(python => <optgroup key={python} label={pythonEnvironmentName(python)}>
                  <option value={python} title={python}>{python}</option>
                </optgroup>)}
                <option value="__manual__">手动选择 Python…</option>
              </select></label>
              <p className="hint">模型运行、下载和授权验证由官方 Jasna 程序负责。</p>
            </details>
          </div>
        </details>

        <details className="jasna-settings-card" open>
          <summary className="jasna-card-head"><h3>输出位置</h3></summary>
          <div className="jasna-card-body">
            <label><span className="jasna-label-row">结果目录{renderInfo("结果目录", "长期保存最终结果的目录，默认从软件目录开始。修改后保留用户指定位置，不移动已有结果；工作检查点目录另行配置。")}</span><input aria-label="结果目录" value={config.outputDirectory} title={config.outputDirectory} disabled={busy} onChange={event => changeConfig({ outputDirectory: event.target.value })} /></label>
            <div className="jasna-buttons"><button type="button" className="unity-btn" disabled={busy} onClick={() => void browse("outputDirectory")}>选择目录</button>
              <button type="button" className="unity-btn" disabled={!config.outputDirectory} onClick={() => void api.openPath(config.outputDirectory).catch(error => showAppNotice(String(error), "error"))}>打开目录</button></div>
          </div>
        </details>

            <section className="jasna-settings-card"><h3>外部程序</h3><div className="jasna-fields">{jasnaCliFields.filter(field => jasnaFieldPlacement(field).tab === "设置").map(renderCli)}</div></section>
            {officialInfo && <section className="jasna-detail" aria-label="官方查询结果"><pre>{officialInfo}</pre></section>}
          </div> : benchmarkPage ? <section className="jasna-test-panel"><h3>性能测试</h3><div className="jasna-fields">{jasnaCliFields.filter(field => jasnaFieldPlacement(field).tab === "测试").map(renderCli)}</div></section> : <>
            <div className="jasna-params-top"><label><input type="checkbox" aria-label="显示高级参数" checked={advanced} onChange={event => setAdvanced(event.target.checked)} />显示高级参数{renderInfo("显示高级参数", "展开本分类的高级配置，不会清除已保存的参数。实际处理仍根据文件类型、任务方式和所选模型过滤不适用参数。", "开启、关闭", false)}</label></div>
            <div className="jasna-tabs" role="tablist" aria-label="参数分类">{jasnaTabs.map(name => <button key={name} type="button" role="tab" id={numericId + "-tab-" + name} aria-controls={numericId + "-panel"} aria-selected={tab === name}
              onClick={() => setTab(name)}>{name === "输出" && options.operation === "stream" ? "播放" : name}</button>)}</div>
            <div role="tabpanel" id={numericId + "-panel"} aria-labelledby={numericId + "-tab-" + tab}>
              {(["common", "image", "video"] as const).map(renderBlock)}
            </div>
          </>}
        </main>
      </div>
    </div>
    <section className="jasna-results">
      <div className="jasna-results-bar"><button type="button" className="jasna-results-toggle" aria-expanded={resultsOpen} onClick={() => setResultsOpen(value => !value)}>结果与日志 {resultsOpen ? "▾" : "▸"}</button>
        <span className="jasna-output-path" title={config.outputDirectory}>输出：{config.outputDirectory}</span>
        <button type="button" className="unity-btn" disabled={!config.outputDirectory} onClick={() => void api.openPath(config.outputDirectory).catch(error => showAppNotice(String(error), "error"))}>打开目录</button>
      </div>
      <div className="jasna-results-content" hidden={!resultsOpen}>
        {detail && <section className="jasna-detail" aria-label="处理详情">
          <strong>{filename(detail.input)}</strong><p className="hint">{detail.parameters || detail.input}</p>
          {detail.configuration && <details><summary>任务参数</summary><pre>{JSON.stringify(detail.configuration, null, 2)}</pre></details>}
          {detail.output && <p className="jasna-path">{detail.output}</p>}
          {detail.unchanged && <p className="hint">官方未检测到马赛克，输出为未修复图像。</p>}
          {!!detail.outputs?.length && detail.outputs.length > 1 && <div className="jasna-buttons">
            <label>结果文件<select aria-label="结果文件" value={Math.min(resultIndex, detail.outputs.length - 1)} onChange={event => setResultIndex(Number(event.target.value))}>
              {detail.outputs.map((path, index) => <option key={path} value={index}>{filename(path)}</option>)}
            </select></label>
            <button type="button" className="unity-btn" onClick={() => void api.openPath(detail.outputs![resultIndex] || detail.outputs![0]).catch(error => showAppNotice(String(error), "error"))}>打开所选结果</button>
            {isJasnaImage(detail.input) && <button type="button" className="unity-btn" onClick={() => void preview(detail)}>对比所选结果</button>}
          </div>}
          {detail.error && <p className="game-mosaic-error" role="alert">{detail.error}</p>}
          {detail.log && <details><summary>官方处理日志</summary><pre>{detail.log}</pre></details>}
        </section>}

        {!detail && <p className="hint">选择文件查看结果与日志。</p>}
      </div>
    </section>
    <footer className="jasna-runbar">
      <button type="button" className="unity-btn unity-btn-primary" disabled={busy || checking || !loaded || (!items.length && !benchmarkPage)} onClick={() => void run()}>{benchmarkPage ? "开始性能测试" : items.length > 0 && items.every(item => item.state === "done") ? "重新处理全部" : options.operation === "stream" ? "开始播放" : "开始处理"}</button>
      {busy && <button type="button" className="unity-btn" onClick={() => void stop()}>停止</button>}
      <span>{items.filter(item => item.state === "done").length} / {items.length} 完成</span>
      {status && <span className="jasna-run-status" role="status">{status}</span>}
    </footer>
    {viewer && <GameImageViewer title={viewer.name} views={viewer.views} initialIndex={viewer.views.length > 1 ? 1 : 0} onClose={() => setViewer(undefined)} />}
  </section>;
}
