export type BenchmarkReviewSample = { source: string; translation: string; context?: { source: string; translation: string }[] };

export function readBenchmarkReviewSamples(value: unknown): BenchmarkReviewSample[] | undefined {
  if (value === undefined) return;
  if (!Array.isArray(value) || !value.length || value.length > 1000)
    throw new Error("初译复核样本须包含 1 至 1000 条原文与初译");
  return value.map(row => {
    if (!row || typeof row.source !== "string" || !row.source.trim() || row.source.length > 16000 ||
        typeof row.translation !== "string" || !row.translation.trim() || row.translation.length > 16000)
      throw new Error("复核原文和初译须为非空文本，每项最多 16000 字符");
    if (row.context !== undefined && (!Array.isArray(row.context) || row.context.length > 8 || row.context.some((item: unknown) => {
      const reference = item as { source?: unknown; translation?: unknown } | null;
      return !reference || typeof reference.source !== "string" || !reference.source.trim() || reference.source.length > 1600 ||
        reference.translation !== undefined && (typeof reference.translation !== "string" || reference.translation.length > 1600);
    }))) throw new Error("复核上下文最多 8 条，每条原文或译文最多 1600 字符");
    return { source: row.source, translation: row.translation, ...(row.context ? {
      context: row.context.map((item: { source: string; translation?: string }) => ({ source: item.source, translation: item.translation ?? "" })),
    } : {}) };
  });
}
