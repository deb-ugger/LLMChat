import type { ComponentPropsWithoutRef, MouseEventHandler, ReactNode } from "react";

function FailureSummary({ title, count, panel, note }: { title: string; count: number; panel?: boolean; note?: string }) {
  return <summary className="game-failure-summary">
    {panel ? <span className="game-failure-emblem" aria-hidden="true">
      <svg width="16" height="16" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.5">
        <circle cx="9" cy="9" r="6.5" /><path d="M9 5.7v3.6" strokeLinecap="round" /><circle cx="9" cy="12" r=".7" fill="currentColor" stroke="none" />
      </svg>
    </span> : <span className="game-failure-chevron" aria-hidden="true" />}
    <span className="game-failure-heading">{title}{note && <small>{note}</small>}</span>
    <span className="game-failure-count" aria-label={count + " 条"}>{count.toLocaleString("zh-CN")}{panel && " 条"}</span>
    {panel && <span className="game-failure-chevron" aria-hidden="true" />}
  </summary>;
}

export function GameFailurePanel({ count, children, className }: { count: number; children: ReactNode; className?: string }) {
  return <details className={className ? "game-failure-panel " + className : "game-failure-panel"}>
    <FailureSummary title="失败条目" count={count} panel />
    {children}
  </details>;
}

export function GameFailureGroup({ title, count, note, children, onToggle }: {
  title: string; count: number; note?: string; children: ReactNode;
  onToggle?: ComponentPropsWithoutRef<"details">["onToggle"];
}) {
  return <details className="game-failure-group" onToggle={onToggle}>
    <FailureSummary title={title} count={count} note={note} />
    <div className="game-failure-content">{children}</div>
  </details>;
}

export type GameFailureRow = {
  key: string;
  name: string;
  cells: readonly ReactNode[];
  action: string;
  onLocate: () => void;
  current?: boolean;
  onContextMenu?: MouseEventHandler<HTMLTableRowElement>;
};

export function GameFailureTable({ title, itemLabel, columns, rows }: {
  title: string; itemLabel: string; columns: readonly string[]; rows: readonly GameFailureRow[];
}) {
  return <table className="game-failure-table" aria-label={title} role="table">
    <colgroup><col className="game-failure-item-col" />
      {columns.map(column => <col key={column} />)}
      <col className="game-failure-action-col" />
    </colgroup>
    <thead role="rowgroup"><tr role="row">
      <th scope="col" role="columnheader">{itemLabel}</th>
      {columns.map(column => <th key={column} scope="col" role="columnheader">{column}</th>)}
      <th scope="col" role="columnheader">操作</th>
    </tr></thead>
    <tbody role="rowgroup">{rows.map(row => <tr key={row.key} role="row" data-current={row.current || undefined} onContextMenu={row.onContextMenu}>
      <th scope="row" role="rowheader" className="game-failure-item">{row.name}</th>
      {columns.map((column, index) => <td role="cell" key={column} className="game-failure-value">
        {row.cells[index] != null && <><span className="game-failure-cell-label">{column}</span>{row.cells[index]}</>}
      </td>)}
      <td role="cell" className="game-failure-operation">
        <button type="button" className="game-failure-action" aria-label={row.action + " " + row.name}
          aria-current={row.current || undefined} onClick={row.onLocate}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
            <circle cx="8" cy="8" r="4.2" /><path d="M8 2v2m0 8v2M2 8h2m8 0h2" strokeLinecap="round" /><circle cx="8" cy="8" r=".9" fill="currentColor" stroke="none" />
          </svg>{row.action}
        </button>
      </td>
    </tr>)}</tbody>
  </table>;
}
