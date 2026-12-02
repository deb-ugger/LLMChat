import { useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { gameAuxChannel, requestGameAux,
  type GameAuxKind, type GameAuxSetup } from "../gameAuxWindows";
import { type GameTestApplyPlan, type GameTestConfiguration } from "../gameModelPreset";
import { showAppNotice } from "./AppNotice";
import { GameTestConfigurations } from "./GameTestConfigurations";
import { GameWorkflowHelpPage } from "./GameWorkflowHelp";
import { BenchmarkReviewWindow } from "./RunComparePanel";
import { JasnaBenchmarkResultWindow } from "./JasnaBenchmarkResultWindow";
import { AuxiliaryWindowChrome } from "./WindowControls";
import { logRuntimeError } from "../runtimeLog";

const windowTitles: Record<GameAuxKind, string> = {
  help: "游戏翻译流程", configuration: "测试配置", "benchmark-review": "测试结果对照",
};

export { GameAuxiliaryHost } from "./GameAuxiliaryHost";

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
