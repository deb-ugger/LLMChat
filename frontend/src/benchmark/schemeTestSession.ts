import type { AnnotatedImage } from "./imageSampleSet";
import type { SchemeId } from "./schemeTests";
import type { DatasetPart } from "./trainingDatasets";
import type { MosaicBox } from "../gameMosaic";
import type { JasnaOptions } from "../jasna";

type Mask = { box: MosaicBox; part: DatasetPart | "" };
export type SchemeMaskHistory = { masks: Mask[]; past: Mask[][]; future: Mask[][] };
export type SchemeTestResult = { id: string; image: AnnotatedImage; engine: SchemeId; seed: number; seconds?: number; cached?: boolean; timingScope?: "batch"; cacheKey?: string; detectionOnly?:boolean;
  boxes: MosaicBox[]; source: Blob; blob?: Blob; detected?: MosaicBox[]; error?: string; jasnaOptions?:JasnaOptions };
export type SchemeQueuedImage = { image: AnnotatedImage; blob: Blob; sourcePath?: string };
export type SchemeImageFilter = "all" | "queued" | "unqueued" | "masks" | "no-masks" | "tested" | "untested";
export type SchemeTestSession = {
  path: string; activeId: string; selected: string[]; engines: SchemeId[]; seed: number;
  jasnaOptions?:JasnaOptions;
  queue?: SchemeQueuedImage[]; queueSelected?: string[]; browserOpen?: boolean; imageFilter?: SchemeImageFilter;
  search: string; page: number; controlsHidden: boolean; maxPerRow: number; status: string;
  collapsedEnvironments?: SchemeId[];
  expandedEnvironments?: SchemeId[];
  history: Record<string, SchemeMaskHistory>;
  uploads: SchemeQueuedImage[];
  results: SchemeTestResult[];
};

let database: Promise<IDBDatabase> | undefined;
let writes: Promise<void> = Promise.resolve();
function openDatabase() {
  return database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const opening = indexedDB.open("llmchat-scheme-test-session", 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore("session");
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error);
  }).catch(error => { database = undefined; throw error; });
}

export async function readSchemeTestSession(): Promise<SchemeTestSession | null> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("session", "readonly"), request = transaction.objectStore("session").get("current");
    transaction.oncomplete = () => resolve(request.result ?? null);
    transaction.onabort = () => reject(transaction.error);
  });
}

/** Blob snapshots keep uploaded originals and generated results across window/app restarts. */
export function saveSchemeTestSession(session: SchemeTestSession): Promise<void> {
  const write = writes.catch(() => {}).then(async () => {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction("session", "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      transaction.objectStore("session").put(session, "current");
    });
  });
  writes = write;
  return write;
}
