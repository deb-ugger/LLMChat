
import { useState } from "react";
import { GamePageNumber } from "./GamePageNumber";
import { GameFailureGroup, GameFailurePanel, GameFailureTable } from "./GameFailureList";
import { GameDialog } from "./GameActionConfirm";
import type { UnityImage } from "../unityOffline";
import type { ImageIndexIssue } from "../gameImageGroupChanges";
import { imageSemanticReviewPending } from "../gameImageSemanticReview";
import { gameImageUsesRedrawOnly, isImportedGameImageResult } from "../gameImageSelection";
import { imageManuallyExcluded, IMAGE_PRESENCE_CONFLICT, IMAGE_PRESENCE_REVIEW_HINT } from "../gameImageScreening";

export type BatchRow = { id: string; label: string; detail: string; group?: string } & (
  { kind: "text" } | { kind: "resource"; paths: string[]; text?: { source: string; translation: string } }
);
export function gameImageBatchErrors(images: UnityImage[], includeExcluded = false) {
  const errors: ImageIndexIssue[] = [];
  for (const image of images) {
    const screening = image.screening;
    if (gameImageUsesRedrawOnly(image)) {
      if (screening?.redrawError) errors.push({ id: image.id, detail: screening.redrawError });
      continue;
    }
    if (isImportedGameImageResult(image) && !screening?.redrawError) continue;
    const pending = image.regions.some(region => region.selected && region.error === imageSemanticReviewPending);
    const regionErrors = image.regions.flatMap((region, index) => region.selected && region.error && region.error !== imageSemanticReviewPending
      ? [`区域 ${index + 1}：${region.error}`] : []);
    const aggregate = /^\d+ 个文字区域翻译失败/.test(image.error);
    const imageError = aggregate && (pending || regionErrors.length) ? "" : image.error;
    const error = screening?.redrawError || imageError ||
      (screening?.refineFailed || screening?.state === "failed" ? screening.reason : undefined) || regionErrors.join("\n");
    if (error && (includeExcluded || !imageManuallyExcluded(image))) {
      const conflict = error.indexOf(IMAGE_PRESENCE_CONFLICT);
      const detail = conflict < 0 ? error : error.slice(0, conflict + IMAGE_PRESENCE_CONFLICT.length) + "。" + IMAGE_PRESENCE_REVIEW_HINT;
      errors.push({ id: image.id, detail });
    }
  }
  return errors;
}

const pageSize = 30;
const imagePresenceConflictGroup = "复筛判断矛盾";
const termFailure = /^确定译名「([^\r\n]+?)」失败[：:]\s*([\s\S]*)$/u;
const termConflict = /^术语「([^\r\n]+?)」有多个译名[，。:：]\s*([\s\S]*)$/u;
const sceneFailure = /^(\d+) 处场景译文失败[：:]\s*([\s\S]*)$/u;
export const pendingGameScenes = /^(\d+) 处场景尚未翻译$/u;
const controlRetryFailure = /重译未保留(?:原文)?(?:参数或)?控制符(?:标记)?/u;
const semanticUncertain = /^译文语义待确认(?:[：:]\s*|$)/u;

export function batchFailureType(detail: string) {
  if (semanticUncertain.test(detail.trimStart())) return "译文语义待确认";
  if (detail.includes(IMAGE_PRESENCE_CONFLICT)) return imagePresenceConflictGroup;
  if (termFailure.test(detail) || termConflict.test(detail)) return "姓名或术语问题";
  if (pendingGameScenes.test(detail.trim())) return "场景待补译";
  if (sceneFailure.test(detail.trim())) return "场景译文失败";
  if (controlRetryFailure.test(detail)) return "译文格式校验失败";
  const categories: [RegExp, string][] = [
    [/括号|引用.*(?:成对|错配|嵌套)/, "括号与引用结构错误"],
    [/仍含日文|日文残留/, "译文残留原文"],
    [/尚未翻译/, "待翻译"],
    [/不同译文|无法唯一匹配|匹配.*歧义/, "导入匹配歧义"],
    [/缺少.*(?:行译文|正文片段)|未替换.*原文/, "正文译文不完整"],
    [/姓名|译名|术语/, "姓名或术语问题"],
    [/缺少正文|仅剩控制符|混入.*提示|参考语境/, "正文内容错误"],
    [/输出被截断|输出达到长度上限/, "模型输出被截断"],
    [/置信度无效/, "置信度无效"],
    [/识别区域|区域.*坐标|坐标或置信度|缺少文字/, "识别区域无效"],
    [/JSON|结构化|输出格式/, "模型输出格式无效"],
    [/已取消或超过时限/, "请求超时或取消"],
    [/超时|timeout|timed out/i, "请求超时"],
    [/拒答|未提供译文|译文为空|空译文/, "译文内容无效"],
    [/占位符|转义|富文本|控制符|特殊字形符号/, "译文格式校验失败"],
    [/排版|断行|放不进可用范围|无法(?:以可读字号)?放入/, "译文排版失败"],
    [/连接|网络|fetch|HTTP|服务未/i, "连接或服务异常"],
    [/资源.*(?:改变|改动)|补丁.*冲突/, "资源发生变化"],
    [/读取|写入|文件|目录|路径/, "文件读写失败"],
  ];
  return categories.find(([pattern]) => pattern.test(detail))?.[1] || "其他处理失败";
}

