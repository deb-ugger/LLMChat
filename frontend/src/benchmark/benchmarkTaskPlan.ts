
import type { BenchmarkInput, BenchmarkRequest } from "./benchmarkRunner";
import type { MosaicSettings } from "../gameMosaic";
import { normalizeMosaicScreening, type MosaicScreening } from "../gameMosaicScreening";
import type { BenchmarkConfig } from "../gameTextBenchmark";
import { validateMosaicLocalModels } from "../gameMosaicCandidateInputs";
import { readJasnaPresetFile } from "../jasnaPresets";
import { readBenchmarkReviewSamples } from "./benchmarkTextReviewInput";
import { benchmarkLocalEndpoint } from "./benchmarkLocalEndpoint";
import { gameReviewSampleRates } from "../gameTextSemantics";

export function readJasnaTaskConfigs(raw: string, current: BenchmarkInput["current"]): BenchmarkConfig[] {
  const presets = readJasnaPresetFile(JSON.parse(raw));
  if (presets.length > 100) throw new Error("一次最多导入 100 组 Jasna 测试配置");
  const { modelIds: _modelIds, mosaic: _mosaic, jasna: _jasna, ...defaults } = current;
  return presets.map(preset => ({
    ...structuredClone(defaults), id: crypto.randomUUID(), label: preset.name, enabled: true,
    models: { text: { id: "", lanes: 1 }, dialogue: { id: "", lanes: 1 }, names: { id: "", lanes: 1 } },
    jasna: { options: preset.options },
  }));
}

export function readTextTaskPlan(raw: string, scope: string, current: BenchmarkInput["current"],
  configuredModels: readonly string[]): BenchmarkRequest[] {
  const file = JSON.parse(raw) as { kind?: string; version?: number; step?: unknown; samples?: unknown[]; reviewSamples?: unknown;
    tasks?: { name?: string; model?: string; lanes?: number; rounds?: number; ollama?: boolean;
      semanticReview?: unknown; reviewModel?: unknown; reviewSamplePercent?: unknown; step?: unknown; localApiUrl?: unknown }[] } | null;
  if (file?.kind !== "llmchat-text-test-plan" || file.version !== 1 ||
    !Array.isArray(file.tasks) || !file.tasks.length || file.tasks.length > 24)
    throw new Error("正文测试配置单须为版本 1，并包含 1 至 24 个任务");
  const samples = file.samples;
  const reviewSamples = readBenchmarkReviewSamples(file.reviewSamples);
  if (reviewSamples && samples !== undefined) throw new Error("samples 与 reviewSamples 只能指定一种");
  if (samples !== undefined && (!Array.isArray(samples) || !samples.length || samples.length > 1000 ||
    samples.some(sample => typeof sample !== "string" || !sample.trim() || sample.length > 2000)))
    throw new Error("固定样本须包含 1 至 1000 条非空文本，每条最多 2000 字符");
  const { modelIds: _ids, mosaic: _mosaic, jasna: _jasna, ...defaults } = current;
  return file.tasks.map((task, index) => {
    const lanes = task?.lanes ?? 1, rounds = task?.rounds ?? 1;
    if (!task || typeof task.name !== "string" || !task.name.trim() ||
      typeof task.model !== "string" || !task.model.trim() ||
      ![1, 2, 4].includes(lanes) || !Number.isInteger(rounds) || rounds < 1 || rounds > 100 ||
      (task.ollama !== undefined && typeof task.ollama !== "boolean"))
      throw new Error("第 " + (index + 1) + " 项的名称、模型、并发或轮次无效");
    const model = task.model.trim();
    const localApiUrl = benchmarkLocalEndpoint(task.localApiUrl);
    if (localApiUrl && task.ollama) throw new Error("测试地址覆盖使用已配置模型及 OpenAI 兼容接口，请关闭直接 Ollama 模式");
    if (!task.ollama && !configuredModels.includes(model)) throw new Error("配置单中的模型不可用：" + model);
    if (reviewSamples && (lanes !== 1 || task.semanticReview === false || task.reviewModel !== undefined && task.reviewModel !== model))
      throw new Error("初译复核使用 task.model 作为复核模型，请求并发须为 1，并保持语义复核开启");
    if (task.semanticReview !== undefined && typeof task.semanticReview !== "boolean")
      throw new Error("semanticReview 须为布尔值");
    const reviewModel = reviewSamples ? model : typeof task.reviewModel === "string" ? task.reviewModel.trim() : "";
    const rate = task.reviewSamplePercent;
    if (rate !== undefined && (!reviewModel || typeof rate !== "number" || !gameReviewSampleRates.includes(rate)))
      throw new Error("抽检比例需要复核模型，取值为 " + gameReviewSampleRates.join("、"));
    if (task.reviewModel !== undefined && !reviewModel) throw new Error("reviewModel 须为已配置的模型名称");
    if (task.semanticReview === false && reviewModel) throw new Error("关闭语义复核时不能指定 reviewModel");
    if (task.semanticReview === true || reviewModel) {
      if ([file.step, task.step].some(step => step !== undefined && step !== "translate") || task.ollama)
        throw new Error("语义复核仅用于通过工程模型配置运行的正文翻译，不能用于文本筛选或直接 Ollama 模式");
      if (!reviewModel) throw new Error("启用语义复核须明确指定 reviewModel");
      if (!configuredModels.includes(reviewModel)) throw new Error("配置单中的复核模型不可用：" + reviewModel);
    }
    const config: BenchmarkConfig = {
      ...structuredClone(defaults), id: crypto.randomUUID(), label: task.name.trim(), enabled: true,
      models: { text: { id: model, lanes }, dialogue: { id: "", lanes }, names: { id: "", lanes } },
      localOllama: task.ollama, semanticReview: !!reviewModel, reviewModel: reviewModel || undefined, sceneAware: false,
      reviewSamplePercent: rate ?? 0,
      localApiUrl,
      ...(samples || reviewSamples ? { source: "ja", target: "zh-CN", wrap: "keep" as const, includeContext: false, skipTarget: false, glossary: [] } : {}),
    };
    return { scope, step: "translate", configs: [config], rounds, textSamples: samples as string[] | undefined,
      ...(reviewSamples ? { reviewSamples } : {}),
      ...(reviewModel || localApiUrl ? { localIpcOnly: true } : {}) };
  });
}

