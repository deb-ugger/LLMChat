export type QueueActivity = {
  online: boolean;
  running?: readonly unknown[];
  waiting?: readonly unknown[];
};

// Both ComfyUI views own their subscriptions. A hidden window keeps no timer.
export function watchComfyQueue(
  refresh: (current: () => boolean) => Promise<QueueActivity | null>,
) {
  let stopped = false;
  let pending = false;
  let requested = false;
  let timer: number | undefined;
  const current = () => !stopped && !document.hidden;

  async function poll() {
    window.clearTimeout(timer);
    if (!current()) return;
    if (pending) {
      requested = true;
      return;
    }
    pending = true;
    requested = false;
    try {
      const queue = await refresh(current);
      if (!current()) return;
      const busy = queue?.running?.length || queue?.waiting?.length;
      const delay = busy ? 3000 : queue?.online ? 10000 : 15000;
      timer = window.setTimeout(poll, requested ? 0 : delay);
    } finally {
      pending = false;
    }
  }
  document.addEventListener("visibilitychange", poll);
  void poll();
  return () => {
    stopped = true;
    window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", poll);
  };
}
