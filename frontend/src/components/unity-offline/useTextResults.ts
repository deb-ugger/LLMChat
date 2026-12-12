import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { gameTextNeedsNoTranslation } from "../../gameDisplayText";
import { unityTranslationError, type UnityEntry, type UnityProject } from "../../unityOffline";
import { explainUnityFailure } from "../../unityOfflineFeedback";
import type { UnityTranslationQueue } from "../../unityTranslationSession";
import { unityTranslationQuality } from "../../unityTranslationQuality";
import { unityEntryLanguage, unityLanguageLabel, type unityLanguageScope } from "../../unityWorkflow";
import { defaultGameTextFilters, limitGameText, matchesGameTextFilters, type GameTextFilters } from "../GameTextFilterMenu";

type ResultsInput = {
  project: UnityProject | null;
  importPreview: { path: string; entries: UnityEntry[] } | null;
  importIssues: readonly {id: string}[];
  scope: ReturnType<typeof unityLanguageScope>;
  source: string;
  target: string;
  onlySourceLanguage: boolean;
  hasTextDraft: boolean;
  busy: string;
  translationQueue: RefObject<UnityTranslationQueue | null>;
};

const EMPTY_ENTRIES: UnityEntry[] = [];
const PAGE_SIZE = 40;

export function useTextResults({ project, importPreview, importIssues, scope, source, target,
  onlySourceLanguage, hasTextDraft, busy, translationQueue }: ResultsInput) {
  const [textFilters, setTextFilters] = useState({ ...defaultGameTextFilters });
  const [search, setSearch] = useState("");
  const [reviewFilter, setReviewFilter] = useState<"all" | "unfinished" | "quality" | "target">("all");
  const errorsOnly = reviewFilter === "unfinished";
  const [qualityIssueId, setQualityIssueId] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [rowIssue, setRowIssue] = useState<UnityEntry | null>(null);
  const [rowJump, setRowJump] = useState<{ id: string; sequence: number; error: boolean } | null>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const tableEntries = importPreview?.entries ?? project?.entries ?? EMPTY_ENTRIES;
  const qualityCache = useMemo(() => new WeakMap<UnityEntry, { source: string; translation: string; warnings: string[] }>(), [target]);
  const qualityIssues = useMemo(() => {
    const issues = new Map<string, string[]>();
    for (const entry of tableEntries) {
      if (!importPreview && !scope.ids.has(entry.id)) continue;
      let cached = qualityCache.get(entry);
      if (!cached || cached.source !== entry.source || cached.translation !== entry.translation) {
        cached = { source: entry.source, translation: entry.translation, warnings: unityTranslationQuality(entry.source, entry.translation, target) };
        qualityCache.set(entry, cached);
      }
      const warnings = cached.warnings;
      if (warnings.length) issues.set(entry.id, warnings);
    }
    return issues;
  }, [tableEntries, importPreview, scope.ids, target, qualityCache]);
  const qualityIssue = qualityIssueId ? qualityIssues.get(qualityIssueId) : undefined;
  const entryProblem = (entry: UnityEntry) => entry.error || (!importPreview && entry.translation ? unityTranslationError(entry.source, entry.translation) : "");
  const textSearchSnapshot = useRef<{ key: string; ids: Set<string> } | null>(null);
  const targetTextIds = useMemo(() => new Set((project?.entries || []).filter(entry => gameTextNeedsNoTranslation(entry.source, target)).map(entry => entry.id)), [project?.folder, project?.entries.length, target]);
  const [locateAcrossLanguages, setLocateAcrossLanguages] = useState(false);
  useEffect(() => setLocateAcrossLanguages(false), [project?.folder, source, onlySourceLanguage]);
  const textSearchKey = JSON.stringify([locateAcrossLanguages, project?.folder, importPreview?.path, search, source, target, reviewFilter, errorsOnly, textFilters]);
  const matched = useMemo(() => {
    // Preserve result membership while typing; render the latest entry values.
    if (search && hasTextDraft && textSearchSnapshot.current?.key === textSearchKey) {
      const ids = textSearchSnapshot.current.ids;
      return tableEntries.filter(entry => ids.has(entry.id));
    }
    const query = search.toLowerCase();
    const results = tableEntries.filter(e => {
      if (!importPreview && !locateAcrossLanguages && !scope.ids.has(e.id)) return false;
      const invalid = e.error || unityTranslationError(e.source, e.translation);
      if (errorsOnly && !(importPreview ? e.error : invalid)) return false;
      const warning = qualityIssues.has(e.id), targetText = targetTextIds.has(e.id);
      if (reviewFilter === "quality" && !warning || reviewFilter === "target" && !targetText) return false;
      if (!matchesGameTextFilters(textFilters, e.selected, !!e.translation && !invalid, !!e.error, warning, targetText)) return false;
      return !query || `${e.source}\n${e.translation}\n#${e.id} · ${e.kind}${e.locale ? ` · ${unityLanguageLabel(unityEntryLanguage(e))}` : ""}\n${e.file}\n${e.container}\n${e.locator}\n对象 #${e.objectId === "0" ? e.id : e.objectId}`.toLowerCase().includes(query);
    });
    textSearchSnapshot.current = search ? { key: textSearchKey, ids: new Set(results.map(entry => entry.id)) } : null;
    return results;
  }, [tableEntries, importPreview, search, scope, errorsOnly, reviewFilter, qualityIssues, hasTextDraft, textSearchKey, targetTextIds, textFilters, locateAcrossLanguages]);
  const filtered = useMemo(() => limitGameText(matched, textFilters.limit), [matched, textFilters.limit]);
  const checkedCount = filtered.reduce((count, entry) => count + Number(entry.selected), 0);
  const hasMixedSelection = checkedCount > 0 && checkedCount < filtered.length;
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const visiblePage = Math.max(0, Math.min(page, pageCount - 1));
  const rows = filtered.slice(visiblePage * PAGE_SIZE, (visiblePage + 1) * PAGE_SIZE);
  const locateTranslationFailure = (id: string) => {
    const item = tableEntries.find(entry => entry.id === id);
    if (!item) return;
    let index = filtered.findIndex(entry => entry.id === id);
    if (index < 0) {
      const allLanguages = locateAcrossLanguages || (!importPreview && !scope.ids.has(id));
      const candidates = tableEntries.filter(entry => importPreview || allLanguages || scope.ids.has(entry.id));
      index = candidates.findIndex(entry => entry.id === id);
      setLocateAcrossLanguages(allLanguages);
      textSearchSnapshot.current = null;
      setSearch(""); setReviewFilter("all"); setTextFilters({ ...defaultGameTextFilters });
    }
    setRowIssue(null); setQualityIssueId(null);
    setPage(Math.floor(index / PAGE_SIZE));
    setRowJump(previous => ({ id, sequence: (previous?.sequence || 0) + 1, error: !!(entryProblem(item) || importIssues.some(issue => issue.id === id)) }));
  };
  useEffect(() => {
    if (!rowJump) return;
    const row = Array.from(tableRef.current?.querySelectorAll<HTMLTableRowElement>("tbody tr[data-entry-id]") || []).find(element => element.dataset.entryId === rowJump.id);
    row?.scrollIntoView({ block: "center", inline: "nearest", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    row?.focus({ preventScroll: true });
    const timer = window.setTimeout(() => setRowJump(previous => previous === rowJump ? null : previous), 2200);
    return () => window.clearTimeout(timer);
  }, [rowJump]);
  const currentRowIssue = rowIssue && tableEntries.find(entry => entry.id === rowIssue.id);
  const rowFailure = rowIssue ? explainUnityFailure(currentRowIssue && entryProblem(currentRowIssue) || rowIssue.error) : null;
  const rowQueueStatus = rowIssue ? translationQueue.current?.status(rowIssue.id) : undefined;
  const rowRetryQueued = rowQueueStatus === "pending" || rowQueueStatus === "active" || !!rowIssue && busy === `重试条目 #${rowIssue.id}`;
  useEffect(() => {
    if (currentRowIssue && currentRowIssue.translation && !entryProblem(currentRowIssue)) setRowIssue(null);
  }, [tableEntries, rowIssue?.id]);

  const qualityActive = textFilters.quality || reviewFilter === "quality";
  const onFilterChange = (next: GameTextFilters) => {
    setTextFilters(next); setLocateAcrossLanguages(false); setReviewFilter("all"); setPage(0);
  };
  const toggleQuality = () => {
    setSearch("");
    onFilterChange({ ...defaultGameTextFilters, quality: !qualityActive });
  };
  const onSearch = (value: string) => { setSearch(value); setPage(0); };
  const onLimitChange = (limit: string) => { setTextFilters(previous => ({ ...previous, limit })); setPage(0); };
  const onOpenRowIssue = (entry: UnityEntry) => {
    setQualityIssueId(null);
    setRowIssue({ ...entry, error: entryProblem(entry) });
  };
  const onOpenQualityIssue = (id: string) => { setRowIssue(null); setQualityIssueId(id); };
  return {
    tableRef, textFilters, matchedCount: matched.length, filtered, errorsOnly, search, reviewFilter, page,
    checkedCount, hasMixedSelection, rows, rowJump, qualityIssues, locateAcrossLanguages, visiblePage, pageCount,
    rowIssue, rowFailure, rowQueueStatus, rowRetryQueued, qualityIssue, qualityIssueId, entryProblem,
    setSearch, setPage, setReviewFilter, setQualityIssueId, setRowIssue, setRowJump, locateTranslationFailure,
    qualityActive, toggleQuality, onSearch, onLimitChange, onFilterChange, onOpenRowIssue, onOpenQualityIssue,
    clearSearchSnapshot: () => { textSearchSnapshot.current = null; },
  };
}
