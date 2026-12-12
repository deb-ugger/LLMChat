// Save complete blocks separately. Only the complete response is visible
// to the inference worker under the original URL.
const blockSize = 8 * 1024 * 1024;
const partUrl = (url: string, offset: number) => url + "?llmchat-block=" + offset;

type Progress = (loaded: number, total: number, resumed?: boolean) => void;

export async function downloadModelFile(cache: Cache, url: string, signal: AbortSignal, progress: Progress) {
  const timeout = new AbortController();
  const combined = AbortSignal.any([signal, timeout.signal]);
  // Only count time spent awaiting the network. Large local cache writes
  // and replay of already downloaded bytes must not consume this deadline.
  async function network<T>(read: () => Promise<T>) {
    const timer = setTimeout(() => timeout.abort(), 60000);
    try {
      return await read();
    } catch (error) {
      if (timeout.signal.aborted && !signal.aborted) throw new Error("模型下载 60 秒未收到数据，可继续下载");
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  await transfer(cache, url, combined, progress, network);
}

async function transfer(cache: Cache, url: string, signal: AbortSignal, progress: Progress,
  network: <T>(read: () => Promise<T>) => Promise<T>) {
  let offset = 0, total = 0, tag = "";
  const discard = async () => {
    if (url.endsWith(".onnx")) {
      // A missing block or a changed revision may have left a detached suffix.
      const keys = await cache.keys(url, { ignoreSearch: true });
      await Promise.all(keys.filter(key => key.url.startsWith(url + "?llmchat-block=")).map(key => cache.delete(key)));
    }
    offset = 0;
  };
  while (true) {
    signal.throwIfAborted();
    const key = partUrl(url, offset);
    const part = await cache.match(key);
    if (!part) break;
    if (part.body) void part.body.cancel().catch(() => {});
    const version = part.headers.get("etag");
    const size = Number(part.headers.get("x-total"));
    if (!version || !Number.isSafeInteger(size) || size <= offset + blockSize ||
        (offset > 0 && (tag !== version || total !== size))) break;
    tag = version;
    total = size;
    offset += blockSize;
  }
  const fetchFile = (start: number) => network(() => fetch(url, {
    signal, headers: start ? { Range: "bytes=" + start + "-" } : {},
  }));
  let response = await fetchFile(offset);
  if (offset) {
    // A changed revision or ignored Range must never mix old and new weights.
    const expected = "bytes " + offset + "-" + (total - 1) + "/" + total;
    if (response.status === 416 || (response.status === 206 &&
        (response.headers.get("etag") !== tag || response.headers.get("content-range") !== expected))) {
      await response.body?.cancel();
      await discard();
      response = await fetchFile(0);
    } else if (response.status === 200) {
      await discard();
    }
  }
  const file = url.slice(url.lastIndexOf("/") + 1);
  if (response.status !== (offset ? 206 : 200) || !response.body) {
    await response.body?.cancel();
    throw new Error(`下载 ${file} 失败（HTTP ${response.status}）`);
  }
  const encoded = response.headers.get("content-encoding");
  if (!offset) {
    tag = response.headers.get("etag") || "";
    total = encoded && encoded !== "identity" ? 0 : Number(response.headers.get("content-length")) || 0;
  }
  // Browsers may hide compression headers on cross-origin JSON responses.
  const binary = url.endsWith(".onnx");
  const checkpoint = binary && total > blockSize && /^"[^"]+"$/.test(tag);
  const reader = response.body.getReader();
  let loaded = offset, replay = 0, used = 0;
  let buffer = checkpoint ? new Uint8Array(blockSize) : undefined;
  if (offset) progress(loaded, total, true);
  async function pull(controller: ReadableStreamDefaultController<Uint8Array>) {
    signal.throwIfAborted();
    if (replay < offset) {
      const key = partUrl(url, replay);
      const part = await cache.match(key);
      const bytes = await part?.arrayBuffer();
      if (bytes?.byteLength !== blockSize || part?.headers.get("etag") !== tag) {
        await discard();
        throw new Error("模型下载分块已失效，请重新下载");
      }
      replay += blockSize;
      controller.enqueue(new Uint8Array(bytes));
      return;
    }
    const { done, value } = await network(() => reader.read());
    signal.throwIfAborted();
    if (done) {
      if (!loaded || (binary && total && loaded !== total)) throw new Error(`模型文件不完整：${file}`);
      progress(loaded, loaded);
      controller.close();
      return;
    }
    if (buffer) {
      for (let start = 0; start < value.length;) {
        const count = Math.min(blockSize - used, value.length - start);
        buffer.set(value.subarray(start, start + count), used);
        start += count;
        used += count;
        if (used === blockSize) {
          const blockEnd = loaded + start;
          if (blockEnd < total) {
            const key = partUrl(url, blockEnd - blockSize);
            try {
              await cache.put(key, new Response(buffer, { headers: { etag: tag, "x-total": String(total) } }));
            } catch (error) {
              if (!(error instanceof DOMException && error.name === "QuotaExceededError")) throw error;
              await discard();
              buffer = undefined;
              break;
            }
          }
          used = 0;
        }
      }
    }
    loaded += value.length;
    progress(loaded, total);
    controller.enqueue(value);
  }
  // Chromium replaces a rejected stream with a generic Cache.put NetworkError.
  // Keep the actual read failure, including a stalled or truncated download.
  let readFailure: unknown;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try { await pull(controller); }
      catch (error) { readFailure = error; throw error; }
    },
    cancel(reason) { return reader.cancel(reason); },
  });
  try {
    const headers = new Headers(response.headers);
    headers.delete("content-range");
    if (total) headers.set("content-length", String(total));
    await cache.put(url, new Response(stream, { headers }));
    await discard();
  } catch (error) {
    throw readFailure ?? error;
  } finally {
    await reader.cancel().catch(() => {});
  }
}
