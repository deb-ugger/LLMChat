import { ImageListToolbar, ImageListSearch } from "./ImageListToolbar";
import { ContextMenu, contextMenuPoint } from "./ContextMenu";
import { ImageFileMenuItems } from "./ImageContextMenu";
import { ImageCanvas } from "./ImageCanvas";
import { benchmarkBlockingReason, useBenchmarkRunning } from "../benchmark/benchmarkRunner";
import { getFixedMenuPoint, getLayoutViewport } from "../viewportLayout";
import { useGameActionConfirm, GameDialog } from "./GameActionConfirm";
import { SearchHighlight, SearchTextarea } from "./SearchHighlight";
import { GameStyleRedrawButton } from "./StyleRedraw";
import { gameImageRedrawScreening, gameImageRedrawSelected, gameImageRedrawStatus } from "../gameImagePlacement";
import { automaticRedrawProfiles, isRedrawProfile } from "../gameImageRedrawRouting";
import { GamePageNumber } from "./GamePageNumber";
import { allGameImageFilters, focusGameImagePreview, gameImageFilterMatch, GameImageFilter, GameImageFilterOptions, GameImageGroupTitle, GameImageListName, GameImageListPagination, GameImagePreviewFrame, GameImageSplit } from "./GameImageBrowserLayout";
import { GameImageViewer, type GameImageView, type GameImageViews } from "./GameImageViewer";
import { gameImageJapaneseTextIssue } from "../gameDisplayText";
import { imageSemanticReviewPending } from "../gameImageSemanticReview";
import { useGameFileDrop } from "../hooks/useGameFileDrop";
import { importSourceName,type GameImportSource } from "../gameImageImport";
import { open } from "@tauri-apps/plugin-dialog";
import { readFileBytes } from "../localDocFile";
import { ImageArchiveError, sortGameImages, validateGameImageArchive, type GameImageExportFormat, type ImageArchiveReplacement } from "../gameImageArchive";
import { downloadGameImages, type GameImageDownloadRange } from "../gameImageDownloads";
import { GameImageDownloadMenu } from "./GameImageDownloadMenu";
import { Fragment, createContext, useContext, useId, useDeferredValue, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { readUnitySourceImage, acquireUnityImagePreview, peekUnityImagePreview, unityImagePreviewKey, type ImagePreviewReader } from "../unityImagePreview";
import { api, type OcrMode } from "../api";
import { showAppNotice } from "./AppNotice";
import { GAME_OCR_MODE_OPTIONS } from "../ocr/modes";
import { moveScreenedImageToGroup, type ManualImageGroup } from "../gameImageScreening";
import { gameImageSelectedForTranslation, gameImageUsesRedrawOnly } from "../gameImageSelection";
import { imageGroupHistory, type ImageIndexIssue, type ImageResultGroup } from "../gameImageGroupChanges";
import { BatchFailureContent, BatchPagination, batchFailureMessage, batchFailureSummary, gameImageBatchErrors } from "./GameBatchResults";
import { GameFailureGroup, GameFailurePanel, GameFailureTable } from "./GameFailureList";
import { rememberRecentGameFailures } from "../unityLastGame";
import { type UnityImage, type UnityImageRegion, type UnityProject } from "../unityOffline";
import { canSelectUnityImage, isImageRenderIssue, unityImageParticipates, unityImageUsesRegionMask, unityImageHasText, unityImageResultGroup, unityImageTranslationRegions, maskUnityImageRegions } from "../unityImages";
import { isUnityImageReviewable, unityImageReviewChecked } from "../unityImageFiltering";

export const ImagePreviewReaderContext = createContext<ImagePreviewReader | undefined>(undefined);

function readOriginalForCopy(project: UnityProject, image: UnityImage, reader?: ImagePreviewReader) {
  const signal = new AbortController().signal;
  return reader ? reader(image, false, false, signal) : readUnitySourceImage(project, image, signal);
}

function ignoresImageNavigation(event: ReactKeyboardEvent<HTMLElement>) {
  return event.defaultPrevented || event.nativeEvent.isComposing ||
    !!(event.target as Element).closest("input, select, textarea, [contenteditable]");
}

function hasNavigationModifier(event: ReactKeyboardEvent<HTMLElement>) {
  return event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;
}

function galleryArrowDestination(index: number, key: string, length: number, columns: number) {
  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(key) || !length) return;
  if (index < 0) return 0;
  const column = index % columns;
  switch (key) {
    case "ArrowLeft": return (index + length - 1) % length;
    case "ArrowRight": return (index + 1) % length;
    case "ArrowUp": return index >= columns ? index - columns : column + Math.floor((length - 1 - column) / columns) * columns;
    case "ArrowDown": return index + columns < length ? index + columns : column;
  }
}

const previewZoomStep = 0.25;
const previewZoomMax = 4;

const ImagePreview = memo(function ImagePreview({ project, image, translated, compact = false, full = false, enabled = true, zoom = 1, threshold = 50, activeRegion = -1, keyboardPane, onRegion, onOpen, onMenu }: { project: UnityProject; image: UnityImage; translated: boolean; compact?: boolean; full?: boolean; enabled?: boolean; zoom?: number; threshold?: number; activeRegion?: number; keyboardPane?: boolean; onRegion?: (index: number) => void; onOpen?: () => void; onMenu?: (x: number, y: number, src: string) => void }) {
  const reader=useContext(ImagePreviewReaderContext);
  const key = unityImagePreviewKey(project, image, translated, compact);
  const figure = useRef<HTMLElement>(null); const [visible, setVisible] = useState(!compact);
  useEffect(() => { if (!compact || !enabled || !figure.current) return; const observer = new IntersectionObserver(entries => setVisible(entries[0]?.isIntersecting || false), { root: figure.current.closest(".unity-gallery-scroll") }); observer.observe(figure.current); return () => observer.disconnect(); }, [compact, enabled]);
  const [loaded, setLoaded] = useState<{ key: string; error?: string;url?:string }>({ key: "" });
  const [ignoreAlpha, setIgnoreAlpha] = useState(true);
  const [inlineZoom, setInlineZoom] = useState(1);
  const file = translated ? image.renderedFile : image.sourceFile;
  useEffect(() => {
    if (!file || !enabled || compact && !visible) return;
    let cancelled = false; setIgnoreAlpha(true);
    const handle = acquireUnityImagePreview(project, image, translated, compact, reader);
    void handle.ready.then(() => { if (!cancelled) setLoaded({ key }); }, error => { if (!cancelled) setLoaded({ key, error: String(error) }); });
    return () => { cancelled = true; handle.release(); };
  }, [key, file, enabled, compact, visible, reader]);
  const value = peekUnityImagePreview(key);
  const effectiveRegions = unityImageTranslationRegions(image.regions, threshold,image);
  const excluded = translated&&unityImageUsesRegionMask(image) ? effectiveRegions.filter(region => !region.selected) : [];
  const maskKey = key + JSON.stringify(excluded.map(({ x0, x1, y0, y1 }) => [x0, y0, x1, y1]));
  const [masked, setMasked] = useState<{ key: string; url: string }>({ key: "", url: "" });
  useEffect(() => {
    if (!enabled || !translated || !value || !excluded.length) return;
    let cancelled = false, url = ""; const source = acquireUnityImagePreview(project, image, false, false, reader);
    void source.ready.then(async original => {
      const [raw, rendered] = await Promise.all([fetch(original.url).then(response => response.blob()), fetch(value.url).then(response => response.blob())]);
      const blob = await maskUnityImageRegions(raw, rendered, effectiveRegions);
      if (!cancelled) { url = URL.createObjectURL(blob); setLoaded({key});setMasked({ key: maskKey, url }); }
    }).catch(error => { if (!cancelled) setLoaded({ key, error: `更新译图预览失败：${String(error)}` }); });
    return () => { cancelled = true; source.release(); };
  }, [enabled, value?.url, maskKey]);
  useEffect(()=>()=>{if(masked.url)URL.revokeObjectURL(masked.url);},[masked.url]);
  const url = excluded.length ? masked.key === maskKey ? masked.url : "" : value?.url || "", opaqueUrl = value?.opaqueUrl || "", displayUrl=ignoreAlpha&&opaqueUrl?opaqueUrl:url,error = loaded.key === key&&(!loaded.url||loaded.url===displayUrl) ? loaded.error || "" : "";
  const previewLabel = translated ? "译图" : "原图";
  const ratio = Math.max(1, image.width) / Math.max(1, image.height);
  const stageWidth = keyboardPane ? `min(100cqw, 100cqh * ${ratio})`
    : full ? image.width * zoom : Math.min(image.width, 130 * ratio);
  const content = <><img src={displayUrl} alt={`${image.name} ${translated ? "译图" : "原图"}`} draggable={false} onError={event => {if(event.currentTarget.currentSrc===displayUrl)setLoaded({ key,url:displayUrl,error: "图片解码失败，请检查原图缓存或重新扫描" });}} />{!compact && onRegion && (!translated||unityImageUsesRegionMask(image)) && <svg viewBox={`0 0 ${image.width} ${image.height}`} preserveAspectRatio="none" className="unity-image-region-overlay" aria-label="图片文字区域">{image.regions.map((region, index) => translated && !effectiveRegions[index].selected ? null : <rect key={index} x={region.x0} y={region.y0} width={Math.max(1, region.x1 - region.x0)} height={Math.max(1, region.y1 - region.y0)} role="button" tabIndex={0} aria-label={`区域 ${index + 1}：${region.text}`} className={activeRegion === index ? "is-active" : ""} onClick={() => onRegion(index)} onFocus={() => onRegion(index)} onKeyDown={event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onRegion(index); } }} />)}</svg>}</>;
  return <GameImagePreviewFrame ref={figure} keyboardPane={keyboardPane} className={keyboardPane ? "unity-image-inline-preview" : undefined}
    aria-label={keyboardPane ? (translated ? "译图预览" : "原图预览") : undefined} onDoubleClick={onOpen} onContextMenu={event => { if (onMenu) { event.preventDefault(); event.stopPropagation(); onMenu(event.clientX, event.clientY, displayUrl); } }}
    caption={!compact && <><span>{previewLabel}</span>{opaqueUrl && <label data-tooltip="原图完全透明；忽略透明度只改变预览，不改写原图缓存"><input type="checkbox" checked={ignoreAlpha} onChange={event => setIgnoreAlpha(event.target.checked)} />忽略透明度</label>}{keyboardPane && <div className="unity-image-preview-zoom" role="group" aria-label={previewLabel + "缩放"}
        onDoubleClick={event => event.stopPropagation()}>
        <output aria-label={previewLabel + "相对适配比例"}>{Math.round(inlineZoom * 100)}%</output>
        <button type="button" aria-label={previewLabel + "缩小"} disabled={!url || !!error || inlineZoom <= previewZoomStep}
          onClick={() => setInlineZoom(value => Math.max(previewZoomStep, value - previewZoomStep))}>−</button>
        <button type="button" aria-label={previewLabel + "放大"} disabled={!url || !!error || inlineZoom >= previewZoomMax}
          onClick={() => setInlineZoom(value => Math.min(previewZoomMax, value + previewZoomStep))}>＋</button>
        <button type="button" aria-label={previewLabel + "适应尺寸"} disabled={!url || !!error}
          onClick={() => setInlineZoom(1)}>适应</button>
      </div>}</>}
    fallback={error ? <p className="unity-offline-error" role="alert">{error}</p> : <p className="hint">{file ? "正在读取图片…" : translated ? "尚未生成译图" : image.error || "没有可读取的原图"}</p>}>
    {!error && url && (keyboardPane ? <ImageCanvas className="image-canvas-fit image-canvas-inline" stageClassName="unity-image-stage"
      zoom={inlineZoom} onZoomChange={setInlineZoom} minZoom={previewZoomStep} maxZoom={previewZoomMax}
      stageStyle={{ width: stageWidth, aspectRatio: ratio }}>
      {content}
    </ImageCanvas> : <div className="unity-image-stage" style={{ width: stageWidth }}>{content}</div>)}
  </GameImagePreviewFrame>;
});

