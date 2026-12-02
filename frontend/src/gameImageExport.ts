import { requestApiJson } from "./api";
import { toFriendlyError } from "./friendlyError";

export type GameImageConfirmationBox = {
  id: string;
  role: "translate" | "repair" | "protect";
  rect: [number, number, number, number];
};

export type GameImageConfirmationLookup = {
  gamePath: string;
  imageId: string;
  layer: "translation" | "mosaic";
};

export type GameImageConfirmationInput = GameImageConfirmationLookup & {
  sourceHash: string;
  candidateVersion: string;
  pngSha256: string;
  groupId?: string | null;
  modelId?: string | null;
  targetLanguage?: string;
  renderedKind?: "generated" | "imported";
  maskMode: "boxes" | "whole-image";
  boxes: GameImageConfirmationBox[];
};

export type GameImageConfirmed = {
  state: "confirmed";
  confirmationId: string;
  candidateVersion: string;
  pngSha256: string;
  confirmationGameRootFingerprint?: string;
  gameRootFingerprint?: string;
};

export type GameImageConfirmationStatus = (GameImageConfirmed |
  { state: "needsConfirmation"; reason: string; message: string }) & { bytes?: number };

export type GameImageExportEngine = "rpg-maker-mv" | "rpg-maker-mz" | "wolf";

export type GameImageExportDigest = {
  bytes: number;
  sha256: string;
};

type GameImageExportBox<Role extends string> = {
  id: string;
  role: Role;
  rect: [left: number, top: number, right: number, bottom: number];
};

type GameImageExportLayerBase = {
  confirmationId: string;
  groupId: string | null;
  candidateVersion: string;
  pngSha256: string;
};

export type GameImageExportTranslationLayer = GameImageExportLayerBase & {
  layer: "translation";
  targetLanguage: string;
} & (
  | { renderedKind: "generated"; maskMode: "boxes"; boxes: GameImageExportBox<"translate">[] }
  | { renderedKind: "imported"; maskMode: "whole-image"; boxes: [] }
);

export type GameImageExportMosaicLayer = GameImageExportLayerBase & {
  layer: "mosaic";
  modelId: string | null;
  maskMode: "boxes";
  boxes: GameImageExportBox<"repair" | "protect">[];
};

export type GameImageExportFile = GameImageExportDigest & {
  relativePath: string;
  kind: "translated" | "mosaic" | "composed";
  original: GameImageExportDigest;
  sourceImage: {
    id: string;
    relativePath: string;
    sourceHash: string;
    width: number;
    height: number;
    layers: (GameImageExportTranslationLayer | GameImageExportMosaicLayer)[];
  };
  boxIds: string[];
};

export type GameImageExportManifest = {
  schemaVersion: 1;
  packageId: string;
  engine: GameImageExportEngine;
  gameRootFingerprint: string;
  confirmationGameRootFingerprint?: string;
  composeRuleVersion: 1;
  generatedAt: string;
  toolVersion: string;
  baseline: {
    algorithm: "sha256-anchors-and-targets-v1";
    marker: GameImageExportDigest & { relativePath: string };
  };
  files: GameImageExportFile[];
};

type TranslationSelection = { confirmationId: string; renderedHash: string };
type MosaicSelection = { confirmationId: string; pngSha256: string };

export type GameImageExportImageSelection = {
  imageId: string;
  sourceHash: string;
} & (
  | { translation: TranslationSelection; mosaic?: MosaicSelection }
  | { translation?: never; mosaic: MosaicSelection }
);

export function sameGameImageExportInputs(sources: readonly { imageId: string; sourceHash: string; renderedHash?: string; mosaic: boolean }[],
  images: readonly GameImageExportImageSelection[]) {
  const entries = new Map(sources.map(source => [source.imageId, source]));
  return entries.size === sources.length && images.length === entries.size && images.every(image => {
    const source = entries.get(image.imageId);
    if (!source || source.sourceHash !== image.sourceHash || source.renderedHash !== image.translation?.renderedHash ||
      source.mosaic !== !!image.mosaic) return false;
    return entries.delete(image.imageId);
  });
}

export type GameImageExportGenerateRequest = {
  gamePath: string;
  outputDir: string;
  images: GameImageExportImageSelection[];
};

export type GameImageExportApplyRequest = {
  gamePath: string;
  packagePath: string;
  reuse?: { manifestSha256: string; images: GameImageExportImageSelection[] };
};

