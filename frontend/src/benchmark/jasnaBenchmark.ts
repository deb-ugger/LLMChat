import { loadJasnaConfig, processJasnaBatch, cancelJasna, type JasnaConfig, type JasnaBatchOutcome } from "../jasna";
import { readFileBytes } from "../localDocFile";
import { sha256Hex } from "../fileFingerprint";
import { measureGameAsync } from "../gameModelPerformance";
import type { AnnotatedSampleSet } from "./imageSampleSet";
import type { BenchmarkInput } from "./benchmarkRunner";
import type { BenchmarkConfig, BenchmarkStepRunner } from "../gameTextBenchmark";
import type { UnityImage, UnityProgress } from "../unityOffline";

export function createStandaloneJasnaBenchmark(onMessage: BenchmarkInput["onMessage"]): BenchmarkInput {
  return { scope: "jasna-test-tasks", initialPart: "mosaic", models: [], onMessage,
    current: { source: "ja", target: "zh-CN", modelIds: { text: "", dialogue: "", names: "" }, prompts: {}, wrap: "keep", includeContext: true, skipTarget: true },
    getWorkload: () => ({ entries: [], selected: [] }) };
}

export type JasnaBenchmarkInputs = { images: UnityImage[]; paths: Map<string, string>; read: (image: UnityImage, signal: AbortSignal) => Promise<Blob> };
const normalizedPath = (path: string) => path.replaceAll("\\", "/").toLowerCase();
export async function prepareJasnaBenchmarkInputs(dataset: AnnotatedSampleSet | undefined, imagePaths: readonly string[], limit: number): Promise<JasnaBenchmarkInputs> {
  const images: UnityImage[] = [], paths = new Map<string, string>(), readers = new Map<string, JasnaBenchmarkInputs["read"]>(), included = new Set<string>();
  const add = (image: UnityImage, path: string, read: JasnaBenchmarkInputs["read"]) => {
    const key = normalizedPath(path);
    if (included.has(key) || limit > 0 && images.length >= limit) return;
    included.add(key); images.push(image); paths.set(image.id, path); readers.set(image.id, read);
  };
  for (const image of dataset?.images ?? []) add(image, dataset!.project.root.replace(/[/\\]$/, "") + "/images/" + image.sourceHash + ".png", dataset!.read);
  for (const path of imagePaths) {
    if (included.has(normalizedPath(path)) || limit > 0 && images.length >= limit) continue;
    const bytes = await readFileBytes(path), bitmap = await createImageBitmap(new Blob([bytes]));
    try {
      const sourceHash = await sha256Hex(bytes), id = "file-" + await sha256Hex(new TextEncoder().encode(normalizedPath(path)).buffer);
      const name = path.split(/[/\\]/).at(-1) || path;
      const image: UnityImage = { id, name, file: path, sourceFile: path, sourceHash, width: bitmap.width, height: bitmap.height,
        kind: "PNG", container: "手动添加", objectId: "", renderedFile: "", renderedHash: "", selected: true, ocrCompleted: false, completed: false, error: "", regions: [] };
      add(image, path, async (_, signal) => { signal.throwIfAborted(); return new Blob([await readFileBytes(path)]); });
    } finally { bitmap.close(); }
  }
  if (!images.length) throw new Error("请选择测试集或添加可测试的图片");
  return { images, paths, read: async (image, signal) => {
    const blob = await readers.get(image.id)!(image, signal); signal.throwIfAborted();
    if (await sha256Hex(await blob.arrayBuffer()) !== image.sourceHash) throw new Error("测试图片内容已更换，请重新加入任务：" + image.name);
    return blob;
  } };
}

export function runJasnaBenchmark(inputs: JasnaBenchmarkInputs, queueId: string, signal: AbortSignal, report: (value: UnityProgress) => void): BenchmarkStepRunner {
  return async (config: BenchmarkConfig, _settings, scope, record, runId) => {
    if (!config.jasna || !runId) throw new Error("缺少 Jasna 任务配置或运行编号");
    const base = config.jasna.config ?? await loadJasnaConfig();
    const state = (base.stateDirectory || base.outputDirectory.replace(/[/\\]$/, "") + "/.jasna-state") + "/test-tasks/" + queueId + "/" + runId;
    const runtime: JasnaConfig = { ...base, stateDirectory: state, outputDirectory: state + "/results" };
    const options = structuredClone(config.jasna.options);
    const cli = { ...options.cli };
    for (const flag of ["--working-directory", "--sd15-steps", "--sd15-strength", "--sd15-seed"]) delete cli[flag];
    const execution = { ...options, cli, operation: "process" as const, sameAsInput: false, fileConflict: "overwrite" as const, outdatedProgress: "start_over" as const };
    const outcomes = new Map<string, JasnaBatchOutcome>(), jobs: { id: string; input: string }[] = [], finished = new Set<string>();
    let completed = 0;
    const progress = (id: string, result?: JasnaBatchOutcome) => {
      if (result && !finished.has(id)) { finished.add(id); completed++; }
      report({ completed, total: inputs.images.length, detail: inputs.images.find(image => image.id === id)?.name || "Jasna" });
    };
    for (const image of inputs.images) {
      signal.throwIfAborted();
      try { await inputs.read(image, signal); jobs.push({ id: image.id, input: inputs.paths.get(image.id)! }); }
      catch (error) { signal.throwIfAborted(); const value = { error: String(error) }; outcomes.set(image.id, value); progress(image.id, value); }
    }
    const promptId = crypto.randomUUID(), cancel = () => { void cancelJasna(promptId).catch(error => report({ completed, total: inputs.images.length, detail: "停止 Jasna 失败：" + String(error) })); };
    signal.addEventListener("abort", cancel, { once: true });
    let batchFailure: unknown;
    try {
      if (jobs.length) {
        signal.throwIfAborted();
        const summary = await measureGameAsync(scope, "processingMs", () => processJasnaBatch(runtime, execution, jobs, promptId, event => {
          if (signal.aborted) return;
          if (event.result) outcomes.set(event.id, event.result);
          progress(event.id, event.result);
        }, detail => report({ completed, total: inputs.images.length, detail })));
        if (!signal.aborted) for (const { id, ...result } of summary.items) outcomes.set(id, { ...outcomes.get(id), ...result });
      }
    } catch (error) { batchFailure = error; }
    finally { signal.removeEventListener("abort", cancel); }
    let translated = 0, failed = 0;
    for (const image of inputs.images) {
      const result = outcomes.get(image.id);
      if (!result && signal.aborted) continue;
      const outputs = result?.paths?.length ? result.paths : result?.path ? [result.path] : [];
      const error = result?.error || (outputs.length ? undefined : String(batchFailure || "Jasna 未返回生成结果"));
      if (error) failed++; else translated++;
      record?.(image.id, { category: error ? "Jasna 失败" : "Jasna 已完成", status: error ? "失败" : "完成", reason: error || (result?.unchanged ? "未检测到打码，保留原图" : undefined),
        outputs, inputPath: inputs.paths.get(image.id), seed: options.seed });
    }
    signal.throwIfAborted();
    return { translated, failed, summary: "Jasna · SD 1.5 · 输入 " + inputs.images.length + " 张" };
  };
}
