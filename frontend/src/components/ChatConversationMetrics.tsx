import type { CSSProperties } from "react";
import type { ChatStatistics } from "../api";
import { FeatureIcon } from "./FeatureIcon";

const whole = new Intl.NumberFormat("zh-CN");
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const decimal = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
const unknown = "—";
export type ChatMetric = "session" | "tokens" | "context";

const duration = (ms: number) => {
  const seconds = Math.round(ms / 1000);
  if (ms < 60_000) return `${decimal.format(ms / 1000)} 秒`;
  return `${whole.format(Math.floor(seconds / 60))} 分 ${seconds % 60} 秒`;
};
const count = (n: number) => `${whole.format(n)} tok`;
const rate = (tokens?: number, ms?: number) =>
  tokens !== undefined && ms && ms > 0 ? `${decimal.format(tokens * 1000 / ms)} tok/s` : undefined;

export function conversationMetrics(stats: ChatStatistics | undefined, model: string) {
  const context = stats?.context?.model === model ? stats.context : undefined;
  const ratio = context?.limit ? context.used / context.limit : undefined;
  const percent = ratio === undefined ? undefined : decimal.format(ratio * 100) + "%";
  const cachePercent = stats?.cacheReadTokens !== undefined && stats.cacheInputTokens
    ? decimal.format(100 * stats.cacheReadTokens / stats.cacheInputTokens) + "%" : undefined;
  const speed = rate(stats?.generationTokens, stats?.generationMs);
  const average = rate(stats?.requestOutputTokens, stats?.outputRequestMs);
  const turns = stats?.turns ?? 0;
  const steps = stats?.steps;
  const session = `${whole.format(turns)} 轮${steps === undefined ? "" : ` ${whole.format(steps)} 步`}`;
  return { context, ratio, percent, cachePercent, speed, average, steps, session };
}

type Props = {
  stats: ChatStatistics | undefined;
  model: string;
  expanded: ChatMetric | undefined;
  anchor: number;
  detailsId: string;
  onToggle: (kind: ChatMetric, button: HTMLButtonElement) => void;
};

export function ChatConversationMetrics({ stats, model, expanded, anchor, detailsId, onToggle }: Props) {
  const { context, ratio, percent, cachePercent, speed, average, steps, session } = conversationMetrics(stats, model);
  const total = stats?.totalTokens;
  const summaries: { id: ChatMetric; title: string; icon?: string; value: string; trailing?: string }[] = [
    { id: "session", title: "会话统计", icon: "benchmark", value: session,
      trailing: speed || (average && `请求平均 ${average}`) || unknown + " tok/s" },
    { id: "tokens", title: "Token 用量", icon: "stats", value: total === undefined ? unknown + " tok" : `${compact.format(total)} tok`,
      trailing: "缓存命中 " + (cachePercent || unknown) },
    { id: "context", title: "上下文占用", value: percent || unknown },
  ];
  const detail = summaries.find(item => item.id === expanded);
  const rows: [string, string][] = [];
  if (expanded === "session") {
    if (stats?.modelTimeMs !== undefined) rows.push(["模型用时", duration(stats.modelTimeMs)]);
    if (speed) rows.push(["输出速度（TPS）", speed]);
    if (average) rows.push(["请求平均", average]);
  } else if (expanded === "tokens") {
    if (cachePercent) rows.push(["缓存命中", cachePercent]);
    if (stats?.cacheReadTokens !== undefined && stats.cacheInputTokens !== undefined) {
      rows.push(["未缓存输入", count(stats.cacheInputTokens - stats.cacheReadTokens)]);
      rows.push(["缓存读取", count(stats.cacheReadTokens)]);
    }
    if (stats?.outputTokens !== undefined) rows.push(["输出", count(stats.outputTokens)]);
  } else if (expanded === "context" && context) {
    if (context.inputTokens !== undefined) rows.push(["最近一次输入", count(context.inputTokens)]);
    if (context.outputTokens !== undefined) rows.push(["最近一次输出", count(context.outputTokens)]);
  }
  const heading = expanded === "session" ? session : expanded === "tokens" && total !== undefined ? count(total)
    : context && expanded === "context" ? context.limit
      ? `${whole.format(context.used)} / ${whole.format(context.limit)} tok` : count(context.used) : unknown;
  return <div className="chat-conversation-metrics" role="group" aria-label="当前会话统计">
    <div className="chat-metric-actions">
      {summaries.map(item => <button type="button" className="chat-metric-button" key={item.id}
        data-chat-popup-trigger aria-label={`${item.title} · ${item.value}${item.trailing ? " · " + item.trailing : ""}`}
        aria-expanded={expanded === item.id} aria-controls={expanded === item.id ? detailsId : undefined}
        onClick={event => onToggle(item.id, event.currentTarget)}>
        {item.icon ? <FeatureIcon feature={item.icon} size={15} /> : <i aria-hidden="true" className="chat-context-ring"
          style={{ "--context-percent": `${Math.min(1, ratio ?? 0) * 100}%` } as CSSProperties} />}
        <span>{item.value}</span>{item.trailing && <><i className="chat-metric-dot" aria-hidden="true" /><span>{item.trailing}</span></>}
      </button>)}
    </div>
    {detail && <section className="chat-metric-popover" id={detailsId} aria-label={detail.title} data-chat-popup
      style={{ "--chat-metric-anchor": `${anchor}px` } as CSSProperties}>
      <header><h3>{detail.icon && <FeatureIcon feature={detail.icon} size={16} />}{detail.title}</h3><b>{heading}</b></header>
      {expanded === "context" && ratio !== undefined && <div className="chat-context-track" role="progressbar"
        aria-label="上下文占用" aria-valuenow={Math.min(100, ratio * 100)}>
        <i style={{ width: `${Math.min(1, ratio) * 100}%` }} />
      </div>}
      {rows.length > 0 ? <dl>{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        : <p className="chat-metric-note">当前会话暂无这项统计。</p>}
      {expanded === "tokens" && stats?.usageSteps !== undefined && steps !== undefined && stats.usageSteps < steps &&
        <p className="chat-metric-note">已收到 {stats.usageSteps} / {steps} 次请求的 Token 用量。</p>}
      {expanded === "session" && steps !== undefined && stats && stats.turns > steps &&
        <p className="chat-metric-note">步数按已记录的模型请求计。</p>}
      {expanded === "context" && context && !context.limit && <p className="chat-metric-note">当前模型接口未提供上下文上限。</p>}
    </section>}
  </div>;
}