export type GameImageExportReceiptLookup = Pick<GameImageExportApplyRequest, "gamePath" | "packagePath">;
export type GameImageExportKind = GameImageExportFile["kind"];
export type GameImageExportReceiptState = "applied" | "partiallyRestored" | "restored";
export type GameImageExportLayerStates = Partial<Record<GameImageExportKind, {
  state: GameImageExportReceiptState;
  appliedFiles: number;
  restoredFiles: number;
}>>;
export type GameImageExportRestoreRequest = GameImageExportReceiptLookup & { kinds?: GameImageExportKind[] };

type GameImageExportPackageResult = {
  packageId: string;
  packagePath: string;
  manifestSha256: string;
  files: number;
  bytes?: number;
};

export type GameImageExportGenerateResult = GameImageExportPackageResult & { skipped: number };
export type GameImageExportMigrationResult = GameImageExportPackageResult & { bytes: number };

type GameImageExportLegacySelection = { relativePath: string; kind: GameImageExportKind };
export type GameImageExportLegacyScan = {
  entries: (GameImageExportLegacySelection & {
    imageId: string;
    state: "migratable" | "source-mismatch" | "missing-backup" | "unsupported";
    detail: string;
  })[];
  totals: { migratable: number; blocked: number };
};

type GameImageExportLegacyMigrationRequest = {
  gamePath: string;
  outputDir: string;
  entries: GameImageExportLegacySelection[];
};

export type GameImageExportWarning = { code: string; message: string };

export type GameImageExportReceipt = {
  schemaVersion: 1;
  packageId: string;
  transactionId: string;
  gameRootId: string;
  planSha256: string;
  state: GameImageExportReceiptState;
  warning?: GameImageExportWarning;
  files: {
    kind?: GameImageExportKind;
    state?: "applied" | "restored";
    relativePath: string;
    backupPath: string;
    before: GameImageExportDigest;
    after: GameImageExportDigest;
  }[];
};

export type GameImageExportReceiptStatus = {
  receipt: GameImageExportReceipt;
  applied: boolean;
  canRestore: boolean;
  needsRecovery: boolean;
  layerRestoreSupported: boolean;
  layers: GameImageExportLayerStates;
  bytes?: number;
};

export type GameImageExportApplyResult = GameImageExportReceipt & { state: "applied"; alreadyApplied: boolean; bytes?: number };
export type GameImageExportRestoreResult = Omit<GameImageExportReceipt, "warning"> & {
  state: "partiallyRestored" | "restored";
  // Legacy and interrupted restores can return a plain message instead of the receipt warning.
  warning?: GameImageExportWarning | string;
};

type GameImageExportRemoveRequest = { packagePath: string } &
  ({ restoreFirst: true; gamePath: string } | { restoreFirst?: false });
type GameImageExportRemoveResult = { restored: boolean; removed: true };

export type GameImageExportFailure = {
  code: string;
  message: string;
  detail?: string;
};

export type GameImageExportProgress = {
  phase: "snapshot" | "compose" | "copy" | "publish";
  completed: number;
  total: number;
  relativePath: string;
};

export type GameImageExportQueued = { operationId: string; state: "queued" };

export type GameImageExportCancelResult = { state: "cancelling" | "cancelled" };

export type GameImageExportResult = GameImageExportGenerateResult | GameImageExportMigrationResult | GameImageExportApplyResult | GameImageExportRestoreResult;

type StatusBase = {
  operationId: string;
  lastSeq: number;
  progress: GameImageExportProgress | null;
};

export type GameImageExportTerminalStatus<Result = GameImageExportResult> = StatusBase & (
  | { state: "succeeded"; result: Result; error: null }
  | { state: "failed"; result: null; error: GameImageExportFailure }
  | { state: "cancelled"; result: Result | null; error: GameImageExportFailure | null }
);

export type GameImageExportOperationStatus<Result = GameImageExportResult> =
  | (StatusBase & { state: "queued" | "running" | "cancelling"; result: null; error: null })
  | GameImageExportTerminalStatus<Result>;

const BASE = "/api/game-image-exports";
const receiptWarnings = new Map<string, GameImageExportWarning>();
const warningListeners = new Set<() => void>();

export const gameImageExportWarning = (packagePath: string) => receiptWarnings.get(packagePath);

export function subscribeGameImageExportWarnings(listener: () => void) {
  warningListeners.add(listener);
  return () => { warningListeners.delete(listener); };
}