type FailureFields = { columns: [string, string]; values: [string, string]; compare?: boolean };
type RegionFailure = { numbers: number[]; title: string; reason: string };
type FailureMessage = { title: string; detail: string; fields?: FailureFields; note?: string; regions?: RegionFailure[] };
const comparison = /^(?:译文括号或引用类型、数量或嵌套与原文不一致|游戏特殊字形符号发生变化)[：:]\s*(?:应为|应保留)「([\s\S]*?)」，当前为「([\s\S]*)」$/u;
const tokenChanges = /^占位符、转义或富文本标签发生变化[：:]\s*(?:缺少 ([^；]+))?(?:；)?(?:新增 ([\s\S]+))?$/u;
const regionFailure = /^区域\s+(\d+)[：:]\s*([\s\S]+)$/u;

function groupedRegionFailures(message: string) {
  if (!regionFailure.test(message)) return [];
  const groups = new Map<string, RegionFailure>();
  for (const block of message.split(/(?:\r?\n|[；;])[ \t]*(?=区域\s+\d+[：:])/u)) {
    const match = regionFailure.exec(block.trim());
    if (!match) continue;
    const [, number, diagnosis] = match;
    const group = groups.get(diagnosis) ?? { numbers: [], title: batchFailureType(diagnosis), reason: diagnosis.replace(semanticUncertain, "") };
    if (!group.numbers.includes(Number(number))) group.numbers.push(Number(number));
    groups.set(diagnosis, group);
  }
  return [...groups.values()];
}

export function batchFailureMessage(detail: string, source?: { source: string; translation: string }): FailureMessage {
  const message = detail.trim();
  const regions = !source ? groupedRegionFailures(message) : [];
  if (regions.length) {
    const titles = new Set(regions.map(region => region.title));
    return { title: titles.size === 1 ? regions[0].title : "图片区域处理失败", detail: message, regions };
  }
  if (detail.includes(IMAGE_PRESENCE_CONFLICT)) return { title: imagePresenceConflictGroup, detail: IMAGE_PRESENCE_CONFLICT, note: IMAGE_PRESENCE_REVIEW_HINT };
  const scene = sceneFailure.exec(message);
  if (scene) return { title: "场景译文失败", detail: message, fields: { columns: ["失败场景", "原因"], values: [scene[1] + " 处", scene[2]] } };
  const term = termFailure.exec(message);
  const conflict = termConflict.exec(message);
  if (term || conflict) {
    const [, name, reason] = (term || conflict)!;
    return { title: term ? "确定译名失败" : "术语译名冲突", detail: message,
      fields: { columns: term ? ["原名", "原因"] : ["原术语", "候选译名"], values: [name, reason] } };
  }

  const title = batchFailureType(detail);
  const pair = comparison.exec(message);
  if (pair) return { title, detail: message, fields: { columns: ["应为", "当前"], values: [pair[1], pair[2]], compare: true } };
  const tokens = tokenChanges.exec(message);
  if (tokens) return { title, detail: message, fields: { columns: ["缺少", "新增"], values: [tokens[1] || "无", tokens[2] || "无"], compare: true } };
  if (source && (source.source || source.translation)) {
    return { title, detail: message, fields: { columns: ["原文", "当前译文"], values: [source.source, source.translation] } };
  }
  if (controlRetryFailure.test(message)) return { title, detail: message, note: message };
  return { title, detail: message };
}