type Source = "dataset-all" | "project-initial-snapshot";
type ConfigRow = {
  name?: string; detector?: "anime" | "grid"; lanes?: number;
  screenModel?: string; candidateModel?: string; reviewModel?: string;
  screening?: Partial<MosaicScreening>;
};

export function readMosaicTaskPlan(raw: string, scope: string, current: BenchmarkInput["current"],
  mosaic: MosaicSettings, installedModels: readonly string[]): BenchmarkRequest[] {
  const file = JSON.parse(raw) as {
    version?: number; dataset?: string;
    tasks?: { step?: "mosaicScreen" | "mosaicRefine"; source?: Source; rounds?: number; configs?: ConfigRow[] }[];
  } | null;
  if ((file?.version !== 1 && file?.version !== 2 && file?.version !== 3 && file?.version !== 4) || !Array.isArray(file.tasks) || file.tasks.length < 1 || file.tasks.length > 24)
    throw new Error("配置单须为版本 1 至 4，并包含 1 至 24 个测试任务");
  const version = file.version;
  const dataset = typeof file.dataset === "string" ? file.dataset.trim() : "";
  if (!dataset || !/[\\/]manifest\.json$/i.test(dataset))
    throw new Error("配置单须提供数据集 manifest.json 的路径");
  const { modelIds: _modelIds, ...defaults } = current;
  const verifyModel = (name: string | undefined) => {
    if (typeof name !== "string" || !installedModels.includes(name))
      throw new Error("配置单中的模型不可用：" + String(name ?? "未填写"));
    return name;
  };
  return file.tasks.map((task, index) => {
    if (!task || (task.step !== "mosaicScreen" && task.step !== "mosaicRefine"))
      throw new Error("第 " + (index + 1) + " 项的测试步骤无效");
    const step = task.step;
    const screen = step === "mosaicScreen";
    if (task.source !== (screen ? "dataset-all" : "project-initial-snapshot"))
      throw new Error("第 " + (index + 1) + " 项的样本来源无效");
    const rounds = task.rounds ?? 1;
    if (!Number.isInteger(rounds) || rounds < 1 || rounds > 100 ||
        !Array.isArray(task.configs) || task.configs.length < 1 || task.configs.length > 100)
      throw new Error("第 " + (index + 1) + " 项的循环轮次或配置数量无效");
    const configs = task.configs.map((config): BenchmarkConfig => {
      if (!config || typeof config.name !== "string" || !config.name.trim()) throw new Error("配置名称不能为空");
      const lanes = config.lanes ?? 2;
      if (![1, 2, 4].includes(lanes)) throw new Error("并发只接受 1、2 或 4");
      const detector = config.detector ?? "anime";
      if (detector !== "anime" && detector !== "grid") throw new Error("初筛检测器无效");
      const screening = config.screening;
      if (version >= 2 && screen && screening === undefined) throw new Error("版本 2 及以上的初筛配置须明确提供 screening 参数");
      if (screening !== undefined && (!screening || typeof screening !== "object" || Array.isArray(screening) ||
          (screening.localZoom !== undefined && typeof screening.localZoom !== "boolean") ||
          (screening.modelConcurrency !== undefined && ![1, 2, 4].includes(screening.modelConcurrency)) ||
          [screening.presenceThreshold, screening.boxThreshold].some(value => value !== undefined &&
            (typeof value !== "number" || !Number.isFinite(value) || value < 0.05 || value > 0.95))))
        throw new Error("初筛阈值须为 0.05 至 0.95，ONNX 推理路数须为 1、2 或 4，局部放大须为布尔值");
      if (version >= 4 && screen && screening?.modelConcurrency === undefined) throw new Error("版本 4 的初筛配置须明确提供 ONNX 推理路数");
      validateMosaicLocalModels(screening?.localModels);
      if (screening?.localModels && (version < 3 || detector !== "anime")) throw new Error("本地 ONNX 模型需要版本 3 的分类＋定位配置");
      const settings = { ...mosaic, detector, screening: normalizeMosaicScreening(screening ?? mosaic.screening), selection: screen ? "all" as const : "checked" as const, sampleLimit: 0 };
      return {
        ...defaults, id: crypto.randomUUID(), label: config.name.trim(), enabled: true,
        models: { text: { id: "", lanes }, dialogue: { id: "", lanes: 1 }, names: { id: "", lanes: 1 } },
        mosaic: screen
          ? { ...settings, concurrency: lanes, screenVisionModel: config.screenModel === undefined ? undefined : verifyModel(config.screenModel) }
          : { ...settings, refineConcurrency: lanes, refineModel: verifyModel(config.candidateModel), refineGuardModel: verifyModel(config.reviewModel) },
      };
    });
    return { scope, step, configs, rounds, priority: index === 0, sampleLimit: 0,
      sampleSetPath: screen ? dataset : undefined, referenceSampleSetPath: dataset };
  });
}
