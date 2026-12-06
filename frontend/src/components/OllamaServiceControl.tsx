import { StatusBadge } from "./StatusBadge";
import { ConfirmDialog } from "./ConfirmDialog";
import { maximumModelConcurrency } from "../gameModelPerformance";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export function OllamaServiceControl({ apiUrl, directory, notify, active=true }: { apiUrl: string; directory: string; notify: (text: string, ok?: boolean) => void; active?:boolean }) {
  const [running, setRunning] = useState<boolean | null>(null), [statusError, setStatusError] = useState("");
  const [mode, setMode] = useState<"start" | "stop" | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [proxyEnabled, setProxyEnabled] = useState(false), [proxyUrl, setProxyUrl] = useState("");
  const [idleSeconds, setIdleSeconds] = useState(""), [idleReady, setIdleReady] = useState(false);
  const seconds = Number(idleSeconds);
  const validIdle = idleReady && idleSeconds.trim() !== "" && Number.isInteger(seconds) && seconds >= 0 && seconds <= 86400;
  const endpoint = () => { const url = new URL(apiUrl); return { host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port || (url.protocol === "https:" ? 443 : 80)) }; };
  useEffect(() => {
    if(!active)return;
    let alive = true, checking = false;
    setRunning(null); setStatusError("");
    const check = async () => {
      if (checking || document.hidden) return; checking = true;
      try { const result = await invoke<boolean>("ollama_service_status", endpoint()); if (alive) { setRunning(result); setStatusError(""); } }
      catch (error) { if (alive) { setRunning(null); setStatusError(String(error)); } }
      finally { checking = false; }
    };
    void check(); const timer = window.setInterval(() => void check(), 5000);
    document.addEventListener("visibilitychange", check);
    return () => { alive = false; window.clearInterval(timer); document.removeEventListener("visibilitychange", check); };
  }, [apiUrl,active]);
  const open = () => {
    setError(""); setProxyEnabled(localStorage.getItem("llmchat-ollama-proxy-enabled") === "true");
    setProxyUrl(localStorage.getItem("llmchat-ollama-proxy-url") || "http://127.0.0.1:7890");
    setIdleReady(false); setIdleSeconds("");
    setMode(running ? "stop" : "start");
    void Promise.resolve().then(() => invoke<number>("ollama_idle_exit", endpoint())).then(value => {
      setIdleSeconds(String(value)); setIdleReady(true);
    }).catch(error => setError(String(error)));
  };
  const execute = async (action: "start"|"stop"|"restart") => {
    setBusy(true); setError("");
    try {
      if (action !== "stop") {
        if (!validIdle) throw new Error("等待时间应为 0–86400 秒");
        if (proxyEnabled) { const url = new URL(proxyUrl.trim()); if (!["http:", "https:"].includes(url.protocol)) throw new Error("代理地址需为 HTTP 或 HTTPS 地址"); }
        if(action === "restart")await invoke("ollama_service_stop",endpoint());
        await invoke("ollama_service_start", { ...endpoint(), parallel: maximumModelConcurrency(), models: directory.trim(),
          proxyEnabled, proxyUrl: proxyUrl.trim(), idleExitSeconds: seconds });
        localStorage.setItem("llmchat-ollama-proxy-enabled", String(proxyEnabled)); localStorage.setItem("llmchat-ollama-proxy-url", proxyUrl.trim());
        setRunning(true); notify(action === "restart" ? "Ollama 服务已重启，设置已应用" : "Ollama 服务已开启，设置已保存");
      } else { await invoke("ollama_service_stop", endpoint()); setRunning(false); notify("Ollama 服务已关闭"); }
      setStatusError(""); setMode(null);
    } catch (error) { setError(String(error instanceof Error ? error.message : error)); }
    finally { setBusy(false); }
  };
  return <>
    <StatusBadge as="button" className="ollama-service-status" dot tone={busy ? "info" : running === null ? "neutral" : running ? "success" : "warning"} disabled={busy}
      data-tooltip={statusError || "管理 Ollama 服务"} onClick={open} aria-label={running === null ? statusError || "正在检测 Ollama 服务" : "管理 Ollama 服务"}>
      <span className="ollama-service-state">{running === null ? statusError ? "服务状态未知" : "正在检测服务" : running ? "服务已开启" : "服务未开启"}</span>
      {running !== null && <span className="ollama-service-action">管理服务</span>}
    </StatusBadge>
    {mode && <ConfirmDialog
      title="管理 Ollama 服务"
      description={mode === "start" ? "在后台启动本机 Ollama。已运行的服务会直接复用。" : "关闭后，正在使用此服务的翻译、识别和终端请求都会中断。"}
      className="confirm-dialog-details-plain" disabled={busy}
      details={<>
        <div className="ollama-service-proxy">
          <label><input type="checkbox" checked={proxyEnabled} disabled={busy} onChange={event => setProxyEnabled(event.target.checked)} />启用代理</label>
          <label className="settings-engine-field">代理地址（HTTP / HTTPS）<input value={proxyUrl} disabled={busy} onChange={event => setProxyUrl(event.target.value)} placeholder="http://127.0.0.1:7890" /></label>
          <label className="settings-engine-field">模型空闲后退出等待（秒）
            <input type="number" min={0} max={86400} step={1} value={idleSeconds} disabled={!idleReady || busy}
              onChange={event => setIdleSeconds(event.target.value)} />
          </label>
          <p>填 0 表示任务完成后立即退出模型进程。下次请求会自动加载模型。修改设置需重启服务。</p>
        </div>
        {error && <p className="ollama-service-error" role="alert">{error}</p>}
      </>}
      confirmLabel={busy ? "正在处理…" : mode === "start" ? "开启服务" : "保存并重启"}
      confirmDisabled={!validIdle}
      onConfirm={() => void execute(mode === "start" ? "start" : "restart")}
      extraActions={mode === "stop" ? [{ label: "关闭服务", tone: "danger", onClick: () => void execute("stop") }] : undefined}
      onCancel={() => setMode(null)} />}
  </>;
}
