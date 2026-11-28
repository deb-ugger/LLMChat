import { useEffect, useId, useMemo, useRef, useState } from "react";
import { open as choose } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { Channel, invoke } from "@tauri-apps/api/core";
import { cancelJasna, inspectJasna, isJasnaImage, loadJasnaConfig, processJasna, saveJasnaConfig, queryJasna, jasnaCliFields, jasnaFieldEnabled, jasnaFieldBounds, jasnaVideoModels, jasnaModelLabels, type JasnaConfig, type JasnaOptions } from "../jasna";
import { fileStat, readFileBytes } from "../localDocFile";
import { readJasnaSession, saveJasnaSession, type JasnaSession, type JasnaItem as Item, type JasnaNumericField } from "../jasnaSession";
import { registerAppCloseGuard } from "../appClose";
import { GameImageViewer, type GameImageViews } from "./GameImageViewer";
import { showAppNotice } from "./AppNotice";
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
    cli: initial?.options.cli ?? (initial ? { "--ltx-seed": String(initial.options.seed) } : {}) }));
  const [settingsPage, setSettingsPage] = useState(false), [parameterSearch, setParameterSearch] = useState("");
  const [officialInfo, setOfficialInfo] = useState(""), [licenseCode, setLicenseCode] = useState(""), [online, setOnline] = useState(false);
  const [resultIndex, setResultIndex] = useState(0);
  const [cliErrors, setCliErrors] = useState<Record<string, string>>({});
  const baseFlags = new Set(["--sd15-steps", "--sd15-strength", "--sd15-seed", "--restoration-model-name", "--secondary-restoration"]);
  const extraFields = jasnaCliFields.filter(field => !baseFlags.has(field.flag));
  const groups = [...new Set(extraFields.map(field => field.group))];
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
  function validatedOptions(targets: Item[]): JasnaOptions | undefined {
    const operation = options.operation ?? "process";
    const images = operation === "process" && targets.some(item => item.kind === "folder" || isJasnaImage(item.input));
    const nextErrors = Object.fromEntries(numericFields.map(field => [field, images ? numericError(field, drafts[field]) : ""]));
    setErrors(nextErrors);
    if (Object.values(nextErrors).some(Boolean)) return;
    for (const field of extraFields) {
      const value = options.cli?.[field.flag];
      if (value === undefined || !jasnaFieldEnabled(field, options)) continue;
      if (field.scope === "image" && !images) continue;
      if (field.scope === "stream" && operation !== "stream") continue;
      if (field.scope === "benchmark" && operation !== "benchmark") continue;
      if (field.scope === "video" && (operation === "benchmark" || targets.every(item => isJasnaImage(item.input) && item.kind !== "folder"))) continue;
      if (field.type === "integer" || field.type === "number") {
        const number = Number(value), bounds = jasnaFieldBounds(field, options);
        if (String(value).trim() === "" || !Number.isFinite(number) || (field.type === "integer" && !Number.isInteger(number)) ||
          (bounds.min !== undefined && number < bounds.min) || (bounds.max !== undefined && number > bounds.max)) {
          setCliErrors(previous => ({ ...previous, [field.flag]: String(value).trim() === "" ? "请填写数字" : "请输入范围内的有效数字" })); return;
        }
      }
    }
    return { ...options, ...(images ? { steps: Number(drafts.steps), strength: Number(drafts.strength), seed: Number(drafts.seed) } : {}) };
  }
  async function run() {
    if (task.current) return;
    const pending = items.filter(item => item.state !== "done");
    let targets = pending.length ? pending : items;
    if (options.operation === "benchmark") {
      const item: Item = { id: crypto.randomUUID(), input: "Jasna 性能测试", kind: "benchmark", state: "queued" };
      targets = [item];
    } else targets = targets.filter(item => item.kind !== "benchmark");
    if (!targets.length) { showAppNotice("请添加待处理文件"); return; }
    const settings = validatedOptions(targets); if (!settings) return;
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
        const started = performance.now(); setSelected(item.id);
        const parameters = isJasnaImage(item.input) ? `SD 1.5 · ${settings.steps} 步 · 去噪 ${settings.strength} · 种子 ${settings.seed}`
          : `${settings.model} · ${settings.secondary}`;
        update(item.id, { state: "running", outputToken, configuration: settings, outputDirectory: environment.outputDirectory, unchanged: undefined, error: undefined, output: undefined, outputs: undefined, log: undefined, parameters: (settings.operation ?? "process") + " · " + parameters });
        setStatus("正在处理 · " + filename(item.input));
        try {
          const value = await processJasna(environment, item.input, settings, promptId, message => {
            if (!current.controller.signal.aborted) {
              setStatus(filename(item.input) + " · " + message);
              setItems(previous => previous.map(entry => entry.id === item.id ? { ...entry, log: ((entry.log ?? "") + message + "\n").slice(-65536) } : entry));
            }
          }, { outputToken, resume });
          current.controller.signal.throwIfAborted();
          update(item.id, { state: "done", output: value.path || undefined, outputs: value.paths, unchanged: value.unchanged, log: value.log, seconds: (performance.now()-started)/1000 });
        } catch (error) {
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
  function selectItem(id: string) { setSelected(id); setResultIndex(0); }
  const defaultDescription = (value: string | number | boolean | null) => value === null || value === "" ? "官方自动" : typeof value === "boolean" ? (value ? "开启" : "关闭") : String(value);
  const choiceLabel = (value: string | number) => ({ none: "关闭", auto: "自动", low: "低", medium: "中", high: "高", ultra: "最高", full: "完整", half: "一半", max: "最快", default: "默认", natural: "自然", cinematic: "电影", shutdown: "关机", command: "执行命令", off: "关闭", sbs: "左右", "sbs-fisheye": "左右鱼眼", tb: "上下" }[value] ?? String(value));
  return <section className="jasna-page" aria-label="Jasna">
    <div className="jasna-toolbar">
      <button type="button" className="unity-btn" aria-pressed={settingsPage} onClick={() => setSettingsPage(value => !value)}>{settingsPage ? "返回处理" : "Jasna 设置"}</button>
      <label className="jasna-mode">处理方式<select aria-label="处理方式" value={options.operation ?? "process"} disabled={busy}
        onChange={event => setOptions(previous => ({ ...previous, operation: event.target.value as JasnaOptions["operation"] }))}>
        <option value="process">文件导出</option><option value="stream">流媒体播放</option><option value="benchmark">性能测试</option>
      </select></label>
      <button type="button" className="unity-btn" disabled={busy || !loaded} onClick={() => void addFiles()}>添加图片或视频</button>
      <button type="button" className="unity-btn" disabled={busy || !loaded || options.operation === "stream"} onClick={() => void addFiles(true)}>添加文件夹</button>
      <button type="button" className="unity-btn unity-btn-primary" disabled={busy || checking || !loaded || (!items.length && options.operation !== "benchmark")} onClick={() => void run()}>{options.operation === "benchmark" ? "开始性能测试" : items.length > 0 && items.every(item => item.state === "done") ? "重新处理全部" : "开始处理"}</button>
      {busy && <button type="button" className="unity-btn" onClick={() => void stop()}>停止</button>}
      <button type="button" className="unity-btn" disabled={busy || !items.length} onClick={() => { setItems([]); setSelected(""); setStatus(""); }}>清空列表</button>
      <span>{items.filter(item => item.state === "done").length} / {items.length} 完成</span>
      {status && <span role="status">{status}</span>}
    </div>
    <div className="jasna-layout">
      <aside className="jasna-settings">
        {!settingsPage && <>
          <button type="button" className="unity-btn" disabled={busy || !config.executable} onClick={() => void api.openPath(config.executable).catch(error => showAppNotice(String(error), "error"))}>打开官方界面</button>
          <p className="hint jasna-path">输出位置：{config.outputDirectory || "请在 Jasna 设置中选择"}</p>
          <button type="button" className="unity-btn" disabled={!config.outputDirectory} onClick={() => void api.openPath(config.outputDirectory).catch(error => showAppNotice(String(error), "error"))}>打开输出目录</button>
          <label>查找参数<input aria-label="查找 Jasna 参数" value={parameterSearch} onChange={event => setParameterSearch(event.target.value)} placeholder="名称或 CLI 参数" /></label>
        </>}
        <details className="jasna-settings-card" open hidden={!settingsPage}>
          <summary className="jasna-card-head"><h3>官方程序与授权</h3></summary>
          <div className="jasna-card-body">
            <label>选择程序<select aria-label="选择 Jasna 程序" value={config.executable || ""} title={config.executable}
              disabled={busy || checking || selectingProgram || !loaded} onFocus={() => void refreshInstallations()} onPointerDown={() => void refreshInstallations()}
              onChange={event => void chooseRuntime("executable", event.target.value)}>
              {!config.executable && <option value="" disabled>尚未选择程序</option>}
              {[...new Set([...programs, config.executable].filter(Boolean))].map(program => <option key={program} value={program}>{program}</option>)}
              <option value="__manual__">自己选目录…</option>
            </select></label>
            <label>Jasna 程序路径<input value={config.executable} title={config.executable} disabled={busy || checking || selectingProgram}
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
            <label>许可证码<input aria-label="许可证码" type="password" autoComplete="off" value={licenseCode} disabled={busy || checking} onChange={event => setLicenseCode(event.target.value)} /></label>
            <label>激活方式<select aria-label="激活方式" value={online ? "online" : "personal"} disabled={busy || checking} onChange={event => setOnline(event.target.value === "online")}>
              <option value="personal">个人电脑（由官方判断离线能力）</option><option value="online">租用或共享电脑（在线验证）</option></select></label>
            <button type="button" className="unity-btn" disabled={busy || checking || !licenseCode.trim()} onClick={() => void officialQuery("activate")}>提交官方激活</button>
            <details className="jasna-dispatch" open><summary>调度环境</summary>
              <label>Python<select className="jasna-python-select" aria-label="Python" value={config.python} title={config.python ? pythonEnvironmentName(config.python) + "\n" + config.python : undefined} disabled={busy || checking || selectingProgram || !loaded}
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
        <details className="jasna-settings-card" open hidden={settingsPage}>
          <summary className="jasna-card-head"><h3>图片处理</h3><span className="jasna-card-tag">SD 1.5 · 需支持者授权</span></summary>
          <div className="jasna-card-body jasna-param-grid">
            {numericFields.map(field => <label key={field} title={numericSettings[field].help} data-tooltip={numericSettings[field].help}>
              <span className="jasna-param-label">{numericSettings[field].label}</span>
              <input id={numericId + "-" + field} aria-label={numericSettings[field].label} type="text" inputMode={field === "strength" ? "decimal" : "numeric"}
                value={drafts[field]} disabled={busy}
                title={numericSettings[field].help} data-tooltip={numericSettings[field].help} aria-invalid={!!errors[field]}
                aria-describedby={errors[field] ? numericId + "-" + field + "-error" : undefined}
                onChange={event => editNumber(field, event.target.value)} onBlur={() => finishNumber(field)} />
              {errors[field] && <small id={numericId + "-" + field + "-error"} className="jasna-field-error" role="alert">{errors[field]}</small>}
            </label>)}
          </div>
        </details>
        <details className="jasna-settings-card" open hidden={settingsPage}>
          <summary className="jasna-card-head"><h3>视频处理</h3></summary>
          <div className="jasna-card-body">
            <label>修复模型<select aria-label="修复模型" value={options.model} disabled={busy}
              title="选择视频去码模型：BasicVSR++ 为免费选项，LTX 需要支持者授权。仅影响视频处理。"
              data-tooltip="选择视频去码模型：BasicVSR++ 为免费选项，LTX 需要支持者授权。仅影响视频处理。"
              onChange={event => setOptions({ ...options, model: event.target.value as JasnaOptions["model"] })}>
              {jasnaVideoModels.map((model, index) => <option key={model} value={model}>{jasnaModelLabels[index]}</option>)}</select></label>
            {options.model.startsWith("ltx") && <p className="hint">LTX 需要支持者授权；基础至最高档依次增加细节和耗时。</p>}
            <label>局部增强<select aria-label="局部增强" value={options.secondary} disabled={busy}
              title="选择视频处理的额外增强方式：关闭表示不增加增强步骤；UNet 4x 需要支持者授权；RTX Super Resolution 使用 RTX 增强。仅影响视频处理。"
              data-tooltip="选择视频处理的额外增强方式：关闭表示不增加增强步骤；UNet 4x 需要支持者授权；RTX Super Resolution 使用 RTX 增强。仅影响视频处理。"
              onChange={event => setOptions({ ...options, secondary: event.target.value as JasnaOptions["secondary"] })}>
              <option value="none">关闭</option><option value="unet-4x" disabled={options.model.startsWith("ltx") && !options.cli?.["--ltx-auto-split"]}>UNet 4x · 支持者授权</option><option value="tvai" disabled={options.model.startsWith("ltx") && !options.cli?.["--ltx-auto-split"]}>Topaz Video</option><option value="rtx-super-res">RTX Super Resolution · NVIDIA</option></select></label>
          </div>
        </details>
        {!settingsPage && groups.map(group => {
          const fields = extraFields.filter(field => field.group === group &&
            (!parameterSearch || (field.label + field.flag).toLowerCase().includes(parameterSearch.toLowerCase())));
          if (!fields.length) return null;
          return <details key={group} className="jasna-settings-card" open={!!parameterSearch || group === "图片处理" || group === "流媒体" && options.operation === "stream" || group === "性能测试" && options.operation === "benchmark"}>
            <summary className="jasna-card-head"><h3>{group === "图片处理" ? "图片扩展参数" : group === "视频修复" ? "视频扩展参数" : group}</h3></summary>
            <div className="jasna-card-body">{fields.map(field => {
              const value = options.cli?.[field.flag] ?? "";
              const bounds = jasnaFieldBounds(field, options);
              const help = `${field.flag} · 默认：${defaultDescription(field.default)}` + (bounds.min !== undefined ? ` · 范围：${bounds.min}–${bounds.max ?? "不限"}` : "");
              const disabled = busy || !jasnaFieldEnabled(field, options);
              return <label key={field.flag} title={help}><span>{field.label}</span>
                {field.type === "boolean" ? <select aria-label={field.label} disabled={disabled} value={String(value)} onChange={event => changeCli(field.flag, event.target.value === "" ? "" : event.target.value === "true")}>
                  <option value="">默认：{defaultDescription(field.default)}</option><option value="true">开启</option><option value="false">关闭</option>
                </select> : field.choices ? <select aria-label={field.label} disabled={disabled} value={String(value)} onChange={event => changeCli(field.flag, event.target.value)}>
                  <option value="">默认：{defaultDescription(field.default)}</option>{field.choices.map(choice => <option key={choice} value={String(choice)}>{choiceLabel(choice)}</option>)}
                </select> : field.type === "lines" ? <textarea aria-label={field.label} disabled={disabled} value={String(value)} onChange={event => changeCli(field.flag, event.target.value)} />
                  : <input aria-label={field.label} disabled={disabled} value={String(value)} inputMode={field.type === "integer" || field.type === "number" ? "decimal" : "text"}
                    placeholder={defaultDescription(field.default)} title={help} aria-invalid={!!cliErrors[field.flag]}
                    aria-describedby={cliErrors[field.flag] ? numericId + field.flag + "-error" : undefined}
                    onChange={event => {
                      const text = event.target.value;
                      if (field.type === "integer" && !/^\d*$/.test(text) || field.type === "number" && !/^\d*(?:\.\d*)?$/.test(text)) return;
                      changeCli(field.flag, text);
                    }}
                    onBlur={() => { if (field.type === "integer" || field.type === "number") finishCliNumber(field); }} />}
                {cliErrors[field.flag] && <small id={numericId + field.flag + "-error"} className="jasna-field-error" role="alert">{cliErrors[field.flag]}</small>}
                {Object.hasOwn(options.cli ?? {}, field.flag) && <button type="button" className="jasna-default-button" disabled={busy} onClick={() => {
                  setOptions(previous => { const cli = { ...previous.cli }; delete cli[field.flag]; return { ...previous, cli }; });
                  setCliErrors(previous => ({ ...previous, [field.flag]: "" }));
                }}>使用默认</button>}
                <small className="hint">{field.scope === "folder" ? "仅文件夹" : field.scope === "image" ? "仅图片" : field.scope === "stream" ? "仅流媒体" : field.scope === "benchmark" ? "仅性能测试" : field.scope === "video" ? "仅视频" : "图片与视频"}</small>
              </label>;
            })}</div>
          </details>;
        })}
        <details className="jasna-settings-card" open hidden={!settingsPage}>
          <summary className="jasna-card-head"><h3>输出位置</h3></summary>
          <div className="jasna-card-body">
            <label>结果目录<input value={config.outputDirectory} title={config.outputDirectory} disabled={busy} onChange={event => changeConfig({ outputDirectory: event.target.value })} /></label>
            <div className="jasna-buttons"><button type="button" className="unity-btn" disabled={busy} onClick={() => void browse("outputDirectory")}>选择目录</button>
              <button type="button" className="unity-btn" disabled={!config.outputDirectory} onClick={() => void api.openPath(config.outputDirectory).catch(error => showAppNotice(String(error), "error"))}>打开目录</button></div>
          </div>
        </details>
      </aside>
      <div className="jasna-workspace">
        {officialInfo && <details className="jasna-detail" open><summary>官方查询结果</summary><pre>{officialInfo}</pre></details>}
        {!settingsPage && options.operation === "stream" && <p className="hint">流媒体使用期间任务保持运行，点击停止结束。播放地址：http://127.0.0.1:{String(options.cli?.["--stream-port"] || 8765)}</p>}
        {!items.length ? <p className="hint">添加图片或视频后运行。官方 Jasna 自动检测并修复遮挡区域。</p>
          : <table className="jasna-queue"><thead><tr><th>文件</th><th>类型</th><th>状态</th><th>耗时</th><th>结果</th></tr></thead>
            <tbody>{items.map(item => <tr key={item.id} data-selected={item.id === selected}>
              <td><button type="button" className="jasna-file" title={item.input} onClick={() => selectItem(item.id)}>{filename(item.input)}</button></td>
              <td>{item.kind === "folder" ? "文件夹" : item.kind === "benchmark" ? "性能测试" : isJasnaImage(item.input) ? "图片" : "视频"}</td><td>{states[item.state]}</td><td>{item.seconds === undefined ? "—" : item.seconds.toFixed(1)+" 秒"}</td>
              <td>{isJasnaImage(item.input) && <button type="button" className="unity-btn" onClick={() => void preview(item, item.outputs?.[0] || item.output)}>对比</button>}
                {item.output && <button type="button" className="unity-btn" onClick={() => void api.openPath(item.output!).catch(error => showAppNotice(String(error), "error"))}>打开结果</button>}</td>
            </tr>)}</tbody></table>}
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
      </div>
    </div>
    {viewer && <GameImageViewer title={viewer.name} views={viewer.views} initialIndex={viewer.views.length > 1 ? 1 : 0} onClose={() => setViewer(undefined)} />}
  </section>;
}
