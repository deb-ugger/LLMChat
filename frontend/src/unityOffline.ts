import type { ImageScreening } from "./gameImageScreening";
import { Channel, invoke } from "@tauri-apps/api/core";
import { unityTranslationProblem } from "./unityTokens";
import { join, resourceDir } from "@tauri-apps/api/path";
import type { RejectedTranslation } from "./translationCandidate";

export const UNITY_OUTPUT_KEY = "llmchat-unity-output-directory";
export type UnityEntry = {
  id: string; file: string; container: string; objectId: string; locator: string;
  kind: string; source: string; translation: string; selected: boolean; error: string;
  locale?: string;
  localizationKey?: string;
  dialoguePosition?: { page: number; line: number };
  rpgSystemMessage?: string;
  rpgTextKind?: "character" | "place" | "skill" | "item" | "interface";
  rpgTextContext?: string;
  layoutDraft?: string;
  translationTarget?: string;
  layoutDraftTarget?: string;
  screeningDraft?: string;
  rejectedTranslation?: RejectedTranslation;
  parentId?: string; parentLocator?: string; sourceStart?: number;
};
export type UnityImageRegion = { text: string; translation: string; translationTarget?: string; translationInput?: string; translationManual?: boolean; confidence: number | null; x0: number; y0: number; x1: number; y1: number; selected: boolean; manualSelected?: boolean; ocrConfirmed?: boolean; reviewReason?: string; error: string;
  redrawWorkflow?: import("./gameImageRedrawRouting").AutomaticRedrawWorkflow;
  beforeReview?: { translation: string; translationTarget?: string; error: string;
    reviewedSource?: string; reviewedTranslation?: string; reviewedTarget?: string; reviewedModel?: string; reviewedPrompt?: string } };
export type UnityImage = { selectionManual?: boolean; screening?: ImageScreening; id: string; file: string; container: string; objectId: string; kind: string; name: string; width: number; height: number; sourceFile: string; sourceHash: string; renderedFile: string; renderedHash: string; renderedKind?:"generated"|"imported"; renderedTarget?: string; renderedInput?: string; noTranslationNeeded?: boolean; selected: boolean; ocrCompleted: boolean; completed: boolean; error: string; regions: UnityImageRegion[] };
export type UnityFont = { file: string; container: string; objectId: string; name: string; kind: string; references?: { field: string; fileId: number; pathId: string }[] };
export type UnityInspection = { runtime: string; assemblies: { path: string; writable: boolean; reason: string }[]; catalogs: string[] };
export type UnityFontPlan = { folder: string; characterCount: number; originalReferences: number; translatedReferences: number; fontChecked: boolean; missing: number[]; fonts: UnityFont[]; requirements: string[] };
export type UnityScanMetrics = {
  parsed: number; reused: number; totalMs: number; prepareMs: number; checkMs: number; openMs: number;
  parseMs: number; decodeMs: number; reuseMs: number; saveMs: number; restoreMs: number; otherMs: number;
};
export type UnityProject = {
  version: number; root: string; folder: string; entries: UnityEntry[];
  scanRevision?: number;
  scanMetrics?: UnityScanMetrics;
  images?: UnityImage[]; imagesSkipped?: boolean; textSkipped?: boolean;
  segmentSources?: Record<string, string>;
  textMode?: "lines" | "paragraphs" | "smart";
  diagnostics?: { file: string; container: string; objectId: string; reason: string; action: string }[];
  resources?: { file: string; state: "ready" | "empty" | "partial" | "failed"; texts: number; fonts: number; failedObjects: number }[];
  fonts: UnityFont[]; warnings: string[]; hashes: Record<string, string>;
};
export type UnityPatch = { folder: string; files: number; entries: number; images?: number; fontReplacements: number; fontMappings?: string[] };
export type UnitySavedProject = { project: UnityProject | null; scanCompleted: number | null; scanTotal: number | null; includeCode: boolean | null; notices: string[] };
export type UnityWorkspace<T> = { workRoot: string; projectsRoot: string; saved: UnitySavedProject; task: T | null; installed: boolean };
export function countMissingGlyphEntries(entries: UnityEntry[], missing: number[]) {
  const counts = new Map(missing.map(code => [String.fromCodePoint(code), 0]));
  const seen = new Set<string>();
  for (const entry of entries) {
    seen.clear();
    for (const character of entry.translation || entry.source) {
      const count = counts.get(character);
      if (count === undefined || seen.has(character)) continue;
      seen.add(character);
      counts.set(character, count + 1);
    }
  }
  return counts;
}

