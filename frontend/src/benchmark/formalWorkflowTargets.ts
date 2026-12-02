import { useLayoutEffect, useRef } from "react";

export type FormalTaskState = "waiting" | "ready" | "running" | "paused" | "failed" | "done";
export type FormalOperation = "start" | "pause" | "resume" | "open";
export type FormalAction = () => unknown | Promise<unknown>;
export type FormalTaskTarget = {
  id: string;
  label: string;
  state: FormalTaskState;
  progress?: { completed?: number; total?: number; percent?: number };
  taskId?: string;
  performanceScope?: string;
  start?: FormalAction;
  pause?: FormalAction;
  resume?: FormalAction;
  open?: FormalAction;
};

type Reader = { scope: string; read: () => readonly FormalTaskTarget[]; runningIds: Map<string, string> };
const readers = new Set<Reader>();
const projects = new Set<string>();
export function useFormalProject(scope?: string) {
  useLayoutEffect(() => {
    if (!scope) return;
    projects.add(scope);
    return () => { projects.delete(scope); };
  }, [scope]);
}
export function currentFormalProject() {
  return projects.size === 1 ? [...projects][0] : undefined;
}

export function formalViews(steps: readonly { id: string; label: string; onSelect: () => void }[]): FormalTaskTarget[] {
  const viewNames: Record<string,string> = { "1":"scan", "2.1":"text", "2.2":"images", "2.3":"mosaic", "3":"deployment" };
  return steps.filter(step => viewNames[step.id]).map(step => ({ id: "view." + viewNames[step.id],
    label: step.label, state: "ready", open: step.onSelect }));
}

export function registerFormalWorkflowTargets(scope: string, read: Reader["read"], runningIds = new Map<string, string>()) {
  const entry = { scope, read, runningIds };
  readers.add(entry);
  return () => { readers.delete(entry); };
}

export function useFormalWorkflowTargets(scope: string | undefined, read: Reader["read"]) {
  const latest = useRef(read);
  const runningIds = useRef(new Map<string, string>());
  useLayoutEffect(() => {
    latest.current = read;
    if (runningIds.current.size) {
      const running = new Set(read().filter(target => target.state === "running").map(target => target.id));
      for (const id of runningIds.current.keys()) if (!running.has(id)) runningIds.current.delete(id);
    }
  });
  useLayoutEffect(() => {
    runningIds.current.clear();
    if (scope) return registerFormalWorkflowTargets(scope, () => latest.current(), runningIds.current);
  }, [scope]);
}

export function readFormalWorkflowTargets(scope: string) {
  const byId = new Map<string, FormalTaskTarget>();
  const root = scope.replace(/:(?:text|unity)$/, "");
  for (const reader of readers) {
    if (reader.scope !== root && reader.scope !== scope) continue;
    for (const target of reader.read()) {
      const prior = byId.get(target.id);
      if (target.state !== "running") reader.runningIds.delete(target.id);
      else if (!target.taskId && !reader.runningIds.has(target.id)) reader.runningIds.set(target.id, crypto.randomUUID());
      if (!prior || prior.state !== "running") byId.set(target.id,
        target.taskId ? target : { ...target, taskId: reader.runningIds.get(target.id) });
    }
  }
  return [...byId.values()];
}

export function formalTaskState(state?: string): FormalTaskState {
  switch (state) {
    case "running": return "running";
    case "stopped": return "paused";
    case "error": return "failed";
    case "done": case "skipped": return "done";
    case "waiting": return "waiting";
    default: return "ready";
  }
}
