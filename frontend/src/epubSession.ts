import { readingSessionStore } from "./readingSessionStore";

export type EpubSessionMeta = {
  filePath: string;
  fileName: string;
  fileSize: number;
  lastModified: number;
  /** EPUB CFI for reading position */
  cfi: string;
  href?: string;
  outlineOpen: boolean;
};

export type EpubSession = EpubSessionMeta;

export type EpubRecentSummary = {
  id: string;
  filePath: string;
  fileName: string;
  fileSize: number;
  lastModified: number;
  openedAt: number;
  cfi: string;
};

const store = readingSessionStore<EpubSession>("llmchat-epub-session", 1);
export const saveEpubSession = store.save;
export const saveEpubSessionMeta = store.update;
export const loadEpubSession = store.current;
export const loadRecentEpub = store.recent;
export const removeRecentEpub = store.remove;

export async function listRecentEpubs(): Promise<EpubRecentSummary[]> {
  return (await store.list()).map((e) => ({
    id: e.id,
    filePath: e.filePath,
    fileName: e.fileName,
    fileSize: e.fileSize,
    lastModified: e.lastModified,
    openedAt: e.openedAt,
    cfi: e.cfi || "",
  }));
}

export type EpubPosition = Pick<EpubSessionMeta, "cfi" | "href">;

/** A changed spine may invalidate a CFI while retaining the original chapter. */
export async function displayEpubPosition(
  position: EpubPosition, display: (target?: string) => Promise<unknown>, current: () => boolean,
): Promise<EpubPosition | undefined> {
  const cfi = position.cfi.trim(), href = position.href?.trim();
  for (const target of [cfi, href || "", undefined]) {
    if (target === "") continue;
    if (!current()) return;
    try {
      await display(target);
      if (!current()) return;
      return { cfi: target === cfi ? cfi : "", href: target ? href : undefined };
    } catch (error) {
      if (!current()) return;
      if (!target) throw error;
    }
  }
}
