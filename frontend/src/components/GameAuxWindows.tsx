import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { gameAuxChannel, gameAuxOpenEvent, gameTestSource, requestGameAux,
  type GameAuxKind, type GameAuxOpenSetup, type GameAuxRequest, type GameAuxSetup } from "../gameAuxWindows";
import { gameTestPartLabels, planGameTestApply, prepareGameTestModels, type GameTestApplyPlan, type GameTestConfiguration } from "../gameModelPreset";
import { showAppNotice } from "./AppNotice";
import { GameTestConfigurations } from "./GameTestConfigurations";
import { GameWorkflowHelpPage } from "./GameWorkflowHelp";
import { BenchmarkReviewWindow } from "./RunComparePanel";
import { JasnaBenchmarkResultWindow } from "./JasnaBenchmarkResultWindow";
import { AuxiliaryWindowChrome } from "./WindowControls";
import { openBrowserAuxiliaryWindow } from "../auxiliaryWindows";
import { logRuntimeError } from "../runtimeLog";

const windowTitles: Record<GameAuxKind, string> = {
  help: "游戏翻译流程", configuration: "测试配置", "benchmark-review": "测试结果对照",
};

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
    const handle = async (request: GameAuxRequest) => {
      if (request.action === "open-benchmark-review") return openSetup(request.setup);
      if (request.action === "setup") {
        const setup = sessions[request.kind];
        if (!setup) throw new Error("请从原游戏工程打开此窗口");
        return setup;
      }
      const setup = sessions.configuration;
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
        for (const part of parts) {
          if (!plan.allowed.includes(part)) throw new Error("应用范围无效");
          await prepareGameTestModels(request.row.value, source.models, part);
        }
        if (sessions.configuration?.session !== request.session) throw new Error("配置窗口的游戏工程已切换");
        const latest = gameTestSource(setup.scope);
        const currentPlan = planGameTestApply(request.row.value, latest.blockedParts?.() ?? {}, request.part);
        const changed = currentPlan.blocked.filter(item => parts.includes(item.part));
        if (changed.length) throw new Error("任务状态已变化，请重新检查配置：" + changed.map(item => gameTestPartLabels[item.part] + "：" + item.reason).join("；"));
        await latest.apply(request.row.value, request.part, parts);
        showAppNotice("已应用「" + request.row.name + "」的" + parts.map(part => gameTestPartLabels[part]).join("、") + "配置");
      } finally { applying = false; }
    };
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
    return () => { active = false; window.removeEventListener(gameAuxOpenEvent, open); channel.close(); };
  }, []);
  return null;
}

export function GameAuxiliaryWindow({ kind }: { kind: GameAuxKind }) {
  const [page, setPage] = useState<{ setup: GameAuxSetup; channel: BroadcastChannel }>();
  const [error, setError] = useState(""), [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    const channel = new BroadcastChannel(gameAuxChannel);
    let revision = 0, displayedSession: string | undefined;
    const read = () => {
      const current = ++revision;
      logRuntimeError("game-aux-read", `kind=${kind}; request=${current}; previous_session=${displayedSession ?? ""}`);
      displayedSession = undefined;setPage(undefined);setError("");
      void requestGameAux<GameAuxSetup>(channel, { action: "setup", kind }).then(setup => {
        if (!active || current !== revision) return;
        displayedSession = setup.session;
        logRuntimeError("game-aux-read-complete", `kind=${kind}; request=${current}; session=${setup.session}${setup.kind === "benchmark-review" ? "; queue=" + setup.queueId : ""}`);
        setPage({ setup, channel });setError("");
        document.title = (setup.kind === "benchmark-review" && setup.step === "jasna" ? "Jasna 测试结果" : windowTitles[kind]) + " · LLMChat";
      }).catch(error => {
        if (active && current === revision) { logRuntimeError("game-aux-read-error", error);setError(error instanceof Error ? error.message : String(error)); }
      });
    };
    channel.onmessage = event => {
      if (event.data?.type === "setup-changed" && event.data.kind === kind && (!displayedSession || event.data.session !== displayedSession)) read();
    };
    document.title = windowTitles[kind] + " · LLMChat";
    read();
    return () => { active = false; channel.close(); };
  }, [kind, retry]);
  const close = () => {
    if (isTauri()) void getCurrentWindow().close().catch(error => showAppNotice(String(error), "error"));
    else window.close();
  };
  const setup = page?.setup;
  const channel = page?.channel;
  return <AuxiliaryWindowChrome title={setup?.kind === "benchmark-review" && setup.step === "jasna" ? "Jasna 测试结果" : windowTitles[kind]}>
    {!setup || !channel || error ? <main className="game-aux-loading">
      <p role={error ? "alert" : "status"}>{error || "正在加载" + windowTitles[kind] + "…"}</p>
      {error && <button type="button" className="unity-btn" onClick={() => setRetry(value => value + 1)}>重试</button>}
      <button type="button" className="unity-btn" onClick={close}>关闭</button>
    </main> : setup.kind === "help" ? <GameWorkflowHelpPage {...setup} onClose={close} />
      : setup.kind === "benchmark-review" ? setup.step === "jasna"
        ? <JasnaBenchmarkResultWindow key={setup.session} setup={setup} onClose={close} />
        : <BenchmarkReviewWindow key={setup.session} setup={setup} onClose={close} />
      : <GameTestConfigurations key={setup.session} setup={setup}
        capture={() => requestGameAux<GameTestConfiguration>(channel, { action: "capture", session: setup.session })}
        checkApply={(row, part) => requestGameAux<GameTestApplyPlan>(channel, { action: "check-apply", session: setup.session, row, part })}
        onApply={(row, part, parts) => requestGameAux<void>(channel, { action: "apply", session: setup.session, row, part, parts }, 120000)} onClose={close} />}
  </AuxiliaryWindowChrome>;
}
