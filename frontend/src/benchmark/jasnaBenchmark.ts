import { loadJasnaConfig, processJasnaBatch, cancelJasna, jasnaRepairSummary, type JasnaConfig, type JasnaBatchOutcome } from "../jasna";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { readFileBytes, fileStat } from "../localDocFile";
import { sha256Hex } from "../fileFingerprint";
import { measureGameAsync, recordBenchmarkMetadata } from "../gameModelPerformance";
import { loadAnnotatedSampleSet, type AnnotatedSampleSet } from "./imageSampleSet";
import { readDatasetCatalog } from "./trainingDatasets";
import { jasnaImageDatasetPaths } from "../jasnaImageSources";
import { jasnaOptionsSignature } from "../jasnaPresets";
import type { JasnaResourceSummary } from "../jasnaResources";
import type { MosaicBox } from "../gameMosaic";
import type { BenchmarkInput } from "./benchmarkRunner";
import type { BenchmarkConfig, BenchmarkStepRunner } from "../gameTextBenchmark";
import type { UnityImage, UnityProgress } from "../unityOffline";
import { parseJasnaStartupProgress, updateJasnaImageProgress, type JasnaImageProgress, type JasnaItemProgress, type JasnaStartupProgress } from "../jasnaImageProgress";

export function createStandaloneJasnaBenchmark(onMessage: BenchmarkInput["onMessage"]): BenchmarkInput {
  return { scope: "jasna-test-tasks", initialPart: "mosaic", models: [], onMessage,
    current: { source: "ja", target: "zh-CN", modelIds: { text: "", dialogue: "", names: "" }, prompts: {}, wrap: "keep", includeContext: true, skipTarget: true },
    getWorkload: () => ({ entries: [], selected: [] }) };
}

export type JasnaBenchmarkInputs = { images: UnityImage[]; paths: Map<string, string>; regions: Map<string, MosaicBox[]>; cleanIds?: ReadonlySet<string>; verify?: (image: UnityImage, signal: AbortSignal) => Promise<void>; read: (image: UnityImage, signal: AbortSignal) => Promise<Blob> };
const normalizedPath = (path: string) => path.replaceAll("\\", "/").toLowerCase();
export async function prepareJasnaBenchmarkInputs(dataset: AnnotatedSampleSet | undefined, imagePaths: readonly string[], limit: number): Promise<JasnaBenchmarkInputs> {
  const images: UnityImage[] = [], paths = new Map<string, string>(), regions = new Map<string, MosaicBox[]>(), readers = new Map<string, JasnaBenchmarkInputs["read"]>(), included = new Set<string>();
  const cleanIds = new Set<string>();
  const add = (image: UnityImage, path: string, read: JasnaBenchmarkInputs["read"]) => {
    const key = normalizedPath(path);
    if (included.has(key) || limit > 0 && images.length >= limit) return;
    const item=paths.has(image.id)?{...image,id:image.id+"-"+images.length}:image;
    included.add(key); images.push(item); paths.set(item.id, path); readers.set(item.id, read);
    return item.id;
  };
  const selectedPaths = new Set(imagePaths.map(normalizedPath));
  const datasets=dataset?[dataset]:[];
  for(const manifest of jasnaImageDatasetPaths(imagePaths,readDatasetCatalog())) {
    const root=manifest.replaceAll("\\","/").replace(/[^/]+$/, "").replace(/\/$/,"");
    if(!datasets.some(value=>normalizedPath(value.project.root).replace(/\/$/,"")===normalizedPath(root)))
      datasets.push(await loadAnnotatedSampleSet(manifest,{includeUnannotated:true}));
  }
  for (const source of datasets) for (const image of source.images) {
    const path = source.project.root.replace(/[/\\]$/, "") + "/images/" + image.sourceHash + ".png";
    if (selectedPaths.size && !selectedPaths.has(normalizedPath(path))) continue;
    const id=add(image, path, source.read);
    if (id&&image.annotation?.mosaic?.boxes?.length) regions.set(id, structuredClone(image.annotation.mosaic.boxes));
    if (id&&image.annotation?.mosaic?.state === "none") cleanIds.add(id);
  }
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
  const read: JasnaBenchmarkInputs["read"] = async (image, signal) => {
    const blob = await readers.get(image.id)!(image, signal); signal.throwIfAborted();
    if (await sha256Hex(await blob.arrayBuffer()) !== image.sourceHash) throw new Error("测试图片内容已更换，请重新加入任务：" + image.name);
    return blob;
  };
  const verified = new Map<string, Awaited<ReturnType<typeof fileStat>>>();
  async function verify(image: UnityImage, signal: AbortSignal) {
    signal.throwIfAborted();
    const stat = await fileStat(paths.get(image.id)!);
    const previous = verified.get(image.id);
    if (previous && stat.lastModified && previous.size === stat.size && previous.lastModified === stat.lastModified) return;
    await read(image, signal);
    verified.set(image.id, stat);
  }
  return { images, paths, regions, cleanIds, read, verify };
}

