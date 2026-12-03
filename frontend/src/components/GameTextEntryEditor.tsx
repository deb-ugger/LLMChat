import { useEffect, useState, type ReactNode } from "react";
import { GameDialog } from "./GameActionConfirm";
import { currentGameSemanticReview, gameSemanticReviewReason, outstandingGameSemanticIssues, type GameSemanticEntry, type GameSemanticIssue } from "../gameTextSemantics";
import { gameEntrySceneLocations, gameEntrySceneTranslations, gameSceneKey, gameSceneLabel, type GameSceneTranslation } from "../gameTextScenes";
import { createGameTextValidator, gameTextImportPartial, type GameTextEntry, type GameTextProject } from "../gameTextProject";
import { gameLegacyTermVariantMarks, gameTextFailureMarks } from "../gameTextDiagnostics";
import { gameTranslationHeading, type TranslationMarks, type TranslationSpan } from "../translationCandidate";
import "./GameTextEntryEditor.css";

function highlighted(text: string, spans: readonly TranslationSpan[] = []): ReactNode {
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const { start, end } of [...spans].sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (start < cursor || end <= start || end > text.length) continue;
    parts.push(text.slice(cursor, start), <mark key={start} className="game-text-error-mark">{text.slice(start, end)}</mark>);
    cursor = end;
  }
  return <>{parts}{text.slice(cursor)}</>;
}

