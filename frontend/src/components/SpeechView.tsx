import { StatusBadge, type StatusTone } from "./StatusBadge";
import { useAppCommands } from "../appCommands";
import { speechCommands } from "../taskCommands";
import { confirmAction } from "./ConfirmDialog";
import { SearchableSelect } from "./SearchableSelect";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { usePersistedSize } from "../hooks/usePersistedSize";
import { useSpeechModels, selectSpeechModel, setSpeechPreferences, getSpeechPreferences, refreshSpeechModels } from "../speech/models";
import { speechQueue, useSpeechQueue, type SpeechQueueItem } from "../speech/queue";
import { speechNative, type SpeechJobOptions } from "../speech/native";
import { SPEECH_MODELS, estimateSpeechProgress, formatSpeechTime, speechRangeProgress, type SpeechModel, type SpeechFormat, type ChineseScript } from "../speech/transcription";
import { DownloadProgress } from "../speech/DownloadProgress";
import { SpeechAudioPlayer, SpeechWaveform, type SpeechPlayback } from "./SpeechAudioPlayer";
import { SpeechRangePicker } from "./SpeechRangeEditor";
import { SpeechWorkspace, type SpeechWorkspaceHandle } from "./SpeechWorkspace";
import { SpeechOnlineRunControls, SpeechProofreadControls } from "./SpeechOnlineControls";

