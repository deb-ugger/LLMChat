import type { GameImageStage } from "./gameImageListStatus";
import type { UnityImage } from "./unityOffline";
import { gameFlowGroups, gameImagePhaseOrder } from "./gameFlowStages";

export const imagePhaseNames = {
  filter: "筛选图片", refine: "复筛图片", recognize: "识字与定位", translate: "翻译图片文字",
  review: "复核与重译", render: "生成译图", redraw: "AI 风格重绘",
} as const;
export type ImageGroup = "filter" | "translate";

export function imagePhases(group?: ImageGroup, resume?: GameImageStage) {
  const phases: readonly GameImageStage[] = group === "filter" ? gameFlowGroups.images.read.ids :
    group === "translate" ? gameFlowGroups.images.translate.ids : gameImagePhaseOrder;
  return phases.slice(resume ? Math.max(0, phases.indexOf(resume)) : 0);
}

/** Ordinary steps depend on each other. Redraw reads originals and has its own queue. */
export async function runImagePasses(phases: readonly GameImageStage[], signal: AbortSignal, ports: {
  pending: (phase: GameImageStage) => boolean | Promise<boolean>;
  execute: (phase: GameImageStage) => Promise<void>;
  captureFailure: (phase: GameImageStage) => () => void;
}) {
  const failures: string[] = [];
  let restore: (() => void) | undefined;
  try {
    for (const phase of phases) {
      signal.throwIfAborted();
      if (failures.length && phase !== "redraw") continue;
      try {
        if (!await ports.pending(phase)) continue;
        signal.throwIfAborted();
        await ports.execute(phase);
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof Error && error.name === "AbortError") throw error;
        restore ??= ports.captureFailure(phase);
        failures.push(imagePhaseNames[phase] + "：" + (error instanceof Error ? error.message : String(error)));
      }
    }
    signal.throwIfAborted();
    if (failures.length) throw new Error(failures.join("\n"));
  } finally {
    restore?.();
  }
}

export function fastImageRecognition(image: UnityImage) {
  const prior = image.screening;
  return image.sourceHash && prior?.sourceHash === image.sourceHash && prior.recognition?.profile === "fast:1280:0.3:false"
    ? prior.recognition.lines : undefined;
}
