import { useCallback, useState, type MouseEvent, type ReactNode } from "react";
import { copyImage } from "../clipboard";
import { saveImageDownload } from "../imageDownloads";
import { ContextMenu, contextMenuPoint } from "./ContextMenu";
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
  const [entry, setEntry] = useState<{ point: ReturnType<typeof contextMenuPoint>; read: ImageReader; name?: string }>();
  const close = () => {
    setEntry(undefined);
    if (entry?.point.owner.isConnected) entry.point.owner.focus({ preventScroll: true });
  };
  const open = useCallback((event: MouseEvent<HTMLElement>, read: ImageReader, name?: string) => {
    if (event.defaultPrevented) return;
    event.preventDefault(); event.stopPropagation();
    setEntry({ point: contextMenuPoint(event), read, name });
  }, []);
  const element = entry && <ContextMenu point={entry.point} aria-label="图片操作" onDismiss={() => setEntry(undefined)}>
    {fileActions && <ImageFileMenuItems read={entry.read} name={entry.name} onSelect={close} />}
    {extraItems?.(close)}
  </ContextMenu>;
  return { open, close, element };
}
