export type JasnaItemProgress = { detail: string; phase?: string; part?: number; parts?: number };
export type JasnaImageProgress = JasnaItemProgress & {
  id: string; name: string; index: number; total: number; stage: string;
  step?: number; steps?: number;
};

export function updateJasnaImageProgress(previous: JasnaImageProgress, update: JasnaItemProgress): JasnaImageProgress {
  const detail = update.detail.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "").trim();
  const phaseChanged = update.phase !== undefined && update.phase !== previous.phase;
  const reset = phaseChanged ||
    update.part !== undefined && update.part !== previous.part || /^\[\d+\/\d+\] Processing /.test(detail);
  const next = { ...previous, ...(phaseChanged ? { part: undefined, parts: undefined } : {}), ...update, detail,
    ...(reset ? { step: undefined, steps: undefined, stage: "检测" } : {}) };
  // Only a progress-bar counter is a sampling count; [image/total] is not.
  const sampling = /\d+%\s*\|[^\r\n]*\|\s*(\d+)\s*\/\s*(\d+)/.exec(detail);
  if (sampling && Number(sampling[2]) > 0 && Number(sampling[1]) <= Number(sampling[2]))
    return { ...next, stage: "采样", step: Number(sampling[1]), steps: Number(sampling[2]) };
  if (/No mosaics detected/i.test(detail)) return { ...next, stage: "未检出，保存原图", step: undefined, steps: undefined };
  if (/\bWrote\b|\bSaving\b/i.test(detail)) return { ...next, stage: "保存结果", step: undefined, steps: undefined };
  if (/\bLoading\b|加载模型/i.test(detail)) return { ...next, stage: "加载模型", step: undefined, steps: undefined };
  if (/准备图片/.test(detail)) return { ...next, stage: "准备图片", step: undefined, steps: undefined };
  return next;
}
