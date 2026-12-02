import { benchmarkRunner, type BenchmarkSnapshot } from "./benchmarkRunner";

export type QueueControlCommand = "benchmark-start-queue" | "benchmark-pause-queue";
export type TaskControlCommand = "benchmark-start" | "benchmark-stop" | "benchmark-remove";
export function controlBenchmarkQueue(command: QueueControlCommand | TaskControlCommand, taskId?: string) {
  if (command === "benchmark-start-queue") return benchmarkRunner.startQueue();
  if (command === "benchmark-pause-queue") return benchmarkRunner.pauseQueue();
  if (!taskId) throw new Error("缺少测试任务编号");
  if (command === "benchmark-start") return benchmarkRunner.start(taskId);
  if (command === "benchmark-stop") return benchmarkRunner.stop(taskId);
  return benchmarkRunner.remove(taskId);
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
