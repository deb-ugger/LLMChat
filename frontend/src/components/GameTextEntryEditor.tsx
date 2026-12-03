import { useEffect, useState, type ReactNode } from "react";
import { DialogFrame } from "./ConfirmDialog";
import { gameFormatTokens } from "../gameDisplayText";
import { currentGameSemanticReview, gameSemanticIssueLabel, gameSemanticReviewReason, gameSemanticReviewReasonComplete,
  gameTextNumberValues, gameTextPerspectiveEvidence, outstandingGameSemanticIssues, type GameSemanticEntry, type GameSemanticIssue } from "../gameTextSemantics";
import { gameEntrySceneLocations, gameEntrySceneTranslations, gameSceneKey, gameSceneLabel, type GameSceneTranslation } from "../gameTextScenes";
import { createGameTextValidator, gameTextImportPartial, type GameTextEntry, type GameTextProject } from "../gameTextProject";
import { gameLegacyTermVariantMarks, gameTextFailureMarks } from "../gameTextDiagnostics";
import { gameTranslationHeading, type TranslationMarks, type TranslationSpan } from "../translationCandidate";
import "./GameTextEntryEditor.css";

function highlighted(text: string, spans: readonly TranslationSpan[] = [], markClass = "game-text-error-mark"): ReactNode {
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const { start, end } of [...spans].sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (start < cursor || end <= start || end > text.length) continue;
    parts.push(text.slice(cursor, start), <mark key={start} className={markClass}>{text.slice(start, end)}</mark>);
    cursor = end;
  }
  return <>{parts}{text.slice(cursor)}</>;
}

function sourceNumberSpans(source: string, values: readonly string[]) {
  const masked = source.replace(gameFormatTokens(), token => " ".repeat(token.length));
  return [...masked.matchAll(/[+＋\-－]?[0-9０-９]+(?:[.．][0-9０-９]+)?[%％]?/gu)]
    .filter(match => values.includes(match[0].normalize("NFKC")))
    .map(match => ({ start: match.index, end: match.index + match[0].length }));
}

