import { useState } from "react";

export function GamePageNumber({ page, pages, onPage, disabled, commitOnBlur, label = "当前页码" }: {
  page: number; pages: number; onPage: (page: number) => void; disabled?: boolean; commitOnBlur?: boolean; label?: string;
}) {
  const [draft, setDraft] = useState<{ page: number; pages: number; value: string }>();
  const current = Math.min(Math.max(0, page), pages - 1);
  const value = draft?.page === current && draft.pages === pages ? draft.value : String(current + 1);
  const commit = (value: string) => {
    const entered = value.trim().normalize("NFKC"), requested = Number(entered);
    if (!/^\d+$/.test(entered) || !Number.isSafeInteger(requested)) return;
    const target = Math.max(0, Math.min(pages - 1, requested - 1));
    if (target !== current) onPage(target);
  };

  return <span className="game-page-number">
    <input type="text" inputMode="numeric" aria-label={label} data-tooltip="输入页码，按 Enter 跳转"
      disabled={disabled || pages <= 1} value={value} style={{ width: `${Math.max(1, String(pages).length)}ch` }}
      onFocus={event => event.currentTarget.select()}
      onChange={event => setDraft({ page: current, pages, value: event.currentTarget.value })}
      onBlur={event => {
        if (commitOnBlur) commit(event.currentTarget.value);
        setDraft(undefined);
      }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.key !== "Enter" && event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") event.currentTarget.value = String(current + 1);
        else if (!commitOnBlur) commit(event.currentTarget.value);
        event.currentTarget.blur();
      }} />
    <span> / {pages}</span>
  </span>;
}
