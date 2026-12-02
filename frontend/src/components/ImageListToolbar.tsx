import type { ComponentProps, ReactNode } from "react";
import { FeatureIcon } from "./FeatureIcon";
import { GamePageNumber } from "./GamePageNumber";
import "./workspaceControls.css";

export function ImageListToolbar({ className, children, ...props }: ComponentProps<"div">) {
  return <div {...props} className={["image-list-toolbar", className].filter(Boolean).join(" ")}>{children}</div>;
}

export function ImageListSearch({ className, onSearch, ...props }: Omit<ComponentProps<"input">, "type" | "onChange"> & {
  onSearch: (value: string) => void;
}) {
  return <label className="image-list-search">
    <FeatureIcon feature="search" size={15} />
    <input {...props} className={className} type="search" onChange={event => onSearch(event.currentTarget.value)} />
  </label>;
}

export function ImageListFilterButton({ className, ...props }: ComponentProps<"button">) {
  return <button type="button" aria-label="筛选图片" data-tooltip="筛选图片" {...props}
    className={["image-list-filter-button", className].filter(Boolean).join(" ")}>
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
      <path d="M3 5h18l-7 8v6l-4 2v-8z" />
    </svg>
  </button>;
}

export function ImageSelectionCount({ selected, total, children, className }: {
  selected: number; total?: number; children?: ReactNode; className?: string;
}) {
  return <span className={["image-list-selection", className].filter(Boolean).join(" ")} aria-live="polite">
    {total === undefined ? "" : `${total.toLocaleString()} 张 · `}已选 {selected.toLocaleString()} 张{children}
  </span>;
}

export function ImageListPagination({ label, page, pages, onPage, disabled, showSingle, className, children, commitOnBlur, pageLabel }: {
  label: string; page: number; pages: number; onPage: (page: number) => void; disabled?: boolean; showSingle?: boolean;
  className?: string; children?: ReactNode; commitOnBlur?: boolean; pageLabel?: string;
}) {
  if (!showSingle && pages <= 1) return null;
  const total = Math.max(1, pages);
  const current = Math.max(0, Math.min(page, total - 1));
  return <nav className={["image-list-pagination", className].filter(Boolean).join(" ")} aria-label={label}>
    {children}
    <div className="image-list-page-controls">
      <button type="button" className="unity-btn" disabled={disabled || current === 0} aria-label="上一页" onClick={() => onPage(current - 1)}>‹</button>
      <GamePageNumber page={current} pages={total} disabled={disabled} onPage={onPage} commitOnBlur={commitOnBlur} label={pageLabel} />
      <button type="button" className="unity-btn" disabled={disabled || current + 1 === total} aria-label="下一页" onClick={() => onPage(current + 1)}>›</button>
    </div>
  </nav>;
}
