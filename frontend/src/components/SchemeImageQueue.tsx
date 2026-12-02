import { StatusBadge } from "./StatusBadge";
import { ImageListToolbar, ImageSelectionCount } from "./ImageListToolbar";
import { useMemo, useState, type CSSProperties, type Dispatch, type SetStateAction } from "react";
import { api } from "../api";
import type { SchemeQueuedImage, SchemeTestResult } from "../benchmark/schemeTestSession";
import { ImageBrowser, ImageListViewToggle, useImageListLayout } from "./ImageBrowser";
import { useImageContextMenu } from "./ImageContextMenu";
import { useImageBlobUrl } from "./GameImageViewer";
import { showAppNotice } from "./AppNotice";
import { useImageOriginalPreview } from "./ImageOriginalPreview";

function QueuePicture({ blob }: { blob: Blob }) {
  const url = useImageBlobUrl(blob);
  return url ? <img src={url} alt="" draggable={false} loading="lazy" decoding="async" /> : <span>读取中…</span>;
}

export function SchemeImageQueue({ items, selected, setSelected, activeId, onActivate, onRemove, busy, runningId, results, style }: {
  items: SchemeQueuedImage[]; selected: Set<string>; setSelected: Dispatch<SetStateAction<Set<string>>>;
  activeId: string; onActivate: (id: string) => void; onRemove: (ids: Set<string>) => void;
  busy: boolean; runningId: string; results: SchemeTestResult[]; style: CSSProperties;
}) {
  const [layout, setLayout] = useImageListLayout("llmchat-scheme-test-queue-layout");
  const [contextItem, setContextItem] = useState<SchemeQueuedImage>();
  const original = useImageOriginalPreview();
  const outcomes = useMemo(() => {
    const values = new Map<string, boolean>();
    for (const result of results) values.set(result.image.id, !!result.error || !!values.get(result.image.id));
    return values;
  }, [results]);
  const context = useImageContextMenu({ extraItems: close => <>
    <button type="button" role="menuitem" disabled={!contextItem?.sourcePath}
      title={contextItem?.sourcePath || "此图片没有可定位的本地文件路径"} onClick={() => {
        close(); if (contextItem?.sourcePath) void api.revealPath(contextItem.sourcePath)
          .catch(error => showAppNotice("定位图片失败：" + String(error), "error"));
      }}>在文件夹中打开</button>
    <button type="button" role="menuitem" disabled={busy} onClick={() => {
      close(); if (contextItem) onRemove(new Set([contextItem.image.id]));
    }}>从队列移除</button>
  </> });
  return <aside className="scheme-test-task-queue" style={style} aria-label="图片任务队列">
    <header className="training-dataset-list-head">
      <div className="scheme-test-queue-head"><h3>图片队列 <span>{items.length}</span></h3><ImageListViewToggle value={layout} onChange={setLayout} /></div>
      <ImageListToolbar className="scheme-test-queue-actions">
        <button type="button" className="unity-btn" disabled={busy || !items.length} onClick={() => setSelected(selected.size === items.length ? new Set() : new Set(items.map(item => item.image.id)))}>{items.length && selected.size === items.length ? "取消全选" : "全选"}</button>
        <button type="button" className="unity-btn" disabled={busy || !selected.size} onClick={() => onRemove(selected)}>移除已选</button>
      </ImageListToolbar>
      <ImageSelectionCount className="scheme-test-queue-count" total={items.length} selected={selected.size} />
    </header>
    <ImageBrowser className="scheme-test-queue-browser" listProps={{ onContextMenu: event => {
      const entry = items.find(item => item.image.id === (event.target as Element).closest<HTMLElement>("[data-image-id]")?.dataset.imageId);
      if (entry) { setContextItem(entry); context.open(event, async () => entry.blob, entry.image.name); }
    } }} getListImage={target => {
      const item = items.find(item => item.image.id === target.closest<HTMLElement>("[data-image-id]")?.dataset.imageId);
      return item ? async () => item.blob : undefined;
    }} onListKeyDown={event => {
      if (busy || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
        (event.target as Element).closest("input,select,textarea,[contenteditable]")) return;
      const index = items.findIndex(item => item.image.id === activeId);
      const offset = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1, PageUp: -48, PageDown: 48 }[event.key];
      if (offset === undefined || !items.length) return;
      event.preventDefault();
      const item = items[Math.max(0, Math.min(items.length - 1, index + offset))];
      onActivate(item.image.id);
      event.currentTarget.querySelector<HTMLElement>('[data-image-id="' + CSS.escape(item.image.id) + '"] button')?.focus({ preventScroll: true });
      event.currentTarget.querySelector<HTMLElement>('[data-image-id="' + CSS.escape(item.image.id) + '"]')?.scrollIntoView({ block: "nearest" });
    }} list={<ul className="training-dataset-images image-browser-items scheme-test-images" data-layout={layout} aria-label="队列图片">
      {items.map(item => {
        const state = runningId === item.image.id ? "处理中" : outcomes.has(item.image.id) ? outcomes.get(item.image.id) ? "含失败" : "已完成" : "待测试";
        return <li key={item.image.id} className="training-dataset-tile scheme-test-tile scheme-test-queue-item" data-image-id={item.image.id} data-image-name={item.image.name} data-active={item.image.id === activeId}>
          <button type="button" className="training-dataset-sample" disabled={busy} aria-current={item.image.id === activeId ? "true" : undefined} onClick={() => onActivate(item.image.id)}>
            <span className="training-dataset-thumbnail"><QueuePicture blob={item.blob} /></span>
            <span className="training-dataset-tile-meta"><strong title={item.image.name}>{item.image.name}</strong><small>{item.image.width} × {item.image.height} <StatusBadge tone={state === "已完成" ? "success" : state === "含失败" ? "danger" : state === "处理中" ? "info" : "neutral"}>{state}</StatusBadge></small></span>
          </button>
          <div className="scheme-test-queue-item-actions"><span className="jasna-type jasna-type-image">图片</span><button type="button" className="unity-btn" onClick={() => void original.open(async () => item.blob, item.image.name)}>查看</button></div>
          <label className="scheme-test-tile-check"><input type="checkbox" aria-label={"队列选中 " + item.image.name} checked={selected.has(item.image.id)} disabled={busy} onChange={event => {
            const checked = event.target.checked;
            setSelected(previous => { const next = new Set(previous); if (checked) next.add(item.image.id); else next.delete(item.image.id); return next; });
          }} /></label>
        </li>;
      })}
      {!items.length && <li className="hint scheme-test-list-empty">从图片查看中勾选图片，加入任务队列。</li>}
    </ul>} />
    <footer className="scheme-test-queue-footer"><button type="button" className="unity-btn" disabled={busy || !items.length} onClick={() => onRemove(new Set(items.map(item => item.image.id)))}>清空队列</button></footer>
    {context.element}
    {original.element}
  </aside>;
}
