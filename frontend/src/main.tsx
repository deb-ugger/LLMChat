import { isGameBenchmarkWindow } from "./gameBenchmarkWindow";
import { currentGameAuxWindow } from "./gameAuxWindows";
import { jasnaHistoryWindowId } from "./jasnaHistoryWindow";
import { JasnaHistoryWindow } from "./components/JasnaOutputHistory";
import { isJasnaSchemeWindow } from "./jasnaSchemeConfiguration";
import { JasnaSchemeConfigurationWindow } from "./components/JasnaSchemeConfigurationWindow";
import { GameAuxiliaryHost, GameAuxiliaryWindow } from "./components/GameAuxWindows";
import { GameTextBenchmarkHost, GameTextBenchmarkWindow } from "./components/GameTextBenchmarkDialog";
import { recoverGamePerformanceArchives } from "./gameModelPerformance";
import { refreshSavedGameTestConfigurations } from "./gameModelPreset";
import { AppNotice } from "./components/AppNotice";
import { initAppDownloads } from "./appDownloads";
import { initializeAppClose } from "./appClose";
import { installControlLabelBehavior } from "./controlLabels";
import { installRuntimeLogging, logRuntimeError } from "./runtimeLog";
import { initTheme } from "./theme";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { AppTooltip } from "./components/AppTooltip";
import "./styles.css";
import "./components/AppTooltip.css";
import "katex/dist/katex.min.css";

// 桌面端禁用 WebView 自带右键菜单（返回/刷新/另存为等）。
// 注意：这里只阻止浏览器默认菜单，不会取消其它监听器；
// 应用内自定义右键（PDF / 图片识别 / 会话列表等）需自行弹出菜单。
document.addEventListener("contextmenu", (e) => {
  e.preventDefault();
});

installRuntimeLogging();
initTheme();
const auxiliary = currentGameAuxWindow();
const jasnaWindow=!!jasnaHistoryWindowId || isJasnaSchemeWindow;
initAppDownloads(!auxiliary && !isGameBenchmarkWindow && !jasnaWindow);
if (!auxiliary && !jasnaWindow) recoverGamePerformanceArchives();
if (!auxiliary && !isGameBenchmarkWindow && !jasnaWindow) {
  try { refreshSavedGameTestConfigurations(); }
  catch (error) { logRuntimeError("game-test-config-refresh", error); }
  void initializeAppClose().catch(error=>logRuntimeError("app-close-init-error",error));
}
installControlLabelBehavior();
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {isJasnaSchemeWindow ? <JasnaSchemeConfigurationWindow /> : jasnaHistoryWindowId ? <JasnaHistoryWindow /> : auxiliary ? <GameAuxiliaryWindow kind={auxiliary} /> : isGameBenchmarkWindow ? <GameTextBenchmarkWindow />
      : <><App /><GameTextBenchmarkHost /><GameAuxiliaryHost /></>}
    <AppTooltip />
    <AppNotice />
  </StrictMode>,
);
