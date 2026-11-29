import type { JasnaOptions } from "./jasna";
import type { JasnaOutputRecord } from "./jasnaHistory";

export type JasnaItem = { id: string; input: string; state: "queued" | "running" | "done" | "failed" | "stopped" | "skipped";
  configuration?: JasnaOptions; outputDirectory?: string; kind?: "folder" | "benchmark"; outputToken?: string; outputs?: string[]; unchanged?: boolean; output?: string; error?: string; log?: string; seconds?: number; parameters?: string };
export type JasnaNumericField = "steps" | "strength" | "seed";
export type JasnaSession = { items: JasnaItem[]; selected: string; options: JasnaOptions;
  drafts: Record<JasnaNumericField, string>; status: string; history?: JasnaOutputRecord[] };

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

export async function readJasnaSession(): Promise<JasnaSession | null> {
  const database = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction("session", "readonly"), request = transaction.objectStore("session").get("current");
    transaction.oncomplete = () => resolve(request.result ?? null);
    transaction.onabort = () => reject(transaction.error);
  });
}

export function saveJasnaSession(session: JasnaSession): Promise<void> {
  const write = writes.catch(() => {}).then(async () => {
    const database = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction("session", "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      transaction.objectStore("session").put(session, "current");
    });
  });
  writes = write;
  return write;
}