function comparisonValues(fields: FailureFields) {
  const [expected, actual] = fields.values;
  if (fields.columns[0] === "缺少") {
    return fields.values.map(value => value === "无" ? value : <mark>{value}</mark>);
  }
  // Keep the common prefix and suffix readable and emphasize the differing run of symbols.
  let start = 0, end = 0;
  const limit = Math.min(expected.length, actual.length);
  while (start < limit && expected[start] === actual[start]) start++;
  while (end < limit - start && expected.at(-1 - end) === actual.at(-1 - end)) end++;
  return fields.values.map(value => {
    const changed = value.slice(start, value.length - end);
    return <code className="game-failure-comparison">{value.slice(0, start)}{changed && <mark>{changed}</mark>}{value.slice(value.length - end)}</code>;
  });
}

export function batchFailureSummary(message: FailureMessage) {
  if (message.regions) return `${message.title} · ${new Set(message.regions.flatMap(region => region.numbers)).size} 个区域`;
  if (message.title === "场景译文失败" && message.fields) return `${message.fields.values[0]}场景失败`;
  if (controlRetryFailure.test(message.detail)) return "参数或控制符未保留";
  if (/未保留固定译名/u.test(message.detail)) return "固定译名不一致";
  if (message.title === "其他处理失败" && message.fields?.columns[0] === "原文") return "生成前译文检查";
  return message.title;
}

function FailureProse({ text }: { text: string }) {
  const paragraphs = text.split(/\r?\n+/u).flatMap(line => line.length > 88 ? line.split(/(?<=[。！？；])/u) : [line])
    .map(line => line.trim()).filter(Boolean);
  return <div className="game-failure-prose">{paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}</div>;
}

function FailureReason({ message }: { message: FailureMessage }) {
  const fields = message.fields;
  const values = fields && (fields.compare ? comparisonValues(fields) : fields.values);
  return <>
    {(!fields || fields.columns[0] === "原文") && <FailureProse text={message.detail} />}
    {fields && values && <dl className="game-failure-comparison-details">{fields.columns.map((column, index) => <div key={column}>
      <dt>{column}</dt><dd>{values[index]}</dd>
    </div>)}</dl>}
    {message.note && message.note !== message.detail && <section className="game-failure-guidance" aria-label="处理建议">
      <strong>处理建议</strong><FailureProse text={message.note} />
    </section>}
  </>;
}

export function BatchFailureContent({ message }: { message: FailureMessage }) {
  return <div className="game-failure-detail-content">
    {message.regions ? <dl className="game-failure-region-details" aria-label="失败区域">{message.regions.map(({ numbers, title, reason }, index) => <div key={index}>
      <dt>区域 {numbers.join("、")}{title !== message.title && <small>{title}</small>}</dt>
      {reason && <dd><FailureReason message={batchFailureMessage(reason)} /></dd>}
    </div>)}</dl> : <FailureReason message={message} />}
  </div>;
}

export function BatchFailureDetails({ name, message, onClose, onLocate, locateLabel = "定位条目" }: {
  name: string; message: FailureMessage; onClose: () => void; onLocate?: () => void; locateLabel?: string;
}) {
  return <GameDialog title={`${name} · 失败详情`} description={message.regions ? batchFailureSummary(message) : message.title} className="game-batch-failure-details" onCancel={onClose}
    details={<BatchFailureContent message={message} />}>
    {onLocate && <button type="button" className="unity-btn" onClick={() => { onClose(); onLocate(); }}>{locateLabel}</button>}
    <button type="button" className="game-confirm-cancel" onClick={onClose}>关闭</button>
  </GameDialog>;
}

type FailedRow = { row: BatchRow; message: FailureMessage };

function FailureGroup({ title, rows, onDetails }: { title: string; rows: FailedRow[]; onDetails: (row: FailedRow) => void }) {
  const [page, setPage] = useState(0);
  const pages = Math.ceil(rows.length / pageSize);
  const current = Math.max(0, Math.min(page, pages - 1));
  const visible = rows.slice(current * pageSize, (current + 1) * pageSize);
  const sharedNote = rows[0].message.note;
  const note = sharedNote && rows.every(({ message }) => message.note === sharedNote) ? sharedNote : undefined;
  const indexOnly = !!note && rows.every(({ row, message }) => message.detail === note && row.kind === "text");
  return <GameFailureGroup title={title} count={rows.length} note={indexOnly ? batchFailureSummary(rows[0].message) : undefined}>
    {indexOnly ? <ul className="game-batch-index-list">
      {visible.map(item => <li key={item.row.id}><button type="button" aria-label={"详情 " + item.row.label} onClick={() => onDetails(item)}>{item.row.label}</button></li>)}
    </ul> : <GameFailureTable title={title} itemLabel={rows.some(({ row }) => row.kind === "resource") ? "资源" : "条目"} columns={["原因"]}
      rows={visible.map(item => ({
        key: item.row.kind + ":" + item.row.id,
        name: item.row.label,
        cells: [batchFailureSummary(item.message)],
        action: "详情",
        onLocate: () => onDetails(item),
      }))} />}
    {pages > 1 && <BatchPagination title={title} page={current} pages={pages} onPage={setPage} />}
  </GameFailureGroup>;
}