function publishReceiptWarning(packagePath: string, warning?: GameImageExportWarning) {
  const previous = receiptWarnings.get(packagePath);
  if (previous?.code === warning?.code && previous?.message === warning?.message) return;
  if (warning) receiptWarnings.set(packagePath, warning);
  else receiptWarnings.delete(packagePath);
  for (const listener of warningListeners) listener();
}

async function request<Result>(path: string, init?: RequestInit): Promise<Result> {
  try {
    return await requestApiJson<Result>(BASE + path, init);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    const transportError = error as Error & { status?: number; response?: { error?: Partial<GameImageExportFailure> } };
    const failure = transportError.response?.error;
    if (typeof failure?.code !== "string" || typeof failure.message !== "string") throw error;
    throw Object.assign(new Error(toFriendlyError(failure.message), { cause: error }), {
      status: transportError.status,
      code: failure.code,
      detail: failure.detail,
      response: transportError.response,
    });
  }
}

function post<Result>(path: string, body: object, signal?: AbortSignal) {
  return request<Result>(path, { method: "POST", body: JSON.stringify(body), signal });
}

function operationPath(operationId: string) {
  return "/operations/" + encodeURIComponent(operationId);
}

export const gameImageExportApi = {
  confirm: (body: GameImageConfirmationInput, signal?: AbortSignal) =>
    post<GameImageConfirmed>("/confirm", body, signal),
  confirmationStatus: (body: GameImageConfirmationLookup & { packagePath?: string }, signal?: AbortSignal) =>
    post<GameImageConfirmationStatus>("/confirmation-status", body, signal),
  legacyStatus: (gamePath: string, signal?: AbortSignal) =>
    post<{ installed: boolean }>("/legacy-status", { gamePath }, signal),
  scanLegacy: (gamePath: string, signal?: AbortSignal) =>
    post<GameImageExportLegacyScan>("/legacy/scan", { gamePath }, signal),
  migrateLegacy: (body: GameImageExportLegacyMigrationRequest, signal?: AbortSignal) =>
    post<GameImageExportQueued>("/legacy/migrate", body, signal),
  generate: (body: GameImageExportGenerateRequest, signal?: AbortSignal) =>
    post<GameImageExportQueued>("/generate", body, signal),
  status: <Result = GameImageExportResult>(operationId: string, signal?: AbortSignal) =>
    request<GameImageExportOperationStatus<Result>>(operationPath(operationId), { signal }),
  apply: (body: GameImageExportApplyRequest, signal?: AbortSignal) =>
    post<GameImageExportQueued>("/apply", body, signal),
  restore: (body: GameImageExportRestoreRequest, signal?: AbortSignal) =>
    post<GameImageExportQueued>("/restore", body, signal),
  queryReceipt: async (body: GameImageExportReceiptLookup, signal?: AbortSignal) => {
    const status = await post<GameImageExportReceiptStatus>("/receipts/query", body, signal);
    if (!signal?.aborted) publishReceiptWarning(body.packagePath, status.applied ? status.receipt.warning : undefined);
    return status;
  },
  cancel: (operationId: string, signal?: AbortSignal) =>
    post<GameImageExportCancelResult>(operationPath(operationId) + "/cancel", {}, signal),
  remove: async (body: GameImageExportRemoveRequest, signal?: AbortSignal) => {
    const result = await post<GameImageExportRemoveResult | undefined>("/remove", body, signal);
    publishReceiptWarning(body.packagePath);
    return result;
  },
};

type PollOptions<Result> = {
  signal?: AbortSignal;
  intervalMs?: number;
  onStatus?: (status: GameImageExportOperationStatus<Result>) => void;
};

function pause(intervalMs: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, intervalMs);
    function onAbort() {
      clearTimeout(timer);
      reject(signal?.reason);
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Aborting the poll stops observation. Use the cancel request to stop the operation. */
export async function pollGameImageExport<Result = GameImageExportResult>(
  operationId: string,
  { signal, intervalMs = 500, onStatus }: PollOptions<Result> = {},
): Promise<GameImageExportTerminalStatus<Result>> {
  for (;;) {
    signal?.throwIfAborted();
    const status = await gameImageExportApi.status<Result>(operationId, signal);
    onStatus?.(status);
    if (status.state === "succeeded" || status.state === "failed" || status.state === "cancelled") return status;
    await pause(intervalMs, signal);
  }
}
