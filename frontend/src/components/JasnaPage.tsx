import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { open as choose } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { Channel, invoke } from "@tauri-apps/api/core";
import { cancelJasna, inspectJasna, isJasnaImage, loadJasnaConfig, processJasna, processJasnaBatch, type JasnaBatchEvent, saveJasnaConfig, queryJasna, jasnaCliFields, jasnaFieldEnabled, jasnaFieldBounds, jasnaFieldValue, type JasnaCliField, type JasnaConfig, type JasnaOptions, defaultJasnaOptions, planJasna, inspectJasnaModels, finishJasnaQueue, jasnaOperation, type JasnaModelStatus, type JasnaView } from "../jasna";
import { fileStat, readFileBytes } from "../localDocFile";
import { readJasnaSession, saveJasnaSession, type JasnaSession, type JasnaItem as Item, type JasnaNumericField } from "../jasnaSession";
import { registerAppCloseGuard } from "../appClose";
import { GameImageViewer, type GameImageViews } from "./GameImageViewer";
import { showAppNotice } from "./AppNotice";
import { useDatasetListSplit } from "../hooks/useDatasetListSplit";
import { PythonEnvironmentSelect } from "./PythonEnvironmentSelect";
import { jasnaFieldPlacement, jasnaOptionsForInput, jasnaTabs, jasnaFieldLevel, jasnaDetectionFields, type JasnaTab } from "../jasnaLayout";
import { readJasnaPresets, writeJasnaPresets, jasnaPresetOptions, saveJasnaPreset, isJasnaPresetModified } from "../jasnaPresets";
import { JasnaImageWorkbench } from "./JasnaImageWorkbench";
import { jasnaOfficialHint, jasnaParameterHint } from "../jasnaHints";
import "../styles/jasna.css";

