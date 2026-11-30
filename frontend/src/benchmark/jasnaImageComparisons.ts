import type { BenchmarkResult } from "../gameTextBenchmark";
import type { ImageBenchmarkDetails, ImageBenchmarkInput, ImageBenchmarkOutcome } from "./imageBenchmarkHistory";
import { latestJasnaRuns } from "./jasnaRunHistory";

export type JasnaComparisonArchive={run:BenchmarkResult;details?:ImageBenchmarkDetails;error?:string};
export type JasnaComparisonResult={id:string;run:BenchmarkResult;path?:string;seed?:number;outcome?:ImageBenchmarkOutcome;sample?:ImageBenchmarkInput;error?:string};
export type JasnaImageComparison={id:string;sample:ImageBenchmarkInput;source?:string;results:JasnaComparisonResult[]};
const identity=(sample:ImageBenchmarkInput)=>JSON.stringify([sample.sourceHash,sample.id]);

export function latestJasnaArchives(archives:readonly JasnaComparisonArchive[]):JasnaComparisonArchive[] {
  const byRun=new Map(archives.map(archive=>[archive.run,archive]));
  return latestJasnaRuns(archives.map(archive=>archive.run)).map(run=>byRun.get(run)!);
}

export function buildJasnaImageComparisons(archives:readonly JasnaComparisonArchive[]):JasnaImageComparison[] {
  const images=new Map<string,JasnaImageComparison>();
  const ordered=latestJasnaArchives(archives).sort((a,b)=>a.run.round-b.run.round||Number(a.run.performance.benchmark?.batchIndex??0)-Number(b.run.performance.benchmark?.batchIndex??0));
  const lookups=ordered.map(archive=>{
    const rows=new Map<string,{sample:ImageBenchmarkInput;outcome?:ImageBenchmarkOutcome}>();
    archive.details?.samples.forEach((sample,index)=>{
      const key=identity(sample),outcome=archive.details!.results[index];
      rows.set(key,{sample,outcome});
      if(!images.has(key))images.set(key,{id:key,sample,source:outcome?.inputPath,results:[]});
      else if(!images.get(key)!.source&&outcome?.inputPath)images.get(key)!.source=outcome.inputPath;
    });
    return rows;
  });
  for(const image of images.values())ordered.forEach((archive,index)=>{
    const row=lookups[index].get(image.id),outcome=row?.outcome;
    const outputs=outcome?.outputs?.length?outcome.outputs:[undefined];
    outputs.forEach((path,variant)=>image.results.push({id:(archive.run.performance.taskId??index)+":"+variant,run:archive.run,path,
      seed:outcome?.seed===undefined?undefined:outcome.seed+variant,outcome,sample:row?.sample,
      error:path?undefined:archive.error||outcome?.reason||(row?"尚无生成结果":"本次配置没有这张图片的结果")}));
  });
  return [...images.values()];
}
