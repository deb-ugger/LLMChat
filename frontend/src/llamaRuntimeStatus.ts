import { llamaCpp as standard } from "../../docs/presets/game-default-qwen4-20261208.json";
import { llamaCpp as alternate } from "../../docs/presets/game-japanese-r18-qwen4-20261208.json";
import type { LlamaCppModelOverride, LlamaCppSlots } from "./gameLlamaReview";

export type WorkerState = "loaded" | "unloaded" | "loading" | "sleeping" | "unloading";
type Sizes = { slots: number | null; contextPerSlot: number | null };
export type LlamaServiceStatus = {
  running: boolean;
  managed: boolean;
  config: { slots: LlamaCppSlots; contextPerSlot: number } | null;
  buildInfo: string | null;
  launches: (Sizes & { model: string; mtpDraftTokens: number | null })[];
  runtime: (Sizes & { model: string | null; state: WorkerState; buildInfo: string | null }) | null;
};

export function measuredLlamaContext(status: LlamaServiceStatus | undefined, model: string) {
  const worker = status?.runtime;
  if (status?.running && worker?.state === "loaded" && worker.model === model &&
      worker.contextPerSlot && Number.isSafeInteger(worker.contextPerSlot) && worker.contextPerSlot > 0) {
    return worker.contextPerSlot;
  }
}

export function llamaRuntimeDetails(status: LlamaServiceStatus, common: { slots: number; contextPerSlot: number },
    overrides: Record<string, LlamaCppModelOverride | undefined>) {
  const worker = status.runtime;
  const build = worker?.buildInfo || status.buildInfo;
  const launch = status.launches.find(row => row.model === worker?.model);
  const summary = [
    build?.split("-")[0],
    worker?.slots ? worker.slots + " 槽" : launch?.slots ? "启动 " + launch.slots + " 槽" : status.config && "通用 " + status.config.slots + " 槽",
    worker?.contextPerSlot ? "每槽 " + worker.contextPerSlot.toLocaleString() + " token"
      : launch?.contextPerSlot && "启动每槽 " + launch.contextPerSlot.toLocaleString() + " token",
    launch?.mtpDraftTokens != null && (launch.mtpDraftTokens ? "MTP 上限 " + launch.mtpDraftTokens : "MTP 关闭"),
  ].filter(Boolean).join(" · ");

  const differences: string[] = [];
  const models = new Set(status.launches.map(row => row.model));
  if (worker?.model) models.add(worker.model);
  const referenceBuilds = new Set<string>();
  for (const model of models) {
    const record = status.launches.find(row => row.model === model);
    const live = worker?.model === model ? worker : undefined;
    const slots = live?.slots ?? record?.slots;
    const context = live?.contextPerSlot ?? record?.contextPerSlot;
    const expected = { ...common, ...overrides[model] };
    const differencesForModel: string[] = [];
    if (slots && slots !== expected.slots) differencesForModel.push(slots + " 槽，已保存 " + expected.slots + " 槽");
    if (context && expected.contextPerSlot && context !== expected.contextPerSlot) {
      differencesForModel.push("每槽 " + context + " token，已保存 " + expected.contextPerSlot);
    }
    const preset = [standard, alternate].find(item => item.model === model);
    if (preset) {
      if (build && build.split("-")[0] !== preset.runtimeBuild) referenceBuilds.add(preset.runtimeBuild);
      if (record?.mtpDraftTokens != null && record.mtpDraftTokens !== preset.mtpDraftTokens) {
        differencesForModel.push("MTP 启动上限 " + record.mtpDraftTokens + "，配置单为 " + preset.mtpDraftTokens);
      }
    }
    if (differencesForModel.length) {
      const source = live?.slots || live?.contextPerSlot ? "模型报告" : "启动记录";
      differences.push(model + "（" + source + "）" + differencesForModel.join("。"));
    }
  }
  for (const version of referenceBuilds) differences.unshift("当前版本 " + build + "，游戏配置单验证版本为 " + version + "。");
  return { build, summary, differences };
}
