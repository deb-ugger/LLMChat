import { attachAppForms } from "./appForms";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "@tauri-apps/api/core";
import { isGameBenchmarkWindow } from "./gameBenchmarkWindow";
import { currentGameAuxWindow } from "./gameAuxWindows";
import { jasnaHistoryWindowId } from "./jasnaHistoryWindow";
import { isJasnaSchemeWindow } from "./jasnaSchemeConfiguration";
import { recoverGamePerformanceArchives } from "./gameModelPerformance";
import { refreshSavedGameTestConfigurations } from "./gameModelPreset";
import { ConfirmDialogHost } from "./components/ConfirmDialog";
import { AppNotice } from "./components/AppNotice";
import { initAppDownloads } from "./appDownloads";
import { initializeAppClose } from "./appClose";
import { installControlLabelBehavior } from "./controlLabels";
import { installRuntimeLogging, logRuntimeError } from "./runtimeLog";
import { initTheme } from "./theme";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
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
if (isTauri()) attachAppForms(getCurrentWindow().label);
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
async function loadWindow() {
  if (isJasnaSchemeWindow) {
    const { JasnaSchemeConfigurationWindow } = await import("./components/JasnaSchemeConfigurationWindow");
    return <JasnaSchemeConfigurationWindow />;
  }
  if (jasnaHistoryWindowId) {
    const { JasnaHistoryWindow } = await import("./components/JasnaOutputHistory");
    return <JasnaHistoryWindow />;
  }
  if (auxiliary) {
    const { GameAuxiliaryWindow } = await import("./components/GameAuxWindows");
    return <GameAuxiliaryWindow kind={auxiliary} />;
  }
  if (isGameBenchmarkWindow) {
    const { GameTextBenchmarkWindow } = await import("./components/GameTextBenchmarkDialog");
    return <GameTextBenchmarkWindow />;
  }
  const [{ default: App }, { GameTextBenchmarkHost }, { GameAuxiliaryHost }] = await Promise.all([
    import("./App"), import("./components/GameTextBenchmarkHost"), import("./components/GameAuxiliaryHost"),
  ]);
  return <><App /><GameTextBenchmarkHost /><GameAuxiliaryHost /></>;
}

const root = createRoot(document.getElementById("root")!);
void loadWindow().then(content => {
  root.render(<StrictMode>{content}<AppTooltip /><AppNotice /><ConfirmDialogHost /></StrictMode>);
}).catch(error => {
  logRuntimeError("window-load", error);
  root.render(<><p role="alert">窗口加载失败：{String(error)}</p><ConfirmDialogHost /></>);
});
