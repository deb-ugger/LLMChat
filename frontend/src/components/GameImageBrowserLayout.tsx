import { getLayoutRect, getLayoutViewport } from "../viewportLayout";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEventHandler, type ReactNode, type Ref, type RefObject } from "react";
import { createPortal } from "react-dom";
import { usePersistedWidth } from "../hooks/usePersistedWidth";
import { ImageBrowser } from "./ImageBrowser";
import type { ListImageReader } from "./ImageContextMenu";
export { ImagePreviewFrame as GameImagePreviewFrame, focusImagePreview as focusGameImagePreview } from "./ImageBrowser";
import { ImageListFilterButton, ImageListPagination } from "./ImageListToolbar";
import { SearchHighlight } from "./SearchHighlight";
import "./gameImageList.css";

export function GameImageGroupTitle({ label, count }: { label: string; count: number }) {
  return <span className="game-image-list-title">{label}{" "}
    <span className="game-image-list-count">{count}</span>
  </span>;
}

export function GameImageListName({ name, query = "" }: { name: string; query?: string }) {
  return <span className="game-image-list-name"><SearchHighlight text={name} query={query} /></span>;
}

export function GameImageSplit({ listId, listRef, listLabel, listClassName, widthKey, onListKeyDown, onPreviewKeyDown, getListImage, list, children }: {
  listId: string;
  listRef?: Ref<HTMLDivElement>;
  listLabel: string;
  listClassName?: string;
  widthKey: string;
  onListKeyDown?: KeyboardEventHandler<HTMLDivElement>;
  onPreviewKeyDown?: KeyboardEventHandler<HTMLDivElement>;
  getListImage?: ListImageReader;
  list: ReactNode;
  children: ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  const [bodyWidth, setBodyWidth] = useState(0);
  const maxWidth = bodyWidth > 0 ? Math.min(520, Math.floor(bodyWidth * .5)) : 520;
  const minWidth = Math.min(136, maxWidth);
  const listWidth = usePersistedWidth(widthKey, 180, minWidth, maxWidth, "guide");
  useLayoutEffect(() => {
    const element = body.current!;
    const update = () => { if (element.clientWidth > 0) setBodyWidth(element.clientWidth); };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return <ImageBrowser ref={body} className="unity-image-body"
    list={list} onListKeyDown={onListKeyDown} onPreviewKeyDown={onPreviewKeyDown} getListImage={getListImage}
    listProps={{ id: listId, ref: listRef, className: ["unity-image-list", listClassName].filter(Boolean).join(" "),
      style: { width: listWidth.width }, "aria-label": listLabel, tabIndex: onListKeyDown ? 0 : undefined }}
    divider={<button type="button" role="separator" aria-orientation="vertical" aria-controls={listId} aria-label="调整图片列表宽度"
      aria-valuemin={minWidth} aria-valuemax={maxWidth} aria-valuenow={Math.round(listWidth.width)}
      className="unity-image-list-divider" data-tooltip="拖动调整图片列表宽度"
      onMouseDown={event => listWidth.beginResize(event, "grow-right")} onKeyDown={event => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault(); listWidth.setWidth(listWidth.width + (event.key === "ArrowRight" ? 16 : -16));
        }
      }} />}>
    {children}
  </ImageBrowser>;
}

export function GameImageListPagination({ label, page, pages, onPage }: {
  label: string; page: number; pages: number; onPage: (page: number) => void;
}) {
  return <ImageListPagination label={label} page={page} pages={pages} onPage={onPage} className="unity-image-list-pages" />;
}

export function GameImageFilter({ menuRef, children }: { menuRef: RefObject<HTMLDivElement | null>; children: ReactNode }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return <>
    <ImageListFilterButton className="unity-image-filter-trigger" aria-controls={id} aria-expanded={open}
      aria-haspopup="dialog" onClick={event => {
        const menu = menuRef.current!;
        if (menu.matches(":popover-open")) { menu.hidePopover(); return; }
        const viewport = getLayoutViewport();
        const rect = getLayoutRect(event.currentTarget.getBoundingClientRect(), viewport.scale);
        menu.showPopover();
        menu.style.left = `${Math.max(8, Math.min(rect.left, viewport.width - menu.offsetWidth - 8))}px`;
        menu.style.top = `${Math.max(8, Math.min(rect.bottom + 6, viewport.height - menu.offsetHeight - 8))}px`;
      }} />
    {createPortal(<div ref={menuRef} id={id} popover="auto" role="dialog" aria-label="图片筛选" className="unity-image-filter-menu"
      onToggle={event => setOpen(event.currentTarget.matches(":popover-open"))}>
      {children}
    </div>, document.body)}
  </>;
}

export type GameImageFilterPhase = "pending" | "failed" | "done";
export type GameImageFilters = Record<"checked" | "unchecked" | GameImageFilterPhase, boolean>;
export const allGameImageFilters: GameImageFilters = { checked: true, unchecked: true, pending: true, failed: true, done: true };
const noGameImageFilters: GameImageFilters = { checked: false, unchecked: false, pending: false, failed: false, done: false };
const gameImageFilterChoices = [
  ["checked", "已勾选"], ["unchecked", "未勾选"], ["pending", "未完成"], ["failed", "失败"], ["done", "已完成"],
] as const;

export function gameImageFilterMatch(filters: GameImageFilters, checked: boolean, phase: GameImageFilterPhase) {
  return filters[checked ? "checked" : "unchecked"] && filters[phase];
}

export function GameImageFilterOptions({ filters, onChange, doneHint }: {
  filters: GameImageFilters; onChange: (filters: GameImageFilters) => void; doneHint?: string;
}) {
  return <>
    <div className="unity-image-filter-presets">
      <button type="button" data-tooltip="显示全部图片" onClick={() => onChange(allGameImageFilters)}>全部选取</button>
      <button type="button" data-tooltip="关闭全部筛选选项" onClick={() => onChange(noGameImageFilters)}>取消全部选取</button>
    </div>
    {gameImageFilterChoices.map(([key, label]) => <label key={key} data-tooltip={key === "done" ? doneHint : undefined}>
      <input type="checkbox" checked={filters[key]}
        onChange={event => onChange({ ...filters, [key]: event.currentTarget.checked })} />{label}
    </label>)}
  </>;
}
