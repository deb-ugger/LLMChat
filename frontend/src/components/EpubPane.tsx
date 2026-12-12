import { EmptyState } from "./EmptyState";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import ePub from "@likecoin/epub-ts";
import type { Book, Rendition } from "@likecoin/epub-ts";
import { usePersistedWidth } from "../hooks/usePersistedWidth";
import {
  detectDocKind,
  loadLocalDoc,
  pickAndLoadDocument,
  type LocalDocFile,
} from "../localDocFile";
import {
  loadEpubSession,
  loadRecentEpub,
  saveEpubSession,
  saveEpubSessionMeta,
  displayEpubPosition,
  type EpubPosition,
  type EpubSessionMeta,
} from "../epubSession";
import { loadRecentPdf } from "../pdfSession";
import {
  listRecentDocuments,
  recentKindLabel,
  removeRecentDocument,
  type LitRecentItem,
} from "../litRecent";
import { translationEngineLabel } from "../translateEngines";
import {
  DocOutlineTree,
  findActiveOutlineKeyByHref,
  navItemsToOutline,
  type DocOutlineNode,
} from "./DocOutlineTree";

type FileMeta = {
  filePath: string;
  fileName: string;
  fileSize: number;
  lastModified: number;
};

/** Wait until the viewer host has a real layout box (epub.js blanks at 0×0). */
async function waitForViewerHost(
  getEl: () => HTMLDivElement | null,
  opts?: { timeoutMs?: number; isCancelled?: () => boolean },
): Promise<HTMLDivElement> {
  const timeoutMs = opts?.timeoutMs ?? 10000;
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (opts?.isCancelled?.()) throw new Error("cancelled");
    const el = getEl();
    if (el && el.clientWidth > 16 && el.clientHeight > 16) return el;
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
  }
  const el = getEl();
  if (el) return el;
  throw new Error("阅读器尚未就绪");
}

type Props = {
  onTextSelected: (text: string) => void;
  visible?: boolean;
  translateProvider?: string;
  model?: string;
  toolbarTranslation?: ReactNode;
  /** Open a document handed off from LiteratureView / PdfPane. */
  seedDoc?: LocalDocFile | null;
  onSeedConsumed?: () => void;
  /** When user picks a PDF while this pane is active. */
  onOpenOtherKind?: (kind: "pdf", doc: LocalDocFile, pageNumber?: number) => void;
  /** Fired when a different document is opened (not on first load). */
  onDocumentChange?: () => void;
};

