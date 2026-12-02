import { useLayoutEffect, useRef, type ComponentPropsWithRef, type MouseEvent } from "react";
import { getFixedMenuPoint } from "../viewportLayout";
import "./workspaceControls.css";

type MenuPoint = { x: number; y: number; owner: HTMLElement };
type Props = ComponentPropsWithRef<"div"> & { point?: MenuPoint; onDismiss?: () => void };
const menuItems = ':is([role^="menuitem"], button):not(:disabled, [aria-disabled="true"], [hidden])';

export function contextMenuPoint(event: MouseEvent<HTMLElement>): MenuPoint {
  const owner = (event.target as Element).closest<HTMLElement>("button, a, [tabindex]") ??
    event.currentTarget.querySelector<HTMLElement>("button, a, [tabindex]") ?? event.currentTarget;
  const bounds = owner.getBoundingClientRect();
  return event.type === "contextmenu" && (event.clientX || event.clientY)
    ? { x: event.clientX, y: event.clientY, owner }
    : { x: bounds.left, y: bounds.bottom, owner };
}

export function ContextMenu({ point, onDismiss, className, ref, popover, onKeyDown, onToggle, ...props }: Props) {
  const ownRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ownRef.current;
    if (!point || !element) return;
    if (!element.matches(":popover-open")) element.showPopover();
    const { x, y } = getFixedMenuPoint(point.x, point.y, element.offsetWidth + 8, element.offsetHeight + 8);
    Object.assign(element.style, { left: `${x}px`, top: `${y}px` });
    element.querySelector<HTMLElement>(menuItems)?.focus({ preventScroll: true });
  }, [point]);

  return <div {...props} ref={ref ?? ownRef} role="menu" popover={point ? "auto" : popover}
    className={["app-context-menu", className].filter(Boolean).join(" ")}
    onToggle={event => {
      onToggle?.(event);
      if (point && !event.currentTarget.matches(":popover-open")) onDismiss?.();
    }}
    onKeyDown={event => {
      onKeyDown?.(event);
      if (event.defaultPrevented) return;
      if (event.key === "Escape" && onDismiss) {
        event.preventDefault(); event.stopPropagation();
        onDismiss();
        point?.owner.focus({ preventScroll: true });
        return;
      }
      if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
      const items = [...event.currentTarget.querySelectorAll<HTMLElement>(menuItems)].filter(item => item.getClientRects().length);
      if (!items.length) return;
      event.preventDefault(); event.stopPropagation();
      const index = items.indexOf(document.activeElement as HTMLElement);
      const next = event.key === "Home" || index < 0 && event.key === "ArrowDown" ? 0
        : event.key === "End" || index < 0 ? items.length - 1
        : (index + (event.key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
      items[next].focus({ preventScroll: true });
    }} />;
}
