import { useEffect, useId, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { ChatMessage, ChatModelConnection, ChatStatistics, Conversation } from "../api";
import type { ChatModelOption } from "../chatModels";
import { copyText } from "../clipboard";
import { showAppNotice } from "./AppNotice";
import { FeatureIcon } from "./FeatureIcon";
import { RichText } from "./RichText";
import { encodeVisionImage } from "../visionModel";
import { StatusBadge } from "./StatusBadge";
import { ChatConversationMetrics, type ChatMetric } from "./ChatConversationMetrics";
import { DshChat } from "./DshChat";

type Props = {
  conversation: Conversation | null;
  messages: ChatMessage[];
  hiddenCount: number;
  sending: boolean;
  sendingStatus?: string;
  active: boolean;
  model: string;
  models: ChatModelOption[];
  modelBusy: boolean;
  agent: boolean;
  onAgentChange: (agent: boolean) => void;
  onSelectModel: (id: string) => void;
  resolveModel: (id: string) => ChatModelConnection;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  onNewChat: () => void;
  onOpenModelSettings: () => void;
  onSend: (text: string, image?: string) => void;
  onLoadEarlier: () => Promise<void>;
};

export function ChatView({
  conversation,
  messages,
  hiddenCount,
  sending,
  sendingStatus,
  active,
  model,
  models,
  modelBusy,
  agent,
  onAgentChange,
  onSelectModel,
  resolveModel,
  sidebarOpen,
  onToggleSidebar,
  onNewChat,
  onOpenModelSettings,
  onSend,
  onLoadEarlier,
}: Props) {
  const [startingWorkbench, setStartingWorkbench] = useState(false);
  const openWorkbench = async () => {
    setStartingWorkbench(true);
    try { await invoke("dsh_open_workbench"); }
    catch (error) { showAppNotice(String(error), "error"); }
    finally { setStartingWorkbench(false); }
  };
  const listRef = useRef<HTMLDivElement>(null);
  const previousPosition = useRef({ id: conversation?.id, hiddenCount });
  const loadingEarlier = useRef(false);
  const loadEarlier = async () => {
    if (loadingEarlier.current) return;
    loadingEarlier.current = true;
    const list = listRef.current;
    const height = list?.scrollHeight ?? 0;
    const top = list?.scrollTop ?? 0;
    try { await onLoadEarlier(); }
    finally {
      requestAnimationFrame(() => {
        if (list === listRef.current && list) list.scrollTop = top + list.scrollHeight - height;
        loadingEarlier.current = false;
      });
    }
  };

  useEffect(() => {
    const previous = previousPosition.current;
    const list = listRef.current;
    if (list && (previous.id !== conversation?.id || hiddenCount >= previous.hiddenCount)) {
      list.scrollTop = list.scrollHeight;
    }
    previousPosition.current = { id: conversation?.id, hiddenCount };
  }, [messages.length, sending, conversation?.id, hiddenCount]);

  const empty = !conversation || conversation.messages.length === 0;
  const sidebarLabel = sidebarOpen ? "收起对话侧栏" : "展开对话侧栏";

  return (
    <section className={empty && !agent ? "chat-panel is-empty" : "chat-panel"} aria-label="对话工作区">
      <header className="chat-topbar" data-tauri-drag-region="deep">
        <button type="button" className="chat-icon-button" aria-label={sidebarLabel} aria-expanded={sidebarOpen}
          aria-controls={sidebarOpen ? "chat-conversations" : undefined} data-tooltip={sidebarLabel}
          onClick={onToggleSidebar}><FeatureIcon feature="chat-sidebar" /></button>
        {!agent && !sidebarOpen && <button type="button" className="chat-icon-button" aria-label="新建对话" data-tooltip="新建对话"
          onClick={onNewChat}><FeatureIcon feature="new-chat" /></button>}
        {isTauri() && <div className="dsh-chat-mode" role="group" aria-label="对话模式">
          <button type="button" aria-pressed={!agent} onClick={() => onAgentChange(false)}>对话</button>
          <button type="button" aria-pressed={agent} onClick={() => onAgentChange(true)}>Agent</button>
        </div>}
        {!agent && !empty && <h1 className="chat-title" data-tooltip={conversation.title}>{conversation.title}</h1>}
        {agent && <button type="button" className="chat-model dsh-workbench-button" disabled={startingWorkbench}
          onClick={() => void openWorkbench()}>{startingWorkbench ? "正在打开…" : "打开 dsh 工作区"}</button>}
      </header>
      <DshChat active={agent} models={models} selectedModel={model} resolveModel={resolveModel} onOpenModelSettings={onOpenModelSettings} />
      <div className="dsh-ordinary-chat" hidden={agent}>
      {!empty && (
        <div
          className="message-list"
          aria-label="消息记录"
          ref={listRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            if (el.scrollTop < 24 && hiddenCount > 0) {
              void loadEarlier();
            }
          }}
        >
          <div className="chat-thread">
            {hiddenCount > 0 && (
              <button type="button" className="load-earlier" onClick={() => void loadEarlier()}>加载更早的消息</button>
            )}
            {messages.map((message, index) => {
              const user = message.role === "user";
              const copyLabel = user ? "复制消息" : "复制回复";
              return <article key={`${conversation.id}-${hiddenCount + index}-${message.role}`}
                className={user ? "chat-message is-user" : "chat-message"} aria-label={user ? "你的消息" : "模型回复"}>
                <div className="bubble">
                  {!user && <div className="chat-assistant-heading">
                    <span><FeatureIcon feature="chat" size={16} /></span>助手
                  </div>}
                  {message.image && <img className="chat-message-image" src={message.image} alt="发送的图片" loading="lazy" />}
                  <RichText content={message.content} variant={user ? "user" : "ai"} />
                </div>
                <button type="button" className="chat-icon-button chat-copy" aria-label={copyLabel} data-tooltip={copyLabel}
                  onClick={() => void copyText(message.content).then(ok => showAppNotice(ok ? "已复制" : "复制失败", ok ? "success" : "error"))}>
                  <FeatureIcon feature="copy" size={15} />
                </button>
              </article>;
            })}
            {sending && <div className="chat-thinking" role="status"><span aria-hidden="true" />{sendingStatus || "正在等待模型回复"}</div>}
          </div>
        </div>
      )}

      {empty && <div className="chat-empty-heading"><h1>开始对话</h1></div>}
      <div className="chat-compose-zone">
        <ChatComposer conversationId={conversation?.id} sending={sending} onSend={onSend} active={active && !agent}
          model={model} models={models} modelBusy={modelBusy} onSelectModel={onSelectModel}
          onOpenModelSettings={onOpenModelSettings} statistics={conversation?.statistics} showStatistics={!empty} />
      </div>
      </div>
    </section>
  );
}
type ComposerProps = Pick<Props, "sending" | "onSend" | "active" | "model" | "models" | "modelBusy" | "onSelectModel" | "onOpenModelSettings"> & {
  conversationId?: string;
  statistics?: ChatStatistics;
  showStatistics: boolean;
};

