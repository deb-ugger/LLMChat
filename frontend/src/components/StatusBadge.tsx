import type { ComponentPropsWithoutRef } from "react";
import "./workspaceControls.css";

export type StatusTone = "neutral" | "success" | "info" | "warning" | "danger";
type BadgeStyle = { tone?: StatusTone; dot?: boolean; className?: string };
type Props = BadgeStyle & (
  { as?: "span" } & ComponentPropsWithoutRef<"span"> |
  { as: "button" } & ComponentPropsWithoutRef<"button">
);

export function StatusBadge({ tone = "neutral", dot, className, ...props }: Props) {
  const style = { className: ["app-status-badge", className].filter(Boolean).join(" "), "data-status-tone": tone, "data-status-dot": dot || undefined };
  if (props.as === "button") {
    const { as: Button, ...button } = props;
    return <Button type="button" {...button} {...style} />;
  }
  const { as: Span = "span", ...span } = props;
  return <Span {...span} {...style} />;
}
