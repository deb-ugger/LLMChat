import { lazy, Suspense, useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { writeOutput } from "../appOutput";
import { createStandaloneJasnaBenchmark } from "../benchmark/jasnaBenchmark";
import { readTextTaskPlan } from "../benchmark/benchmarkTaskPlan";
import { writeTrainingDatasetFile } from "../benchmark/trainingDatasets";
import { benchmarkRunner, benchmarkSampleCounts, type BenchmarkInput } from "../benchmark/benchmarkRunner";
import { useBenchmarkQueueIpc } from "../benchmark/benchmarkQueueIpc";
import { controlBenchmarkQueue } from "../benchmark/benchmarkQueueControl";
import { readMosaicSettings, type MosaicSettings } from "../gameMosaic";
import type { ImageBenchmarkSetup } from "../gameImageBenchmark";
import { benchmarkChannelName, readProjectBenchmarkInput, type BenchmarkQueueArgument, type BenchmarkQueueCommand } from "../gameBenchmarkWindow";
import { showAppNotice } from "./AppNotice";
export type { BenchmarkInput } from "../benchmark/benchmarkRunner";

const BrowserBenchmark = lazy(() => import("./GameTextBenchmarkDialog").then(module => ({ default: module.BrowserBenchmark })));

export type BenchmarkSetup = Pick<BenchmarkInput, "scope" | "current" | "models" | "screenModel" | "initialPart"> & {
  selectedCount: number; imageSetup?: ImageBenchmarkSetup; mosaicSetup?: MosaicSettings; mosaicRoot?: string;
} & ReturnType<typeof benchmarkSampleCounts>;
export const setupFor = (input: BenchmarkInput): BenchmarkSetup => ({
  scope: input.scope, current: input.current, models: input.models, screenModel: input.screenModel,
  initialPart: input.initialPart, selectedCount: input.getWorkload().selected.length,
  mosaicSetup: input.mosaicRoot ? readMosaicSettings(input.mosaicRoot) : undefined, mosaicRoot: input.mosaicRoot,
  imageSetup: input.images?.setup, ...benchmarkSampleCounts(input),
});
const openEvent = "llmchat-open-game-benchmark";
export function openGameTextBenchmark(input?: BenchmarkInput) {
  if (input) benchmarkRunner.bindProject(input);
  window.dispatchEvent(new CustomEvent(openEvent, { detail: input }));
}

export function controlQueue(kind: BenchmarkQueueCommand, data?: BenchmarkQueueArgument, input?: BenchmarkInput) {
  if (kind === "benchmark-start-queue" || kind === "benchmark-pause-queue") return controlBenchmarkQueue(kind);
  if (kind === "benchmark-continue-batch" && data && typeof data !== "string" && "queueId" in data && input)
    return benchmarkRunner.continueArchivedBatch(input, data);
  if (kind === "benchmark-show-task" && typeof data === "string") return benchmarkRunner.showTask(data);
  if (kind === "benchmark-hide-task" && typeof data === "string") return benchmarkRunner.hideTask(data);
  if (kind === "benchmark-release-task" && (data === undefined || typeof data === "string")) return benchmarkRunner.releaseTask(data);
  if (data && typeof data !== "string" && "taskId" in data) {
    if (kind === "benchmark-decide-task" && "decision" in data) return benchmarkRunner.decideTask(data.taskId, data.decision, data.round, data.configs, data.confirmed);
    if (kind === "benchmark-save-task" && "configs" in data && "round" in data && data.round !== undefined && data.configs) return benchmarkRunner.saveTask(data.taskId, data.round, data.configs, data.confirmed);
    if (kind === "benchmark-set-task-dirty" && "dirty" in data) return benchmarkRunner.setTaskDirty(data.taskId, data.dirty);
  }
  if (kind === "benchmark-restart" && typeof data === "string") return benchmarkRunner.restart(data);
  if ((kind === "benchmark-start" || kind === "benchmark-stop" || kind === "benchmark-remove") && typeof data === "string")
    return controlBenchmarkQueue(kind, data);
}

export function GameTextBenchmarkHost() {
  useBenchmarkQueueIpc();
  const [local, setLocal] = useState<{ input?: BenchmarkInput }>();
  useEffect(() => {
    let active: BenchmarkInput | undefined;
    const standalone = createStandaloneJasnaBenchmark((text, level) => writeOutput(["测试任务", "Jasna"], text, level));
    if (!isTauri()) {
      const open = (event: Event) => {
        const input = (event as CustomEvent<BenchmarkInput | null>).detail;
        active = input ?? active;
        setLocal({ input: active });
      };
      window.addEventListener(openEvent, open);
      return () => { active = undefined; window.removeEventListener(openEvent, open); };
    }
    const channel = new BroadcastChannel(benchmarkChannelName);
    let opening: Promise<void> | undefined;
    const open = (event: Event) => {
      if (opening) return;
      const previous = active;
      const requested = (event as CustomEvent<BenchmarkInput | null>).detail;
      const input = requested ?? readProjectBenchmarkInput() ?? standalone;
      active = input;
      benchmarkRunner.bindProject(input);
      opening = invoke<boolean>("open_game_benchmark_window").then(created => {
        if (active !== input) return;
        if (!created) channel.postMessage({ type: "refresh-setup", setup: input && setupFor(input), snapshot: benchmarkRunner.snapshot() });
      }).catch(error => {
        active = previous;
        showAppNotice("打开测试队列失败：" + String(error), "error");
      }).finally(() => { opening = undefined; });
    };
    channel.onmessage = async (event: MessageEvent) => {
      const message = event.data;
      if (message?.type !== "request") return;
      try {
        let value: unknown = true;
        if (message.kind === "setup") {
          active = readProjectBenchmarkInput() ?? standalone;
          benchmarkRunner.bindProject(active);
          value = setupFor(active);
        }
        else if (message.kind === "benchmark-snapshot") value = benchmarkRunner.snapshot();
        else if (message.kind === "training-dataset-write") await writeTrainingDatasetFile(message.data);
        else if (message.kind === "benchmark-import-text-plan") {
          const input=readProjectBenchmarkInput();
          if(!input)throw new Error("请在主窗口打开对应游戏工程");
          const raw=message.data?.plan;
          if(typeof raw!=="string"||new TextEncoder().encode(raw).length>8*1024*1024)throw new Error("配置单须为8MiB以内的文本");
          const requests=readTextTaskPlan(raw,input.scope,input.current,input.models);
          active=input;
          value=await benchmarkRunner.enqueue(input,requests,{deferStart:true});
        }
        else if (typeof message.kind === "string" && message.kind.startsWith("benchmark-") &&
            message.kind !== "benchmark-enqueue" && message.kind !== "benchmark-continue-batch")
          value = await controlQueue(message.kind, message.data);
        else {
          const source = active?.scope===standalone.scope ? standalone : readProjectBenchmarkInput();
          if(!source || (active&&source.scope!==active.scope))throw new Error("游戏工程已切换，请重新打开测试队列");
          if (message.kind === "benchmark-continue-batch") value = await controlQueue(message.kind, message.data, source);
          else if (message.kind === "selection") value = source.getWorkload().selected;
          else if (message.kind === "benchmark-enqueue") value = await benchmarkRunner.enqueue(source, message.data);
          else throw new Error("未知的测试队列请求");
        }
        channel.postMessage({ type: "response", id: message.id, value });
      } catch (error) {
        channel.postMessage({ type: "response", id: message.id, error: String(error) });
      }
    };
    const unsubscribe = benchmarkRunner.subscribe(() => {
      const state = benchmarkRunner.snapshot();
      channel.postMessage({ type: "benchmark-queue", ...state });
    });
    window.addEventListener(openEvent, open);
    return () => { active = undefined; unsubscribe(); window.removeEventListener(openEvent, open); channel.close(); };
  }, []);
  if (!local) return null;
  const close = () => {
    benchmarkRunner.releaseTask();
    setLocal(undefined);
  };
  return <Suspense fallback={<p role="status">正在加载记录与测试…</p>}><BrowserBenchmark input={local.input} onClose={close} /></Suspense>;
}