function TranslationImageViewer({ project, image, translated, threshold, onPrevious, onNext, onClose, onDetails }: {
  project: UnityProject;
  image: UnityImage;
  translated: boolean;
  threshold: number;
  onPrevious?: (showResult: boolean) => void;
  onNext?: (showResult: boolean) => void;
  onClose: () => void;
  onDetails?: () => void;
}) {
  const preview = (isTranslation: boolean): GameImageView => ({
    label: isTranslation ? "译图" : "原图",
    width: image.width,
    height: image.height,
    render: zoom => <ImagePreview project={project} image={image} translated={isTranslation} full zoom={zoom} threshold={threshold} />,
  });
  const views: GameImageViews = image.renderedFile ? [preview(false), preview(true)] : [preview(false)];
  return <GameImageViewer title={image.name} views={views} resultLabel="译图" onPrevious={onPrevious} onNext={onNext} initialIndex={translated && image.renderedFile ? 1 : 0}
    onClose={onClose} onDetails={onDetails} />;
}

export function unityGalleryToggle(current: Set<string>, id: string, additive: boolean) {
  const next = additive ? new Set(current) : new Set<string>();
  if (current.has(id)) next.delete(id); else next.add(id);
  return next;
}
export function unityGalleryBox(items: { id: string; left: number; top: number; right: number; bottom: number }[], box: { left: number; top: number; right: number; bottom: number }, base: Set<string>) {
  const next = new Set(base);
  for (const item of items) if (item.left < box.right && item.right > box.left && item.top < box.bottom && item.bottom > box.top) next.add(item.id);
  return next;
}

const imageWorkChecked = (image: UnityImage) => isUnityImageReviewable(image) ? unityImageReviewChecked(image) : image.selected;
const imageWorkSelectable = (image: UnityImage) => isUnityImageReviewable(image) ||
  canSelectUnityImage(image) && (!image.ocrCompleted || unityImageResultGroup(image) === "text");
function setImageWorkChecked(image: UnityImage, checked: boolean): UnityImage {
  if (!isUnityImageReviewable(image)) return { ...image, selected: checked, selectionManual: true };
  return { ...image, screening: { ...image.screening!, reviewSelected: checked } };
}

function canQueueImageRedraw(image: UnityImage) {
  if (!image.sourceFile || !image.ocrCompleted || image.noTranslationNeeded || image.screening?.sourceSkip) return false;
  const selected = image.regions.filter(region => region.selected);
  return selected.length > 0 && selected.every(region => region.translation.trim() && (!region.error || isImageRenderIssue(region.error)));
}

function setImageRedrawQueued(image: UnityImage, checked: boolean): UnityImage {
  const screening = gameImageRedrawScreening(image);
  return { ...image, error: image.error?.startsWith("AI 风格重绘失败：") ? "" : image.error,
    screening: { ...screening, redrawOnly: checked || undefined, redrawSelected: checked, redrawError: undefined } };
}

function ImageRedrawQueueAction({ images, disabled, onChange }: {
  images: UnityImage[]; disabled: boolean; onChange: (images: UnityImage[], queued: boolean) => void;
}) {
  const eligible = images.filter(image => canQueueImageRedraw(image) || gameImageUsesRedrawOnly(image));
  if (!eligible.length) return null;
  const queue = eligible.some(image => !gameImageUsesRedrawOnly(image));
  return <button type="button" role="menuitem" disabled={disabled} onClick={() => onChange(eligible, queue)}>
    {queue ? "加入 AI 风格重绘队列" : "移出 AI 风格重绘队列"}
  </button>;
}
export function unityGalleryChanges(images: UnityImage[], selected: Set<string>, value: boolean) {
  return images.filter(image => selected.has(image.id) && (!value || imageWorkSelectable(image)) && imageWorkChecked(image) !== value).map(image => ({ id: image.id, selected: imageWorkChecked(image) }));
}
export function unityGalleryRect(start: { x: number; y: number }, point: { x: number; y: number }, width: number, height: number) {
  const x = (value: number) => Math.max(0, Math.min(width, value));
  const y = (value: number) => Math.max(0, Math.min(height, value));
  return { left: x(Math.min(start.x, point.x)), right: x(Math.max(start.x, point.x)), top: y(Math.min(start.y, point.y)), bottom: y(Math.max(start.y, point.y)) };
}

function ImageGallery({ query, project, images, allImages, filterKey, refreshKey, hidden, disabled, onSelect, onQueueRedraw, onView, onOpen }: { query: string; project: UnityProject; images: UnityImage[]; allImages: UnityImage[]; filterKey: string; refreshKey:number; hidden: boolean; disabled: boolean; onSelect: (images: UnityImage[], value: boolean) => void; onQueueRedraw: (images: UnityImage[], value: boolean) => void; onView: (id: string) => void; onOpen: (id: string, items: readonly UnityImage[]) => void }) {
  const reader = useContext(ImagePreviewReaderContext);
  const [selected, setSelected] = useState(new Set<string>()), [page, setPage] = useState(0);
  const [focusId, setFocusId] = useState<string>();
  const [snapshot, setSnapshot] = useState(() => images.map(image => ({ id: image.id, selected: imageWorkChecked(image) })));
  const [history, setHistory] = useState<{ id: string; selected: boolean }[][]>([]);
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const applyFilter = () => { setSnapshot(images.map(image => ({ id: image.id, selected: imageWorkChecked(image) }))); setSelected(new Set());setHistory([]); setPage(0); };
  useEffect(applyFilter, [filterKey]);
  useEffect(()=>{setSnapshot(images.map(image=>({id:image.id,selected:imageWorkChecked(image)})));setSelected(new Set());setHistory([]);},[refreshKey]);
  const currentImages = useMemo(() => new Map(allImages.map(image => [image.id, image])), [allImages]);
  const displayed = useMemo(() => snapshot.map(item => currentImages.get(item.id)).filter((image): image is UnityImage => !!image), [snapshot, currentImages]);
  const baseline = useMemo(() => new Map(snapshot.map(item => [item.id, item.selected])), [snapshot]);
  const change = (value: boolean) => {
    const previous = unityGalleryChanges(displayed, selected, value);
    if (!previous.length) return;
    setHistory(current => [...current, previous]); onSelect(previous.map(item => currentImages.get(item.id)!), value);
  };
  const undo = () => {
    const previous = history.at(-1); if (!previous || disabled) return;
    for (const value of [true, false]) onSelect(previous.filter(item => item.selected === value).map(item => currentImages.get(item.id)).filter((image): image is UnityImage => !!image), value);
    setHistory(current => current.slice(0, -1));
  };
  const [box, setBox] = useState<{ left: number; top: number; right: number; bottom: number } | null>(null);
  const grid = useRef<HTMLDivElement>(null), scroller = useRef<HTMLDivElement>(null), suppressClick = useRef(false);
  const scrollPosition = useRef(0);
  useEffect(() => { if (!hidden) { const frame = requestAnimationFrame(() => { if (scroller.current) scroller.current.scrollTop = scrollPosition.current; }); return () => cancelAnimationFrame(frame); } }, [hidden]);
  const drag = useRef<{ x: number; y: number; base: Set<string>; moved: boolean; onCard: boolean } | null>(null);
  const pages = Math.max(1, Math.ceil(displayed.length / 24)), currentPage = Math.min(page, pages - 1), visible = displayed.slice(currentPage * 24, (currentPage + 1) * 24);
  useLayoutEffect(() => {
    scrollPosition.current = 0;
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [currentPage]);
  const changePage = (next: number) => setPage(Math.max(0, Math.min(pages - 1, next)));
  const chosen = displayed.filter(image => selected.has(image.id));
  const point = (event: React.PointerEvent) => { const rect = grid.current!.getBoundingClientRect(); return { x: event.clientX - rect.left, y: event.clientY - rect.top }; };
  useLayoutEffect(() => {
    if (!focusId) return;
    const tile = grid.current?.querySelector<HTMLElement>(`[data-gallery-id="${CSS.escape(focusId)}"]`);
    tile?.focus({ preventScroll: true });
    tile?.scrollIntoView({ block: "nearest", inline: "nearest" });
    setFocusId(undefined);
  }, [focusId, currentPage]);
  const navigateGallery = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (ignoresImageNavigation(event)) return;
    if (!event.altKey && !event.shiftKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      setSelected(new Set(visible.map(image => image.id)));
      return;
    }
    if (hasNavigationModifier(event)) return;
    if (event.key === "Escape") {
      if (menu) setMenu(null); else setSelected(new Set());
      drag.current = null;
      setBox(null);
      return;
    }
    if (!visible.length) return;
    const focused = (event.target as Element).closest<HTMLElement>("[data-gallery-id]")?.dataset.galleryId;
    const index = visible.findIndex(image => image.id === (focused ?? (selected.size === 1 ? [...selected][0] : undefined)));
    let next: UnityImage | undefined;
    if (event.key === "PageUp" || event.key === "PageDown") {
      const nextPage = currentPage + (event.key === "PageUp" ? -1 : 1);
      if (nextPage < 0 || nextPage >= pages) return;
      next = displayed[Math.min(nextPage * 24 + Math.max(index, 0), displayed.length - 1)];
      changePage(nextPage);
    } else {
      const columns = grid.current ? getComputedStyle(grid.current).gridTemplateColumns.split(" ").length : 1;
      const nextIndex = galleryArrowDestination(index, event.key, visible.length, Math.max(1, columns));
      if (nextIndex === undefined) return;
      next = visible[nextIndex];
    }
    if (!next) return;
    event.preventDefault();
    setSelected(new Set([next.id]));
    setFocusId(next.id);
  };
  return <div className="unity-image-gallery" data-tooltip="方向键移动；PageUp / PageDown 翻页；Ctrl+A 选择本页；双击查看原图"
    style={hidden ? { display: "none" } : undefined} onClick={() => setMenu(null)} onKeyDown={navigateGallery} role="listbox" aria-label="原图缩略图" aria-multiselectable="true" tabIndex={0} onClickCapture={event => { if (suppressClick.current) { event.preventDefault(); event.stopPropagation(); suppressClick.current = false; } }} onPointerDown={event => {
      if (event.button !== 0) return;
      suppressClick.current = false;
      if ((event.target as Element).closest("button,input,select,textarea,[role=menu],[role=dialog]")) return;
      const viewport = scroller.current?.getBoundingClientRect();
      if (viewport && scroller.current && event.clientY >= viewport.top && event.clientY <= viewport.bottom && event.clientX >= viewport.left + scroller.current.clientWidth) return;
      event.preventDefault(); const p = point(event), base = event.ctrlKey || event.metaKey ? new Set(selected) : new Set<string>();
      event.currentTarget.focus(); suppressClick.current = false;
      drag.current = { ...p, base, moved: false, onCard: !!(event.target as Element).closest('[data-gallery-id]') };
    }} onPointerMove={event => {
      if (!drag.current) return;
      const p = point(event), start = drag.current;
      if (!start.moved && Math.hypot(p.x - start.x, p.y - start.y) < 4) return;
      if (!start.moved) { start.moved = true; event.currentTarget.setPointerCapture(event.pointerId); }
      const rect = unityGalleryRect(start, p, grid.current!.offsetWidth, grid.current!.offsetHeight);
      const origin = grid.current!.getBoundingClientRect();
      const items = Array.from(grid.current!.querySelectorAll<HTMLElement>('[data-gallery-id]')).map(item => { const r = item.getBoundingClientRect(); return { id: item.dataset.galleryId!, left: r.left - origin.left, right: r.right - origin.left, top: r.top - origin.top, bottom: r.bottom - origin.top }; });
      setBox(rect); setSelected(unityGalleryBox(items, rect, start.base));
      const viewport = scroller.current?.getBoundingClientRect();
      if (viewport && scroller.current) { if (event.clientY < viewport.top + 24) scroller.current.scrollTop -= 24; else if (event.clientY > viewport.bottom - 24) scroller.current.scrollTop += 24; }
    }} onPointerUp={() => { if (drag.current?.moved) suppressClick.current = true; else if (drag.current && !drag.current.onCard) setSelected(drag.current.base); drag.current = null; setBox(null); }} onPointerCancel={() => { drag.current = null; setBox(null); }}>
    <div className="unity-gallery-actions"><span>已选 {chosen.length} 张</span><div className="unity-image-button-group"><button className="unity-btn" disabled={disabled || !chosen.some(image => imageWorkSelectable(image) && !imageWorkChecked(image))} data-tooltip="勾选所选图片，参与图片翻译与写回" aria-label="勾选所选图片，参与图片翻译与写回" onClick={() => change(true)}>批量勾选</button><button className="unity-btn" disabled={disabled || !chosen.some(image => imageWorkChecked(image))} data-tooltip="取消所选图片的任务勾选，保留识别结果和译文" aria-label="取消所选图片的任务勾选，保留识别结果和译文" onClick={() => change(false)}>批量取消勾选</button>
      <button type="button" className="unity-btn" disabled={disabled || !history.length} onClick={undo}>撤销批量操作</button>
    </div></div>
    <div ref={scroller} className="unity-gallery-scroll" onScroll={event => { if (!hidden) scrollPosition.current = event.currentTarget.scrollTop; }}><div ref={grid} className="unity-gallery-grid">
      {visible.map(image => <div key={image.id} data-gallery-id={image.id} role="option" aria-selected={selected.has(image.id)} tabIndex={0} className={`unity-gallery-card${baseline.get(image.id) !== imageWorkChecked(image) ? imageWorkChecked(image) ? " became-checked" : " became-unchecked" : ""}${selected.has(image.id) ? " is-selected" : ""}`} onClick={event => setSelected(current => unityGalleryToggle(current, image.id, event.ctrlKey || event.metaKey))} onDoubleClick={() => onOpen(image.id, displayed)} onContextMenu={event => { event.preventDefault(); event.stopPropagation(); setSelected(current => current.has(image.id) ? current : new Set([image.id])); setMenu({ id: image.id, ...getFixedMenuPoint(event.clientX, event.clientY, 200, 110) }); }} onKeyDown={event => {
        if (!ignoresImageNavigation(event) && !hasNavigationModifier(event) && (event.key === " " || event.key === "Enter")) {
          event.preventDefault();
          setSelected(current => unityGalleryToggle(current, image.id, false));
        }
      }}>
        <ImagePreview project={project} image={image} translated={false} compact enabled={!hidden} /><strong data-tooltip={image.name}><SearchHighlight text={image.name} query={query} /></strong><small>{image.width} × {image.height} · {imageWorkChecked(image) ? "已勾选" : "未勾选"}</small>
      </div>)}
      {box && <div className="unity-gallery-selection-box" style={{ left: box.left, top: box.top, width: box.right - box.left, height: box.bottom - box.top }} />}
    </div></div>
    <div className="unity-offline-pagination unity-gallery-pages" role="group" aria-label="图片分页">
      <button type="button" className="unity-btn" disabled={currentPage === 0} onClick={() => changePage(currentPage - 10)}>-10 页</button>
      <button type="button" className="unity-btn" disabled={currentPage === 0} onClick={() => changePage(currentPage - 1)}>上一页</button>
      <GamePageNumber page={currentPage} pages={pages} onPage={changePage} />
      <button type="button" className="unity-btn" disabled={currentPage === pages - 1} onClick={() => changePage(currentPage + 1)}>下一页</button>
      <button type="button" className="unity-btn" disabled={currentPage === pages - 1} onClick={() => changePage(currentPage + 10)}>+10 页</button>
    </div>
    {menu && <ContextMenu className="unity-gallery-menu" aria-label="图片操作" style={{ left: menu.x, top: menu.y }}><ImageFileMenuItems name={allImages.find(image => image.id === menu.id)?.name} read={() => readOriginalForCopy(project, allImages.find(image => image.id === menu.id)!, reader)} onSelect={() => setMenu(null)} /><button role="menuitem" onClick={() => { setMenu(null); onOpen(menu.id, displayed); }}>查看原图</button><button role="menuitem" onClick={() => { setMenu(null); onView(menu.id); }}>查看详情</button><ImageRedrawQueueAction images={chosen} disabled={disabled}
      onChange={(items, value) => { setMenu(null); onQueueRedraw(items, value); }} /></ContextMenu>}
  </div>;
}

