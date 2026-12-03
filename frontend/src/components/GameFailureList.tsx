import { useId, useState, type ComponentPropsWithoutRef, type MouseEventHandler, type ReactNode } from "react";

export function GameFailurePanel({ count, children, className, onRetry, title = "失败条目", initiallyExpanded = false }: {
  count: number; children: ReactNode; className?: string; onRetry?: () => void; title?: string; initiallyExpanded?: boolean;
}) {
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const id = useId(), countId = id + "-count";
  return <div className={className ? "game-failure-panel " + className : "game-failure-panel"}>
    <div className="game-failure-panel-header">
      <button type="button" className="game-failure-panel-toggle" aria-expanded={expanded} aria-controls={id}
        aria-describedby={countId} onClick={() => setExpanded(value => !value)}>
        <span className="game-failure-emblem" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="9" cy="9" r="6.5" /><path d="M9 5.7v3.6" strokeLinecap="round" /><circle cx="9" cy="12" r=".7" fill="currentColor" stroke="none" />
          </svg>
        </span>
        <span className="game-failure-heading">{title}</span>
        <span className="game-failure-chevron" aria-hidden="true" />
      </button>
      <div className="game-failure-panel-status">
        <span id={countId}>{count.toLocaleString("zh-CN")} 条</span>
        {onRetry && <button type="button" className="game-failure-retry" aria-label="重试失败文本" onClick={onRetry}>重试</button>}
      </div>
    </div>
    <div id={id} hidden={!expanded}>{children}</div>
  </div>;
}

export function GameFailureGroup({ title, count, note, children, onToggle }: {
  title: string; count: number; note?: string; children: ReactNode;
  onToggle?: ComponentPropsWithoutRef<"details">["onToggle"];
}) {
  return <details className="game-failure-group" onToggle={onToggle}>
    <summary className="game-failure-summary">
      <span className="game-failure-chevron" aria-hidden="true" />
      <span className="game-failure-heading">{title}{note && <small>{note}</small>}</span>
      <span className="game-failure-count" aria-label={count + " 条"}>{count.toLocaleString("zh-CN")}</span>
    </summary>
    <div className="game-failure-content">{children}</div>
  </details>;
}

export type GameFailureRow = {
  key: string;
  name: string;
  cells: readonly ReactNode[];
  action: string;
  onLocate: () => void;
  disabled?: boolean;
  current?: boolean;
  onContextMenu?: MouseEventHandler<HTMLTableRowElement>;
};

export function GameFailureTable({ title, itemLabel, columns, rows }: {
  title: string; itemLabel: string; columns: readonly string[]; rows: readonly GameFailureRow[];
}) {
  return <table className="game-failure-table" aria-label={title} role="table">
    <thead role="rowgroup"><tr role="row">
      <th scope="col" role="columnheader" className="game-failure-item-heading">{itemLabel}</th>
      {columns.map(column => <th key={column} scope="col" role="columnheader">{column}</th>)}
      <th scope="col" role="columnheader">操作</th>
    </tr></thead>
    <tbody role="rowgroup">{rows.map(row => <tr key={row.key} role="row" data-current={row.current || undefined} onContextMenu={row.onContextMenu}>
      <th scope="row" role="rowheader" className="game-failure-item" data-entry-number={/^#\d+$/u.test(row.name) || undefined}>{row.name}</th>
      {columns.map((column, index) => <td role="cell" key={column} className="game-failure-value">
        {row.cells[index] != null && <><span className="game-failure-cell-label">{column}</span>{row.cells[index]}</>}
      </td>)}
      <td role="cell" className="game-failure-operation">
        <button type="button" className="game-failure-action" aria-label={row.action + " " + row.name} disabled={row.disabled}
          aria-current={row.current || undefined} onClick={row.onLocate}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
            <circle cx="8" cy="8" r="4.2" /><path d="M8 2v2m0 8v2M2 8h2m8 0h2" strokeLinecap="round" /><circle cx="8" cy="8" r=".9" fill="currentColor" stroke="none" />
          </svg>{row.action}
        </button>
      </td>
    </tr>)}</tbody>
  </table>;
}