export function BatchPagination({ title, page, pages, onPage }: { title: string; page: number; pages: number; onPage: (page: number) => void }) {
  return <div className="game-batch-page-controls" role="group" aria-label={title + "翻页"}>
    <button type="button" aria-label="上一页" data-tooltip="上一页" disabled={page === 0} onClick={() => onPage(page - 1)}>
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="m12 5-5 5 5 5" /></svg>
    </button>
    <GamePageNumber page={page} pages={pages} onPage={onPage} />
    <button type="button" aria-label="下一页" data-tooltip="下一页" disabled={page + 1 >= pages} onClick={() => onPage(page + 1)}>
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="m8 5 5 5-5 5" /></svg>
    </button>
  </div>;
}

function BatchGroup({ title, rows, onLocate }: { title: string; rows: BatchRow[]; onLocate: (row: BatchRow) => void }) {
  const [page, setPage] = useState(0);
  const pages = Math.ceil(rows.length / pageSize);
  const current = Math.max(0, Math.min(page, pages - 1));
  const visible = rows.slice(current * pageSize, (current + 1) * pageSize);
  return <details className="game-batch-group">
    <summary>{title} · {rows.length}</summary>
    <ul>{visible.map(row => <li key={row.kind + ":" + row.id}>
      <button type="button" className="unity-progress-locate" aria-label={"定位 " + row.label} data-tooltip={row.label}
        onClick={() => onLocate(row)}>{row.label}</button>
      {row.detail && <span className="game-batch-detail" data-tooltip={row.detail}>{row.detail}</span>}
    </li>)}</ul>
    {pages > 1 && <BatchPagination title={title} page={current} pages={pages} onPage={setPage} />}
  </details>;
}

function BatchFailures({ rows, onLocate, onRetry, onOpenFailure }: {
  rows: BatchRow[]; onLocate: (row: BatchRow) => void; onRetry?: () => void; onOpenFailure?: (row: BatchRow) => boolean;
}) {
  const [details, setDetails] = useState<FailedRow>();
  const groups = new Map<string, FailedRow[]>();
  for (const row of rows) {
    const message = batchFailureMessage(row.detail, row.kind === "resource" ? row.text : undefined);
    const reason = row.kind === "resource" && row.text && message.title === "其他处理失败" ? "生成前译文检查" : message.title;
    const title = row.group && row.group !== reason ? row.group + " · " + reason : reason;
    const group = groups.get(title) ?? [];
    group.push({ row, message });
    groups.set(title, group);
  }
  return <GameFailurePanel count={rows.length} onRetry={onRetry}>
    {[...groups].map(([name, items]) => <FailureGroup key={name} title={name} rows={items} onDetails={item => {
      if (!onOpenFailure?.(item.row)) setDetails(item);
    }} />)}
    {details && <BatchFailureDetails name={details.row.label} message={details.message} onClose={() => setDetails(undefined)} onLocate={() => onLocate(details.row)}
      locateLabel={details.row.kind === "resource" ? "定位资源" : "定位条目"} />}
  </GameFailurePanel>;
}

function BatchCorrections({ rows, onLocate }: { rows: BatchRow[]; onLocate: (row: BatchRow) => void }) {
  const groups = new Map<string, BatchRow[]>();
  for (const row of rows) {
    const group = row.group || "对话纠错";
    const items = groups.get(group) || [];
    items.push(row);
    groups.set(group, items);
  }
  return <details className="game-batch-list">
    <summary>对话纠错 · {rows.length}</summary>
    {[...groups].map(([name, items]) => <BatchGroup key={name} title={name} rows={items} onLocate={onLocate} />)}
  </details>;
}

export function GameBatchResults({ errors, repairs, onLocate, onRetry, onOpenFailure }: {
  errors: BatchRow[]; repairs?: BatchRow[]; onLocate: (row: BatchRow) => void; onRetry?: () => void; onOpenFailure?: (row: BatchRow) => boolean;
}) {
  return <div className="game-batch-results">
    {!!errors.length && <BatchFailures rows={errors} onLocate={onLocate} onRetry={onRetry} onOpenFailure={onOpenFailure} />}
    {!!repairs?.length && <BatchCorrections rows={repairs} onLocate={onLocate} />}
  </div>;
}
