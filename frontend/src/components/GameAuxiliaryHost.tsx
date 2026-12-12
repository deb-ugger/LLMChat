import { useEffect } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { gameAuxChannel, gameAuxOpenEvent, gameTestSource,
  type GameAuxKind, type GameAuxOpenSetup, type GameAuxRequest, type GameAuxSetup } from "../gameAuxWindows";
import { fallbackGameTestLayoutModel, fallbackGameTestReviewModel, gameTestPartLabels, isBuiltinGameTestConfiguration, planGameTestApply, prepareGameTestModels } from "../gameModelPreset";
import { availableGameLlamaImageModels, gameLlamaLayoutModel, gameLlamaReviewer, llamaCppDirectoryKey, loadLlamaCppUrl,
  registerLocalLlamaCppModels, type LlamaCppCatalog } from "../gameLlamaReview";
import { labelForModelId } from "../modelPresets";
import { showAppNotice } from "./AppNotice";
import { openBrowserAuxiliaryWindow } from "../auxiliaryWindows";
import { logRuntimeError } from "../runtimeLog";
import { registerPresetCommands } from "../gamePresetCommands";


export function GameAuxiliaryHost() {
  useEffect(() => {
    const channel = new BroadcastChannel(gameAuxChannel);
    const sessions: Partial<Record<GameAuxKind, GameAuxSetup>> = {};
    const opening = new Map<GameAuxKind, Promise<void>>();
    let applying = false, active = true;
    const openSetup = async (setup: GameAuxOpenSetup) => {
      const review = setup.kind === "benchmark-review";
      if (!review && opening.has(setup.kind)) return opening.get(setup.kind);
      const previous = sessions[setup.kind];
      const sameContext = setup.kind === "help"
        ? previous?.kind === "help" && previous.mode === setup.mode && previous.supportsImages === setup.supportsImages
        : setup.kind === "benchmark-review"
          ? previous?.kind === "benchmark-review" && JSON.stringify({ ...previous, session: undefined }) === JSON.stringify({ ...setup, session: undefined })
          : previous?.kind === "configuration" && previous.scope === setup.scope;
      const snapshot = { ...structuredClone(setup), session: sameContext ? previous!.session : crypto.randomUUID() };
      sessions[setup.kind] = snapshot;
      if (setup.kind === "benchmark-review") logRuntimeError("benchmark-review-open", `queue=${setup.queueId}; session=${snapshot.session}; runs=${setup.jasnaRuns?.length ?? 0}; activation_pending=${opening.has(setup.kind)}; changed=${!sameContext}`);
      // Result switching must not wait for native focus or window creation.
      if (active && review)
        channel.postMessage({ type: "setup-changed", kind: setup.kind, session: snapshot.session });
      const pending = opening.get(setup.kind);
      if (pending) return pending;
      const activation = (async () => {
        if (isTauri()) await invoke("open_game_aux_window", { kind: setup.kind });
        else {
          const url = new URL(window.location.href);
          const label = "game-" + setup.kind;
          url.searchParams.set("game-window", label);
          const [width,height] = setup.kind === "help" ? [760,730] : setup.kind === "configuration" ? [980,740] : [1180,800];
          openBrowserAuxiliaryWindow(label,url,width,height);
        }
      })();
      const task = activation.then(() => {
        if (active && !review && !sameContext) channel.postMessage({ type: "setup-changed", kind: setup.kind, session: snapshot.session });
      }).catch(error => {
        if (setup.kind === "benchmark-review") logRuntimeError("benchmark-review-open-error", `queue=${setup.queueId}; session=${snapshot.session}; ${String(error)}`);
        // A failed older activation must not undo a newer result selection.
        if (sessions[setup.kind]?.session === snapshot.session) {
          sessions[setup.kind] = previous;
          if (active && review && !sameContext) channel.postMessage({ type: "setup-changed", kind: setup.kind, session: previous?.session });
        }
        throw error;
      }).finally(() => { opening.delete(setup.kind); });
      opening.set(setup.kind, task);
      return task;
    };
    const open = (event: Event) => void openSetup((event as CustomEvent<GameAuxOpenSetup>).detail)
      .catch(error => showAppNotice(error instanceof Error ? error.message : String(error), "error"));
    const handle = async (request: GameAuxRequest, directScope?: string) => {
      if (request.action === "open-benchmark-review") return openSetup(request.setup);
      if (request.action === "setup") {
        const setup = sessions[request.kind];
        if (!setup) throw new Error("请从原游戏工程打开此窗口");
        if (setup.kind !== "configuration" || !isTauri()) return setup;
        const directory = localStorage.getItem(llamaCppDirectoryKey) ?? localStorage.getItem("llmchat-ollama-directory") ?? "";
        let registered: string[] = [];
        try {
          const catalog = await invoke<LlamaCppCatalog>("llama_cpp_catalog", { directory });
          registered = registerLocalLlamaCppModels(loadLlamaCppUrl(), catalog);
        } catch (error) {
          logRuntimeError("game-local-model-catalog", String(error));
        }
        const llamaImages = setup.current.images ? await availableGameLlamaImageModels() : undefined;
        return { ...setup, models: [...new Set([...setup.models, ...registered])], llamaImages };
      }
      const setup = directScope ? {kind:"configuration",scope:directScope,session:request.session} : sessions.configuration;
      if (setup?.kind !== "configuration" || setup.session !== request.session) throw new Error("配置窗口的游戏工程已切换");
      const source = gameTestSource(setup.scope);
      if (request.action === "capture") return source.capture();
      const plan = planGameTestApply(request.row.value, source.blockedParts?.() ?? {}, request.part);
      if (request.action === "check-apply") return plan;
      if (applying) throw new Error("正在应用测试配置");
      applying = true;
      try {
        const parts = request.parts ?? plan.allowed;
        const blocked = plan.blocked.filter(item => parts.includes(item.part));
        if (blocked.length) throw new Error(blocked.map(item => gameTestPartLabels[item.part] + "：" + item.reason).join("\n"));
        if (!parts.length) throw new Error("当前没有可应用的配置");
        const { value } = request.row;
        const images = value.images;
        const review = images?.roles.review;
        const layout = images?.roles.layout;
        const wantsReview = review?.model === gameLlamaReviewer.model;
        const wantsLayout = layout?.model === gameLlamaLayoutModel;
        const available = parts.includes("images") && isBuiltinGameTestConfiguration(request.row.id) && (wantsReview || wantsLayout)
          ? await availableGameLlamaImageModels() : undefined;
        const reviewFallback = available && wantsReview && !available.review ? fallbackGameTestReviewModel(source.models) : undefined;
        const layoutFallback = available && wantsLayout && !available.layout ? fallbackGameTestLayoutModel(source.models) : undefined;
        const effective = images && (reviewFallback || layoutFallback)
          ? { ...value, images: { ...images, roles: { ...images.roles,
            ...(review && reviewFallback ? { review: { ...review, model: reviewFallback } } : {}),
            ...(layout && layoutFallback ? { layout: { ...layout, model: layoutFallback } } : {}),
          } } }
          : value;
        if (new Set(parts).size !== parts.length || parts.some(part => !plan.allowed.includes(part))) throw new Error("应用范围无效");
        for (const part of parts) await prepareGameTestModels(effective, source.models, part);
        if (!directScope && sessions.configuration?.session !== request.session) throw new Error("配置窗口的游戏工程已切换");
        const latest = gameTestSource(setup.scope);
        const currentPlan = planGameTestApply(effective, latest.blockedParts?.() ?? {}, request.part);
        const changed = currentPlan.blocked.filter(item => parts.includes(item.part));
        if (changed.length) throw new Error("任务状态已变化，请重新检查配置：" + changed.map(item => gameTestPartLabels[item.part] + "：" + item.reason).join("；"));
        await latest.apply(effective, request.part, parts);
        const replacements = [
          reviewFallback && "图片复核使用 " + labelForModelId(reviewFallback),
          layoutFallback && "图片排版使用 " + labelForModelId(layoutFallback),
        ].filter(Boolean);
        if (directScope) return replacements;
        showAppNotice("已应用「" + request.row.name + "」的" + parts.map(part => gameTestPartLabels[part]).join("、") + "配置" +
          (replacements.length ? "。llama.cpp 部分模型当前不可用，" + replacements.join("、") : ""));
      } finally { applying = false; }
    };
    const unregister = registerPresetCommands((scope, row, parts) => handle({action:"apply",session:"",row,parts},scope));
    channel.onmessage = async event => {
      if (event.data?.type !== "request") return;
      const { id, request } = event.data as { id: string; request: GameAuxRequest };
      try {
        const value = await handle(request);
        if (active) channel.postMessage({ type: "response", id, value });
      } catch (error) {
        if (active) channel.postMessage({ type: "response", id, error: error instanceof Error ? error.message : String(error) });
      }
    };
    window.addEventListener(gameAuxOpenEvent, open);
    return () => { active = false; unregister(); window.removeEventListener(gameAuxOpenEvent, open); channel.close(); };
  }, []);
  return null;
}
