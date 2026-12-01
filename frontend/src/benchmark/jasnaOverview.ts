import type { BenchmarkResult } from "../gameTextBenchmark";
import { latestJasnaArchives, type JasnaComparisonArchive, type JasnaComparisonResult, type JasnaImageComparison } from "./jasnaImageComparisons";
import type { JasnaPixelOutcome } from "./jasnaRegionPixels";
import type { ImageBenchmarkInput, ImageBenchmarkOutcome } from "./imageBenchmarkHistory";
import type { BenchmarkConfig } from "../gameTextBenchmark";

export type JasnaCoverageState = "detection" | "covered" | "partial" | "unchanged" | "failed" | "missing" | "skipped" | "pending" | "unverified" | "unmarked" | "excluded";
export const jasnaCoverageLabels: Record<JasnaCoverageState, string> = {
  detection: "仅检测", covered: "全部有改动", partial: "部分未动", unchanged: "全部未动", failed: "生成失败", missing: "缺少结果",
  skipped: "已跳过", pending: "待核验", unverified: "无法核验", unmarked: "无蒙版", excluded: "未纳入",
};
export type JasnaCoverageCell = { imageId: string; result: JasnaComparisonResult; state: JasnaCoverageState;
  covered: number; total: number; verified: number; unchanged: number[]; issue: string; problem: boolean };
export type JasnaOverviewColumn = { id: string; label: string; run: BenchmarkResult; variant: number; seed?: number; detectionOnly?: boolean; archiveError?: string };
export type JasnaOverviewRow = { image: JasnaImageComparison; cells: JasnaCoverageCell[]; problems: number };
export type JasnaCoverageSummary = { covered: number; total: number; verified: number; expected: number; outputs: number;
  problems: number; pending: number; unavailable: number; failed: number; missing: number };
export type JasnaOverview = { columns: JasnaOverviewColumn[]; rows: JasnaOverviewRow[]; summaries: JasnaCoverageSummary[] };

const sampleKey = (sample: ImageBenchmarkInput) => JSON.stringify([sample.sourceHash, sample.id]);
const variantOf = (result: JasnaComparisonResult) => Number(result.id.slice(result.id.lastIndexOf(":") + 1));
export function recordedJasnaChanges(result: JasnaComparisonResult): boolean[] | undefined {
  const boxes = result.sample?.boxes;
  const report = result.outcome?.repair;
  const regions = report?.variants.find(variant => variant.index === variantOf(result))?.regions;
  if (!boxes?.length || report?.metricVersion !== "rgb-diff8-v1" || regions?.length !== boxes.length) return;
  if (!regions.every((region, index) => Number.isFinite(region.meanAbs) && region.meanAbs! >= 0
    && region.box.length === 4 && region.box.every((value, coordinate) => value === boxes[index][coordinate]))) return;
  return regions.map(region => region.meanAbs! > 0);
}

export function jasnaCoverageCell(imageId: string, result: JasnaComparisonResult, pixels?: JasnaPixelOutcome,
  unavailable?: string, excluded = false): JasnaCoverageCell {
  const total = result.sample?.boxes?.length ?? 0;
  const base = { imageId, result, total, covered: 0, verified: 0, unchanged: [] as number[], issue: "", problem: false };
  if (excluded) return { ...base, state: "excluded" };
  if (unavailable) return { ...base, state: "unverified", issue: unavailable, problem: true };
  if (result.outcome?.status === "失败") return { ...base, state: "failed", issue: result.outcome.reason || result.error || "生成失败", problem: true };
  if (!result.path) return { ...base, state: result.outcome?.status === "跳过" ? "skipped" : "missing",
    issue: result.outcome?.reason || result.error || "没有生成结果", problem: true };
  if (result.outcome && isDetectionPreview(result.outcome)) {
    const d = result.outcome.detection;
    return { ...base, total: 0, state: "detection", issue: detectionSummary(result.outcome),
      problem: !d || !!d.unresolved || !!d.localizationReview };
  }
  if (!total) return { ...base, state: "unmarked", issue: "没有输入蒙版，不能计算蒙版覆盖率" };
  if (pixels?.error) return { ...base, state: "unverified", issue: pixels.error, problem: true };
  if (pixels?.comparison && pixels.comparison.regions.length !== total)
    return { ...base, state: "unverified", issue: "对照结果的蒙版数量不一致", problem: true };
  const changes = pixels?.comparison?.regions.map(region => region.changed) ?? recordedJasnaChanges(result);
  if (!changes) return { ...base, state: "pending", issue: "旧记录缺少逐框指标，正在核验" };
  const unchanged = changes.flatMap((changed, index) => changed ? [] : [index + 1]);
  const covered = total - unchanged.length;
  return { ...base, covered, verified: total, unchanged,
    state: covered === total ? "covered" : covered ? "partial" : "unchanged", problem: unchanged.length > 0,
    issue: unchanged.length ? "未改动蒙版：第 " + unchanged.join("、") + " 框" : "全部输入蒙版内均有像素改动" };
}