export function runJasnaBenchmark(inputs: JasnaBenchmarkInputs, queueId: string, signal: AbortSignal, report: (value: UnityProgress) => void,
  onImageProgress?: (value: JasnaImageProgress) => void, onStartupProgress?: (value: JasnaStartupProgress | undefined) => void): BenchmarkStepRunner {
  const wholeResults = new Map<string, Map<string, JasnaBatchOutcome>>();
  const regionResults = new Map<string, Map<string, JasnaBatchOutcome>>();
  const indexById = new Map(inputs.images.map((image, index) => [image.id, index]));
  return async (config: BenchmarkConfig, _settings, scope, record, runId) => {
    if (!config.jasna || !runId) throw new Error("缺少 Jasna 任务配置或运行编号");
    let startup: JasnaStartupProgress | undefined;
    const startupProgress = (value: JasnaStartupProgress | undefined) => { startup = value;onStartupProgress?.(value); };
    startupProgress({ stage: "读取 Jasna 配置", detail: "正在准备本次运行参数" });
    const base = config.jasna.config ?? await loadJasnaConfig();
    const state = (base.stateDirectory || base.outputDirectory.replace(/[/\\]$/, "") + "/.jasna-state") + "/test-tasks/" + queueId + "/" + runId;
    const runtime: JasnaConfig = { ...base, stateDirectory: state, outputDirectory: state + "/results" };
    const options = structuredClone(config.jasna.options);
    const cli = { ...options.cli };
    for (const flag of ["--working-directory", "--sd15-steps", "--sd15-strength", "--sd15-seed"]) delete cli[flag];
    const execution = { ...options, cli, operation: "process" as const, sameAsInput: false, fileConflict: "overwrite" as const, outdatedProgress: "start_over" as const };
    const wholeKey = JSON.stringify([base.executable, base.python, jasnaOptionsSignature({ ...execution, preprocess: { mode: "none" } })]);
    const prep=execution.preprocess;
    const regionKey=JSON.stringify([base.executable,base.python,jasnaOptionsSignature({...execution,preprocess:{mode:"regions",context:"regions",
      padding:prep?.padding??96,minimumSize:prep?.minimumSize??512,feather:prep?.feather??32}}),
      inputs.images.map(image=>[image.id,image.sourceHash,inputs.regions.get(image.id)])]);
    const plainRegions=prep?.mode==="regions"&&prep.context!=="grid"&&!prep.smallRegionRetry&&!prep.gridRetry;
    const automatic=execution.detectionMode&&execution.detectionMode!=="off";
    const reuse=automatic||config.jasna.reuseBaseline===false?undefined:prep?.mode==="hybrid"?wholeResults.get(wholeKey):plainRegions&&prep.remosaicFallback?regionResults.get(regionKey):undefined;
    const outcomes = new Map<string, JasnaBatchOutcome>(), jobs: { id: string; input: string; imageRegions?: number[][]; baseline?: JasnaBatchOutcome }[] = [], finished = new Set<string>();
    const startedAt = new Date().toISOString(), started = performance.now();
    const saveArtifact = async (name: string, text: string) => {
      if (isTauri()) await invoke("write_file_bytes", { path: state + "/" + name, contents: Array.from(new TextEncoder().encode(text)) });
    };
    const manifest = { version: 1, queueId, runId, label: config.label, startedAt, configuration: { ...runtime, ...execution, reuseBaseline: config.jasna.reuseBaseline !== false },
      images: inputs.images.map(image => ({ id: image.id, path: inputs.paths.get(image.id), sha256: image.sourceHash, width: image.width, height: image.height, regions: inputs.regions.get(image.id) ?? [] })) };
    await saveArtifact("run.json", JSON.stringify({ ...manifest, status: "running" }, null, 2));
    let completed = 0, firstOutputMs:number|undefined;
    let active: JasnaImageProgress | undefined;
    const imageProgress = (id: string, update: JasnaItemProgress) => {
      const index = indexById.get(id);
      if (index === undefined) return;
      const initial = active?.id === id ? active : { id, name: inputs.images[index].name, index: index + 1,
        total: inputs.images.length, stage: "检测", detail: "" };
      active = updateJasnaImageProgress(initial, update);
      if (startup) startupProgress(undefined);
      onImageProgress?.(active);
    };
    const progress = (id: string, result?: JasnaBatchOutcome, update?: JasnaItemProgress) => {
      if(result&&!result.error&&(result.path||result.paths?.length)&&firstOutputMs===undefined)firstOutputMs=performance.now()-started;
      if (result && !finished.has(id)) { finished.add(id); completed++; }
      if (update) imageProgress(id, update);
      else if (!result) imageProgress(id, { detail: "正在处理图片" });
      if (result && active?.id === id) {
        active = { ...active, stage: result.error ? "失败" : "已完成", detail: result.error || "图片处理完成", step: undefined, steps: undefined };
        onImageProgress?.(active);
      }
      const index = indexById.get(id);
      report({ completed, total: inputs.images.length, detail: index === undefined ? "Jasna" : inputs.images[index].name });
    };
    for (const [index, image] of inputs.images.entries()) {
      signal.throwIfAborted();
      startupProgress({ stage: "校验输入图片", detail: image.name, current: index, total: inputs.images.length, unit: "张" });
      try { await (inputs.verify ?? inputs.read)(image, signal); jobs.push({ id: image.id, input: inputs.paths.get(image.id)!, imageRegions: inputs.regions.get(image.id), baseline: reuse?.get(image.id) }); }
      catch (error) { signal.throwIfAborted(); const value = { error: String(error) }; outcomes.set(image.id, value); progress(image.id, value); }
    }
    let resources:JasnaResourceSummary|undefined;
    const resourceProgress=(value:JasnaResourceSummary)=>{resources=value;recordBenchmarkMetadata(scope,"jasna",{resources:value},runId);};
    const promptId = crypto.randomUUID(), cancel = () => { void cancelJasna(promptId).catch(error => report({ completed, total: inputs.images.length, detail: "停止 Jasna 失败：" + String(error) })); };
    signal.addEventListener("abort", cancel, { once: true });
    let batchFailure: unknown, receiving = true;
    try {
      if (jobs.length) {
        signal.throwIfAborted();
        startupProgress(automatic?{stage:"加载官方v6检测器",detail:"准备自动识别窗口与TensorRT缓存"}:{ stage: "启动官方 Jasna", detail: "等待程序校验和模型初始化" });
        const summary = await measureGameAsync(scope, "processingMs", () => processJasnaBatch(runtime, execution, jobs, promptId, event => {
          if (signal.aborted || !receiving) return;
          if (event.result) outcomes.set(event.id, event.result);
          progress(event.id, event.result, event.progress);
        }, detail => {
          if (signal.aborted || !receiving) return;
          const initializing = parseJasnaStartupProgress(detail);
          if (initializing) startupProgress(initializing);
          else if (!/^官方 Jasna 处理中|^\[\d+\/\d+\] Processing /.test(detail)) {
            // Unrecognized diagnostic lines remain in the raw log, not the startup status.
            if (!startup && active) imageProgress(active.id, { detail });
          }
          report({ completed, total: inputs.images.length, detail });
        },resourceProgress));
        if(summary.resources)resourceProgress(summary.resources);
        if (!signal.aborted) for (const { id, ...result } of summary.items) {
          outcomes.set(id, { ...outcomes.get(id), ...result });
          progress(id, result);
        }
      }
    } catch (error) { batchFailure = error; }
    finally { receiving = false; startupProgress(undefined); signal.removeEventListener("abort", cancel); }
    if (!automatic&&!signal.aborted && (!execution.preprocess || execution.preprocess.mode === "none"))
      wholeResults.set(wholeKey, new Map([...outcomes].filter(([, value]) => !value.error && !value.skipped && !!(value.paths?.length || value.path))));
    if(!automatic&&!signal.aborted&&plainRegions) {
      const saved=regionResults.get(regionKey)??new Map<string,JasnaBatchOutcome>();
      for(const [id,result] of outcomes)if(!result.error&&!result.skipped&&result.paths?.length&&result.contextCrops)
        saved.set(id,result.regionBaseline??result);
      regionResults.set(regionKey,saved);
    }
    let translated = 0, failed = 0, unchangedRegions = 0, changedImages = 0, unchangedImages = 0, changedRegions = 0, totalRegions = 0, reusedWhole = 0, reusedRegions=0, reviewImages = 0, smallRegionRetries = 0, gridRetryRegions = 0, remosaicFallbackRegions = 0;
    let detectionImages=0,detectionBoxes=0,detectionAdded=0,maskTargets=0,maskMatched=0,maskRemosaic=0,maskExpanded=0;
    for (const image of inputs.images) {
      const result = outcomes.get(image.id);
      if (!result && signal.aborted) continue;
      const outputs = result?.paths?.length ? result.paths : result?.path ? [result.path] : [];
      const error = result?.error || (outputs.length ? undefined : String(batchFailure || "Jasna 未返回生成结果"));
      if (error) failed++; else translated++;
      if(result?.detectionOnly&&!error) {
        detectionImages++;detectionBoxes+=result.detection?.finalCount??0;detectionAdded+=result.detection?.addedCount??0;
        const d=result.detection;
        if(d?.maskGuided){maskTargets+=d.targetTotal??0;maskMatched+=d.matchedTargets??0;maskRemosaic+=d.remosaicHits??0;maskExpanded+=d.expandedHits??0;}
        record?.(image.id,{detectionOnly:true,detection:d,category:d?.maskGuided?'Jasna 蒙版检测':'Jasna 检测完成',status:"完成",reason:d?.maskGuided?`蒙版目标 ${d.matchedTargets}/${d.targetTotal} · 重打码 ${d.remosaicHits} · 外扩 ${d.expandedHits} · 未识别 ${d.unresolved} · 定位待复核 ${d.localizationReview??0}`:`仅检测 ${d?.finalCount??0} 框 · 小查询新增 ${d?.addedCount??0} 框 · 待复核`,
          outputs,inputPath:inputs.paths.get(image.id),seed:options.seed,log:result.log});
        continue;
      }
      const repair=result?.repair;
      smallRegionRetries += repair?.attempts?.filter(attempt=>attempt.kind==="small-region").reduce((sum,attempt)=>sum+attempt.regionIndices.length,0) ?? 0;
      gridRetryRegions += repair?.attempts?.filter(attempt=>attempt.kind==="grid-v6").reduce((sum,attempt)=>sum+attempt.regionIndices.length,0) ?? 0;
      remosaicFallbackRegions += repair?.attempts?.filter(attempt=>attempt.kind==="region-remosaic").reduce((sum,attempt)=>sum+attempt.regionIndices.length,0) ?? 0;
      const clean = inputs.cleanIds?.has(image.id);
      const review = clean ? result?.unchanged !== true : !!repair || result?.unchanged === true;
      if (!error) {
        changedImages += Number(result?.unchanged === false);unchangedImages += Number(result?.unchanged === true);
        changedRegions += repair?.changed ?? 0;totalRegions += repair?.total ?? 0;reusedWhole += Number(result?.baselineReused === true);
        reusedRegions+=Number(result?.regionBaselineReused===true);
        reviewImages += Number(review);
      }
      if (!error && repair) unchangedRegions += repair.total - repair.changed;
      const reason=clean ? result?.unchanged ? "无码对照，原样输出" : "无码对照有像素改动，待复核"
        : repair ? jasnaRepairSummary(repair) : result?.unchanged ? "结果未改动，待复核" : undefined;
      record?.(image.id, { category: error ? "Jasna 失败" : review ? "Jasna 待复核" : clean ? "无码对照保持" : "Jasna 运行完成", status: error ? "失败" : "完成", reason: error || reason,
        outputs, inputPath: inputs.paths.get(image.id), seed: options.seed, log: result?.log, repair });
    }
    const elapsedMs=performance.now()-started;
    const throughput={processedImagesPerSecond:elapsedMs>0?translated*1000/elapsedMs:null,firstOutputMs};
    recordBenchmarkMetadata(scope,"jasna",{resources,throughput},runId);
    await saveArtifact("official.log", [...outcomes].map(([id, result]) => "=== " + id + " ===\n" + (result.log || result.error || "")).join("\n\n"));
    await saveArtifact("run.json", JSON.stringify({ ...manifest, endedAt: new Date().toISOString(), elapsedMs, throughput,
      status: signal.aborted ? "stopped" : failed ? "failed" : "done", translated, failed, resources,
      outcomeCounts: { maskTargets,maskMatched,maskRemosaic,maskExpanded,detectionImages,detectionBoxes,detectionAdded,changedImages, unchangedImages, changedRegions, totalRegions, reviewImages, reusedWhole, reusedRegions, smallRegionRetries, gridRetryRegions, remosaicFallbackRegions }, results: Object.fromEntries(outcomes) }, null, 2));
    signal.throwIfAborted();
    return { translated, failed, resources, throughput, summary: maskTargets?`蒙版检测 ${maskMatched}/${maskTargets} · 重打码补回 ${maskRemosaic} · 外扩补回 ${maskExpanded} · 待复核 ${maskTargets-maskMatched}`:detectionImages?`检测完成 ${detectionImages} 张 · 检出 ${detectionBoxes} 框 · 小查询新增 ${detectionAdded} 框 · 失败 ${failed} 张 · 待复核`:"执行完成 " + translated + " 张 · RGB有改动 " + changedImages + " 张 · 原样输出 " + unchangedImages + " 张"
      + (totalRegions ? ` · 框内有改动 ${changedRegions}/${totalRegions} 个` : "")
      + (unchangedRegions ? " · 未改动框 " + unchangedRegions + " 个" : "")
      + (smallRegionRetries ? " · 小区域256补检 " + smallRegionRetries + " 框" : "")
      + (gridRetryRegions ? " · 网格v6补检 " + gridRetryRegions + " 框" : "")
      + (remosaicFallbackRegions ? " · 已有框重打码补检 " + remosaicFallbackRegions + " 框" : "")
      + (reusedRegions ? " · 已有框首轮复用 " + reusedRegions + " 张（复用部分不计模型耗时）" : "")
      + (reviewImages ? " · 待复核 " + reviewImages + " 张" : "")
      + " · 整图复用 " + reusedWhole + " 张（复用部分不计模型耗时）" };
  };
}
