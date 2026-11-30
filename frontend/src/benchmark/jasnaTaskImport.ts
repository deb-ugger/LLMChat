import { loadAnnotatedSampleSet, type AnnotatedSampleSet } from "./imageSampleSet";

export type JasnaSampleSelection = { dataset: string; nameFilter?: string; images?: number; regions?: number; rounds?: number };
export function readJasnaSampleSelection(raw: string): JasnaSampleSelection | undefined {
  const value = JSON.parse(raw).sampleSelection;
  if (value === undefined) return;
  if (!value || typeof value.dataset !== "string" || !/[\\/]manifest\.json$/i.test(value.dataset) ||
      value.nameFilter !== undefined && (typeof value.nameFilter !== "string" || !value.nameFilter.trim()) ||
      [value.images, value.regions].some(count => count !== undefined && (!Number.isInteger(count) || count < 0)) ||
      value.rounds !== undefined && (!Number.isInteger(value.rounds) || value.rounds < 1 || value.rounds > 100))
    throw new Error("配置单的图片选择信息无效");
  return value;
}

export async function resolveJasnaTaskSamples(selection: JasnaSampleSelection,
  load: (path: string) => Promise<AnnotatedSampleSet> = path => loadAnnotatedSampleSet(path, { includeUnannotated: true })) {
  const set = await load(selection.dataset);
  const images = set.images.filter(image => !selection.nameFilter || image.file.includes(selection.nameFilter));
  const regions = images.reduce((total, image) => total + (image.annotation.mosaic?.boxes?.length ?? 0), 0);
  if (!images.length) throw new Error("配置单所选数据集没有匹配的图片");
  if (selection.images !== undefined && selection.images !== images.length || selection.regions !== undefined && selection.regions !== regions)
    throw new Error(`图片选择与配置单不一致：实际 ${images.length} 张、${regions} 个蒙版，原队列保持不变`);
  return { title: set.title, regions, paths: images.map(image => set.project.root.replace(/[/\\]$/, "") + "/images/" + image.sourceHash + ".png") };
}