const filename = (path: string) => path.split(/[\\/]/).at(-1) || path;
const states = { queued: "待处理", running: "处理中", done: "完成", failed: "失败", stopped: "已停止", skipped: "已跳过" };
const defaultOptions = defaultJasnaOptions;
const numericFields = ["steps", "strength", "seed"] as const;
const numericSettings = {
  steps: { label: "步数", min: 5, max: 60, integer: true, help: "控制图片重绘的采样迭代次数，增加步数通常会增加处理耗时。范围 5–60，整数。" },
  strength: { label: "强度", min: .1, max: .7, integer: false, help: "控制图片重绘对原图的改动幅度。值越低越贴近原图，值越高越允许重新生成细节。范围 0.10–0.70。" },
  seed: { label: "种子", min: 0, max: 4294967295, integer: true, help: "固定随机数起点，在相同输入、模型和参数下便于复现结果；更换种子可得到不同候选。用于图片；LTX 视频使用单独的种子参数。范围 0–4294967295，整数。" },
};
function numericError(field: JasnaNumericField, text: string) {
  if (!text.trim()) return "请填写数字";
  const value = Number(text), setting = numericSettings[field];
  if (!Number.isFinite(value)) return "请输入有效数字";
  if (value < setting.min || value > setting.max || (setting.integer && !Number.isInteger(value)))
    return "请输入 " + setting.min + "–" + setting.max + " 之间的" + (setting.integer ? "整数" : "数字");
  return "";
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
  const [globalPython, setGlobalPython] = useState<string | null>();
  const discovering = useRef(false);
  const [presetStore, setPresetStore] = useState(readJasnaPresets);
  const [presetName, setPresetName] = useState("");
  const [models, setModels] = useState<JasnaModelStatus>();
  const [modelError, setModelError] = useState("");
  const [checkingModels, setCheckingModels] = useState(false);
  const modelCheck = useRef(0);
  const [imageWorkbench, setImageWorkbench] = useState(false);
  const [decision, setDecision] = useState<{ text: string; resolve: (answer: "start_over" | "skip" | "cancel") => void }>();
  const [options, setOptions] = useState<JasnaOptions>(() => {
    const saved = initial?.options ?? jasnaPresetOptions(presetStore, presetStore.selected);
    return { ...defaultOptions, ...saved, operation: saved.operation === "stream" ? "stream" : "process",
      cli: saved.cli ?? (initial ? { "--ltx-seed": String(initial.options.seed) } : {}) };
  });
  const [settingsPage, setSettingsPage] = useState(false), [benchmarkPage, setBenchmarkPage] = useState(false);
  const [tab, setTab] = useState<JasnaTab>("模型");
  const [view, setView] = useState<JasnaView>(() => (localStorage.getItem("llmchat-jasna-view") as JasnaView | null) ?? "expert");
  const advanced = view !== "simple";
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
    setSettingsPage(false); setBenchmarkPage(place.tab === "测试");
    if (place.tab !== "测试") setTab(place.tab);
    setView("expert"); localStorage.setItem("llmchat-jasna-view", "expert");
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
  useEffect(() => { if (active && loaded && config.executable) void refreshModels(); }, [active, loaded, config.executable, options.model, options.cli?.["--ltx-fast"], options.cli?.["--ltx-vae-encoder"], options.cli?.["--ltx-vae-decoder"], options.cli?.["--restoration-model-path"]]);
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
      const discovery = await invoke<{ environments: Record<string, { executable?: string; python?: string }>; training?: { python?: string }; globalPython?: string | null }>("run_style_redraw", {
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
      setGlobalPython(discovery.globalPython);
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
      let values = typeof paths === "string" ? [paths] : paths;
      if (folder) {
        const expanded: string[] = [];
        for (const input of values) expanded.push(...(await jasnaOperation<{ paths: string[] }>(config, "list-folder", { input })).paths);
        values = [...new Set(expanded)];
        if (!values.length) { showAppNotice("文件夹中没有支持的图片或视频"); return; }
      }
      setItems(previous => [...previous, ...values.filter(input => !previous.some(item => item.input === input)).map(input => ({ id: crypto.randomUUID(), input, state: "queued" as const }))]);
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
      setTab("模型"); showAppNotice("LTX 不支持流媒体，请选择 BasicVSR++", "error"); return;
    }
    if (videos && options.model.startsWith("ltx") && !options.cli?.["--ltx-auto-split"] && !["none", "rtx-super-res"].includes(options.secondary)) {
      setTab("放大"); showAppNotice("LTX 局部增强仅支持关闭或 RTX Super Resolution", "error"); return;
    }
    const nextErrors = Object.fromEntries(numericFields.map(field => [field, images ? numericError(field, drafts[field]) : ""]));
    setErrors(nextErrors);
    if (Object.values(nextErrors).some(Boolean)) { setSettingsPage(false); setBenchmarkPage(false); setTab("图片"); setView("expert"); return; }
    for (const field of extraFields) {
      const rawValue = options.cli?.[field.flag];
      const value = jasnaFieldValue(field, { ...options, operation });
      if (!jasnaFieldEnabled(field, { ...options, operation })) continue;
      if (rawValue === "" && (field.type === "boolean" || field.choices)) continue;
      if (rawValue === undefined && (field.type !== "integer" && field.type !== "number" || value === "")) continue;
      if (field.scope === "image" && !images) continue;
      if (field.scope === "stream" && operation !== "stream") continue;
      if (field.scope === "benchmark" && operation !== "benchmark") continue;
      if (field.scope === "video" && (operation === "benchmark" || targets.every(item => isJasnaImage(item.input) && item.kind !== "folder"))) continue;
      if (field.choices && value !== "source" && !field.choices.some(choice => String(choice) === String(value))) {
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
    const pending = items.filter(item => item.state !== "done" && item.state !== "skipped");
    let targets = pending.length ? pending : items;
    if (operation === "benchmark") {
      const item: Item = { id: crypto.randomUUID(), input: "Jasna 性能测试", kind: "benchmark", state: "queued" };
      targets = [item];
    } else targets = targets.filter(item => item.kind !== "benchmark");
    if (operation === "stream") targets = targets.filter(item => item.kind !== "folder" && !isJasnaImage(item.input));
    if (!targets.length) { showAppNotice("请添加待处理文件"); return; }
    const settings = validatedOptions(targets, operation); if (!settings) return;
    if (operation === "process" && settings.cli?.["--post-export-action"] === "command" && !String(settings.cli["--post-export-command"] || "").trim()) {
      setTab("输出");showAppNotice("请填写队列完成后的命令", "error");return;
    }
    if (!config.executable || !config.python || ((settings.operation ?? "process") === "process" && !settings.sameAsInput && !config.outputDirectory)) { showAppNotice("请完成程序、调度环境及输出目录配置"); return; }
    if (settings.operation === "benchmark") setItems(previous => [...previous, ...targets]);
    const current = { controller: new AbortController(), promptId: undefined as string | undefined };
    const environment = { ...config };
    task.current = current; setBusy(true);
    const update = (id: string, patch: Partial<Item>) => setItems(previous => previous.map(item => item.id === id ? { ...item, ...patch } : item));
    let successful = 0;
    try {
      if (operation === "process" && targets.length > 1 && targets.every(item => !item.kind)) {
        const jobs: { id: string; input: string; staleDecision?: "start_over" | "skip" }[] = [];
        for (const item of targets) {
          if (current.controller.signal.aborted) break;
          update(item.id, { state:"queued", configuration:settings, outputDirectory:environment.outputDirectory,
            unchanged:undefined, error:undefined, output:undefined, outputs:undefined, log:undefined,
            parameters:isJasnaImage(item.input) ? `process · SD 1.5 · ${settings.steps} 步 · 去噪 ${settings.strength} · 种子 ${settings.seed}` : `process · ${settings.model} · ${settings.secondary}` });
          try {
            const plan = await planJasna(environment, item.input, jasnaOptionsForInput(settings, jasnaCliFields, item.input), item.id);
            current.controller.signal.throwIfAborted();
            if (plan.skipped) { update(item.id,{state:"skipped",log:"按文件冲突或进度策略跳过"}); continue; }
            let staleDecision: "start_over" | "skip" | undefined;
            if (plan.stale && (settings.outdatedProgress ?? "ask") === "ask") {
              const answer = await new Promise<"start_over" | "skip" | "cancel">(resolve =>
                setDecision({text:filename(item.input) + "：" + (plan.reason ?? "旧进度已过时"),resolve}));
              if (answer === "cancel") { current.controller.abort(); break; }
              if (answer === "skip") { update(item.id,{state:"skipped",log:"保留旧进度并跳过"}); continue; }
              staleDecision = answer;
            }
            jobs.push({ id:item.id, input:item.input, staleDecision });
          } catch (error) {
            update(item.id,{state:current.controller.signal.aborted ? "stopped" : "failed",error:String(error)});
          }
        }
        const completed = new Set<string>(), started = new Map<string, number>();
        if (jobs.length && !current.controller.signal.aborted) {
          current.promptId = crypto.randomUUID();
          try {
            const apply = (event: JasnaBatchEvent) => {
              if (current.controller.signal.aborted || completed.has(event.id)) return;
              const job = jobs.find(job => job.id === event.id); if (!job) return;
              if (event.running) {
                started.set(job.id, performance.now()); setSelected(job.id);
                update(job.id,{state:"running"}); setStatus("正在处理 · " + filename(job.input));
              }
              if (event.result) {
                completed.add(job.id);
                const value = event.result;
                if (!value.error && !value.skipped) successful++;
                if (value.error) setResultsOpen(true);
                update(job.id,{state:value.error ? "failed" : value.skipped ? "skipped" : "done",
                  error:value.error, output:value.path || undefined, outputs:value.paths, log:value.log,
                  unchanged:value.unchanged, seconds:started.has(job.id) ? (performance.now()-started.get(job.id)!)/1000 : undefined});
              }
            };
            const result = await processJasnaBatch(environment, settings, jobs, current.promptId, apply, message => {
              if (current.controller.signal.aborted) return;
              setStatus(message);
              setItems(previous => previous.map(entry => started.has(entry.id) && !completed.has(entry.id)
                ? {...entry,log:((entry.log ?? "") + message + "\n").slice(-65536)} : entry));
            });
            current.controller.signal.throwIfAborted();
            for (const item of result.items) apply({id:item.id,result:item});
          } catch (error) {
            for (const job of jobs) if (!completed.has(job.id))
              update(job.id,{state:current.controller.signal.aborted ? "stopped" : "failed",error:String(error)});
            if (!current.controller.signal.aborted) setResultsOpen(true);
          }
        } else if (current.controller.signal.aborted) {
          for (const job of jobs) update(job.id,{state:"stopped"});
        }
      } else {
        for (const item of targets) {
          if (current.controller.signal.aborted) break;
          const promptId = crypto.randomUUID(); current.promptId = promptId;
          const itemSettings = jasnaOptionsForInput(settings, jasnaCliFields, item.input, item.kind);
          const started = performance.now(); setSelected(item.id);
          const parameters = isJasnaImage(item.input) ? `SD 1.5 · ${settings.steps} 步 · 去噪 ${settings.strength} · 种子 ${settings.seed}`
            : `${settings.model} · ${settings.secondary}`;
          update(item.id, { state: "running", configuration: settings, outputDirectory: environment.outputDirectory, unchanged: undefined, error: undefined, output: undefined, outputs: undefined, log: undefined, parameters: (settings.operation ?? "process") + " · " + parameters });
          setStatus("正在处理 · " + filename(item.input));
          try {
            let staleDecision: "start_over" | "skip" | undefined;
            if (operation === "process" && item.kind !== "folder") {
              const plan = await planJasna(environment, item.input, itemSettings, item.id);
              current.controller.signal.throwIfAborted();
              if (plan.skipped) { update(item.id, { state: "skipped", log: "按文件冲突或进度策略跳过", output: undefined }); continue; }
              if (plan.stale && (settings.outdatedProgress ?? "ask") === "ask") {
                const answer = await new Promise<"start_over" | "skip" | "cancel"> (resolve => setDecision({ text: filename(item.input) + "：" + (plan.reason ?? "旧进度已过时"), resolve }));
                if (answer === "cancel") { current.controller.abort();update(item.id,{state:"stopped"});break; }
                if (answer === "skip") { update(item.id,{state:"skipped",log:"保留旧进度并跳过"});continue; }
                staleDecision = answer;
              }
            }
            const value = await processJasna(environment, item.input, itemSettings, promptId, message => {
              if (!current.controller.signal.aborted) {
                setStatus(filename(item.input) + " · " + message);
                setItems(previous => previous.map(entry => entry.id === item.id ? { ...entry, log: ((entry.log ?? "") + message + "\n").slice(-65536) } : entry));
              }
            }, { jobId: item.id, staleDecision });
            current.controller.signal.throwIfAborted();
            if (!value.skipped) successful++;
            update(item.id, { state: value.skipped ? "skipped" : "done", output: value.path || undefined, outputs: value.paths, unchanged: value.unchanged, log: value.log, seconds: (performance.now()-started)/1000 });
          } catch (error) {
            setResultsOpen(true);
            update(item.id, { state: current.controller.signal.aborted ? "stopped" : "failed", error: String(error), seconds: (performance.now()-started)/1000 });
          }
        }
      }
      let action = String(latestSession.current.options.cli?.["--post-export-action"] || "none");
      if (!current.controller.signal.aborted && operation === "process" && successful > 0 && action !== "none") {
        if (action === "shutdown") {
          current.promptId = undefined;
          const deadline = Date.now() + 60_000;
          while (!current.controller.signal.aborted && Date.now() < deadline && latestSession.current.options.cli?.["--post-export-action"] === "shutdown") {
            setStatus(`${Math.ceil((deadline - Date.now()) / 1000)} 秒后关闭电脑，点击停止可取消`);
            await new Promise<void>(resolve => {
              const finish = () => { clearTimeout(timer); current.controller.signal.removeEventListener("abort", finish); resolve(); };
              const timer = setTimeout(finish, 1000);
              current.controller.signal.addEventListener("abort", finish, { once: true });
            });
          }
        }
        action = String(latestSession.current.options.cli?.["--post-export-action"] || "none");
        if (!current.controller.signal.aborted && action !== "none") {
          current.promptId = crypto.randomUUID();setStatus("正在执行队列完成操作…");
          try { await finishJasnaQueue(environment, action, String(latestSession.current.options.cli?.["--post-export-command"] || ""), current.promptId); }
          catch (error) { if (!current.controller.signal.aborted) showAppNotice("队列完成操作失败：" + String(error), "error"); }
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
  const visibleOutputDirectory = options.sameAsInput ? detail?.input.replace(/[/\\][^/\\]+$/, "") : config.outputDirectory;
  function selectItem(id: string) { setSelected(id); setResultIndex(0); setResultsOpen(true); }
  const choiceLabel = (value: string | number) => ({ none: "关闭", auto: "自动", low: "低", medium: "中", high: "高", ultra: "最高", full: "完整", half: "半量", max: "极速", default: "自动选择", hevc: "HEVC (H.265)", h264: "H.264 (AVC)", av1: "AV1", natural: "自然", cinematic: "电影", shutdown: "关机", command: "执行命令", off: "关闭", debug: "调试", info: "信息", warning: "警告", error: "错误", sbs: "左右", "sbs-fisheye": "左右鱼眼", tb: "上下" }[value] ?? String(value));
  function renderHelp(field: JasnaCliField, label = field.label) {
    const bounds = jasnaFieldBounds(field, options);
    const range = field.choices ? "可选项：" + field.choices.map(choiceLabel).join("、") : field.type === "boolean" ? "可选项：开启、关闭" :
      bounds.min !== undefined ? `范围：${bounds.min}–${bounds.max ?? "未设固定上限"}${field.type === "integer" ? "，整数" : ""}` : "范围：文本或路径参数，不适用数值上下限，由官方校验格式";
    const effect = jasnaParameterHint(field, options, label);
    const description = [label, effect, range,
      ...(advanced && field.flag.startsWith("--") ? [field.flag] : []),
    ].join("\n");
    return <span className="jasna-help-wrap">
      <button type="button" className="jasna-help-button" aria-label={label + "说明"} title="" data-tooltip={description}
        onClick={event => event.stopPropagation()}>?</button>
    </span>;
  }

  function renderInfo(label: string, description: string, range = "按所选官方程序与本地路径校验", defaultValue: string | boolean | null = null) {
    return renderHelp({ flag: label, label, type: typeof defaultValue === "boolean" ? "boolean" : "string", default: defaultValue, group: "设置", scope: "common", description: description + " 可用值：" + range, choices: range.includes("、") ? range.split("、") : undefined }, label);
  }
  function renderSelect(label: string, description: string, value: string, choices: string[][], change: (value: string) => void) {
    return <label className="jasna-field"><span className="jasna-label-row">{label}{renderHelp({ flag: label, label, type: "string", default: choices[0][1], group: "本地选项", scope: label === "视频解码器" ? "video" : "common", description, choices: choices.map(choice => choice[1]) })}</span>
      <select aria-label={label} value={value} disabled={busy && label !== "队列完成后"} onChange={event => change(event.target.value)}>{choices.map(([key,text]) => <option key={key} value={key}>{text}</option>)}</select>
    </label>;
  }
  function modelStatus(name: string) {
    const model = models?.models.find(item => item.name === name);
    return model ? name + (model.installed ? " · 文件已安装" : " · 缺少：" + model.missing.join("、")) : name + " · 尚未检查";
  }
  async function refreshModels(notify = false) {
    const check = ++modelCheck.current;
    setCheckingModels(true); setModelError("");
    try {
      const result = await inspectJasnaModels(config, options);
      if (check !== modelCheck.current) return;
      setModels(result);
      if (notify) {
        const missing = result.models.filter(model => !model.installed).map(model => model.name);
        showAppNotice(missing.length ? "模型检查完成：" + missing.join("、") + " 缺少文件，请查看左侧清单。"
          : "模型检查完成：" + result.models.length + " 项模型文件均已安装。", missing.length ? "error" : "success");
      }
    } catch (error) {
      if (check !== modelCheck.current) return;
      const reason = "模型检查失败：" + (error instanceof Error ? error.message : String(error));
      setModels(undefined); setModelError(reason);
      if (notify) showAppNotice(reason, "error");
    } finally {
      if (check === modelCheck.current) setCheckingModels(false);
    }
  }
  function applyPreset(id: string) {
    try {
      const next = jasnaPresetOptions(presetStore, id);
      setOptions(next); setDrafts({ steps: String(next.steps), strength: String(next.strength), seed: String(next.seed) });setErrors({});setCliErrors({});
      const store = { ...presetStore, selected: id };writeJasnaPresets(store);setPresetStore(store);
    } catch (error) { showAppNotice(String(error), "error"); }
  }
  function savePreset(update: boolean) {
    if (numericFields.some(field => numericError(field, drafts[field]))) { setTab("图片");setView("expert");showAppNotice("请先填写有效的图片参数", "error");return; }
    try {
      const existing = presetStore.presets.find(item => item.id === presetStore.selected);
      const name = update ? existing?.name ?? "" : presetName;
      const next = { ...options, steps: Number(drafts.steps), strength: Number(drafts.strength), seed: Number(drafts.seed) };
      setPresetStore(saveJasnaPreset(presetStore, name, next, update ? presetStore.selected : undefined));setPresetName("");showAppNotice("预设已保存");
    } catch (error) { showAppNotice(String(error), "error"); }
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
  function renderCli(field: JasnaCliField) {
    if (field.flag === "--detection-model") field = { ...field, choices: [...new Set([...(models?.detectionModels ?? ["rfdetr-v6","rfdetr-vr-v1","lada-yolo-v4"]), String(jasnaFieldValue(field,options))])] };
    if (field.flag === "--tvai-model") field = { ...field, choices: [...new Set(["iris-2","prob-4","iris-3","nyx-1", String(jasnaFieldValue(field,options))])] };
    const value = field.flag === "--codec" && options.operation === "stream" ? "h264" : jasnaFieldValue(field, options), bounds = jasnaFieldBounds(field, options);
    const help = `${field.flag}` + (bounds.min !== undefined ? ` · 范围：${bounds.min}–${bounds.max ?? "不限"}` : "");
    const disabled = busy && field.flag !== "--post-export-command" || !jasnaFieldEnabled(field, effectiveOptions);
    const full = field.type === "lines" || /(?:path|directory|settings|command|args|segments|pattern)$/.test(field.flag);
    const input = (<input aria-label={field.label} disabled={disabled} value={String(value)} inputMode={field.type === "integer" || field.type === "number" ? "decimal" : "text"}
          placeholder={field.flag === "--batch-size" ? "按设备自动选择" : field.flag === "--cq" ? "按编码与显卡计算" : "留空自动选择"} title={help} aria-invalid={!!cliErrors[field.flag]}
          aria-describedby={cliErrors[field.flag] ? numericId + field.flag + "-error" : undefined}
          onChange={event => {
            const text = event.target.value;
            if (field.type === "integer" && !/^\d*$/.test(text) || field.type === "number" && !/^\d*(?:\.\d*)?$/.test(text)) return;
            changeCli(field.flag, text);
          }} onBlur={() => { if (field.type === "integer" || field.type === "number") finishCliNumber(field); }} />);
    return <label className={"jasna-field" + (full ? " jasna-field-full" : "")} key={field.flag} title={help} data-cli={field.flag}>
      <span className="jasna-label-row">{field.label}{renderHelp(field)}</span>
      {field.type === "boolean" ? <select aria-label={field.label} disabled={disabled} value={String(value)} onChange={event => changeCli(field.flag, event.target.value === "true")}>
        <option value="true">开启</option><option value="false">关闭</option>
      </select> : field.choices ? <select aria-label={field.label} disabled={disabled} value={String(value)} aria-invalid={!!cliErrors[field.flag]} onChange={event => {
          if (field.flag === "--codec" && event.target.value === "source") setOptions(previous => { const cli = { ...previous.cli };delete cli[field.flag];return { ...previous, cli }; });
          else changeCli(field.flag, event.target.value);
        }}>
        {value !== "source" && !field.choices.some(choice => String(choice) === String(value)) && <option value={String(value)}>无效选项：{String(value)}</option>}
        {field.flag === "--codec" && (value === "source" || !!options.cli?.["--segments"] || options.model.startsWith("ltx") && !!options.cli?.["--ltx-auto-split"]) && <option value="source">保持原视频编码</option>}
        {field.choices.map(choice => <option key={choice} value={String(choice)}>{choice === "default" && field.flag === "--upscale-dlss5-style" ? "标准" : choice === "auto" && field.flag === "--vr-mode" ? "自动（推荐）" : choiceLabel(choice)}</option>)}
      </select> : field.type === "lines" ? <textarea aria-label={field.label} disabled={disabled} value={String(value)} onChange={event => changeCli(field.flag, event.target.value)} />
        : field.flag === "--ltx-seed" ? renderSeedControl(input, "video", disabled) : input}
      {cliErrors[field.flag] && <small id={numericId + field.flag + "-error"} className="jasna-field-error" role="alert">{cliErrors[field.flag]}</small>}
    </label>;
  }
  const cliField = (flag: string) => jasnaCliFields.find(field => field.flag === flag)!;
  const offered = (field: JasnaCliField) => ["simple", "advanced", "expert"].indexOf(jasnaFieldLevel(field)) <= ["simple", "advanced", "expert"].indexOf(view);
  function renderFields(flags: string[]) {
    return <div className="jasna-fields">{flags.map(cliField).filter(field => offered(field) && (jasnaFieldEnabled(field, effectiveOptions) || field.flag === "--scene-detection")).map(renderCli)}</div>;
  }
  function imageNumber(field: JasnaNumericField) {
    const flag = field === "steps" ? "--sd15-steps" : field === "strength" ? "--sd15-strength" : "--sd15-seed";
    if (!offered(cliField(flag))) return null;
    const input = (<input aria-label={numericSettings[field].label} type="text" inputMode={field === "strength" ? "decimal" : "numeric"} value={drafts[field]} disabled={busy}
        aria-invalid={!!errors[field]} aria-describedby={errors[field] ? numericId + field + "-error" : undefined}
        onChange={event => editNumber(field, event.target.value)} onBlur={() => finishNumber(field)} />);
    return <label className="jasna-field" key={field} data-cli={flag}><span className="jasna-label-row">{numericSettings[field].label}{renderHelp(cliField(flag), numericSettings[field].label)}</span>
      {field === "seed" ? renderSeedControl(input, "image", busy) : input}
      {errors[field] && <small className="jasna-field-error" id={numericId + field + "-error"} role="alert">{errors[field]}</small>}
    </label>;
  }
  function renderSplit() {
    const field = cliField("--ltx-auto-split"), enabled = Object.hasOwn(options.cli ?? {}, field.flag);
    const value = enabled ? String(options.cli![field.flag]) : options.ltxSplitThreshold ?? "12";
    return <label className="jasna-field jasna-field-full"><span className="jasna-label-row">{field.label}{renderHelp(field)}</span>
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
  function renderTypeBlock(type: "video" | "image", content: ReactNode) {
    const label = type === "video" ? "视频" : "图片";
    return <section className={"jasna-type-block jasna-type-block-" + type} aria-label={label + "参数"}>
      <h3>{label}</h3>{content}
    </section>;
  }
  function renderParameters() {
    if (tab === "模型") return <section className="jasna-official-section">
      {renderFields(["--fp16"])}
      {renderTypeBlock("video", <>
      <div className="jasna-model-choices" role="radiogroup" aria-label="模型类型">
        <button type="button" role="radio" className="jasna-model-choice" aria-checked={options.model === "basicvsrpp"} disabled={busy} data-tooltip={jasnaOfficialHint("model_basicvsrpp")}
          onClick={() => setOptions(previous => ({ ...previous,ltxModel:previous.model.startsWith("ltx") ? previous.model : previous.ltxModel,model:"basicvsrpp" }))}><strong>BasicVSR++</strong><small>速度快</small></button>
        <button type="button" role="radio" className="jasna-model-choice" aria-checked={options.model.startsWith("ltx")} disabled={busy || options.operation === "stream"} data-tooltip={jasnaOfficialHint("model_ltx")}
          onClick={() => setOptions(previous => ({ ...previous,model:previous.ltxModel ?? (previous.model.startsWith("ltx") ? previous.model : "ltx") }))}><strong>LTX</strong><small>画质最好，速度慢</small></button>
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
      </>)}
    </section>;
    if (tab === "检测") return <section className="jasna-official-section">
      {renderFields(jasnaDetectionFields.filter(flag => cliField(flag).scope === "common"))}
      {renderTypeBlock("video", renderFields(jasnaDetectionFields.filter(flag => cliField(flag).scope === "video")))}
    </section>;
    if (tab === "放大") return <section className="jasna-official-section">
      {renderTypeBlock("video", <>
      <section aria-label="整个视频"><h3>整个视频</h3><div className="jasna-fields">{renderCli(cliField("--upscale"))}</div>{renderFields(["--upscale-height","--upscale-strength","--upscale-rtx-quality","--upscale-rtx-denoise","--upscale-rtx-deblur","--upscale-dlss5-preset","--upscale-dlss5-style","--upscale-dlss5-intensity"])}</section>
      <section aria-label="修复区域"><h3 className="jasna-label-row">修复区域{renderHelp(cliField("--secondary-restoration"))}</h3>
      <div className="jasna-secondary-choices" role="radiogroup" aria-label="修复区域">{[
        ["none","无","secondary_restoration"],["unet-4x","UNet 4x (高质量，快速)","secondary_unet_4x"],["tvai","Topaz TVAI (高质量，慢)","secondary_tvai"],["rtx-super-res","RTX Super Res (质量尚可，非常快)","secondary_rtx"],
      ].map(([key,label,hint]) => <button type="button" role="radio" key={key} className="unity-btn" aria-checked={options.secondary === key} data-tooltip={jasnaOfficialHint(hint)}
        disabled={busy || options.model.startsWith("ltx") && !options.cli?.["--ltx-auto-split"] && !["none","rtx-super-res"].includes(key)} onClick={() => setOptions(previous => ({ ...previous,secondary:key }))}>{label}</button>)}</div>
      {renderFields(["--rtx-scale","--rtx-quality","--rtx-denoise","--rtx-deblur","--tvai-ffmpeg-path","--tvai-model","--tvai-scale","--tvai-workers","--tvai-denoise"])}</section>
      </>)}
    </section>;
    if (tab === "输出") return <section className="jasna-official-section">
      <div className="jasna-fields">
        {renderSelect("文件冲突", jasnaOfficialHint("file_conflict")!, options.fileConflict ?? "auto_rename", [["auto_rename","自动重命名"],["overwrite","覆盖"],["skip","跳过"]], value => setOptions(previous => ({ ...previous,fileConflict:value as JasnaOptions["fileConflict"] })))}
        {view !== "simple" && renderSelect("过时的进度", jasnaOfficialHint("saved_progress_conflict")! + "\n旧检查点保留在原工作目录，重新开始使用新的工作子目录。", options.outdatedProgress ?? "ask", [["ask","询问"],["start_over","重新开始"],["skip","跳过"]], value => setOptions(previous => ({ ...previous,outdatedProgress:value as JasnaOptions["outdatedProgress"] })))}
      </div>
      {renderSelect("队列完成后", jasnaOfficialHint("post_export_action")! + "\n没有成功导出文件、停止或取消队列时不执行。", String(options.cli?.["--post-export-action"] || "none"), [["none","无"],["shutdown","关闭电脑"],["command","自定义命令"]], value => changeCli("--post-export-action", value))}
      {options.cli?.["--post-export-action"] === "command" && renderCli(cliField("--post-export-command"))}
      {renderTypeBlock("video", <>
        {renderFields(["--codec","--cq","--sharpen","--retarget-high-fps","--frame-generation","--fmp4","--lut","--encoder-settings","--working-directory","--post-export-video-command"])}
      </>)}
    </section>;
    if (tab === "图片") return <section className="jasna-official-section">
      {renderTypeBlock("image", <>
      <p className="jasna-model-note">静态图片会自动使用：Jasna 找到马赛克，并用 SD 1.5 模型重绘。视频会忽略这些设置。</p>
      <div className="jasna-model-status-row"><span>模型{renderHelp(cliField("--image-restoration-model-name"))}</span><span>{models?.models.find(model => model.name === "SD 1.5")?.installed ? "已安装 ✓" : "尚未安装或未检查"}</span></div>
      <button type="button" className="unity-btn unity-btn-primary" disabled={busy || !loaded} onClick={() => setImageWorkbench(true)}>交互式处理图片</button>
      <div className="jasna-fields jasna-param-grid">{imageNumber("steps")}{imageNumber("strength")}{offered(cliField("--sd15-variants")) && renderCli(cliField("--sd15-variants"))}</div>
      <div className="jasna-fields">{imageNumber("seed")}{offered(cliField("--sd15-freeu")) && renderCli(cliField("--sd15-freeu"))}</div>
      </>)}
    </section>;
    const otherFields = jasnaCliFields.filter(field => jasnaFieldPlacement(field).tab === "其他");
    return <section className="jasna-official-section">
      <div className="jasna-fields">{otherFields.filter(field => jasnaFieldPlacement(field).scope === "common").map(renderCli)}</div>
      {renderSelect("输出位置", jasnaOfficialHint("output_location")! + "\n指定目录在 Jasna 设置中长期保存。", options.sameAsInput ? "input" : "directory", [["directory","指定目录"],["input","与输入相同"]], value => setOptions(previous => ({ ...previous,sameAsInput:value === "input" })))}
      <h3>模型管理</h3><div className="jasna-model-status-row"><span>{modelStatus("SD 1.5")}<br/>{modelStatus("BasicVSR++")}<br/>{modelStatus("LTX")}</span><button type="button" className="unity-btn" disabled={busy || !loaded || checkingModels} aria-busy={checkingModels} onClick={() => void refreshModels(true)}>{checkingModels ? "检查中…" : "检查模型"}</button><button type="button" className="unity-btn" disabled={busy} onClick={() => void api.openPath(config.executable).catch(error => showAppNotice(String(error), "error"))}>官方模型管理</button></div>
      {modelError && <p className="jasna-field-error" role="alert">{modelError}</p>}
      {(["video", "image"] as const).map(type => {
        const fields = otherFields.filter(field => jasnaFieldPlacement(field).scope === type);
        return fields.length ? <div key={type}>{renderTypeBlock(type, <div className="jasna-fields">{fields.map(renderCli)}</div>)}</div> : null;
      })}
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
              <label><span className="jasna-label-row">Python{renderInfo("Python", "运行本地调度脚本的 Python，需要 NumPy 与 Pillow 等脚本依赖。实际 GPU 推理由官方 Jasna 负责，与此处的 Python 环境分开。")}</span>
                <PythonEnvironmentSelect className="jasna-python-select" aria-label="Python" value={config.python} paths={pythons} globalPython={globalPython}
                  disabled={busy || checking || selectingProgram || !loaded} onRefresh={() => void refreshInstallations()}
                  onChange={python => changeConfig({ python })} onBrowse={() => void chooseRuntime("python", "__manual__")} />
              </label>
              <p className="hint">模型运行、下载和授权验证由官方 Jasna 程序负责。</p>
            </details>
          </div>
        </details>

        <details className="jasna-settings-card" open>
          <summary className="jasna-card-head"><h3>输出位置</h3></summary>
          <div className="jasna-card-body">
            <label><span className="jasna-label-row">结果目录{renderInfo("结果目录", "长期保存最终结果的目录，初始位置从软件目录开始。修改后保留用户指定位置，不移动已有结果；工作检查点目录另行配置。")}</span><input aria-label="结果目录" value={config.outputDirectory} title={config.outputDirectory} disabled={busy} onChange={event => changeConfig({ outputDirectory: event.target.value })} /></label>
            <div className="jasna-buttons"><button type="button" className="unity-btn" disabled={busy} onClick={() => void browse("outputDirectory")}>选择目录</button>
              <button type="button" className="unity-btn" disabled={!config.outputDirectory} onClick={() => void api.openPath(config.outputDirectory).catch(error => showAppNotice(String(error), "error"))}>打开目录</button></div>
          </div>
        </details>

            {officialInfo && <section className="jasna-detail" aria-label="官方查询结果"><pre>{officialInfo}</pre></section>}
          </div> : benchmarkPage ? <section className="jasna-test-panel"><h3>性能测试</h3><div className="jasna-fields">{jasnaCliFields.filter(field => jasnaFieldPlacement(field).tab === "测试").map(renderCli)}</div></section> : <>
            <div className="jasna-preset-bar">
              <label>预设<select data-tooltip="按名称切换整组图片、视频和输出参数。Default 为只读出厂预设；自定义预设可保存、恢复或删除，不包含许可证码与程序路径。" aria-label="预设" value={presetStore.selected} disabled={busy} onChange={event => applyPreset(event.target.value)}><option value="default">Default</option>{presetStore.presets.map(preset => <option key={preset.id} value={preset.id}>{preset.name}</option>)}</select></label>
              {(isJasnaPresetModified(presetStore, options) || numericFields.some(field => drafts[field] !== String(options[field]))) && <span className="hint">已修改</span>}
              <button type="button" className="unity-btn" disabled={busy || presetStore.selected === "default"} onClick={() => savePreset(true)}>保存预设</button>
              <button type="button" className="unity-btn" disabled={busy} onClick={() => applyPreset(presetStore.selected)}>恢复预设</button>
              <input data-tooltip="输入新的预设名称后另存。名称不能与现有预设重复，Default 出厂预设不能覆盖。" aria-label="新预设名称" placeholder="新预设名称" value={presetName} disabled={busy} onChange={event => setPresetName(event.target.value)} />
              <button type="button" className="unity-btn" disabled={busy || !presetName.trim()} onClick={() => savePreset(false)}>另存预设</button>
              <button type="button" className="unity-btn" disabled={busy || presetStore.selected === "default"} onClick={() => {
                const store = { selected: "default", presets: presetStore.presets.filter(preset => preset.id !== presetStore.selected) };writeJasnaPresets(store);setPresetStore(store);showAppNotice("预设已删除，当前参数保留");
              }}>删除预设</button>
            </div>
            <div className="jasna-view-bar" role="group" aria-label="参数显示级别">{([["simple","简洁"],["advanced","高级"],["expert","专家"]] as const).map(([level,label]) => <button type="button" className="unity-btn" key={level} aria-pressed={view === level} onClick={() => { setView(level);localStorage.setItem("llmchat-jasna-view",level);if(level === "simple" && tab === "检测")setTab("模型"); }}>{label}</button>)}{renderInfo("参数显示级别", "简洁显示主要选择，高级显示更多功能，专家包含速度与排障配置。隐藏参数仍保留并按任务适用条件生效。", "简洁、高级、专家", "专家")}</div>
            <div className="jasna-tabs" role="tablist" aria-label="参数分类">{jasnaTabs.filter(name => view !== "simple" || name !== "检测").map(name => <button key={name} type="button" role="tab" id={numericId + "-tab-" + name} aria-controls={numericId + "-panel"} aria-selected={tab === name}
              onClick={() => setTab(name)}>{name}</button>)}</div>
            <div role="tabpanel" id={numericId + "-panel"} aria-labelledby={numericId + "-tab-" + tab}>
              {renderParameters()}
            </div>
          </>}
        </main>
      </div>
    </div>
    <section className="jasna-results">
      <div className="jasna-results-bar"><button type="button" className="jasna-results-toggle" aria-expanded={resultsOpen} onClick={() => setResultsOpen(value => !value)}>结果与日志 {resultsOpen ? "▾" : "▸"}</button>
        <span className="jasna-output-path" title={visibleOutputDirectory}>输出：{visibleOutputDirectory || (options.sameAsInput ? "原文件所在目录" : "尚未选择")}</span>
        <button type="button" className="unity-btn" disabled={!visibleOutputDirectory} onClick={() => void api.openPath(visibleOutputDirectory!).catch(error => showAppNotice(String(error), "error"))}>打开目录</button>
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
    {decision && <div className="jasna-decision-backdrop"><section role="dialog" aria-modal="true" aria-label="过时的进度" className="jasna-decision"><h3>过时的进度</h3><p>{decision.text}</p><div className="jasna-buttons">{([["start_over","重新开始"],["skip","跳过"],["cancel","取消队列"]] as const).map(([answer,label]) => <button type="button" className="unity-btn" key={answer} onClick={() => { decision.resolve(answer);setDecision(undefined); }}>{label}</button>)}</div></section></div>}
    {imageWorkbench && <JasnaImageWorkbench config={config} options={options} files={items.filter(item => isJasnaImage(item.input)).map(item => item.input)} onClose={() => setImageWorkbench(false)} onRunningChange={onRunningChange} />}
    {viewer && <GameImageViewer title={viewer.name} views={viewer.views} initialIndex={viewer.views.length > 1 ? 1 : 0} onClose={() => setViewer(undefined)} />}
  </section>;
}
