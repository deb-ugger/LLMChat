import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { localLlamaCppUrl } from "../gameLlamaReview";
import { GameDialog } from "./GameActionConfirm";

type ServiceStatus = { running: boolean; managed: boolean };

export function LlamaCppServiceControl({ apiUrl, directory, contextSize, active, disabled = false, notify }: {
  apiUrl: string; directory: string; contextSize: number; active: boolean;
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
        await invoke("llama_cpp_start", { ...args, directory, contextSize, restart: action === "restart" });
      }
      setStatus({ running: !stop, managed: !stop });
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
  return <>
    <button type="button" className={`ollama-service-status ${status?.running ? "is-running" : "is-stopped"}`}
      disabled={disabled || busy || !status}
      data-tooltip={problem || (status?.running && !status.managed ? "可关闭本机随软件安装的 llama-server" :
        status?.running ? "管理 llama.cpp 服务" : "开启 llama.cpp 服务")}
      onClick={() => status?.running ? setShowActions(true) : void change("start")}>
      <span className="ollama-service-state">{label}</span>
      {status && <span className="ollama-service-action">{status.running ? "管理服务" : "点击开启服务"}</span>}
    </button>
    {showActions && <GameDialog title="管理 llama.cpp 服务" description="关闭或重启会中断正在使用 llama.cpp 的请求。重启使用已保存的目录和上下文设置。"
      onCancel={() => setShowActions(false)} disabled={busy || disabled}>
      <button type="button" className="game-confirm-cancel" disabled={busy || disabled} onClick={() => setShowActions(false)}>取消</button>
      <button type="button" className="game-confirm-accept" disabled={busy || disabled} onClick={() => void change("stop")}>关闭服务</button>
      <button type="button" className="game-confirm-primary" disabled={busy || disabled || !directory.trim()}
        data-tooltip={!directory.trim() ? "请先选择模型目录并保存设置" : undefined} onClick={() => void change("restart")}>重启服务</button>
    </GameDialog>}
  </>;
}
