export type GamePatchWorkflow = { textSkipped: boolean; imagesSkipped: boolean };
export function canGenerateTextPatch(text: { sourcePath: string; ready: boolean; changed: number; positionRepairs?: number },
  workflow: GamePatchWorkflow) {
  return !!text.sourcePath && (text.changed > 0 || !!text.positionRepairs) && (text.ready || workflow.textSkipped);
}