const imageListGroups = [
  ["candidate", "待正式识别"], ["text", "识别到文字"], ["pending", "未执行 OCR"], ["failed", "处理失败"],
  ["empty", "未检测到文字"], ["review", "待复核"], ["manual-review", "待人工确认"], ["excluded", "无需翻译"],
] as const;
const imageListNavigationGroups = [...imageListGroups, ["rendered", "已生成译图"], ["redraw", "AI 风格重绘"]] as const;
const imageListPageSize = 60;
function regionNeedsReview(region: UnityImageRegion, threshold: number) {
  return !!region.reviewReason || region.confidence === null || region.confidence < threshold;
}

function imageListStatus(image: UnityImage, threshold: number) {
  const group = unityImageResultGroup(image);
  const regions = unityImageTranslationRegions(image.regions, threshold, image);
  const selected = regions.filter(region => region.selected);
  if (image.ocrCompleted && (image.error || selected.some(region => region.error)))
    return { label: "翻译失败", tone: "error" };
  if (group === "review" || group === "manual-review" ||
      !image.completed && regions.some(region => regionNeedsReview(region, threshold)))
    return { label: "待复核", tone: "review" };
  if (!image.ocrCompleted) return { label: "未处理", tone: "pending" };
  return { label: !image.completed && selected.some(region => !region.translation.trim()) ? "待翻译" : "识别完成", tone: "done" };
}

export function imagePageIndex(index: number, page: number, count: number) {
  return Math.min(count - 1, page * imageListPageSize + Math.max(0, index) % imageListPageSize);
}
const redrawStates = ["重绘中", "待重绘", "失败", "已完成"] as const;

type ImageIndexProps = {
  images: readonly UnityImage[];
  selectedId?: string;
  open: boolean;
  page: number;
  onToggle: (open: boolean) => void;
  onPage: (page: number) => void;
  onGroupMenu: (event: React.MouseEvent<HTMLElement>) => void;
  onSelect: (id: string) => void;
  onMenu: (event: React.MouseEvent, image: UnityImage) => void;
};

function ImageGroupCheckbox({ label, eligible, checked, disabled, onChange }: {
  label: string; eligible: number; checked: number; disabled: boolean; onChange: (checked: boolean) => void;
}) {
  const allChecked = eligible > 0 && checked === eligible;
  const action = `${allChecked ? "取消全选" : "全选"}：${label}`;
  return <input className="unity-image-group-check" type="checkbox" aria-label={action} data-tooltip={action}
    disabled={disabled || !eligible} checked={allChecked} ref={node => { if (node) node.indeterminate = checked > 0 && checked < eligible; }}
    onClick={event => event.stopPropagation()} onChange={event => onChange(event.target.checked)} />;
}

function RenderedImageGroup({ images: rendered, selectedId, open, page, onToggle, onPage, onGroupMenu, onSelect, onMenu }: ImageIndexProps) {
  const pages = Math.max(1, Math.ceil(rendered.length / imageListPageSize));
  const current = Math.min(page, pages - 1);
  const start = current * imageListPageSize;
  if (!rendered.length) return null;
  return <details className="unity-image-result-group" data-image-group="rendered" data-output-index open={open} onToggle={event => onToggle(event.currentTarget.open)}>
    <summary onContextMenu={onGroupMenu}><GameImageGroupTitle label="已生成译图" count={rendered.length} /></summary>
    {open && <div className="game-image-list-children">
      {rendered.slice(start, start + imageListPageSize).map(item => {
        const source = item.renderedHash && item.renderedHash === item.screening?.redrawResultHash ? "AI 风格重绘"
          : item.renderedKind === "imported" ? "导入译图" : item.renderedKind === "generated" ? "排版生成" : "已有译图";
        return <div key={item.id} data-image-item={item.id} className={item.id === selectedId ? "unity-image-item is-selected" : "unity-image-item"}
          onContextMenu={event => onMenu(event, item)}>
          <button type="button" data-image-row={item.id} data-tooltip={item.file} onClick={() => onSelect(item.id)}>
            <GameImageListName name={item.name} />
            <small className="game-image-list-note">{source}</small>
          </button>
        </div>;
      })}
      <GameImageListPagination label="已生成译图分页" page={current} pages={pages} onPage={onPage} />
    </div>}
  </details>;
}

function ImageRedrawGroup({ images, runningId, selectedId, open, page, onToggle, onPage, onGroupMenu, onSelect, onMenu }: ImageIndexProps & { runningId?: string }) {
  const rows = useMemo(() => {
    const groups: Record<typeof redrawStates[number], UnityImage[]> = { "待重绘": [], "重绘中": [], "已完成": [], "失败": [] };
    for (const image of images) {
      const state = gameImageRedrawStatus(image,runningId);
      if (state) groups[state].push(image);
    }
    return groups;
  }, [images,runningId]);
  const total = redrawStates.reduce((sum,state) => sum + rows[state].length,0);
  const pages = Math.max(1,Math.ceil(total / imageListPageSize));
  const current = Math.min(page,pages-1);
  const start = current * imageListPageSize;
  if (!total) return null;
  let offset = 0;
  return <details className="unity-image-result-group" data-image-group="redraw" data-output-index open={open} onToggle={event=>onToggle(event.currentTarget.open)}>
    <summary onContextMenu={onGroupMenu}><GameImageGroupTitle label="AI 风格重绘" count={total} />
      <small className="game-image-list-progress">已完成 {rows["已完成"].length}/{total}</small>
    </summary>
    {open && <div className="game-image-list-children">
      {redrawStates.map(state => {
        const items = rows[state];
        const begin = Math.max(0, start - offset), end = start + imageListPageSize - offset;
        offset += items.length;
        if (!items.length || begin >= items.length || end <= 0) return null;
        return <div key={state} className="game-image-list-section">
          <span className={`game-image-list-section-title${state === "失败" ? " has-error" : ""}`}>{state} · {items.length}</span>
          {items.slice(begin, end).map(item => <div key={item.id} data-image-item={item.id} className={`unity-image-item${selectedId === item.id ? " is-selected" : ""}`}
            onContextMenu={event => onMenu(event, item)}>
            <button type="button" data-image-row={item.id} onClick={() => onSelect(item.id)}
              data-tooltip={[item.file, state === "失败" && (item.screening?.redrawError || item.error)].filter(Boolean).join("\n")}>
              <GameImageListName name={item.name} />
            </button>
          </div>)}
        </div>;
      })}
      <GameImageListPagination label="AI 风格重绘分页" page={current} pages={pages} onPage={onPage} />
    </div>}
  </details>;
}

const imageMoveGroups = [
  { state: "candidate", label: "待正式识别／识别到文字", from: ["candidate", "text"] },
  { state: "review", label: "待复核", from: ["review"] },
  { state: "no-text", label: "未检测到文字", from: ["empty"] },
  { state: "not-needed", label: "无需翻译", from: ["excluded"] },
] satisfies { state: ManualImageGroup; label: string; from: string[] }[];

