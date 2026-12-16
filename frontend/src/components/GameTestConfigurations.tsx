import { GameDialog } from "./GameActionConfirm";
import { MosaicJasnaConfiguration } from "./game-mosaic/MosaicJasnaConfiguration";
import { MosaicScreeningFields } from "./game-mosaic/MosaicScreeningFields";
import { mosaicDefaultSteps, mosaicModelChoices, mosaicRefineConcurrencyChoices, mosaicUsesFixedSteps, normalizeMosaicSettings } from "../gameMosaic";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { GameConfigurationSetup } from "../gameAuxWindows";
import { GAME_PROMPT_SCENES, useGamePromptCatalog, type GamePromptScene } from "../gamePrompts";
import { gameTestPartLabels, type GameTestApplyPlan, builtinGameTestConfigurations, defaultGameTestConfiguration, fallbackGameTestLayoutModel, fallbackGameTestReviewModel,
  listGameTestOllamaModels, readGameTestConfigurations, saveGameTestConfiguration,
  type GameTestConfiguration, type GameTestConfigurationPart, type GameTestRole, type GameTestTextOptions, type SavedGameTestConfiguration } from "../gameModelPreset";
import { UNITY_LANGUAGES } from "../unityTranslation";
import { gameReviewSampleRates } from "../gameTextSemantics";
import { GAME_OCR_MODE_OPTIONS } from "../ocr/modes";
import { gameFlowGroups } from "../gameFlowStages";
import { gameImageRedrawLabels, type GameImageRedrawProfileId } from "../gameImagePlacement";
import { GameOcrBudgetSelect } from "./GameTranslationTabs";
import { classicEngines, getEngineInfo } from "../translateEngines";
import type { UnityEngineChoice } from "../unityEnginePool";
import { showAppNotice } from "./AppNotice";
import { gameLlamaLayoutModel, gameLlamaReviewer, isLlamaCppProfile, modelProviderLabel } from "../gameLlamaReview";
import { isLocalHunyuanOcr } from "../gameHunyuanOcr";
import { defaultGameLlamaParameters } from "../gameLlamaParameters";
import { GameLlamaParametersEditor } from "./GameLlamaParameters";
import { labelForModelId, loadLocalModelProfiles } from "../modelPresets";
import { SearchableSelect } from "./SearchableSelect";

type Choice<T extends string> = { value: T; label: string };
const languageChoices = [{ value: "auto", label: "自动检测" }, ...UNITY_LANGUAGES];
const ocrChoices = GAME_OCR_MODE_OPTIONS.map(mode => ({ value: mode.id, label: `${mode.title} · ${mode.recognitionModel}` }));
const lanes = [1, 2, 3, 4, 6, 8];
const translationChoices = [{ value: "llm", label: "大模型" }, { value: "engine", label: "翻译引擎" }] as const;
const defaultReviewRole: GameTestRole = { prompt: "builtin:textReview", concurrency: 1 };

