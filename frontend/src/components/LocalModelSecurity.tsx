import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

const checks = [
  ["gguf", "GGUF 聊天模板", "拦截模板中的可疑命令和强制工具调用。"],
  ["ollama", "Ollama 系统指令", "检查本地清单中的提示词、模板和预置消息。"],
  ["integrity", "文件完整性", "后台记录 SHA-256，校验有清单摘要的 Ollama 文件。"],
  ["confirmCommands", "高风险命令确认", "下载执行、修改启动项等操作即使在完全权限下也要确认。"],
  ["audit", "安全日志", "记录工具名称、审批结果和模型拦截事件，不保存命令正文。"],
  ["offline", "限制推理服务联网", "禁止对话模型请求重定向。托管服务重启后，llama.cpp 使用离线模式，Ollama 禁用云功能。"],
] as const;
type Settings = Record<typeof checks[number][0], boolean>;

export function LocalModelSecurity({ notify }: { notify: (text: string, success: boolean) => void }) {
  const [settings, setSettings] = useState<Settings>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let mounted = true;
    invoke<Settings>("model_security_settings").then(value => {
      if (mounted) setSettings(value);
    }).catch(e => { if (mounted) setError(String(e)); });
    return () => { mounted = false; };
  }, []);
  async function save(next: Settings) {
    setSaving(true);
    try {
      setSettings(await invoke<Settings>("model_security_settings", { settings: next }));
    } catch (e) { notify("安全设置保存失败 · " + String(e), false); }
    finally { setSaving(false); }
  }
  const count = checks.filter(([key]) => settings?.[key]).length;
  return <details style={{ marginBottom: 12 }}>
    <summary style={{ cursor: "pointer", paddingBlock: 8 }}>
      <strong>安全检查</strong>
      <span className="settings-engine-card-hint" style={{ marginLeft: 10 }}>
        {error || (settings ? (count === checks.length ? "全部启用" : "已启用 " + count + " / " + checks.length) : "正在读取…")}
      </span>
    </summary>
    {settings && <>
      <p className="settings-engine-card-hint">首次检查后缓存结果，模型文件或检查规则变化时重新检查。勾选后自动保存。</p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 320px), 1fr))", gap: 14 }}>
        {checks.map(([key, title, hint]) => <label key={key} style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
          <input type="checkbox" disabled={saving} checked={settings[key]}
            onChange={event => void save({ ...settings, [key]: event.currentTarget.checked })} />
          <span>{title}<span className="settings-engine-card-hint" style={{ display: "block" }}>{hint}</span></span>
        </label>)}
      </div>
    </>}
  </details>;
}