function ImageListGroupMenu({ menu, selected, disabled, onView, onMove, onRedraw, onClose }: {
  menu: { group: string; label: string; x: number; y: number }; selected: UnityImage[]; disabled: boolean;
  onView: () => void; onMove: (images: UnityImage[]) => void; onRedraw: (images: UnityImage[]) => void; onClose: () => void;
}) {
  const [submenu, setSubmenu] = useState<{ x: number; y: number }>();
  const trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null), mainPanel = useRef<HTMLDivElement>(null);
  const submenuId = useId();
  const moves = imageMoveGroups.filter(group => !group.from.includes(menu.group)).map(group => ({ ...group,
    images: selected.map(image => moveScreenedImageToGroup(image, group.state)).filter((image, index) => image !== selected[index]),
  }));
  const redraw = selected.filter(image => !gameImageRedrawSelected(image) && canQueueImageRedraw(image));
  useLayoutEffect(() => { if (submenu) panel.current?.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true }); }, [submenu]);
  useLayoutEffect(() => { mainPanel.current?.querySelector<HTMLButtonElement>("button:enabled")?.focus({ preventScroll: true }); }, [menu]);
  const openSubmenu = () => {
    const anchor = trigger.current?.getBoundingClientRect();
    if (!anchor) return;
    const viewport = getLayoutViewport();
    const width = 215 * viewport.scale;
    const right = anchor.right + 6 * viewport.scale;
    const x = right + width <= window.innerWidth ? right : anchor.left - width;
    setSubmenu(getFixedMenuPoint(x, anchor.top, 215, 180));
  };
  return <>
    <ContextMenu ref={mainPanel} className="unity-gallery-menu" aria-label={`${menu.label}图片操作`} style={{ left: menu.x, top: menu.y }} onDismiss={onClose}>
      <button role="menuitem" onClick={onView}>批量查看：{menu.label}</button>
      <button type="button" role="menuitem" ref={trigger} aria-haspopup="menu" aria-expanded={!!submenu} aria-controls={submenu ? submenuId : undefined}
        disabled={disabled || !moves.some(move => move.images.length)} data-tooltip={selected.length ? undefined : "请先勾选本组图片"}
        onClick={event => { event.stopPropagation(); if (submenu) setSubmenu(undefined); else openSubmenu(); }}
        onKeyDown={event => { if (event.key === "ArrowRight") { event.preventDefault(); openSubmenu(); } }}>
        批量移动到 <span aria-hidden="true">›</span>
      </button>
      <button type="button" role="menuitem" disabled={disabled || !redraw.length}
        data-tooltip={redraw.length ? undefined : "勾选已有文字定位和有效译文的图片"} onClick={() => onRedraw(redraw)}>加入 AI 风格重绘</button>
    </ContextMenu>
    {submenu && <ContextMenu id={submenuId} ref={panel} className="unity-gallery-menu game-image-move-submenu" aria-label="移动到分组"
      style={{ left: submenu.x, top: submenu.y }} onDismiss={onClose} onKeyDown={event => {
        if (event.key !== "ArrowLeft") return;
        event.preventDefault();
        setSubmenu(undefined);
        trigger.current?.focus();
      }}>
      {moves.map(move => <button key={move.state} type="button" role="menuitem" disabled={!move.images.length}
        onClick={() => onMove(move.images)}>{move.label}</button>)}
    </ContextMenu>}
  </>;
}

