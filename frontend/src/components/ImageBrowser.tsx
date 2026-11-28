import { useEffect, useState, type ComponentPropsWithRef, type KeyboardEventHandler, type PointerEventHandler, type ReactNode } from "react";
import { useImageContextMenu, type ListImageReader } from "./ImageContextMenu";
import { useImageOriginalPreview } from "./ImageOriginalPreview";
import "./imageBrowser.css";

const previewPane = "[data-game-image-preview-pane]";
const controls = "button, a, input, textarea, select, [contenteditable]";

export type ImageListLayout = "list" | "thumbnails";
export function useImageListLayout(storageKey: string) {
  const [layout, setLayout] = useState<ImageListLayout>(() => {
    try { return localStorage.getItem(storageKey) === "thumbnails" ? "thumbnails" : "list"; } catch { return "list"; }
  });
  useEffect(() => { try { localStorage.setItem(storageKey, layout); } catch { /* Keep the view usable without persistent storage. */ } }, [layout, storageKey]);
  return [layout, setLayout] as const;
}

export function ImageListViewToggle({ value, onChange, disabled = false, className }: {
  value: ImageListLayout; onChange: (value: ImageListLayout) => void; disabled?: boolean; className?: string;
}) {
  return <div className={["image-browser-view-toggle", className].filter(Boolean).join(" ")} role="group" aria-label="图片列表展示方式"
    onKeyDown={event => event.stopPropagation()}>
    {([['list','列表'],['thumbnails','缩略图']] as const).map(([layout,label]) => <button key={layout} type="button" className="image-browser-view-option"
      aria-pressed={value === layout} disabled={disabled} onClick={() => onChange(layout)}>
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={layout === "list" ? "M8 5h12M8 12h12M8 19h12M3 5h.01M3 12h.01M3 19h.01" : "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"} />
      </svg><span>{label}</span>
    </button>)}
  </div>;
}

/** Route browsing keys only after the preview's editor has had a chance to consume them. */
export function routeImageBrowserKey(event: Parameters<KeyboardEventHandler<HTMLDivElement>>[0], navigate?: KeyboardEventHandler<HTMLDivElement>) {
  if (!navigate || event.defaultPrevented || event.nativeEvent.isComposing ||
      !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "PageUp", "PageDown"].includes(event.key)) return;
  const target = event.target as Element;
  if (!event.currentTarget.contains(target) || !target.closest(previewPane) ||
      target.closest(controls) || target.closest("[data-image-preview-dragging]")) return;
  navigate(event);
}

export function ImageBrowser({ list, listProps, divider, children, onListKeyDown, onPreviewKeyDown, getListImage, ...props }:
  ComponentPropsWithRef<"div"> & {
    list: ReactNode;
    listProps?: ComponentPropsWithRef<"div">;
    divider?: ReactNode;
    onListKeyDown?: KeyboardEventHandler<HTMLDivElement>;
    onPreviewKeyDown?: KeyboardEventHandler<HTMLDivElement>;
    /** Read the full image for the clicked row, independently of its thumbnail/selection. */
    getListImage?: ListImageReader;
  }) {
  const context = useImageContextMenu();
  const original = useImageOriginalPreview();
  return <div {...props} className={["image-browser", props.className].filter(Boolean).join(" ")} onKeyDown={event => {
    props.onKeyDown?.(event);
    if (list != null) routeImageBrowserKey(event, onPreviewKeyDown ?? onListKeyDown);
  }}>
    {list != null && <>
      <div {...listProps} className={["image-browser-list", listProps?.className].filter(Boolean).join(" ")}
        onContextMenu={event => {
          listProps?.onContextMenu?.(event);
          if (event.defaultPrevented) return;
          const read = getListImage?.(event.target as Element);
          if (read) context.open(event, read, (event.target as Element).closest<HTMLElement>("[data-image-name]")?.dataset.imageName);
        }}
        onDoubleClick={event => {
          listProps?.onDoubleClick?.(event);
          if (event.defaultPrevented || event.isPropagationStopped()) return;
          const read = getListImage?.(event.target as Element);
          if (read) { event.stopPropagation(); void original.open(read, (event.target as Element).closest<HTMLElement>("[data-image-name]")?.dataset.imageName); }
        }}
        onKeyDown={event => { listProps?.onKeyDown?.(event); if (!event.defaultPrevented) onListKeyDown?.(event); }}>
        {list}
      </div>
      {divider}
    </>}
    {children}
    {context.element}
    {original.element}
  </div>;
}

export const focusImagePreview: PointerEventHandler<HTMLElement> = event => {
  const target = event.target as Element;
  if (event.button === 0 && target.closest(previewPane) === event.currentTarget && !target.closest(controls)) {
    event.currentTarget.focus({ preventScroll: true });
  }
};

export function ImagePreviewFrame({ caption, fallback, children, keyboardPane, ...props }: ComponentPropsWithRef<"figure"> & {
  caption?: ReactNode; fallback?: ReactNode; keyboardPane?: boolean;
}) {
  return <figure {...props} tabIndex={keyboardPane ? 0 : props.tabIndex}
    data-game-image-preview-pane={keyboardPane ? "" : undefined}
    data-image-context-menu={props.onContextMenu ? "custom" : undefined}
    data-image-original-viewer={props.onDoubleClick ? "custom" : undefined}
    onPointerDown={keyboardPane ? event => { focusImagePreview(event); props.onPointerDown?.(event); } : props.onPointerDown}>
    {caption && <figcaption>{caption}</figcaption>}
    {children ? <div className="unity-image-preview-surface">{children}</div> : fallback}
  </figure>;
}
