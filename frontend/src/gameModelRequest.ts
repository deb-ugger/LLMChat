import { gameModelExecution, gameRequestTaskId, type ModelServiceTiming } from "./gameModelPerformance";
import { loadLlmRuntime, runModelRequest } from "./llmRuntime";
import { withGameOllama, gameOllamaNative, prepareGameOllamaParallel, type OllamaOutput } from "./gameOllama";
import { API_BASE, type ChatModelConnection, type Settings } from "./api";
import { resolveFeatureLlm, loadLocalModelProfiles } from "./modelPresets";
import { ollamaRequestContext } from "./ollamaContext";
import { isLlamaCppProfile } from "./gameLlamaReview";
import { isLocalHunyuanOcr } from "./gameHunyuanOcr";
import { gameOutputBudget } from "./gameOutputBudget";

export async function prepareMosaicReviewModel(settings: Settings, model: string, lanes: number, signal: AbortSignal, report: OllamaOutput) {
  if (lanes <= 2 || !loadLocalModelProfiles()[model]) return;
  const connection = { ...resolveFeatureLlm(settings, model), localModel: true };
  await prepareGameOllamaParallel(connection, lanes, signal, report);
}

export async function requestGameModelJson(settings: ChatModelConnection, model: string, prompt: string, signal: AbortSignal, image?: string,
  endpoint: "game-images" | "game-text" = "game-images", report?: OllamaOutput, execution?: {
    selection?: object; role: string; imageClassification?: boolean; groupedImageOcr?: boolean; redrawImageOcr?: boolean;
    maxOutputTokens?: number; outputItems?: number; localApiUrl?: string; imageRereadCount?: number; localQwen4Ocr?: boolean;
    reviewItems?: readonly { candidates?: readonly string[] }[];
  }): Promise<unknown> {
  if (!model) throw new Error("请选择处理模型");
  const profiles = loadLocalModelProfiles();
  const connection = { ...resolveFeatureLlm(settings, model, profiles),
    ...(execution?.localApiUrl ? { apiUrl: execution.localApiUrl, apiKey: "" } : {}),
    ...(execution ? gameModelExecution(execution.selection, execution.role, model) : {}) };
  if (!connection.apiUrl) throw new Error("所选模型未配置接口地址");
  const profile = profiles[model];
  const localModel = !!execution?.localApiUrl || !!profile;
  const llamaCpp = !!execution?.localApiUrl || isLlamaCppProfile(model, profile);
  const reviewItems = llamaCpp && endpoint === "game-text" && execution?.role === "textReview" &&
    /(?:^|[-_/])qwen4[-_]35b[-_]a3b(?:[-_:]|$)/i.test(model) ? execution.reviewItems : undefined;
  const reviewShape = reviewItems?.length ? { reviewCount: reviewItems.length, reviewComparison: !!reviewItems[0].candidates,
    reviewSingle: reviewItems.every(item => item.candidates?.length === 1) } : undefined;
  if (reviewShape && !reviewShape.reviewSingle) prompt = "按输入顺序逐条返回结果，不能省略 translation 字段。keep 和 uncertain 的 translation 填空字符串。" +
    (reviewShape.reviewComparison ? "revise 的 translation 仅填候选标签。" : "revise 的 translation 填完整修订译文。") + "\n" + prompt;
  const hunyuanOcr = isLocalHunyuanOcr(model, profile);
  if (hunyuanOcr && (endpoint !== "game-images" || execution?.role !== "recognize" || !image || execution.groupedImageOcr))
    throw new Error("HunyuanOCR-1.5 仅用于图片识字与定位，请为其他步骤选择对应模型");
  const output = execution?.imageRereadCount !== undefined ? { limit: 512, retry: undefined }
    : gameOutputBudget(execution?.role, execution?.maxOutputTokens ?? loadLlmRuntime().maxOutputTokens, connection.llamaParameters,
      { grouped: execution?.groupedImageOcr, localRedraw: localModel && !!execution?.redrawImageOcr,
        localQwen4Ocr: execution?.localQwen4Ocr, items: execution?.outputItems });
  const request = (limit: number) => runModelRequest({ ...connection, localModel }, signal, async signal => {
    const taskId = crypto.randomUUID();
    const cancel = () => { void fetch(`${API_BASE}/api/translate/cancel`, {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({taskId})}).catch(() => {}); };
    signal.throwIfAborted(); signal.addEventListener("abort", cancel, { once: true });
    try {
      const response = await fetch(`${API_BASE}/api/${endpoint}/model`, { method: "POST", signal,
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...connection, taskId, prompt, image, localModel,
          gameModelRole: execution?.role, performanceTaskId: gameRequestTaskId(connection), llamaCpp,
          mosaicReview: execution?.role === "mosaic",
          textSemanticReview: execution?.role === "textReview",
          ...reviewShape,
          imageSemanticReview: endpoint === "game-images" && execution?.role === "review" && !image,
          imageClassification: execution?.imageClassification === true,
          groupedImageOcr: execution?.groupedImageOcr === true,
          imageRereadCount: execution?.imageRereadCount,
          ...(hunyuanOcr && { imageOcrProtocol: "hunyuan-1.5" }),
          imageLayout: execution?.role === "layout",
          imageOcr: !!image && !execution?.imageClassification && (execution?.role === "recognize" || execution?.role === "screen" || execution?.role === "refine"),
          redrawImageOcr: execution?.redrawImageOcr === true,
          ollamaNative: !llamaCpp && gameOllamaNative({ ...connection, localModel }), ...(localModel && !llamaCpp ? ollamaRequestContext(connection.apiUrl, model) : {}),
          maxOutputTokens: limit }) });
      const result = await response.json();
      if (!response.ok) throw Object.assign(new Error(result.error || "模型处理失败"), {
        code: result.code, status: response.status, transportStage: result.transportStage, retryAfterMs: result.retryAfterMs,
        outputTokenLimit: result.outputTokenLimit, completionTokens: result.completionTokens, promptTokens: result.promptTokens,
      });
      return result as { content: unknown; completionTokens?: number; generationTokensPerSecond?: number; serviceTiming?: ModelServiceTiming };
    } finally { signal.removeEventListener("abort", cancel); }
  });
  const submit = (limit: number) => execution?.localApiUrl ? request(limit)
    : withGameOllama({ ...connection, localModel }, signal, report, () => request(limit));
  let result;
  try { result = await submit(output.limit); }
  catch (error) {
    signal.throwIfAborted();
    if (!output.retry || output.retry <= output.limit || (error as { code?: string })?.code !== "LLM_OUTPUT_TRUNCATED") throw error;
    report?.(`输出触及 ${output.limit} Token 上限，使用 ${output.retry} Token 复试一次。`, "info");
    result = await submit(output.retry);
  }
  const raw = String(result.content).trim();
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)\s*```/gi);
  const content = (image || execution?.role === "layout") && fence?.length === 1 ? fence[0].replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "") : raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try { return JSON.parse(content); } catch { throw Object.assign(new Error("模型未返回有效 JSON"), { code: "GAME_MODEL_INVALID_JSON" }); }
}
