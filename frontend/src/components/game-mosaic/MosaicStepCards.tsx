import { formalTaskState, useFormalWorkflowTargets } from "../../benchmark/formalWorkflowTargets";
import { gameFlowGroups, gameMosaicPhaseOrder } from "../../gameFlowStages";
import { MosaicJasnaConfiguration } from "./MosaicJasnaConfiguration";
import { MosaicScreeningFields } from "./MosaicScreeningFields";
import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { BenchmarkState } from "../../benchmark/benchmarkRunner";
import { mosaicDefaultSteps, mosaicEdgeRefineSteps, mosaicModelChoices, mosaicModelLabels, mosaicRefineConcurrencyChoices, mosaicUsesFixedSteps, type MosaicModel, type MosaicSettings } from "../../gameMosaic";
import { gameDuration, liveGameModelRates, type StepPerformance } from "../../gameModelPerformance";
import { GameFlowCard, GameFlowNumberChip, GameFlowParameterGroup, GameFlowParameterValue, useGameFlowExpansion } from "../GameFlowCard";
import { GameFlowPerformance } from "../GameFlowSequence";
import { gameProgressLabels } from "../GameStepProgress";
import { ModelFilterSelect, type ModelFilter } from "../ModelFilterSelect";
import type { MosaicStep, StepRun } from "./mosaicWorkbenchTypes";

type Props = {
  configurationKey: string;
  paneVisible: boolean;
  hiddenStyle?: CSSProperties;
  aborting?: boolean;
  actionsDisabled: boolean;
  onStop: (step: MosaicStep) => void;
  preferences: MosaicSettings;
  changePreferences: (patch: Partial<MosaicSettings>) => void;
  detectorLabels: Record<MosaicSettings["detector"], string>;
  reviewModels: string[];
  testing: boolean;
  parametersLocked: boolean;
  testTitle?: string;
  benchmarkProgress?: BenchmarkState;
  measurements: Record<MosaicStep, { formalMeasurement: StepPerformance; measured: StepPerformance }>;
  now: number;
  progress: string;
  statusLineStep?: MosaicStep;
  error: string;
  screen: {
    status: StepRun;
    summary: string;
    action: "开始" | "继续" | "重新";
    targetCount: number;
    screenedCount: number;
    remainingCount: number;
    otherDetectorCount: number;
    canClear: boolean;
    detectorFile?: File;
    changeScope: (scope: MosaicSettings["scope"]) => void;
    chooseDetectorFile: (file?: File) => void;
    useBuiltInDetector: () => void;
    start: (restart?: boolean, reviewAfter?: boolean) => void;
    clear: () => Promise<void>;
  };
  refine: {
    status: StepRun;
    targetCount: number;
    pendingCount: number;
    reviewedCount: number;
    wasStopped: boolean;
    canClear: boolean;
    modelFilter: ModelFilter;
    setModelFilter: (filter: ModelFilter) => void;
    guardFilter: ModelFilter;
    setGuardFilter: (filter: ModelFilter) => void;
    start: (restart?: boolean) => void;
    clear: () => Promise<void>;
  };
  redraw: {
    status?: StepRun;
    targetCount: number;
    groupTargetCount?: number;
    skipped?: string;
    remainingCount: number;
    paused: boolean;
    canClear: boolean;
    cancelling: boolean;
    cancel: () => Promise<void>;
    batchReason?: string;
    groupReason?: string;
    referenceFlow?: { detail: string; label?: string; reason?: string; run?: () => void };
    start: () => void;
    startGroup?: () => void;
    clear: () => Promise<void>;
  };
  unresolvedRefineFailures: number;
  retryCount: number;
};