function ImageErrorGroup({ title, issues, names, flat, selected, onSelect, onMenu }: {
  title: string; issues: readonly ImageIndexIssue[]; names: ReadonlyMap<string, string>; flat: boolean;
  selected?: ImageIndexIssue; onSelect: (issue: ImageIndexIssue) => void; onMenu: (event: React.MouseEvent, id: string) => void;
}) {
  const [open, setOpen] = useState(false), [page, setPage] = useState(0);
  const pages = Math.ceil(issues.length / imageListPageSize);
  const current = Math.min(page, pages - 1);
  const visible = issues.slice(current * imageListPageSize, (current + 1) * imageListPageSize)
    .map(issue => ({ issue, message: batchFailureMessage(issue.detail) }));
  const table = (open || flat) && <>
    <GameFailureTable title={title} itemLabel="图片" columns={["原因"]}
      rows={visible.map(({ issue, message }, index) => ({
        key: issue.id + ":" + index,
        name: names.get(issue.id) ?? issue.id,
        cells: [title === "导入校验" ? "导入内容需核对" : batchFailureSummary(message)],
        action: "定位到图片",
        current: selected?.id === issue.id && selected.detail === issue.detail,
        onLocate: () => onSelect(issue),
        onContextMenu: event => onMenu(event, issue.id),
      }))} />
    {pages > 1 && <BatchPagination title={title} page={current} pages={pages} onPage={setPage} />}
  </>;
  return flat ? table : <GameFailureGroup title={title} count={issues.length} onToggle={event => setOpen(event.currentTarget.open)}>{table}</GameFailureGroup>;
}
export function UnityImageWorkbench({ project, redrawingId, initialScreeningComplete, disabled, patchIssues, failurePanelTarget, active = true, dirty = false, saving = false, saveNotice = "", ocrMode = "fast", reuseRecognition = false, onRecognize, onTranslate, includeTranslationRegion, confidenceThreshold = 50, onChange, onChangeMany, onRender, onImport, confirmationNotice, onSave, onDiscard, onRedrawFailure, automaticRedraw, leaveGuard,onImportArchive,onArchiveMessage }: {
  project: UnityProject | null; disabled: boolean; active?: boolean; dirty?: boolean; saving?: boolean; saveNotice?: string; ocrMode?: OcrMode; reuseRecognition?: boolean; onRecognize?: (image: UnityImage, mode: OcrMode) => void; onTranslate?:(image:UnityImage,regionIndex?:number)=>void; includeTranslationRegion?:(text:string)=>boolean; confidenceThreshold?: number;
  patchIssues?: readonly ImageIndexIssue[];
  failurePanelTarget: HTMLElement | null;
  confirmationNotice?: (image: UnityImage) => ReactNode;
  initialScreeningComplete: boolean; redrawingId?: string; automaticRedraw?: boolean;
  onChange: (image: UnityImage) => void; onChangeMany?: (images: UnityImage[]) => void; onRender: (image: UnityImage) => void;
  onRedrawFailure: (image: UnityImage, reason: string) => Promise<void>;
  onImportArchive:(items:ImageArchiveReplacement[])=>Promise<boolean>;onArchiveMessage:(text:string,error?:boolean)=>void;
  onImport: (image: UnityImage,source?:GameImportSource,modelCandidate?:boolean) => Promise<unknown>; onSave: () => Promise<boolean>;onDiscard:()=>Promise<boolean>;leaveGuard?:{current:((change:()=>void)=>void)|null};
}) {
  const reader=useContext(ImagePreviewReaderContext);
  const testing = useBenchmarkRunning();
  const testTitle = testing ? benchmarkBlockingReason : undefined;
  const confirmation = useGameActionConfirm(text => onArchiveMessage(text)); const confirm = confirmation.confirm;
  const imageListId = useId();
  const [viewer, setViewer] = useState<{ id: string; translated: boolean; allowDetails: boolean; order?: readonly string[] } | null>(null);
  const [previewMenu, setPreviewMenu] = useState<{ id: string; translated: boolean; src: string; x: number; y: number } | null>(null);
  const openViewer = (id: string, translated: boolean, allowDetails: boolean, order?: readonly UnityImage[]) => {
    setPreviewMenu(null);
    setViewer({ id, translated, allowDetails, order: order?.map(item => item.id) });
  };
  useEffect(() => { if (!active) { setViewer(null); setPreviewMenu(null); setListMenu(null); } }, [active]);
  const [detailMode, setDetailMode] = useState<OcrMode>(ocrMode);
  const [selectedId, setSelectedId] = useState(""), [search, setSearch] = useState("");
  const [selectedFailure, setSelectedFailure] = useState<ImageIndexIssue>();
  const selectImage = (id: string) => { setSelectedFailure(undefined); setSelectedId(id); };
  const [pendingFilter,setPendingFilter]=useState<null|(()=>void)>(null),[resolvingFilter,setResolvingFilter]=useState(false),[filterRevision,setFilterRevision]=useState(0);
  const requestChange = (change: () => void, refresh = true, browse = false) => {
    const apply = () => { change(); if (refresh) setFilterRevision(value => value + 1); };
    if (dirty && !(browse && (disabled || archiveBusy))) {
      filterMenu.current?.hidePopover();
      setPendingFilter(() => apply);
    } else apply();
  };
  const requestFilter = (change: () => void) => requestChange(change, true, true);
  const [viewRevision,setViewRevision]=useState(0);
  const requestView = (change: () => void) => requestChange(() => { change(); setViewRevision(value => value + 1); }, false, true);
  useEffect(()=>{if(!active||!leaveGuard)return;const guard=(change:()=>void)=>requestChange(change,false);leaveGuard.current=guard;return()=>{if(leaveGuard.current===guard)leaveGuard.current=null;};},[active,dirty,leaveGuard]);
  const resolveFilter=async(action:"save"|"discard")=>{if(!pendingFilter||resolvingFilter)return;setResolvingFilter(true);try{if(await(action==="save"?onSave():onDiscard())){pendingFilter();setPendingFilter(null);}}finally{setResolvingFilter(false);}};
  const [imageFilters,setImageFilters]=useState(allGameImageFilters);
  const filterMenu=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(!active){filterMenu.current?.hidePopover();setPendingFilter(null);droppedImportDone.current?.();droppedImportDone.current=null;}},[active]);

  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ empty: true, rendered: true, redraw: true });
  const [galleryScope,setGalleryScope]=useState<string|null>(null);
  const [listMenu, setListMenu] = useState<(({ kind: "group"; group: string; label: string } |
    { kind: "image"; file?: string; id: string; locate?: boolean; origin?: ImageResultGroup }) & { x: number; y: number }) | null>(null);
  const groupMenu = listMenu?.kind === "group" ? listMenu : null;
  const imageMenu = listMenu?.kind === "image" ? listMenu : null;
  const imageMenuImage = imageMenu && project?.images?.find(item => item.id === imageMenu.id);
  const openImageFolder = async (file: string) => {
    setListMenu(null);
    if (!project?.root) return;
    try { await api.revealPath(project.root.replace(/[\\/]+$/, "") + "/" + file); }
    catch (error) { showAppNotice("无法打开图片所在文件夹：" + (error instanceof Error ? error.message : String(error)), "error"); }
  };
  useEffect(()=>{if(!listMenu)return;const close=()=>setListMenu(null);const key=(event:KeyboardEvent)=>{if(event.key==="Escape")close();};window.addEventListener("click",close);window.addEventListener("scroll",close,true);window.addEventListener("resize",close);window.addEventListener("keydown",key);return()=>{window.removeEventListener("click",close);window.removeEventListener("scroll",close,true);window.removeEventListener("resize",close);window.removeEventListener("keydown",key);};},[listMenu]);
  const [gallery, setGallery] = useState(false), [galleryVisited, setGalleryVisited] = useState(false), [returnToGallery, setReturnToGallery] = useState(false), [activeRegion, setActiveRegion] = useState(-1);
  const [selectedRegions,setSelectedRegions]=useState<ReadonlySet<number>>(new Set());
  const [openRegionDetails, setOpenRegionDetails] = useState<ReadonlySet<number>>(new Set());
  const [regionFilter, setRegionFilter] = useState<"all" | "review" | "error">("all");
  const [regionTarget, setRegionTarget] = useState<{ index: number; focus: boolean }>();
  const [regionMenu,setRegionMenu]=useState<{x:number;y:number}|null>(null);
  useEffect(()=>{if(!regionMenu)return;const close=()=>setRegionMenu(null);window.addEventListener("click",close);window.addEventListener("resize",close);window.addEventListener("scroll",close,true);return()=>{window.removeEventListener("click",close);window.removeEventListener("resize",close);window.removeEventListener("scroll",close,true);};},[regionMenu]);
  const workbench = useRef<HTMLElement>(null);
  const [archiveIssues, setArchiveIssues] = useState<{ folder: string; rows: ImageIndexIssue[] }>();
  useEffect(() => { selectImage(""); setSearch(""); setGalleryScope(null); setListMenu(null); setCollapsed({ empty: true, rendered: true, redraw: true }); setImageFilters(allGameImageFilters); setGallery(false); setGalleryVisited(false); setReturnToGallery(false); setViewer(null); setPreviewMenu(null);
  }, [project?.folder]);
  const viewBaseline=useRef(new Map<string,{selected:boolean;completed:boolean;group:ReturnType<typeof unityImageResultGroup>}>());
  const baselineFolder=useRef(project?.folder);
  const images=useMemo(()=>{
    const rows=(project?.images||[]).filter(unityImageParticipates);
    if(!dirty||baselineFolder.current!==project?.folder){viewBaseline.current=new Map(rows.map(image=>[image.id,{selected:imageWorkChecked(image),completed:image.completed,group:unityImageResultGroup(image)}]));baselineFolder.current=project?.folder;}
    return sortGameImages(rows,new Map([...viewBaseline.current].map(([id,value])=>[id,value.selected])));
  },[project?.images,project?.folder,dirty]);
  const groupHistory = useMemo(() => imageGroupHistory(project?.folder), [project?.folder]);
  const [groupChangesRevision, setGroupChangesRevision] = useState(0);
  useLayoutEffect(() => {
    if (!dirty && groupHistory.record(images, initialScreeningComplete)) setGroupChangesRevision(value => value + 1);
  }, [dirty, groupHistory, images, initialScreeningComplete]);
  const imageErrors = useMemo(() => gameImageBatchErrors(images, true), [images]);
  const failuresByImage = useMemo(() => new Map(imageErrors.map(issue => [issue.id, issue.detail])), [imageErrors]);
  useEffect(() => {
    if (project?.root && !dirty && !saving) rememberRecentGameFailures(project.root, "images", gameImageBatchErrors(images).length);
  }, [project?.root, dirty, saving, images]);
  const errorIndex = useMemo(() => {
    const categories = [
      ["图片失败", imageErrors],
      ["导入校验", archiveIssues?.folder === project?.folder ? archiveIssues?.rows : undefined],
      ["补丁冲突", patchIssues],
    ] as const;
    const ids = new Set(categories.flatMap(([, issues]) => issues?.map(issue => issue.id) || []));
    const names = new Map<string, string>();
    if (ids.size) for (const image of images) if (ids.has(image.id)) names.set(image.id, image.name || image.file);
    const sections = categories.flatMap(([title, rows]) => {
      const found = rows?.filter(row => names.has(row.id)) ?? [];
      if (!found.length) return [];
      if (title !== "图片失败") return [{ title, rows: found }];
      const groups = new Map<string, ImageIndexIssue[]>();
      for (const issue of found) {
        const failure = batchFailureMessage(issue.detail).title;
        const name = failure === "其他处理失败" ? title : failure;
        const items = groups.get(name) ?? [];
        items.push(issue);
        groups.set(name, items);
      }
      return [...groups].map(([name, items]) => ({ title: name, rows: items }));
    });
    return { sections, names, count: sections.reduce((total, section) => total + section.rows.length, 0) };
  }, [images, imageErrors, archiveIssues, project?.folder, patchIssues]);
  const searchCache=useRef(new WeakMap<UnityImage,string>());
  const searchIndex=useMemo(()=>images.map(image=>{let text=searchCache.current.get(image);if(text===undefined){text=(image.name+" "+image.file+" "+image.regions.map(region=>region.text+" "+region.translation).join(" ")).toLowerCase();searchCache.current.set(image,text);}return {image,text};}),[images]);
  const deferredSearch=useDeferredValue(search.trim().toLowerCase());
  const imageSearchSnapshot=useRef<{key:string;ids:Set<string>}|null>(null);
  const imageSearchKey=JSON.stringify([project?.folder,deferredSearch,viewRevision,filterRevision]);
  const searchMatches=useMemo(()=>{
    if(dirty&&imageSearchSnapshot.current?.key===imageSearchKey)return imageSearchSnapshot.current.ids;
    const ids=new Set(searchIndex.filter(item=>!deferredSearch||item.text.includes(deferredSearch)).map(item=>item.image.id));
    imageSearchSnapshot.current={key:imageSearchKey,ids};return ids;
  },[searchIndex,deferredSearch,dirty,imageSearchKey]);
  const filtered = useMemo(() => images.filter(image => {
    const view = viewBaseline.current.get(image.id);
    const checked = view?.selected ?? imageWorkChecked(image);
    const phase = failuresByImage.has(image.id) ? "failed" : (view?.completed ?? image.completed) ? "done" : "pending";
    return searchMatches.has(image.id) && gameImageFilterMatch(imageFilters, checked, phase);
  }), [images, searchMatches, imageFilters, failuresByImage]);
  const groups = useMemo(() => {
    const result: Record<string, { items: UnityImage[]; added: Set<string>; removed: number; eligible: number; checked: number }> = Object.fromEntries(
      imageListNavigationGroups.map(([group]) => [group, { items: [], added: new Set<string>(), removed: 0, eligible: 0, checked: 0 }]));
    result.rendered.items = filtered.filter(image => !!image.renderedFile);
    result.redraw.items = redrawStates.flatMap(state => filtered.filter(image => gameImageRedrawStatus(image, redrawingId) === state));
    for (const item of filtered) {
      if (gameImageUsesRedrawOnly(item)) continue;
      const currentGroup = unityImageResultGroup(item);
      const eligible = imageWorkSelectable(item);
      const previousGroup = viewBaseline.current.get(item.id)?.group;
      const group = failuresByImage.has(item.id) && !item.screening?.manualGroup ? "failed" :
        dirty && eligible && !item.screening?.manualGroup && previousGroup && previousGroup !== "failed" &&
        previousGroup !== "empty" && previousGroup !== "excluded" ? previousGroup : currentGroup;
      const list = result[group];
      list.items.push(item);
      const origin = initialScreeningComplete ? groupHistory.origins.get(item.id) : undefined;
      if (origin !== undefined && origin?.group !== group) {
        list.added.add(item.id);
        if (origin) result[origin.group].removed++;
      }
      if (eligible) { list.eligible++; if (imageWorkChecked(item)) list.checked++; }
    }
    return result;
  }, [filtered, dirty, groupHistory, groupChangesRevision, initialScreeningComplete, failuresByImage, redrawingId]);
  const [groupPages,setGroupPages]=useState<Record<string,number>>({});
  useEffect(()=>setGroupPages({}),[deferredSearch,imageFilters,project?.folder]);
  const counts = useMemo(() => ({
    selected: images.filter(item => imageWorkSelectable(item) && imageWorkChecked(item)).length,
    done: images.filter(item => item.completed && item.renderedFile).length,
    failed: imageErrors.length,
  }), [images, imageErrors]);
  const image = (returnToGallery || selectedFailure ? images : filtered).find(image => image.id === selectedId) || filtered.find(item=>item.screening?.state==="candidate") || filtered.find(unityImageHasText) || filtered[0];
  const failureDetail = selectedFailure?.id === image?.id && selectedFailure &&
    errorIndex.sections.some(({ rows }) => rows.some(row => row.id === selectedFailure.id && row.detail === selectedFailure.detail))
    ? selectedFailure.detail : "";
  const failureReason = failureDetail || (image && failuresByImage.get(image.id));
  const failureMessage = useMemo(() => failureReason ? batchFailureMessage(failureReason) : undefined, [failureReason]);
  const listRef = useRef<HTMLDivElement>(null);
  const [keyboardTarget, setKeyboardTarget] = useState<{ id: string; group?: string; focus?: boolean }>();
  const [listTarget, setListTarget] = useState<string>();
  const selectListRow = (group: string, index: number, focus: boolean) => {
    const item = groups[group].items[index];
    if (!item) return;
    setGroupPages(previous => ({ ...previous, [group]: Math.floor(index / imageListPageSize) }));
    selectImage(item.id);
    if (focus) setKeyboardTarget({ id: item.id, group });
  };
  const setGroupOpen = (group: string, open: boolean) => setCollapsed(previous =>
    !!previous[group] === !open ? previous : { ...previous, [group]: !open });
  const changeGroupPage = (group: string, page: number) =>
    selectListRow(group, imagePageIndex(groups[group].items.findIndex(row => row.id === image?.id), page, groups[group].items.length), false);
  useEffect(() => {
    const target = listTarget;
    if (!active) return;
    if (!target || !images.some(item => item.id === target)) return;
    const matches = (row: UnityImage) => row.id === target;
    const group = Object.keys(groups).find(id => groups[id].items.some(matches));
    if (!group) {
      if (Object.values(imageFilters).every(Boolean) && !deferredSearch) {
        setListTarget(undefined);
        return;
      }
      setSearch("");
      setImageFilters(previous => Object.values(previous).every(Boolean) ? previous : allGameImageFilters);
      return;
    }
    setListTarget(undefined);
    setGallery(false);
    setReturnToGallery(false);
    setCollapsed(previous => ({ ...previous, [group]: false }));
    selectListRow(group, groups[group].items.findIndex(matches), true);
  }, [active, listTarget, images, groups, deferredSearch, imageFilters]);
  const navigateImageList = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.currentTarget !== listRef.current || ignoresImageNavigation(event) || hasNavigationModifier(event)) return;
    const paging = event.key === "PageUp" || event.key === "PageDown";
    if (!paging && !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
    const target = event.target as Element;

    const vertical = event.key === "ArrowUp" || event.key === "ArrowDown";
    const direction = ["ArrowUp", "ArrowLeft", "PageUp"].includes(event.key) ? -1 : 1;
    const summary = target.closest<HTMLElement>("details[data-image-group] > summary");
    if (summary && !paging) {
      event.preventDefault();
      if (vertical) {
        const headings = Array.from(listRef.current!.querySelectorAll<HTMLElement>("details[data-image-group] > summary"));
        headings[Math.max(0, Math.min(headings.length - 1, headings.indexOf(summary) + direction))]?.focus();
      } else {
        const group = summary.parentElement!.dataset.imageGroup!;
        if (direction > 0 && !collapsed[group]) selectListRow(group, (groupPages[group] || 0) * imageListPageSize, true);
        else setGroupOpen(group, direction > 0);
      }
      return;
    }

    const expanded = imageListNavigationGroups.filter(([group]) => !collapsed[group] && groups[group].items.length);
    if (!expanded.length) return;
    event.preventDefault();
    const id = target.closest<HTMLElement>("[data-image-item]")?.dataset.imageItem ?? image?.id;
    const matches = (row: UnityImage) => row.id === id;
    const headedGroup = target.closest<HTMLElement>("details[data-image-group]")?.dataset.imageGroup;
    const groupIndex = expanded.findIndex(([group]) => headedGroup ? group === headedGroup : groups[group].items.some(matches));
    if (groupIndex < 0) {
      selectListRow(expanded[0][0], 0, true);
      return;
    }

    const [group] = expanded[groupIndex];
    const items = groups[group].items;
    const index = items.findIndex(matches);
    if (!paging) {
      const next = index + direction;
      if (next >= 0 && next < items.length) {
        selectListRow(group, next, true);
        return;
      }
      const adjacent = expanded[groupIndex + direction]?.[0];
      if (adjacent) selectListRow(adjacent, direction > 0 ? 0 : groups[adjacent].items.length - 1, true);
      return;
    }

    const currentPage = Math.min(groupPages[group] || 0, Math.ceil(items.length / imageListPageSize) - 1);
    const page = currentPage + direction;
    if (page >= 0 && page * imageListPageSize < items.length) selectListRow(group, imagePageIndex(index, page, items.length), true);
  };
  useLayoutEffect(() => {
    if (!keyboardTarget) return;
    const group = keyboardTarget.group ? listRef.current?.querySelector(`[data-image-group="${CSS.escape(keyboardTarget.group)}"]`) : listRef.current;
    const node = group?.querySelector<HTMLButtonElement>(`button[data-image-row="${CSS.escape(keyboardTarget.id)}"]`);
    if (keyboardTarget.focus !== false) node?.focus({ preventScroll: true });
    node?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [keyboardTarget]);
  const openRowMenu = (event: React.MouseEvent, id: string, file?: string, locate = false, origin?: ImageResultGroup) => {
    event.preventDefault();
    event.stopPropagation();
    setListMenu({ kind: "image", id, file, locate, origin, ...getFixedMenuPoint(event.clientX, event.clientY, 190, origin ? 118 : 90) });
  };
  const openGroupMenu = (event: React.MouseEvent<HTMLElement>, group: string, label: string) => {
    event.preventDefault();
    event.stopPropagation();
    const point = contextMenuPoint(event);
    setListMenu({ kind: "group", group, label, ...getFixedMenuPoint(point.x, point.y, 215, 140) });
  };
  useEffect(() => { setActiveRegion(-1);setSelectedRegions(new Set());setOpenRegionDetails(new Set());setRegionMenu(null); setDetailMode(ocrMode); }, [image?.id, ocrMode]);
  const effectiveRegions = useMemo(() => image ? unityImageTranslationRegions(image.regions, confidenceThreshold, image) : [],
    [image, confidenceThreshold]);
  const regionRows = useMemo(() => effectiveRegions.map((region, index) => {
    const filtered = region.selected && !region.translation.trim() && includeTranslationRegion?.(region.text) === false;
    const storedError = region.error?.trim() || "";
    const reviewMessage = storedError === imageSemanticReviewPending || /^译文语义待确认(?:[：:]|$)/.test(storedError) ? storedError : "";
    const error = reviewMessage ? "" : storedError || (region.selected ? gameImageJapaneseTextIssue(region.text, region.translation, region.translationTarget) : "");
    return { region, index, filtered, error, reviewMessage, needsReview: !!reviewMessage || filtered || regionNeedsReview(region, confidenceThreshold) };
  }), [effectiveRegions, confidenceThreshold, includeTranslationRegion]);
  const matchesRegionFilter = (row: typeof regionRows[number] | undefined) =>
    regionFilter === "all" || (regionFilter === "error" ? !!row?.error : !!row?.needsReview);
  const visibleRegions = regionFilter === "all" ? regionRows : regionRows.filter(matchesRegionFilter);
  const tabRegion = visibleRegions.some(row => row.index === activeRegion) ? activeRegion : visibleRegions[0]?.index;
  const selectRegion = (index: number) => {
    setActiveRegion(index);
    setSelectedRegions(new Set([index]));
  };
  const locateRegion = (index: number) => {
    if (!matchesRegionFilter(regionRows[index])) setRegionFilter("all");
    selectRegion(index);
    setRegionTarget({ index, focus: false });
  };
  useLayoutEffect(() => {
    if (!regionTarget) return;
    const row = workbench.current?.querySelector<HTMLElement>(`tr[data-region-index="${regionTarget.index}"]`);
    if (regionTarget.focus) row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: regionTarget.focus ? "instant" : "smooth" });
  }, [regionTarget]);
  const toggleRegion = (index: number) => {
    selectRegion(index);
    setOpenRegionDetails(previous => {
      const next = new Set(previous);
      if (!next.delete(index)) next.add(index);
      return next;
    });
  };
  const navigateRegions = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (ignoresImageNavigation(event)) return;
    if (!event.altKey && !event.shiftKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      setSelectedRegions(new Set(visibleRegions.map(row => row.index)));
      setActiveRegion(-1);
      return;
    }
    if (hasNavigationModifier(event)) return;
    const target = event.target as Element;
    const focused = target.closest<HTMLElement>("tr[data-region-index]");
    if (event.key === "Enter" && focused && !target.closest("button")) {
      event.preventDefault();
      toggleRegion(Number(focused.dataset.regionIndex));
      return;
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const index = visibleRegions.findIndex(row => row.index === (focused ? Number(focused.dataset.regionIndex) : activeRegion));
    const next = visibleRegions[index < 0 ? 0 : Math.max(0, Math.min(visibleRegions.length - 1, index + (event.key === "ArrowUp" ? -1 : 1)))];
    if (!next) return;
    event.preventDefault();
    selectRegion(next.index);
    setRegionTarget({ index: next.index, focus: true });
  };
  const changeImages = (changes: UnityImage[]) => {
    if (!changes.length) return;
    if (onChangeMany) onChangeMany(changes); else changes.forEach(onChange);
  };
  const selectImages = (items: UnityImage[], selected: boolean) => {
    changeImages(items.filter(item => (!selected || imageWorkSelectable(item)) && imageWorkChecked(item) !== selected)
      .map(item => setImageWorkChecked(item, selected)));
  };
  const queueRedraw = (items: UnityImage[], queued: boolean) => {
    setListMenu(null);
    changeImages(items.filter(item => queued ? canQueueImageRedraw(item) && !gameImageRedrawSelected(item) : gameImageUsesRedrawOnly(item))
      .map(item => setImageRedrawQueued(item, queued)));
  };
  const edit = (index: number, patch: Partial<UnityImageRegion>) => image && onChange({ ...image,
    selected: image.selected || !!patch.manualSelected && !canSelectUnityImage(image),
    completed: image.renderedKind==="imported"?image.completed:false, error: "", regions: image.regions.map((region, i) => i === index ? { ...region, ...patch, error: "" } : region) });
  const renderRegions = effectiveRegions.filter(region => region.selected);
  const currentImageForTranslation = !!image && gameImageSelectedForTranslation(image);
  const renderHint=image && gameImageUsesRedrawOnly(image)?"当前图片属于 AI 风格重绘分组":!image?.selected?"请先勾选当前图片":
    !image.ocrCompleted?"请先识别图片":!renderRegions.length?"没有勾选区域，将保留原图生成译图":
    renderRegions.some(region=>!region.translation.trim())?"勾选区域还有空译文，请先翻译图片或填写译文":"使用当前勾选区域与现有译文重新嵌字，不重新识别或翻译";
  const focusedDetail = returnToGallery && !gallery;
  const viewerImage = viewer && images.find(item => item.id === viewer.id);
  const groupedViewerOrder = viewer && !viewer.order && !focusedDetail
    ? [...new Set(imageListNavigationGroups.flatMap(([group]) => collapsed[group] ? [] : groups[group].items.map(item => item.id)))] : [];
  const viewerOrder = !viewer ? [] : viewer.order ?? (groupedViewerOrder.includes(viewer.id) ? groupedViewerOrder
    : (focusedDetail && galleryScope ? groups[galleryScope].items : filtered).map(item => item.id));
  const viewerIndex = viewer ? viewerOrder.indexOf(viewer.id) : -1;
  const previousViewerId = viewerIndex > 0 ? viewerOrder[viewerIndex - 1] : undefined;
  const nextViewerId = viewerIndex >= 0 ? viewerOrder[viewerIndex + 1] : undefined;

  function navigateViewer(id: string, showResult: boolean) {
    const item = images.find(image => image.id === id);
    if (!item || !viewer) return;
    setViewer({ ...viewer, id, translated: showResult && !!item.renderedFile });
    if (gallery || focusedDetail) { selectImage(id); return; }
    const group = imageListNavigationGroups.find(([group]) => groups[group].items.some(image => image.id === id))?.[0];
    if (!group) { selectImage(id); return; }
    setCollapsed(previous => previous[group] ? { ...previous, [group]: false } : previous);
    selectListRow(group, groups[group].items.findIndex(image => image.id === id), false);
  }
  function closeViewer() {
    setViewer(null);
    const preferred = gallery && viewer
      ? workbench.current?.querySelector<HTMLElement>('[data-gallery-id="' + CSS.escape(viewer.id) + '"]')
      : listRef.current ?? workbench.current?.querySelector<HTMLElement>("[data-game-image-preview-pane]");
    preferred?.focus({ preventScroll: true });
  }

  const checkAllRegions=(selected:boolean)=>{if(!image||disabled)return;onChange({...image,completed:image.renderedKind==="imported"?image.completed:false,error:"",regions:image.regions.map(region=>({...region,selected,manualSelected:selected}))});setRegionMenu(null);};
  const droppedImportDone=useRef<(()=>void)|null>(null);
  const cancelPending=()=>{setPendingFilter(null);droppedImportDone.current?.();droppedImportDone.current=null;};
  const [archiveBusy,setArchiveBusy]=useState("");
  const saveCurrent=async()=>{if(await onSave())setViewRevision(value=>value+1);};
  const discardCurrent=async()=>{if(!dirty){onArchiveMessage("当前没有未保存的图片修改");return;}if(!await confirm("取消当前尚未保存的图片勾选、区域和译文修改？已保存内容保留。",{title:"取消当前修改",kind:"warning",okLabel:"取消当前修改",cancelLabel:"返回"}))return;if(await onDiscard())setViewRevision(value=>value+1);};
  const downloadable = useMemo(() => {
    const all = images.filter(image => !!image.sourceFile);
    return {
      all,
      filtered: filtered.filter(image => !!image.sourceFile),
      checked: all.filter(image => imageWorkSelectable(image) && imageWorkChecked(image)),
    };
  }, [images, filtered]);
  const exportArchive = (range: GameImageDownloadRange, formats: readonly GameImageExportFormat[]) => {
    if (!project || !downloadable[range].length) return;
    void downloadGameImages(range, downloadable[range], formats, (image, signal) =>
      reader ? reader(image, false, false, signal) : readUnitySourceImage(project, image, signal));
  };
  const importArchive=async(source?:GameImportSource)=>{const path=source||await open({multiple:false,filters:[{name:"图片压缩包",extensions:["zip"]}]});if(!path)return;setArchiveBusy("校验压缩包");setArchiveIssues(undefined);
    try{const result=await validateGameImageArchive(typeof path==="string"?await readFileBytes(path):await path.arrayBuffer(),images);if(result.replacements.length&&!await onImportArchive(result.replacements))return;onArchiveMessage(`图片包导入：替换 ${result.replacements.length} 张，忽略不存在的对象 ${result.ignored} 个，跳过未提供的图片 ${result.missing} 张`);}
    catch(error){
      if (project && error instanceof ImageArchiveError && error.imageIssues.length) setArchiveIssues({ folder: project.folder, rows: error.imageIssues });
      onArchiveMessage(error instanceof Error?error.message:String(error),true);
    }finally{setArchiveBusy("");}};
  const fileDrop=useGameFileDrop({active:active&&!disabled&&!archiveBusy,webImages:true,root:workbench,
    match:(target,names)=>{if(names.length>1)return null;const name=names[0]||"";if(!name||/\.(png|jpe?g|webp|bmp)$/i.test(name)){const detail=target?.closest<HTMLElement>(".unity-image-detail");if(detail&&image)return detail;}return /\.zip$/i.test(name)||!name?workbench.current:null;},
    label:target=>target.classList.contains("unity-image-detail")?"松开以替换当前图片的译图":"松开以导入图片 ZIP",
    drop:async(source,target)=>{if(/\.zip$/i.test(importSourceName(source))){if(dirty)await new Promise<void>(resolve=>{droppedImportDone.current=resolve;requestChange(()=>void importArchive(source).finally(()=>{droppedImportDone.current=null;resolve();}));});else await importArchive(source);}else if(image&&target.classList.contains("unity-image-detail"))await onImport(image,source);},
    error:text=>onArchiveMessage(text,true)
  });
  const showDetails = (id: string) => requestView(()=>{ setViewer(null); selectImage(id); setReturnToGallery(true); setGallery(false); });
  const toggleGallery=()=>requestView(()=>{if(gallery){setGallery(false);setReturnToGallery(false);}else{setGalleryVisited(true);setGallery(true);}});
  const locateFailure = (issue: ImageIndexIssue) => {
    const select = () => {
      const group = Object.keys(groups).find(key => groups[key].items.some(item => item.id === issue.id));
      if (group) {
        setCollapsed(previous => previous[group] ? { ...previous, [group]: false } : previous);
        selectListRow(group, groups[group].items.findIndex(item => item.id === issue.id), false);
        setKeyboardTarget({ id: issue.id, group, focus: false });
      } else setSelectedId(issue.id);
      setSelectedFailure(issue);
      workbench.current?.querySelector<HTMLElement>(".unity-image-detail")?.scrollTo({ top: 0 });
    };
    if (!gallery) { select(); return; }
    requestView(() => { setGallery(false); setReturnToGallery(true); select(); });
  };

  const canSaveImageEdits = !disabled && !archiveBusy && !!project && dirty && !saving;
  return <section data-game-drop-zone="images" {...fileDrop.handlers} ref={workbench} onClick={() => setPreviewMenu(null)} className="unity-offline-workbench unity-image-workbench" aria-label="图片翻译结果">{confirmation.dialog}
    {focusedDetail ? null : <ImageListToolbar className="unity-offline-toolbar unity-image-toolbar">
      <button className="unity-btn" onClick={toggleGallery} data-tooltip={gallery ? "返回文字区域并更新筛选结果" : "批量查看原图并调整勾选状态"} aria-label={gallery ? "返回文字区域并更新筛选结果" : "批量查看原图并调整勾选状态"}>{gallery ? "返回文字区域" : returnToGallery ? "返回缩略图位置" : "原图批量阅览"}</button>
      <GameImageDownloadMenu active={active} disabled={disabled || !!archiveBusy} onSelect={exportArchive}
        counts={{ all: downloadable.all.length, filtered: downloadable.filtered.length, checked: downloadable.checked.length }} />
      <button className="unity-btn unity-text-action" aria-label="导入图片" disabled={disabled||!!archiveBusy} data-tooltip="导入本软件导出的 PNG 图片包，校验定位信息、原资源版本和尺寸后替换译图" onClick={()=>requestChange(()=>void importArchive())}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M12 16V4m-5 5 5-5 5 5M4 17v4h16v-4"/></svg>导入</button><GameImageFilter menuRef={filterMenu}>
<GameImageFilterOptions filters={imageFilters} onChange={next => requestFilter(() => setImageFilters(next))} />
</GameImageFilter>{archiveBusy&&<span role="status">{archiveBusy}</span>}<span className="unity-image-statistics">{images.length} 张图片 · 已选 {counts.selected} 张 · 已完成 {counts.done} 张{counts.failed ? ` · 失败 ${counts.failed} 张` : ""}</span><ImageListSearch placeholder="搜索" aria-label="搜索游戏图片" data-tooltip="搜索名称、路径、原文和译文" value={search} onSearch={value => requestFilter(() => setSearch(value))} /><button className="unity-btn unity-image-discard" disabled={disabled||!dirty||saving||!!archiveBusy} data-tooltip="取消当前未保存的图片修改，需要再次确认" aria-label="取消当前未保存的图片修改，需要再次确认" onClick={()=>void discardCurrent()}>取消修改</button><button className={"unity-btn" + (canSaveImageEdits ? " is-primary" : "")} disabled={!canSaveImageEdits} data-tooltip="保存图片勾选状态、识别区域和图片译文修改" aria-label="保存图片勾选状态、识别区域和图片译文修改" onClick={()=>void saveCurrent()}>{saving ? "保存中…" : "保存"}</button>{saveNotice === "保存失败" && <span className="hint" role="status">{saveNotice}</span>}</ImageListToolbar>}
    {!project || (project.scanRevision || 0) < 5 ? <div className="unity-offline-empty">请更新扫描以提取游戏图片；已有文本和译文保留。</div> : !images.length ? <div className="unity-offline-empty">未扫描到可读取的图片资源，可以跳过步骤 2.2。</div> : <>{galleryVisited && project && <ImageGallery query={deferredSearch} project={project} images={galleryScope?groups[galleryScope].items:filtered} allImages={images} filterKey={JSON.stringify([search,imageFilters,galleryScope,filterRevision])} refreshKey={viewRevision} hidden={!gallery || !active} disabled={disabled||!!archiveBusy} onSelect={selectImages} onQueueRedraw={queueRedraw} onView={showDetails} onOpen={(id, items) => openViewer(id, false, true, items)} />}{!gallery && <GameImageSplit listId={imageListId} listRef={listRef} listLabel="游戏图片列表"
      widthKey="unity-image-browser-list-width" onListKeyDown={navigateImageList}
      getListImage={target => {
        const item = images.find(value => value.id === target.closest<HTMLElement>("[data-image-item]")?.dataset.imageItem);
        return project && item ? () => readOriginalForCopy(project, item, reader) : undefined;
      }}
      list={focusedDetail ? null : <>{imageListGroups.map(([group, label]) => {
        const { items, added, removed, eligible, checked } = groups[group];
        const pages = Math.max(1, Math.ceil(items.length / imageListPageSize)), page = Math.min(groupPages[group] || 0, pages - 1);
        const visible = collapsed[group] ? [] : items.slice(page * imageListPageSize, (page + 1) * imageListPageSize);
        return items.length > 0 && <details key={group} data-image-group={group} className={`unity-image-result-group${groupMenu?.group===group?" is-context-selected":""}`} open={!collapsed[group]} onToggle={event => setGroupOpen(group, event.currentTarget.open)}>
          <summary onContextMenu={event => openGroupMenu(event, group, label)}>
            <GameImageGroupTitle label={label} count={items.length} />
            {(added.size > 0 || removed > 0) && <span className="unity-image-change-counts">
              {added.size > 0 && <span className="is-added" aria-label={`移入或新增 ${added.size} 张`}>+{added.size}</span>}
              {removed > 0 && <span className="is-removed" aria-label={`移出 ${removed} 张`}>−{removed}</span>}
            </span>}
            <ImageGroupCheckbox label={label} eligible={eligible} checked={checked} disabled={disabled || !!archiveBusy}
              onChange={checked => selectImages(items, checked)} />
          </summary>
          {!collapsed[group] && <div className="game-image-list-children">
            {visible.map(item => {
              const status = imageListStatus(item, confidenceThreshold);
              return <div key={item.id} data-image-item={item.id} data-image-name={item.name} className={`unity-image-item${item.id === image?.id ? " is-selected" : ""}`}
                onContextMenu={event => openRowMenu(event, item.id, item.file, false, added.has(item.id) ? groupHistory.origins.get(item.id)?.group : undefined)}>
                <input type="checkbox" aria-label={(isUnityImageReviewable(item) ? "复筛图片 " : "选择图片 ") + item.name}
                  disabled={disabled || !!archiveBusy || !imageWorkSelectable(item)} checked={imageWorkChecked(item) && imageWorkSelectable(item)}
                  onChange={event => onChange(setImageWorkChecked(item, event.target.checked))} />
                <button type="button" data-image-row={item.id} aria-current={item.id === image?.id || undefined} onClick={() => selectImage(item.id)}
                  data-tooltip={[item.name, item.file !== item.name ? item.file : "", status.label,
                    failuresByImage.get(item.id) || item.error || item.screening?.reason].filter(Boolean).join("\n")}
                  aria-label={item.file || item.name}>
                  <GameImageListName name={item.name} query={deferredSearch} />
                  {status.tone !== "done" && <small className="game-image-list-note" data-tone={status.tone}>{status.label}</small>}
                </button>
              </div>;
            })}
            <GameImageListPagination label={`${label}列表分页`} page={page} pages={pages} onPage={next => changeGroupPage(group, next)} />
          </div>}
        </details>;
      })}<RenderedImageGroup key={project.folder+":rendered"} images={groups.rendered.items} selectedId={image?.id}
        open={!collapsed.rendered} page={groupPages.rendered || 0} onToggle={open => setGroupOpen("rendered", open)}
        onPage={page => changeGroupPage("rendered", page)} onGroupMenu={event => openGroupMenu(event, "rendered", "已生成译图")}
        onSelect={selectImage} onMenu={(event,item)=>openRowMenu(event,item.id,item.file,true)} /><ImageRedrawGroup key={project.folder+":redraw"} images={groups.redraw.items} runningId={redrawingId} selectedId={image?.id}
        open={!collapsed.redraw} page={groupPages.redraw || 0} onToggle={open => setGroupOpen("redraw", open)}
        onPage={page => changeGroupPage("redraw", page)} onGroupMenu={event => openGroupMenu(event, "redraw", "AI 风格重绘")}
        onSelect={selectImage} onMenu={(event,item)=>openRowMenu(event,item.id,item.file,true)} /></>}>
      {!focusedDetail && !filtered.length && <div className="unity-offline-empty">没有符合筛选条件的图片。</div>}
      {image && <div className="unity-image-detail" tabIndex={0} data-game-image-preview-pane="" onPointerDown={focusGameImagePreview} aria-label="当前图片详情" onKeyDown={event => { if (event.key === "Escape") setRegionMenu(null); }} onContextMenu={event=>{event.preventDefault();event.stopPropagation();setRegionMenu({...getFixedMenuPoint(event.clientX, event.clientY, 190, 90)});}}>
        <div className="unity-image-actions">{focusedDetail && <button className="unity-btn unity-image-back" aria-label="返回缩略图位置" data-tooltip="返回原来的缩略图位置" onClick={() => requestView(()=>setGallery(true))}>←</button>}<strong data-tooltip={image.file}><SearchHighlight text={image.name} query={deferredSearch} />{deferredSearch && image.file.toLowerCase().includes(deferredSearch) && <small className="search-matched-field"><SearchHighlight text={image.file} query={deferredSearch} /></small>}</strong><div className="unity-image-button-group">
          {image.screening && image.sourceFile && (!image.completed || image.ocrCompleted) && <select aria-label="移动图片到分组" disabled={disabled || !!archiveBusy}
            data-tooltip="移动图片到指定分组并保留已有识字结果"
            value={image.screening.manualGroup ? image.screening.state : ""}
            onChange={event => { if (event.target.value) onChange(moveScreenedImageToGroup(image, event.target.value as ManualImageGroup)); }}>
            <option value="" disabled>移动到分组…</option>
            <option value="candidate" disabled={image.ocrCompleted && !unityImageHasText(image)}>{image.ocrCompleted ? "识别到文字" : "待正式识别"}</option>
            <option value="review">待复核</option>
            <option value="no-text">未检测到文字</option>
            <option value="not-needed">无需翻译</option>
          </select>}
          <button type="button" className="unity-btn unity-image-text-action" disabled={disabled || !!archiveBusy || testing || !canQueueImageRedraw(image) && !gameImageUsesRedrawOnly(image)}
            aria-label={gameImageUsesRedrawOnly(image) ? "移出 AI 风格重绘" : "加入 AI 风格重绘"}
            data-tooltip={gameImageUsesRedrawOnly(image) ? "退出风格重绘，恢复普通图片处理" : "使用已有文字定位和译文，单独进入风格重绘"}
            onClick={() => queueRedraw([image], !gameImageUsesRedrawOnly(image))}>
            {gameImageUsesRedrawOnly(image) ? "移出 AI 重绘" : "加入 AI 重绘"}
          </button>
          <GameStyleRedrawButton key={image.id} disabled={disabled || dirty || !!archiveBusy || !currentImageForTranslation || !image.sourceFile || !renderRegions.length}
            input={{ name: image.name, regions: renderRegions.map(r => ({
              box: [Math.round(r.x0), Math.round(r.y0), Math.round(r.x1), Math.round(r.y1)], translation: r.translation,
            })), load: () => reader ? reader(image, false, false, new AbortController().signal) : readUnitySourceImage(project, image),
            apply: (file, modelCandidate) => onImport(image, file, modelCandidate), failure: reason => onRedrawFailure(image, reason) }} />
          <select aria-label="当前图片识别模型" data-tooltip="选择重新识别当前图片时使用的本地模型，不影响其他图片" value={detailMode} disabled={disabled||!!archiveBusy} onChange={event => setDetailMode(event.target.value as OcrMode)}>{GAME_OCR_MODE_OPTIONS.map(mode => <option key={mode.id} value={mode.id}>{mode.title}</option>)}</select><button className="unity-btn unity-image-text-action" aria-label={reuseRecognition ? "识字与定位" : "重新识别"} data-tooltip={reuseRecognition && image.ocrCompleted ? "已有识字结果" : "使用所选模型识别当前图片"} disabled={testing || disabled || !!archiveBusy || !currentImageForTranslation || !onRecognize || !image.sourceFile || reuseRecognition && image.ocrCompleted} title={testTitle} onClick={() => onRecognize?.(image, detailMode)}>识别</button><button className="unity-btn unity-image-text-action" aria-label="翻译当前图片" data-tooltip="仅翻译当前图片的勾选区域，覆盖这些区域的已有译文；未勾选区域保留" disabled={testing||disabled||!currentImageForTranslation||!onTranslate||!image.ocrCompleted||!renderRegions.length} title={testTitle} onClick={()=>onTranslate?.(image)}>翻译</button><button className="unity-btn unity-image-text-action" aria-label="重新生成译图" disabled={testing || disabled || !!archiveBusy || !currentImageForTranslation || !image.sourceFile || !image.ocrCompleted} title={testTitle} data-tooltip={testTitle || renderHint} onClick={() => onRender(image)}>重绘</button><button className="unity-btn unity-image-text-action" aria-label="替换译图" disabled={disabled || !!archiveBusy || !image.sourceFile} data-tooltip="选择同尺寸静态图片替换当前译图，导入时转为 PNG；也可直接拖入详情" onClick={() => onImport(image)}>替换</button>{focusedDetail&&<button className="unity-btn unity-image-discard" disabled={disabled||!!archiveBusy||!dirty||saving} onClick={()=>void discardCurrent()}>取消修改</button>}{focusedDetail && <button className={"unity-btn" + (canSaveImageEdits ? " is-primary" : "")} disabled={!canSaveImageEdits} data-tooltip="保存图片与译文编辑内容" aria-label="保存图片与译文编辑内容" onClick={()=>void saveCurrent()}>{saving ? "保存中…" : "保存图片与译文修改"}</button>}{focusedDetail && saveNotice === "保存失败" && <span role="status">{saveNotice}</span>}</div></div>
        {image.ocrCompleted && canSelectUnityImage(image) && unityImageResultGroup(image) === "text" && <button className="unity-btn"
          data-tooltip="调整这张图是否参加批量操作和译图写回，保留已有识别、译文和译图"
          disabled={disabled || !!archiveBusy} onClick={() => onChange({ ...image, selected: !image.selected, selectionManual: true })}>
          {image.selected ? "排除这张译图" : "写入这张译图"}
        </button>}
        {confirmationNotice?.(image)}
        {failureMessage && <details key={image.id} className="unity-image-failure-details" open>
          <summary className="unity-image-failure-summary"><strong>失败原因</strong><small>{batchFailureSummary(failureMessage)}</small></summary>
          <div className="unity-image-failure-body">
            <BatchFailureContent message={failureMessage} />
          </div>
        </details>}
        <div className="unity-image-previews" key={project.folder + ":" + image.id}><ImagePreview keyboardPane project={project} image={image} translated={false} enabled={active} threshold={confidenceThreshold} activeRegion={activeRegion} onRegion={locateRegion} onOpen={() => openViewer(image.id, false, false)} onMenu={(x, y, src) => setPreviewMenu({ id: image.id, translated: false, src, ...getFixedMenuPoint(x, y, 170, 70) })} /><ImagePreview keyboardPane project={project} image={image} translated enabled={active} threshold={confidenceThreshold} activeRegion={activeRegion} onRegion={locateRegion} onOpen={image.renderedFile ? () => openViewer(image.id, true, false) : undefined} onMenu={image.renderedFile ? (x, y, src) => setPreviewMenu({ id: image.id, translated: true, src, ...getFixedMenuPoint(x, y, 170, 70) }) : undefined} /></div>
        <div className="unity-image-regions" aria-label="识别区域" onKeyDown={navigateRegions}>
          <div className="unity-image-region-table-head">
            <strong>识别区域 <small>{visibleRegions.length}{regionFilter !== "all" ? ` / ${regionRows.length}` : ""}</small></strong>
            <div className="unity-image-region-filters" role="group" aria-label="识别区域筛选">
              <label><input type="checkbox" checked={regionFilter === "review"}
                onChange={event => setRegionFilter(event.target.checked ? "review" : "all")} />仅看待复核</label>
              <label><input type="checkbox" checked={regionFilter === "error"}
                onChange={event => setRegionFilter(event.target.checked ? "error" : "all")} />仅看错误</label>
            </div>
          </div>
          <div className="unity-image-region-table-scroll">
            <table aria-label="识别区域清单">
              <thead><tr><th scope="col">#</th><th scope="col">原文</th><th scope="col">译文</th><th scope="col">置信度</th></tr></thead>
              <tbody>{visibleRegions.map(({ region, index, needsReview, filtered, error, reviewMessage }) => {
                const expanded = openRegionDetails.has(index);
                const active = activeRegion === index || selectedRegions.has(index);
                const detailId = `${imageListId}-region-${index}`;
                const confidence = region.confidence === null ? "unknown" : region.confidence >= 95 ? "high" : region.confidence >= 90 ? "medium" : "low";
                const checked = region.selected && (region.confidence !== null && region.confidence >= confidenceThreshold ||
                  !!region.manualSelected || region.confidence === null && !!region.ocrConfirmed);
                return <Fragment key={index}>
                  <tr data-region-index={index} data-error={!!error} className={active ? "is-active" : undefined}
                    tabIndex={tabRegion === index ? 0 : -1}
                    onFocus={() => setActiveRegion(index)}
                    onClick={event => {
                      if ((event.target as Element).closest("input, button")) return;
                      event.currentTarget.focus({ preventScroll: true });
                      toggleRegion(index);
                    }}>
                    <td><div className="unity-image-region-row-control">
                      <button type="button" className="unity-image-region-toggle" aria-label={`${expanded ? "收起" : "展开"}区域 ${index + 1}`}
                        aria-expanded={expanded} aria-controls={expanded ? detailId : undefined} onClick={() => toggleRegion(index)}>
                        <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3 4.5 3 3 3-3" /></svg>
                        {index + 1}
                      </button>
                      <input type="checkbox" aria-label={`区域 ${index + 1} 参与翻译`} checked={checked} disabled={disabled || !!archiveBusy}
                        onChange={event => edit(index, { selected: event.target.checked, manualSelected: event.target.checked })} />
                    </div></td>
                    <td><span className="unity-image-region-cell" title={region.text}><SearchHighlight text={region.text || "—"} query={deferredSearch} /></span></td>
                    <td><div className="unity-image-region-translation">
                      <span className="unity-image-region-cell" title={region.translation}><SearchHighlight text={region.translation || "—"} query={deferredSearch} /></span>
                      {error && <span className="unity-image-region-error-tag">错误</span>}
                    </div></td>
                    <td className="unity-image-region-confidence" data-confidence={confidence}>{region.confidence === null ? "未评分" : (Math.floor(region.confidence * 10) / 10).toFixed(1) + "%"}</td>
                  </tr>
                  {expanded && <tr className="unity-image-region-expanded" data-error={!!error}><td colSpan={4}>
                    <div id={detailId} className="unity-image-region-editor">
                      <label>原文<SearchTextarea query={deferredSearch} value={region.text} rows={2} readOnly={disabled || !!archiveBusy}
                        onChange={event => edit(index, { text: event.target.value, translation: "" })} /></label>
                      <label>译文<SearchTextarea query={deferredSearch} value={region.translation} rows={2} readOnly={disabled || !!archiveBusy}
                        onChange={event => edit(index, { translation: event.target.value })} /></label>
                      {automaticRedraw && <label>重绘工作流<select value={region.redrawWorkflow ?? "auto"} disabled={disabled || !!archiveBusy}
                        aria-label={`区域 ${index + 1} 重绘工作流`} onChange={event => {
                          const value = event.target.value;
                          const redrawWorkflow = isRedrawProfile(value) ? value : undefined;
                          onChange({ ...image, regions: image.regions.map((item, row) => row === index ? { ...item, redrawWorkflow } : item) });
                        }}>
                        <option value="auto">自动</option>
                        {Object.entries(automaticRedrawProfiles).map(([id, profile]) => <option key={id} value={id}>
                          {profile.label} · {profile.steps} 步{"resolution" in profile ? ` / ${profile.resolution}²` : ""}
                        </option>)}
                      </select></label>}
                      <div className="unity-image-coordinates" role="group" aria-label={`区域 ${index + 1} 的位置`}>
                        {(["x0", "y0", "x1", "y1"] as const).map(key => <label key={key}>{({ x0: "左", y0: "上", x1: "右", y1: "下" })[key]}
                          <input aria-label={`区域 ${index + 1} ${({ x0: "左边界", y0: "上边界", x1: "右边界", y1: "下边界" })[key]}`}
                            type="number" step={1} min={0} max={key.startsWith("x") ? image.width : image.height} value={Math.round(region[key])}
                            disabled={disabled || !!archiveBusy} onChange={event => edit(index, { [key]: Number(event.target.value) })} />
                        </label>)}
                      </div>
                      {onTranslate && <button type="button" className="unity-btn" disabled={testing || disabled || !!archiveBusy || !currentImageForTranslation || !checked || !region.text.trim()}
                        onClick={() => onTranslate(image,index)}>{filtered ? "确认原文并仅翻译此区域" : "仅翻译此区域"}</button>}
                      {needsReview && <p className="unity-image-region-notes">
                        {[reviewMessage, filtered && "语言筛除，待核对原图", region.reviewReason && `待复核：${region.reviewReason}`, region.confidence !== null && region.confidence < confidenceThreshold && "低于阈值"].filter(Boolean).join(" · ")}
                      </p>}
                      {error && <p className="unity-offline-error">{error}</p>}
                    </div>
                  </td></tr>}
                </Fragment>;
              })}
              {!visibleRegions.length && <tr><td colSpan={4} className="unity-image-region-empty">{regionFilter === "error" ? "没有错误区域" : regionFilter === "review" ? "没有待复核区域" : "尚无识别区域"}</td></tr>}</tbody>
            </table>
          </div>
        </div>
      </div>}
    </GameImageSplit>}</>}
    {failurePanelTarget && errorIndex.count > 0 && createPortal(<div className="unity-step-batch">
      <GameFailurePanel key={project?.folder} count={errorIndex.count} initiallyExpanded>
        {errorIndex.sections.map(({ title, rows }) => <ImageErrorGroup key={title} title={title} issues={rows} names={errorIndex.names}
          flat={errorIndex.sections.length === 1} selected={selectedFailure} onSelect={locateFailure} onMenu={(event, id) => openRowMenu(event, id, undefined, true)} />)}
      </GameFailurePanel>
    </div>, failurePanelTarget)}

    {regionMenu&&createPortal(<ContextMenu className="unity-gallery-menu" aria-label="当前图片区域操作" style={{left:regionMenu.x,top:regionMenu.y}}><button type="button" role="menuitem" disabled={disabled||!image?.regions.length} onClick={()=>checkAllRegions(true)}>全部勾选</button><button type="button" role="menuitem" disabled={disabled||!image?.regions.length} onClick={()=>checkAllRegions(false)}>全部取消勾选</button></ContextMenu>,document.body)}
    {fileDrop.overlay}
    {pendingFilter&&<GameDialog title="图片修改尚未保存" description="保存修改后继续，或放弃尚未保存的图片修改。" onCancel={cancelPending} disabled={resolvingFilter}><button type="button" className="game-confirm-cancel" autoFocus disabled={resolvingFilter} onClick={cancelPending}>返回</button><button type="button" className="game-confirm-accept" disabled={resolvingFilter} onClick={()=>void resolveFilter("discard")}>放弃修改</button><button type="button" className="game-confirm-primary" disabled={resolvingFilter} onClick={()=>void resolveFilter("save")}>保存后继续</button></GameDialog>}
    {groupMenu && createPortal(<ImageListGroupMenu menu={groupMenu} selected={groups[groupMenu.group].items.filter(imageWorkChecked)}
      disabled={disabled || !!archiveBusy || testing} onClose={() => setListMenu(null)}
      onView={() => { setListMenu(null); requestFilter(() => { setGalleryScope(groupMenu.group); setGalleryVisited(true); setGallery(true); setReturnToGallery(false); }); }}
      onMove={moved => { changeImages(moved); setListMenu(null); }} onRedraw={items => queueRedraw(items, true)} />, document.body)}
    {imageMenu && createPortal(<ContextMenu className="unity-gallery-menu" aria-label="图片操作" style={{ left: imageMenu.x, top: imageMenu.y }}>
      {project && imageMenuImage && <ImageFileMenuItems name={imageMenuImage.name} read={() => readOriginalForCopy(project, imageMenuImage, reader)} onSelect={() => setListMenu(null)} />}
      {imageMenu.origin && <button type="button" role="menuitem" onClick={() => {
        const group = imageMenu.origin!;
        setListMenu(null);
        setCollapsed(previous => ({ ...previous, [group]: false }));
        const summary = listRef.current?.querySelector<HTMLElement>(`details[data-image-group="${group}"] > summary`);
        summary?.focus({ preventScroll: true });
        summary?.scrollIntoView({ block: "nearest" });
      }}>跳到原分组</button>}
      {imageMenu.locate && <button type="button" role="menuitem" onClick={() => {
        setListMenu(null);
        setListTarget(imageMenu.id);
      }}>跳到当前分组</button>}
      <ImageRedrawQueueAction images={images.filter(item => item.id === imageMenu.id)} disabled={disabled || !!archiveBusy} onChange={queueRedraw} />
      {imageMenu.file && <button type="button" role="menuitem" onClick={() => void openImageFolder(imageMenu.file!)}>在文件夹中打开</button>}
    </ContextMenu>, document.body)}
    {previewMenu && <ContextMenu className="unity-gallery-menu" aria-label="预览图片操作" style={{ left: previewMenu.x, top: previewMenu.y }}><ImageFileMenuItems name={images.find(image => image.id === previewMenu.id)?.name} disabled={!previewMenu.src} read={async () => { const response = await fetch(previewMenu.src); if (!response.ok) throw new Error("读取图片失败"); return response.blob(); }} onSelect={() => setPreviewMenu(null)} /><button role="menuitem" onClick={() => openViewer(previewMenu.id, previewMenu.translated, false)}>{previewMenu.translated ? "查看译图" : "查看原图"}</button></ContextMenu>}
    {active && project && viewer && viewerImage && <TranslationImageViewer key={viewer.id + String(viewer.translated)} project={project} image={viewerImage} translated={viewer.translated} threshold={confidenceThreshold}
      onPrevious={previousViewerId ? showResult => navigateViewer(previousViewerId, showResult) : undefined}
      onNext={nextViewerId ? showResult => navigateViewer(nextViewerId, showResult) : undefined}
      onClose={closeViewer} onDetails={viewer.allowDetails ? () => showDetails(viewer.id) : undefined} />}
  </section>;
}
