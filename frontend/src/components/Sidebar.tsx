import { confirmAction } from "./ConfirmDialog";
import { ContextMenu, contextMenuPoint } from "./ContextMenu";
import { showAppNotice } from "./AppNotice";
import { Fragment, useEffect, useRef, useState, type MouseEvent } from "react";
import type { ConversationSummary } from "../api";
import { FeatureIcon } from "./FeatureIcon";

type Props = {
  conversations: ConversationSummary[];
  currentId?: string;
  search: string;
  onSearchChange: (v: string) => void;
  onNewChat: () => void;
  onSelect: (id: string) => void;
  onDelete: (id: string) => void;
  onRename: (id: string, title: string) => Promise<void>;
};

type ContextMenuState = {
  id: string;
  title: string;
  point: ReturnType<typeof contextMenuPoint>;
};

export function Sidebar({
  conversations,
  currentId,
  search,
  onSearchChange,
  onNewChat,
  onSelect,
  onDelete,
  onRename,
}: Props) {
  const query = search.trim().toLowerCase();
  const filtered = conversations.filter(c => c.title.toLowerCase().includes(query));
  const today = new Date().toDateString();
  const groups = [
    { label: "今天", items: filtered.filter(c => c.createTime && new Date(c.createTime).toDateString() === today) },
    { label: "更早", items: filtered.filter(c => !c.createTime || new Date(c.createTime).toDateString() !== today) },
  ];

  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameSaving, setRenameSaving] = useState(false);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const committingRef = useRef(false);

  useEffect(() => {
    if (renamingId) {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }
  }, [renamingId]);

  const commitRename = async () => {
    if (committingRef.current) return;
    const id = renamingId;
    if (!id) return;
    committingRef.current = true;
    const next = renameDraft.trim();
    const prev = conversations.find((c) => c.id === id)?.title ?? "";
    setRenameSaving(true);
    try {
      if (next && next !== prev) {
        await onRename(id, next);
      }
      setRenamingId(null);
      setRenameDraft("");
    } catch (e) {
      showAppNotice(e instanceof Error ? e.message : "重命名失败", "error");
    } finally {
      committingRef.current = false;
      setRenameSaving(false);
    }
  };

  const showMenu = (conversation: ConversationSummary, event: MouseEvent<HTMLElement>) => {
    setMenu({ id: conversation.id, title: conversation.title, point: contextMenuPoint(event) });
  };

  return (
    <aside id="chat-conversations" className="sidebar" aria-label="对话记录">
      <button type="button" className="new-chat-btn" onClick={onNewChat}>
        <FeatureIcon feature="new-chat" />新建对话
      </button>
      <label className="chat-search">
        <FeatureIcon feature="search" size={16} />
        <input type="search" aria-label="搜索对话" placeholder="搜索对话"
          value={search} onChange={(e) => onSearchChange(e.target.value)} />
      </label>
      {filtered.length === 0 && <p className="chat-history-empty">{query ? "没有匹配的对话" : "暂无对话"}</p>}
      <ul className="conv-list" aria-label="对话列表">
        {groups.filter(group => group.items.length).map(group => <Fragment key={group.label}>
          <li className="recent-label" role="presentation"><h2>{group.label}</h2></li>
          {group.items.map((c) => (
          <li
            key={c.id}
            className={c.id === currentId ? "conv-item active" : "conv-item"}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (c.id !== renamingId) {
                showMenu(c, e);
              }
            }}
          >
            {renamingId === c.id ? (
              <input
                ref={renameInputRef}
                className="conv-rename-input"
                aria-label="对话名称"
                value={renameDraft}
                readOnly={renameSaving}
                aria-busy={renameSaving}
                onChange={(e) => setRenameDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void commitRename();
                  }
                  if (e.key === "Escape" && !committingRef.current) {
                    e.preventDefault();
                    setRenamingId(null);
                    setRenameDraft("");
                  }
                }}
                onBlur={() => void commitRename()}
              />
            ) : (
              <>
                <button type="button" className="conv-select" aria-current={c.id === currentId ? "true" : undefined}
                  data-tooltip={c.title} onClick={() => onSelect(c.id)}>{c.title}</button>
                <button type="button" className="chat-icon-button conv-more" aria-label={`${c.title}的操作`}
                  aria-haspopup="menu" aria-expanded={menu?.id === c.id} data-tooltip="对话操作"
                  onClick={(event) => {
                    if (menu?.id === c.id) {
                      setMenu(null);
                      return;
                    }
                    showMenu(c, event);
                  }}><FeatureIcon feature="more" size={16} /></button>
              </>
            )}
          </li>
          ))}
        </Fragment>)}
      </ul>

      {menu && (
        <ContextMenu point={menu.point} aria-label="对话操作" onDismiss={() => setMenu(null)}>
          <button
            type="button"
            role="menuitem"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (committingRef.current) return;
              setRenameDraft(menu.title);
              setRenamingId(menu.id);
              setMenu(null);
            }}
          >
            重命名
          </button>
          <button
            type="button"
            className="danger"
            role="menuitem"
            onMouseDown={(e) => e.preventDefault()}
            onClick={async () => {
              const { id, title } = menu;
              setMenu(null);
              if (await confirmAction({ title: "删除对话", description: `删除对话「${title}」？`, confirmLabel: "删除对话", tone: "danger" })) {
                onDelete(id);
              }
            }}
          >
            删除
          </button>
        </ContextMenu>
      )}
    </aside>
  );
}
