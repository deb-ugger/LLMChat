import { invoke, isTauri } from "@tauri-apps/api/core";
import type { JasnaTab } from "./jasnaLayout";
import type { JasnaOptions } from "./jasna";
import type { JasnaOutputRecord } from "./jasnaHistory";

export type JasnaItem = { id: string; input: string; state: "queued" | "running" | "done" | "failed" | "stopped" | "skipped";
  configuration?: JasnaOptions; imageRegions?:number[][]; outputDirectory?: string; kind?: "folder" | "benchmark"; outputToken?: string; outputs?: string[]; unchanged?: boolean; output?: string; error?: string; log?: string; seconds?: number; parameters?: string };
export type JasnaNumericField = "steps" | "strength" | "seed";
export function appendJasnaInputs(previous: JasnaItem[], additions: Pick<JasnaItem, "input" | "imageRegions">[]): JasnaItem[] {
  const seen = new Set(previous.map(item => item.input));
  const added: JasnaItem[] = [];
  for (const addition of additions) {
    if (seen.has(addition.input)) continue;
    seen.add(addition.input);
    added.push({ ...addition, id: crypto.randomUUID(), state: "queued" });
  }
  return added.length ? [...previous, ...added] : previous;
}

export type JasnaSession = { items: JasnaItem[]; selected: string; options: JasnaOptions;
  drafts: Record<JasnaNumericField, string>; status: string; history?: JasnaOutputRecord[];
  viewState?: { tab: JasnaTab; resultIndex: number;
    dataset: { path: string; open: boolean; selected: string[]; active: string; search: string; filter: string; page: number } } };

let database: Promise<IDBDatabase> | undefined;
let writes = Promise.resolve();
function openDatabase() {
  return database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("llmchat-jasna-session", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("session");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch(error => { database = undefined; throw error; });
}

async function readBrowserSession(): Promise<JasnaSession | null> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction("session", "readonly"), request = transaction.objectStore("session").get("current");
    transaction.oncomplete = () => resolve(request.result ?? null);
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function readJasnaSession(): Promise<JasnaSession | null> {
  if (!isTauri()) return readBrowserSession();
  const saved = await invoke<JasnaSession | null>("read_jasna_session");
  if (saved) return saved;
  // The workspace saves restored browser records through the native writer.
  return readBrowserSession();
}

export function saveJasnaSession(session: JasnaSession): Promise<void> {
  const snapshot = structuredClone(session);
  const write = writes.catch(() => {}).then(async () => {
    if (isTauri()) {
      await invoke("write_jasna_session", { session: snapshot });
      return;
    }
    const database = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction("session", "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      transaction.objectStore("session").put(snapshot, "current");
    });
  });
  writes = write;
  return write;
}
