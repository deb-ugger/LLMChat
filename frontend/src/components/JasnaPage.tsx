import { useEffect, useRef, useState } from "react";
import { open as choose } from "@tauri-apps/plugin-dialog";
import { open as openPath } from "@tauri-apps/plugin-shell";
import { Channel, invoke } from "@tauri-apps/api/core";
import { cancelJasna, inspectJasna, isJasnaImage, loadJasnaConfig, processJasna, saveJasnaConfig, type JasnaConfig, type JasnaOptions } from "../jasna";
import { fileStat, readFileBytes } from "../localDocFile";
import { GameImageViewer, type GameImageViews } from "./GameImageViewer";
import { showAppNotice } from "./AppNotice";
import "../styles/jasna.css";

type Item = { id: string; input: string; state: "queued" | "running" | "done" | "failed" | "stopped";
  output?: string; error?: string; log?: string; seconds?: number; parameters?: string };
const filename = (path: string) => path.split(/[\\/]/).at(-1) || path;
const states = { queued: "待处理", running: "处理中", done: "完成", failed: "失败", stopped: "已停止" };

export function JasnaPage({ active, onRunningChange }: { active: boolean; onRunningChange?: (running: boolean) => void }) {
  const [config, setConfig] = useState<JasnaConfig>({ executable: "", python: "", outputDirectory: "" });
  const [loaded, setLoaded] = useState(false), [checking, setChecking] = useState(false);
  const [authorization, setAuthorization] = useState("尚未检查");
  const [authorizationTone, setAuthorizationTone] = useState<"idle" | "ok" | "warn">("idle");
  const [programs, setPrograms] = useState<string[]>([]), [selectingProgram, setSelectingProgram] = useState(false);
  const [pythons, setPythons] = useState<string[]>([]);
  const discovering = useRef(false);
  const [options, setOptions] = useState<JasnaOptions>({ steps: 25, strength: .6, seed: 1, model: "basicvsrpp", secondary: "none" });
  const [items, setItems] = useState<Item[]>([]), [busy, setBusy] = useState(false), [status, setStatus] = useState("");
  const [selected, setSelected] = useState("");
  const [viewer, setViewer] = useState<{ name: string; views: GameImageViews }>();
  const task = useRef<{ controller: AbortController; promptId?: string } | undefined>(undefined);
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
  async function addFiles() {
    try {
      const paths = await choose({ multiple: true, filters: [{ name: "图片和视频", extensions: ["png","jpg","jpeg","webp","bmp","tif","tiff","mp4","mkv","avi","mov","webm"] }] });
      if (!paths) return;
      const values = typeof paths === "string" ? [paths] : paths;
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
  async function run() {
    if (task.current) return;
    const pending = items.filter(item => item.state !== "done");
    const targets = pending.length ? pending : items;
    if (!targets.length) { showAppNotice("请添加待处理文件"); return; }
    if (!config.executable || !config.python || !config.outputDirectory) { showAppNotice("请完成程序、调度环境及输出目录配置"); return; }
    const current = { controller: new AbortController(), promptId: undefined as string | undefined };
    const settings = { ...options }, environment = { ...config };
    task.current = current; setBusy(true);
    const update = (id: string, patch: Partial<Item>) => setItems(previous => previous.map(item => item.id === id ? { ...item, ...patch } : item));
    try {
      for (const item of targets) {
        if (current.controller.signal.aborted) break;
        const promptId = crypto.randomUUID(); current.promptId = promptId;
        const started = performance.now(); setSelected(item.id);
        const parameters = isJasnaImage(item.input) ? `SD 1.5 · ${settings.steps} 步 · 去噪 ${settings.strength} · 种子 ${settings.seed}`
          : `${settings.model === "ltx" ? "LTX" : "BasicVSR++"} · ${settings.secondary}`;
        update(item.id, { state: "running", error: undefined, output: undefined, log: undefined, parameters });
        setStatus("正在处理 · " + filename(item.input));
        try {
          const value = await processJasna(environment, item.input, settings, promptId, message => {
            if (!current.controller.signal.aborted) setStatus(filename(item.input) + " · " + message);
          });
          current.controller.signal.throwIfAborted();
          update(item.id, { state: "done", output: value.path, log: value.log, seconds: (performance.now()-started)/1000 });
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
  async function preview(item: Item) {
    if (!isJasnaImage(item.input)) { if (item.output) void openPath(item.output).catch(error => showAppNotice(String(error), "error")); return; }
    try {
      const paths = item.output ? [item.input, item.output] : [item.input];
      const views = await Promise.all(paths.map(async (path, index) => {
        const blob = new Blob([await readFileBytes(path)]), bitmap = await createImageBitmap(blob);
        const view = { label: index ? "Jasna 结果" : "原图", width: bitmap.width, height: bitmap.height, src: blob };
        bitmap.close(); return view;
      }));
      setViewer({ name: filename(item.input), views: [views[0], ...views.slice(1)] });
    } catch (error) { showAppNotice(String(error), "error"); }
  }
  const detail = items.find(item => item.id === selected);
  return <section className="jasna-page" aria-label="Jasna">
    <div className="jasna-toolbar">
      <button type="button" className="unity-btn" disabled={busy || !loaded} onClick={() => void addFiles()}>添加图片或视频</button>
      <button type="button" className="unity-btn unity-btn-primary" disabled={busy || checking || !items.length} onClick={() => void run()}>{items.length > 0 && items.every(item => item.state === "done") ? "重新处理全部" : "开始处理"}</button>
      {busy && <button type="button" className="unity-btn" onClick={() => void stop()}>停止</button>}
      <button type="button" className="unity-btn" disabled={busy || !items.length} onClick={() => { setItems([]); setSelected(""); }}>清空列表</button>
      <span>{items.filter(item => item.state === "done").length} / {items.length} 完成</span>
      {status && <span role="status">{status}</span>}
    </div>
    <div className="jasna-layout">
      <aside className="jasna-settings">
        <details className="jasna-settings-card" open>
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
              onClick={() => void openPath(config.executable).catch(error => showAppNotice(String(error), "error"))}>打开官方界面</button></div>
            <button type="button" className="jasna-auth-chip" data-tone={authorizationTone} aria-label={"检查授权：" + authorization} aria-busy={checking}
              title="点击检查授权" disabled={busy || checking || selectingProgram || !config.executable || !config.python} onClick={() => void check()}>
              <span role="status">{authorization}</span>
            </button>
            <details className="jasna-dispatch" open><summary>调度环境</summary>
              <label>Python<select aria-label="Python" value={config.python} title={config.python} disabled={busy || checking || selectingProgram || !loaded}
                onFocus={() => void refreshInstallations()} onPointerDown={() => void refreshInstallations()} onChange={event => void chooseRuntime("python", event.target.value)}>
                {!config.python && <option value="" disabled>请选择 Python 程序</option>}
                {[...new Set([...pythons, config.python].filter(Boolean))].map(python => <option key={python} value={python}>{python}</option>)}
                <option value="__manual__">手动选择 Python…</option>
              </select></label>
              <p className="hint">模型运行、下载和授权验证由官方 Jasna 程序负责。</p>
            </details>
          </div>
        </details>
        <details className="jasna-settings-card" open>
          <summary className="jasna-card-head"><h3>图片处理</h3><span className="jasna-card-tag">SD 1.5 · 需支持者授权</span></summary>
          <div className="jasna-card-body jasna-param-grid">
            <label><span>采样步数</span><input type="number" min={1} max={100} value={options.steps} disabled={busy} onChange={event => setOptions({ ...options, steps: Math.max(1,Math.min(100,Math.trunc(Number(event.target.value)))) })} /></label>
            <label><span>去噪强度</span><input type="number" min={.05} max={.7} step={.05} value={options.strength} disabled={busy} onChange={event => setOptions({ ...options, strength: Math.max(.05,Math.min(.7,Number(event.target.value))) })} /></label>
            <label><span>随机种子<small>（图片／LTX）</small></span><input aria-label="随机种子（图片／LTX）" type="number" min={0} max={4294967295} value={options.seed} disabled={busy} onChange={event => setOptions({ ...options, seed: Math.max(0,Math.min(4294967295,Math.trunc(Number(event.target.value)))) })} /></label>
          </div>
        </details>
        <details className="jasna-settings-card" open>
          <summary className="jasna-card-head"><h3>视频处理</h3></summary>
          <div className="jasna-card-body">
            <label>修复模型<select aria-label="修复模型" value={options.model} disabled={busy} onChange={event => setOptions({ ...options, model: event.target.value as JasnaOptions["model"] })}>
              <option value="basicvsrpp">BasicVSR++ · 免费</option><option value="ltx">LTX · 支持者授权</option></select></label>
            <label>局部增强<select aria-label="局部增强" value={options.secondary} disabled={busy} onChange={event => setOptions({ ...options, secondary: event.target.value as JasnaOptions["secondary"] })}>
              <option value="none">关闭</option><option value="unet-4x">UNet 4x · 支持者授权</option><option value="rtx-super-res">RTX Super Resolution</option></select></label>
          </div>
        </details>
        <details className="jasna-settings-card" open>
          <summary className="jasna-card-head"><h3>输出位置</h3></summary>
          <div className="jasna-card-body">
            <label>结果目录<input value={config.outputDirectory} title={config.outputDirectory} disabled={busy} onChange={event => changeConfig({ outputDirectory: event.target.value })} /></label>
            <div className="jasna-buttons"><button type="button" className="unity-btn" disabled={busy} onClick={() => void browse("outputDirectory")}>选择目录</button>
              <button type="button" className="unity-btn" disabled={!config.outputDirectory} onClick={() => void openPath(config.outputDirectory).catch(error => showAppNotice(String(error), "error"))}>打开目录</button></div>
          </div>
        </details>
      </aside>
      <div className="jasna-workspace">
        {!items.length ? <p className="hint">添加图片或视频后运行。官方 Jasna 自动检测并修复遮挡区域。</p>
          : <table className="jasna-queue"><thead><tr><th>文件</th><th>类型</th><th>状态</th><th>耗时</th><th>结果</th></tr></thead>
            <tbody>{items.map(item => <tr key={item.id} data-selected={item.id === selected}>
              <td><button type="button" className="jasna-file" title={item.input} onClick={() => setSelected(item.id)}>{filename(item.input)}</button></td>
              <td>{isJasnaImage(item.input) ? "图片" : "视频"}</td><td>{states[item.state]}</td><td>{item.seconds === undefined ? "—" : item.seconds.toFixed(1)+" 秒"}</td>
              <td>{isJasnaImage(item.input) && <button type="button" className="unity-btn" onClick={() => void preview(item)}>对比</button>}
                {item.output && <button type="button" className="unity-btn" onClick={() => void openPath(item.output!).catch(error => showAppNotice(String(error), "error"))}>打开结果</button>}</td>
            </tr>)}</tbody></table>}
        {detail && <section className="jasna-detail" aria-label="处理详情">
          <strong>{filename(detail.input)}</strong><p className="hint">{detail.parameters || detail.input}</p>
          {detail.output && <p className="jasna-path">{detail.output}</p>}
          {detail.error && <p className="game-mosaic-error" role="alert">{detail.error}</p>}
          {detail.log && <details><summary>官方处理日志</summary><pre>{detail.log}</pre></details>}
        </section>}
      </div>
    </div>
    {viewer && <GameImageViewer title={viewer.name} views={viewer.views} initialIndex={viewer.views.length > 1 ? 1 : 0} onClose={() => setViewer(undefined)} />}
  </section>;
}
