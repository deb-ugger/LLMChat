import { blobSha256Hex } from "./fileFingerprint";
import { waitForOcrJob } from "./ocr/runtime";

/** Exact image bytes plus processing profile; bounded and never caches failures. */
export class ImageRecognitionCache<T> {
  private values = new Map<string, { result: Promise<T>; owner?: AbortSignal }>();

  async run(image: Blob, profile: string, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    const key = profile + ":" + await blobSha256Hex(image);
    for (;;) {
      signal.throwIfAborted();
      let entry = this.values.get(key);
      const shared = entry !== undefined && !entry.owner?.aborted;
      if (entry) this.values.delete(key);
      if (!entry || !shared) entry = { result: waitForOcrJob(work, signal), owner: signal };
      this.values.set(key, entry);
      if (this.values.size > 256) this.values.delete(this.values.keys().next().value!);

      const { result, owner } = entry;
      try {
        const value = await (shared && owner ? waitForOcrJob(() => result, signal) : result);
        entry.owner = undefined;
        signal.throwIfAborted();
        return structuredClone(value);
      } catch (error) {
        // A waiter can leave without invalidating the worker or other waiters.
        if (shared && signal.aborted) throw error;
        if (this.values.get(key) === entry) this.values.delete(key);
        // Re-elect a live worker only when the original owner was disposed.
        if (!shared || !owner?.aborted) throw error;
      }
    }
  }
}