function Select<T extends string>({ label, accessibleLabel, value, choices, change }: {
  label: string; accessibleLabel?: string; value: T; choices: readonly Choice<T>[]; change: (value: T) => void;
}) {
  return <label>{label}<select aria-label={accessibleLabel} value={value} onChange={event => change(event.target.value as T)}>
    {!choices.some(choice => choice.value === value) && <option value={value}>{value}</option>}
    {choices.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
  </select></label>;
}

function Count({ label, accessibleLabel, value, choices, change }: {
  label: string; accessibleLabel?: string; value: number; choices: number[]; change: (value: number) => void;
}) {
  return <Select label={label} accessibleLabel={accessibleLabel} value={String(value)}
    choices={[...new Set([...choices, value])].map(count => ({ value: String(count), label: String(count) }))} change={count => change(Number(count))} />;
}

function Flag({ label, value, change }: { label: string; value: boolean; change: (value: boolean) => void }) {
  return <label className="unity-inline-check"><input type="checkbox" checked={value} onChange={event => change(event.target.checked)} />{label}</label>;
}

const Group = ({ title, children, fieldsClass }: { title: string; children: ReactNode; fieldsClass?: string }) => <fieldset className="game-test-group">
  <legend>{title}</legend><div className={fieldsClass ? `game-test-fields ${fieldsClass}` : "game-test-fields"}>{children}</div>
</fieldset>;

type LanguageSettings = Pick<GameTestTextOptions, "source" | "target" | "onlySourceLanguage" | "skipTargetLanguage">;
function Languages({ value, change }: { value: LanguageSettings; change: (value: Partial<LanguageSettings>) => void }) {
  return <>
    <Select label="原文语言" value={value.source} choices={languageChoices} change={source => change({ source })} />
    <Select label="目标语言" value={value.target} choices={UNITY_LANGUAGES} change={target => change({ target })} />
    <Flag label="仅翻译原语言" value={value.onlySourceLanguage !== false} change={onlySourceLanguage => change({ onlySourceLanguage })} />
    <Flag label="跳过目标语言" value={value.skipTargetLanguage !== false} change={skipTargetLanguage => change({ skipTargetLanguage })} />
  </>;
}

function Engines({ value, change }: { value: UnityEngineChoice[]; change: (value: UnityEngineChoice[]) => void }) {
  return <div className="game-test-engines">{classicEngines().map(engine => <Flag key={engine.id} label={getEngineInfo(engine.id)!.label} value={value.some(choice => choice.id === engine.id && choice.enabled)}
    change={enabled => change(value.some(choice => choice.id === engine.id) ? value.map(choice => choice.id === engine.id ? { ...choice, enabled } : choice) : [...value, { id: engine.id, enabled }])} />)}</div>;
}

export function GameTestConfigurations({ setup, capture, checkApply, onApply, onClose }: {
  setup: GameConfigurationSetup; capture: () => Promise<GameTestConfiguration>;
  checkApply: (row: SavedGameTestConfiguration, part?: GameTestConfigurationPart) => Promise<GameTestApplyPlan>;
  onApply: (row: SavedGameTestConfiguration, part?: GameTestConfigurationPart, parts?: GameTestConfigurationPart[]) => Promise<void>; onClose: () => void;
}) {
  const [rows, setRows] = useState(() => readGameTestConfigurations(setup.scope));
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);
  const models = useMemo(() => [...new Set([...setup.models, ...ollamaModels])].sort(), [setup.models, ollamaModels]);
  const presets = useMemo(() => builtinGameTestConfigurations(setup.current, models, setup.llamaImages), [setup.current, models, setup.llamaImages]);
  const [savedDraft, setDraft] = useState(() => presets[0]);
  const draft = presets.find(preset => preset.id === savedDraft.id) ?? savedDraft;
  const [configurationSession, setConfigurationSession] = useState(0);
  const [selectedPart, setPart] = useState(setup.initialPart);
  const part = draft.value.images ? selectedPart : "text";
  const [working, setWorking] = useState(false);
  const [confirmation, setConfirmation] = useState<{ row: SavedGameTestConfiguration; part?: GameTestConfigurationPart; plan: GameTestApplyPlan }>();
  const [applyError, setApplyError] = useState("");
  const cancelApply = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (confirmation && !working) cancelApply.current?.focus(); }, [confirmation, working]);
  const prompts = useGamePromptCatalog();
  const value = draft?.value;
  const localProfiles = loadLocalModelProfiles();
  const modelBadges = Object.fromEntries(models.map(model => [model, !localProfiles[model] && ollamaModels.includes(model)
    ? "Ollama" : modelProviderLabel(model, localProfiles[model])]));
  const noModel = "__game_test_unset_model__";
  const run = async (action: () => Promise<void>) => {
    setWorking(true);
    try { await action(); }
    catch (error) { const text = error instanceof Error ? error.message : String(error); setApplyError(text); showAppNotice(text, "error"); }
    finally { setWorking(false); }
  };
  const newConfiguration = (value: SavedGameTestConfiguration["value"]) => {
    let counter = 1;
    while (rows.some(row => row.name === `配置单 ${counter}`)) counter++;
    return { id: crypto.randomUUID(), name: `配置单 ${counter}`, value };
  };
  const create = () => void run(async () => {
    setDraft(newConfiguration(await capture()));
    setConfigurationSession(value => value + 1);
    setPart(setup.initialPart);
  });
  const save = (row: SavedGameTestConfiguration) => {
    setRows(saveGameTestConfiguration(setup.scope, row));
    setDraft(row);
  };
  const updateValue = (next: NonNullable<typeof value>) => setDraft(previous =>
    presets.some(preset => preset.id === previous.id) ? newConfiguration(next) : { ...previous, value: next });
  const text = value?.text, images = value?.images;
  const supportsTextReview = !!setup.current.text.roles.textReview;
  const updateText = (patch: Partial<GameTestTextOptions>) => { if (value && text) updateValue({ ...value, text: { ...text, options: { ...text.options, ...patch } } }); };
  const updateImages = (patch: Partial<NonNullable<typeof images>["options"]>) => { if (value && images) updateValue({ ...value, images: { ...images, options: { ...images.options, ...patch } } }); };
  const mosaic = images && normalizeMosaicSettings(images.options.mosaic);
  const partLabel = part === "text" ? "文本翻译" : part === "images" ? "图片翻译" : "图片去码";
  const updateMosaic = (patch: Partial<NonNullable<typeof mosaic>>) => {
    if (mosaic) updateImages({ mosaic: { ...mosaic, ...patch } });
  };
  const updateRole = (where: "text" | "images", scene: GamePromptScene, patch: Partial<GameTestRole>) => {
    const current = value?.[where];
    const role = current?.roles[scene] ?? (where === "text" && scene === "textReview" ? defaultReviewRole : undefined);
    if (value && current && role) updateValue({ ...value, [where]: { ...current, roles: { ...current.roles, [scene]: { ...role, ...patch } } } });
  };
  const roleFields = (where: "text" | "images", scene: GamePromptScene, label: string, follow = "请选择模型", method?: ReactNode) => {
    const role = value?.[where]?.roles[scene] ?? (where === "text" && scene === "textReview" ? defaultReviewRole : undefined);
    const eligible = scene === "recognize" ? models : models.filter(model => !isLocalHunyuanOcr(model, localProfiles[model]));
    const selected = role?.model;
    return role && <div className={method ? "game-test-role has-method" : "game-test-role"}>
      {method}
      <label>{label}<SearchableSelect aria-label={label} value={role.model || noModel} optionBadges={modelBadges}
        onChange={event => {
          const model = event.target.value === noModel ? "" : event.target.value;
          updateRole(where, scene, { model, llamaParameters: isLlamaCppProfile(model, localProfiles[model]) ? defaultGameLlamaParameters(scene, model) : undefined });
        }}>
        <option value={noModel}>{follow}</option>
        {role.model && !eligible.includes(role.model) && <option value={role.model}>{labelForModelId(role.model)}</option>}
        {eligible.map(model => <option value={model} key={model}>{labelForModelId(model)}</option>)}
      </SearchableSelect></label>
      <Select label="提示词" accessibleLabel={`${label}提示词`} value={role.prompt} choices={prompts.filter(prompt => prompt.scene === scene).map(prompt => ({ value: prompt.id, label: prompt.name }))} change={prompt => updateRole(where, scene, { prompt })} />
      <Count label="并发" accessibleLabel={`${label}并发`} value={role.concurrency} choices={[1, 2, 3, 4]} change={concurrency => updateRole(where, scene, { concurrency })} />
      {selected && scene === "recognize" && isLocalHunyuanOcr(selected, localProfiles[selected]) &&
        <small className="game-llama-model-hint">HunyuanOCR 返回未评分结果，核对后纳入翻译。</small>}
      {selected && (isLlamaCppProfile(selected, localProfiles[selected]) || role.llamaParameters) &&
        <GameLlamaParametersEditor key={scene + ":" + selected} modelLabel={label} modelId={selected} role={scene} apiUrl={localProfiles[selected]?.apiUrl}
          value={role.llamaParameters ?? defaultGameLlamaParameters(scene, selected)} disabled={working}
          onChange={llamaParameters => updateRole(where, scene, { llamaParameters })} />}
    </div>;
  };
  const toggleModel = (where: "text" | "images", scene: GamePromptScene, label: string, local: string) => {
    const localMethod = value?.[where]?.roles[scene]?.model === undefined;
    const method = <Select label={label} value={localMethod ? "local" : "llm"}
      choices={[{ value: "local", label: local }, { value: "llm", label: "大模型" }]}
      change={method => updateRole(where, scene, { model: method === "local" ? undefined : "" })} />;
    return localMethod ? method : roleFields(where, scene, `${GAME_PROMPT_SCENES[scene]}模型`, "请选择模型", method);
  };
  const textOptions = text?.options, imageOptions = images?.options;
  const imageTranslation = imageOptions?.translation;
  const refine = imageOptions?.refine;
  const builtIn = presets.some(preset => preset.id === draft.id);
  const edited = !builtIn && !rows.some(row => row.id === draft.id);
  const duplicateName = !builtIn && rows.some(row => row.id !== draft.id && row.name === draft.name.trim());
  const named = draft.name.trim() && !duplicateName ? { ...draft, name: draft.name.trim() } : undefined;
  const apply = (section?: GameTestConfigurationPart) => named && void run(async () => {
    const currentText = named.value.text;
    const appliedText = supportsTextReview && !currentText.roles.textReview && (!section || section === "text")
      ? { ...currentText, roles: { ...currentText.roles, textReview: defaultReviewRole } } : currentText;
    const application = { ...named, value: { ...named.value, text: appliedText,
      ...(images && mosaic ? { images: { ...images, options: { ...images.options, mosaic } } } : {}),
    } };
    setApplyError("");
    const plan = await checkApply(application, section);
    if (plan.blocked.length) {
      setConfirmation({ row: application, part: section, plan });
      return;
    }
    await onApply(application, section, plan.allowed);
    if (!builtIn) save(application);
    onClose();
  });
  return <main className="game-test-page" aria-label="测试配置" onKeyDown={event => {
    if (confirmation && !working && event.key === "Escape") { event.preventDefault(); setConfirmation(undefined); setApplyError(""); }
  }}>
    {confirmation && <GameDialog className="game-test-apply-confirm" title="部分配置无法应用"
      description="以下配置将跳过。确认后仅替换可应用部分。"
      disabled={working} dismissible={false}
      details={<>
        <section className="game-test-apply-blocked" aria-label="将跳过的配置">
          <h3><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="12" r="9" /><path d="M12 7v6m0 3v1" /></svg>将跳过</h3>
          <ul>{confirmation.plan.blocked.map(item => <li key={item.part}><strong>{gameTestPartLabels[item.part]}</strong><span>{item.reason}</span></li>)}</ul>
        </section>
        <section className="game-test-apply-allowed" aria-label="将应用的配置">
          <h3>将应用</h3>
          {confirmation.plan.allowed.length ? <p>{confirmation.plan.allowed.map(part => gameTestPartLabels[part]).join("、")}</p> : <p>当前没有可应用的配置，请等待任务结束或完成工程读取。</p>}
        </section>
        {applyError && <p className="unity-offline-error" role="alert">{applyError}</p>}
      </>}>
      <button type="button" className="game-confirm-cancel" ref={cancelApply} disabled={working} onClick={() => { setConfirmation(undefined); setApplyError(""); }}>取消</button>
      <button type="button" className="game-confirm-primary" disabled={working || !confirmation.plan.allowed.length}
        onClick={() => void run(async () => {
          setApplyError("");
          await onApply(confirmation.row, confirmation.part, confirmation.plan.allowed);
          if (!presets.some(preset => preset.id === confirmation.row.id)) save(confirmation.row);
          setConfirmation(undefined); onClose();
        })}>{working ? "正在应用…" : "确认应用"}</button>
    </GameDialog>}
    <header className="game-test-toolbar">
    <div className="game-test-picker">
      <label>配置单<select disabled={working} value={draft.id} onChange={event => {
        const row = [...presets, ...rows].find(row => row.id === event.target.value);
        if (row) { setDraft(row); setConfigurationSession(value => value + 1); }
      }}>
        {presets.map(preset => <option value={preset.id} key={preset.id}>{preset.name}（内置）</option>)}
        {edited && <option value={draft.id}>{draft.name || "新配置单"}（草稿）</option>}
        {rows.map(row => <option value={row.id} key={row.id}>{row.name}</option>)}
      </select></label>
      <button type="button" className="unity-btn" disabled={working} onClick={create}>新增配置单</button>
      <button type="button" className="unity-btn" disabled={working} onClick={() => void run(async () => { const installed = await listGameTestOllamaModels(); setOllamaModels(installed); showAppNotice(`已读取 ${installed.length} 个 Ollama 模型`); })}>读取 Ollama 模型</button>
      {!builtIn && <button type="button" className="unity-btn" disabled={working} onClick={() => updateValue(defaultGameTestConfiguration(value, models, setup.llamaImages))}>填入默认配置</button>}
      {!builtIn && <label>名称<input value={draft.name} disabled={working} maxLength={80} aria-invalid={duplicateName}
        onChange={event => setDraft({ ...draft, name: event.target.value })} />{duplicateName && <small role="alert">已存在同名配置单</small>}</label>}
    </div>
    {images && <div className="game-test-tabs" role="group" aria-label="配置步骤">
      <button type="button" className="unity-btn" disabled={working} aria-pressed={part === "text"} onClick={() => setPart("text")}>文本翻译</button>
      <button type="button" className="unity-btn" disabled={working} aria-pressed={part === "images"} onClick={() => setPart("images")}>图片翻译</button>
      <button type="button" className="unity-btn" disabled={working} aria-pressed={part === "mosaic"} onClick={() => setPart("mosaic")}>图片去码</button>
    </div>}
    </header>
    <div className="game-test-scroll" key={part}>
    <fieldset className="game-test-editor" disabled={working}><div className="game-test-groups">
      {(part === "text" || !images) && <>
        <Group title={gameFlowGroups.text.translate.title}>
          {imageOptions && !imageTranslation && <small className="hint">语言与翻译方式同时用于图片文字。</small>}
          <div className="game-test-options">
            <Languages value={textOptions} change={updateText} />
            <Select label="翻译方式" value={textOptions.kind === "engine" ? "engine" : "llm"} choices={translationChoices}
              change={kind => updateText(kind === "engine" && textOptions.wrapMode === "natural" ? {kind,wrapMode:"join",joinLines:true} : {kind})} />
          </div>
          {toggleModel("text", "textScreen", "筛选方式", "按语言规则筛选")}
          {textOptions.kind === "engine" && <Engines value={textOptions.engines} change={engines => updateText({ engines })} />}
          {textOptions.kind !== "engine" && <>
            <Flag label="附带上下文" value={!!textOptions.includeContext} change={includeContext => updateText({ includeContext })} />
            {supportsTextReview && <Flag label="区分重复场景" value={textOptions.sceneAware !== false} change={sceneAware => updateText({ sceneAware })} />}
          </>}
          <Select label="换行处理" value={textOptions.wrapMode || (textOptions.joinLines ? "join" : "keep")}
            choices={[{ value: "join", label: "合并翻译后恢复换行" }, { value: "keep", label: "保留换行翻译" }, ...(textOptions.kind === "engine" ? [] : [{ value: "natural", label: "大模型自然断行" }] as const)]}
            change={wrapMode => updateText({ wrapMode, joinLines: wrapMode !== "keep" })} />
          {textOptions.lineMode && textOptions.joinLines && textOptions.wrapMode !== "natural" && <>
            <Select label="断行方式" value={textOptions.lineMode} choices={[{ value: "local", label: "本地智能断行" }, { value: "ratio", label: "按比例断行" }, { value: "wtp", label: "WtP 断句" }, { value: "model", label: "大模型断行" }]} change={lineMode => updateText({ lineMode })} />
            {textOptions.lineMode === "model" && roleFields("text", "line", GAME_PROMPT_SCENES.line, "跟随通用模型")}
          </>}
          {textOptions.kind !== "engine" && <>
            {roleFields("text", "names", "术语模型", "跟随常规模型")}
            {roleFields("text", "text", "常规模型")}
            {roleFields("text", "dialogue", "对白模型", "跟随常规模型")}
          </>}
        </Group>
        {supportsTextReview && textOptions.kind !== "engine" && <Group title={gameFlowGroups.text.review.title}>
          <Flag label="风险语义复核" value={textOptions.semanticReview !== false} change={semanticReview => updateText({ semanticReview })} />
          {textOptions.semanticReview !== false && <Select label="其余译文抽检" value={String(textOptions.reviewSamplePercent ?? 0)}
            choices={gameReviewSampleRates.map(rate => ({value:String(rate),label:rate === 100 ? "100% · 全部送审" : rate ? rate + "%" : "仅复核风险项"}))}
            change={rate => updateText({reviewSamplePercent:Number(rate)})} />}
          {roleFields("text", "textReview", "复核模型", "跟随术语模型或常规模型")}
        </Group>}
      </>}
      {part === "images" && imageOptions && <>
        <Group title={gameFlowGroups.images.read.title}>
        {imageOptions.strategy && <>
          {toggleModel("images", "screen", "筛选方式", "本地筛选")}
          {images.roles.screen?.model === undefined && <Select label="本地筛选策略" value={imageOptions.strategy} choices={[{ value: "staged", label: "分级快速筛选" }, { value: "full", label: "完整范围筛选" }]} change={strategy => updateImages({ strategy })} />}
        </>}
        {refine && <div className="game-test-options">
          <Select label="复筛方式" value={refine.method} choices={[{ value: "off", label: "关闭" }, { value: "local", label: "本地 OCR" }, { value: "llm", label: "视觉模型" }]} change={method => updateImages({ refine: { ...refine, method } })} />
          {refine.method === "llm" && <label>复筛置信度阈值<input type="number" min={0} max={100} value={refine.confidence} onChange={event => updateImages({ refine: { ...refine, confidence: Math.max(0, Math.min(100, Number(event.target.value))) } })} /></label>}
          {refine.method === "local" && <><Select label="本地复筛模型" value={refine.mode} choices={ocrChoices.filter(choice => choice.value !== "manga" && choice.value !== "native")} change={mode => updateImages({ refine: { ...refine, mode: mode === "manga" || mode === "native" ? "precise" : mode } })} />
            <Count label="复筛并发" value={refine.concurrency} choices={lanes} change={concurrency => updateImages({ refine: { ...refine, concurrency } })} /></>}
        </div>}
          {refine?.method === "llm" && roleFields("images", "refine", "复筛模型")}
          {toggleModel("images", "recognize", "识字方式", "本地 OCR")}
          {images.roles.recognize?.model === undefined && <><Select label="本地 OCR" value={imageOptions.mode} choices={ocrChoices} change={mode => updateImages({ mode })} />
            <Count label="识字并发" value={imageOptions.concurrency} choices={lanes} change={concurrency => updateImages({ concurrency })} /></>}
          <div className="game-test-options">
            {images.roles.recognize?.model !== undefined && <GameOcrBudgetSelect value={imageOptions.imageOcrBudget}
              onChange={imageOcrBudget => updateImages({ imageOcrBudget })} />}
            {images.roles.recognize?.model !== undefined && <Flag label="用 Manga OCR 复读日文竖排" value={imageOptions.mode === "manga"}
              change={enabled => updateImages({ mode: enabled ? "manga" : "precise" })} />}
            {imageOptions.confidence !== undefined && <label>翻译置信度阈值<input type="number" min={0} max={100} value={imageOptions.confidence} onChange={event => updateImages({ confidence: Math.max(0, Math.min(100, Number(event.target.value))) })} /></label>}
          </div>
        </Group>
        <Group title={gameFlowGroups.images.translate.title}>
          {imageTranslation && <><Languages value={imageTranslation} change={patch => updateImages({ translation: { ...imageTranslation, ...patch } })} />
            <Select label="翻译方式" value={imageTranslation.kind === "engine" ? "engine" : "llm"} choices={translationChoices} change={kind => updateImages({ translation: { ...imageTranslation, kind, provider: kind === "llm" ? "llm" : imageTranslation.provider === "llm" ? "bing" : imageTranslation.provider } })} />
            {imageTranslation.kind === "engine" && <Engines value={imageTranslation.engines} change={engines => updateImages({ translation: { ...imageTranslation, engines } })} />}</>}
          {(imageTranslation?.kind ?? textOptions.kind) !== "engine" && roleFields("images", "image", "图片初译模型")}
          {(imageTranslation || textOptions.kind !== "engine") && roleFields("images", "review", "复核与重译模型", "关闭")}
          {builtIn && !setup.llamaImages?.review && localProfiles[gameLlamaReviewer.model] && images.roles.review?.model === fallbackGameTestReviewModel(models) &&
            <small className="hint">llama.cpp 的内置复核档位未就绪，当前使用上方模型。</small>}
        </Group>
        <Group title={gameFlowGroups.images.output.title}>
          {toggleModel("images", "layout", "排版方式", "本地原位排版")}
          {imageOptions.redrawProfile && <Select label="AI 重绘工作流" value={imageOptions.redrawProfile}
          choices={Object.entries(gameImageRedrawLabels).map(([value, label]) => ({ value: value as GameImageRedrawProfileId, label }))}
          change={redrawProfile => updateImages({redrawProfile})}/>}
          {builtIn && !setup.llamaImages?.layout && localProfiles[gameLlamaLayoutModel] && images.roles.layout?.model === fallbackGameTestLayoutModel(models) &&
            <small className="hint">llama.cpp 排版模型未就绪，当前使用上方模型。</small>}
        </Group>
      </>}
      {part === "mosaic" && images && <>
        {mosaic && <>
        <Group title={gameFlowGroups.mosaic.detect.title} fieldsClass="game-test-mosaic-fields">
          <Select label="筛选范围" value={mosaic.scope} choices={[{value:"scenes",label:"场景图片"},{value:"all",label:"全部图片"}]} change={scope=>updateMosaic({scope})}/>
          <Select label="筛选方式" value={mosaic.detector} choices={[{value:"grid",label:"方格规则"},{value:"anime",label:"高召回初筛（分类＋定位）"}]} change={detector=>updateMosaic({detector})}/>
          {mosaic.detector !== "grid" && <MosaicScreeningFields value={mosaic.screening} disabled={working}
            onChange={screening => updateMosaic({ screening })} />}
          <Count label="图片处理并发" value={mosaic.concurrency ?? 2} choices={[1,2,4]} change={concurrency=>updateMosaic({concurrency})}/>
          <Flag label="自动流程执行视觉复筛" value={mosaic.refine!==false} change={refine=>updateMosaic({refine})}/>
          <Select label="候选区域推理模型" value={mosaic.refineModel || "qwen3.5:latest"} choices={[...new Set(["qwen3.5:latest",...setup.models])].map(model=>({value:model,label:model.split("/").pop() || model}))} change={refineModel=>updateMosaic({refineModel})}/>
          <Select label="纹理与漏检复核模型" value={mosaic.refineGuardModel || "qwen3-vl:8b-instruct"} choices={[...new Set(["qwen3-vl:8b-instruct",...setup.models])].map(model=>({value:model,label:model.split("/").pop() || model}))} change={refineGuardModel=>updateMosaic({refineGuardModel})}/>
          <Count label="去码复筛并发" value={mosaic.refineConcurrency ?? 1} choices={mosaicRefineConcurrencyChoices} change={refineConcurrency=>updateMosaic({refineConcurrency})}/>
        </Group>
        <Group title={gameFlowGroups.mosaic.redraw.title} fieldsClass="game-test-mosaic-fields">
          <Select label="去码模型" value={mosaic.model} choices={mosaicModelChoices} change={model=>updateMosaic({model,steps:mosaicDefaultSteps[model]})}/>
          {mosaic.model === "jasna" && <MosaicJasnaConfiguration key={configurationSession} value={mosaic.jasna} disabled={working} onChange={jasna=>updateMosaic({jasna})}/>}
          {mosaic.model!=="jasna" && mosaic.model!=="turbo" && mosaic.model!=="2511-lightning" && <label>步数<input type="number" min={1} max={100} value={mosaic.steps} disabled={mosaicUsesFixedSteps(mosaic.model)} onChange={e=>updateMosaic({steps:Math.max(1,Math.min(100,Number(e.target.value)))})}/></label>}
          <Flag label="保护已识别文字" value={mosaic.protect} change={protect=>updateMosaic({protect})}/>
        </Group>
        </>}
      </>}
    </div></fieldset>
    </div>
    <footer className="game-test-actions">
      {working && <span role="status">正在处理…</span>}
      <button type="button" className="unity-btn" disabled={!named || builtIn || working} onClick={() => named && void run(async () => { save(named); showAppNotice("已保存测试配置单"); })}>保存配置单</button>
      <button type="button" className="unity-btn" disabled={!named || working || (part === "text" ? !text : !images)}
        data-tooltip={`仅应用当前「${partLabel}」页签中的全部步骤和参数。`}
        onClick={() => apply(part)}>仅应用当前部分</button>
      <button type="button" className="unity-btn unity-btn-primary" disabled={!named || working}
        data-tooltip="应用整份配置单中包含的全部步骤和参数，包括文本翻译、图片翻译和图片去码。"
        onClick={() => apply()}>全部应用</button>
      <button type="button" className="unity-btn" disabled={working} onClick={onClose}>关闭</button>
    </footer>
  </main>;
}
