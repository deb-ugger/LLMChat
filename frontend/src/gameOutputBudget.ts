import type { GameLlamaParameters } from "./gameLlamaParameters";

export function gameOutputBudget(role: string | undefined, maximum: number, params?: GameLlamaParameters,
  { grouped = false, localRedraw = false, items = 1 }: { grouped?: boolean; localRedraw?: boolean; items?: number } = {}) {
  if (params && typeof params.max_tokens === "number") return { limit: params.max_tokens };
  if (maximum > 0) return { limit: maximum };
  if (role === "recognize" && localRedraw && !grouped) return { limit: 2048 };
  const base = role === "textScreen" || role === "recognize" && !grouped ? 512
    : role === "textReview" ? 1024 : role === "screen" ? 384
    : role === "layout" ? Math.max(128, items * 40)
    : role === "line" || role === "recognize" && grouped ? 256 : 0;
  if (!base) return { limit: 0 };
  const thought = params && typeof params.reasoning_budget_tokens === "number" && params.reasoning_effort !== "none"
    ? params.reasoning_budget_tokens : 0;
  return { limit: Math.min(1048576, base + thought), retry: Math.min(1048576, base * 4 + thought) };
}