type TextReviewEditor = {
  position: number;
  reference: GameSemanticEntry;
  drafts: Partial<Record<number, string>>;
};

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
  const readReference = (position: number): GameSemanticEntry => {
    const location = locations[position]?.location;
    const scene = location && scenes.find(value => gameSceneKey(value) === gameSceneKey(location));
    return scene ? { ...entry, translation: scene.translation, translationTarget: scene.target, error: scene.error,
      semanticReview: scene.semanticReview, rejectedTranslation: scene.rejectedTranslation, layoutDraft: undefined,
      sceneContextPending: !scene.contextKnown } : { ...entry, sceneContextPending: locations.length > 1 };
  };
  const beginEditing = (sceneKey?: string): TextReviewEditor => {
    const position = preferredPosition(sceneKey);
    return { position, reference: readReference(position), drafts: {} };
  };
  const [editor, setEditor] = useState<TextReviewEditor | undefined>(() => requestedReview ? beginEditing(requestedReview.sceneKey) : undefined);
  const opened = editor !== undefined;
  const position = editor?.position ?? 0;
  const draft = editor?.drafts[position];
  const setDraft = (value: string) => setEditor(current => current && { ...current, drafts: { ...current.drafts, [current.position]: value } });
  const [legacyTerms, setLegacyTerms] = useState<{ candidate: string; marks: TranslationMarks }>();
  const failed = !!entry.error;
  const issues = !failed && entry.translation.trim() ? outstandingGameSemanticIssues(entry, target, project.glossary) : [];
  const review = !failed && entry.translation.trim() ? currentGameSemanticReview(entry, target) : undefined;
  const partial = gameTextImportPartial(entry);
  const openEditor = () => setEditor(beginEditing());
  const location = locations[position]?.location;
  const shown = editor?.reference ?? entry;
  const storedCandidate = shown.rejectedTranslation;
  const candidate = storedCandidate && (!storedCandidate.target || storedCandidate.target === target) ? storedCandidate.text
    : shown.error && (!shown.layoutDraftTarget || shown.layoutDraftTarget === target) ? shown.layoutDraft : undefined;
  const editingDraft = draft !== undefined;
  const text = draft ?? shown.translation;
  const validate = opened ? createGameTextValidator(!!project.messageCore, target) : undefined;
  const error = shown.error || (shown.translation.trim() ? validate?.(entry.source, shown.translation) : "") || "";
  const draftError = editingDraft && text.trim() ? validate?.(entry.source, text) : undefined;
  const heading = opened && candidate ? gameTranslationHeading(entry.source, candidate) : "";
  const oldMarks = opened && candidate && !storedCandidate?.marks ? gameTextFailureMarks(entry.source, candidate, error) : {};
  const unresolvedMarker = !storedCandidate?.marks && /未保留原文参数或控制符/u.test(error) && !oldMarks.source?.length && !oldMarks.candidate?.length;
  useEffect(() => {
    if (!opened || !candidate || !unresolvedMarker) return;
    let active = true;
    void gameLegacyTermVariantMarks(entry.source, candidate, target, project.entries).then(marks => {
      if (active) setLegacyTerms({ candidate, marks });
    }).catch(() => {});
    return () => { active = false; };
  }, [opened, candidate, unresolvedMarker, entry.source, target, project.entries]);
  const legacy = unresolvedMarker && target === "zh-CN" && candidate && legacyTerms?.candidate === candidate && legacyTerms.marks.source?.length ? legacyTerms.marks : undefined;
  const marks = storedCandidate?.marks ?? legacy ?? oldMarks;
  const errorDescription = heading ? `译文多出了首行标题「${heading.trim()}」`
    : legacy && unresolvedMarker ? "候选译文与已用术语存在简繁字形差异"
      : unresolvedMarker && candidate ? "旧记录报告保护标记不一致，当前候选里未发现原文参数缺失" : error;
  const validReference = opened && !!shown.translation.trim() && !error;
  const hasValidTranslation = !!text.trim() && !(editingDraft ? draftError : error);
  const activeReview = validReference ? currentGameSemanticReview(shown, target) : undefined;
  const incompleteReviewReason = !!activeReview && activeReview.state !== "failed" && !gameSemanticReviewReasonComplete(activeReview.reason);
  const reviewReason = activeReview && !incompleteReviewReason ? gameSemanticReviewReason(activeReview.reason) : "";
  const requestedIssues = activeReview?.state === "uncertain" && requestedReview?.sceneKey === (locations.length > 1 && location ? gameSceneKey(location) : undefined) ? requestedReview?.issues : undefined;
  const reviewIssues = validReference ? requestedIssues ?? outstandingGameSemanticIssues(shown, target, project.glossary) : [];
  const availableEvidence = incompleteReviewReason ? [...new Set(reviewIssues.map(issue => issue.code === "perspective"
    ? gameTextPerspectiveEvidence(entry.source, shown.translation) ?? issue.detail : issue.detail).filter(Boolean))] : [];
  const reviewGroups = new Map<string, Set<string>>();
  for (const issue of reviewIssues) {
    const label = gameSemanticIssueLabel(issue.code);
    const details = reviewGroups.get(label) ?? new Set<string>();
    if (issue.detail && issue.detail !== reviewReason && issue.detail !== activeReview?.reason) {
      details.add(issue.code === "numbers" && issue.detail.startsWith("数值写法需要核对（原文 ") ? "请核对数值、增减方向和百分比。" : issue.detail);
    }
    reviewGroups.set(label, details);
  }
  const numberComparison = reviewIssues.some(issue => issue.code === "numbers")
    ? { source: gameTextNumberValues(entry.source), translation: gameTextNumberValues(shown.translation) } : undefined;
  const reviewStatus = activeReview?.state === "uncertain" ? "待人工确认" : activeReview?.state === "failed" ? "复核未完成"
    : reviewGroups.size ? "待复核" : undefined;
  const patch = (value: Partial<GameSemanticEntry>) => {
    if (location && locations.length > 1) onSceneChange({ ...location, source: entry.source, target, translation: value.translation ?? shown.translation,
      error: value.translation !== undefined ? "" : shown.error, contextKnown: true, semanticReview: value.semanticReview,
      rejectedTranslation: value.semanticReview?.state === "checked" ? undefined : storedCandidate });
    else onChange(value);
  };
  const confirmTranslation = () => {
    const semanticReview = { translation: text, target, state: "checked" as const, reason: "人工确认当前译文", issues: [] };
    patch({ translation: text, semanticReview });
    setEditor(current => {
      if (!current) return current;
      const drafts = { ...current.drafts };
      delete drafts[position];
      return { ...current, drafts, reference: { ...shown, translation: text, translationTarget: target, error: "", semanticReview,
        sceneContextPending: false, rejectedTranslation: undefined, layoutDraft: undefined } };
    });
  };
  const closeEditor = () => {
    if (requestedReview) requestedReview.onClose();
    else setEditor(undefined);
  };
  if (!opened && locations.length <= 1 && !failed && !entry.rejectedTranslation && !issues.length && !review && !partial) return null;
  const showButton = !requestedReview && (!manualReviewInList || locations.length > 1 || review?.state !== "uncertain");
  const showReviewedText = editingDraft && text !== shown.translation && !!shown.translation.trim() && !!(reviewStatus || activeReview);
  return <>{showButton && <div className="game-text-entry-quality"><button type="button" className="unity-btn" aria-haspopup="dialog" disabled={disabled} onClick={openEditor}>{locations.length > 1 ? `${locations.length} 处场景` : failed || entry.rejectedTranslation ? "失败详情" : review?.state === "uncertain" ? "待确认" : issues.length || partial ? "待复核" : review?.state === "changed" ? "复核已修订" : "复核记录"}</button></div>}
    {opened && <DialogFrame className="game-text-scene-editor" title={error ? "翻译失败" : "场景与复核"}
      titleMeta={`第 ${entry.id} 条`} onCancel={closeEditor} details={<>
        {errorDescription ? <section className="game-entry-review-focus is-error" role="alert">
          <h3>译文校验未通过</h3>
          <p>{errorDescription}</p>
        </section> : reviewStatus && <section className="game-entry-review-focus" aria-label="核对重点">
          <div className="game-entry-review-focus-heading">
            <h3><svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <circle cx="9" cy="9" r="6.5" /><path d="M9 5.7v3.6" strokeLinecap="round" /><circle cx="9" cy="12" r=".7" fill="currentColor" stroke="none" />
            </svg>{reviewGroups.size === 1 ? [...reviewGroups.keys()][0] : "核对重点"}</h3>
            <span className="game-entry-review-badge">{reviewStatus}</span>
          </div>
          {reviewGroups.size ? [...reviewGroups].map(([label, details]) => <div className="game-entry-review-issue" key={label}>
            {reviewGroups.size > 1 && <strong>{label}</strong>}
            {[...details].map(detail => <p key={detail}>{detail}</p>)}
          </div>) : <p>结合原文和复核时的译文核对。</p>}
          {numberComparison && (numberComparison.source.length > 0 || numberComparison.translation.length > 0) &&
            <dl className="game-entry-number-comparison" aria-label="数值对照">
              <div><dt>原文</dt><dd><mark>{numberComparison.source.join("、") || "无"}</mark></dd></div>
              <div><dt>{activeReview ? "复核时译文" : "原有译文"}</dt><dd><mark>{numberComparison.translation.join("、") || "无"}</mark></dd></div>
            </dl>}
        </section>}
        {locations.length > 1 && <label className="game-entry-scene-choice">场景<select value={position} onChange={e => {
          const next = Number(e.target.value);
          setEditor(current => current && { ...current, position: next, reference: readReference(next) });
        }}>{locations.map(({ location }, index) => <option key={gameSceneKey(location)} value={index}>{gameSceneLabel(location)}</option>)}</select></label>}
        {location && locations.length <= 1 && <small className="game-entry-scene-location">{gameSceneLabel(location)}</small>}
        {locations[position] && project.dialoguePages && <div className="game-scene-context" aria-label="场景上下文">{[-1, 1].map(offset => {
          const line = project.dialoguePages![locations[position].position.page]?.lines[locations[position].position.line + offset];
          return line && <p key={offset}><strong>{offset < 0 ? "上文" : "下文"}</strong>{line}</p>;
        })}</div>}
        <div className="game-entry-text-compare">
          <section aria-label="原文">
            <h3>原文</h3>
            <pre>{marks.source?.length || !numberComparison ? highlighted(entry.source, marks.source)
              : highlighted(entry.source, sourceNumberSpans(entry.source, numberComparison.source), "game-text-number-mark")}</pre>
          </section>
          <label><span>{editingDraft ? "修改草稿" : "当前译文"}</span>
            <textarea aria-label="场景译文" rows={4} value={text} disabled={disabled} aria-invalid={!!draftError}
              onChange={e => setDraft(e.target.value)} />
            {draftError && <small className="unity-offline-error" role="status">{draftError}</small>}
          </label>
        </div>
        {!editingDraft && (candidate && candidate !== shown.translation ? <section className="game-entry-rejected" aria-label="失败译文">
          <h3>失败译文</h3><pre>{highlighted(candidate, marks.candidate)}</pre>
          <button type="button" className="unity-btn" disabled={disabled} onClick={() => setDraft(candidate)}>载入修改</button>
        </section> : error && !shown.translation.trim() && <p className="hint">本次记录没有可显示的候选译文。</p>)}
        {(incompleteReviewReason || reviewReason || activeReview?.previous !== undefined || showReviewedText) && <section className="game-entry-review-record" aria-label="复核依据" key={location && gameSceneKey(location)}>
          <header className="game-entry-review-record-heading"><h3>复核依据</h3>{incompleteReviewReason ? <small>模型说明不完整</small>
            : reviewReason && <small>{reviewReason === "人工确认当前译文" ? "人工确认" : activeReview?.state === "failed" ? "复核状态" : "模型说明"}</small>}</header>
          <div className="game-entry-review-record-body">
            {showReviewedText && <section><h3>{activeReview ? "复核时译文" : "原有译文"}</h3><pre>{shown.translation}</pre></section>}
            {incompleteReviewReason && <p>{availableEvidence.length ? availableEvidence.join("；") : "请结合原文、复核时的译文和场景核对。"}</p>}
            {reviewReason && <p>{reviewReason}</p>}
            {activeReview?.previous !== undefined && <section><h3>修订前</h3><pre>{activeReview.previous}</pre>
              <button type="button" className="unity-btn" disabled={disabled} onClick={() => setDraft(activeReview.previous!)}>载入修订前译文</button>
            </section>}
          </div>
        </section>}
      </>}>
      <p className="game-entry-save-note">确认后应用到文本页，再保存到文件。</p>
      <button type="button" className="game-confirm-cancel" onClick={closeEditor}>关闭</button>
      {hasValidTranslation && <button type="button" className="game-confirm-primary" disabled={disabled} onClick={confirmTranslation}>确认当前译文</button>}
    </DialogFrame>}
  </>;
}
