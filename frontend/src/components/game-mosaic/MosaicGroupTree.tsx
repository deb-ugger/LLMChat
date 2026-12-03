import { ImageListToolbar, ImageListSearch } from "../ImageListToolbar";
import { ContextMenu } from "../ContextMenu";
import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject, type SetStateAction } from "react";
import { createPortal } from "react-dom";
import { mosaicProcessingError, mosaicStatusLabels, type MosaicStatus } from "../../gameMosaicStatus";
import type { UnityImage } from "../../unityOffline";
import { GameImageFilter, GameImageFilterOptions, GameImageGroupTitle, GameImageListName, GameImageListPagination, GameImageSplit, type GameImageFilters } from "../GameImageBrowserLayout";
import { MosaicImageBadges } from "./MosaicImageBadges";
import { CopyImageMenuItem } from "../ImageContextMenu";
import { MosaicOriginalSelectionTarget } from "./MosaicOriginalGallery";
import type { MosaicGroupMenu, RefineMovement, Result } from "./mosaicWorkbenchTypes";

export const mosaicGroupPageSize = 40;
export type MosaicListView = "status" | "picture" | "browse";
export type MosaicListGroup = { items: UnityImage[]; label: string; status?: MosaicStatus; pictureGroup?: string };
const viewLabels = { status: "状态分组", picture: "图片分组", browse: "浏览" } as const;
export const mosaicGroupCollapsed = (collapsed: Partial<Record<string, boolean>>, key: string) =>
  collapsed[key] ?? key.startsWith("picture:");

type Props = {
  listId: string;
  readImage: (image: UnityImage) => Promise<Blob>;
  toolbarActions?: ReactNode;
  filterMenu: RefObject<HTMLDivElement | null>;
  filters: { query: string; needle: string; scope: string; imageFilters: GameImageFilters; failuresOnly: boolean };
  onImageFiltersChange: (filters: GameImageFilters) => void;
  onQueryChange: (query: string) => void;
  onToggleFailureFilter: () => void;
  counts: { visible: number; checked: number; saved: number; failed: number };
  active?: UnityImage;
  groups: ReadonlyMap<string, MosaicListGroup>;
  ordered: readonly { id: string; image: UnityImage }[];
  refineChanges: ReadonlyMap<MosaicStatus, { added: number; removed: number }>;
  groupPages: Partial<Record<string, number>>;
  setGroupPages: Dispatch<SetStateAction<Partial<Record<string, number>>>>;
  collapsed: Partial<Record<string, boolean>>;
  setCollapsed: Dispatch<SetStateAction<Partial<Record<string, boolean>>>>;
  listView: MosaicListView;
  setListView: (view: MosaicListView) => void;
  originalGallery: ReactNode;
  onBrowsePreviewKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  actionsDisabled: boolean;
  getRow: (image: UnityImage) => Result;
  isAdopted: (image: UnityImage) => boolean;
  draftChanges: (image: UnityImage) => { checked: boolean; mask: boolean };
  imageStatus: (image: UnityImage) => MosaicStatus;
  refineMovementFor: (row: Result) => RefineMovement | undefined;
  isRefineRetrying: (image: UnityImage) => boolean;
  selectPreview: (id: string) => void;
  setMosaicChecked: (images: readonly UnityImage[], checked: boolean) => void;
  groupMenu: MosaicGroupMenu | null;
  openGroupMenu: (event: ReactMouseEvent<HTMLElement>, key: string | undefined) => void;
  closeGroupMenu: () => void;
  deleteGroup: (key: string) => Promise<void>;
  children: ReactNode;
};

