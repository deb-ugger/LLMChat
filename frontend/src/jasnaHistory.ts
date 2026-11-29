import { isJasnaImage, jasnaCliFields, jasnaFieldEnabled, jasnaFieldValue, type JasnaOptions } from "./jasna";
import type { JasnaSession } from "./jasnaSession";
import { getJasnaPreprocess, jasnaEffectivePreprocess } from "./jasnaPreprocess";

export type JasnaOutputRecord = { id: string; input: string; path: string; createdAt?: number; seed?: number; generationSeed?:number; seconds?:number; batchSize?:number;
  configuration?: JasnaOptions; source: "queue" | "interactive"; legacy?: boolean; previewKey?:string; previewPath?:string };

const represented = new Set(["--sd15-steps", "--sd15-strength", "--sd15-seed", "--restoration-model-name", "--secondary-restoration"]);
export function jasnaPreviewParameters(options:JasnaOptions) {
  const value=(flag:string)=>jasnaFieldValue(jasnaCliFields.find(field=>field.flag===flag)!,options);
  return {steps:Number(options.cli?.["--sd15-steps"]??options.steps),strength:Number(options.cli?.["--sd15-strength"]??options.strength),
    seed:Number(options.cli?.["--sd15-seed"]??options.seed),model:value("--image-restoration-model-name"),freeu:value("--sd15-freeu"),
    detector:value("--detection-model"),detectorPath:value("--detection-model-path"),threshold:Number(value("--detection-score-threshold")),fp16:value("--fp16"),
    ...(jasnaEffectivePreprocess(options.preprocess)?{preprocess:jasnaEffectivePreprocess(options.preprocess)}:{})};
}
export function snapshotJasnaConfiguration(options: JasnaOptions, input: string): JasnaOptions {
  const result = structuredClone(options), image = isJasnaImage(input);
  if(image)result.preprocess=getJasnaPreprocess(result.preprocess);
  result.fileConflict ??= "auto_rename"; result.outdatedProgress ??= "ask";
  result.sameAsInput ??= false; result.decoder ??= "auto"; result.operation ??= "process";
  const cli = { ...result.cli };
  result.steps = Number(cli["--sd15-steps"] ?? result.steps);
  result.strength = Number(cli["--sd15-strength"] ?? result.strength);
  result.seed = Number(cli["--sd15-seed"] ?? result.seed);
  result.model = String(cli["--restoration-model-name"] ?? result.model);
  result.secondary = String(cli["--secondary-restoration"] ?? result.secondary);
  for (const flag of represented) delete cli[flag];
  result.cli = cli;
  for (const field of jasnaCliFields) {
    if (represented.has(field.flag) || !jasnaFieldEnabled(field, result)) continue;
    if (field.scope !== "common" && field.scope !== "folder" && field.scope !== (image ? "image" : "video")) continue;
    const value = jasnaFieldValue(field, result);
    if (value !== "") cli[field.flag] = typeof value === "number" ? String(value) : value;
  }
  return result;
}

export function createJasnaOutputRecords(input: string, paths: string[], options: JasnaOptions | undefined,
  source: JasnaOutputRecord["source"] = "queue", createdAt: number | undefined = Date.now(), legacy = false, seconds?:number): JasnaOutputRecord[] {
  const image = isJasnaImage(input);
  const configuration = options ? legacy ? structuredClone(options) : snapshotJasnaConfiguration(options, input) : undefined;
  const seed = configuration ? image ? configuration.seed : configuration.model.startsWith("ltx")
    ? Number(configuration.cli?.["--ltx-seed"] ?? jasnaCliFields.find(field => field.flag === "--ltx-seed")!.default) : undefined : undefined;
  const outputs = [...new Set(paths.filter(Boolean))];
  return outputs.map((path, index) => {
    const actualSeed=seed === undefined ? undefined : seed + (image ? index : 0);
    const individual=configuration && structuredClone(configuration);
    if(image && individual && actualSeed !== undefined) {
      individual.seed=actualSeed;
    }
    return {id:crypto.randomUUID(), input, path, createdAt:legacy?undefined:createdAt, source, legacy,
      seed:actualSeed,generationSeed:image?seed:undefined,configuration:individual,seconds,batchSize:outputs.length};
  });
}

export function restoreJasnaHistory(session?: JasnaSession | null): JasnaOutputRecord[] {
  if (session?.history) return session.history;
  return (session?.items ?? []).filter(item => item.state === "done" && item.kind !== "benchmark")
    .flatMap(item => createJasnaOutputRecords(item.input, item.outputs?.length ? item.outputs : item.output ? [item.output] : [], item.configuration, "queue", undefined, true, item.seconds));
}

export function rememberJasnaPreview(records:JasnaOutputRecord[],candidate:{input:string;path:string;cacheKey:string;configuration:JasnaOptions;generationSeed?:number;seconds?:number;batchSize?:number},savedPath?:string) {
  const existing=records.find(record=>record.source==="interactive" && record.previewKey===candidate.cacheKey);
  if(existing) return savedPath && existing.path!==savedPath
    ? records.map(record=>record.id===existing.id?{...record,path:savedPath}:record) : records;
  const [record]=createJasnaOutputRecords(candidate.input,[savedPath ?? candidate.path],candidate.configuration,"interactive",undefined,false,candidate.seconds);
  return [{...record,batchSize:candidate.batchSize ?? record.batchSize,generationSeed:candidate.generationSeed ?? record.generationSeed,previewKey:candidate.cacheKey,previewPath:candidate.path},...records];
}

export function forgetJasnaPreview(records:JasnaOutputRecord[],cacheKey:string) {
  return records.filter(record=>!(record.source==="interactive" && record.previewKey===cacheKey && record.path===record.previewPath));
}

