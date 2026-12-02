import { StatusBadge } from "./StatusBadge";
import { ConfirmDialog } from "./ConfirmDialog";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { localLlamaCppUrl, type LlamaCppSlots } from "../gameLlamaReview";

type WorkerState = "loaded" | "unloaded" | "loading" | "sleeping" | "unloading";
type ServiceStatus = {
  running: boolean;
  managed: boolean;
  config: { slots: LlamaCppSlots; contextPerSlot: number } | null;
  runtime: { model: string | null; state: WorkerState; slots: number | null; contextPerSlot: number | null } | null;
};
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
  const [status, setStatus] = useState<ServiceStatus>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [showActions, setShowActions] = useState(false);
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
        const value = await invoke<ServiceStatus>("llama_cpp_status", { port: port() });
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
        await invoke("llama_cpp_start", { ...args, directory, contextSize, slots, restart: action === "restart" });
      }
      setStatus({ running: !stop, managed: !stop, config: stop ? null : { slots, contextPerSlot: contextSize }, runtime: null });
      setProblem("");
      setShowActions(false);
      notify(stop ? "llama.cpp 服务已关闭" : action === "restart" ? "llama.cpp 服务已重启" : "llama.cpp 服务已开启");
    } catch (error) {
      setShowActions(false);
      notify(error instanceof Error ? error.message : String(error), false);
    } finally { setBusy(false); }
  }
  if (!isTauri()) return null;
  const label = busy ? "正在处理…" : !status ? problem ? "服务状态未知" : "正在检测服务"
    : status.running ? status.managed ? "服务已开启" : "外部服务已开启" : "服务未开启";
  const runtime = status?.runtime;
  const config = status?.config;
  const detail = status?.running && !busy ? [
    runtime && workerStates[runtime.state],
    runtime?.slots ? `${runtime.slots} 槽` : config && `配置 ${config.slots} 槽`,
    runtime?.contextPerSlot && `每槽 ${runtime.contextPerSlot.toLocaleString()} token`,
  ].filter(Boolean).join(" · ") : "";
  const actionLabel = status?.running ? "管理 llama.cpp 服务" : status ? "开启 llama.cpp 服务" : label;
  return <>
    <StatusBadge as="button" className="ollama-service-status" dot tone={busy ? "info" : status?.running ? "success" : status ? "warning" : "neutral"}
      disabled={disabled || busy || !status}
      aria-label={[actionLabel, detail].filter(Boolean).join(" · ")}
      data-tooltip={problem || [status?.running && !status.managed ? "可关闭本机随软件安装的 llama-server" : actionLabel,
        runtime?.model, config && `启动配置 ${config.slots} 槽 · 每槽 ${config.contextPerSlot ? config.contextPerSlot + " token" : "由模型决定"}`].filter(Boolean).join(" · ")}
      onClick={() => status?.running ? setShowActions(true) : void change("start")}>
      <span className="ollama-service-state">{label}{detail && ` · ${detail}`}</span>
      {status && <span className="ollama-service-action">{status.running ? "管理服务" : "点击开启服务"}</span>}
    </StatusBadge>
    {showActions && <ConfirmDialog
      title="管理 llama.cpp 服务"
      description="关闭或重启会中断正在使用 llama.cpp 的请求。重启使用已保存的模型目录、槽数和每槽上下文。"
      disabled={busy || disabled}
      confirmLabel="重启服务" confirmDisabled={!directory.trim()}
      confirmTooltip={!directory.trim() ? "请先选择模型目录并保存设置" : undefined}
      onConfirm={() => void change("restart")}
      extraActions={[{ label: "关闭服务", tone: "danger", onClick: () => void change("stop") }]}
      onCancel={() => setShowActions(false)} />}
  </>;
}
