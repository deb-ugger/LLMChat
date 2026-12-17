import { benchmarkBlockingReason, isBenchmarkRunning, useBenchmarkRunning } from "../benchmark/benchmarkRunner";
import { configurationSignature } from "../configurationSignature";
import { planUnityLines, applyUnityLineBreaks, flattenUnityLines, parseUnityLineModel, unityLineModelInput, UNITY_LINE_MODEL_PROMPT } from "../unityLineLayout";
import { formatUnityStructure, planUnityStructuredLines } from "../unityTextStructure";
import { UnitySegmentation } from "../unitySegmentation";
import { batchFailureType, pendingGameScenes, type BatchRow } from "./GameBatchResults";
import type { BenchmarkInput } from "./GameTextBenchmarkDialog";
import { beginGameStep, finishGameStep, clearGamePerformance, stepPerformance, gameDuration, measureGameAsync, measureGameWork, reportGameStepItems } from "../gameModelPerformance";
import { UnityProjectLoading } from "./UnityProjectLoading";
import { canDisableOllamaNameThinking, prepareGameOllamaModels, translateGameWithOllama } from "../gameOllama";
import { screenGameText, textScreeningErrorPrefix } from "../gameTextScreening";
import { createGameTranslationContext, gameDialogueReuseKey, GAME_CONTEXT_HINT, gameTranslationRetry, isGameDialogue } from "../gameTranslationContext";
import { showAppNotice } from "./AppNotice";
import { GamePageNumber } from "./GamePageNumber";
import { recoverGameTextCandidate, repairGameNaturalLines, wrapGameTextToSource, validateGameNaturalLines } from "../gameTextLayout";
import { GamePromptContext, useGamePromptSelection, gameTaskPrompt, type GamePromptSelection } from "../gamePrompts";
import { GameFlowSequence } from "./GameFlowSequence";
import { GameFlowParameterGroup } from "./GameFlowCard";
import { applyGameTestRoles, captureGameTestRoles, gameTextProjectOptions, loadGameWorkflowEngines, saveGameWorkflowEngines, type GameTestConfiguration, type GameTestConfigurationAccess } from "../gameModelPreset";
import { GameTextParameters } from "./GameTextParameters";
import { gameAvailableModels, GameModelSelect, GameProcessingMethod, GameTranslationMethod } from "./GameTranslationTabs";
import { GameTextScreenedEditor, GameTextScreenedSource } from "./GameTextScreening";
import { unityLanguageScope } from "../unityWorkflow";
import { registerAppCloseGuard } from "../appClose";
import { useGameActionConfirm, GameDialog } from "./GameActionConfirm";
import { GameTextFilterMenu, defaultGameTextFilters, matchesGameTextFilters, limitGameText } from "./GameTextFilterMenu";
import { ClosingProgress, useClosingProgress } from "./ClosingProgress";
import { GameTextFileMenu, GAME_TEXT_IMPORT_CHOICES } from "./GameTextFileMenu";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { open } from "@tauri-apps/plugin-dialog";
import { isTauri } from "@tauri-apps/api/core";
import { api, type Settings, type TranslateProvider } from "../api";
import { loadLocalModelProfiles } from "../modelPresets";
import { readFileBytes } from "../localDocFile";
import { saveOutputFile } from "../outputFiles";
import { acceptGameTextTranslation, gameTextRequest, gameTextProblem as validateGameText, createGameTextValidator, gameTextDictionary, importGameText, translateGameControls, isTextSelectionScreened, isGameTextScreened, resetGameTextScreening, gameTextScreeningVersion, restoreGameTextScreeningDrafts, restoreGameTextState, sameTextEdit, hasMessageCoreNameOverride, dialogueRepairLabels, repairMessageCoreNameLineBreak, repairMessageCorePositionPrefix, type GameTextProject, type GameTextOptions, type GameTextImportAudit, type GameTextEntry, gameTextImportPartial, gameTextNeedsSupplement, gameTextSupplementIds } from "../gameTextProject";
import { translateUnitySession, unityTranslationStats, textTranslationMatchesTarget, tagLegacyTextTargets } from "../unityTranslationSession";
import { buildUnityTranslateOptions, localTextRequestGroup, prepareUnityTranslationRequest, prepareUnityTranslationText, restoreUnityTranslationLines, UNITY_LANGUAGES } from "../unityTranslation";
import { unityTranslationQuality } from "../unityTranslationQuality";
import { clearGameTermMemory, prepareGameTerms, gameTermProblem } from "../gameTermMemory";
import { confirmedGameJapaneseSubjects, gameFormatTokens, gameJapaneseTextIssue, gameTextHasSpeaker, gameTextMatchesSource, gameTextNeedsNoTranslation, preserveTargetGameText, translateRpgSystemMessage } from "../gameDisplayText";
import { createUnityEnginePool, normalizeUnityEngines } from "../unityEnginePool";
import { engineReady, parseEngineKeys } from "../translateEngines";
import type { UnityEntry, UnityProgress, UnityEngineProgress } from "../unityOffline";
import { UnityEngineList } from "./UnityEngineList";
import { UnityTranslationProgress } from "./UnityTranslationProgress";
import { SearchHighlight } from "./SearchHighlight";
import { useGameFileDrop } from "../hooks/useGameFileDrop";
import type { GameImportSource } from "../gameImageImport";
import { mergeGameGlossary } from "../gameProjectGlossary";
import { GameProjectGlossary } from "./GameProjectGlossary";
import { GameTextEntryEditor } from "./GameTextEntryEditor";
import { GameTextManualReview } from "./GameTextManualReview";
import { createGameScenePlan, editGameScene, gameEntrySceneLocations, gameSceneKey, type GameSceneTranslation } from "../gameTextScenes";
import { canRecheckGameTextReview, gameReviewSampleRates, gameTextManuallyConfirmed, gameTextReviewQueue, outstandingGameSemanticIssues, type GameSemanticEntry, type GameTextManualReviewItem } from "../gameTextSemantics";
import { gameTextReviewPrompt, reviewGameText } from "../gameTextReview";
import { gameSystemMessageContext, semanticGameParameter } from "../gameTextParameters";
import { requestGameModelJson } from "../gameModelRequest";
import { useGameTextCommands } from "../gameTextCommands";

export type GameTextInfo = { loading?: boolean; configurationChanged: boolean; ready: boolean; count: number; selected: number; done: number; changed: number; sourcePath: string; dirty: boolean; running: boolean; state: string; translationPath: string; loadResult?: { path: string; error?: string }; messageCore?: boolean; positionRepairs?: number; target?: string };
export type GameTextHandle = { benchmark?: () => BenchmarkInput; locate?: (id: string) => void; openFailure?: (id: string) => boolean; findText?: (source: string, translation: string) => string | undefined; retryFailures?: () => void; canRetryFailures?: boolean; prepare: (forApplication?: boolean) => Promise<string | false>; leave: () => Promise<boolean>; automatic: (signal: AbortSignal, onStop?: () => void) => Promise<boolean>; stop: () => void; captureTestConfiguration: () => GameTestConfiguration["text"]; applyTestConfiguration: (preset: GameTestConfiguration["text"]) => Promise<void>; detectedSource: string };
type Props = { gamePath: string; settings: Settings; sourcePath: string; controls: HTMLElement | null; results: HTMLElement | null; batchResults?: ReactNode; visible: boolean; step: number; active: boolean; disabled: boolean; skipped:boolean; onSkip:()=>void; handle: { current: GameTextHandle | null }; onInfo: (info: GameTextInfo) => void; onBatchFailures?: (rows: BatchRow[]) => void; onBatchCorrections?: (rows: BatchRow[]) => void; onMessage: (text: string, level?: "info" | "warning" | "error" | "success") => void; testConfigurations: GameTestConfigurationAccess; testConfigurationDisabled: boolean };

const emptyTextEntries: GameTextEntry[] = [];
const textPromptRoles = ["text", "dialogue", "names", "line"] as const;

function textLanguageOptions({ source, target, onlySourceLanguage, skipTargetLanguage, screeningModel }: GameTextOptions) {
  return { source, target, onlySourceLanguage, skipTargetLanguage, screeningModel };
}

function textReviewOptions({ reviewModel, semanticReview, reviewSamplePercent }: GameTextOptions) {
  return { reviewModel, semanticReview, reviewSamplePercent };
}

function textConfigurationKeys(options: GameTextOptions, engines: ReturnType<typeof loadGameWorkflowEngines>,
  selection: GamePromptSelection, defaultLineModel: string) {
  const prompt = (role: keyof GamePromptSelection) => selection[role] || "builtin:" + role;
  const language = [options.source, options.target, options.onlySourceLanguage !== false, options.skipTargetLanguage !== false];
  const wrapMode = options.wrapMode || (options.joinLines ? "join" : "keep");
  const lineMode = options.joinLines && wrapMode !== "natural" ? options.lineMode || "local" : undefined;
  const models = [options.model, prompt("text"), options.dialogueModel || "", prompt("dialogue"), options.nameModel || "", prompt("names"),
    options.sceneAware !== false, !!options.includeContext];
  return {
    screen: configurationSignature([language, options.screeningModel ?? null, options.screeningModel !== undefined ? prompt("textScreen") : null]),
    translate: configurationSignature([options.kind, language, wrapMode, lineMode,
      lineMode === "model" ? [options.lineModel || defaultLineModel, prompt("line")] : null,
      options.kind === "engine" ? engines : models]),
    review: configurationSignature([options.reviewModel || "", options.semanticReview !== false, options.reviewSamplePercent ?? 0, prompt("textReview")]),
  };
}

function createTextRunErrors(stage: string, report: Props["onMessage"]) {
  let notified = false;
  const notify = () => {
    if (notified) return;
    notified = true;
    report(`${stage}出现错误，详情见文本翻译区域，结束后汇总`, "error");
  };
  return {
    notify,
    status: (message: string, level: "info" | "success" | "error") => level === "error" ? notify() : report(message, level),
    finish: (details: string[], outcome: string) => {
      if (!details.length) return;
      notify();
      const counts = new Map<string, number>();
      for (const detail of details) {
        const type = batchFailureType(detail);
        counts.set(type, (counts.get(type) ?? 0) + 1);
      }
      report(`${outcome}，错误共 ${details.length} 条：${[...counts].map(([type, count]) => `${type} ${count} 条`).join("，")}`, "error");
    },
  };
}

