import { Children, cloneElement, isValidElement, useEffect, useRef, useState, type ReactNode, type MouseEvent } from "react";
import { ConfirmDialog, DialogFrame } from "./ConfirmDialog";

export function logGameButton(event: MouseEvent<HTMLElement>, output: (text: string) => void) {
  const button = (event.target as Element).closest<HTMLButtonElement>("button");
  if (!button || button.disabled || button.closest("[data-output-handled]")) return;
  const label = button.getAttribute("aria-label") || button.textContent?.trim() || button.title;
  // Capture processing actions only. Tabs, resizing, preview, pagination,
  // filters and menus change the view, not the project or its progress.
  if (label && /^(?:(?:开始|继续|恢复|中止|停止)(?:筛选|识别|翻译|扫描|处理|读取|断行|一键流程).*|中止|停止|重新(?:筛选|识别|翻译|扫描|生成译图).*|清理(?:译文|图片|缓存).*|重做(?:翻译|断行|图片处理|此步)|跳过剩余.*|生成补丁|应用(?:到游戏|译图)|卸载(?:补丁|译图)|安装(?:翻译插件|插件框架)|保存(?:修改|导入|工程|图片与译文修改)?|取消(?:修改|当前修改|导入)|下载(?:全部|筛选内容)|(?:识别|翻译)(?:图片|所选|所选图片|当前图片)?|重绘|替换(?:译图)?)$/.test(label)) output(`操作：${label}`);
}
export function GameDialog({ title, description, onCancel, disabled = false, dismissible = true, children, details, className }: {
  title: string; description: string; onCancel?: () => void; disabled?: boolean; dismissible?: boolean; children: ReactNode; details?: ReactNode; className?: string;
}) {
  const actions = Children.toArray(children);
  const isCancel = (node: ReactNode) => isValidElement<{ className?: string }>(node) && node.props.className?.split(/\s+/).includes("game-confirm-cancel");
  actions.sort((a, b) => Number(!!isCancel(a)) - Number(!!isCancel(b)));
  return <DialogFrame title={title} description={description} details={details} disabled={disabled}
    className={["game-action-confirm", className].filter(Boolean).join(" ")} onCancel={dismissible ? onCancel : undefined}>
    {actions.map(node => isValidElement<{ "data-confirm-cancel"?: string; autoFocus?: boolean }>(node) && isCancel(node) && node.props.autoFocus
      ? cloneElement(node, { "data-confirm-cancel": "" }) : node)}
  </DialogFrame>;
}

type Options = { title?: string; okLabel?: string; cancelLabel?: string; kind?: string };
type Question = { title: string; description: string; accept: string; cancel: string; kind?: string; resolve: (accepted: boolean) => void };
export function useGameActionConfirm(output?: (text: string) => void) {
  const [question, setQuestion] = useState<Question | null>(null);
  const pending = useRef<((accepted: boolean) => void) | null>(null), logger = useRef(output); logger.current = output;
  useEffect(() => () => pending.current?.(false), []);
  const request = (title: string, description: string, accept: string, cancel: string, kind = "warning") => new Promise<boolean>(resolve => {
    const finish = (accepted: boolean) => { pending.current = null; setQuestion(null); if (accepted) logger.current?.(`已确认：${title}`); resolve(accepted); };
    pending.current?.(false); pending.current = finish; setQuestion({ title, description, accept, cancel, kind, resolve: finish });
  });
  const ask = (title: string, description: string, accept = "确认清理") => request(title, description, accept, "取消");
  const confirm = (description: string, options: Options = {}) => request(options.title || "确认操作", description, options.okLabel || "确定", options.cancelLabel || "取消", options.kind || "warning");
  const dialog = question && <ConfirmDialog title={question.title} description={question.description}
    confirmLabel={question.accept} cancelLabel={question.cancel} tone={question.kind === "info" ? "primary" : "danger"}
    onConfirm={() => question.resolve(true)} onCancel={() => question.resolve(false)} />;
  return { ask, confirm, dialog };
}
