export type JasnaResourceStats = { average:number|null; peak:number|null; minimum:number|null; samples:number; observedMs:number };
export type JasnaResourceGpu = { index:number; name:string; uuid:string; totalBytes:number|null; metrics:Record<string,JasnaResourceStats> };
export const jasnaMeasuredStages = [
  ["officialProcess", "官方进程总时长"],
  ["officialStartup", "启动至首个处理标记"],
  ["officialProcessing", "首个处理标记至进程退出"],
  ["cropPreparation", "裁块准备"],
  ["pasteback", "回贴与写出"],
] as const;
type JasnaMeasuredStage = typeof jasnaMeasuredStages[number][0];
export type JasnaResourceSummary = { version:1; status:string; startedAt?:number; endedAt?:number; elapsedMs?:number;
  intervalMs?:number; officialCalls?:number; processingObserved?:boolean; samples:number; rootPid?:number; scope?:string; systemMemoryTotalBytes?:number; logicalCpuCount?:number;
  metrics:Record<string,JasnaResourceStats>; gpus:JasnaResourceGpu[];
  phases?:Record<string,{samples:number;metrics:Record<string,JasnaResourceStats>}>;
  stageTimings?:Partial<Record<JasnaMeasuredStage,{count:number;elapsedMs:number}>>; stageTimingsPath?:string;
  issues?:Record<string,string>; summaryPath?:string; timelinePath?:string };

export function readJasnaResources(value:unknown):JasnaResourceSummary|undefined {
  if(!value||typeof value!=="object")return;
  const result=value as JasnaResourceSummary;
  return result.version===1&&result.metrics&&Array.isArray(result.gpus)?result:undefined;
}
export function resourceBytes(value:number|null|undefined) {
  if(value==null||!Number.isFinite(value)||value<0)return "未采样";
  if(value>=1024**3)return (value/1024**3).toFixed(2)+" GiB";
  if(value>=1024**2)return (value/1024**2).toFixed(1)+" MiB";
  if(value>=1024)return (value/1024).toFixed(1)+" KiB";
  return Math.round(value)+" B";
}
export function resourcePercent(value:number|null|undefined) {
  return value==null||!Number.isFinite(value)||value<0?"未采样":value.toFixed(1)+"%";
}
export const resourceTaskMetrics = [
  ["processWorkingSetBytes","任务物理内存（RSS）","bytes"],
  ["processPrivateBytes","任务专用提交内存","bytes"],
  ["processDedicatedGpuBytes","任务专用显存（各GPU合计）","bytes"],
  ["processSharedGpuBytes","任务共享GPU内存","bytes"],
  ["processCpuPercent","任务CPU占用（全机归一）","percent"],
  ["processGpuPercent","任务最忙GPU引擎","percent"],
  ["processComputePercent","任务Compute引擎","percent"],
  ["processIoReadBytesPerSec","任务I/O读取","rate"],
  ["processIoWriteBytesPerSec","任务I/O写入","rate"],
  ["systemCpuPercent","整机CPU占用","percent"],
  ["systemMemoryUsedBytes","整机已用内存","bytes"],
  ["systemMemoryAvailableBytes","整机可用内存","bytes"],
] as const;
export function resourceValue(value:number|null|undefined,unit:string) {
  if(unit==="bytes"||unit==="rate"){const text=resourceBytes(value);return unit==="rate"&&text!=="未采样"?text+"/s":text;}
  if(unit==="percent")return resourcePercent(value);
  return value==null||!Number.isFinite(value)?"未采样":value.toFixed(1)+(unit==="temperature"?" °C":unit==="power"?" W":"");
}
export function resourcePair(stats:JasnaResourceStats|undefined,unit="bytes") {
  return !stats?.samples?"未采样":resourceValue(stats.average,unit)+" / "+resourceValue(stats.peak,unit);
}
export function resourcePhaseLabel(phase:string) {
  return ({preparing:"准备输入",initializing:"官方启动与模型加载",processing:"图片处理",postprocessing:"结果回贴与收尾"} as Record<string,string>)[phase]??phase;
}

export function resourceThroughput(value:unknown) {
  if(!value||typeof value!=="object")return "未记录";
  const data=value as {processedImagesPerSecond?:number;firstOutputMs?:number};
  const rate=data.processedImagesPerSecond,first=data.firstOutputMs;
  return (typeof rate==="number"&&Number.isFinite(rate)?rate.toFixed(2)+" 张/秒":"未记录")+" · 首张 "+
    (typeof first==="number"&&Number.isFinite(first)?(first/1000).toFixed(1)+" 秒":"未记录");
}