export function buildJasnaOverview(archives: readonly JasnaComparisonArchive[], images: readonly JasnaImageComparison[],
  pixels: ReadonlyMap<string, readonly JasnaPixelOutcome[]> = new Map()): JasnaOverview {
  const ordered = latestJasnaArchives(archives).sort((a, b) => a.run.round - b.run.round
    || Number(a.run.performance.benchmark?.batchIndex ?? 0) - Number(b.run.performance.benchmark?.batchIndex ?? 0));
  const columns: JasnaOverviewColumn[] = [];
  const lookup = new Map<string, { archive: JasnaComparisonArchive; rows: Map<string, { sample: ImageBenchmarkInput; outcome?: ImageBenchmarkOutcome }> }>();
  ordered.forEach((archive, index) => {
    const config = archive.run.performance.benchmark?.config as BenchmarkConfig | undefined;
    const planned = Number(config?.jasna?.options.cli?.["--sd15-variants"] ?? 1);
    const actual = Math.max(1, ...Object.values(archive.details?.results ?? {}).map(result => result.outputs?.length ?? 0));
    const detectionOnly = ["detect","mask-detect"].includes(config?.jasna?.options.detectionMode ?? "") || Object.values(archive.details?.results ?? {}).some(isDetectionPreview);
    const variants = detectionOnly ? 1 : Math.max(actual, Number.isInteger(planned) && planned >= 1 && planned <= 8 ? planned : 1);
    const rows = new Map<string, { sample: ImageBenchmarkInput; outcome?: ImageBenchmarkOutcome }>();
    archive.details?.samples.forEach((sample, sampleIndex) => rows.set(sampleKey(sample), { sample, outcome: archive.details!.results[sampleIndex] }));
    for (let variant = 0; variant < variants; variant++) {
      const id = (archive.run.performance.taskId ?? index) + ":" + variant;
      const seed = config?.jasna?.options.seed;
      columns.push({ id, detectionOnly, label: archive.run.label, run: archive.run, variant, seed: seed === undefined ? undefined : seed + variant, archiveError: archive.error });
      lookup.set(id, { archive, rows });
    }
  });
  const rows = images.map(image => {
    const measurements = new Map(pixels.get(image.id)?.map(value => [value.id, value]));
    const resultsById = new Map(image.results.map(result => [result.id, result]));
    const cells = columns.map(column => {
      const { archive, rows } = lookup.get(column.id)!;
      const own = rows.get(image.id);
      const result = resultsById.get(column.id) ?? { id: column.id, run: column.run, sample: own?.sample,
        outcome: own?.outcome, seed: column.seed, error: "缺少第 " + (column.variant + 1) + " 个变体结果" };
      return jasnaCoverageCell(image.id, result, measurements.get(column.id), archive.details ? undefined : archive.error || "缺少逐图记录", !!archive.details && !own);
    });
    return { image, cells, problems: cells.filter(cell => cell.problem).length };
  });
  const summaries = columns.map((_, index) => rows.reduce<JasnaCoverageSummary>((summary, row) => {
    const cell = row.cells[index];
    if (cell.state === "excluded") return summary;
    summary.expected++;summary.outputs += Number(!!cell.result.path);summary.covered += cell.covered;
    summary.total += cell.total;summary.verified += cell.verified;summary.problems += Number(cell.problem);
    summary.pending += Number(cell.state === "pending");summary.unavailable += Number(cell.state === "unverified");
    summary.failed += Number(cell.state === "failed");summary.missing += Number(cell.state === "missing" || cell.state === "skipped");
    return summary;
  }, { covered: 0, total: 0, verified: 0, expected: 0, outputs: 0, problems: 0, pending: 0, unavailable: 0, failed: 0, missing: 0 }));
  return { columns, rows, summaries };
}

export const jasnaCoveragePercent = (covered: number, total: number) => total ? (Math.round(covered / total * 1000) / 10) + "%" : "—";
export function jasnaSummaryCoverage(summary: JasnaCoverageSummary) {
  if (!summary.total) return "—";
  if (!summary.verified && (summary.pending || summary.unavailable)) return summary.pending ? "待核验" : "无法核验";
  return (summary.pending || summary.unavailable ? "≥" : "") + jasnaCoveragePercent(summary.covered, summary.total);
}
export const jasnaOverviewColumnLabel = (column: JasnaOverviewColumn) => column.label + " · 第 " + column.run.round + " 轮"
  + (column.seed === undefined ? " · 变体 " + (column.variant + 1) : " · 种子 " + column.seed);
const escape = (value: string | number) => String(value).replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[character]!));
const colors: Record<JasnaCoverageState, string> = { detection: "#e7e9ed", covered: "#e3f0e9", partial: "#fff0d5", unchanged: "#ffe1bd", failed: "#f9ddd9",
  missing: "#f9ddd9", skipped: "#f4e7df", pending: "#eceef1", unverified: "#e7e9ed", unmarked: "#f3f2ee", excluded: "#f6f5f1" };

