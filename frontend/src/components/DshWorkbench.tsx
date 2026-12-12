import { invoke, isTauri } from "@tauri-apps/api/core";
import { registerAppCommands } from "../appCommands";
import { chatCommands } from "../taskCommands";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ChatModelConnection } from "../api";
import type { ChatModelOption } from "../chatModels";
import { llamaCppContextKey, loadLlamaCppModelOverrides } from "../gameLlamaReview";
import { measuredLlamaContext, type LlamaServiceStatus } from "../llamaRuntimeStatus";
import { localModelStartup } from "../localModelService";
import { labelForModelId } from "../modelPresets";
import { onThemeChange } from "../theme";
import { resolveOllamaContext } from "../ollamaContext";

type Bounds = { x: number; y: number; width: number; height: number };
type LocalModel = ChatModelConnection & { label: string; source: string; contextWindow: number; vision: boolean; startup?: ReturnType<typeof localModelStartup> };
let preparation = Promise.resolve();

function workbenchPalette() {
  const styles = getComputedStyle(document.documentElement);
  const tokens = ["bg-app", "bg-panel", "bg-muted", "bg-hover", "text", "text-muted", "border", "border-strong",
    "accent", "accent-soft", "action-primary-bg", "action-primary-fg", "action-primary-hover",
    "action-disabled-fg", "action-neutral-border", "danger", "warning", "success"];
  return { dark: document.documentElement.dataset.theme === "ink", colors: Object.fromEntries(tokens.map(token =>
    [token, styles.getPropertyValue("--" + token).trim()])) };
}

function prepare(models: LocalModel[], current: () => boolean) {
  const operation = preparation.catch(() => {}).then(async () => {
    if (!current()) return;
    // All llamaCpp startups use the configured loopback port. Never load a worker to inspect it.
    const service = models.find(item => item.startup?.kind === "llamaCpp")?.startup;
    if (service?.kind === "llamaCpp") {
      const status = await invoke<LlamaServiceStatus>("llama_cpp_status", { port: service.port }).catch(() => undefined);
      if (!current()) return;
      for (const model of models) {
        if (model.startup?.kind !== "llamaCpp" || model.startup.port !== service.port) continue;
        model.contextWindow = measuredLlamaContext(status, model.model) ?? model.contextWindow;
      }
    }
    await invoke<void>("dsh_prepare_workbench", { models });
  });
  preparation = operation;
  return operation;
}

function localModels(options: readonly ChatModelOption[], selected: string, resolve: (id: string) => ChatModelConnection) {
  const overrides = loadLlamaCppModelOverrides();
  return options.flatMap(option => {
    if (!option.configured || !option.local) return [];
    const model = resolve(option.id);
    try {
      const url = new URL(model.apiUrl);
      if (!["http:", "https:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
          url.username || url.password || url.search || url.hash) return [];
    } catch { return []; }
    const saved = option.provider === "llama.cpp"
      ? overrides[option.id]?.contextPerSlot ?? Number(localStorage.getItem(llamaCppContextKey))
      : resolveOllamaContext(option.id);
    const label = labelForModelId(option.label || option.id)
      .replace(/[-_.]GGUF(?=$|[:.-])/i, "")
      .replace(/[:-](I?Q[1-8][A-Z0-9_]*(?:[-_]?[A-Z0-9]+)?)$/i, " · $1");
    const source = ["Ollama", "llama.cpp"].includes(option.provider) ? option.provider : "本地服务";
    return [{ ...model, label, source, vision: option.vision === true, startup: localModelStartup(model), contextWindow: Number.isInteger(saved) && saved >= 1024 ? saved : 8192 }];
  }).sort((a, b) => Number(b.model === selected) - Number(a.model === selected) || a.model.localeCompare(b.model));
}

export function DshWorkbench({ active, visible, models, selectedModel, resolveModel }: {
  active: boolean;
  visible: boolean;
  models: readonly ChatModelOption[];
  selectedModel: string;
  resolveModel: (id: string) => ChatModelConnection;
}) {
  const anchor = useRef<HTMLElement>(null);
  const layoutQueue = useRef(Promise.resolve());
  const [readyFor, setReadyFor] = useState("");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [palette, setPalette] = useState(workbenchPalette);
  useEffect(() => onThemeChange(() => setPalette(workbenchPalette())), []);
  const signature = active ? JSON.stringify(localModels(models, selectedModel, resolveModel)) : "";
  const ready = active && readyFor === signature;
  useLayoutEffect(() => {
    if (!ready) return;
    const ids = (JSON.parse(signature) as LocalModel[]).map(item => item.model);
    return registerAppCommands("chat", chatCommands(
      request => invoke("dsh_session_command", { request, rpcId: crypto.randomUUID() }), ids));
  }, [ready, signature]);

  useEffect(() => {
    if (!active || !isTauri()) return;
    let current = true;
    setError("");
    const local = JSON.parse(signature) as LocalModel[];
    void prepare(local, () => current).then(
      () => { if (current) setReadyFor(signature); },
      error => { if (current) setError(String(error)); },
    );
    return () => { current = false; };
  }, [active, signature, retry]);

  useLayoutEffect(() => {
    if (!ready || !visible || !isTauri() || !anchor.current) return;
    let current = true;
    let frame = 0;
    const sync = (bounds: Bounds | null) => {
      layoutQueue.current = layoutQueue.current.catch(() => {}).then(() => {
        if (bounds && !current) return;
        return invoke<void>("dsh_layout_workbench", { bounds, theme: bounds ? palette : undefined });
      });
      void layoutQueue.current.catch(error => { if (current) setError(String(error)); });
    };
    const resize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const rect = anchor.current?.getBoundingClientRect();
        if (rect && rect.width > 1 && rect.height > 1) {
          sync({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
        } else sync(null);
      });
    };
    const observer = new ResizeObserver(resize);
    observer.observe(anchor.current);
    window.addEventListener("resize", resize);
    resize();
    return () => {
      current = false;
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", resize);
      sync(null);
    };
  }, [ready, visible, retry, palette]);

  return <section ref={anchor} className="dsh-workbench" aria-label="DSH 工作区">
    {error ? <div className="dsh-workbench-status" role="status">
      <span>{error}</span>
      <button className="chat-model" type="button" onClick={() => {
        setReadyFor("");
        setError("");
        setRetry(value => value + 1);
      }}>重试</button>
    </div> : !ready && <div className="dsh-workbench-status" role="status">{isTauri() ? "正在启动 DSH 本地工作区…" : "请在 LLMChat 桌面版使用 DSH 工作区。"}</div>}
  </section>;
}