export function MosaicStepCards({ configurationKey, paneVisible, hiddenStyle, aborting, actionsDisabled,
  onStop, preferences, changePreferences, detectorLabels, reviewModels, testing, parametersLocked, testTitle, benchmarkProgress,
  measurements, now, progress, statusLineStep, error, screen, refine, redraw, unresolvedRefineFailures, retryCount }: Props) {
  const { scope, detector: detectorKind, model, steps, protect } = preferences;
  const benchmarkSteps = { screen: "mosaicScreen", refine: "mosaicRefine", redraw: "mosaicRedraw" } as const;
  const expansion = useGameFlowExpansion();
  const detectorInput = useRef<HTMLInputElement>(null);
  const refineSelection = "已勾选 " + refine.targetCount.toLocaleString() + " 张";
  const hasGroupAction = redraw.startGroup !== undefined && redraw.groupTargetCount !== undefined;
  const redrawStartLabel = redraw.paused ? "继续重绘 · 剩 " + redraw.remainingCount
    : (hasGroupAction ? "重绘已勾选 · " : "重绘本组所选 · ") + redraw.targetCount;
  const redrawStartHint = redraw.paused ? "按上一次重绘的图片及配置继续"
    : hasGroupAction ? "按图片组重绘已勾选图片，规则见下方「重绘规则」" : "重绘当前画风组内已勾选的图片";
  const stage = { screen, refine, redraw };
  const order = gameMosaicPhaseOrder;
  useFormalWorkflowTargets(configurationKey, () => {
    const run = {
      screen: screen.targetCount ? () => screen.start() : undefined,
      refine: refine.targetCount ? () => refine.start(!refine.pendingCount) : undefined,
      redraw: !redraw.batchReason ? redraw.start : undefined,
    };
    const titles = { screen: "筛选打码图片", refine: "复筛打码图片", redraw: "重绘打码区域" };
    const targets = order.map(id => {
      const outcome = stage[id].status;
      const state = formalTaskState(outcome?.state);
      const resumable = state === "paused" || state === "failed";
      const activate = !actionsDisabled && !testing && state !== "running" ? run[id] : undefined;
      return { id: "mosaic." + id, label: titles[id], state, taskId: measurements[id].formalMeasurement.taskId,
        performanceScope: configurationKey + ":mosaic:" + id,
        progress: outcome ? { completed: outcome.completed, total: outcome.total } : undefined,
        pause: state === "running" && !aborting ? () => onStop(id) : undefined,
        start: resumable ? undefined : activate, resume: resumable ? activate : undefined };
    });
    const detection = targets.find(row => row.state === "running" && row.id !== gameFlowGroups.mosaic.redraw.target)
      ?? targets[continueReview ? 1 : 0];
    const start = !actionsDisabled && !testing && detectionCount && detection.state !== "running" ? detect : undefined;
    const resume = detection.state === "failed" || detection.state === "paused";
    return [...targets, { ...detection, id:gameFlowGroups.mosaic.detect.target, label:gameFlowGroups.mosaic.detect.title, start:resume ? undefined : start, resume:resume ? start : undefined }];
  });
  const activeStep = order.find(id => stage[id].status?.state === "running") ??
    order.find(id => benchmarkProgress?.state === "running" && benchmarkProgress.step === benchmarkSteps[id]);
  const defaultStep = activeStep ?? order.find(id => stage[id].status?.state !== "done" && stage[id].status?.state !== "skipped" &&
      (id !== "refine" || preferences.refine !== false && refine.pendingCount > 0)) ??
    "redraw";
  const [focused, setFocused] = useState<"screen" | "refine">();
  const reviewEnabled = preferences.refine !== false;
  const continueReview = reviewEnabled && !screen.remainingCount && refine.pendingCount > 0;
  const activeDetection = activeStep === "screen" || activeStep === "refine" ? activeStep : undefined;
  const detectionStep = activeDetection ?? focused ??
    (continueReview || reviewEnabled && !screen.remainingCount && refine.reviewedCount ? "refine" : "screen");
  const detectionCount = continueReview ? refine.pendingCount : screen.remainingCount || screen.targetCount;
  function detect() {
    setFocused(undefined);
    if (continueReview) refine.start();
    else screen.start(false, reviewEnabled);
  }
  const detectionAction = continueReview ? "继续检测" : screen.action + "检测";
  const stepNames = { screen: "初筛", refine: "复筛" };
  const cancelRedraw = <button type="button" className="unity-btn" disabled={redraw.cancelling}
    data-tooltip="取消当前重绘，保留已生成的候选。中断采样的图片下次从第 1 步开始。"
    onClick={() => void redraw.cancel()}>{redraw.cancelling ? "正在取消…" : "取消任务"}</button>;
  const stepCard = (id: MosaicStep, title: string, actions: ReactNode, settings: ReactNode, tools?: ReactNode) => {
    const status = stage[id].status;
    const state = status?.state || "pending";
    const running = state === "running";
    const screeningMethodChanged = id === "screen" && state === "pending" && screen.otherDetectorCount > 0;
    const failed = status?.failed ?? 0;
    const processed = status && Math.min(status.total, status.completed + (id === "refine" ? failed : 0));
    const percent = status?.total && processed !== undefined ? processed / status.total * 100 : undefined;
    const { measured } = measurements[id];
    const elapsed = measured.taskId ? measured.elapsedMs : status?.elapsed ??
      (status?.started == null ? undefined : now - status.started);
    const cardKey = id === "redraw" ? benchmarkSteps.redraw : benchmarkSteps.screen;
    const expanded = expansion.isExpanded(cardKey, id === "redraw" ? defaultStep === id : defaultStep !== "redraw");
    const models = Object.values(measured.models);
    const recordedModelNames = status?.parameters?.filter(parameter => parameter.label.endsWith("模型"))
      .map(parameter => parameter.value);
    const recordedLanes = status?.parameters?.find(parameter => parameter.label.endsWith("并发"))?.value;
    const benchmark = !running && benchmarkProgress?.step === benchmarkSteps[id] ? benchmarkProgress : undefined;
    const reviewRates = !benchmark && running && id === "refine" ? liveGameModelRates(configurationKey + ":mosaic:" + id, id) : undefined;
    const statusLine = !benchmark && statusLineStep === id ? progress : undefined;
    const sample = running && id === "refine" ? statusLine?.match(/^.+? · (.+) · (?:候选区域 \d+\/\d+|整图) · 等待模型返回$/)?.[1] : undefined;
    const preparing = id === "refine" && running && status?.prepared != null && status.prepared < status.total;
    const batchElapsed = status?.batchElapsed ?? (status?.batchStarted == null ? undefined : now - status.batchStarted);
    const remainingMs = running && status?.processed && batchElapsed != null && batchElapsed > 0 && processed != null
      ? batchElapsed / status.processed * Math.max(0, status.total - processed) : undefined;
    const successRate = id === "refine" && status && status.total > 0 ? 100 * status.completed / status.total : undefined;
    const unresolved = id === "refine" ? unresolvedRefineFailures : 0;
    const retrying = running && retryCount > 0;
    const refineSummary = id === "refine" && status && state !== "pending" ? [
      "成功 " + status.completed + " 张", "本轮失败 " + failed + " 张",
      unresolved > 0 ? "未解决 " + unresolved + " 张" + (retrying ? "（重试中）" : "（待处理）") : undefined,
    ].filter(Boolean).join(" · ") : undefined;
    const device = status?.device;
    const headerSummary = id === "screen" ? (
      <span title={device?.reason}>{device && !screen.detectorFile
        ? device.kind === "gpu" ? "GPU（WebGPU）" : "CPU"
        : screen.summary}</span>
    ) : id === "refine" ? (
      !running && !benchmark ? refineSelection : undefined
    ) : undefined;
    return <li key={cardKey} style={{ minInlineSize: 0 }}><GameFlowCard title={title} state={state} benchmark={benchmark} current={running || !!benchmark}
      groupedParameters headerSummary={headerSummary} stepMeasurement={benchmark ? benchmark.performance : measured}
      disclosure={{ expanded, toggle: () => expansion.setExpanded(cardKey, !expanded) }}
      stageTools={tools}
      label={screeningMethodChanged ? "待按当前方式筛选" : id === "redraw" ? gameProgressLabels[state] : stepNames[id] + " · " + gameProgressLabels[state]}
      elapsed={elapsed != null && !screeningMethodChanged ? gameDuration(elapsed) : undefined}
      progress={{ sample, phase: id === "refine" && running ? preparing ? "prepare" : "run" : undefined,
        prepared: id === "refine" && running ? status?.prepared : undefined,
        current: preparing ? status?.prepared : processed, total: status?.total || undefined,
        completed: status?.completed, unit: "张", percent: preparing ? 100 * status.prepared! / status.total : percent,
        remainingMs: preparing ? undefined : remainingMs, successRate,
        configuration: running && status?.parameters?.length ? { current: 1, total: 1 } : undefined }}
      statusLine={statusLine}
      resultLine={unresolved > 0 ? unresolved.toLocaleString() + " 张失败待处理" : undefined}
      foldedSummary={{
        failed: Math.max(failed, unresolved),
        models: recordedModelNames?.length ? recordedModelNames
          : models.length ? models.map(model => model.model)
          : id === "redraw" ? [mosaicModelLabels[model]] : [],
        concurrency: Number(recordedLanes) || Math.max(0, ...models.map(model => model.concurrency)),
      }}
      runningParameters={status?.parameters} parametersLocked={parametersLocked}
      performance={expanded &&
        <GameFlowPerformance measured={benchmark ? benchmark.performance : measured} inference={id !== "refine"}
          liveRates={id === "refine" ? reviewRates ?? null : undefined} />}
      details={!benchmark && (screeningMethodChanged || refineSummary || id !== "refine" && failed > 0) && <small className="game-flow-model-rates">
        {screeningMethodChanged && <span>其他筛选方式已有 {screen.otherDetectorCount} 张</span>}
        {refineSummary && <span className="game-flow-refine-summary">{refineSummary}</span>}
        {id !== "refine" && failed > 0 && <span>失败 {failed} 张</span>}
      </small>}
      actions={running ? <>
        <button type="button" className="unity-btn game-flow-start" disabled={aborting}
          data-tooltip={id === "redraw" ? "中止当前采样并保留本批进度与用时。继续时，这张图从第 1 步重新生成。" : undefined}
          onClick={() => onStop(id)}>{aborting ? "正在中止" : "中止"}</button>
        {id === "redraw" && aborting && !redraw.cancelling && cancelRedraw}
      </> : actions}
      configuration={expanded && settings} /></li>;
  };
  const screenRuntime = <>
        <label>筛选范围<select aria-label="筛选范围" value={scope} disabled={parametersLocked} onChange={event => screen.changeScope(event.target.value as typeof scope)}>
          <option value="scenes">场景图片</option><option value="all">全部图片</option>
        </select></label>
        <label>筛选方式<select aria-label="打码筛选方式" value={detectorKind} disabled={parametersLocked} onChange={event => changePreferences({ detector: event.target.value as typeof detectorKind })}>
          <option value="grid">{detectorLabels.grid}</option><option value="anime">{detectorLabels.anime}</option>
        </select></label>
  </>;
  const screenConcurrency = <GameFlowNumberChip label="处理并发" ariaLabel="图片处理并发" choices={[1, 2, 4]}
    value={preferences.concurrency ?? 2} disabled={parametersLocked} onChange={concurrency => changePreferences({ concurrency })} />;
  const screenAction = screen.screenedCount > 0 && screen.remainingCount > 0 &&
    <button type="button" className="unity-btn is-secondary" disabled={testing || actionsDisabled} title={testTitle}
          onClick={() => screen.start(true)}>重新筛选已勾选图片</button>;
  const customDetector = <>
    <label data-tooltip="载入替代定位模型文件，检测效果取决于所选 ONNX 权重"><input type="checkbox" role="switch" checked={!!screen.detectorFile} disabled={parametersLocked}
      onChange={event => event.target.checked ? detectorInput.current?.click() : screen.useBuiltInDetector()} />自定义定位 ONNX</label>
    <input ref={detectorInput} type="file" accept=".onnx" hidden disabled={parametersLocked} onChange={event => {
      const file = event.target.files?.[0];
      if (file) screen.chooseDetectorFile(file);
      event.target.value = "";
    }} />
    {screen.detectorFile && <button type="button" className="unity-btn is-secondary" disabled={parametersLocked}
      onClick={() => detectorInput.current?.click()}>更换模型文件</button>}
  </>;
  const detectionTools = <div className="game-flow-stage-tools">
    <div className="game-flow-stage-switch" role="group" aria-label="检测步骤">
      {(["screen", "refine"] as const).map(id => {
        const { state, completed, total } = stage[id].status;
        return <button type="button" key={id} aria-pressed={detectionStep === id}
          disabled={!!activeDetection && activeDetection !== id} data-state={state}
          title={stepNames[id] + " · " + gameProgressLabels[state]} onClick={() => setFocused(id)}>
          {stepNames[id]}{id === "refine" && !reviewEnabled && !activeDetection ? " · 手动" : total > 0 && " " + completed + "/" + total}
        </button>;
      })}
    </div>
    {!activeDetection && <div className="game-flow-stage-actions">
      {detectionStep === "screen" ? <>
        <button type="button" className="unity-btn" disabled={testing || actionsDisabled || !screen.targetCount} title={testTitle}
          onClick={() => screen.start()}>{screen.action === "开始" ? "仅初筛" : screen.action + "初筛"}</button>
        {screen.canClear && <button type="button" className="unity-btn game-flow-clear" disabled={testing || actionsDisabled}
          onClick={() => void screen.clear()}>清理全部</button>}
      </> : <>
        <button type="button" className="unity-btn" disabled={testing || actionsDisabled || !refine.targetCount} title={testTitle}
          onClick={() => refine.start(!refine.pendingCount)}>{!refine.pendingCount && refine.targetCount ? "重新复筛" :
            refine.reviewedCount || refine.wasStopped ? "继续复筛" : "仅复筛"}</button>
        {refine.canClear && <button type="button" className="unity-btn game-flow-clear"
          disabled={testing || actionsDisabled} onClick={() => void refine.clear()}>清理复筛</button>}
      </>}
    </div>}
  </div>;
  const screenSettings = detectorKind === "grid" ? <>
    <GameFlowParameterGroup kind="scope" title="范围与方式">{screenRuntime}</GameFlowParameterGroup>
    <GameFlowParameterGroup kind="runtime" title="运行"><div className="game-flow-chip-row">{screenConcurrency}</div></GameFlowParameterGroup>
    {screenAction && <GameFlowParameterGroup kind="actions">{screenAction}</GameFlowParameterGroup>}
  </> : <MosaicScreeningFields value={preferences.screening} disabled={parametersLocked}
    onChange={screening => changePreferences({ screening })}
    groups={{ scope: screenRuntime, concurrency: screenConcurrency, actions: screenAction, customDetector }} />;
  const refineSettings = <>
        <GameFlowParameterGroup kind="models" title="复筛模型">
          <div className="game-mosaic-model-field">
            <span>候选区域</span>
            <ModelFilterSelect label="候选区域推理模型" value={preferences.refineModel || "qwen3.5:latest"}
              models={[...new Set(["qwen3.5:latest",...reviewModels])]} disabled={parametersLocked}
              filter={refine.modelFilter} setFilter={refine.setModelFilter}
              onChange={model=>changePreferences({refineModel:model})} />
          </div>
          <div className="game-mosaic-model-field">
            <span>纹理复核</span>
            <ModelFilterSelect label="纹理与漏检复核模型" value={preferences.refineGuardModel || "qwen3-vl:8b-instruct"}
              models={[...new Set(["qwen3-vl:8b-instruct",...reviewModels])]} disabled={parametersLocked}
              filter={refine.guardFilter} setFilter={refine.setGuardFilter}
              onChange={model=>changePreferences({refineGuardModel:model})} />
          </div>
        </GameFlowParameterGroup>
        <GameFlowParameterGroup kind="runtime" title="复筛范围与并发">
          <div className="game-flow-chip-row">
            <GameFlowNumberChip label="复筛并发" choices={mosaicRefineConcurrencyChoices} value={preferences.refineConcurrency ?? 1}
              disabled={parametersLocked} onChange={refineConcurrency => changePreferences({ refineConcurrency })} />
            <GameFlowParameterValue label="手动复筛范围" value={refineSelection} />
            <label data-tooltip="检测时复筛初筛后仍勾选的图片。关闭后仍可单独复筛。">
              <input type="checkbox" role="switch" checked={preferences.refine !== false} disabled={parametersLocked}
                onChange={e => changePreferences({ refine: e.target.checked })} />执行视觉复筛</label>
          </div>
          <p className="hint">推理模型核对检测候选，复核模型检查纹理补检和未检出图片。按模型分批处理，思考模型逐图复筛耗时较长。</p>
        </GameFlowParameterGroup>
        <GameFlowParameterGroup kind="actions">
          {refine.reviewedCount > 0 && refine.pendingCount > 0 && <button type="button" className="unity-btn is-secondary"
            disabled={testing || actionsDisabled} onClick={() => refine.start(true)}>重新复筛已勾选图片</button>}
        </GameFlowParameterGroup>
  </>;
  return <div className="game-mosaic-controls game-flow" data-output-handled hidden={!paneVisible} style={hiddenStyle}>
    <div className="game-flow-list"><ol>
      {stepCard(detectionStep, gameFlowGroups.mosaic.detect.title,
        <button type="button" className="unity-btn unity-btn-primary game-flow-start"
          disabled={testing || actionsDisabled || !detectionCount} title={testTitle}
          data-tooltip={continueReview ? "复筛剩余的已勾选图片" : reviewEnabled ? "初筛完成后，自动复筛仍勾选的图片" : "仅执行初筛"}
          onClick={detect}>{detectionAction} · {detectionCount}</button>,
        detectionStep === "screen" ? screenSettings : refineSettings, detectionTools)}
      {stepCard("redraw", gameFlowGroups.mosaic.redraw.title, <>
        <button type="button" className="unity-btn game-flow-start" disabled={!!redraw.batchReason} title={testTitle}
          data-tooltip={redraw.batchReason ?? redrawStartHint}
          onClick={redraw.start}>
          {redrawStartLabel}
        </button>
        {!redraw.paused && hasGroupAction && <button type="button" className="unity-btn is-secondary" disabled={!!redraw.groupReason}
          data-tooltip={redraw.groupReason ?? "重绘当前图片所在的画风组"} onClick={redraw.startGroup}>
          本组 · {redraw.groupTargetCount}
        </button>}
        {redraw.paused && cancelRedraw}
        {redraw.canClear && <button type="button" className="unity-btn game-flow-clear"
          aria-label="清理重绘" disabled={actionsDisabled} onClick={() => void redraw.clear()}>清理</button>}
      </>, <>
        <GameFlowParameterGroup kind="generation" title="重绘方案">
          <label className="game-flow-field-wide">工作流<select aria-label="去码处理方案" value={model} disabled={parametersLocked}
            data-tooltip={redraw.paused ? "继续重绘使用原任务的工作流，当前选项用于新任务" : undefined} onChange={event => {
            const next = event.target.value as MosaicModel; changePreferences({ model: next, steps: mosaicDefaultSteps[next] });
          }}>
            {mosaicModelChoices.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <div className="game-flow-chip-row">
            {model === "jasna" ? <MosaicJasnaConfiguration key={configurationKey} value={preferences.jasna} disabled={parametersLocked || redraw.status?.state === "running"} onChange={jasna => changePreferences({jasna})}/> : model === "illustrious-line-refine" ? <GameFlowParameterValue label="步数"
              value={`${mosaicDefaultSteps.illustrious} 步轮廓 + ${mosaicEdgeRefineSteps} 步边缘`} />
              : model !== "turbo" && model !== "2511-lightning" && <GameFlowNumberChip label="步数" min={1} max={100}
                value={steps} disabled={parametersLocked || mosaicUsesFixedSteps(model)} onChange={steps => changePreferences({ steps })} />}
          </div>
        </GameFlowParameterGroup>
        <GameFlowParameterGroup kind="behavior" title="保护与定位">
          <div className="game-flow-chip-row"><label><input type="checkbox" role="switch" checked={protect} disabled={parametersLocked}
            onChange={event => changePreferences({ protect: event.target.checked })} />保护已识别文字</label>
            <label data-tooltip="同场景蒙版匹配时复用判断；其余优先使用已启用的小分类器，置信度不足时调用复筛模型。无法确认的图片留待处理。">
              <input type="checkbox" role="switch" checked={!!preferences.regionTargeting} disabled={parametersLocked || redraw.paused}
                onChange={event => changePreferences({ regionTargeting: event.target.checked })} />识别下半身部位
            </label>
          </div>
        </GameFlowParameterGroup>
        {redraw.referenceFlow && <GameFlowParameterGroup kind="generation" title="本组参考重绘">
          <p className="hint">{redraw.referenceFlow.detail}</p>
          <details className="game-flow-rules"><summary>重绘规则</summary>
            <ul>
              <li>按图片组处理当前列表中已勾选且可重绘的图片。</li>
              <li>每组从已勾选、确认有码的图片中找参考：先用已采用的结果，其次用已生成的候选。</li>
              <li>没有可用参考时，先无参考重绘本组第一张，再用这张结果处理组内其余图片。</li>
              {redraw.skipped && <li>{redraw.skipped}</li>}
            </ul>
          </details>
          {redraw.referenceFlow.label && <button type="button" className="unity-btn is-secondary"
            disabled={!!redraw.referenceFlow.reason} data-tooltip={redraw.referenceFlow.reason}
            onClick={redraw.referenceFlow.run}>{redraw.referenceFlow.label}</button>}
        </GameFlowParameterGroup>}
      </>)}
    </ol></div>
    {(progress && !statusLineStep || error) && <div className="game-flow-progress">
      {progress && !statusLineStep && <p className="game-mosaic-progress" role="status">{progress}</p>}
      {error && <p className="game-mosaic-error" role="alert">{error}</p>}
    </div>}
  </div>;
}
