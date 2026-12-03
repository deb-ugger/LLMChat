import { useId, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "./ConfirmDialog.css";

type DialogFrameProps = {
  title: string;
  titleMeta?: ReactNode;
  description?: ReactNode;
  details?: ReactNode;
  className?: string;
  disabled?: boolean;
  onCancel?: () => void;
  children: ReactNode;
};

// The same modal frame also serves existing editors with their own action rows.
export function DialogFrame({ title, titleMeta, description, details, className, disabled, onCancel, children }: DialogFrameProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const previousFocus = document.activeElement;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-confirm-cancel]:not(:disabled)")?.focus({ preventScroll: true });
    return () => {
      dialog.close();
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, []);

  return createPortal(
    <dialog ref={ref} className={["confirm-dialog", className].filter(Boolean).join(" ")}
      aria-labelledby={id} aria-describedby={description ? `${id}-description` : undefined}
      aria-busy={disabled || undefined}
      onCancel={event => { event.preventDefault(); event.stopPropagation(); if (!disabled) onCancel?.(); }}>
      <header className="confirm-dialog-heading">
        <h2 id={id}>{title}{titleMeta && <span className="confirm-dialog-title-meta">{titleMeta}</span>}</h2>
        {onCancel && <button type="button" className="game-confirm-close" aria-label="关闭确认窗口" disabled={disabled} onClick={onCancel}>×</button>}
      </header>
      {description && <div id={`${id}-description`} className="confirm-dialog-description">{description}</div>}
      {details && <section className="game-confirm-details">{details}</section>}
      <footer className="confirm-dialog-actions">{children}</footer>
    </dialog>,
    document.body,
  );
}

type ConfirmAction = {
  label: string;
  onClick: () => void;
  tone?: "primary" | "danger" | "neutral";
  disabled?: boolean;
  tooltip?: string;
};
type Confirmation = Pick<DialogFrameProps, "title" | "description"> & {
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: ConfirmAction["tone"];
};
type ConfirmDialogProps = Omit<DialogFrameProps, "children" | "onCancel" | "title" | "description"> & Confirmation & {
  onConfirm: () => void;
  onCancel: () => void;
  confirmDisabled?: boolean;
  confirmTooltip?: string;
  extraActions?: ConfirmAction[];
};

export function ConfirmDialog({
  confirmLabel = "确认", cancelLabel = "取消", tone = "primary", onConfirm, onCancel,
  confirmDisabled, confirmTooltip, extraActions = [], ...frame
}: ConfirmDialogProps) {
  const classes = { primary: "game-confirm-primary", danger: "game-confirm-accept", neutral: "game-confirm-cancel" };
  const actions = [{ label: confirmLabel, onClick: onConfirm, tone, disabled: confirmDisabled, tooltip: confirmTooltip }, ...extraActions];
  return <DialogFrame {...frame} onCancel={onCancel}>
    {actions.map((action, index) => <button key={index === 0 ? "confirm" : action.label} type="button" className={classes[action.tone ?? "neutral"]}
      disabled={frame.disabled || action.disabled} data-tooltip={action.tooltip} onClick={action.onClick}>{action.label}</button>)}
    <button type="button" className="game-confirm-cancel" data-confirm-cancel disabled={frame.disabled} onClick={onCancel}>{cancelLabel}</button>
  </DialogFrame>;
}

type PendingConfirmation = Confirmation & { id: number; resolve: (accepted: boolean) => void };
const pending: PendingConfirmation[] = [];
let nextId = 0;
const listeners = new Set<() => void>();
const nextConfirmation = () => pending[0];
const notify = () => listeners.forEach(listener => listener());
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function confirmAction(options: Confirmation): Promise<boolean> {
  return new Promise(resolve => {
    pending.push({ ...options, id: nextId++, resolve });
    notify();
  });
}

export function ConfirmDialogHost() {
  const question = useSyncExternalStore(subscribe, nextConfirmation);
  if (!question) return null;
  const { id, resolve, ...options } = question;
  const finish = (accepted: boolean) => {
    if (pending[0] !== question) return;
    pending.shift();
    notify();
    resolve(accepted);
  };
  return <ConfirmDialog key={id} {...options} onConfirm={() => finish(true)} onCancel={() => finish(false)} />;
}
