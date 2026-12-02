import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { BenchmarkInput, BenchmarkRequest, BenchmarkSnapshot, BenchmarkTaskDecision } from "./benchmark/benchmarkRunner";
import type { ArchivedBenchmarkRef, BenchmarkConfig, BenchmarkResult } from "./gameTextBenchmark";
import { useLayoutEffect, useRef } from "react";
import type { TrainingDatasetWrite } from "./benchmark/trainingDatasets";

export const isGameBenchmarkWindow = isTauri() && getCurrentWindow().label === "game-benchmark";
export const benchmarkChannelName = "llmchat-game-benchmark-window";
const projectBenchmarks = new Set<{ open: () => boolean; active: () => boolean; read?: () => BenchmarkInput | undefined }>();

export function useProjectBenchmarkLauncher(active: boolean, open: () => boolean, read?: () => BenchmarkInput | undefined) {
  const latest = useRef({open,read,active});
  latest.current = {open,read,active};
  useLayoutEffect(() => {
    if (!active && !read) return;
    const launch = {open: () => latest.current.open(), active: () => latest.current.active, read: () => latest.current.read?.()};
    projectBenchmarks.add(launch);
    return () => { projectBenchmarks.delete(launch); };
  }, [active,!!read]);
}

export function openProjectBenchmark() {
  return [...projectBenchmarks].some(launcher => launcher.active() && launcher.open());
}

/** Read the currently mounted game through the same launcher, without opening a window. */
export function readProjectBenchmarkInput() {
  const launchers=[...projectBenchmarks];
  const active=launchers.filter(launcher=>launcher.active()).map(launcher=>launcher.read?.()).find(Boolean);
  if(active)return active;
  const opened=new Map(launchers.flatMap(launcher=>{const input=launcher.read?.();return input?[[input.scope,input] as const]:[];}));
  return opened.size===1?[...opened.values()][0]:undefined;
}

export type BenchmarkQueueCommand = "benchmark-import-text-plan" | "benchmark-start-queue" | "benchmark-pause-queue" | "benchmark-start" | "benchmark-stop" | "benchmark-remove" | "benchmark-continue-batch" | "benchmark-restart"
  | "benchmark-show-task" | "benchmark-hide-task" | "benchmark-release-task" | "benchmark-save-task" | "benchmark-set-task-dirty" | "benchmark-decide-task";
export type BenchmarkQueueArgument = string | ArchivedBenchmarkRef
  | { plan: string }
  | { taskId: string; round: number; configs: BenchmarkConfig[]; confirmed?: boolean }
  | { taskId: string; dirty: boolean }
  | { taskId: string; decision: BenchmarkTaskDecision; round?: number; configs?: BenchmarkConfig[]; confirmed?: boolean };

export function benchmarkHistoryForRecords(history: readonly BenchmarkResult[], jobs: BenchmarkSnapshot["jobs"]): BenchmarkResult[] {
  const unfinished = new Set(jobs.filter(job => job.status !== "完成" && job.status !== "失败").map(job => job.id));
  return history.filter(result => {
    const queueId = result.performance.benchmark?.queueId;
    return typeof queueId !== "string" || !unfinished.has(queueId);
  });
}

export function requestBenchmarkWindow<T>(channel: BroadcastChannel, kind: "setup" | "selection" | "benchmark-enqueue" | "benchmark-snapshot" | "training-dataset-write" | BenchmarkQueueCommand,
  data?: BenchmarkRequest | BenchmarkRequest[] | BenchmarkQueueArgument | TrainingDatasetWrite): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const finish = () => { window.clearTimeout(timer); channel.removeEventListener("message", receive); };
    const receive = (event: MessageEvent) => {
      const message = event.data;
      if (message?.type !== "response" || message.id !== id) return;
      finish();
      if (message.error) reject(new Error(message.error)); else resolve(message.value as T);
    };
    const timer = window.setTimeout(() => { finish(); reject(new Error("测试队列窗口通信超时")); }, 15000);
    channel.addEventListener("message", receive);
    channel.postMessage({ type: "request", id, kind, data });
  });
}