export function GameTextWorkspace({ gamePath, settings, sourcePath, controls, results, batchResults, visible, step, active, disabled, skipped, onSkip, handle, onInfo, onBatchFailures, onBatchCorrections, onMessage, testConfigurations, testConfigurationDisabled }: Props) {
  const {phase:closingPhase,show:showClosing,clear:clearClosing}=useClosingProgress();
  const promptState=useGamePromptSelection(gamePath + ":text");
  const [project, setProject] = useState<GameTextProject | null>(null), current = useRef(project); current.current = project;
  const baseline = useRef<GameTextProject | null>(null);
  const openedGame = useRef("");
  const [loadResult, setLoadResult] = useState<GameTextInfo["loadResult"]>();
  const [options, setOptions] = useState<GameTextOptions>({ kind: "llm", model: "", source: "auto", target: "zh-CN", joinLines: true, skipTargetLanguage: true, onlySourceLanguage: true });
  const [engines, setEngines] = useState(() => loadGameWorkflowEngines(promptState.scope)), [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState<GameTextOptions | null>(null);
  const [engineDraft, setEngineDraft] = useState<typeof engines | null>(null);
  const [promptDraft, setPromptDraft] = useState<GamePromptSelection>({});
  const draftOptions = draft ?? options;
  const draftEngines = engineDraft ?? engines;
  const draftSelection = { ...promptState.selection, ...promptDraft };
  const draftPromptState: typeof promptState = {
    ...promptState, selection: draftSelection,
    select: (role, id) => setPromptDraft(previous => ({ ...previous, [role]: id })),
  };
  const [running, setRunning] = useState(false), [loading, setLoading] = useState(true), [saving, setSaving] = useState(false), [dirty, setDirty] = useState(false);
  const [textPhase, setTextPhase] = useState<"translate" | "review">("translate");
  const [importingFile, setImportingFile] = useState(false);
  const [glossaryOpen, setGlossaryOpen] = useState(false);
  const [detailRequest, setDetailRequest] = useState<Pick<GameTextManualReviewItem, "entryId" | "scene"> & Partial<Pick<GameTextManualReviewItem, "issues">>>();
  useEffect(() => setDetailRequest(undefined), [gamePath, sourcePath, active, visible]);
  const reviewQueue = (value: GameTextProject) => gameTextReviewQueue(value, options, reviewable);
  const qualityPending = (value: GameTextProject) => {
    const queue = reviewQueue(value);
    return queue.unreviewed + queue.retry + queue.manual;
  };
  const latestOptions = useRef(options);
  latestOptions.current = options;
  const [configurationRevision, setConfigurationRevision] = useState(0);
  const wrapMode=options.wrapMode||(options.joinLines?"join":"keep");
  const [screened, setScreened] = useState(false);
  type ConfigurationChanges = NonNullable<NonNullable<GameTextProject["workflow"]>["configurationChanges"]>;
  const [configurationChanges, setConfigurationChangesState] = useState<ConfigurationChanges>({});
  const configurationChangesRef = useRef<ConfigurationChanges>({});
  const setConfigurationChanges = (update: ConfigurationChanges | ((previous: ConfigurationChanges) => ConfigurationChanges)) => {
    const next = typeof update === "function" ? update(configurationChangesRef.current) : update;
    configurationChangesRef.current = next;
    setConfigurationChangesState(next);
  };
  const [screenStarted, setScreenStarted] = useState(false);
  const confirmation = useGameActionConfirm(text => report(text)); const { confirm } = confirmation;
  const [textFilters, setTextFilters] = useState({ ...defaultGameTextFilters });
  useEffect(() => { setScreened(false); setScreenStarted(false); }, [gamePath, sourcePath]);
  const [importReport, setImportReport] = useState<GameTextImportAudit>();
  const [importIssues, setImportIssues] = useState<{ id: string; reason: string }[]>([]);
  useEffect(() => { setImportIssues([]); setImportReport(undefined); }, [gamePath, sourcePath]);
  const [progressFailure, setProgressFailure] = useState("");
  const [state, setState] = useState("idle"), [progress, setProgress] = useState<UnityProgress | null>(null);
  const [search, setSearch] = useState(""), [filter, setFilter] = useState("all"), [page, setPage] = useState(0), [importMode, setImportMode] = useState<"fill" | "replace">("fill");
  const [pendingLeave, setPendingLeave] = useState<((choice: "save" | "discard" | "cancel") => void) | null>(null);
  const queue = useRef<import("../unityTranslationSession").UnityTranslationQueue | null>(null);
  const controller = useRef<AbortController | null>(null), work = useRef<Promise<boolean> | null>(null), writes = useRef(Promise.resolve());
  const deploymentStop = useRef<(() => void) | undefined>(undefined);
  const stopTextStep = () => {
    if (!controller.current || controller.current.signal.aborted) return;
    controller.current.abort();
    deploymentStop.current?.();
  };
  const callbacks = useRef({ onMessage, onInfo }); callbacks.current = { onMessage, onInfo };
  const publish = (value: GameTextProject) => { current.current = value; setProject(value); };
  const saveConfiguration = async (nextOptions: GameTextOptions, changes: ConfigurationChanges) => {
    const job = writes.current.then(async () => {
      const saved = baseline.current;
      if (!saved?.sourcePath) throw new Error("请先扫描资源");
      const next = { ...saved, options: nextOptions,
        workflow: { ...saved.workflow, screened: !!saved.workflow?.screened, configurationChanges: changes } };
      await gameTextRequest("save", { gamePath, ...next });
      baseline.current = next;
      const value = current.current;
      if (value?.sourcePath === saved.sourcePath) {
        publish({ ...value, options: nextOptions,
          workflow: { ...value.workflow, screened: !!value.workflow?.screened, configurationChanges: changes } });
      }
    });
    writes.current = job.then(() => {}, () => {});
    await job;
    setConfigurationChanges(changes);
  };
  const report = (text: string, level: "info" | "warning" | "error" | "success" = "info") => callbacks.current.onMessage(text, level);
  useEffect(() => {
    if (sourcePath && openedGame.current === gamePath && current.current?.sourcePath === sourcePath) {
      setLoadResult({ path: sourcePath });
      return;
    }
    let alive = true; setLoading(true); setLoadResult(undefined); setConfigurationChanges({}); current.current = null; setProject(null); baseline.current = null; setProgress(null); setProgressFailure("");
    setDraft(null); setEngineDraft(null); setPromptDraft({});
    setEngines(loadGameWorkflowEngines(promptState.scope));
    void gameTextRequest<GameTextProject>("load", { gamePath, sourcePath }).then(value => {
      if (!alive) return;
      setConfigurationChanges(value.workflow?.configurationChanges ?? {});
      tagLegacyTextTargets(value.entries, value.options.target || "zh-CN");
      restoreGameTextScreeningDrafts(value);
      publish(value); baseline.current = value; setDirty(false); setSearch(""); setPage(0);
      const selected = value.entries.filter(entry => entry.selected);
      const selectionScreened = isGameTextScreened(value);
      const screenedIds = value.workflow?.version === gameTextScreeningVersion ? value.workflow.screenedIds ?? [] : [];
      value.workflow = { ...value.workflow, screened: selectionScreened, screenedIds };
      setScreened(selectionScreened); setScreenStarted(screenedIds.length > 0);
      const validate = createGameTextValidator(!!value.messageCore, value.options.target || "zh-CN");
      const completed = selected.filter(entry => entry.translation && !entry.error && textTranslationMatchesTarget(entry, value.options.target) && !validate(entry.source, entry.translation)).length;
      const failed = selected.filter(entry => !!entry.error).length;
      const recordedRun = stepPerformance(promptState.scope + ":text", "translate");
      const restored = restoreGameTextState(selectionScreened, selected.length, completed, failed, !!recordedRun.taskId && !recordedRun.endedAt);
      setTextPhase("translate");
      setState(restored);
      setProgress(restored !== "idle" ? { completed, total: selected.length, detail: `已恢复工程 · 有效译文 ${completed}/${selected.length} 条 · 失败 ${failed} 条` } : null);
      setProgressFailure("");
      const detected = Object.keys(value.options).length ? "" : unityLanguageScope(value.entries, "auto").language;
      const merged = gameTextProjectOptions(value.options, detected, gameAvailableModels(settings));
      baseline.current = { ...value, options: merged };
      setOptions(merged);
      setLoadResult({ path: sourcePath });
    }).catch(error => { if (alive) { const message = `读取文本工程失败：${String(error)}`; setLoadResult({ path: sourcePath, error: message }); setState("error"); setProgressFailure(message); report(message, "error"); } }).finally(() => { if (alive) { openedGame.current = gamePath; setLoading(false); } });
    return () => { alive = false; };
  }, [gamePath, sourcePath]);
  useEffect(() => () => controller.current?.abort(), []);
  const entries = project?.entries ?? emptyTextEntries;
  const messageCore = !!project?.messageCore;
  const gameTextProblem = useMemo(() => createGameTextValidator(messageCore, options.target), [gamePath, sourcePath, messageCore, options.target]);
  const detectedSource = useMemo(() => unityLanguageScope(entries, options.source).language, [entries, options.source]);
  const sourceFilter = options.onlySourceLanguage === false ? "auto" : detectedSource;
  const selected = useMemo(() => entries.filter(entry => entry.selected), [entries]);
  const failureReasons = useMemo(() => {
    const imported = new Map(importIssues.map(issue => [issue.id, issue.reason]));
    return new Map(entries.flatMap(entry => {
      const problem = entry.error || (entry.translation ? gameTextProblem(entry.source, entry.translation) : "") || imported.get(entry.id);
      return problem ? [[entry.id, problem] as const] : [];
    }));
  }, [entries, importIssues, gameTextProblem]);
  const completeSceneTranslations = (value: GameTextProject, rows: readonly GameSemanticEntry[]) => {
    if (options.kind === "engine" || options.sceneAware === false || !value.sceneTranslations?.length) return true;
    const selectedSources = new Set(rows.map(entry => entry.source));
    const positions = new Map<string, Set<string>>();
    for (const scene of value.sceneTranslations) {
      if (scene.target !== options.target || !selectedSources.has(scene.source)) continue;
      if (!scene.translation.trim() || scene.error || gameTextProblem(scene.source, scene.translation)) return false;
      const keys = positions.get(scene.source) ?? new Set<string>();
      keys.add(gameSceneKey(scene));
      positions.set(scene.source, keys);
    }
    return rows.every(entry => {
      const saved = positions.get(entry.source);
      return !saved || gameEntrySceneLocations(value, entry).every(({location}) => saved.has(gameSceneKey(location)));
    });
  };
  const reviewable = (entry: GameSemanticEntry) => !!entry.translation.trim() && !entry.error && !gameTextImportPartial(entry) &&
    textTranslationMatchesTarget(entry, options.target) && !gameTextProblem(entry.source, entry.translation);
  const bodyReadyFor = (value: GameTextProject) => {
    const rows = value.entries.filter(entry => entry.selected);
    return rows.every(reviewable) && completeSceneTranslations(value, rows);
  };
  const stats = useMemo(() => unityTranslationStats(selected.map(entry => gameTextImportPartial(entry) ? { ...entry, error: "仍有未替换原文" } : entry), gameTextProblem, gameDialogueReuseKey, options.target), [selected, gameTextProblem, options.target]);
  const partialWritable = useMemo(() => selected.filter(entry => gameTextImportPartial(entry) && entry.translation !== entry.source && !entry.error && textTranslationMatchesTarget(entry, options.target) && !validateGameText(entry.source, entry.translation, messageCore)).length, [selected, options.target, messageCore]);
  const writableChanged = stats.coverageChanged + partialWritable;
  const reviewStatus = useMemo(() => gameTextReviewQueue(project, options, reviewable), [project, options, gameTextProblem]);
  const modelReviewRemaining = reviewStatus.unreviewed + reviewStatus.retry + reviewStatus.sampled;
  const pendingQuality = reviewStatus.unreviewed + reviewStatus.retry + reviewStatus.manual;
  const validBody = !!project?.sourcePath && stats.coverageCompleted === selected.length &&
    completeSceneTranslations(project, selected);
  const bodyReady = screened && validBody;
  const bodyComplete = validBody && (screened || configurationChanges.translate === true);
  const textReady = bodyComplete && !pendingQuality;
  const reviewEnabled = options.kind !== "engine" && (options.semanticReview !== false || options.sceneAware !== false);
  const screenComplete = screened || configurationChanges.screen === true;
  const configurationChanged = configurationChanges.screen !== undefined || configurationChanges.translate !== undefined || configurationChanges.review !== undefined;

  useEffect(() => { callbacks.current.onInfo({ loading, configurationChanged, ready: textReady, count: entries.length, selected: selected.length, sourcePath: project?.sourcePath || "", done: stats.coverageCompleted, changed: writableChanged, dirty, running, state, translationPath: project?.translationPath || "", loadResult, messageCore, target: options.target, positionRepairs: project?.positionRepairs }); }, [loading, configurationChanged, textReady, entries.length, selected.length, project?.sourcePath, stats.coverageCompleted, writableChanged, dirty, running, state, project?.translationPath, loadResult, messageCore, options.target, project?.positionRepairs]);
  useEffect(() => {
    if (!onBatchFailures) return;
    onBatchFailures(project?.entries.flatMap((entry): BatchRow[] => {
      const reason = failureReasons.get(entry.id);
      return reason ? [{ id: entry.id, label: "#" + entry.id, detail: reason, kind: "text" }] : [];
    }) || []);
  }, [project?.entries, failureReasons, onBatchFailures]);
  useEffect(() => {
    onBatchCorrections?.(project?.entries.flatMap(entry => {
      if (!entry.dialogueRepairs?.length) return [];
      const labels = entry.dialogueRepairs.map(kind => dialogueRepairLabels[kind]);
      return [{ id: entry.id, label: "#" + entry.id, detail: labels.join("、"), group: labels[0], kind: "text" }];
    }) || []);
  }, [project?.entries, onBatchCorrections]);
  const targetTextIds = useMemo(() => options.screeningModel !== undefined ? new Set(project?.workflow?.skippedIds ?? []) : new Set(entries.filter(entry => !gameTextMatchesSource(entry.source, sourceFilter, entry.locale) || options.skipTargetLanguage !== false && gameTextNeedsNoTranslation(entry.source, options.target)).map(entry => entry.id)), [project?.sourcePath, project?.workflow, entries.length, sourceFilter, options.target, options.skipTargetLanguage, options.screeningModel]);
  const busy = disabled || loading || running || saving;
  const testing = useBenchmarkRunning();
  const testTitle = testing ? benchmarkBlockingReason : undefined;
  // A saved translation failure can be retried on its own even while the full
  // selection still needs screening. Screening failures still go through screening.
  const canRetryTextEntry = (entry: GameTextEntry) => screened ||
    (entry.selected && entry.error?.startsWith("译文括号或引用"));
  const persist = async (value = current.current, silent = false) => {
    if (!value?.sourcePath) throw new Error("请先在步骤 1 扫描资源");
    const timingScope = promptState.scope + ":text";
    const snapshot = measureGameWork(timingScope, "processingMs", () => ({
      ...value, options, entries: value.entries.map(entry => ({
        ...entry, importPartial: gameTextImportPartial(entry),
        error: entry.error || (entry.translation ? !gameTextImportPartial(entry) && textTranslationMatchesTarget(entry, options.target)
          ? gameTextProblem(entry.source, entry.translation)
          : validateGameText(entry.source, entry.translation, messageCore) : ""),
      })),
    }));
    const job = writes.current.then(async () => {
      snapshot.options = latestOptions.current;
      snapshot.workflow = { ...snapshot.workflow!, configurationChanges: configurationChangesRef.current };
      const result = await measureGameAsync(timingScope, "saveMs", () => gameTextRequest<{ translationPath: string }>("save", { gamePath, ...snapshot }));
      baseline.current = snapshot;
      return result.translationPath;
    });
    writes.current = job.then(() => {}, () => {});
    const path = await job;
    if (!silent) { publish(snapshot); setDirty(false); report("保存成功", "success"); }
    return path;
  };
  const save = async () => { setSaving(true); try { return await persist(); } catch (error) { report(String(error), "error"); return false as const; } finally { setSaving(false); } };
  const discard = () => { setScreened(!!baseline.current?.workflow?.screened); if (baseline.current) { publish({ ...baseline.current, options }); } setDirty(false); report("未保存的文本修改已取消"); };
  const leave = async () => {
    await writes.current;
    if (controller.current) { report("文本处理尚未结束，请先中止当前任务或等待完成", "warning"); return false; }
    if (!dirty) return true;
    const choice = await new Promise<"save" | "discard" | "cancel"> (resolve => setPendingLeave(() => resolve));
    if (choice === "cancel") return false;
    if (choice === "save") return !!await save();
    discard(); return true;
  };
  handle.current = { detectedSource,
    captureTestConfiguration: () => {
      const { model, screeningModel, dialogueModel, nameModel, reviewModel, ...currentOptions } = latestOptions.current;
      const main = model || settings.model;
      return { options: { ...currentOptions, lineMode: currentOptions.lineMode || "local", engines }, roles: captureGameTestRoles({ text: model, textScreen: screeningModel, dialogue: dialogueModel, names: nameModel, textReview: reviewModel, line: currentOptions.lineModel },
        promptState, { text: main, textScreen: screeningModel, dialogue: dialogueModel || main, names: nameModel || main, textReview: reviewModel || nameModel || main }) };
    },
    applyTestConfiguration: async preset => {
      if (testConfigurationDisabled || loading || running || saving || controller.current || !baseline.current?.sourcePath) throw new Error("请先完成文本工程读取或等待当前任务结束");
      const { engines: nextEngines, ...currentOptions } = preset.options;
      const next: GameTextOptions = { ...currentOptions, lineModel: preset.roles.line?.model, model: preset.roles.text?.model || "", dialogueModel: preset.roles.dialogue?.model,
        nameModel: preset.roles.names?.model, screeningModel: preset.roles.textScreen?.model, reviewModel: preset.roles.textReview?.model };
      const before = handle.current!.captureTestConfiguration();
      const screeningKey = (value: GameTestConfiguration["text"]) => {
        const role = value.roles.textScreen;
        return configurationSignature([value.options.source, value.options.target,
          value.options.onlySourceLanguage !== false, value.options.skipTargetLanguage !== false,
          role?.model === undefined ? null : role]);
      };
      const screenChanged = screeningKey(before) !== screeningKey(preset);
      const translateKey = (value: GameTestConfiguration["text"]) => {
        const { semanticReview: _review, reviewSamplePercent: _sample, ...options } = value.options;
        const { textScreen: _screen, textReview: _reviewRole, ...roles } = value.roles;
        return configurationSignature({ options, roles: Object.fromEntries(Object.entries(roles).map(([scene, role]) =>
          [scene, role && { ...role, model: role.model || undefined }])) });
      };
      const reviewKey = (value: GameTestConfiguration["text"]) => {
        const role = value.roles.textReview;
        return configurationSignature([value.options.semanticReview !== false, value.options.reviewSamplePercent ?? 0, { prompt: role?.prompt ?? "builtin:textReview",
          concurrency: role?.concurrency ?? 1, model: role?.model || undefined, llamaParameters: role?.llamaParameters }]);
      };
      const translateChanged = translateKey(before) !== translateKey(preset);
      const reviewChanged = reviewKey(before) !== reviewKey(preset);
      if (!screenChanged && !translateChanged && !reviewChanged) return;
      const changes = {
        ...configurationChangesRef.current,
        ...(screenChanged ? { screen: screenComplete } : {}),
        ...(translateChanged ? { translate: next.target === before.options.target && bodyComplete } : {}),
        ...(reviewChanged ? { review: next.target === before.options.target && bodyReady && !modelReviewRemaining } : {}),
      };
      await saveConfiguration(next, changes);
      setOptions(next);
      const normalizedEngines = normalizeUnityEngines(nextEngines);
      saveGameWorkflowEngines(promptState.scope, normalizedEngines);
      setEngines(normalizedEngines);
      const main = next.model || settings.model;
      applyGameTestRoles(preset.roles, promptState, { text: main, dialogue: next.dialogueModel || main, names: next.nameModel || main, textReview: next.reviewModel || next.nameModel || main });
      setDraft(null); setEngineDraft(null); setPromptDraft({});
      setConfigurationRevision(value => value + 1);
    },
    prepare: async forApplication => {
      if (controller.current || loading) return false;
      const latest = current.current;
      if (forApplication && !skipped && latest && (!bodyReadyFor(latest) || qualityPending(latest))) {
        report("请先处理勾选文本中未完成、校验失败或待复核的译文", "warning");
        return false;
      }
      return save();
    }, leave, stop: () => controller.current?.abort(), automatic: async (signal, onStop) => {
    deploymentStop.current = onStop;
    const stop = () => controller.current?.abort(); signal.addEventListener("abort", stop, { once: true });
    try {
      const project = current.current;
      if (!project?.entries.length) return true;
      if (signal.aborted || !isGameTextScreened(project) && !await automaticSteps.current.screen(true)) return false;
      if (signal.aborted) return false;
      const screenedProject = current.current;
      if (!screenedProject || !bodyReadyFor(screenedProject) && !await automaticSteps.current.run(true, false, undefined, "translate", false, true)) return false;
      return !signal.aborted && await continueRequiredReview();
    }
    finally { signal.removeEventListener("abort", stop); deploymentStop.current = undefined; }
  } };
  const closeState=useRef({leave});closeState.current={leave};
  const needsCloseGuard=dirty||running||!!project?.sourcePath;
  useEffect(() => {
    if (!needsCloseGuard || !isTauri()) return;
    let cancelled = false, unlisten: (() => void) | undefined;
    void registerAppCloseGuard(async () => {
      try {
        if(controller.current){await showClosing("正在中止文本翻译并保存已完成结果…");controller.current.abort();await work.current;}
        clearClosing();
        return await closeState.current.leave();
      } catch(error){report(`退出失败：${String(error)}`,"error");return false;}
      finally{clearClosing();}
    }).then(stop => { if (cancelled) stop(); else unlisten = stop; }).catch(error=>report(String(error),"error"));
    return () => { cancelled = true; unlisten?.(); };
  }, [needsCloseGuard,showClosing,clearClosing]);
  const editEntries = (ids: ReadonlySet<string>, patch: Partial<GameSemanticEntry>) => {
    const project = current.current;
    if (!project) return;
    setConfigurationChanges(previous => ({
      ...previous,
      ...(previous.translate !== undefined ? { translate: false } : {}),
      ...(patch.selected !== undefined && previous.screen !== undefined ? { screen: false } : {}),
    }));
    if (patch.translation !== undefined) setImportIssues(previous => previous.filter(issue => !ids.has(issue.id)));
    const saved = new Map(baseline.current?.entries.map(entry => [entry.id, entry]));
    const entries = project.entries.map(entry => {
      if (!ids.has(entry.id)) return entry;
      const original = saved.get(entry.id);
      if (patch.semanticReview?.state === "checked" && patch.semanticReview.reason === "人工确认当前译文") {
        try { return acceptGameTextTranslation({ ...entry, ...patch }, options.target, messageCore); }
        catch (error) { return { ...entry, error: error instanceof Error ? error.message : String(error) }; }
      }
      if (patch.translation === undefined) return { ...entry, ...patch };
      if (original && patch.translation === original.translation) return { ...original, selected: entry.selected };
      return { ...entry, ...patch, semanticReview: patch.semanticReview, translationTarget: options.target, error: "", importPartial: undefined };
    });
    const skippedIds = patch.selected === undefined ? project.workflow?.skippedIds :
      project.workflow?.skippedIds?.filter(id => !ids.has(id));
    const screened = project.workflow?.version === gameTextScreeningVersion &&
      isTextSelectionScreened(entries, project.workflow?.screenedIds);
    const editedSources = new Set(entries.filter(entry => ids.has(entry.id)).map(entry => entry.source));
    const sceneTranslations = patch.translation === undefined ? project.sceneTranslations : project.sceneTranslations?.filter(scene => !editedSources.has(scene.source) || scene.target !== options.target);
    const entriesChanged = entries.some(entry => {
      const original = saved.get(entry.id);
      return !original || !sameTextEdit(entry, original);
    });
    const scenesChanged = JSON.stringify(sceneTranslations) !== JSON.stringify(baseline.current?.sceneTranslations);
    const restoredSelection = patch.selected !== undefined && !entriesChanged && !scenesChanged;
    const workflow = restoredSelection ? baseline.current?.workflow
      : { ...project.workflow, supplementalIds: [...gameTextSupplementIds(project)], skippedIds, screened };
    publish({ ...project, entries, workflow, sceneTranslations });
    setScreened(!!workflow?.screened);
    setDirty(entriesChanged || scenesChanged || JSON.stringify(workflow) !== JSON.stringify(baseline.current?.workflow));
  };
  const edit = (id: string, patch: Partial<GameSemanticEntry>) => editEntries(new Set([id]), patch);
  const editScene = (scene: GameSceneTranslation) => {
    if (!current.current) return;
    const edited = editGameScene(current.current, { ...scene, error: gameTextProblem(scene.source, scene.translation) });
    publish(edited as GameTextProject); setDirty(true);
  };
  const screen = async (automatic = false) => {
    if (isBenchmarkRunning()) return false;
    if (controller.current || loading || !automatic && busy || !current.current?.entries.length) return false;
    const restored = resetGameTextScreening(current.current);
    const next = { ...restored, entries: restored.entries.map(entry => ({ ...entry })) };
    const screening = new AbortController(); controller.current = screening;
    beginGameStep(promptState.scope + ":text", "screen");
    report("开始筛选文本");
    const errors = createTextRunErrors("筛选文本", report);
    let fatalError = "";
    setConfigurationChanges(previous => previous.screen === undefined ? previous : { ...previous, screen: false });
    setScreenStarted(true); setSaving(true); setState("screening"); setProgressFailure(""); setProgress(null);
    try {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      if (screening.signal.aborted) { setState("screen-stopped"); return false; }
      const selectedEntries = next.entries.filter(entry => entry.selected);
      const invalid = selectedEntries.filter(entry => {
        if (entry.error?.startsWith(textScreeningErrorPrefix)) { entry.error = ""; return false; }
        const problem = failureReasons.get(entry.id);
        if (!problem) return false;
        entry.error = problem; return true;
      });
      if (invalid.length) errors.notify();
      const modelScreening = options.screeningModel !== undefined;
      const screeningEntries = selectedEntries.filter(entry => modelScreening || !messageCore || !hasMessageCoreNameOverride(entry.source, entry.translation));
      const repaired = modelScreening ? [] : screeningEntries.filter(entry => !entry.error && entry.translation && entry.translation !== entry.source && gameTextNeedsNoTranslation(entry.source, options.target));
      const preserved = await screenGameText(screeningEntries, {
        settings, model: options.screeningModel, prompts: promptState.selection, source: sourceFilter,
        onlySource: options.onlySourceLanguage !== false,
        target: options.target, skipTarget: options.skipTargetLanguage !== false, signal: screening.signal, onOllamaStatus: errors.status,
        onProgress: (completed, total) => {
          const failed = next.entries.filter(entry => entry.selected && entry.error).length;
          if (failed) errors.notify();
          reportGameStepItems(promptState.scope + ":text", "screen", completed, failed);
          setProgress({ completed, total, detail: "正在用大模型筛选文本", textStage: "screening", model: options.screeningModel });
          publish({ ...next, entries: [...next.entries] });
        },
      });
      for (const entry of screeningEntries)
        if (entry.translation === entry.source) entry.translationTarget = options.target;
      screening.signal.throwIfAborted();
      next.workflow = { screened: true, version: gameTextScreeningVersion,
        screenedIds: selectedEntries.map(entry => entry.id), skippedIds: selectedEntries.filter(entry => !entry.selected).map(entry => entry.id),
        supplementalIds: selectedEntries.filter(entry => entry.selected).map(entry => entry.id) };
      const succeeded = !screening.signal.aborted && !next.entries.some(entry => entry.selected && entry.error);
      const previousChanges = configurationChangesRef.current;
      if (succeeded) setConfigurationChanges(previous => ({ ...previous, screen: undefined }));
      try { await persist(next, true); }
      catch (error) { setConfigurationChanges(previousChanges); throw error; }
      publish(next); setDirty(false); setScreened(!screening.signal.aborted); setState(screening.signal.aborted ? "screen-stopped" : next.entries.some(entry => entry.selected && entry.error) ? "error" : "screened");
      const result = unityTranslationStats(selectedEntries.filter(entry => entry.selected), gameTextProblem, gameDialogueReuseKey, options.target);
      report(`筛查完成：${preserved} 条无需处理已取消勾选，${result.total - result.completed} 种原文待翻译`, "success");
      if (options.skipTargetLanguage !== false && repaired.length) report(`已将 ${repaired.length} 条目标语言原文恢复为原样，替换此前重复翻译的结果。条目：${repaired.slice(0, 20).map(entry => "#" + entry.id).join("、")}`, "warning");
      finishGameStep(promptState.scope + ":text", succeeded);
      return succeeded && !screening.signal.aborted;
    } catch (error) {
      setState(screening.signal.aborted ? "screen-stopped" : "error"); setScreened(false);
      if (!screening.signal.aborted) {
        fatalError = error instanceof Error ? error.message : String(error);
        setProgressFailure(fatalError); errors.notify();
      }
      try { await persist(next, true); publish(next); setDirty(false); }
      catch (saveError) {
        publish(next); setDirty(true);
        const detail = `筛选结果保存失败：${saveError instanceof Error ? saveError.message : String(saveError)}`;
        fatalError = fatalError ? fatalError + "，" + detail : detail;
        setProgressFailure(fatalError); setState("error"); errors.notify();
      }
      return false;
    } finally {
      errors.finish([...next.entries.filter(entry => entry.selected && entry.error).map(entry => entry.error), ...(fatalError ? [fatalError] : [])], screening.signal.aborted ? "筛选文本已中止" : "筛选文本结束");
      finishGameStep(promptState.scope + ":text"); controller.current = null; setSaving(false);
    }
  };
  const resetTranslation = async (forTranslation = false) => {
    if (busy || !current.current) return;
    const needsScreening = forTranslation && !isGameTextScreened(current.current);
    const detail = "将清除所选条目的译文、草稿、翻译统计及当前工程的目标语言术语缓存。重译时重新确认术语。";
    if (!await confirmation.ask(forTranslation ? "重新翻译" : "清理译文缓存", needsScreening ? "将先按当前配置筛选，再重新翻译。" + detail : detail)) return;
    if (needsScreening && !await screen(true)) return;
    const project = current.current;
    if (!project) return;
    const cleared = project.entries.filter(entry => entry.selected);
    if (!cleared.length) { report("当前没有需要处理的勾选文本", "warning"); return; }
    const selectionScreened = isGameTextScreened(project);
    setConfigurationChanges(previous => previous.translate === undefined ? previous : { ...previous, translate: false });
    const clearedSources = new Set(cleared.map(entry => entry.source));
    const next = { ...project, sceneTranslations: project.sceneTranslations?.filter(scene => !clearedSources.has(scene.source) || scene.target !== options.target), workflow: { ...project.workflow, screened: selectionScreened, freshTerms: true }, entries: project.entries.map(entry => entry.selected ? { ...entry, translation: "", error: "", semanticReview: undefined, layoutDraft: undefined, screeningDraft: undefined, importPartial: undefined, translationResult: undefined, rejectedTranslation: undefined } : entry) };
    if (selectionScreened && options.screeningModel === undefined) preserveTargetGameText(next.entries.filter(entry=>entry.selected),options.target,sourceFilter,options.skipTargetLanguage!==false);
    const counts = { text: cleared.filter(entry => !!entry.translation).length, drafts: cleared.filter(entry => !!entry.layoutDraft).length, errors: cleared.filter(entry => !!entry.error).length };
    setSaving(true); setState("clearing");
    setProgress({ detail: `正在清理 ${cleared.length} 条文本并保存工程：译文 ${counts.text} 条，草稿 ${counts.drafts} 条`, completed: 0, total: cleared.length });
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    try {
      clearGameTermMemory(gamePath, options.target);
      await persist(next, true); publish(next); setDirty(false);
      report(`清理完成：译文 ${counts.text} 条，排版草稿 ${counts.drafts} 条，错误记录 ${counts.errors} 条，工程术语缓存已清理；原文保留`, "success");
      clearGamePerformance(promptState.scope + ":text", ["translate", "review"]);
      setScreened(selectionScreened); setProgress(null); setState(selectionScreened ? "screened" : "idle");
      if (!selectionScreened) setScreenStarted(false);
      report(forTranslation ? "所选译文已清除" : "所选译文已清除，点击开始筛选继续");
      return true;
    } catch (error) { setState("error"); report(String(error), "error"); return false; }
    finally { setSaving(false); }
  };
  const run = async (automatic = false, failedOnly = false, entryId?: string, phase: "translate" | "review" = "translate", recheckReviewed = false, continueOnPartial = false) => {
    if (isBenchmarkRunning()) return false;
    const reviewing = phase === "review";
    if (options.kind !== "engine" && !gameAvailableModels(settings).includes(reviewing ? reviewer : options.model)) {
      report(reviewing ? "语义复核模型未配置或不可用" : "常规文本模型未配置或不可用", "warning"); return false;
    }
    const project = current.current;
    if (controller.current || loading || !project?.entries.length) return false;
    const selectionScreened = isGameTextScreened(project);
    const retryEntry = entryId ? project.entries.find(entry => entry.id === entryId) : undefined;
    const ready = selectionScreened || !!(retryEntry && canRetryTextEntry(retryEntry));
    if (!automatic && (busy || !ready)) return false;
    if (reviewing && (options.kind === "engine" || !selectionScreened)) return false;
    if (reviewing) {
      const pending = reviewQueue(project);
      if (!pending.unreviewed && !pending.retry && !pending.sampled && !(recheckReviewed && pending.reviewed)) return pending.manual === 0 && bodyReadyFor(project);
    }
    const next = { ...project, workflow: { ...project.workflow, screened: selectionScreened, supplementalIds: [...gameTextSupplementIds(project)] }, entries: project.entries.map(entry => ({ ...entry })) };
    const retryIds = entryId ? new Set([entryId]) : failedOnly ? new Set(next.entries.filter(entry => entry.selected && (entry.error || failureReasons.has(entry.id))).map(entry => entry.id)) : undefined;
    const selectedEntries = next.entries.filter(entry => retryIds ? retryIds.has(entry.id) : entry.selected);
    const sceneEnabled = options.kind !== "engine" && options.sceneAware !== false;
    const scenes = next.sceneTranslations?.filter(scene => scene.target === options.target) || [];
    const sceneSources = new Set(scenes.map(scene => scene.source));
    const confirmedSceneSources = new Set(scenes.filter(scene => gameTextManuallyConfirmed(scene, options.target)).map(scene => scene.source));
    const scenePlan = createGameScenePlan(next, selectedEntries.filter(entry => sceneEnabled
      ? !gameTextManuallyConfirmed(entry, options.target) || sceneSources.has(entry.source)
      : !gameTextManuallyConfirmed(entry, options.target) && !confirmedSceneSources.has(entry.source)), options.target, sceneEnabled);
    if (reviewing && !sceneEnabled) next.sceneTranslations = project.sceneTranslations;
    const taskEntries = reviewing ? scenePlan.entries.filter(reviewable) : scenePlan.entries;
    report(reviewing ? "开始语义复核" : failedOnly ? "开始重试失败文本" : "开始翻译文本");
    const errors = createTextRunErrors(reviewing ? "语义复核" : "翻译正文", report);
    let fatalError = "";
    let untranslatedScenes: string[] = [];
    const finishScenes = () => {
      untranslatedScenes = scenePlan.finish().map(entry => entry.error).filter(error => pendingGameScenes.test(error));
    };
    const segmenter = new UnitySegmentation();
    setConfigurationChanges(previous => previous[phase] === undefined ? previous : { ...previous, [phase]: false });
    const abort = new AbortController(); controller.current = abort; beginGameStep(promptState.scope + ":text", phase); setTextPhase(phase); setRunning(true); setState("running"); setProgressFailure(""); setProgress(null);
    publish(next); setDirty(false);
    let pool: ReturnType<typeof createUnityEnginePool> | undefined;
    const indexes = new Map(next.entries.map((entry, index) => [entry.id, index]));
    let checkpointFailed = false;
    const checkpoint = async (changes: UnityEntry[], initial = false) => {
      changes = scenePlan.checkpoint(changes).map(entry => ({ ...entry }));
      const sceneChanges = scenePlan.takeChanges();
      const savedScenes = next.sceneTranslations;
      const sceneTranslations = initial ? savedScenes || [] : sceneChanges;
      if (!initial) for (const entry of changes) {
        if (entry.translation && !entry.error && !gameTextImportPartial(entry))
          (entry as GameTextEntry).translationResult = { translation: entry.translation, target: options.target };
      }
      const entries = changes.map(entry => ({
        source: entry.source, selected: entry.selected, translation: entry.translation, error: entry.error,
        layoutDraft: entry.layoutDraft, screeningDraft: entry.screeningDraft,
        translationTarget: entry.translationTarget, layoutDraftTarget: entry.layoutDraftTarget, importPartial: gameTextImportPartial(entry), translationResult: (entry as GameTextEntry).translationResult,
        semanticReview: (entry as GameSemanticEntry).semanticReview, rejectedTranslation: entry.rejectedTranslation,
      }));
      const job = writes.current.then(async () => {
        await measureGameAsync(promptState.scope + ":text", "saveMs", () => gameTextRequest("checkpoint", {
          gamePath, sourcePath: next.sourcePath, entries, sceneTranslations, ...(initial ? { options, workflow: next.workflow, glossary: next.glossary || [], replaceSceneTranslations: true } : {}),
        }));
        const saved = baseline.current;
        if (saved?.sourcePath === next.sourcePath) {
          for (const entry of changes) saved.entries[indexes.get(entry.id)!] = entry;
          saved.sceneTranslations = savedScenes;
          if (initial) { saved.options = options; saved.workflow = next.workflow; saved.glossary = next.glossary; }
        }
        if (!initial) for (const entry of changes) {
          const live = next.entries[indexes.get(entry.id)!];
          if (live.translation === entry.translation && live.error === entry.error)
            live.translationResult = (entry as GameTextEntry).translationResult;
        }
      });
      writes.current = job.then(() => {}, () => {});
      try {
        await job;
        if (!initial) {
          const completed = new Set(changes.filter(entry => entry.translation && !entry.error && !gameTextImportPartial(entry)).map(entry => entry.id));
          if (completed.size) setImportIssues(issues => issues.filter(issue => !completed.has(issue.id)));
        }
      } catch (error) { checkpointFailed = true; throw error; }
    };
    const task = async () => {
      try {
        await writes.current;
        if (baseline.current?.sourcePath === next.sourcePath)
          baseline.current = { ...baseline.current, entries: [...baseline.current.entries] };
        let engineStats: UnityEngineProgress[] = [], currentProgress: UnityProgress | null = null;
        let last = 0;
        const reportProgress = (value: UnityProgress) => {
          currentProgress = value;
          if (value.translation)
            reportGameStepItems(promptState.scope + ":text", "translate", value.translation.processed, value.translation.failed);
          if (value.translation?.failed) errors.notify();
          if (performance.now() - last > 120 || value.completed === value.total) {
            setProgress({ ...value, engineStats }); publish({ ...next, entries: [...next.entries] }); last = performance.now();
          }
        };
        if (!reviewing) {
          measureGameWork(promptState.scope + ":text", "processingMs", () => {
            if (options.screeningModel === undefined) preserveTargetGameText(selectedEntries.filter(entry => entry.selected && !gameTextManuallyConfirmed(entry, options.target) && (!messageCore || !hasMessageCoreNameOverride(entry.source, entry.translation))),
              options.target, sourceFilter, options.skipTargetLanguage !== false);
            for (const entry of next.entries)
              if (entry.selected && entry.translation === entry.source) entry.translationTarget = options.target;
          });
          const savedEntries = new Map(baseline.current?.entries.map(entry => [entry.id, entry]));
          const dirtyEntries = next.entries.filter(entry => {
            const saved = savedEntries.get(entry.id);
            return !saved || !sameTextEdit(entry, saved);
          });
          await checkpoint(dirtyEntries, true);
        }
        abort.signal.throwIfAborted();
        const general = await api.getSettings();
        const glossary = mergeGameGlossary(general.textGlossary, next.glossary || [], options.target);
        const fixedTerms = new Map(glossary.map(term => [term.src, term.dst]));
        const residueLanguage = { target: options.target, subjects: confirmedGameJapaneseSubjects(next.entries, options.target) };
        let terminology: ReadonlyMap<string, string> = new Map();
        const contextForEntry = createGameTranslationContext(taskEntries, options.kind !== "engine" && !!options.includeContext, next.dialoguePages);
        const localProfiles = loadLocalModelProfiles();
        type Role = "text" | "dialogue" | "names" | "line";
        const llmOptions = new Map<Role, ReturnType<typeof buildUnityTranslateOptions>>();
        const getOptions = (provider: TranslateProvider, scene: Role, override?: string) => {
          const cached = !override && provider === "llm" && llmOptions.get(scene);
          if (cached) return cached;
          const model = override || (scene === "names" ? options.nameModel : scene === "dialogue" ? options.dialogueModel : "") || options.model;
          const config = buildUnityTranslateOptions(general, provider, sourceFilter, options.target, model, options.joinLines,
            !!localProfiles[model || general.model] || options.kind === "local" && !model,
            provider === "llm" ? gameTaskPrompt(scene, promptState.selection, { source: sourceFilter, target: options.target }) : undefined,
            wrapMode, { selection: promptState.selection, role: scene });
          config.glossary = glossary;
          if (!override && provider === "llm") llmOptions.set(scene, config);
          return config;
        };
        const formatLines = async (original: string, translated: string) => {
          if (options.lineMode === "ratio") return formatUnityStructure(original, translated, restoreUnityTranslationLines);
          if (options.lineMode === "wtp") {
            const texts = new Set<string>();
            planUnityStructuredLines(original, translated, (src, dst) => {
              const plan = planUnityLines(src, dst);
              if (plan.slots.length > 1) texts.add(flattenUnityLines(dst));
              return plan;
            });
            const ends = new Map<string, number[]>();
            for (const text of texts) ends.set(text, await segmenter.sentenceEnds(text, abort.signal));
            return applyUnityLineBreaks(planUnityStructuredLines(original, translated, (src, dst) =>
              planUnityLines(src, dst, undefined, ends.get(flattenUnityLines(dst)))));
          }
          if (options.lineMode === "model") {
            const plan = planUnityStructuredLines(original, translated, planUnityLines);
            if (!plan.breaks.length) return translated;
            const config = getOptions("llm", "line", options.lineModel || general.model);
            const response = await translateGameWithOllama(unityLineModelInput(original, plan), { signal: abort.signal }, {
              ...config, ...(reviewing ? { performanceStep: phase } : {}), prompt: gameTaskPrompt("line", promptState.selection) + "\n" + UNITY_LINE_MODEL_PROMPT, autoChunk: false
            }, errors.status);
            if (!response.ok) throw new Error(response.error || "断行失败");
            return parseUnityLineModel(plan, response.translation);
          }
          return wrapGameTextToSource(original, translated);
        };
        if (!reviewing) {
          if (options.kind !== "engine") {
            const roles: Role[] = ["text", "dialogue", "names"];
            const connections = roles.map(role => getOptions("llm", role)).flatMap(connection =>
              connection.llmConcurrency && connection.llmConcurrency > 1 ? [{ connection, lanes: connection.llmConcurrency }] : []);
            await prepareGameOllamaModels(connections, abort.signal, errors.status);
          }
          const requestGroup = options.kind === "engine" || !options.dialogueModel
            ? undefined : localTextRequestGroup(getOptions("llm", "text"), getOptions("llm", "dialogue"));
          const request = async (provider: TranslateProvider, text: string, nameContext?: string, entry?: UnityEntry, termInstruction?: string) => {
            const input = messageCore ? repairMessageCoreNameLineBreak(repairMessageCorePositionPrefix(text)) : text;
            const scene = nameContext ? "names" : isGameDialogue(input, entry) ? "dialogue" : "text";
            const primary = getOptions(provider, scene);
            const preserveDialogueLines = provider === "llm" && scene === "dialogue" && wrapMode !== "natural";
            const signal = provider === "llm" ? abort.signal : AbortSignal.any([abort.signal, AbortSignal.timeout(30000)]);
            const saved = entry?.rejectedTranslation;
            if (saved && (failedOnly || entryId) && (!saved.target || saved.target === options.target) &&
                ![...fixedTerms.keys(), ...terminology.keys()].some(term => input.includes(term))) {
              const recovered = recoverGameTextCandidate(input, saved.text, wrapMode, gameTextProblem, residueLanguage);
              if (recovered !== undefined) return recovered;
            }
            const retrySingleLine = provider === "llm" && /译文排版失败：原文为单行/u.test(entry?.error || "");
            return translateGameControls(input, async (protectedText, originalContext, retryReason, repairInstruction, omitReferenceContext) => {
              const config = primary;
              try {
                const instruction = [repairInstruction ?? termInstruction, retrySingleLine ? "此条译文必须只有一行。保留原文控制符，只输出译文正文。" : undefined].filter(Boolean).join("\n");
                const context = provider === "llm" ? gameTranslationRetry(contextForEntry(entry, nameContext, originalContext), retryReason, config.prompt,
                  instruction || undefined, omitReferenceContext || retrySingleLine) : {};
                const response = await translateGameWithOllama(prepareUnityTranslationRequest(protectedText, options.joinLines && wrapMode !== "natural"), { signal }, { ...config, ...context, autoFallback: false, ...((nameContext || retryReason) && canDisableOllamaNameThinking(config) ? { ollamaReasoningOff: true } : {}) }, errors.status);
                if (!response.ok) throw Object.assign(new Error(response.error || response.code || "翻译失败"), { code: response.code });
                // The protected request already carries the original display breaks as tokens.
                return preserveDialogueLines && !/[\r\n]/.test(protectedText) && /[\r\n]/.test(response.translation)
                  ? prepareUnityTranslationText(response.translation)
                  : response.translation;
              } catch (error) {
                abort.signal.throwIfAborted();
                if (provider !== "llm") throw error;
                throw new Error(`${config.model || provider}：${signal.reason?.name === "TimeoutError" ? "请求超时" : error instanceof Error ? error.message : String(error)}`);
              }
            }, options.target, options.screeningModel === undefined ? sourceFilter : "auto", terminology,
            options.screeningModel === undefined && options.skipTargetLanguage !== false, preserveDialogueLines, provider === "llm", fixedTerms,
            provider === "llm" && !nameContext, residueLanguage.subjects);
          };
          if (options.kind === "engine") pool = createUnityEnginePool(engines.filter(row => engineReady(parseEngineKeys(general.translateEngineKeys), row.id)), abort.signal, request, { timingScope: promptState.scope + ":text", onStats: value => { engineStats = value; if (currentProgress) setProgress({ ...currentProgress, engineStats }); } });
          const preparedTerms = await prepareGameTerms(taskEntries, next.entries, options.target, glossary,
            (name, context, instruction) => options.kind !== "engine" ? request("llm", name, context, undefined, instruction) : pool!.translate(name), abort.signal,
            (detail, completed, total) => setProgress({ detail, completed, total, textStage: "names", model: options.kind !== "engine" ? options.nameModel || options.model : undefined }), gamePath, !next.workflow.freshTerms);
          terminology = preparedTerms.terms;
          for (const entry of taskEntries) {
            if (gameTextManuallyConfirmed(entry, options.target)) continue;
            const translation = fixedTerms.get(entry.source.trim());
            if (translation === undefined) continue;
            entry.translation = translation; entry.translationTarget = options.target; entry.error = ""; entry.semanticReview = undefined; delete entry.rejectedTranslation;
          }
          const partialValues = new Map(next.entries.filter(entry => gameTextImportPartial(entry)).map(entry => [entry.source, entry.translation]));
          await translateUnitySession(taskEntries, new Map(), { onQueue: value => { queue.current = value; }, signal: abort.signal, concurrency: options.kind === "engine" ? Math.max(1, pool!.concurrency) : options.kind === "local" || [options.model || general.model, options.nameModel, options.dialogueModel].some(model => model && loadLocalModelProfiles()[model]) ? 8 : 16, references: taskEntries,
            translate: (text, entry) => {
              const systemTranslation = translateRpgSystemMessage(entry, options.target);
              if (systemTranslation !== undefined) return Promise.resolve(systemTranslation);
              return options.kind !== "engine" ? request("llm", text, undefined, entry) : pool!.translate(text, entry?.id);
            },
            format: wrapMode === "natural" ? repairGameNaturalLines : options.joinLines ? formatLines : undefined,
            preserveLayout: wrapMode === "natural" ? undefined : options.kind !== "engine" ? isGameDialogue : options.joinLines ? undefined : gameTextHasSpeaker,
            timingScope: promptState.scope + ":text", requestGroup,
            key: gameDialogueReuseKey, targetLanguage: options.target, entryProblem: entry => gameTermProblem(entry.source, preparedTerms.issues),
            retainDraft: wrapMode === "natural",
            retainRejectedTranslation: true,
            canReuseTranslation: entry => !gameTextImportPartial(entry),
            canReuseDraft: (source, translation) => partialValues.get(source) !== translation,
            onValidated: entry => Object.assign(entry, acceptGameTextTranslation(entry as GameTextEntry, options.target, messageCore)),
            validate: gameTextProblem, persist: checkpoint,
            progress: reportProgress,
          });
        } else {
          const candidates = options.semanticReview === false ? taskEntries.filter(entry => entry.sceneContextPending ||
            recheckReviewed && canRecheckGameTextReview(entry, options.target)) : taskEntries;
          const result = await reviewGameText(candidates, { target: options.target, terms: next.glossary || [], signal: abort.signal, leaveUncertainForManualReview: true, recheckReviewed,
            samplePercent: options.semanticReview !== false ? options.reviewSamplePercent : undefined,
            buildPrompt: items => gameTextReviewPrompt(gameTaskPrompt("textReview", promptState.selection, { source: sourceFilter, target: options.target }),
              options.target, items, glossary, contextForEntry, entry => [gameSystemMessageContext(entry.rpgSystemMessage),
                ...new Set([...entry.source.matchAll(gameFormatTokens())].map(match => `${match[0]}：${semanticGameParameter(match[0])}`))].filter(Boolean)),
            request: (items, prompt) => requestGameModelJson(general, reviewer, prompt, abort.signal, undefined, "game-text", errors.status, { selection: promptState.selection, role: "textReview", reviewItems: items }),
            validate: gameTextProblem, format: wrapMode === "natural" ? validateGameNaturalLines : options.joinLines ? formatLines : undefined,
            persist: async changes => {
              for (const entry of changes) if (entry.semanticReview?.state === "checked" || entry.semanticReview?.state === "changed") {
                Object.assign(entry, acceptGameTextTranslation(entry as GameTextEntry, options.target, messageCore));
              }
              await checkpoint(changes);
            },
            progress: (completed, total, detail) => {
              reportGameStepItems(promptState.scope + ":text", phase, completed);
              setProgress({ completed, total, detail }); publish({ ...next, entries: [...next.entries] });
            },
          });
          const remaining = reviewQueue(next);
          reportGameStepItems(promptState.scope + ":text", phase, result.total, remaining.retry);
          if (remaining.manual || remaining.retry) report(`语义复核本轮完成，已处理 ${result.total} 条，修订 ${result.changed} 条，待人工确认 ${remaining.manual} 条，待重试 ${remaining.retry} 条`, "warning");
        }
        abort.signal.throwIfAborted();
        finishScenes();
        if (next.workflow.freshTerms && next.entries.every(entry => !entry.selected || !!entry.translation && !entry.error && !gameTextImportPartial(entry)))
          next.workflow = { ...next.workflow, freshTerms: false };
        const failed = taskEntries.filter(entry => entry.error);
        const pending = qualityPending(next);
        const bodyValid = bodyReadyFor(next);
        const completed = !failed.length && (reviewing ? !pending : bodyValid);
        const previousChanges = configurationChangesRef.current;
        if (completed) setConfigurationChanges(previous => ({ ...previous, [phase]: undefined }));
        try { await persist(next, true); }
        catch (error) { setConfigurationChanges(previousChanges); checkpointFailed = true; throw error; }
        publish({ ...next, entries: [...next.entries] }); setDirty(false);
        if (abort.signal.aborted) { setState("stopped"); return false; }
        setState(!bodyValid || failed.length || untranslatedScenes.length ? "error" : pending ? "review" : "done");
        if (completed) report(reviewing ? "语义复核完成" : "正文翻译完成", "success");
        finishGameStep(promptState.scope + ":text", completed);
        return completed || (!reviewing && continueOnPartial && !abort.signal.aborted);
      } catch (error) {
        finishScenes();
        if (!checkpointFailed) try { await persist(next, true); } catch { checkpointFailed = true; }
        publish({ ...next, entries: [...next.entries] }); setDirty(checkpointFailed || !abort.signal.aborted); setState(abort.signal.aborted && !checkpointFailed ? "stopped" : "error");
        const detail = error instanceof Error ? error.message : String(error);
        if (!abort.signal.aborted || checkpointFailed) {
          fatalError = detail; setProgressFailure(detail); errors.notify();
        } else report((reviewing ? "语义复核" : "文本翻译") + "已中止，已完成结果保留", "warning");
        return false;
      } finally {
        const outcome = reviewing ? "语义复核" : "文本翻译";
        errors.finish([...taskEntries.filter(entry => entry.error).map(entry => entry.error),
          ...(abort.signal.aborted || reviewing ? [] : untranslatedScenes), ...(fatalError ? [fatalError] : [])], outcome + (abort.signal.aborted ? "已中止" : "结束"));
        segmenter.dispose(); finishGameStep(promptState.scope + ":text"); pool?.dispose(); controller.current = null; setRunning(false); work.current = null;
      }
    };
    work.current = task(); return await work.current;
  };
  const continueRequiredReview = async () => {
    const latest = current.current;
    if (!latest) return false;
    const pending = reviewQueue(latest);
    if (pending.unreviewed || pending.retry || pending.sampled) {
      if (!await automaticSteps.current.run(true, false, undefined, "review")) return false;
    }
    return !pending.manual && !!current.current && bodyReadyFor(current.current);
  };
  const runAndReview = async (automatic = false, failedOnly = false, entryId?: string) =>
    await run(automatic, failedOnly, entryId, "translate", false, true) && await continueRequiredReview();
  const runBodyGroup = async () => {
    if (!current.current || busy) return;
    if (!isGameTextScreened(current.current) && !await screen(true)) return;
    const latest = current.current;
    if (latest && !bodyReadyFor(latest)) await automaticSteps.current.run(true);
  };
  const retranslate = async () => {
    if (!current.current?.entries.some(entry => entry.selected) || translationBlockedReason) return;
    if (await resetTranslation(true)) await runAndReview(true);
  };
  const importFile = async (file: GameImportSource, mode = importMode) => {
    const importing = current.current;
    if (!importing) return;
    setSaving(true); setImportingFile(true);
    try {
      const contents = new TextDecoder("utf-8", { fatal: true }).decode(typeof file === "string" ? await readFileBytes(file) : await file.arrayBuffer());
      if (current.current !== importing) throw new Error("工程已更新，请重新导入");
      const value = importGameText(importing.entries, contents, /\.csv$/i.test(typeof file === "string" ? file : file.name), mode, messageCore, options.source === "auto" ? detectedSource : options.source);
      setImportIssues(value.issues); setImportReport(value.audit);
      const previous = new Map(importing.entries.map(entry => [entry.id, entry]));
      const entries = value.entries.map(entry => entry !== previous.get(entry.id) ? { ...entry, semanticReview: undefined, rejectedTranslation: undefined, translationTarget: entry.translation ? options.target : undefined } : entry);
      const changedSources = new Set(entries.filter(entry => entry !== previous.get(entry.id)).map(entry => entry.source));
      membership.current = null;
      publish(resetGameTextScreening({ ...importing, entries, sceneTranslations: importing.sceneTranslations?.filter(scene => !changedSources.has(scene.source) || scene.target !== options.target) }));
      setScreened(false); setScreenStarted(false); setDirty(true); setState("idle"); setProgress(null);
      const parts = ["已应用 " + value.changed + " 条译文"];
      if (value.reassembled) parts.push("重组或还原控制符 " + value.reassembled + " 条");
      if (value.fragmentMatched) parts.push("其中按参数片段匹配 " + value.fragmentMatched + " 条");
      if (value.audit.partialEntries.length) parts.push("其中部分替换 " + value.audit.partialEntries.length + " 条，未匹配原文保留");
      if (value.audit.displayControlsRestored) parts.push("恢复显示控制符 " + value.audit.displayControlsRestored + " 条");
      if (value.audit.retainedFragments.length) parts.push("保留原样片段 " + value.audit.retainedFragments.length + " 条");
      if (value.issues.length) parts.push(value.issues.length + " 条未通过，详情见「批量结果」");
      if (value.audit.filePartiallyUsed) parts.push("文件部分应用 " + value.audit.filePartiallyUsed + " 条");
      parts.push("文件未使用 " + value.audit.fileUnused + " / " + value.audit.fileTotal + " 条", "工程缺译 " + value.audit.missingEntries.length + " 条");
      report(parts.join("，") + (value.changed ? "，请保存修改" : ""), value.issues.length ? "error" : value.audit.fileUnused || value.audit.partialEntries.length ? "warning" : "success");
      return {changed:value.changed,errors:value.issues.length,partial:value.audit.partialEntries.length,unused:value.audit.fileUnused,preview:false};
    } finally { setSaving(false); setImportingFile(false); }
  };
  const downloadImportReport = async () => {
    if (!importReport) return;
    try {
      const path = await saveOutputFile("译文导入明细.json", new TextEncoder().encode(JSON.stringify(importReport, null, 2)), ["json"], "导入明细", "text", gamePath);
      if (path) report("导入明细已导出", "success");
    } catch (error) { report(String(error), "error"); }
  };
  const root = useRef<HTMLElement>(null);
  const drop = useGameFileDrop({ root, active: active && visible && !busy, busy: importingFile, match: (_target, names) => names.length === 1 && /\.(json|csv)$/i.test(names[0]) ? root.current : null, label: () => "松开以导入翻译文件", drop: async file => { if (await leave()) await importFile(file); }, error: text => report(text, "error") });
  const pickImport = async (mode: "fill"|"replace") => { try { if (!await leave()) return; setImportMode(mode); const path = await open({ defaultPath: gamePath, multiple: false, filters: [{ name: "翻译文件", extensions: ["json", "csv"] }] }); if (typeof path === "string") await importFile(path,mode); } catch (error) { report(String(error), "error"); } };
  const download = async (range:"all"|"filtered"|"scenes") => { try {
    if (range === "scenes") {
      const scenes = project?.sceneTranslations?.filter(scene => scene.target === options.target)
        .map(({ rejectedTranslation: _rejected, ...scene }) => scene) ?? [];
      const path = await saveOutputFile("text-scenes.json", new TextEncoder().encode(JSON.stringify({ version: 1, target: options.target, entries: scenes }, null, 2)), ["json"], "场景译文", "text", gamePath);
      if (path) report("场景译文已导出", "success");
      return;
    }
    const path = await saveOutputFile("游戏译文.json", new TextEncoder().encode(JSON.stringify(gameTextDictionary(range==="all"?entries:filtered, true, options.target), null, 2)), ["json"], "MTool JSON", "text", gamePath); if (path) report(project?.sceneTranslations?.length ? "通用译文已导出；不同场景的译文请另行下载场景译文。软件生成补丁时会自动使用场景译文。" : "译文已导出", "success"); } catch (error) { report(String(error), "error"); } };
  const qualityCache = useMemo(() => new WeakMap<UnityEntry, { translation: string; warnings: string[] }>(), [options.target]);
  const qualityIssues = useMemo(() => {
    const ids = new Set<string>();
    if (!textFilters.quality && filter !== "quality") return ids;
    const pendingScenes = new Set(project?.sceneTranslations?.filter(scene => scene.target === options.target && !scene.error && scene.translation.trim() &&
      (!scene.contextKnown || scene.semanticReview?.state === "uncertain" || scene.semanticReview?.state === "failed")).map(scene => scene.source));
    for (const entry of entries) {
      if (failureReasons.has(entry.id) || !entry.translation.trim()) continue;
      let cached = qualityCache.get(entry);
      if (!cached || cached.translation !== entry.translation) {
        const warnings = unityTranslationQuality(entry.source, entry.translation, options.target);
        const residue = gameJapaneseTextIssue(entry.source, entry.translation, options.target);
        if (residue) warnings.push(residue);
        const repeatedText = /([\p{Script=Han}]{3,8})\1/u;
        if (options.target.startsWith("zh") && entry.source !== entry.translation &&
          repeatedText.test(entry.translation.replace(gameFormatTokens(), "")) &&
          !repeatedText.test(entry.source.replace(gameFormatTokens(), ""))) warnings.push("译文有连续重复的文字，请核对译名或术语");
        cached = { translation: entry.translation, warnings };
        qualityCache.set(entry, cached);
      }
      if (cached.warnings.length || outstandingGameSemanticIssues(entry, options.target, project?.glossary).length || pendingScenes.has(entry.source)) ids.add(entry.id);
    }
    return ids;
  }, [entries, failureReasons, options.target, qualityCache, textFilters.quality, filter, project?.glossary, project?.sceneTranslations]);
  const membership = useRef<{ key: string; ids: Set<string> } | null>(null);
  const supplementalIds = useMemo(() => gameTextSupplementIds(project ?? {}), [project?.workflow]);
  const matched = useMemo(() => {
    const key = `${search}\n${filter}\n${options.target}\n${JSON.stringify(textFilters)}`;
    if (dirty && membership.current?.key === key) return entries.filter(entry => membership.current!.ids.has(entry.id));
    const rows = entries.filter(entry => matchesGameTextFilters(textFilters, entry.selected, !(textFilters.pending && textFilters.failed && textFilters.done) && !!entry.translation && !gameTextImportPartial(entry) && !failureReasons.has(entry.id), failureReasons.has(entry.id), qualityIssues.has(entry.id), targetTextIds.has(entry.id), (supplementalIds.has(entry.id) || failureReasons.has(entry.id) || gameTextNeedsSupplement(entry, options.target, sourceFilter, options.skipTargetLanguage !== false, messageCore))) && (filter === "all" || filter === "target" && targetTextIds.has(entry.id) || filter === "quality" && qualityIssues.has(entry.id) || filter === "unfinished" && (failureReasons.has(entry.id) || !entry.translation || !!gameTextImportPartial(entry))) && (!search || `#${entry.id}\n${entry.source}\n${entry.translation}\n${entry.file}`.toLowerCase().includes(search.toLowerCase())));
    membership.current = { key, ids: new Set(rows.map(entry => entry.id)) }; return rows;
  }, [entries, search, filter, dirty, targetTextIds, qualityIssues, textFilters, gameTextProblem, failureReasons, options.target, sourceFilter, options.skipTargetLanguage, messageCore, supplementalIds]);
  const filtered = useMemo(() => limitGameText(matched, textFilters.limit), [matched, textFilters.limit]);
  const checkedCount = filtered.reduce((count, entry) => count + Number(entry.selected), 0);
  const hasMixedSelection = checkedCount > 0 && checkedCount < filtered.length;
  const pages = Math.max(1, Math.ceil(filtered.length / 40)), visiblePage = Math.min(page, pages - 1), rows = filtered.slice(visiblePage * 40, (visiblePage + 1) * 40);
  const [rowJump, setRowJump] = useState<{ id: string; sequence: number } | null>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const locateEntry = (id: string) => {
    let index = filtered.findIndex(entry => entry.id === id);
    if (index < 0) {
      index = entries.findIndex(entry => entry.id === id);
      if (index < 0) return;
      membership.current = null;
      setSearch(""); setFilter("all"); setTextFilters({ ...defaultGameTextFilters });
    }
    setPage(Math.floor(index / 40));
    setRowJump(previous => ({ id, sequence: (previous?.sequence || 0) + 1 }));
  };
  useEffect(() => {
    if (!rowJump) return;
    const row = tableRef.current?.querySelector<HTMLTableRowElement>("tr[data-entry-id='" + CSS.escape(rowJump.id) + "']");
    row?.scrollIntoView({ block: "center", inline: "nearest" });
    row?.focus({ preventScroll: true });
    const timer = window.setTimeout(() => setRowJump(previous => previous === rowJump ? null : previous), 2200);
    return () => window.clearTimeout(timer);
  }, [rowJump]);
  const changeView = async (change: () => void) => { if (!dirty || running || await leave()) { membership.current = null; change(); setPage(0); } };
  const detailEntry = detailRequest && entries.find(entry => entry.id === detailRequest.entryId);
  const openManualReview = (item: GameTextManualReviewItem) => {
    locateEntry(item.entryId);
    setDetailRequest(item);
  };
  const models = gameAvailableModels(settings);
  const benchmarkWorkload = useRef({ entries, selected, dialoguePages: project?.dialoguePages });
  benchmarkWorkload.current = { entries, selected, dialoguePages: project?.dialoguePages };
  const benchmark = (): BenchmarkInput => ({
    scope: promptState.scope, screenModel: options.screeningModel, getWorkload: () => benchmarkWorkload.current, models, onMessage: report,
    current: { source: sourceFilter, target: options.target, wrap: wrapMode, includeContext: !!options.includeContext,
      glossary: project?.glossary, semanticReview: options.semanticReview, sceneAware: options.sceneAware, reviewModel: options.reviewModel,
      skipTarget: options.skipTargetLanguage !== false, engines, prompts: promptState.selection,
      modelIds: {text:options.kind === "engine" ? "" : options.model, dialogue:options.dialogueModel || "", names:options.nameModel || ""} },
  });
  if (handle.current) {
    handle.current.benchmark = benchmark;
    handle.current.locate = locateEntry;
    handle.current.openFailure = id => {
      const entry = entries.find(value => value.id === id);
      if (!active || !visible || !project || !entry || !entry.error && !entry.rejectedTranslation) return false;
      locateEntry(id);
      setDetailRequest({ entryId: id });
      return true;
    };
    handle.current.findText = (source, translation) => {
      const matches = entries.filter(entry => entry.source === source && entry.translation === translation);
      return matches.length === 1 ? matches[0].id : undefined;
    };
    handle.current.canRetryFailures = !busy && screened;
    handle.current.retryFailures = () => { if (!busy && screened) void runAndReview(false, true); };
  }
  useGameTextCommands({
    scope: active && gamePath ? "embedded:" + gamePath : undefined,
    ready: !!project?.sourcePath && openedGame.current === gamePath && !loading && loadResult?.path === sourcePath && !loadResult.error,
    target: options.target, dirty, busy: busy || testing || !!detailRequest || glossaryOpen,
    project: () => current.current, validate: gameTextProblem, problem: entry => failureReasons.get(entry.id) || entry.error,
    select: (ids, selected) => { membership.current = null; editEntries(ids, { selected }); },
    edit, editScene, save, import: importFile,
    retry: async entry => {
      if (!canRetryTextEntry(entry)) throw new Error("请先完成文本筛选");
      if (options.kind !== "engine" && !models.includes(options.model)) throw new Error("常规文本模型未配置或不可用");
      await runAndReview(false, true, entry.id);
      const updated = current.current?.entries.find(row => row.id === entry.id);
      if (!updated || !reviewable(updated)) throw new Error(updated?.error || "条目尚未通过译文校验");
    },
  });
  const textCleanupAvailable = !!stepPerformance(promptState.scope + ":text", "translate").taskId ||
    selected.some(entry => entry.layoutDraft || entry.rejectedTranslation || entry.error || (entry.translation && entry.translation !== entry.source));
  const clearScreen = async () => {
    if (busy || !current.current || !await confirmation.ask("清理筛选及后续结果", "清除筛选状态、译文、排版草稿及当前工程的目标语言术语缓存，保留原文。")) return;
    setConfigurationChanges(previous => Object.fromEntries(Object.entries(previous).filter(([,value]) => value !== undefined).map(([key]) => [key, false])));
    setSaving(true); setState("clearing");
    setProgress({ completed: 0, total: current.current.entries.length, detail: "正在清理全部文本的筛选状态、译文和草稿…" });
    try {
      await writes.current;
      const next = resetGameTextScreening({ ...current.current, sceneTranslations: [], workflow: { ...current.current.workflow, screened: false, freshTerms: true }, entries: current.current.entries.map(entry => ({ ...entry, translation: "", error: "", semanticReview: undefined, layoutDraft: undefined, screeningDraft: undefined, importPartial: undefined, translationResult: undefined, rejectedTranslation: undefined })) });
      clearGameTermMemory(gamePath, options.target);
      await persist(next,true);
      const saved = await gameTextRequest<GameTextProject>("load", { gamePath, sourcePath: next.sourcePath });
      if (saved.entries.some(entry => entry.translation || entry.layoutDraft || entry.screeningDraft || entry.error || entry.rejectedTranslation)) throw new Error("清理后仍存在文本结果，工程未恢复为空，请重试");
      publish(saved); baseline.current = saved; setDirty(false); setProgressFailure("");
      setScreened(false); setScreenStarted(false); setProgress(null); setState("idle");
      setImportIssues([]); setImportReport(undefined);
      clearGamePerformance(promptState.scope + ":text", ["screen", "translate", "review"]);
      report("筛选及后续译文、排版草稿、工程术语缓存已清理", "success");
    } catch(error) { setState("error"); report(String(error), "error"); }
    finally { setSaving(false); }
  };
  const screenableCount = selected.length + (project?.workflow?.skippedIds?.length ?? 0);
  const screeningProgress = !screenComplete || ["screening", "screen-stopped", "screened"].includes(state);
  const currentPhase = screeningProgress ? "screen" : textPhase;
  const activeComplete = currentPhase === "screen" ? screenComplete : currentPhase === "translate" ? bodyComplete : textReady;
  const reviewer = options.reviewModel || options.nameModel || options.model;
  const translationBlockedReason = !selected.length ? "正文翻译需要至少勾选一条文本"
    : !screened && !bodyComplete ? "请先筛选当前勾选的文本"
      : options.kind !== "engine" && !models.includes(options.model) ? "常规文本模型未配置或不可用" : undefined;
  const recheckReview = reviewStatus.reviewed > 0 && !modelReviewRemaining;
  const reviewBlockedReason = !screened ? "请先筛选当前勾选的文本"
    : !models.includes(reviewer) ? "语义复核模型未配置或不可用"
      : !modelReviewRemaining && !recheckReview ? "当前没有通过校验的待复核译文" : undefined;
  const startReview = () => void run(false, false, undefined, "review", recheckReview);
  const reviewManualOnly = reviewStatus.manual > 0 && modelReviewRemaining === 0;
  const reviewHasStarted = !!stepPerformance(promptState.scope + ":text", "review").taskId;
  const reviewStateLabel = !reviewEnabled ? "已关闭" : !screened ? undefined
    : reviewManualOnly ? `复核完成 · ${reviewStatus.manual} 条待人工确认`
      : reviewStatus.retry ? `${reviewStatus.unreviewed ? "" : "本轮结束 · "}${reviewStatus.retry} 条待重试` : modelReviewRemaining ? "待复核" : undefined;
  const automaticSteps = useRef({ screen, run });
  automaticSteps.current = { screen, run };

  const [, refreshElapsed] = useState(0);
  useEffect(() => {
    const refresh = () => refreshElapsed(value => value + 1);
    window.addEventListener("llmchat-game-performance", refresh);
    const timer = running || state === "screening" ? window.setInterval(refresh, 1000) : undefined;
    return () => {
      window.removeEventListener("llmchat-game-performance", refresh);
      window.clearInterval(timer);
    };
  }, [running, state]);
  const elapsedLabel = gameDuration(stepPerformance(promptState.scope + ":text", currentPhase).elapsedMs);
  const progressLabel = loading ? "正在读取" : state === "clearing" ? "正在清理"
    : state === "screening" ? "正在筛选" : state === "screen-stopped" || state === "stopped" ? "已中止"
    : running ? "正在处理"
    : state === "error" ? progressFailure ? "失败" : "有条目失败" : activeComplete ? "已完成" : currentPhase === "review" && pendingQuality ? reviewStateLabel ?? "待复核" : "待开始";
  const fallbackCompleted = currentPhase === "screen" ? 0 : currentPhase === "translate" ? stats.completed : 0;
  const fallbackTotal = currentPhase === "screen" ? selected.length : currentPhase === "translate" ? stats.total : 0;
  const progressTotal = currentPhase === "screen" && screenComplete ? selected.length : progress?.total ?? fallbackTotal;
  const progressCompleted = currentPhase === "screen" && screenComplete ? progressTotal : progress?.completed ?? fallbackCompleted;
  const percent = progressTotal ? Math.min(100, Math.floor(progressCompleted / progressTotal * 100)) : activeComplete ? 100 : 0;
  const draftWrapMode = draftOptions.wrapMode || (draftOptions.joinLines ? "join" : "keep");
  const configuration = textConfigurationKeys(draftOptions, draftEngines, draftSelection, settings.model);
  const appliedConfiguration = textConfigurationKeys(options, engines, promptState.selection, settings.model);
  const saveDraftConfiguration = async (steps: readonly string[]) => {
    const screening = steps.includes("screen") && configuration.screen !== appliedConfiguration.screen;
    const translating = steps.includes("translate") && configuration.translate !== appliedConfiguration.translate;
    const reviewing = steps.includes("review") && configuration.review !== appliedConfiguration.review;
    if (!screening && !translating && !reviewing) return;
    const roles: (keyof GamePromptSelection)[] = [];
    if (screening) roles.push("textScreen");
    if (translating) roles.push(...textPromptRoles);
    if (reviewing) roles.push("textReview");
    const nextOptions = {
      ...(translating ? { ...draftOptions, screeningModel: options.screeningModel, ...textReviewOptions(options) } : options),
      ...(screening ? textLanguageOptions(draftOptions) : {}),
      ...(reviewing ? textReviewOptions(draftOptions) : {}),
    };
    const nextSelection = { ...promptState.selection };
    for (const role of roles) nextSelection[role] = draftSelection[role];
    const changes = {
      ...configurationChangesRef.current,
      ...(screening ? { screen: screenComplete } : {}),
      ...(translating || nextOptions.target !== options.target ? { translate: nextOptions.target === options.target && bodyComplete } : {}),
      ...(reviewing ? { review: nextOptions.target === options.target && bodyReady && !modelReviewRemaining } : {}),
    };
    setSaving(true);
    try {
      await saveConfiguration(nextOptions, changes);
      setOptions(nextOptions);
      if (translating && nextOptions.kind === "engine" && configurationSignature(draftEngines) !== configurationSignature(engines)) {
        saveGameWorkflowEngines(promptState.scope, draftEngines);
        setEngines(draftEngines);
        setEngineDraft(null);
      }
      for (const role of roles) promptState.select(role, nextSelection[role] || "builtin:" + role);
      setPromptDraft(previous => Object.fromEntries(Object.entries(previous).filter(([role]) => !roles.some(item => item === role))));
    } finally {
      setSaving(false);
    }
  };
  const restoreConfiguration = (step: string) => {
    if (step === "screen") {
      setDraft({ ...draftOptions, ...textLanguageOptions(options) });
    } else if (step === "review") {
      setDraft({ ...draftOptions, ...textReviewOptions(options) });
    } else {
      setDraft({ ...options, screeningModel: draftOptions.screeningModel, ...textReviewOptions(draftOptions) });
      setEngineDraft(null);
    }
    const roles = step === "screen" ? ["textScreen"] as const : step === "review" ? ["textReview"] as const : textPromptRoles;
    setPromptDraft(previous => Object.fromEntries(Object.entries(previous).filter(([role]) => !roles.some(item => item === role))));
  };
  const languageFields = <>
    <label>原文语言<select aria-label="原文语言" disabled={busy} value={draftOptions.source} onChange={event => { setDraft({ ...draftOptions, source: event.target.value }); }}><option value="auto">自动检测</option>{UNITY_LANGUAGES.map(language => <option key={language.value} value={language.value}>{language.label}</option>)}</select></label>
    <label>目标语言<select aria-label="目标语言" disabled={busy} value={draftOptions.target} onChange={event => { setDraft({ ...draftOptions, target: event.target.value }); }}>{UNITY_LANGUAGES.map(language => <option key={language.value} value={language.value}>{language.label}</option>)}</select></label>
  </>;
  const languageSwitches = <>
    <label data-tooltip="仅翻译含原语言的内容；自动时使用检测到的主语言。"><input type="checkbox" role="switch" checked={draftOptions.onlySourceLanguage !== false} disabled={busy} onChange={event => setDraft({ ...draftOptions, onlySourceLanguage: event.target.checked })} />仅翻译原语言</label>
    <label data-tooltip="仅跳过能明确判断已符合目标语言的条目，原样保留；中日共用汉字短词仍翻译。关闭后重做可强制翻译。"><input type="checkbox" role="switch" checked={draftOptions.skipTargetLanguage !== false} disabled={busy} onChange={event => { setDraft({ ...draftOptions, skipTargetLanguage: event.target.checked }); }} />跳过目标语言</label>
  </>;
  const progressState = loading || state === "clearing" || state === "screening" || running ? "running"
    : state === "screen-stopped" || state === "stopped" ? "stopped"
    : state === "error" ? "error" : activeComplete ? "done" : "pending";
  const progressDetails = <>
    {state === "clearing" && <p className="unity-task-detail">{progress?.detail}</p>}
    {progress && (!screeningProgress || progress.textStage === "screening") && <UnityTranslationProgress progress={progress} running={running || state === "screening"}
      overview={currentPhase !== "translate" ? "full" : running ? "stages" : "none"}
      failure={state === "error" ? progressFailure : undefined} onLocate={locateEntry} />}
    {!progress && state === "error" && progressFailure && <p className="game-text-progress-failure" role="alert">{progressFailure}</p>}
  </>;
  const renderConfiguration = (configured: string) => {
    const configLocked = loading || saving || running && (configured === currentPhase || currentPhase === "review" && configured === "translate");
    return <div className="unity-translation-settings game-flow-parameter-layout">
    {configured === "screen" && <GameTextParameters step="screen"
      method={<GameProcessingMethod segmented label="筛选方式" localLabel="本地筛选" value={draftOptions.screeningModel === undefined ? "local" : "llm"}
          disabled={configLocked} onChange={method => setDraft({ ...draftOptions, screeningModel: method === "llm" ? "" : undefined })} />}
      languages={languageFields}
      models={draftOptions.screeningModel !== undefined && <GameModelSelect label="文本筛选模型" promptKey="textScreen" models={models} value={draftOptions.screeningModel}
          autoSelect={false} disabled={configLocked} onChange={model => setDraft({ ...draftOptions, screeningModel: model })} />}
      switches={languageSwitches} />}
    {configured === "translate" && <GameTextParameters step="translate"
      method={<GameTranslationMethod segmented kind={draftOptions.kind} disabled={configLocked} onChange={kind => setDraft({ ...draftOptions, kind, ...(kind==="engine"&&draftWrapMode==="natural"?{wrapMode:"join",joinLines:true}:{}) })} />}
      languages={languageFields} wrapping={<>
        <label data-tooltip="单行原文保持单行；多行文本按段落和语义处理。自然断行由翻译模型参考原文行长安排，不额外调用断行模型。">换行处理<select disabled={configLocked} value={draftWrapMode} onChange={event => { setDraft({ ...draftOptions, wrapMode:event.target.value as typeof draftWrapMode, joinLines:event.target.value!=="keep" }); }}><option value="join">合并翻译后恢复换行</option><option value="keep">保留换行翻译</option>{draftOptions.kind!=="engine"&&<option value="natural">大模型自然断行</option>}</select></label>
        {draftOptions.joinLines && draftWrapMode !== "natural" && <label>断行方式<select value={draftOptions.lineMode || "local"} disabled={configLocked} onChange={e=>setDraft({...draftOptions,lineMode:e.target.value as GameTextOptions["lineMode"]})}><option value="local">本地智能断行</option><option value="ratio">按比例断行</option><option value="wtp">WtP 断句</option><option value="model">大模型断行</option></select></label>}
      </>}
      modelTitle={draftOptions.kind === "engine" ? "翻译引擎" : "每类模型"}
      models={<>
        {draftOptions.kind !== "engine" ? <>
          <GameModelSelect optional compactLabel="术语" label="术语模型（可选）" promptKey="names" models={models} value={draftOptions.nameModel || ""} disabled={configLocked} onChange={nameModel => setDraft({ ...draftOptions, nameModel })} />
          <div className="game-flow-group-fields game-text-body-models" role="group" aria-label="正文翻译">
            <GameModelSelect compactLabel="常规文本" label="常规文本模型" promptKey="text" models={models} value={draftOptions.model} autoSelect={false} disabled={configLocked} onChange={model => setDraft({ ...draftOptions, model })} />
            <GameModelSelect optional compactLabel="对白" label="对白模型（可选）" promptKey="dialogue" models={models} value={draftOptions.dialogueModel || ""} disabled={configLocked} onChange={dialogueModel => setDraft({ ...draftOptions, dialogueModel })} />
          </div>
        </> : <UnityEngineList choices={draftEngines} keys={parseEngineKeys(settings.translateEngineKeys)} disabled={configLocked} expanded={expanded} onExpandedChange={setExpanded} onChange={setEngineDraft} />}
        {draftOptions.joinLines && draftWrapMode !== "natural" && draftOptions.lineMode === "model" && <GameModelSelect label="断行辅助模型" promptKey="line" models={models} value={draftOptions.lineModel || settings.model} disabled={configLocked} onChange={lineModel=>setDraft({...draftOptions,lineModel})}/>}
      </>}
      switches={<>{languageSwitches}
        {draftOptions.kind !== "engine" && <label data-tooltip={GAME_CONTEXT_HINT + " 词典型工程仅有独立原文时，使用条目自身的语境。"}><input type="checkbox" role="switch" checked={!!draftOptions.includeContext} disabled={configLocked} onChange={event => setDraft({ ...draftOptions, includeContext: event.target.checked })} />附带上下文</label>}
        {draftOptions.kind !== "engine" && <label data-tooltip="重复原文按事件位置分别理解和保存；已有通用译文先结合场景复核。不确定的场景不会作为通用译文回写。"><input type="checkbox" role="switch" checked={draftOptions.sceneAware !== false} disabled={configLocked} onChange={e => setDraft({ ...draftOptions, sceneAware: e.target.checked })} />区分重复文本场景</label>}
      </>} />}
    {configured === "review" && <div className="game-text-parameters" data-text-step="translate">
      <GameFlowParameterGroup kind="models" title="模型">
        <GameModelSelect optional compactLabel="复核模型" label="语义复核模型（可选）" promptKey="textReview" models={models} value={draftOptions.reviewModel || ""} disabled={configLocked} onChange={reviewModel => setDraft({ ...draftOptions, reviewModel })} />
      </GameFlowParameterGroup>
      <div className="game-flow-chip-row">
        <label data-tooltip="复核已通过校验的风险译文，检查主语、数字、否定和术语。不确定时保留原译文。"><input type="checkbox" role="switch" checked={draftOptions.semanticReview !== false} disabled={configLocked} onChange={e => setDraft({ ...draftOptions, semanticReview: e.target.checked })} />风险语义复核</label>
        {draftOptions.semanticReview !== false && <label data-tooltip="按原文和场景稳定抽取未命中风险规则的译文，会增加模型调用。已复核、人工确认和原样保留的文本不参与抽检。">其余译文抽检
          <select disabled={configLocked} value={draftOptions.reviewSamplePercent ?? 0} onChange={e => setDraft({ ...draftOptions, reviewSamplePercent: Number(e.target.value) || undefined })}>
            {gameReviewSampleRates.map(rate => <option key={rate} value={rate}>{rate === 100 ? "100% · 全部送审" : rate ? rate + "%" : "仅复核风险项"}</option>)}
          </select>
        </label>}
      </div>
    </div>}
    </div>;
  };
  return <>{active && visible && loading && openedGame.current !== gamePath && <UnityProjectLoading project={gamePath.split(/[\\/]/).filter(Boolean).at(-1) || "游戏工程"} path={gamePath} detail="正在读取文本、译文和处理进度…"/>}{confirmation.dialog}{closingPhase&&<ClosingProgress phase={closingPhase}/>}{drop.overlay}
    {active && visible && project && detailRequest && detailEntry && <GameTextEntryEditor key={JSON.stringify([options.target, detailEntry.id, detailRequest.scene])} project={project} entry={detailEntry} target={options.target} disabled={busy}
      requestedReview={{ sceneKey: detailRequest.scene && gameSceneKey(detailRequest.scene), issues: detailRequest.issues, onClose: () => setDetailRequest(undefined) }}
      onChange={patch => edit(detailEntry.id, patch)} onSceneChange={editScene} />}
    {controls && createPortal(<div className="engine-workflow-content" hidden={!visible || step !== 2}><div className="unity-step-panel"><GamePromptContext.Provider value={draftPromptState}><GameFlowSequence restoring={loading} formalScope={project && !loading && active ? gamePath : undefined} runningParameters={[
      { scope: "config", label: "原文语言", value: UNITY_LANGUAGES.find(language => language.value === options.source)?.label ?? "自动检测" },
      { scope: "config", label: "目标语言", value: UNITY_LANGUAGES.find(language => language.value === options.target)?.label ?? options.target },
      { scope: "config", label: "仅翻译原语言", value: options.onlySourceLanguage !== false ? "开启" : "关闭" },
      { scope: "config", label: "跳过目标语言", value: options.skipTargetLanguage !== false ? "开启" : "关闭" },
      { scope: "config", label: "合并换行", value: options.joinLines ? "开启" : "关闭" },
    ]} configurationRevision={configurationRevision} testConfigurations={testConfigurations} testConfigurationDisabled={testConfigurationDisabled || loading || !project} onSaveConfiguration={saveDraftConfiguration} configurationScope={project && !loading ? gamePath + ':' + sourcePath : null} configuration={configuration} appliedConfiguration={appliedConfiguration} restoreConfiguration={restoreConfiguration} actions={<button className="unity-btn unity-btn-warning unity-skip-remaining" disabled={busy || !entries.length || skipped || stats.coverageCompleted === selected.length} onClick={onSkip}>跳过剩余内容</button>} activity={{ step: currentPhase, state: progressState, label: progressLabel, elapsed: elapsedLabel,
      progress: { current: !loading && state !== "clearing" && progressTotal ? progressCompleted : undefined,
        total: !loading && state !== "clearing" ? progressTotal || undefined : undefined,
        percent: loading || state === "clearing" || !progressTotal && progressState === "running" ? undefined : percent,
        details: progressState === "running" ? progressDetails : undefined },
      details: progressState !== "running" ? progressDetails : undefined }} renderConfiguration={renderConfiguration}
    onRun={!busy && (!screenComplete || !bodyComplete || modelReviewRemaining > 0) && screenableCount ? () => void handle.current?.automatic(new AbortController().signal) : undefined}
    steps={[
      { id: "screen", title: "筛选文本", configurationNotice: configurationChanges.screen !== undefined ? "筛选配置已修改，下次筛选使用新配置。" : undefined, groupedParameters: true, models: [{role:"textScreen",id:options.screeningModel}], summary: options.screeningModel !== undefined ? "大模型判断是否需要翻译" : "按语言规则筛选",
        state: screenComplete ? "done" : "current",
        run: screenableCount ? () => void screen() : undefined,
        runGroup: screenableCount ? () => void runBodyGroup() : undefined,
        stop: state === "screening" ? stopTextStep : undefined,
        runLabel: state === "screen-stopped" ? "继续" : screenComplete ? "重新筛选" : "开始", runDisabled: busy && state !== "screening",
        clear: !busy && (screenStarted || screenComplete) ? () => void clearScreen() : undefined },
      { id: "translate", title: "翻译正文", configurationNotice: configurationChanges.translate !== undefined ? "翻译配置已修改，下次运行使用新配置。" : undefined, groupedParameters: true,
        models: options.kind === "engine" ? [] : [
        {role:"names",id:options.nameModel || options.model}, {role:"text",id:options.model}, {role:"dialogue",id:options.dialogueModel || options.model},
      ], summary: options.kind === "engine" ? "翻译引擎" : options.model.split("/").pop(),
        state: bodyComplete ? "done" : screenComplete ? "current" : "waiting",
        run: screenComplete ? bodyComplete ? () => void retranslate() : () => void runAndReview() : undefined,
        stop: running && textPhase === "translate" ? stopTextStep : undefined,
        runLabel: bodyComplete ? "重新翻译" : textPhase === "translate" && (state === "stopped" || state === "error") ? "继续" : configurationChanges.translate !== undefined ? "重新运行" : "开始",
        runDisabled: busy || !!translationBlockedReason, runDisabledReason: translationBlockedReason,
        clear: !busy && textCleanupAvailable ? () => void resetTranslation() : undefined },
      ...(options.kind !== "engine" ? [{ id: "review", title: "语义复核", groupedParameters: true,
        configurationNotice: configurationChanges.review !== undefined ? "复核配置已修改，下次复核使用新配置。" : undefined,
        models: [{ role: "textReview", id: reviewer }], summary: !screened ? "等待筛选" : modelReviewRemaining
          ? [`待复核 ${modelReviewRemaining} 条`, reviewStatus.sampled ? `含抽检 ${reviewStatus.sampled} 条` : "", !bodyReady ? "仅处理通过校验的译文" : ""].filter(Boolean).join(" · ")
          : bodyReady ? reviewer.split("/").pop() : "暂无通过校验的待复核译文",
        state: !reviewEnabled ? "done" as const : !screened ? "waiting" as const : pendingQuality || reviewStatus.sampled ? "current" as const : bodyReady || reviewStatus.reviewed ? "done" as const : "waiting" as const,
        stateLabel: reviewStateLabel,
        run: reviewEnabled ? startReview : undefined,
        stop: running && textPhase === "review" ? stopTextStep : undefined,
        runLabel: recheckReview || !modelReviewRemaining && reviewHasStarted ? "重新复核" : textPhase === "review" && (state === "stopped" || state === "error") ? "继续复核"
          : reviewStatus.retry && !reviewStatus.unreviewed ? "重试复核" : reviewHasStarted || reviewStatus.manual || reviewStatus.retry ? "继续复核" : "开始复核",
        runDisabled: busy || !!reviewBlockedReason, runDisabledReason: reviewBlockedReason,
      }] : []),
    ]} /></GamePromptContext.Provider>
    {batchResults && <div className="unity-step-batch">{batchResults}</div>}
    {!!reviewStatus.manualEntries.length && <div className="unity-step-batch"><GameTextManualReview items={reviewStatus.manualEntries} disabled={busy} onOpen={openManualReview} /></div>}
    </div>
    </div>, controls)}
    {results && createPortal(<section hidden={!visible} ref={root} data-game-drop-zone="text" {...drop.handlers} className="unity-offline-workbench game-text-workbench"><div className="unity-offline-toolbar"><div className="unity-result-filters"><strong>文本与译文</strong><button className="unity-btn" disabled={busy || !project} onClick={() => setGlossaryOpen(true)}>本游戏词表{project?.glossary?.length ? ` · ${project.glossary.filter(term => term.target === options.target).length}` : ""}</button><GameTextFileMenu kind="download" active={active&&visible} disabled={busy||!entries.length} options={[
      {value:"all",label:"下载全部",title:`下载工程全部 ${entries.length} 条，包含未勾选条目`},
      {value:"filtered",label:"下载筛选内容",title:`下载当前筛选匹配的全部 ${filtered.length} 条，包含其他分页`,disabled:!filtered.length},
      {value:"scenes",label:"下载场景译文",title:"按文件和事件位置保存不同场景的译文",disabled:!project?.sceneTranslations?.length},
    ]} onSelect={range=>void download(range)}/><GameTextFileMenu kind="import" active={active&&visible} disabled={busy||!entries.length} options={GAME_TEXT_IMPORT_CHOICES} onSelect={mode=>void pickImport(mode)}/><GameTextFilterMenu supplementalAvailable active={active && visible} value={textFilters} matched={matched.length} shown={filtered.length}
          onLimitChange={limit => { setTextFilters(previous => ({ ...previous, limit })); setPage(0); }}
          onChange={value => { void changeView(() => { setTextFilters(value); setFilter("all"); }); }} /></div><div className="unity-result-tools"><input type="search" placeholder="搜索" aria-label="搜索原文和译文" value={search} onChange={event => { const value = event.target.value; void changeView(() => setSearch(value)); }} /><button className="unity-btn unity-text-discard" disabled={!dirty || busy} onClick={async () => { if (await confirm("取消尚未保存的文本修改？", { title: "取消修改", kind: "warning", okLabel: "取消修改", cancelLabel: "返回" })) discard(); }}>取消修改</button><button className={"unity-btn" + (!busy && dirty && project?.sourcePath ? " is-primary" : "")} disabled={busy || !dirty || !project?.sourcePath} onClick={() => void save()}>保存</button></div></div>
    {importReport && <div className="game-import-report" role="status">
      <div><span>本次导入：已应用 {importReport.changed} 条</span>{!!importReport.partialEntries.length && <span>部分替换 {importReport.partialEntries.length} 条</span>}<span>文件未使用 {importReport.fileUnused} / {importReport.fileTotal} 条</span>{!!importReport.filePartiallyUsed && <span>文件部分应用 {importReport.filePartiallyUsed} 条</span>}<span>工程缺译 {importReport.missingEntries.length} / {importReport.projectTotal} 条</span><button className="unity-btn" onClick={() => void downloadImportReport()}>导出导入明细</button></div>
      <small>明细包含每条文件译文的应用状态、对应条目、未应用原因和工程缺译清单。</small>
    </div>}
    {loading ? <div className="unity-offline-empty">正在读取文本工程…</div> : !entries.length ? <div className="unity-offline-empty">请先在步骤 1 扫描资源</div> : <><div className="unity-offline-table-scroll"><table ref={tableRef} className="unity-offline-table"><colgroup><col style={{ width: 32 }} /><col style={{ width: 125 }} /><col /><col /></colgroup><thead><tr><th><input type="checkbox" aria-label="勾选当前筛选结果"
        data-tooltip="仅勾选或取消当前筛选结果，包含其他分页。" disabled={busy || !filtered.length}
        checked={filtered.length > 0 && checkedCount === filtered.length}
        ref={input => { if (input) input.indeterminate = hasMixedSelection; }} onChange={event => { membership.current = null; editEntries(new Set(filtered.map(entry => entry.id)), { selected: event.target.checked }); }} /></th><th>来源</th><th>原文</th><th>译文</th></tr></thead><tbody>{rows.map(entry => <tr key={entry.id} data-entry-id={entry.id} tabIndex={-1} className={(failureReasons.has(entry.id) ? "has-error " : "") + (rowJump?.id === entry.id ? "unity-entry-target" : "")}><td><input type="checkbox" aria-label={`选择第 ${entry.id} 条`} disabled={busy} checked={entry.selected} onChange={event => edit(entry.id, { selected: event.target.checked })} /></td><td><span><SearchHighlight text={`#${entry.id} · 游戏文本`} query={search} /></span><small>MTool.json</small></td><td className="unity-offline-source"><div className="unity-source-text"><GameTextScreenedSource repairs={entry.dialogueRepairs} completed={!!entry.translation && !failureReasons.has(entry.id) && !gameTextImportPartial(entry)} source={entry.source} target={options.target} sourceLanguage={sourceFilter} locale={entry.locale} skipTarget={options.skipTargetLanguage !== false} screened={options.screeningModel === undefined && entry.selected && (screened || entry.screeningDraft !== undefined || entry.translation === entry.source)} query={search} /></div></td><td><div className="unity-entry-editor"><GameTextScreenedEditor title={entry.dialoguePositions?.length ? "通用译文：在此修改会清除当前语言的场景差异；逐场景修改请使用场景按钮。" : undefined} repairPreview={entry.dialogueRepairPreview} repairs={entry.dialogueRepairs} screening={{ source: entry.source, target: options.target, sourceLanguage: sourceFilter, locale: entry.locale, skipTarget: options.skipTargetLanguage !== false, screened: options.screeningModel === undefined && entry.selected && (screened || entry.screeningDraft !== undefined || entry.translation === entry.source) }} screeningDraft={entry.screeningDraft} query={search} aria-label={`第 ${entry.id} 条译文`} value={entry.translation} rows={1} readOnly={busy} onChange={event => edit(entry.id, { translation: event.target.value, screeningDraft: undefined })} /><GameTextEntryEditor project={project!} entry={entry} target={options.target} disabled={busy} manualReviewInList onChange={patch => edit(entry.id, patch)} onSceneChange={editScene} />{gameTextImportPartial(entry) && <small className="hint" data-tooltip={gameTextImportPartial(entry)!.unmatched.join("\n")}>部分替换，还剩 {gameTextImportPartial(entry)!.unmatched.length} 段原文</small>}{failureReasons.has(entry.id) && <><button type="button" className="unity-btn" title={testTitle} disabled={testing || (busy ? queue.current?.status(entry.id)!=="failed" : !canRetryTextEntry(entry))} onClick={()=>{ if(queue.current){queue.current.retry(entry.id);}else void runAndReview(false, true, entry.id); }}>重试此条</button><button className="unity-row-error" data-tooltip={failureReasons.get(entry.id)} aria-label={failureReasons.get(entry.id)} onClick={() => showAppNotice(`第 ${entry.id} 条：${failureReasons.get(entry.id)}`, "error")}>!</button></>}</div></td></tr>)}</tbody></table>{!filtered.length && <div className="game-text-no-matches" role="status"><strong>没有匹配的文本</strong><span>请修改搜索词或筛选条件后重试。</span></div>}</div><div className="unity-results-footer"><span>{options.onlySourceLanguage === false ? "全部语言" : UNITY_LANGUAGES.find(language => language.value === detectedSource)?.label || "自动检测"} · 可回写 {stats.coverageCompleted + partialWritable} / {selected.length} 条{partialWritable ? `（含 ${partialWritable} 条部分译文）` : ""}</span><div className="unity-offline-pagination" aria-label="文本结果分页"><button className="unity-btn" disabled={!visiblePage} onClick={() => setPage(Math.max(0, visiblePage - 10))}>-10 页</button><button className="unity-btn" disabled={!visiblePage} onClick={() => setPage(visiblePage - 1)}>上一页</button><GamePageNumber page={visiblePage} pages={pages} onPage={setPage} /><button className="unity-btn" disabled={visiblePage + 1 >= pages} onClick={() => setPage(visiblePage + 1)}>下一页</button><button className="unity-btn" disabled={visiblePage + 1 >= pages} onClick={() => setPage(Math.min(pages - 1, visiblePage + 10))}>+10 页</button></div></div></>}
    </section>, results)}
    {glossaryOpen && project && <GameProjectGlossary terms={project.glossary || []} entries={entries} target={options.target} onClose={() => setGlossaryOpen(false)} onSave={async glossary => { const next = { ...current.current!, glossary }; try { await persist(next, true); publish(next); setDirty(false); report("本游戏词表已保存", "success"); return true; } catch (error) { report(String(error), "error"); return false; } }} />}
    {pendingLeave && <GameDialog title="文本修改尚未保存" description="保存修改后继续，或放弃尚未保存的文本修改。" onCancel={()=>{pendingLeave("cancel");setPendingLeave(null);}}>{([["cancel", "返回"], ["discard", "放弃修改"], ["save", "保存后继续"]] as const).map(([choice,label])=><button key={choice} autoFocus={choice==="cancel"} className={choice==="save"?"game-confirm-primary":choice==="discard"?"game-confirm-accept":"game-confirm-cancel"} onClick={()=>{pendingLeave(choice);setPendingLeave(null);}}>{label}</button>)}</GameDialog>}
  </>;
}