export function EpubPane({
  onTextSelected,
  visible = true,
  translateProvider = "llm",
  model = "",
  toolbarTranslation,
  seedDoc = null,
  onSeedConsumed,
  onOpenOtherKind,
  onDocumentChange,
}: Props) {
  const [fileMeta, setFileMeta] = useState<FileMeta | null>(null);
  const openedDocPathRef = useRef<string | null>(null);
  const [hasBook, setHasBook] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [outline, setOutline] = useState<DocOutlineNode[]>([]);
  const [locationHref, setLocationHref] = useState("");
  const [recentList, setRecentList] = useState<LitRecentItem[]>([]);
  const [recentOpen, setRecentOpen] = useState(false);

  const viewerRef = useRef<HTMLDivElement>(null);
  const bookRef = useRef<Book | null>(null);
  const renditionRef = useRef<Rendition | null>(null);
  const openMenuRef = useRef<HTMLDivElement>(null);
  const positionRef = useRef<EpubPosition>({ cfi: "" });
  const openSequence = useRef(0);
  const fileMetaRef = useRef<FileMeta | null>(null);
  const outlineOpenRef = useRef(false);
  const suppressPersistRef = useRef(false);
  const metaSaveTimer = useRef<number | null>(null);
  const settleTimer = useRef<number | null>(null);
  const lastEmittedTextRef = useRef("");
  const recentCloseTimer = useRef<number | null>(null);

  const { width: outlineWidth, beginResize: beginOutlineResize } =
    usePersistedWidth("llmchat-epub-outline-width", 220, 140, 480);

  fileMetaRef.current = fileMeta;
  outlineOpenRef.current = outlineOpen;

  const engineBadge = translationEngineLabel(translateProvider, model);

  const refreshRecent = useCallback(async () => {
    setRecentList(await listRecentDocuments());
  }, []);

  const persistMeta = useCallback((opts?: { immediate?: boolean }) => {
    const meta = fileMetaRef.current;
    if (!meta || suppressPersistRef.current) return;
    const payload: EpubSessionMeta = {
      ...meta,
      ...positionRef.current,
      outlineOpen: outlineOpenRef.current,
    };
    if (metaSaveTimer.current) window.clearTimeout(metaSaveTimer.current);
    if (opts?.immediate) {
      metaSaveTimer.current = null;
      void saveEpubSessionMeta(payload);
      return;
    }
    metaSaveTimer.current = window.setTimeout(() => {
      void saveEpubSessionMeta(payload);
    }, 350);
  }, []);

  useEffect(() => {
    persistMeta();
  }, [persistMeta, outlineOpen, fileMeta]);

  useEffect(() => {
    const flush = () => persistMeta({ immediate: true });
    const onVis = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("beforeunload", flush);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [persistMeta]);

  const destroyBook = useCallback(() => {
    if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
    if (metaSaveTimer.current !== null) window.clearTimeout(metaSaveTimer.current);
    const rendition = renditionRef.current;
    renditionRef.current = null;
    try {
      rendition?.destroy();
    } catch {
      /* ignore */
    }
    try {
      bookRef.current?.destroy();
    } catch {
      /* ignore */
    }
    bookRef.current = null;
    lastEmittedTextRef.current = "";
    setHasBook(false);
    setOutline([]);
    setLocationHref("");
  }, []);

  const resolveDisplayTarget = useCallback((href: string): string => {
    const book = bookRef.current;
    const raw = (href || "").trim();
    if (!raw || !book) return raw;
    try {
      const section = book.spine.get(raw);
      if (section?.href) {
        const hash = raw.includes("#") ? raw.slice(raw.indexOf("#")) : "";
        if (hash && !section.href.includes("#")) {
          return `${section.href}${hash}`;
        }
        return section.href;
      }
    } catch {
      /* fall through */
    }
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }, []);

  const refreshRendition = useCallback(() => {
    const host = viewerRef.current;
    const rendition = renditionRef.current;
    if (!host || !rendition) return;
    if (host.clientWidth < 16 || host.clientHeight < 16) return;
    const position = positionRef.current;
    try {
      rendition.resize();
    } catch {
      /* ignore */
    }
    void displayEpubPosition(position, target => rendition.display(target),
      () => renditionRef.current === rendition && positionRef.current === position).catch(() => {});
  }, []);

  const mountBook = useCallback(
    async (
      doc: LocalDocFile,
      request: number,
      restore?: EpubSessionMeta | null,
    ) => {
      const current = () => request === openSequence.current;
      if (!current()) return;
      persistMeta({ immediate: true });
      destroyBook();
      suppressPersistRef.current = true;
      setFileMeta(null);
      setLoading(true);
      setError(null);

      const host = await waitForViewerHost(() => viewerRef.current, { isCancelled: () => !current() });
      if (!current()) return;
      // Drop leftover iframe/container from a previous blank render.
      host.replaceChildren();

      const book = ePub(doc.bytes.slice(0));
      bookRef.current = book;

      try {
        await book.opened;
      } catch (e) {
        if (!current()) return;
        destroyBook();
        setLoading(false);
        throw e instanceof Error
          ? e
          : new Error("无法打开该 EPUB（可能已损坏或受 DRM 保护）");
      }

      if (!current()) return;
      const nav = book.navigation;
      const baseOutline = Array.isArray(nav?.toc)
        ? navItemsToOutline(nav.toc)
        : [];
      setOutline(baseOutline);

      const w = Math.max(host.clientWidth, 320);
      const h = Math.max(host.clientHeight, 240);
      const rendition = book.renderTo(host, {
        width: w,
        height: h,
        flow: "scrolled-doc",
        manager: "continuous",
        allowScriptedContent: true,
      });
      renditionRef.current = rendition;

      try {
        rendition.themes.default({
          body: {
            color: "#1a1a1a",
            background: "#ffffff",
            "line-height": "1.65",
          },
          a: { color: "#0b57d0" },
        });
      } catch {
        /* themes optional */
      }

      const initial = { cfi: restore?.cfi || "", href: restore?.href };
      positionRef.current = initial;
      rendition.on("relocated", (location) => {
        if (renditionRef.current !== rendition) return;
        const next = location?.start?.cfi || "";
        const href = location?.start?.href || "";
        if (!next && !href) return;
        if (href) setLocationHref(href);
        positionRef.current = { cfi: next, href: href || (next === positionRef.current.cfi ? positionRef.current.href : undefined) };
        persistMeta();
      });

      rendition.on("selected", (_cfiRange, contents) => {
        if (renditionRef.current !== rendition) return;
        try {
          const text =
            contents?.window?.getSelection()?.toString()?.trim() || "";
          if (!text || text === lastEmittedTextRef.current) return;
          lastEmittedTextRef.current = text;
          onTextSelected(text);
          window.setTimeout(() => {
            if (renditionRef.current === rendition && lastEmittedTextRef.current === text) {
              lastEmittedTextRef.current = "";
            }
          }, 800);
        } catch {
          /* ignore */
        }
      });

      const displayed = await displayEpubPosition(initial, target => rendition.display(target), current).catch(error => {
        if (current()) destroyBook();
        throw error;
      });
      if (!displayed || !current()) return;
      if (positionRef.current === initial) positionRef.current = displayed;

      // epub.js can clear views if resize races the first display — paint again.
      refreshRendition();

      const meta = {
        filePath: doc.filePath,
        fileName: doc.fileName,
        fileSize: doc.fileSize,
        lastModified: doc.lastModified,
      };
      setFileMeta(meta);
      const showOutline = restore?.outlineOpen ?? outlineOpenRef.current;
      setOutlineOpen(showOutline);
      setHasBook(true);
      setLoading(false);
      // Allow persist after short settle
      settleTimer.current = window.setTimeout(() => {
        if (renditionRef.current !== rendition) return;
        suppressPersistRef.current = false;
        persistMeta();
        refreshRendition();
      }, 400);
      return { ...meta, ...positionRef.current, outlineOpen: showOutline };
    },
    [destroyBook, onTextSelected, persistMeta, refreshRendition],
  );

  const applyOpenedDoc = useCallback(
    async (doc: LocalDocFile, request: number) => {
      const [session, recent] = await Promise.all([loadEpubSession(), loadRecentEpub(doc.filePath)]);
      if (request !== openSequence.current) return;
      if (
        openedDocPathRef.current !== null &&
        openedDocPathRef.current !== doc.filePath
      ) {
        onDocumentChange?.();
      }
      openedDocPathRef.current = doc.filePath;

      const restore = recent || (session?.filePath === doc.filePath ? session : null);
      const opened = await mountBook(doc, request, restore);
      if (!opened || request !== openSequence.current) return;
      await saveEpubSession(opened);
      if (request === openSequence.current) void refreshRecent();
    },
    [mountBook, onDocumentChange, refreshRecent],
  );

  const openFilePicker = useCallback(async () => {
    let request = openSequence.current;
    try {
      const doc = await pickAndLoadDocument(["pdf", "epub"]);
      if (!doc || request !== openSequence.current) return;
      request = ++openSequence.current;
      setRestoring(false);
      const kind = detectDocKind(doc.filePath);
      if (kind === "pdf") {
        const entry = await loadRecentPdf(doc.filePath);
        if (request !== openSequence.current) return;
        onOpenOtherKind?.(
          "pdf",
          doc,
          entry?.pageNumber != null && entry.pageNumber > 0
            ? entry.pageNumber
            : undefined,
        );
        return;
      }
      await applyOpenedDoc(doc, request);
    } catch (e) {
      if (request !== openSequence.current) return;
      setLoading(false);
      setError(
        e instanceof Error
          ? e.message
          : "打开 EPUB 失败。请确认文件仍在原路径。",
      );
    }
  }, [applyOpenedDoc, onOpenOtherKind]);

  const openRecent = useCallback(
    async (item: LitRecentItem) => {
      const request = ++openSequence.current;
      setRestoring(false);
      setRecentOpen(false);
      if (item.kind === "pdf") {
        try {
          const [doc, entry] = await Promise.all([
            loadLocalDoc(item.filePath),
            loadRecentPdf(item.filePath),
          ]);
          if (request !== openSequence.current) return;
          const page =
            entry?.pageNumber ||
            (item.pageNumber != null && item.pageNumber > 0
              ? item.pageNumber
              : undefined);
          onOpenOtherKind?.("pdf", doc, page);
        } catch {
          if (request !== openSequence.current) return;
          setError(
            "找不到该 PDF（文件可能已移动或变更）。请重新选择文件；阅读进度仍会保留。",
          );
        }
        return;
      }
      try {
        const doc = await loadLocalDoc(item.filePath);
        if (request === openSequence.current) await applyOpenedDoc(doc, request);
      } catch {
        if (request !== openSequence.current) return;
        setLoading(false);
        setError(
          "找不到该 EPUB（文件可能已移动或变更）。请重新选择文件；阅读进度仍会保留。",
        );
      }
    },
    [applyOpenedDoc, onOpenOtherKind],
  );

  const removeRecent = useCallback(
    async (item: LitRecentItem) => {
      await removeRecentDocument(item);
      await refreshRecent();
    },
    [refreshRecent],
  );

  // Session restore — only when pane is actually shown with a layout box.
  // Mounting into display:none / 0×0 makes epub.js render a permanent blank page.
  const sessionRestoreStartedRef = useRef(false);
  useEffect(() => {
    if (!visible || sessionRestoreStartedRef.current) return;
    // PDF→EPUB handoff uses seedDoc; skip session restore to avoid racing.
    if (seedDoc) {
      sessionRestoreStartedRef.current = true;
      setRestoring(false);
      return;
    }
    sessionRestoreStartedRef.current = true;
    const request = ++openSequence.current;
    let finished = false;
    (async () => {
      const session = await loadEpubSession();
      if (request !== openSequence.current) return;
      if (!session?.filePath) {
        finished = true;
        setRestoring(false);
        void refreshRecent();
        return;
      }
      try {
        const doc = await loadLocalDoc(session.filePath);
        if (request !== openSequence.current) return;
        openedDocPathRef.current = doc.filePath;
        await mountBook(doc, request, session);
      } catch {
        if (request === openSequence.current) {
          setLoading(false);
          setError(
            "找不到上次打开的 EPUB（文件可能已移动或变更）。请重新选择文件；阅读进度仍会保留。",
          );
        }
      } finally {
        if (request === openSequence.current) {
          finished = true;
          setRestoring(false);
          void refreshRecent();
        }
      }
    })();
    return () => {
      if (!finished && request === openSequence.current) {
        openSequence.current++;
        sessionRestoreStartedRef.current = false;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- restore once when first visible
  }, [visible, seedDoc]);

  // Seed from LiteratureView / PdfPane handoff
  useEffect(() => {
    if (!seedDoc || !visible) return;
    const request = ++openSequence.current;
    setRestoring(false);
    (async () => {
      try {
        await applyOpenedDoc(seedDoc, request);
      } catch (e) {
        if (request === openSequence.current) {
          setLoading(false);
          setError(
            e instanceof Error ? e.message : "打开 EPUB 失败",
          );
        }
      } finally {
        if (request === openSequence.current) onSeedConsumed?.();
      }
    })();
    return () => {
      if (request === openSequence.current) openSequence.current++;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seedDoc, visible]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      openSequence.current++;
      persistMeta({ immediate: true });
      destroyBook();
      if (recentCloseTimer.current) window.clearTimeout(recentCloseTimer.current);
    };
  }, [destroyBook, persistMeta]);

  // Resize observer — skip 0×0; re-display after resize (epub.js may clear views).
  useEffect(() => {
    const host = viewerRef.current;
    if (!host || !hasBook) return;
    let timer: number | null = null;
    const ro = new ResizeObserver(() => {
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!visible) return;
        refreshRendition();
      }, 80);
    });
    ro.observe(host);
    return () => {
      ro.disconnect();
      if (timer) window.clearTimeout(timer);
    };
  }, [hasBook, visible, refreshRendition]);

  useEffect(() => {
    if (!visible || !hasBook) return;
    const t = window.setTimeout(() => refreshRendition(), 50);
    return () => window.clearTimeout(t);
  }, [visible, hasBook, refreshRendition]);

  const openRecentMenu = useCallback(() => {
    if (recentCloseTimer.current) {
      window.clearTimeout(recentCloseTimer.current);
      recentCloseTimer.current = null;
    }
    setRecentOpen(true);
    void refreshRecent();
  }, [refreshRecent]);

  const scheduleCloseRecentMenu = useCallback(() => {
    if (recentCloseTimer.current) window.clearTimeout(recentCloseTimer.current);
    recentCloseTimer.current = window.setTimeout(() => {
      setRecentOpen(false);
    }, 180);
  }, []);

  const outlineActiveKey = useMemo(
    () => findActiveOutlineKeyByHref(outline, locationHref),
    [outline, locationHref],
  );

  const onOutlineActivate = useCallback(
    (node: DocOutlineNode) => {
      const href = (node.href || "").trim();
      if (!href) return;
      const target = resolveDisplayTarget(href);
      const rendition = renditionRef.current;
      void rendition?.display(target).catch(() => {
        if (renditionRef.current === rendition && target !== href) void rendition.display(href).catch(() => {});
      });
    },
    [resolveDisplayTarget],
  );

  return (
    <div
      className={"epub-pane" + (visible ? "" : " is-hidden")}
      aria-hidden={!visible}
    >
      <div className="epub-toolbar pdf-toolbar">
        <div className="pdf-toolbar-group pdf-toolbar-actions">
        <div
          className="pdf-open-menu"
          ref={openMenuRef}
          onMouseEnter={openRecentMenu}
          onMouseLeave={scheduleCloseRecentMenu}
        >
          <button
            type="button"
            className="pdf-tool-btn"
            onClick={() => void openFilePicker()}
            data-tooltip="打开 EPUB / PDF" aria-label="打开 EPUB / PDF"
          >
            打开
          </button>
          {recentOpen && (
            <div
              className="pdf-recent-dropdown"
              onMouseEnter={openRecentMenu}
              onMouseLeave={scheduleCloseRecentMenu}
            >
              <div className="pdf-recent-title">最近打开</div>
              {recentList.length === 0 ? (
                <div className="pdf-recent-empty">暂无记录</div>
              ) : (
                recentList.map((item) => (
                  <div key={item.id} className="pdf-recent-row">
                    <button
                      type="button"
                      className="pdf-recent-item"
                      data-tooltip={
                        item.filePath +
                        (item.kind === "pdf" && item.pageNumber
                          ? ` · 第 ${item.pageNumber} 页`
                          : "")
                      } aria-label={
                        item.filePath +
                        (item.kind === "pdf" && item.pageNumber
                          ? ` · 第 ${item.pageNumber} 页`
                          : "")
                      }
                      onClick={() => void openRecent(item)}
                    >
                      <span className="pdf-recent-kind">
                        {recentKindLabel(item.kind)}
                      </span>
                      <span className="pdf-recent-name">{item.fileName}</span>
                      {item.kind === "pdf" && item.pageNumber ? (
                        <span className="pdf-recent-meta">
                          p.{item.pageNumber}
                        </span>
                      ) : null}
                    </button>
                    <button
                      type="button"
                      className="pdf-recent-remove"
                      data-tooltip="从最近列表移除"
                      aria-label={`移除 ${item.fileName}`}
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        void removeRecent(item);
                      }}
                    >
                      ×
                    </button>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
        {fileMeta && (
          <span className="pdf-file-name" data-tooltip={fileMeta.filePath}>
            <span className="pdf-recent-kind">{recentKindLabel("epub")}</span>
            <span className="pdf-file-name-text">{fileMeta.fileName}</span>
          </span>
        )}
        <button
          type="button"
          className={`pdf-tool-btn${outlineOpen ? " active" : ""}`}
          disabled={!hasBook}
          onClick={() => setOutlineOpen((v) => !v)}
          data-tooltip="目录" aria-label="目录"
        >
          目录
        </button>
        </div>
        <div className="pdf-toolbar-group pdf-toolbar-translation">
          <span className="pdf-toolbar-engine" data-tooltip={engineBadge}>{engineBadge}</span>
          {toolbarTranslation}
        </div>
      </div>

      <div className="epub-main pdf-main">
        {outlineOpen && (
          <aside
            className="pdf-outline"
            style={{ width: outlineWidth }}
          >
            <div className="pdf-outline-body">
              <DocOutlineTree
                items={outline}
                onActivate={onOutlineActivate}
                activeKey={outlineActiveKey}
                emptyHint="当前 EPUB 无目录大纲"
              />
            </div>
            <div
              className="col-resizer pdf-outline-resizer"
              data-tooltip="拖动调整目录宽度"
              onMouseDown={(e) => beginOutlineResize(e, "grow-right")}
            />
          </aside>
        )}

        <div className="epub-viewer-host">
          <div className="epub-viewer" ref={viewerRef} />
          {!hasBook && !restoring && (
            <EmptyState className="pdf-empty pdf-viewer-overlay"
              title={error ? <span className="boot-error">{error}</span> : "打开 EPUB，在正文中拖选文本即可翻译或查词。"}
              hint={error ? undefined : "会保留本地路径和阅读位置。文件移动后需重新选择。"}
              action={<button type="button" className="send-btn" onClick={() => void openFilePicker()}>
                {error ? "重新选择文件" : "选择文件"}
              </button>}
            />
          )}
          {restoring && (
            <div className="pdf-empty pdf-viewer-overlay">
              正在恢复上次阅读位置…
            </div>
          )}
          {hasBook && error && (
            <EmptyState className="pdf-empty pdf-viewer-overlay" title={<span className="boot-error">{error}</span>} />
          )}
          {hasBook && loading && (
            <div className="pdf-empty pdf-viewer-loading pdf-viewer-overlay">
              正在加载 EPUB…
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