export function MosaicGroupTree({ listId, readImage, toolbarActions, filterMenu, filters, onImageFiltersChange, onQueryChange,
  onToggleFailureFilter, counts, active, groups, ordered, refineChanges, groupPages, setGroupPages, collapsed, setCollapsed,
  listView, setListView, originalGallery, onBrowsePreviewKeyDown, actionsDisabled, getRow, isAdopted, draftChanges, imageStatus, refineMovementFor,
  isRefineRetrying, selectPreview, setMosaicChecked, groupMenu, openGroupMenu, closeGroupMenu, deleteGroup, children }: Props) {
  const { query, needle, scope, imageFilters, failuresOnly } = filters;
  const browseOriginals = listView === "browse";
  const listRef = useRef<HTMLUListElement>(null);
  const [keyboardTarget, setKeyboardTarget] = useState<string>();
  const [selectionTarget, setSelectionTarget] = useState<HTMLDivElement | null>(null);
  const groupMenuRef = useRef<HTMLDivElement>(null);
  const [menuImage, setMenuImage] = useState<UnityImage>();

  useLayoutEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [needle, scope, imageFilters, listView]);
  useLayoutEffect(() => {
    if (!keyboardTarget) return;
    const button = listRef.current?.querySelector<HTMLButtonElement>(
      `button[data-mosaic-row="${CSS.escape(keyboardTarget)}"]`);
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: "nearest" });
    setKeyboardTarget(undefined);
  }, [keyboardTarget, groupPages, collapsed]);
  useEffect(() => {
    if (!groupMenu) return;
    const focused = document.activeElement;
    groupMenuRef.current?.querySelector("button")?.focus({ preventScroll: true });
    const close = closeGroupMenu;
    const outside = (event: Event) => {
      if (!groupMenuRef.current?.contains(event.target as Node)) close();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      close();
      if (focused instanceof HTMLElement && focused.isConnected) focused.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", key);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", key);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [groupMenu, closeGroupMenu]);

  function navigateList(event: ReactKeyboardEvent<HTMLDivElement>) {
    const paging = event.key === "PageUp" || event.key === "PageDown";
    const navKey = event.key === "PageUp" ? "ArrowLeft" : event.key === "PageDown" ? "ArrowRight" : event.key;
    if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(navKey)) return;
    const element = event.target as HTMLElement;
    if (element.closest("input:not([type=checkbox]), select, textarea, [contenteditable]")) return;
    const summary = element.closest<HTMLElement>("summary[data-mosaic-group]");
    if (summary && !paging) {
      const key = summary.dataset.mosaicGroup!;
      event.preventDefault();
      if (event.key === "ArrowLeft" || event.key === "ArrowRight")
        setCollapsed(previous => ({ ...previous, [key]: event.key === "ArrowLeft" }));
      else {
        const headings = [...listRef.current!.querySelectorAll<HTMLElement>("summary[data-mosaic-group]")];
        headings[Math.max(0, Math.min(headings.length - 1, headings.indexOf(summary) + (event.key === "ArrowUp" ? -1 : 1)))]?.focus();
      }
      return;
    }
    if (!ordered.length) return;
    event.preventDefault();
    const summaryGroup = summary?.dataset.mosaicGroup;
    const focused = summaryGroup
      ? groups.get(summaryGroup)?.items[(groupPages[summaryGroup] || 0) * mosaicGroupPageSize]?.id
      : element.closest<HTMLElement>("[data-mosaic-item]")?.dataset.mosaicItem;
    const index = ordered.findIndex(item => item.image.id === (focused || active?.id));
    let next = Math.max(0, index);
    if (index >= 0 && (navKey === "ArrowUp" || navKey === "ArrowDown")) {
      next = Math.max(0, Math.min(ordered.length - 1, index + (navKey === "ArrowUp" ? -1 : 1)));
    } else if (index >= 0) {
      const key = ordered[index].id;
      const images = groups.get(key)!.items;
      const local = images.findIndex(image => image.id === ordered[index].image.id);
      const page = Math.min(groupPages[key] || 0, Math.ceil(images.length / mosaicGroupPageSize) - 1);
      const destination = page + (navKey === "ArrowLeft" ? -1 : 1);
      if (destination < 0 || destination * mosaicGroupPageSize >= images.length) return;
      const image = images[Math.min(images.length - 1, destination * mosaicGroupPageSize + local % mosaicGroupPageSize)];
      next = ordered.findIndex(item => item.image.id === image.id);
    }
    const { id: key, image } = ordered[next];
    const id = image.id;
    const local = groups.get(key)!.items.findIndex(item => item.id === id);
    setGroupPages(previous => ({ ...previous, [key]: Math.floor(local / mosaicGroupPageSize) }));
    if (paging) setCollapsed(previous => ({ ...previous, [key]: false }));
    selectPreview(id);
    setKeyboardTarget(id);
  }

  const statistics = `${counts.visible.toLocaleString("zh-CN")} 张图片 · 已勾选 ${counts.checked.toLocaleString("zh-CN")} · 已采用去码图 ${counts.saved.toLocaleString("zh-CN")}`;
  return <>
    <div className="game-mosaic-list-toolbar">
      <ImageListToolbar className="game-mosaic-list-header">
        <GameImageFilter menuRef={filterMenu}>
          <GameImageFilterOptions filters={imageFilters} onChange={onImageFiltersChange} doneHint="已重绘、手动重绘、已采用去码图或已纳入补丁的图片" />
        </GameImageFilter>
        <span className="game-mosaic-list-statistics" data-tooltip={statistics}>{statistics}</span>
        {(counts.failed > 0 || failuresOnly) && <button type="button" className="unity-btn game-mosaic-failed-filter"
          aria-pressed={failuresOnly} onClick={onToggleFailureFilter}>处理失败 · {counts.failed} 张</button>}
        <ImageListSearch aria-label="搜索去码图片" data-tooltip="搜索文件名和路径" placeholder="搜索" value={query}
          onSearch={onQueryChange} />
        <div className="game-mosaic-list-views" role="group" aria-label="左侧图片列表视图">
          {(Object.keys(viewLabels) as MosaicListView[]).map(view => <button key={view} type="button"
            aria-pressed={listView === view} onClick={() => setListView(view)}
            data-tooltip={view === "browse" ? "浏览原图缩略图；Ctrl 或 Command 点击多选" :
              view === "picture" ? "查看重绘时使用的图片组" : undefined}>{viewLabels[view]}</button>)}
        </div>
      </ImageListToolbar>
      {toolbarActions}
      <div className="game-mosaic-selection-slot" ref={setSelectionTarget} />
    </div>
    <GameImageSplit listId={listId} listLabel="去码图片列表" listClassName="game-mosaic-list" widthKey="game-mosaic-image-list-width" onListKeyDown={browseOriginals ? undefined : navigateList}
      getListImage={target => {
        const id = target.closest<HTMLElement>("[data-mosaic-item]")?.dataset.mosaicItem;
        const image = ordered.find(item => item.image.id === id)?.image;
        return image ? () => readImage(image) : undefined;
      }}
      onPreviewKeyDown={browseOriginals ? onBrowsePreviewKeyDown : navigateList}
      list={browseOriginals ? <MosaicOriginalSelectionTarget.Provider value={selectionTarget}>{originalGallery}</MosaicOriginalSelectionTarget.Provider>
        : <ul className="game-image-list-groups" ref={listRef}>{[...groups].map(([id, { items, label, status, pictureGroup }]) => {
          if (!items.length) return null;
          const pages = Math.ceil(items.length / mosaicGroupPageSize);
          const page = Math.min(groupPages[id] || 0, pages - 1);
          const checked = items.filter(image => getRow(image).checked).length;
          const closed = mosaicGroupCollapsed(collapsed, id);
          const delta = status && refineChanges.get(status);
          return <li key={id} className={`game-mosaic-status-group${status === "failed" ? " has-error" : ""}${status === "redrawn" || status === "manualRedrawn" ? " is-redrawn" : ""}`}>
            <details className="unity-image-result-group" open={!closed} onToggle={event => {
              const next = !event.currentTarget.open;
              setCollapsed(previous => mosaicGroupCollapsed(previous, id) === next ? previous : { ...previous, [id]: next });
            }}>
              <summary tabIndex={0} data-mosaic-group={id} onContextMenu={event => { setMenuImage(undefined); openGroupMenu(event, pictureGroup); }}>
                <GameImageGroupTitle label={label} count={items.length} />
                {delta && (delta.added > 0 || delta.removed > 0) && <span className="unity-image-change-counts">
                  {delta.added > 0 && <span className="is-added" title="复筛移入">+{delta.added}</span>}
                  {delta.removed > 0 && <span className="is-removed" title="复筛移出">−{delta.removed}</span>}
                </span>}
                <input type="checkbox" className="unity-image-group-check" aria-label={"全选：" + label}
                  disabled={actionsDisabled || !items.length} checked={!!items.length && checked === items.length}
                  ref={node => { if (node) node.indeterminate = checked > 0 && checked < items.length; }}
                  onClick={event => event.stopPropagation()} onChange={event => setMosaicChecked(items, event.target.checked)} />
              </summary>
            {!closed && <ul className="game-image-list-children">{items.slice(page*mosaicGroupPageSize,(page+1)*mosaicGroupPageSize).map(image => {
                const row = getRow(image);
                const edited = draftChanges(image);
                const state = imageStatus(image);
                const status = state === "confirmed" ? "" : mosaicStatusLabels[state] + (state === "candidate" || state === "refinedCandidate" ? ` · ${row.boxes.length} 区域` : "");
                const movement = refineMovementFor(row);
                const change = movement && movement.from !== movement.to
                  ? "复筛 " + mosaicStatusLabels[movement.from] + " → " + mosaicStatusLabels[movement.to] : "";
                const failure = state === "manualRedrawn" ? undefined : mosaicProcessingError(row);
                const retrying = !!row.refineError && isRefineRetrying(image);
                const details = retrying ? ["重试中 · 上次" + failure] : row.manualStatus ? [status, failure]
                  : failure ? [failure] : [status, change];
                const detail = details.filter(Boolean).join(" · ");
                const divider = failure?.indexOf(" · ") ?? -1;
                const phase = failure && divider >= 0 ? failure.slice(0, divider) : undefined;
                const rowDetail = phase && failure ? [row.manualStatus && state !== "failed" ? status : "",
                  (retrying ? "上次：" : "") + failure.slice(divider + 3)].filter(Boolean).join(" · ") : detail;
                const tooltip = [image.file, `${image.width} × ${image.height}`, detail].filter(Boolean).join("\n");
                const adopted = isAdopted(image), reference = !!(row.saved && row.reference);
                return <li key={image.id} data-mosaic-item={image.id} className={`unity-image-item${image.id === active?.id ? " is-selected" : ""}${state === "failed" ? " has-error" : ""}${phase ? " game-mosaic-failure-row" : ""}${edited.checked ? " is-mosaic-check-draft" : ""}`}>
                  <input type="checkbox" aria-label={"勾选去码 " + image.name} checked={row.checked} disabled={actionsDisabled}
                    onChange={event => setMosaicChecked([image], event.target.checked)} />
                  <button type="button" data-mosaic-row={image.id} aria-current={image.id === active?.id || undefined} data-tooltip={tooltip}
                    onClick={() => selectPreview(image.id)}
                    onContextMenu={event => { setMenuImage(image); openGroupMenu(event, row.group); }}>
                    {phase ? <span className="game-mosaic-image-heading">
                      <GameImageListName name={image.name} query={needle} />
                      <small className="game-mosaic-failure-phase">{retrying ? "复筛重试中" : phase}</small>
                    </span> : <GameImageListName name={image.name} query={needle} />}
                    {(rowDetail || adopted || reference) && <small className={`game-image-list-note game-mosaic-image-meta${state === "redrawn" || state === "manualRedrawn" ? " is-redrawn" : ""}`}>
                      {rowDetail && <span className="game-mosaic-meta-text">{rowDetail}</span>}
                      <MosaicImageBadges adopted={adopted} reference={reference} />
                    </small>}
                    {edited.mask && <span className="game-mosaic-mask-draft">蒙版变动</span>}
                  </button>
                </li>;
            })}</ul>}
            {!closed && <GameImageListPagination label={label+"列表分页"} page={page} pages={pages} onPage={page => setGroupPages(previous => ({...previous,[id]:page}))}/>}
            </details></li>;
        })}</ul>}>
      {children}
    </GameImageSplit>
    {groupMenu && createPortal(<ContextMenu ref={groupMenuRef} className="unity-gallery-menu" aria-label="独立组操作"
      style={{ left: groupMenu.x, top: groupMenu.y }}>
      {menuImage && getRow(menuImage).group === groupMenu.group && <CopyImageMenuItem read={() => readImage(menuImage)}
        onSelect={() => { closeGroupMenu(); setKeyboardTarget(menuImage.id); }} />}
      <button type="button" role="menuitem" onClick={() => void deleteGroup(groupMenu.group)}>删除独立组</button>
    </ContextMenu>, document.body)}
  </>;
}
