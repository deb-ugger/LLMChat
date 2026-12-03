import { useState } from "react";
import { GameDialog } from "./GameActionConfirm";
import { currentGameSemanticReview, outstandingGameSemanticIssues, type GameSemanticEntry } from "../gameTextSemantics";
import { gameEntrySceneLocations, gameEntrySceneTranslations, gameSceneKey, gameSceneLabel, type GameSceneTranslation } from "../gameTextScenes";
import { createGameTextValidator, gameTextImportPartial, type GameTextEntry, type GameTextProject } from "../gameTextProject";
import "./GameTextEntryEditor.css";

export function GameTextEntryEditor({ project, entry, target, disabled, onChange, onSceneChange }: {
  project: GameTextProject; entry: GameTextEntry; target: string; disabled: boolean;
  onChange: (patch: Partial<GameSemanticEntry>) => void;
  onSceneChange: (scene: GameSceneTranslation) => void;
}) {
  const [opened, setOpened] = useState(false), [position, setPosition] = useState(0);
  const [correction, setCorrection] = useState<string>();
  const locations = gameEntrySceneLocations(project, entry), scenes = gameEntrySceneTranslations(project, entry, target);
  const failed = !!entry.error;
  const issues = !failed && entry.translation.trim() ? outstandingGameSemanticIssues(entry, target, project.glossary) : [];
  const review = !failed && entry.translation.trim() ? currentGameSemanticReview(entry, target) : undefined;
  const partial = gameTextImportPartial(entry);
  if (!opened && locations.length <= 1 && !failed && !entry.rejectedTranslation && !issues.length && !review && !partial) return null;
  const openEditor = () => {
    const failedScenes = new Set(scenes.filter(value => value.error).map(gameSceneKey));
    setPosition(Math.max(0, locations.findIndex(({ location }) => failedScenes.has(gameSceneKey(location)))));
    setCorrection(undefined);
    setOpened(true);
  };
  const location = locations[position]?.location;
  const scene = location && scenes.find(value => gameSceneKey(value) === gameSceneKey(location));
  const shown: GameSemanticEntry = scene ? { ...entry, translation: scene.translation, error: scene.error, semanticReview: scene.semanticReview,
    rejectedTranslation: scene.rejectedTranslation, layoutDraft: undefined, sceneContextPending: !scene.contextKnown } : { ...entry, sceneContextPending: locations.length > 1 };
  const storedCandidate = shown.rejectedTranslation;
  const candidate = storedCandidate && (!storedCandidate.target || storedCandidate.target === target) ? storedCandidate.text
    : shown.error && (!shown.layoutDraftTarget || shown.layoutDraftTarget === target) ? shown.layoutDraft : undefined;
  const editingRejected = correction !== undefined;
  const text = correction ?? shown.translation;
  const validation = opened && text.trim() ? createGameTextValidator(!!project.messageCore, target)(entry.source, text) : "";
  const error = editingRejected ? validation : shown.error || validation;
  const hasValidTranslation = !!text.trim() && !error;
  const activeReview = hasValidTranslation && !editingRejected ? currentGameSemanticReview(shown, target) : undefined;
  const reviewReason = activeReview?.reason.replace(/^(?:需人工确认|候选待确认|待确认)[：:]\s*/u, "");
  const issueDetails = hasValidTranslation && !editingRejected ? [...new Set(outstandingGameSemanticIssues(shown, target, project.glossary)
    .map(issue => issue.detail).filter(detail => detail !== reviewReason && detail !== activeReview?.reason))] : [];
  const patch = (value: Partial<GameSemanticEntry>) => {
    if (location && locations.length > 1) onSceneChange({ ...location, source: entry.source, target, translation: value.translation ?? shown.translation,
      error: value.translation !== undefined ? "" : shown.error, contextKnown: true, semanticReview: value.semanticReview,
      rejectedTranslation: value.semanticReview?.state === "checked" ? undefined : storedCandidate });
    else onChange(value);
  };
  const confirmTranslation = () => {
    patch({ translation: text, semanticReview: { translation: text, target, state: "checked", reason: "人工确认当前译文", issues: [] } });
    setCorrection(undefined);
  };
  return <div className="game-text-entry-quality"><button type="button" className="unity-btn" aria-haspopup="dialog" disabled={disabled} onClick={openEditor}>{locations.length > 1 ? `${locations.length} 处场景` : failed || entry.rejectedTranslation ? "失败详情" : review?.state === "uncertain" ? "待确认" : issues.length || partial ? "待复核" : review?.state === "changed" ? "复核已修订" : "复核记录"}</button>
    {opened && <GameDialog className="game-text-scene-editor" title={`第 ${entry.id} 条 · ${error ? "翻译失败" : "场景与复核"}`} description={editingRejected || shown.error ? "修正译文后先确认，再到文本页保存。" : "修改后使用文本页的保存按钮保存到文件。"} onCancel={() => setOpened(false)} details={<>
      {locations.length > 1 && <label>场景<select value={position} onChange={e => { setPosition(Number(e.target.value)); setCorrection(undefined); }}>{locations.map(({ location }, index) => <option key={gameSceneKey(location)} value={index}>{gameSceneLabel(location)}</option>)}</select></label>}
      {location && locations.length <= 1 && <small>{gameSceneLabel(location)}</small>}
      {locations[position] && project.dialoguePages && <div className="game-scene-context">{[-1, 1].map(offset => {
        const line = project.dialoguePages![locations[position].position.page].lines[locations[position].position.line + offset];
        return line && <p key={offset}>{offset < 0 ? "上文：" : "下文："}{line}</p>;
      })}</div>}
      <label>原文<pre>{entry.source}</pre></label>
      {error && <p className="unity-offline-error" role="alert">{error}</p>}
      {!editingRejected && (candidate && candidate !== shown.translation ? <div aria-label="失败译文">
        <strong>失败译文</strong><pre>{candidate}</pre>
        <button type="button" className="unity-btn" disabled={disabled} onClick={() => setCorrection(candidate)}>载入修改</button>
      </div> : error && !shown.translation.trim() && <p className="hint">本次记录没有可显示的候选译文。</p>)}
      <label>{editingRejected ? "修正译文" : "当前译文"}<textarea aria-label="场景译文" rows={4} value={text} disabled={disabled} onChange={e => {
        if (editingRejected || error) setCorrection(e.target.value);
        else patch({ translation: e.target.value });
      }} /></label>
      {!!issueDetails.length && <p role="status">{issueDetails.join("；")}</p>}
      {activeReview && <div><p>{activeReview.state === "uncertain" ? "待确认" : activeReview.state === "failed" ? "复核未完成" : "复核结论"}：{reviewReason}</p>{activeReview.previous !== undefined && <><label>修订前<pre>{activeReview.previous}</pre></label><button className="unity-btn" disabled={disabled} onClick={() => patch({ translation: activeReview.previous! })}>恢复修订前译文</button></>}</div>}
      {hasValidTranslation && <button className="unity-btn" disabled={disabled} onClick={confirmTranslation}>确认当前译文</button>}
    </>}><button className="game-confirm-cancel" onClick={() => setOpened(false)}>关闭</button></GameDialog>}
  </div>;
}
