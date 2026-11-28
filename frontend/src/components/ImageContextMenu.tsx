import { useCallback, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { copyImage } from "../clipboard";
import { saveImageDownload } from "../imageDownloads";
import { getFixedMenuPoint } from "../viewportLayout";
import { showAppNotice } from "./AppNotice";
import "./imageBrowser.css";

export type ImageReader = () => Promise<Blob>;
export type ListImageReader = (target: Element) => ImageReader | undefined;

export async function readImageElement(element: HTMLImageElement | SVGImageElement | HTMLCanvasElement): Promise<Blob> {
  if (element instanceof HTMLCanvasElement) return new Promise((resolve, reject) => {
    element.toBlob(blob => blob ? resolve(blob) : reject(new Error("无法读取图片像素")), "image/png");
  });
  const url = element instanceof HTMLImageElement ? element.currentSrc || element.src : element.getAttribute("href");
  if (!url) throw new Error("当前图片尚未加载");
  const response = await fetch(url);
  if (!response.ok) throw new Error("读取图片失败：" + response.status);
  return response.blob();
}

export function CopyImageMenuItem({ read, onSelect, disabled = false }: { read: ImageReader; onSelect?: () => void; disabled?: boolean }) {
  return <button type="button" role="menuitem" disabled={disabled} onClick={() => {
    onSelect?.();
    void read().then(copyImage).then(() => showAppNotice("已复制图片", "success"))
      .catch(error => showAppNotice("复制图片失败：" + String(error), "error"));
  }}>复制图片</button>;
}

export function SaveImageMenuItem({ read, name, onSelect, disabled = false }: { read: ImageReader; name?: string; onSelect?: () => void; disabled?: boolean }) {
  return <button type="button" role="menuitem" disabled={disabled} onClick={() => {
    onSelect?.();
    void saveImageDownload(read, name).catch(error => showAppNotice("图片另存为失败：" + String(error), "error"));
  }}>图片另存为</button>;
}

export function ImageFileMenuItems(props: { read: ImageReader; name?: string; onSelect?: () => void; disabled?: boolean }) {
  return <><CopyImageMenuItem {...props} /><SaveImageMenuItem {...props} /></>;
}

/** Shared file actions for list originals, rendered images and canvas crops. */
export function useImageContextMenu({ fileActions = true, extraItems }: {
  fileActions?: boolean; extraItems?: (close: () => void) => ReactNode;
} = {}) {
  const menu = useRef<HTMLDivElement>(null), source = useRef<ImageReader | undefined>(undefined), owner = useRef<HTMLElement | null>(null);
  const [fileName, setFileName] = useState<string>();
  const close = useCallback(() => {
    if (menu.current?.matches(":popover-open")) menu.current.hidePopover();
    if (owner.current?.isConnected) owner.current.focus({ preventScroll: true });
  }, []);
  const open = useCallback((event: MouseEvent<HTMLElement>, read: ImageReader, name?: string) => {
    if (event.defaultPrevented || !menu.current) return;
    event.preventDefault(); event.stopPropagation(); source.current = read; setFileName(name);
    owner.current = (event.target as Element).closest<HTMLElement>("button, [tabindex], a") ?? document.activeElement as HTMLElement;
    const element = menu.current;
    element.showPopover();
    const bounds = event.currentTarget.getBoundingClientRect(), atPointer = event.clientX !== 0 || event.clientY !== 0;
    const point = getFixedMenuPoint(atPointer ? event.clientX : bounds.left, atPointer ? event.clientY : bounds.top, element.offsetWidth, element.offsetHeight);
    element.style.left = point.x + "px"; element.style.top = point.y + "px";
    element.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
  }, []);
  const element = <div ref={menu} className="image-copy-menu" popover="auto" role="menu" aria-label="图片操作"
    onKeyDown={event => {
      event.stopPropagation();
      if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)')];
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (index + (event.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length;
      buttons[next]?.focus({ preventScroll: true });
    }}>
    {fileActions && <ImageFileMenuItems read={() => source.current!()} name={fileName} onSelect={close} />}
    {extraItems?.(close)}
  </div>;
  return { open, close, element };
}
