import type { BenchmarkResult } from "../gameTextBenchmark";

/** A resume attempt replaces the earlier attempt in the same queue/round/configuration slot. */
export function latestJasnaRuns(runs:readonly BenchmarkResult[]):BenchmarkResult[] {
  const latest=new Map<string,BenchmarkResult>();
  const ordered=runs.map((run,index)=>({run,index,time:run.performance.beginTime||run.performance.endedAt||""}))
    .sort((a,b)=>a.time.localeCompare(b.time)||a.index-b.index);
  for(const {run,index} of ordered) {
    const metadata=run.performance.benchmark,slot=metadata?.batchIndex;
    const configId=(metadata?.config as {id?:string}|undefined)?.id;
    const identity=typeof slot==="number"&&Number.isInteger(slot)&&slot>=0?["slot",slot]
      :typeof configId==="string"&&configId?["config",configId]:["run",run.performance.taskId??index];
    latest.set(JSON.stringify([metadata?.queueId,run.round,identity]),run);
  }
  return [...latest.values()];
}
