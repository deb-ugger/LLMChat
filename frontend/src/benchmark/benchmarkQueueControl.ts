import { benchmarkRunner, type BenchmarkSnapshot } from "./benchmarkRunner";

export type QueueControlCommand = "benchmark-start-queue" | "benchmark-pause-queue";
export function controlBenchmarkQueue(command: QueueControlCommand) {
  return command === "benchmark-start-queue" ? benchmarkRunner.startQueue() : benchmarkRunner.pauseQueue();
}
export function benchmarkQueueAvailability(snapshot: BenchmarkSnapshot) {
  const resumable = snapshot.jobs.some(job => !job.needsProject &&
    (job.status === "待开始" || job.status === "已暂停" || (!snapshot.running && job.status === "等待")));
  return {
    canStart: !snapshot.stopping && resumable,
    canPause: !snapshot.stopping && (snapshot.running || snapshot.jobs.some(job => job.status === "运行中")),
    startReason: snapshot.stopping ? "正在保存并暂停测试" : resumable ? undefined : "没有可开始或恢复的测试任务",
  };
}
