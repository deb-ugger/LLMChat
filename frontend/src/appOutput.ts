import { useEffect, useRef, useSyncExternalStore } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { api } from "./api";
import { parseLogLine } from "./components/UnityViewHelpers";

export type OutputLevel = "info" | "step" | "success" | "fail" | "warning" | "error";
export type OutputRow = { id: string; time: string; level: OutputLevel; text: string; important?: boolean };
const limit = 500;
const isIssueLevel = (level: OutputLevel) => level === "error" || level === "fail";
let rows: OutputRow[] = [];
let pending: OutputRow[] = [];
let ready = false;
let writing: Promise<void> | undefined;
let initialization: Promise<void> | undefined;
let warning = "";
let historyWarning = "";
let logPath = "";
type BadgeLevel = "error" | "warning";
type UnreadOutput = Readonly<Record<BadgeLevel, number>>;
const unreadKey = "llmchat-output-unread-by-level";
const noUnread: UnreadOutput = { error: 0, warning: 0 };
export const outputCountsForBadge = (level: OutputLevel): level is BadgeLevel => level === "error" || level === "warning";
let notices: UnreadOutput | undefined;
let viewing = false;
let historyVisible = false;
let hasOlder = false;
let viewGeneration = 0;
let snapshot = { rows, warning, logPath, hasOlder, unread: noUnread };
const listeners = new Set<() => void>();
function storedUnreadNotices(): UnreadOutput {
  try {
    const saved = JSON.parse(localStorage.getItem(unreadKey) || "null");
    const count = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
    return { error: count(saved?.error), warning: count(saved?.warning) };
  } catch { return noUnread; }
}
const unreadNotices = () => notices ??= storedUnreadNotices();
function setUnreadNotices(value: UnreadOutput) {
  notices = value;
  localStorage.setItem(unreadKey, JSON.stringify(value));
}
const publish = () => {
  snapshot = { rows, warning: warning || historyWarning, logPath, hasOlder, unread: unreadNotices() };
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useAppOutput = () => useSyncExternalStore(subscribe, () => snapshot);

export const useUnreadOutput = () => useSyncExternalStore(subscribe, () => snapshot.unread);

export function viewAppOutput() {
  viewing = true;
  setUnreadNotices(noUnread);
  publish();
  void flush();
  return () => {
    viewing = false;
    historyVisible = false;
    viewGeneration++;
    if (rows.length > limit) { hasOlder = true; rows = rows.slice(-limit); publish(); }
  };
}

function flush() {
  if (writing) return writing;
  if (!ready || !pending.length) return Promise.resolve();
  writing = flushPending();
  return writing;
}

async function flushPending() {
  try {
    while (pending.length) {
      const batch = pending.splice(0, 100);
      try {
        const result = await api.appendOutputLog(batch.map(row => JSON.stringify(row)).join("\n"));
        logPath = result.logPath || logPath;
      } catch (error) {
        pending = [...batch, ...pending].slice(-limit);
        throw error;
      }
    }
    warning = "";
    if (!historyVisible && logPath && rows.length > limit) {
      hasOlder = true;
      rows = rows.slice(-limit);
    }
  } catch (error) { warning = `输出日志写入失败：${String(error)}`; }
  finally { writing = undefined; publish(); }
}

export function formatOutputTime(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value)) return value || "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (value: number, length = 2) => String(value).padStart(length, "0");
  return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`;
}

export function outputStatusLabel(level: OutputLevel) {
  return level === "success" || level === "fail" || level === "error" || level === "warning" ? level.toUpperCase() : "INFO";
}

export function formatOutputMessage({ level, text }: OutputRow) {
  const label = outputStatusLabel(level);
  return label ? `[${label}] ${text}` : text;
}

const imageTranslationPath = /^\[游戏翻译\](?:\[[^\]\r\n]+\])+\[图片翻译\]:/;
const imageRegionNotice = /^(?:区域\s+\d+\s*[：:]\s*)?(?:译文无法以可读字号放入区域(?:（\d+\s*×\s*\d+\s*像素），请扩大选区或使用较短的译文|，请调整文字区域或译文断行)$|待语义复核[：:]\s*请运行复核与重译$|译文语义待确认(?:[：:]|$)|选区没有足够的可见笔画(?:[，。]|$))/;
const imageRoutineNotice = /^(?:未检测到本地重绘环境，使用原位嵌字|OCR：GPU · WebGPU（文字识别批量 \d+）|开始读取图片工程|图片工程已准备完成|读取图片工程完成)$|^日文增强：CPU · KV 缓存，GPU 不可用[：:]/;

function visibleOutput(text: string) {
  if (!text.startsWith("[游戏翻译]") || !text.includes("[图片翻译]:")) return text;
  const original = text.split(/\r?\n/);
  const lines = original.map(line => {
    const path = imageTranslationPath.exec(line)?.[0];
    if (!path) return line;
    const message = line.slice(path.length);
    const assetSeparator = message.indexOf(" · ");
    if (imageRoutineNotice.test(message.trim()) ||
        (assetSeparator >= 0 && imageRoutineNotice.test(message.slice(assetSeparator + 3).trim()))) return "";
    const asset = /^(?!\s*区域\s+\d+)[^；]+?(?:[：:]| · )\s*(?=区域\s+\d+\s*[：:]|译文无法以可读字号|待语义复核|译文语义待确认|选区没有足够的可见笔画)/.exec(message)?.[0] || "";
    const reasons = message.slice(asset.length).split(/；(?=\s*区域\s+\d+\s*[：:])/);
    const visible = reasons.filter(reason => !imageRegionNotice.test(reason.trim()));
    return visible.length ? path + asset + visible.join("；") : "";
  });
  return lines.filter((line, index) => {
    if (!line) return false;
    const path = imageTranslationPath.exec(line)?.[0];
    if (!path || !/.+[：:]\s*$/.test(line.slice(path.length))) return true;
    // Drop a file heading only when all of its indented region messages were suppressed.
    let next = index + 1;
    while (original[next]?.startsWith(path) && /^\s+区域\s+\d+\s*[：:]/.test(original[next].slice(path.length))) {
      if (lines[next]) return true;
      next++;
    }
    return next === index + 1;
  }).join("\n");
}

function readRecords(text: string) {
  const records: OutputRow[] = [];
  let incomplete = false, lineCount = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    lineCount++;
    try {
      const row: OutputRow = JSON.parse(line);
      if (row && typeof row.text === "string" && typeof row.id === "string") {
        const visible = visibleOutput(row.text);
        if (visible) records.push({ ...row, text: visible });
      } else incomplete = true;
    } catch { incomplete = true; }
  }
  return { records, incomplete, lineCount };
}

function readLegacyRecords(text: string) {
  const lines = text.split(/\r?\n/).filter(Boolean);
  return lines.map((line, index): OutputRow => {
    const item = parseLogLine(line, `legacy-${lines.length - index}`);
    return { ...item, level: item.level === "ok" ? "success" : item.level, text: "[游戏翻译][Unity][历史输出]:" + item.text };
  });
}

function append(row: OutputRow) {
  if (outputCountsForBadge(row.level) && !viewing) {
    const unread = unreadNotices();
    setUnreadNotices({ ...unread, [row.level]: unread[row.level] + 1 });
  }
  rows = rows.concat(row);
  if ((!viewing || (!historyVisible && logPath && !warning)) && rows.length > limit) {
    hasOlder = true;
    rows = rows.slice(-limit);
  }
  if (isTauri()) {
    pending.push(row);
    if ((!ready || warning) && pending.length > limit) pending = pending.slice(-limit);
  }
  publish();
  void flush();
}

export function writeOutput(path: readonly string[], message: string, level: OutputLevel = "info", important = isIssueLevel(level) || level === "warning", _task?: string) {
  const prefix = path.map(label => `[${label}]`).join("") + ":";
  const text = visibleOutput(message.split(/\r?\n/).filter(line => line.trim()).map(line => prefix + line).join("\n"));
  if (!text) return;
  append({ id: crypto.randomUUID(), time: new Date().toISOString(), level, text, important });
}

export async function exportAppOutput() {
  let records = rows;
  if (isTauri()) {
    await initializeAppOutput();
    await flush();
    // A failed write leaves unsaved rows in the retry queue. Snapshot them
    // before the read, as a new write may move them into an in-flight batch.
    const unsaved = pending.slice();
    const result = await api.readOutputLog(limit, false, true);
    const history = readRecords(result.text || "");
    records = unsaved.length
      ? [...new Map([...history.records, ...unsaved].map(row => [row.id, row])).values()]
      : history.records;
    if (history.incomplete) { historyWarning = "部分输出历史不完整，已导出可读取的记录。"; publish(); }
  }
  return records.map(row => `${formatOutputTime(row.time)} ${formatOutputMessage(row)}`)
    .join("\n").replace(/\r\n|\r|\n/g, "\r\n");
}

export async function loadAppOutputHistory() {
  const generation = viewGeneration;
  await initializeAppOutput();
  if (!isTauri() || generation !== viewGeneration || !viewing) return [];
  await flush();
  if (!viewing || generation !== viewGeneration) return [];
  let readWarning = "";
  const [full, legacy] = await Promise.all([
    api.readOutputLog(2000, false, true),
    api.readOutputLog(2000, true).catch(error => {
      readWarning = `历史游戏日志读取失败：${String(error)}`;
      return { text: "" };
    }),
  ]);
  if (!viewing || generation !== viewGeneration) return [];
  historyWarning = readWarning;
  const { records, incomplete } = readRecords(full.text || "");
  if (incomplete) historyWarning = "部分输出历史不完整，已加载可读取的记录。";
  const merged = new Map([...readLegacyRecords(legacy.text || ""), ...records, ...rows].map(row => [row.id, row]));
  historyVisible = true;
  rows = [...merged.values()];
  publish();
  return rows;
}

export function initializeAppOutput() {
  if (!isTauri()) return Promise.resolve();
  initialization ??= (async () => {
    try {
      const response = await api.readOutputLog(limit + 1);
      const { records: history, incomplete, lineCount } = readRecords(response.text || "");
      if (incomplete) historyWarning = "部分输出历史不完整，已加载可读取的记录。";
      // Ask for one extra line so a short log never offers an empty older page.
      const remaining = limit + 1 - history.length - rows.length;
      if (remaining > 0) {
        const legacy = await api.readOutputLog(remaining, true).catch(error => {
          historyWarning = `历史游戏日志读取失败：${String(error)}`;
          return { text: "" };
        });
        history.unshift(...readLegacyRecords(legacy.text || ""));
      }
      logPath = response.logPath || "";
      const merged = new Map([...history, ...rows].map(row => [row.id, row]));
      hasOlder = hasOlder || merged.size > limit || !!historyWarning || lineCount > limit;
      rows = [...merged.values()].slice(-limit);
    } catch (error) { historyWarning = `输出历史读取失败：${String(error)}`; }
    ready = true;
    publish();
    void flush();
  })();
  return initialization;
}

/** Publish status changes with their producer's location, including background work. */
export function useOutputMessage(path: readonly string[], message?: string | null, level: OutputLevel = "info", important = isIssueLevel(level) || level === "warning") {
  const previous = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (message && previous.current !== message) writeOutput(path, message, level, important);
    previous.current = message;
  }, [path, message, level, important]);
}
