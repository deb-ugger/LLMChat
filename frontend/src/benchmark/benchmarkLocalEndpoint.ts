export function benchmarkLocalEndpoint(value: unknown): string | undefined {
  if (value === undefined) return;
  if (typeof value !== "string" || !/^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/i.test(value) || /[?#]/.test(value))
    throw new Error("测试地址仅支持无凭证、查询参数及片段的 HTTP 127.0.0.1 或 localhost 地址");
  const url = new URL(value);
  if (url.username || url.password || !["", "/v1", "/v1/chat/completions"].includes(url.pathname.replace(/\/$/, "")))
    throw new Error("测试地址须指向本机服务根路径、/v1 或 /v1/chat/completions");
  return `http://127.0.0.1${url.port ? ":" + url.port : ""}/v1/chat/completions`;
}
