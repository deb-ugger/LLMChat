import type { GameFlowStep } from "./GameFlowSequence";

// Groups are presentation and dispatch boundaries. Checkpoints, benchmarks and
// saved parameters still identify individual steps, including both output paths.
export function gameFlowStages(steps: GameFlowStep[], images: boolean) {
  const groups = images ? [
    { id: "image-read", title: "识别图片文字", ids: ["filter", "refine", "recognize"] },
    { id: "image-translate", title: "翻译图片文字", ids: ["translate", "review"] },
    { id: "image-output", title: "生成译图", ids: ["render", "redraw"] },
  ] : [
    { id: "text-translate", title: "翻译正文", ids: ["screen", "translate"] },
    { id: "text-review", title: "质量复核", ids: ["review"] },
  ];
  return groups.flatMap(({ id, title, ids }) => {
    const members = steps.filter(step => ids.includes(step.id));
    return members.length ? [{ id, title, members }] : [];
  });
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