export function mergeUnityProject(previous: UnityProject, scanned: UnityProject) {
  const key = (e: UnityEntry) => JSON.stringify([e.file, e.container, e.objectId, e.kind === "UI 文本" && e.locator === "m_Text" ? "/m_Text" : e.locator, e.kind === "UI 文本" ? "游戏文本" : e.kind, e.source]);
  const entries = new Map(previous.entries.map(e => [key(e), e]));
  const scoped = new Map<string, Set<string>>();
  const scopeKey = (e: UnityEntry) => JSON.stringify([e.file, e.container, e.objectId, e.source]);
  for (const entry of previous.entries) {
    if (entry.error || unityTranslationProblem(entry.source, entry.translation)) continue;
    const identity = scopeKey(entry);
    const values = scoped.get(identity) || new Set<string>(); values.add(entry.translation); scoped.set(identity, values);
  }
  return { ...scanned, entries: scanned.entries.map(e => {
    const saved = entries.get(key(e));
    if (saved) return { ...e, translation: saved.translation, selected: saved.selected, error: saved.error };
    const choices = scoped.get(scopeKey(e));
    return !e.translation && !e.error && choices?.size === 1 ? { ...e, translation: choices.values().next().value! } : e;
  }) };
}
export type UnityTranslationActivity = { id: string; references: number; phase: "translating" | "reusing" | "formatting" | "saving" };
export type UnityEngineProgress = { id: string; characters: number; speed: number; active: boolean; entryId?: string };
export type UnityProgress = {
  textStage?: "screening" | "names" | "layout";
  model?: string;
  detail: string; completed: number; total: number | null; folder?: string; coverageCompleted?: number; coverageTotal?: number; requests?: number; reused?: number;
  redrawFailed?: number; redrawFraction?: number; redrawSampling?: import("./gameRedrawSampling").RedrawSampling;
  translation?: { processed: number; pending: number; successful: number; failed: number; failedEntries: number; active: UnityTranslationActivity[]; last?: { id: string; failed: boolean } };
  engineStats?: UnityEngineProgress[]; engineTargetCharacters?: number;
};
export class UnityPaused extends Error { constructor(public folder: string) { super("任务已中止，进度已保存"); } }
export const unityRun = async <T>(action: string, request: object, onProgress?: (value: UnityProgress) => void, signal?: AbortSignal): Promise<T> => {
  if (signal?.aborted) throw new UnityPaused("");
  const channel = new Channel<UnityProgress>(onProgress);
  const operationId = signal ? crypto.randomUUID() : undefined;
  let stopRequest: Promise<void> | undefined;
  const stop = () => { stopRequest = invoke<void>("unity_offline_stop", { operationId }); void stopRequest.catch(() => {}); };
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const result = await invoke<T | { paused: true; folder: string }>("unity_offline_run", { action, request, onProgress: channel, operationId });
    await stopRequest;
    if (result && typeof result === "object" && "paused" in result) throw new UnityPaused(result.folder);
    return result as T;
  } finally { signal?.removeEventListener("abort", stop); }
};
export async function legacyUnityOutputDirectory() {
  return localStorage.getItem(UNITY_OUTPUT_KEY)?.trim() || await join(await resourceDir(), "unity-output");
}

export { unityTranslationProblem as unityTranslationError } from "./unityTokens";
