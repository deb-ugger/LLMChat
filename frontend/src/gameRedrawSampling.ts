export type RedrawSampling = { current: number; total: number; stepsPerSecond?: number };

export function createRedrawSamplingTracker(now = () => performance.now()) {
  let previous: { detail: string; at: number; sampling: RedrawSampling } | undefined;

  return (detail: string) => {
    const match = / · 采样 (\d+) \/ (\d+)$/.exec(detail);
    const current = match ? Number(match[1]) : 0;
    const total = match ? Number(match[2]) : 0;
    if (!match || !total || current > total) {
      previous = undefined;
      return;
    }
    const region = detail.slice(0, match.index);
    const earlier = previous?.detail === region && previous.sampling.total === total ? previous : undefined;
    if (earlier?.sampling.current === current) return earlier;

    const at = now();
    const stepsPerSecond = earlier && current > earlier.sampling.current && at > earlier.at
      ? (current - earlier.sampling.current) * 1000 / (at - earlier.at) : undefined;
    previous = { detail: region, at, sampling: { current, total, stepsPerSecond } };
    return previous;
  };
}
