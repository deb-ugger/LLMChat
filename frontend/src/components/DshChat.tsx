import { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import type { ChatModelConnection } from "../api";
import type { ChatModelOption } from "../chatModels";
import { llamaCppContextKey } from "../gameLlamaReview";
import { prepareLocalModelService } from "../localModelService";
import { showAppNotice } from "./AppNotice";
import { FeatureIcon } from "./FeatureIcon";
import { RichText } from "./RichText";

type Tool = { id: string; name: string; arguments: string; failed?: boolean; content?: string };
type Approval = { id: number; name: string; reason?: string };
type Turn = { id: string; prompt: string; tools: Tool[]; reply?: string; error?: string };
type Event = { type: "tool" } & Tool
  | { type: "result"; id: string; failed: boolean; content: string }
  | { type: "approval" } & Approval
  | { type: "session"; id: string }
  | { type: "finish"; text: string; failed: boolean; reason?: string };

const historyKey = "llmchat-dsh-chat-v1";
type Conversation = { sessionId?: string; turns: Turn[] };

function readConversation(): Conversation {
  try {
    const saved = JSON.parse(localStorage.getItem(historyKey) || "null");
    if (saved && Array.isArray(saved.turns)) return saved;
  } catch { /* A previous UI cache may be unreadable. */ }
  return { turns: [] };
}

export function DshChat({ active, models, selectedModel, resolveModel, onOpenModelSettings }: {
  active: boolean;
  models: ChatModelOption[];
  selectedModel: string;
  resolveModel: (id: string) => ChatModelConnection;
  onOpenModelSettings: () => void;
}) {
  const [conversation, setConversation] = useState(readConversation);
  const [modelOverride, setModel] = useState("");
  const [text, setText] = useState("");
  const [status, setStatus] = useState("");
  const [running, setRunning] = useState(false);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  const [answering, setAnswering] = useState(false);
  const job = useRef<{ id: string; controller: AbortController }>(null);
  const list = useRef<HTMLDivElement>(null);
  const options = models.filter(option => option.local && option.configured);
  const model = [modelOverride, selectedModel].find(id => options.some(option => option.id === id)) || options[0]?.id || "";

  useEffect(() => {
    try { localStorage.setItem(historyKey, JSON.stringify(conversation)); }
    catch (error) { showAppNotice(`无法保存 Agent 对话记录：${String(error)}`, "error"); }
  }, [conversation, running]);
  useEffect(() => {
    if (active && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [active, conversation.turns.length, running, approvals.length]);

  const send = async () => {
    const prompt = text.trim();
    if (job.current || !model || !prompt) return;
    const id = crypto.randomUUID();
    const controller = new AbortController();
    const { sessionId } = conversation;
    const connection = resolveModel(model);
    const update = (change: (turn: Turn) => Turn) => setConversation(previous => ({
      ...previous, turns: previous.turns.map(turn => turn.id === id ? change(turn) : turn),
    }));
    job.current = { id, controller };
    setRunning(true);
    setStatus("正在启动 dsh…");
    setConversation(previous => ({ ...previous, turns: [...previous.turns, { id, prompt, tools: [] }] }));
    setText("");
    const events = new Channel<Event>();
    events.onmessage = event => {
      if (controller.signal.aborted) return;
      switch (event.type) {
        case "session":
          setConversation(previous => ({ ...previous, sessionId: event.id }));
          setStatus("等待模型回复…");
          break;
        case "tool":
          update(turn => ({ ...turn, tools: [...turn.tools, event] }));
          break;
        case "result":
          update(turn => ({ ...turn, tools: turn.tools.map(tool => tool.id === event.id ? { ...tool, content: event.content, failed: event.failed } : tool) }));
          break;
        case "approval":
          setApprovals(previous => [...previous, event]);
          break;
        case "finish": {
          const reason = event.reason === "max-tokens" ? "模型已达到输出长度上限。" :
            event.reason === "blocked" ? "本轮被 dsh 或模型服务标记为中止。" : "Agent 请求失败。";
          update(turn => ({ ...turn, reply: !event.failed && event.text ? event.text : undefined,
            error: event.failed ? event.text || reason : event.text ? undefined : "本轮没有文字回复。" }));
          break;
        }
      }
    };
    try {
      await prepareLocalModelService(connection, message => setStatus(message || "正在启动 dsh…"), controller.signal);
      controller.signal.throwIfAborted();
      const usingLlama = options.find(option => option.id === model)?.provider === "llama.cpp";
      const savedContext = usingLlama ? Number(localStorage.getItem(llamaCppContextKey)) : NaN;
      const contextWindow = Number.isSafeInteger(savedContext) && savedContext > 0 ? savedContext : 8192;
      await invoke("dsh_run", { id, request: { ...connection, text: prompt, sessionId, contextWindow }, events });
    } catch (error) {
      if (!controller.signal.aborted) update(turn => ({ ...turn, error: String(error) }));
    } finally {
      if (controller.signal.aborted) update(turn => ({ ...turn, error: "已停止" }));
      job.current = null;
      setRunning(false);
      setStatus("");
      setApprovals([]);
    }
  };

  const stop = async () => {
    const activeJob = job.current;
    if (!activeJob) return;
    activeJob.controller.abort();
    try { await invoke("dsh_stop", { id: activeJob.id }); }
    catch (error) { showAppNotice(String(error), "error"); }
  };

  const answer = async (approval: Approval, allow: boolean) => {
    if (answering || !job.current) return;
    setAnswering(true);
    try {
      await invoke("dsh_approve", { id: job.current.id, decision: approval.id, allow });
      setApprovals(previous => previous.filter(item => item.id !== approval.id));
    } catch (error) { showAppNotice(String(error), "error"); }
    finally { setAnswering(false); }
  };

  return <div className="dsh-chat" hidden={!active}>
    <div className="message-list" ref={list} aria-label="Agent 消息记录">
      {!conversation.turns.length && <div className="chat-empty-heading"><h1>开始 Agent 对话</h1></div>}
      <div className="chat-thread">
        {conversation.turns.map(turn => <div key={turn.id} className="dsh-turn">
          <article className="chat-message is-user"><div className="bubble"><RichText content={turn.prompt} variant="user" /></div></article>
          {!!turn.tools.length && <div className="dsh-tools">
            {turn.tools.map(tool => <details key={tool.id}>
              <summary><code>{tool.name}</code><span>{tool.failed ? "失败" : tool.content !== undefined ? "已完成" : running && turn.id === job.current?.id ? "处理中" : "已结束"}</span></summary>
              <dl><dt>参数</dt><dd><pre>{tool.arguments}</pre></dd>
                {tool.content && <><dt>结果</dt><dd><pre>{tool.content}</pre></dd></>}
              </dl>
            </details>)}
          </div>}
          {turn.reply && <article className="chat-message"><div className="bubble"><RichText content={turn.reply} variant="ai" /></div></article>}
          {turn.error && <p className="dsh-error" role="status">{turn.error}</p>}
        </div>)}
        {approvals.map(approval => <section className="dsh-approval" aria-label="工具授权" key={approval.id}>
          <strong>允许 {approval.name} 执行一次？</strong>
          {approval.reason && <p>{approval.reason}</p>}
          <div><button type="button" className="chat-model" disabled={answering} onClick={() => void answer(approval, false)}>拒绝</button>
            <button type="button" className="chat-send" disabled={answering} onClick={() => void answer(approval, true)}>允许一次</button></div>
        </section>)}
        {running && !approvals.length && <div className="chat-thinking" role="status"><span aria-hidden="true" />{status}</div>}
      </div>
    </div>
    <div className="chat-compose-zone"><div className="chat-compose-content">
      <form className="chat-composer" onSubmit={event => { event.preventDefault(); void send(); }}>
        <textarea className="input-box" aria-label="Agent 消息" placeholder="输入任务或粘贴网页地址" value={text} rows={2}
          onChange={event => setText(event.target.value)} onKeyDown={event => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void send();
            }
          }} />
        <div className="chat-compose-actions">
          {options.length ? <select className="chat-model" aria-label="Agent 本地模型" value={model} disabled={running}
            onChange={event => setModel(event.target.value)}>{options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select>
            : <button type="button" className="chat-model" onClick={onOpenModelSettings}>配置本地对话模型</button>}
          <button type="button" className="chat-model" disabled={running || !conversation.turns.length}
            onClick={() => setConversation({ turns: [] })}>新建 Agent 对话</button>
          <span>Enter 发送 · Shift + Enter 换行</span>
          {running ? <button type="button" className="chat-send" onClick={() => void stop()}>停止</button>
            : <button type="submit" className="chat-send" disabled={!model || !text.trim()}><FeatureIcon feature="send" size={16} />发送</button>}
        </div>
      </form>
    </div></div>
  </div>;
}