function ChatComposer({ conversationId, sending, onSend, active, model, models, modelBusy, onSelectModel, onOpenModelSettings, statistics, showStatistics }: ComposerProps) {
  const [text, setText] = useState("");
  const [attachment, setAttachment] = useState<{ image: string; name: string }>();
  const [preparingImage, setPreparingImage] = useState(false);
  const imageInput = useRef<HTMLInputElement>(null);
  const imageRevision = useRef(0);
  useEffect(() => {
    setAttachment(undefined);
    setPreparingImage(false);
    return () => { imageRevision.current++; };
  }, [conversationId]);
  const [popup, setPopup] = useState<"models" | ChatMetric>();
  const [search, setSearch] = useState("");
  const [anchor, setAnchor] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pickerId = useId();
  const metricsId = useId();
  const selectedModel = models.find(option => option.id === model);
  const modelLabel = selectedModel?.label || "选择模型";
  const acceptsImages = selectedModel?.vision === true;
  const canSend = !sending && !modelBusy && !preparingImage && !!model &&
    (attachment ? acceptsImages : !!text.trim());
  const filtered = models.filter(option => `${option.id} ${option.label} ${option.provider}`
    .toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));

  useEffect(() => {
    if (!active || (popup !== "models" && !showStatistics)) setPopup(undefined);
  }, [active, popup, showStatistics]);
  useEffect(() => {
    if (popup === "models") searchInput.current?.focus({ preventScroll: true });
    if (!popup) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!root.current?.contains(target) || !target?.closest("[data-chat-popup], [data-chat-popup-trigger]"))
        setPopup(undefined);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setPopup(undefined);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [popup]);

  const toggle = (kind: "models" | ChatMetric, button: HTMLButtonElement) => {
    trigger.current = button;
    setAnchor(button.offsetLeft + button.offsetWidth / 2);
    if (kind === "models") setSearch("");
    setPopup(popup === kind ? undefined : kind);
  };
  const choose = (option: ChatModelOption) => {
    if (!option.configured || modelBusy) return;
    if (option.id !== model) onSelectModel(option.id);
    setPopup(undefined);
    trigger.current?.focus();
  };

  const attachImage = async (file?: File) => {
    if (!file || !acceptsImages || sending || modelBusy || preparingImage) return;
    const revision = ++imageRevision.current;
    setPreparingImage(true);
    try {
      const { image } = await encodeVisionImage(file, "image/jpeg");
      if (revision === imageRevision.current) setAttachment({ image, name: file.name || "粘贴的图片" });
    } catch {
      if (revision === imageRevision.current) showAppNotice("无法读取图片，请选择 JPEG、PNG 或 WebP 文件", "error");
    } finally {
      if (revision === imageRevision.current) setPreparingImage(false);
    }
  };

  const submit = () => {
    if (!canSend) return;
    onSend(text, attachment?.image);
    setText("");
    setAttachment(undefined);
  };

  return (
    <div className="chat-compose-content" ref={root}>
      <form className="chat-composer" onSubmit={event => { event.preventDefault(); submit(); }}>
        <input ref={imageInput} type="file" accept="image/jpeg,image/png,image/webp" aria-label="选择图片文件" hidden
          onChange={event => { void attachImage(event.currentTarget.files?.[0]); event.currentTarget.value = ""; }} />
        {attachment && <div className="chat-image-draft">
          <img src={attachment.image} alt="待发送图片" />
          <div><span>{attachment.name}</span>
            {!acceptsImages && <small role="status">请选择支持视觉的模型后发送图片</small>}
          </div>
          <button type="button" className="chat-icon-button" aria-label="移除待发送图片" disabled={sending || preparingImage}
            onClick={() => setAttachment(undefined)}>×</button>
        </div>}
        {preparingImage && <div className="chat-image-preparing" role="status">正在准备图片…</div>}
        <textarea
          className="input-box"
          aria-label="消息"
          placeholder="输入消息"
          value={text}
          readOnly={sending}
          onChange={(e) => setText(e.target.value)}
          onPaste={event => {
            const image = [...event.clipboardData.files].find(file => file.type.startsWith("image/"));
            if (!image || !acceptsImages) return;
            event.preventDefault();
            void attachImage(image);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          rows={2}
        />
        <div className="chat-compose-actions">
          <button type="button" className="chat-model" data-chat-popup-trigger aria-label={`切换模型 · ${modelLabel}`}
            aria-expanded={popup === "models"} aria-controls={popup === "models" ? pickerId : undefined}
            disabled={modelBusy} onClick={event => toggle("models", event.currentTarget)}>
            <FeatureIcon feature="settings" size={15} /><span>{modelLabel}</span><i className="chat-model-chevron" />
          </button>
          <button type="button" className="chat-icon-button chat-attach-image" aria-label="添加图片"
            data-tooltip={acceptsImages ? "添加图片" : "选择支持视觉的模型后可添加图片"}
            disabled={!acceptsImages || sending || modelBusy || preparingImage} onClick={() => imageInput.current?.click()}>
            <FeatureIcon feature="image" size={16} />
          </button>
          <span>Enter 发送 · Shift + Enter 换行</span>
          <button type="submit" className="chat-send" aria-label="发送消息" disabled={!canSend}>
            <FeatureIcon feature="send" size={16} />发送
          </button>
        </div>
      </form>
      {popup === "models" && <section className="chat-model-picker" id={pickerId} aria-label="本对话模型" data-chat-popup>
        <header><h2>本对话模型</h2><span>下一条消息生效</span></header>
        <label className="chat-search">
          <FeatureIcon feature="search" size={16} />
          <input type="search" ref={searchInput} value={search} placeholder="搜索模型" aria-label="搜索模型"
            onChange={event => setSearch(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                const first = filtered.find(option => option.configured);
                if (first) choose(first);
              }
            }} />
        </label>
        <div className="chat-model-picker-list">
          {[false, true].map(local => {
            const options = filtered.filter(option => option.local === local);
            if (!options.length) return null;
            return <section key={String(local)} aria-label={local ? "本地模型" : "在线模型"}>
              <h3>{local ? "本地模型" : "在线模型"}</h3>
              {options.map(option => <button type="button" className="chat-model-option" key={option.id}
                disabled={!option.configured} aria-pressed={model === option.id} onClick={() => choose(option)}>
                <span>
                  {option.provider === "llama.cpp" ? <span className="chat-model-option-label">
                    <span>{option.label}</span><StatusBadge tone="info">llama.cpp</StatusBadge>
                  </span> : option.label}
                  {!option.configured ? <small>未配置</small> : option.provider !== "llama.cpp" && <small>{option.provider}</small>}
                  {option.vision && <small className="chat-model-vision">支持图片输入</small>}
                </span>
                {model === option.id && <span aria-hidden="true">✓</span>}
              </button>)}
            </section>;
          })}
          {!filtered.length && <p className="chat-model-empty">没有可选的模型。</p>}
        </div>
        <footer><button type="button" className="chat-manage-models" onClick={() => { setPopup(undefined); onOpenModelSettings(); }}>
          <FeatureIcon feature="settings" size={15} />管理可选模型
        </button></footer>
      </section>}
      {showStatistics && <ChatConversationMetrics stats={statistics} model={model} detailsId={metricsId} anchor={anchor}
        expanded={popup === "models" ? undefined : popup} onToggle={toggle} />}
    </div>
  );
}
