import type { GameFlowStep } from "./components/GameFlowSequence";

// Group targets and individual checkpoint IDs are distinct. The two output
// paths each have a command and must never be dispatched as a single pass.
export const gameFlowGroups = {
  text: {
    translate: { id: "text-translate", title: "翻译正文", ids: ["screen", "translate"], target: "text.translation" },
    review: { id: "text-review", title: "质量复核", ids: ["review"], target: "text.review" },
  },
  images: {
    read: { id: "image-read", title: "识别图片文字", ids: ["filter", "refine", "recognize"], target: "images.recognition" },
    translate: { id: "image-translate", title: "翻译图片文字", ids: ["translate", "review"], target: "images.translation" },
    output: { id: "image-output", title: "生成译图", ids: ["render", "redraw"], target: null },
  },
  mosaic: {
    detect: { id: "mosaic-detect", title: "检测打码区域", ids: ["screen", "refine"], target: "mosaic.detect" },
    redraw: { id: "mosaic-redraw", title: "重绘与确认", ids: ["redraw"], target: "mosaic.redraw" },
  },
} as const;

export const gameImagePhaseOrder = Object.values(gameFlowGroups.images).flatMap(group => [...group.ids]);
export const gameMosaicPhaseOrder = Object.values(gameFlowGroups.mosaic).flatMap(group => [...group.ids]);

export function gameFlowStages(steps: GameFlowStep[], images: boolean) {
  const groups = images ? Object.values(gameFlowGroups.images) : Object.values(gameFlowGroups.text);
  const byId = new Map(steps.map(step => [step.id,step]));
  return groups.flatMap(({ id, title, ids, target }) => {
    const members = ids.flatMap(step => byId.get(step) ?? []);
    return members.length ? [{ id, title, target, members }] : [];
  });
}

export function stageAction(members: GameFlowStep[], lead: GameFlowStep, images: boolean) {
  return members.length > 1 && lead.state === "current" && lead.run && (images || lead.id === "screen")
    ? members[0].runGroup : undefined;
}

export const gameFlowStepNames: Record<string, string> = {
  screen: "筛选", filter: "初筛", refine: "复筛", recognize: "识字与定位",
  translate: "翻译", review: "复核与重译", render: "普通排版", redraw: "AI 重绘",
};

export function stageTarget(members: GameFlowStep[], active?: string) {
  return members.find(step => step.stop)
    ?? members.find(step => step.id === active)
    ?? members.find(step => step.state === "current")
    ?? members.find(step => step.state === "waiting")
    ?? members.find(step => step.id === "translate" || step.id === "render")
    ?? members[0];
}
