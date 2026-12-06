const storageKey = "llmchat-ollama-context-length";
const modelStorageKey = (model: string) => `${storageKey}:model:${model}`;
export const maxOllamaContext = 1048576;

export function validOllamaContext(value: number) {
  return value === 0 || Number.isInteger(value) && value >= 1024 && value <= maxOllamaContext;
}

export function loadOllamaContext() {
  const value = Number(localStorage.getItem(storageKey) || 0);
  return validOllamaContext(value) ? value : 0;
}

export function saveOllamaContext(value: number) {
  if (!validOllamaContext(value)) throw new Error(`上下文长度请填 0 或 1024–${maxOllamaContext} 之间的整数`);
  localStorage.setItem(storageKey, String(value));
}

export function loadOllamaModelContext(model: string) {
  const stored = localStorage.getItem(modelStorageKey(model));
  if (!stored) return undefined;
  const value = Number(stored);
  return validOllamaContext(value) ? value : undefined;
}

export function saveOllamaModelContext(model: string, value: number | undefined) {
  if (value === undefined) localStorage.removeItem(modelStorageKey(model));
  else {
    if (!validOllamaContext(value)) throw new Error(`上下文长度请填 0 或 1024–${maxOllamaContext} 之间的整数`);
    localStorage.setItem(modelStorageKey(model), String(value));
  }
}

export function resolveOllamaContext(model?: string) {
  return (model ? loadOllamaModelContext(model) : undefined) ?? loadOllamaContext();
}

export function ollamaRequestContext(apiUrl?: string, model?: string) {
  if (!apiUrl) return {};
  try {
    const url = new URL(apiUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.pathname !== "/v1/chat/completions" || url.search || url.hash) return {};
    const configured = localStorage.getItem("llmchat-ollama-url");
    const defaultAddress = url.protocol === "http:" && url.port === "11434" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if (!defaultAddress && (!configured || new URL(configured).href !== url.href)) return {};
    return { ollamaNative: true, ollamaContextLength: resolveOllamaContext(model) };
  } catch { return {}; }
}
