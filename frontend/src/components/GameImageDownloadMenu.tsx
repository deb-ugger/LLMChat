import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { gameImageExportFormats, type GameImageExportFormat } from "../gameImageArchive";
import type { GameImageDownloadRange } from "../gameImageDownloads";
import { getLayoutRect, getLayoutViewport } from "../viewportLayout";
import { ContextMenu } from "./ContextMenu";

const ranges = [
  ["all", "下载全部"], ["filtered", "下载筛选内容"], ["checked", "下载勾选图片"],
] as const;
const formats: Record<GameImageExportFormat, { label: string; tooltip: string }> = {
  png: { label: "PNG", tooltip: "原样导出，保留位深和透明度，可以从 ZIP 回导" },
  webp: { label: "WebP", tooltip: "无损保留 8 位像素与透明度" },
  jpeg: { label: "JPEG", tooltip: "最高质量，保留完整色度，透明区填白" },
};

export function GameImageDownloadMenu({ counts, disabled, active, onSelect }: {
  counts: Record<GameImageDownloadRange, number>;
  disabled: boolean;
  active: boolean;
  onSelect: (range: GameImageDownloadRange, formats: readonly GameImageExportFormat[]) => void;
}) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [selectedFormats, setSelectedFormats] = useState<GameImageExportFormat[]>(["png"]);
  const unavailable = disabled || !counts.all;

  useEffect(() => { if (!active || unavailable) menu.current?.hidePopover(); }, [active, unavailable]);

  return <>
    <button ref={trigger} type="button" className="unity-btn unity-text-action" aria-label="下载图片" disabled={unavailable}
      data-tooltip="选择范围和图片格式，下载原图 ZIP" aria-haspopup="menu" aria-expanded={open} aria-controls={id}
      popoverTarget={id} popoverTargetAction="toggle">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4" /></svg>下载
    </button>
    {createPortal(<ContextMenu ref={menu} id={id} popover="auto" aria-label="图片下载选项"
      className="unity-image-filter-menu unity-download-menu game-image-download-menu" onToggle={event => {
        const panel = event.currentTarget;
        const shown = panel.matches(":popover-open");
        setOpen(shown);
        if (!shown || !trigger.current) return;
        const viewport = getLayoutViewport();
        const anchor = getLayoutRect(trigger.current.getBoundingClientRect(), viewport.scale);
        panel.style.left = `${Math.max(8, Math.min(anchor.left, viewport.width - panel.offsetWidth - 8))}px`;
        panel.style.top = `${Math.max(8, Math.min(anchor.bottom + 6, viewport.height - panel.offsetHeight - 8))}px`;
      }}>
      {ranges.map(([range, label]) => <button key={range} type="button" role="menuitem" disabled={!counts[range] || !selectedFormats.length}
        data-tooltip={range === "checked" ? "下载整个工程中已勾选的图片，包含其他分组和分页" : undefined}
        onClick={() => { menu.current?.hidePopover(); onSelect(range, selectedFormats); }}>{label}</button>)}
      <div className="game-image-download-formats" role="group" aria-label="图片格式">
        <div className="game-image-download-format-heading">
          <span>图片格式</span>
          {!selectedFormats.length && <small role="status">至少选择一种</small>}
        </div>
        <div className="game-image-download-format-choices">
          {gameImageExportFormats.map(format => <button key={format} type="button" role="menuitemcheckbox"
            aria-checked={selectedFormats.includes(format)} data-tooltip={formats[format].tooltip}
            onClick={() => setSelectedFormats(current => current.includes(format) ? current.filter(item => item !== format) : [...current, format])}>
            <span className="game-image-download-format-check" aria-hidden="true" />{formats[format].label}
          </button>)}
        </div>
        <small className="game-image-download-format-hint">PNG 可回导 · WebP 无损 · JPEG 有损</small>
      </div>
    </ContextMenu>, document.body)}
  </>;
}