export function renderJasnaOverviewSvg(title: string, overview: JasnaOverview, rows = overview.rows, indices = overview.columns.map((_, index) => index)): string {
  const rowHeight = 42, columnWidth = 190, left = 320, top = 230;
  const width = Math.max(760, left + indices.length * columnWidth + 24), height = top + rows.length * rowHeight + 76;
  const text = (x: number, y: number, value: string | number, size = 13, weight = 400) => `<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}">${escape(value)}</text>`;
  const shorten = (value: string, length: number) => [...value].length > length ? [...value].slice(0, length - 1).join("") + "…" : value;
  const parts = [`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><title>${escape(title)} · 配置覆盖总览</title>`,
    `<rect width="100%" height="100%" fill="#faf9f4"/><g fill="#242724" font-family="sans-serif">`, text(20, 32, shorten(title, Math.floor((width - 40) / 20)), 20, 700),
    text(20, 58, `统计全部 ${overview.rows.length} 张；明细显示 ${rows.length} 张。覆盖率 = 有改动蒙版数 / 输入蒙版总数。`),
    text(20, 80, "未改动、失败、缺失或无法核验需复核；像素改动不代表修复质量。"), text(20, top - 12, "图片 / 配置", 14, 700)];
  indices.forEach((index, position) => {
    const column = overview.columns[index], summary = overview.summaries[index], x = left + position * columnWidth;
    parts.push(`<g><title>${escape(jasnaOverviewColumnLabel(column))}</title>`, text(x + 8, 109, shorten(column.label, 12), 14, 700), text(x + 8, 130, `第 ${column.run.round} 轮 · ${column.seed === undefined ? "变体 " + (column.variant + 1) : "种子 " + column.seed}`, 12),
      text(x + 8, 153, column.detectionOnly ? "仅检测 · "+summary.outputs+"/"+summary.expected+" 张" : "覆盖 " + jasnaSummaryCoverage(summary) + ` · ${summary.covered}/${summary.total} 框`, 13, 700),
      `<rect x="${x + 8}" y="163" width="170" height="6" fill="#daddd6"/><rect x="${x + 8}" y="163" width="${summary.total ? 170 * summary.covered / summary.total : 0}" height="6" fill="#34745e"/>`,
      text(x + 8, 188, `结果 ${summary.outputs}/${summary.expected} · 问题 ${summary.problems} · 待核验 ${summary.pending}`, 11),
      text(x + 8, 208, `任务${column.run.status} · 整轮 ${(column.run.performance.elapsedMs / 1000).toFixed(1)} 秒`, 11), "</g>");
  });
  rows.forEach((row, number) => {
    const y = top + number * rowHeight;
    parts.push(`<rect x="12" y="${y}" width="${width - 24}" height="${rowHeight}" fill="${number % 2 ? "#f2f1eb" : "#faf9f4"}"/>`,
      `<g><title>${escape(row.image.sample.file)}</title>${text(20, y + 25, shorten(row.image.sample.file.split(/[/\\]/).at(-1) || row.image.sample.file, 36), 12)}</g>`);
    indices.forEach((index, position) => {
      const cell = row.cells[index], x = left + position * columnWidth;
      const measured = ["covered", "partial", "unchanged"].includes(cell.state);
      const label = measured ? `${jasnaCoveragePercent(cell.covered, cell.total)} · ${cell.covered}/${cell.total} 框` : cell.state === "detection" ? cell.issue : jasnaCoverageLabels[cell.state];
      parts.push(`<g><title>${escape(jasnaOverviewColumnLabel(overview.columns[index]) + "；" + row.image.sample.file + "；" + cell.issue)}</title>`,
        `<rect x="${x + 3}" y="${y + 3}" width="184" height="36" rx="3" fill="${colors[cell.state]}"/>`, text(x + 12, y + 20, label, 12, 600));
      if (cell.unchanged.length) parts.push(text(x + 12, y + 33, "未动 #" + cell.unchanged.join("、"), 10));
      parts.push("</g>");
    });
  });
  parts.push(text(20, height - 32, "完整文件名、配置名及问题说明可在 SVG 图形标题中查看。灰色不代表已覆盖。", 12), "</g></svg>");
  return parts.join("");
}

export function isDetectionPreview(outcome?: ImageBenchmarkOutcome) {
  return outcome?.detectionOnly === true || outcome?.category === "Jasna 蒙版检测" || outcome?.category === "Jasna 检测完成";
}

export function detectionSummary(outcome: ImageBenchmarkOutcome) {
  const d = outcome.detection;
  if (!d) return outcome.reason || "仅检测，旧记录无命中明细";
  if (!d.maskGuided) return `检出 ${d.finalCount} 框 · 新增 ${d.addedCount} 框`;
  return `命中 ${d.matchedTargets ?? "—"}/${d.targetTotal ?? "—"} · 漏检 ${d.unresolved ?? "—"} · 定位待复核 ${d.localizationReview ?? 0}`;
}
