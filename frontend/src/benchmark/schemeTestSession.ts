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


type StoredSession = Omit<SchemeTestSession,"uploads"|"queue"|"results"> & {
  uploads: (Omit<SchemeQueuedImage,"blob"> & {blob:string})[];
  queue?: (Omit<SchemeQueuedImage,"blob"> & {blob:string})[];
  results: (Omit<SchemeTestResult,"source"|"blob"> & {source:string;blob?:string})[];
};
const hashes = new WeakMap<Blob, Promise<string>>();
let database: Promise<IDBDatabase> | undefined;
function blobKey(blob: Blob) {
  let hash = hashes.get(blob);
  if (!hash) {
    hash = blob.arrayBuffer().then(bytes=>crypto.subtle.digest("SHA-256",bytes)).then(bytes=>
      Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,"0")).join(""));
    hashes.set(blob,hash);
  }
  return hash;
}

function openDatabase() {
  return database ??= new Promise<IDBDatabase>((resolve,reject)=>{
    const opening=indexedDB.open("llmchat-scheme-test-session",2);
    opening.onupgradeneeded=()=>{
      if (!opening.result.objectStoreNames.contains("session")) opening.result.createObjectStore("session");
      opening.result.createObjectStore("blobs");
    };
    opening.onsuccess=()=>resolve(opening.result);
    opening.onerror=()=>reject(opening.error);
  }).catch(error=>{database=undefined;throw error;});
}
function requestValue<T>(request:IDBRequest<T>):Promise<T>{
  return new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
}
export async function readSchemeTestSession():Promise<SchemeTestSession|null>{
  const db=await openDatabase();
  const tx=db.transaction(["session","blobs"]);
  const store=tx.objectStore("session");
  const [saved,keys,view]=await Promise.all([requestValue(store.get("current")),requestValue(store.get("blobKeys")),requestValue(store.get("view"))]);
  if (!keys) return saved??null; // Version-one snapshots migrate on their next successful save.
  const blobs=new Map<string,Blob>();
  await Promise.all((keys as string[]).map(async key=>{
    const blob=await requestValue(tx.objectStore("blobs").get(key));
    if (!(blob instanceof Blob)) throw new Error("方案测试图片缺失："+key);
    blobs.set(key,blob);hashes.set(blob,Promise.resolve(key));
  }));
  const session=saved as StoredSession;
  const restore=(row:StoredSession["uploads"][number])=>({...row,blob:blobs.get(row.blob)!});
  return {...session,...view,uploads:session.uploads.map(restore),queue:session.queue?.map(restore),
    results:session.results.map(row=>({...row,source:blobs.get(row.source)!,blob:row.blob?blobs.get(row.blob):undefined}))};
}

let lastStored:WeakRef<SchemeTestSession>|undefined;
async function storeSession(session:SchemeTestSession){
  const {uploads,queue,results,history,jasnaOptions,...view}=session;
  const previous=lastStored?.deref();
  if(previous && uploads===previous.uploads && queue===previous.queue && results===previous.results &&
      history===previous.history && jasnaOptions===previous.jasnaOptions){
    const db=await openDatabase();
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction("session","readwrite");
      tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);
      tx.objectStore("session").put(view,"view");
    });
    lastStored=new WeakRef(session);
    return;
  }
  const db=await openDatabase(), blobs=new Map<string,Blob>();
  async function reference(blob:Blob){const key=await blobKey(blob);blobs.set(key,blob);return key;}
  const encode=async(row:SchemeQueuedImage)=>({...row,blob:await reference(row.blob)});
  const saved:StoredSession={...session,uploads:[],queue:session.queue?[]:undefined,results:[]};
  for (const row of session.uploads) saved.uploads.push(await encode(row));
  for (const row of session.queue??[]) saved.queue!.push(await encode(row));
  for (const row of session.results) saved.results.push({...row,source:await reference(row.source),blob:row.blob?await reference(row.blob):undefined});
  await new Promise<void>((resolve,reject)=>{
    const tx=db.transaction(["session","blobs"],"readwrite"), store=tx.objectStore("session"), assets=tx.objectStore("blobs");
    tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);
    const previous=store.get("blobKeys");
    previous.onsuccess=()=>{
      const known=new Set<string>(previous.result??[]);
      for(const [key,blob] of blobs)if(!known.has(key))assets.put(blob,key);
      for(const key of known)if(!blobs.has(key))assets.delete(key);
      store.put([...blobs.keys()],"blobKeys");store.put(saved,"current");store.delete("view");
    };
  });
  lastStored=new WeakRef(session);
}

let latest:SchemeTestSession|undefined;
let saving:Promise<void>|undefined;
export function saveSchemeTestSession(session:SchemeTestSession):Promise<void>{
  latest=session;
  if (!saving) {
    saving=(async()=>{
      try {
        while(latest){
          const next=latest;latest=undefined;
          await storeSession(next);
        }
      } finally { saving=undefined; }
    })();
  }
  return saving;
}