const jobTones: Record<SpeechQueueItem["status"], StatusTone> = {
  ready: "neutral", queued: "neutral", running: "info", pausing: "warning", paused: "warning",
  resetting: "info", done: "success", error: "danger", cancelling: "warning",
};
const labels: Record<SpeechQueueItem["status"], string> = { ready: "等待开始", queued: "排队中", running: "识别中", pausing: "暂停中", paused: "已暂停", resetting: "清理中", done: "已完成", error: "失败", cancelling: "取消中" };
const friendly = (error: unknown) => error instanceof Error ? error.message : String(error);
function SpeechJobTiming({ item, active }: { item: SpeechQueueItem; active: boolean }) {
  const [clock, setClock] = useState(performance.now());
  useEffect(() => {
    if (!active || item.runningSince === undefined) return;
    setClock(performance.now());
    const timer = window.setInterval(() => setClock(performance.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active, item.runningSince]);
  const elapsed = item.elapsedMs + (item.runningSince === undefined ? 0 : Math.max(0, clock - item.runningSince));
  if (elapsed <= 0 && item.status !== "running") return null;
  let remaining = "首段完成后估算";
  if (item.status === "running") {
    const work = speechRangeProgress(item.options.ranges, item.source.duration, item.offset);
    const started = speechRangeProgress(item.options.ranges, item.source.duration, item.startedOffset ?? item.offset);
    const progress = estimateSpeechProgress(work.duration, work.processed, started.processed,
      item.processingStartedAt === undefined ? 0 : Math.max(0, clock - item.processingStartedAt));
    if (progress.remainingSeconds !== null) remaining = formatSpeechTime(progress.remainingSeconds, ".").slice(0, -4);
  }
  return <div className="speech-job-timing"><span>已用 {formatSpeechTime(elapsed / 1000, ".").slice(0, -4)}</span>{item.status === "running" && <span>预计剩余：{remaining}</span>}</div>;
}
const speechLanguages = [["auto", "自动识别"], ["chinese", "中文"], ["english", "英语"], ["japanese", "日语"], ["korean", "韩语"], ["french", "法语"], ["german", "德语"], ["spanish", "西班牙语"], ["russian", "俄语"]];
const chineseScripts: Record<ChineseScript, string> = { simplified: "转为简体", traditional: "转为繁体", original: "不转换" };

function TaskIcon({ action }: { action: "play" | "pause" | "trash" }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {action === "play" ? <path d="m8 5 11 7-11 7Z" fill="currentColor" stroke="none" /> : action === "pause" ? <><path d="M8 5v14M16 5v14" strokeWidth="4" /></> : <><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7" /></>}
  </svg>;
}

function SpeechLanguageOption({ options }: { options?: SpeechJobOptions }) {
  const { preferences: pref, selected } = useSpeechModels(false);
  const model = SPEECH_MODELS.find(model => model.id === (options?.model ?? selected))!;
  const online = (options ? options.processing?.mode : pref.mode) === "online";
  const language = !online && model.language !== "auto" ? model.language : options?.language ?? pref.language;
  return <label>录音语言<select data-tooltip="录音中说的语言" disabled={!online && model.language !== "auto"} value={language} onChange={event => setSpeechPreferences({ language: event.target.value })}>
      {speechLanguages.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
    </select></label>;
}

export function SpeechRunOptions({ options }: { options?: SpeechJobOptions } = {}) {
  const { preferences: pref } = useSpeechModels(false);
  const formats = options?.formats ?? pref.formats;
  return <div className="speech-processing-options">
    <label className="speech-chinese-script">中文简繁转换<output>{chineseScripts[options?.chineseScript ?? pref.chineseScript]}</output></label>
    <fieldset className="speech-format-options"><legend>输出文件</legend>{(["srt", "vtt", "txt"] as SpeechFormat[]).map(format => <label key={format}><input type="checkbox" checked={formats.includes(format)} onChange={event => setSpeechPreferences({ formats: event.target.checked ? [...pref.formats, format] : pref.formats.filter(item => item !== format) })} />{format.toUpperCase()}</label>)}</fieldset>
    {!formats.length && <p className="speech-error">至少选择一种输出格式。</p>}
  </div>;
}

export function SpeechView({ active }: { active: boolean }) {
  const models = useSpeechModels(active);
  const queue = useSpeechQueue();
  const pref = models.preferences;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [environmentNoticeDismissed, setEnvironmentNoticeDismissed] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [toolsReady, setToolsReady] = useState(false);
  useAppCommands("speech", speechCommands(speechQueue, speechNative.preview, { toolsReady, error }));
  const [playback, setPlayback] = useState<SpeechPlayback | null>(null);
  const initialized = useRef(false);
  const restored = useRef(new Set<string>());
  const workspace = useRef<HTMLDivElement>(null);
  const queueList = useRef<HTMLDivElement>(null);
  const listenPositions = useRef(new Map<string, number>());
  const [width, setWidth] = useState(window.innerWidth - 124);
  const [height, setHeight] = useState(window.innerHeight - 36);
  const [queueTab, setQueueTab] = useState<"unfinished" | "completed">("unfinished");
  const resultsWorkspace = useRef<SpeechWorkspaceHandle>(null);
  const left = usePersistedSize("llmchat-speech-left", width * .22, 260, 420, "x");
  const upper = usePersistedSize("llmchat-speech-options-height", 300, 160, Math.max(96, height - 240), "y");
  const unfinishedItems = queue.items.filter(item => item.status !== "done");
  const completedItems = queue.items.filter(item => item.status === "done");
  const brokenJobs = queue.brokenJobs ?? [];
  const visibleItems = queueTab === "unfinished" ? unfinishedItems : completedItems;
  const visibleBrokenJobs = queueTab === "unfinished" ? brokenJobs : [];
  const taskCount = queue.items.length + brokenJobs.length;
  const selected = visibleItems.find(item => item.id === selectedId) ?? visibleItems[0];
  useEffect(() => {
    const row = Array.from(queueList.current?.children ?? []).find(element => (element as HTMLElement).dataset.speechTaskId === selected?.id);
    row?.scrollIntoView({ block: "nearest" });
  }, [selected?.id, queueTab]);
  const taskOptions = selected && (selected.folder || ["queued", "running", "pausing"].includes(selected.status)) ? selected.options : undefined;
  const selectedModel = taskOptions?.model ?? models.selected;
  const online = (taskOptions ? taskOptions.processing?.mode : pref.mode) === "online";
  const modelInfo = SPEECH_MODELS.find(model => model.id === selectedModel)!;
  const status = models.rows?.find(row => row.model === selectedModel);
  const running = queue.items.filter(item => item.status === "running" || item.status === "queued").length;
  const canStart = queue.items.some(item => ["ready", "paused", "error"].includes(item.status) && item.options.ranges?.length !== 0 && (item.folder || (pref.formats.length && pref.outputRoot)));

  useEffect(() => {
    const element = workspace.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => { setWidth(entry.contentRect.width); setHeight(entry.contentRect.height); });
    observer.observe(element); return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!active || initialized.current) return;
    initialized.current = true;
    if (!isTauri()) return;
    void speechNative.environment().then(async environment => {
      setToolsReady(environment.toolsReady);
      if (!environment.toolsReady) setError("音频解码组件缺失，请更新完整便携版。");
      const root = getSpeechPreferences().outputRoot;
      if (!root || root === environment.legacyOutputRoot) setSpeechPreferences({ outputRoot: environment.outputRoot });
      // Keep old tasks resumable without moving or rewriting their files.
      if (!restored.current.has(environment.legacyOutputRoot)) {
        restored.current.add(environment.legacyOutputRoot);
        await speechQueue.restore(environment.legacyOutputRoot);
      }
    }).catch(cause => setError(friendly(cause)));
  }, [active]);
  useEffect(() => {
    if (!active || !pref.outputRoot || restored.current.has(pref.outputRoot)) return;
    restored.current.add(pref.outputRoot);
    void speechQueue.restore(pref.outputRoot).catch(cause => { restored.current.delete(pref.outputRoot); setError(friendly(cause)); });
  }, [active, pref.outputRoot]);
  useEffect(() => { speechQueue.pump(); }, [pref.concurrency]);
  useEffect(() => () => speechQueue.pause(), []);
  useEffect(() => {
    if (!active || !isTauri()) return;
    let unlisten: (() => void) | undefined, disposed = false;
    void getCurrentWindow().onDragDropEvent(event => {
      if (event.payload.type === "enter" || event.payload.type === "over") setDragging(true);
      else setDragging(false);
      if (event.payload.type === "drop") { setQueueTab("unfinished"); void speechQueue.add(event.payload.paths); }
    }).then(fn => { if (disposed) fn(); else unlisten = fn; }).catch(cause => setError(friendly(cause)));
    return () => { disposed = true; unlisten?.(); };
  }, [active]);
  const pickFiles = async () => {
    try {
      const paths = await openDialog({ multiple: true, directory: false, title: "添加音频文件", filters: [{ name: "音频", extensions: ["wav", "mp3", "m4a", "aac", "flac", "ogg", "opus", "webm", "wma", "aiff", "m4b"] }] });
      if (paths) { setQueueTab("unfinished"); await speechQueue.add(Array.isArray(paths) ? paths : [paths]); }
    } catch (cause) { setError(friendly(cause)); }
  };
  const outputItem = selected;
  const outputFolder = outputItem?.folder || pref.outputRoot;
  const selectTask = (item: SpeechQueueItem) => { setSelectedId(item.id); setQueueTab(item.status === "done" ? "completed" : "unfinished"); };
  const selectFile = (item: SpeechQueueItem) => { selectTask(item); resultsWorkspace.current?.openItem(item); };
  const cancelFile = async (name: string, clean: () => Promise<void>) => {
    try {
      if (await confirmAction({ title: "取消并清理", description: `确定取消“${name}”并清理生成的字幕和断点？原音频文件将保留。`, confirmLabel: "确认清理", tone: "danger" })) await clean();
    } catch (cause) { setError(friendly(cause)); }
  };
  const renderJob = (item: SpeechQueueItem) => {
    const work = speechRangeProgress(item.options.ranges, item.source.duration, item.offset);
    return <article key={item.id} data-speech-task-id={item.id} className={`speech-job${selected?.id === item.id ? " is-selected" : ""}${playback?.taskId === item.id ? " is-playing" : ""}`} onClick={() => selectFile(item)}>
    <div><strong data-tooltip={item.source.path}>{item.source.name}</strong><label className="speech-job-preview" onClick={event => event.stopPropagation()}><input type="checkbox" checked={item.showOutput} onChange={event => {
      speechQueue.setShowOutput(item.id, event.target.checked);
      if (event.target.checked) selectFile(item);
    }} />显示转写结果</label></div>
    <div className="speech-job-meta"><StatusBadge className="speech-job-status" tone={jobTones[item.status]}>{labels[item.status]}</StatusBadge><small><span>{formatSpeechTime(work.processed, ".")} / {formatSpeechTime(work.duration, ".")}</span><span>· {item.cueCount} 段字幕</span></small><strong className="speech-job-percent">{(work.duration ? Math.min(100, work.processed / work.duration * 100) : 0).toFixed(1)}%</strong></div>
    <SpeechJobTiming item={item} active={active} />
    <div className="speech-job-meter">{playback?.taskId === item.id ? <SpeechWaveform analyser={playback.analyser} /> : <progress value={work.processed} max={work.duration} />}</div>
    {(item.status === "error" || (item.status === "paused" && item.recoveryError)) && <p className="speech-error">{item.message}</p>}
    <div className="speech-job-actions">{["ready", "paused", "error"].includes(item.status) && <button className="speech-icon-button" aria-label={item.status === "ready" ? "开始转写" : "继续转写"} data-tooltip={item.status === "ready" ? "开始转写" : "从已保存断点继续"} onClick={event => { event.stopPropagation(); selectFile(item); speechQueue.start(item.id); }}><TaskIcon action="play" /></button>}
      {["queued", "running"].includes(item.status) && <button className="speech-icon-button" aria-label="暂停转写" data-tooltip="暂停并保留断点" onClick={event => { event.stopPropagation(); speechQueue.pause(item.id); }}><TaskIcon action="pause" /></button>}
      <div className="speech-job-cleanup"><button className="speech-stop" disabled={item.status !== "paused"} data-tooltip={item.status === "paused" ? "删除该任务的字幕和断点，保留音频" : "暂停任务后可清除进度"} aria-label={item.status === "paused" ? "删除该任务的字幕和断点，保留音频" : "暂停任务后可清除进度"} onClick={event => { event.stopPropagation(); void speechQueue.reset(item.id).then(id => { if (id) { setSelectedId(id); } }); }}>清除进度</button>
      <button className="speech-stop speech-icon-button" disabled={["cancelling", "resetting"].includes(item.status)} aria-label="取消并清理" data-tooltip="取消并清理字幕和断点" onClick={event => { event.stopPropagation(); void cancelFile(item.source.name, () => speechQueue.cancel(item.id)); }}><TaskIcon action="trash" /></button></div>
    </div>
  </article>;
  };
  const styles = { "--speech-left-width": `${left.size}px`, "--speech-options-height": `${upper.size}px` } as CSSProperties;

  return <section className={`speech-view${dragging ? " is-file-dragging" : ""}`} style={styles} onDragOver={event => event.preventDefault()} onDrop={event => event.preventDefault()}>
    <div className="speech-workspace" ref={workspace}>
      <aside className="speech-controls">
        <section className="speech-file-card speech-input-pane">
          <div className="speech-queue-heading"><h2>音频队列 <span>· {taskCount} 个文件</span></h2><button disabled={!toolsReady || queue.importing} onClick={() => void pickFiles()}>添加文件</button></div>
          <div className="speech-queue-tabs" role="tablist" aria-label="音频任务状态">{(["unfinished", "completed"] as const).map(tab => <button key={tab} role="tab" aria-selected={queueTab === tab} aria-controls="speech-queue-items" onClick={() => { setQueueTab(tab); const item = (tab === "completed" ? completedItems : unfinishedItems)[0]; if (item) selectFile(item); }}>{tab === "unfinished" ? "未完成" : "已完成"}<span>{tab === "unfinished" ? unfinishedItems.length + brokenJobs.length : completedItems.length}</span></button>)}</div>
          {taskCount === 0 && <button className="speech-file-picker" disabled={!toolsReady || queue.importing} onClick={() => void pickFiles()}>{queue.importing ? "正在读取音频信息…" : "拖放音频到此处，或点击添加多个文件"}</button>}
          <div className="speech-job-list" id="speech-queue-items" ref={queueList}>{visibleItems.map(renderJob)}
            {visibleBrokenJobs.map(job => <article key={job.folder} className="speech-job">
              <div><strong data-tooltip={job.folder}>{job.name}</strong><StatusBadge className="speech-job-status" tone="danger">失败</StatusBadge></div>
              <p className="speech-error">{job.loadError}</p>
              {job.canClean && <div className="speech-job-actions"><button className="speech-stop" disabled={job.cleaning} onClick={() => void cancelFile(job.name, () => speechQueue.cleanBroken(job.folder))}>{job.cleaning ? "清理中" : "取消并清理"}</button></div>}
            </article>)}
            {visibleItems.length + visibleBrokenJobs.length === 0 && taskCount > 0 && <p className="speech-queue-empty">{queueTab === "completed" ? "暂无已完成任务" : "暂无未完成任务"}</p>}
          </div>
          {selected && <SpeechAudioPlayer key={selected.id} taskId={selected.id} path={selected.source.path} positions={listenPositions.current} onPlaybackChange={setPlayback} />}
          <div className="speech-actions"><button className="speech-primary" disabled={queueTab === "completed" || !toolsReady || !canStart} onClick={() => speechQueue.start()}>开始 / 继续队列</button><button disabled={queueTab === "completed" || !running} onClick={() => speechQueue.pause()}>全部暂停</button></div>
        </section>
      </aside>
      <div className="speech-splitter is-vertical" role="separator" aria-label="调整左右布局" aria-orientation="vertical" onMouseDown={event => left.beginResize(event, 1)} />
      <main className="speech-right">
        <section className="speech-settings">
          <h3>{taskOptions ? "当前任务参数" : "新任务选项"}</h3>
          <div className="speech-task-layout">
          <fieldset className="speech-task-fields" aria-label={taskOptions ? "当前任务参数" : "新任务选项"} disabled={!!taskOptions}>
          <div className="speech-option-group speech-recognition-group" role="group" aria-label="识别设置">
          <SpeechOnlineRunControls options={taskOptions} />
          {!online && <div className="speech-local-model"><label><span className="speech-model-heading">识别模型<span className="speech-model-meta"><StatusBadge className="speech-model-status" tone={!status ? "neutral" : status.installed ? "success" : "warning"}>{!status ? "检查中" : status.installed ? "已下载" : status.files ? "部分下载" : "未下载"}</StatusBadge><span className="speech-model-size">{status?.bytes ? `${(status.bytes / 1048576).toFixed(1)} MiB` : `约 ${modelInfo.sizeMiB} MiB`}</span></span></span><SearchableSelect title={modelInfo.label} value={selectedModel} disabled={!!models.inUse || !!models.download} onChange={event => selectSpeechModel(event.target.value as SpeechModel)}>{SPEECH_MODELS.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}</SearchableSelect></label><p className="speech-model-description">{modelInfo.description}</p></div>}
          <SpeechLanguageOption options={taskOptions} />
          </div>
          </fieldset>
          {selected && <SpeechRangePicker ranges={selected.options.ranges} readOnly={!!taskOptions} onOpen={() => resultsWorkspace.current?.openItem(selected, true)} />}
          <fieldset className="speech-task-fields" aria-label="校对与输出设置" disabled={!!taskOptions}>
          <SpeechProofreadControls options={taskOptions} />
          <div className="speech-option-group speech-output-group" role="group" aria-label="输出设置"><SpeechRunOptions options={taskOptions} /></div>
          </fieldset>
          <div className="speech-output-location"><span className="speech-output-label">输出文件夹</span><div className="speech-output-path"><output data-tooltip={outputFolder}>{outputFolder || "请在设置 → 语音转文字中选择目录"}</output>{outputItem?.folder && outputItem.status !== "resetting" && <button aria-label="打开输出目录" data-tooltip="打开输出目录" onClick={() => void api.openPath(outputItem.folder).catch(cause => setError(friendly(cause)))}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M3 7h7l2 3h9l-3 10H3V7Z"/><path d="M3 7V4h7l2 3h8v3"/></svg></button>}</div></div>
          </div>
        </section>
        <div className="speech-splitter is-horizontal" role="separator" aria-label="调整参数与结果区域高度" aria-orientation="horizontal" onMouseDown={event => upper.beginResize(event, 1)} />
      <SpeechWorkspace ref={resultsWorkspace} active={active} items={queue.items} initialItem={selected} onSelect={selectTask}>
        <DownloadProgress download={models.download} />
        {!isTauri() && !environmentNoticeDismissed && <div className="speech-environment-notice" role="status">
          请在 LLMChat 桌面版中使用本地音频分段处理。
          <button type="button" onClick={() => setEnvironmentNoticeDismissed(true)}>关闭</button>
        </div>}
        {(error || queue.error || models.error) && <div className="speech-error" role="alert">{error || queue.error || models.error}<button onClick={() => { setError(""); speechQueue.clearError(); if (models.error) void refreshSpeechModels(); }}>关闭</button></div>}
      </SpeechWorkspace>
      </main>
    </div>
  </section>;
}