export function GameTextEntryEditor({ project, entry, target, disabled, onChange, onSceneChange, requestedReview, manualReviewInList = false }: {
  project: GameTextProject; entry: GameTextEntry; target: string; disabled: boolean;
  onChange: (patch: Partial<GameSemanticEntry>) => void;
  onSceneChange: (scene: GameSceneTranslation) => void;
  requestedReview?: { sceneKey?: string; issues?: readonly GameSemanticIssue[]; onClose: () => void };
  manualReviewInList?: boolean;
}) {
  const locations = gameEntrySceneLocations(project, entry), scenes = gameEntrySceneTranslations(project, entry, target);
  const preferredPosition = (requested?: string) => {
    if (requested) {
      const exact = locations.findIndex(({ location }) => gameSceneKey(location) === requested);
      if (exact >= 0) return exact;
    }
    const failed = new Set(scenes.filter(value => value.error).map(gameSceneKey));
    const firstFailure = locations.findIndex(({ location }) => failed.has(gameSceneKey(location)));
    if (firstFailure >= 0) return firstFailure;
    const manual = new Set(scenes.filter(value => currentGameSemanticReview(value, target)?.state === "uncertain").map(gameSceneKey));
    return Math.max(0, locations.findIndex(({ location }) => manual.has(gameSceneKey(location))));
  };
  const [opened, setOpened] = useState(!!requestedReview);
  const [position, setPosition] = useState(() => opened ? preferredPosition(requestedReview?.sceneKey) : 0);
  const [correction, setCorrection] = useState<string>();
  const [legacyTerms, setLegacyTerms] = useState<{ candidate: string; marks: TranslationMarks }>();
  const failed = !!entry.error;
  const issues = !failed && entry.translation.trim() ? outstandingGameSemanticIssues(entry, target, project.glossary) : [];
  const review = !failed && entry.translation.trim() ? currentGameSemanticReview(entry, target) : undefined;
  const partial = gameTextImportPartial(entry);
  const openEditor = () => {
    setPosition(preferredPosition());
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
  const heading = opened && !editingRejected && candidate ? gameTranslationHeading(entry.source, candidate) : "";
  const oldMarks = opened && candidate && !storedCandidate?.marks ? gameTextFailureMarks(entry.source, candidate, error) : {};
  const unresolvedMarker = !storedCandidate?.marks && /未保留原文参数或控制符/u.test(error) && !oldMarks.source?.length && !oldMarks.candidate?.length;
  useEffect(() => {
    if (!opened || editingRejected || !candidate || !unresolvedMarker) return;
    let active = true;
    void gameLegacyTermVariantMarks(entry.source, candidate, target, project.entries).then(marks => {
      if (active) setLegacyTerms({ candidate, marks });
    }).catch(() => {});
    return () => { active = false; };
  }, [opened, editingRejected, candidate, unresolvedMarker, entry.source, target, project.entries]);
  const legacy = unresolvedMarker && target === "zh-CN" && candidate && legacyTerms?.candidate === candidate && legacyTerms.marks.source?.length ? legacyTerms.marks : undefined;
  const marks = editingRejected ? {} : storedCandidate?.marks ?? legacy ?? oldMarks;
  const errorDescription = heading ? `译文多出了首行标题「${heading.trim()}」`
    : legacy && unresolvedMarker ? "候选译文与已用术语存在简繁字形差异"
      : unresolvedMarker && candidate ? "旧记录报告保护标记不一致，当前候选里未发现原文参数缺失" : error;
  const hasValidTranslation = !!text.trim() && !error;
  const activeReview = hasValidTranslation && !editingRejected ? currentGameSemanticReview(shown, target) : undefined;
  const reviewReason = activeReview && gameSemanticReviewReason(activeReview.reason);
  const requestedIssues = activeReview?.state === "uncertain" && requestedReview?.sceneKey === (scene && gameSceneKey(scene)) ? requestedReview?.issues : undefined;
  const issueDetails = hasValidTranslation && !editingRejected ? [...new Set((requestedIssues ?? outstandingGameSemanticIssues(shown, target, project.glossary))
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
  const closeEditor = () => {
    if (requestedReview) requestedReview.onClose();
    else setOpened(false);
  };
  if (!opened && locations.length <= 1 && !failed && !entry.rejectedTranslation && !issues.length && !review && !partial) return null;
  const showButton = !requestedReview && (!manualReviewInList || locations.length > 1 || review?.state !== "uncertain");
  return <>{showButton && <div className="game-text-entry-quality"><button type="button" className="unity-btn" aria-haspopup="dialog" disabled={disabled} onClick={openEditor}>{locations.length > 1 ? `${locations.length} 处场景` : failed || entry.rejectedTranslation ? "失败详情" : review?.state === "uncertain" ? "待确认" : issues.length || partial ? "待复核" : review?.state === "changed" ? "复核已修订" : "复核记录"}</button></div>}
    {opened && <GameDialog className="game-text-scene-editor" title={`第 ${entry.id} 条 · ${error ? "翻译失败" : "场景与复核"}`} description={editingRejected || shown.error ? "修正译文后先确认，再到文本页保存。" : "修改后使用文本页的保存按钮保存到文件。"} onCancel={closeEditor} details={<>
      {locations.length > 1 && <label>场景<select value={position} onChange={e => { setPosition(Number(e.target.value)); setCorrection(undefined); }}>{locations.map(({ location }, index) => <option key={gameSceneKey(location)} value={index}>{gameSceneLabel(location)}</option>)}</select></label>}
      {location && locations.length <= 1 && <small>{gameSceneLabel(location)}</small>}
      {locations[position] && project.dialoguePages && <div className="game-scene-context">{[-1, 1].map(offset => {
        const line = project.dialoguePages![locations[position].position.page].lines[locations[position].position.line + offset];
        return line && <p key={offset}>{offset < 0 ? "上文：" : "下文："}{line}</p>;
      })}</div>}
      <label>原文<pre>{highlighted(entry.source, marks.source)}</pre></label>
      {errorDescription && <p className="unity-offline-error" role="alert">{errorDescription}</p>}
      {!editingRejected && (candidate && candidate !== shown.translation ? <div aria-label="失败译文">
        <strong>失败译文</strong><pre>{highlighted(candidate, marks.candidate)}</pre>
        <button type="button" className="unity-btn" disabled={disabled} onClick={() => setCorrection(candidate)}>载入修改</button>
      </div> : error && !shown.translation.trim() && <p className="hint">本次记录没有可显示的候选译文。</p>)}
      <label>{editingRejected ? "修正译文" : "当前译文"}<textarea aria-label="场景译文" rows={4} value={text} disabled={disabled} onChange={e => {
        if (editingRejected || error) setCorrection(e.target.value);
        else patch({ translation: e.target.value });
      }} /></label>
      {!!issueDetails.length && <p role="status">{issueDetails.join("；")}</p>}
      {activeReview && <div><p>{activeReview.state === "uncertain" ? "待确认" : activeReview.state === "failed" ? "复核未完成" : "复核结论"}：{reviewReason}</p>{activeReview.previous !== undefined && <><label>修订前<pre>{activeReview.previous}</pre></label><button className="unity-btn" disabled={disabled} onClick={() => patch({ translation: activeReview.previous! })}>恢复修订前译文</button></>}</div>}
      {hasValidTranslation && <button className="unity-btn" disabled={disabled} onClick={confirmTranslation}>确认当前译文</button>}
    </>}><button className="game-confirm-cancel" onClick={closeEditor}>关闭</button></GameDialog>}
  </>;
}
