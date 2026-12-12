import { StatusBadge } from "./StatusBadge";
import { ConfirmDialog } from "./ConfirmDialog";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useId, useState } from "react";
import { loadLlamaCppModelOverrides, localLlamaCppUrl, startLlamaCppService, type LlamaCppSlots } from "../gameLlamaReview";
import { llamaRuntimeDetails, type LlamaServiceStatus, type WorkerState } from "../llamaRuntimeStatus";
const workerStates: Record<WorkerState, string> = {
  unloaded: "等待加载模型",
  loading: "正在加载模型",
  loaded: "",
  sleeping: "模型已休眠",
  unloading: "正在卸载模型",
};

export function LlamaCppServiceControl({ apiUrl, directory, contextSize, slots, active, disabled = false, notify }: {
  apiUrl: string; directory: string; contextSize: number; slots: LlamaCppSlots; active: boolean;
  disabled?: boolean;
  notify: (message: string, ok?: boolean) => void;
}) {
  const [status, setStatus] = useState<LlamaServiceStatus>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [showActions, setShowActions] = useState(false);
  const [idleSeconds, setIdleSeconds] = useState("");
  const [idleReady, setIdleReady] = useState(false);
  const idleInputId = useId();
  const port = () => Number(new URL(localLlamaCppUrl(apiUrl)).port || 80);
  useEffect(() => {
    if (!active || !isTauri()) return;
    let live = true, polling = false;
    setStatus(undefined);
    setProblem("");
    const check = async () => {
      if (polling || document.hidden) return;
      polling = true;
      try {
        const value = await invoke<LlamaServiceStatus>("llama_cpp_status", { port: port() });
        if (live) { setStatus(value); setProblem(""); }
      } catch (error) {
        if (live) { setStatus(undefined); setProblem(String(error)); }
      } finally { polling = false; }
    };
    void check();
    const timer = window.setInterval(() => void check(), 5000);
    document.addEventListener("visibilitychange", check);
    return () => {
      live = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [active, apiUrl]);

  async function change(action: "start" | "stop" | "restart") {
    const stop = action === "stop";
    setBusy(true);
    try {
      const args = { port: port() };
      if (stop) await invoke("llama_cpp_stop", args);
      else {
        if (!directory.trim()) throw new Error("请先选择模型目录并保存设置");
        await startLlamaCppService({ ...args, directory, contextSize, slots, restart: action === "restart" });
      }
      setStatus({ running: !stop, managed: !stop, config: stop ? null : { slots, contextPerSlot: contextSize },
        runtime: null, buildInfo: null, launches: [] });
      setProblem("");
      setShowActions(false);
      notify(stop ? "llama.cpp 服务已关闭" : action === "restart" ? "llama.cpp 服务已重启" : "llama.cpp 服务已开启");
    } catch (error) {
      setShowActions(false);
      notify(error instanceof Error ? error.message : String(error), false);
    } finally { setBusy(false); }
  }
  async function openActions() {
    setIdleReady(false);
    setIdleSeconds("");
    setShowActions(true);
    try {
      const seconds = await invoke<number>("llama_cpp_idle_exit", { port: port() });
      setIdleSeconds(String(seconds));
      setIdleReady(true);
    } catch (error) { notify(String(error), false); }
  }

  const seconds = Number(idleSeconds);
  const validIdle = idleReady && idleSeconds.trim() !== "" && Number.isInteger(seconds) && seconds >= 0 && seconds <= 86400;
  async function saveIdle() {
    if (!validIdle) return;
    setBusy(true);
    try {
      await invoke<number>("llama_cpp_idle_exit", { port: port(), seconds });
      setShowActions(false);
      notify("llama.cpp 模型退出时间已保存");
    } catch (error) { notify(String(error), false); }
    finally { setBusy(false); }
  }

  if (!isTauri()) return null;
  const label = busy ? "正在处理…" : !status ? problem ? "服务状态未知" : "正在检测服务"
    : status.running ? status.managed ? "服务已开启" : "外部服务已开启" : "服务未开启";
  const runtime = status?.runtime;
  const config = status?.config;
  const report = status?.running ? llamaRuntimeDetails(status, { slots, contextPerSlot: contextSize }, loadLlamaCppModelOverrides()) : null;
  const mismatch = !!report?.differences.length;
  const detail = status?.running && !busy ? [
    runtime && workerStates[runtime.state],
    report?.summary,
    mismatch && "配置有差异",
  ].filter(Boolean).join(" · ") : "";
  const actionLabel = status ? "管理 llama.cpp 服务" : label;
  return <>
    <StatusBadge as="button" className="ollama-service-status" dot tone={busy ? "info" : mismatch ? "warning" : status?.running ? "success" : status ? "warning" : "neutral"}
      disabled={disabled || busy || !status}
      aria-label={[actionLabel, detail].filter(Boolean).join(" · ")}
      data-tooltip={problem || [status?.running && !status.managed ? "可关闭本机随软件安装的 llama-server" : actionLabel,
        runtime?.model, config && `通用启动配置 ${config.slots} 槽 · 每槽 ${config.contextPerSlot ? config.contextPerSlot + " token" : "由模型决定"}`].filter(Boolean).join(" · ")}
      onClick={() => void openActions()}>
      <span className="ollama-service-state">{label}{detail && ` · ${detail}`}</span>
      {status && <span className="ollama-service-action">管理服务</span>}
    </StatusBadge>
    {showActions && <ConfirmDialog
      title="管理 llama.cpp 服务"
      description={status?.running ? "关闭或重启会中断正在使用 llama.cpp 的请求。" : undefined}
      className="confirm-dialog-details-plain"
      details={<div className="ollama-service-proxy">
        {report && <>
          {runtime?.model && <strong>{runtime.model}</strong>}
          <p>{report.summary}</p>
          {report.differences.map(message => <p key={message}>{message}</p>)}
        </>}
        <div className="llama-service-idle-controls">
          <label className="settings-engine-field" htmlFor={idleInputId}>模型休眠后退出等待（秒）</label>
          <input id={idleInputId} className="llama-service-idle-input" type="number" min={0} max={86400} step={1} value={idleSeconds}
            disabled={!idleReady || busy || disabled} onChange={event => setIdleSeconds(event.target.value)} />
          <button type="button" className="game-confirm-cancel" disabled={!validIdle || busy || disabled}
            onClick={() => void saveIdle()}>保存等待时间</button>
        </div>
        <p>填 0 表示仅休眠。启用后，模型休眠满设定时间即退出，下次请求时自动加载。</p>
      </div>}
      disabled={busy || disabled}
      confirmLabel={status?.running ? "重启服务" : "开启服务"} confirmDisabled={!directory.trim()}
      confirmTooltip={!directory.trim() ? "请先选择模型目录并保存设置" : undefined}
      onConfirm={() => void change(status?.running ? "restart" : "start")}
      extraActions={status?.running ? [{ label: "关闭服务", tone: "danger", onClick: () => void change("stop") }] : undefined}
      onCancel={() => setShowActions(false)} />}
  </>;
}
