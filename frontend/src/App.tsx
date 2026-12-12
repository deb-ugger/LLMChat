import { useTrainingCommands } from "./trainingCommands";
import { useSystemCommands } from "./systemCommands";
import { registerAppRouter, useAppCommands } from "./appCommands";
import { WindowControls } from "./components/WindowControls";
import { FeatureIcon } from "./components/FeatureIcon";
import { SystemPerfBar } from "./components/SystemPerfBar";
import { attachBenchmarkRunner, benchmarkRunner } from "./benchmark/benchmarkRunner";
import { openProjectBenchmark, readProjectBenchmarkInput } from "./gameBenchmarkWindow";
import { createFormalWorkflowApi } from "./benchmark/formalWorkflowApi";
import { currentFormalProject, readFormalWorkflowTargets } from "./benchmark/formalWorkflowTargets";
import { registerFormalQueueHandler } from "./benchmark/benchmarkQueueIpc";
import { readGameFormalHistory } from "./gameTextBenchmark";
import { ApplicationHelpPage, helpModules } from "./components/GameWorkflowHelp";
import { openGameTextBenchmark } from "./components/GameTextBenchmarkHost";
import { GlobalOutputView, OutputBadge } from "./components/GlobalOutputView";
import { initializeAppOutput, writeOutput } from "./appOutput";
import { lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, type Settings } from "./api";
import { DeferredPanel } from "./components/DeferredPanel";
import { isTauri } from "@tauri-apps/api/core";
import { lastUnityGameDir } from "./unityLastGame";
import { openMosaicComfyWorkflowEvent, type MosaicComfyWorkflow } from "./gameMosaic";
import { DshWorkbench } from "./components/DshWorkbench";
const StyleRedraw = lazy(() => import("./components/StyleRedraw"));
const ImageOcrView = lazy(() => import("./components/ImageOcrView").then(module => ({ default: module.ImageOcrView })));
const LiteratureView = lazy(async () => {
  await import("./pdfjsBootstrap");
  const module = await import("./components/LiteratureView");
  return { default: module.LiteratureView };
});
const SettingsView = lazy(() => import("./components/SettingsView").then(module => ({ default: module.SettingsView })));
const StatsView = lazy(() => import("./components/StatsView").then(module => ({ default: module.StatsView })));
const TextTranslateView = lazy(() => import("./components/TextTranslateView").then(module => ({ default: module.TextTranslateView })));
const UnityTranslateView = lazy(() => import("./components/UnityTranslateView").then(module => ({ default: module.UnityTranslateView })));
const SpeechView = lazy(() => import("./components/SpeechView").then(module => ({ default: module.SpeechView })));
import { toFriendlyError } from "./friendlyError";
import { stringifyLiteraturePromptCatalog } from "./literaturePrompt";
import { defaultSettings, withDefaults } from "./settingsDefaults";
import { resolveFeatureLlm, setVendorModelsOverrideCache } from "./modelPresets";
import { chatModelCatalog } from "./chatModels";
import { imageVisionModels, loadImageRecognition, saveImageRecognition } from "./ocr/imageRecognition";

const pageLabels = {
  chat: "对话",
  literature: "文献翻译",
  image: "图片文字识别",
  redraw: "AI 风格重绘",
  speech: "语音转文字",
  text: "文本翻译工程",
  unity: "游戏翻译",
  output: "输出",
  stats: "统计",
  help: "帮助",
  benchmark: "记录与测试",
  settings: "设置",
} as const;
type NavigationItem = keyof typeof pageLabels;
type Page = Exclude<NavigationItem, "output" | "benchmark">;
type ModulePage = Exclude<Page, "help">;
type AppView = { page: Page; helpReturnPage?: ModulePage; outputExpanded: boolean; navRailHidden: boolean };
const appViewKey = "llmchat-main-view";
const navigation: readonly Exclude<NavigationItem, "help">[][] = [
  ["chat", "literature", "image", "redraw", "speech", "text", "unity"],
  ["output", "stats", "benchmark", "settings"],
];

function isModulePage(page: unknown): page is ModulePage {
  return typeof page === "string" && page !== "help" && page !== "output" && page !== "benchmark" && Object.hasOwn(pageLabels, page);
}

function loadAppView(): AppView | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(appViewKey) || "null");
    if (saved?.page !== "help" && !isModulePage(saved?.page)) return;
    return {
      page: saved.page,
      helpReturnPage: isModulePage(saved.helpReturnPage) ? saved.helpReturnPage : undefined,
      outputExpanded: saved.outputExpanded === true,
      navRailHidden: saved.navRailHidden === true,
    };
  } catch { /* Use defaults when the saved view is unavailable. */ }
}

function PagePanel({ feature, active, children }: { feature: Page; active: boolean; children: React.ReactNode }) {
  return <div className={active ? "literature-host" : "literature-host is-hidden"} aria-hidden={!active} inert={!active}>
    <DeferredPanel active={active} label={pageLabels[feature]}>{children}</DeferredPanel>
  </div>;
}

function logBackendReady(recovered: boolean) {
  if (isTauri()) {
    const key = "llmchat-backend-ready-logged";
    try {
      if (!recovered && sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, "1");
    } catch { /* Logging remains available without session storage. */ }
  }
  writeOutput(["系统", "后端连接"], "服务已就绪", "success", false, "启动");
}

export default function App() {
  useEffect(attachBenchmarkRunner, []);
  useEffect(() => registerFormalQueueHandler(createFormalWorkflowApi({
    currentScope: () => currentFormalProject() ?? readProjectBenchmarkInput()?.scope,
    targets: readFormalWorkflowTargets,
    snapshot: () => benchmarkRunner.snapshot(),
    history: () => readGameFormalHistory(),
  })), []);
  const [savedView] = useState(loadAppView);
  const openDshOnStart = (window as Window & { __llmchatOpenDshOnStart?: boolean }).__llmchatOpenDshOnStart === true;
  const [page, setPage] = useState<Page>(openDshOnStart ? "chat" : savedView?.page ?? "chat");
  const [mosaicWorkflow, setMosaicWorkflow] = useState<MosaicComfyWorkflow>();
  const helpReturnPage = useRef<ModulePage>(savedView?.helpReturnPage ?? "chat");
  const [outputExpanded, setOutputExpanded] = useState(!openDshOnStart && savedView?.outputExpanded === true);
  const startupInteracted = useRef(false);

  const [navRailHidden, setNavRailHidden] = useState(savedView?.navRailHidden ?? false);
  const [settingsInitialTab, setSettingsInitialTab] = useState<
    "unity" | "general" | "image" | undefined
  >(undefined);
  const [backendReady, setBackendReady] = useState(false);
  const [backendError, setBackendError] = useState<string | null>(null);
  const [settings, setSettings] = useState<Settings>(defaultSettings);
  const modelCatalog = chatModelCatalog(settings);
  const [imageRecognition, setImageRecognition] = useState(loadImageRecognition);
  const configuredImageModel = imageRecognition.model ? imageVisionModels(modelCatalog).find(model => model.id === imageRecognition.model) : undefined;
  const updateImageRecognition = (change: Partial<typeof imageRecognition>) => {
    const next = { ...loadImageRecognition(), ...change };
    saveImageRecognition(next);
    setImageRecognition(next);
  };
  useLayoutEffect(() => {
    if (!backendReady) return;
    const view: AppView = { page, helpReturnPage: page === "help" ? helpReturnPage.current : undefined,
      outputExpanded, navRailHidden };
    try { localStorage.setItem(appViewKey, JSON.stringify(view)); } catch { /* Keep the current view usable. */ }
  }, [backendReady, page, outputExpanded, navRailHidden]);
  useEffect(() => { if (backendReady) void initializeAppOutput(); }, [backendReady]);
  const settingsSaveQueue = useRef<Promise<void>>(Promise.resolve());
  const [ocrIncoming, setOcrIncoming] = useState<{
    file: File;
    id: number;
  } | null>(null);
  useEffect(() => {
    if (!backendReady || openDshOnStart || savedView || !isTauri()) return;
    const root = lastUnityGameDir(); if (!root) return;
    let cancelled = false;
    void import("./unityOffline").then(module => module.unityRun<{ unfinished: boolean }>("resume-info", { root }))
      .then(info => { if (!cancelled && !startupInteracted.current && info.unfinished) setPage("unity"); })
      .catch(error => {
        if (cancelled) return;
        const detail = toFriendlyError(error, "读取上次 Unity 工程状态失败");
        setBackendError(detail); writeOutput(["游戏翻译", "Unity", "工程恢复"], detail, "error");
      });
    return () => { cancelled = true; };
  }, [backendReady, openDshOnStart, savedView]);
  const ocrIncomingSeq = useRef(0);
  useEffect(() => {
    const open = (event: Event) => {
      startupInteracted.current = true;
      setMosaicWorkflow((event as CustomEvent<MosaicComfyWorkflow>).detail);
      setPage("redraw");
    };
    window.addEventListener(openMosaicComfyWorkflowEvent, open);
    return () => window.removeEventListener(openMosaicComfyWorkflowEvent, open);
  }, []);
  useEffect(()=>{const text=()=>setPage("text"),image=()=>setPage("image");window.addEventListener("llmchat-open-game-text",text);window.addEventListener("llmchat-open-game-image",image);return()=>{window.removeEventListener("llmchat-open-game-text",text);window.removeEventListener("llmchat-open-game-image",image);};},[]);


  const openImageOcr = useCallback((file: File) => {
    ocrIncomingSeq.current += 1;
    setOcrIncoming({ file, id: ocrIncomingSeq.current });
    setPage("image");
  }, []);

  useEffect(() => {
    let cancelled = false;

    const waitForBackend = async () => {
      let lastFailure = "";
      while (!cancelled) {
        try {
          await api.health();
          if (cancelled) return;

          const s = await api.getSettings();
          if (cancelled) return;

          setSettings(withDefaults(s));
          setBackendError(null);
          setBackendReady(true);
          logBackendReady(!!lastFailure);
          return;
        } catch (err) {
          if (cancelled) return;
          setBackendReady(false);
          const detail = err instanceof Error ? err.message : "后端未就绪";
          setBackendError(detail);
          if (detail !== lastFailure) writeOutput(["系统", "后端连接"], detail, "error", true, "启动");
          lastFailure = detail;
          await new Promise((r) => setTimeout(r, 800));
        }
      }
    };

    void waitForBackend();
    return () => {
      cancelled = true;
    };
  }, []);

  const litLlm = useMemo(
    () => resolveFeatureLlm(settings, settings.translateModel),
    [settings],
  );
  const ocrLlm = useMemo(
    () => resolveFeatureLlm(settings, settings.ocrTranslateModel),
    [settings],
  );

  useEffect(() => {
    void api
      .getVendorModels()
      .then((res) => setVendorModelsOverrideCache(res.vendors || {}))
      .catch(() => {
        /* keep built-ins */
      });
  }, []);

  const saveSettingsPatch = (patch: Partial<Settings>) => {
    if (!Object.keys(patch).length) return Promise.resolve();

    const save = settingsSaveQueue.current.then(async () => {
      // The API wrapper still types this request as a full form; the endpoint accepts a field patch.
      const res = await api.saveSettings(patch as Settings);
      setSettings(previous => {
        const next = { ...previous, ...patch };
        const resolved = res.textProjectsDirResolved || next.textProjectsDirResolved || next.textProjectsDir;
        return {
          ...next,
          textProjectsDir: patch.textProjectsDir === undefined ? previous.textProjectsDir : patch.textProjectsDir.trim() || resolved || "",
          textProjectsDirResolved: resolved,
          dataDir: res.dataDir || previous.dataDir,
        };
      });
    });
    settingsSaveQueue.current = save.catch(() => {});
    return save;
  };

  const onSaveSettings = (next: Settings) => {
    const { textProjectsDirResolved, dataDir, port, ...fields } = next;
    const patch = Object.fromEntries(Object.entries(fields).filter(([key, value]) => value !== settings[key as keyof Settings]));
    return saveSettingsPatch(patch);
  };

  const toggleHelp = () => {
    startupInteracted.current = true;
    if (page === "help") {
      setPage(helpReturnPage.current);
      return;
    }
    helpReturnPage.current = page;
    setPage("help");
  };

  const openModule = (id: string) => {
    if (!backendReady) return false;
    startupInteracted.current = true;
    if (id === "output") { setOutputExpanded(true); return true; }
    if (id === "benchmark") { if (!openProjectBenchmark()) openGameTextBenchmark(); return true; }
    if (id === "help") { if (page !== "help") toggleHelp(); return true; }
    const destination = ["game", "project", "presets"].includes(id) ? "unity" : id;
    if (!isModulePage(destination)) return false;
    if (destination === "settings" || destination === "chat") setSettingsInitialTab(undefined);
    setPage(destination);
    return true;
  };
  useTrainingCommands();
  useLayoutEffect(() => registerAppRouter(async id => {
    const view = id === "game-images" ? "view.images" : id === "game-text" ? "view.text" : id === "mosaic" ? "view.mosaic" : undefined;
    if (!view) return ["chat","literature","image","redraw","speech","text","game","project","presets"].includes(id) && openModule(id);
    if (!openModule("game")) return false;
    const deadline = Date.now() + 3500;
    do {
      const scope = currentFormalProject();
      const target = scope && readFormalWorkflowTargets(scope).find(item => item.id === view);
      if (target && target.open) { await target.open(); return true; }
      await new Promise(resolve => setTimeout(resolve, 50));
    } while (Date.now() < deadline);
    throw Error("请先使用 game.open 打开支持该操作的游戏工程");
  }));
  useSystemCommands(settings, saveSettingsPatch, {
    page:page === "unity" ? "game" : page, ready:backendReady, output:outputExpanded,
  }, openModule);
  useAppCommands("help", { status:()=>pageLabels, list:()=>helpModules, open:()=>openModule("help"), back:()=>{if(page==="help")toggleHelp();} });
  useAppCommands("benchmark", {
    status:()=>{const snapshot=benchmarkRunner.snapshot();return { running:snapshot.running, formalBusy:snapshot.formalBusy,
      jobs:snapshot.jobs.map(job=>({id:job.id,label:job.label,step:job.step,status:job.status})) };},
    open:()=>openModule("benchmark"), describe:()=>({ queue:"scripts/test-queue.ps1", workflow:"scripts/formal-workflow.ps1" }),
  });

  if (!backendReady) {
    if (backendError) {
      return <>
        <WindowControls />
        <div className="boot">
          <div className="boot-card">
            <h1>LLMChat</h1>
            <p className="boot-error">{backendError}</p>
            <p className="hint">请确认已启动 backend\build\Release\llmchat-backend.exe</p>
            <button
              className="save-btn"
              style={{ marginTop: 12 }}
              onClick={() => window.location.reload()}
            >
              重试
            </button>
          </div>
        </div>
      </>;
    }
    // Quiet boot: no gray splash card while connecting.
    return <><WindowControls /><div className="boot boot-quiet" aria-busy="true" /></>;
  }

  return <>
    <WindowControls title={page === "chat" ? "LLMChat" : undefined} help={{ open: page === "help", toggle: toggleHelp }} />
    <div className={page === "chat" ? "app-shell is-chat-page" : "app-shell"} onPointerDownCapture={() => { startupInteracted.current = true; }} onKeyDownCapture={() => { startupInteracted.current = true; }}>
      <nav aria-label="主导航" className={`nav-rail${navRailHidden ? " is-collapsed" : ""}`}>
        {navigation.map((group, index) => <div key={group[0]} className={index === 0 ? "nav-links" : "nav-utilities"}>
          {group.map(id => (
            <button key={id} type="button" className={(id === "output" ? outputExpanded : page === id) ? "nav-item active" : "nav-item"}
              aria-current={page === id ? "page" : undefined} aria-label={pageLabels[id]} data-tooltip={pageLabels[id]}
              aria-expanded={id === "output" ? outputExpanded : undefined}
              aria-controls={id === "output" && outputExpanded ? "app-output-drawer" : undefined}
              onClick={() => {
                if (id === "output") { setOutputExpanded(expanded => !expanded); return; }
                if (id === "benchmark") {
                  if (!openProjectBenchmark()) openGameTextBenchmark();
                  return;
                }
                if (id === "settings" || id === "chat") setSettingsInitialTab(undefined);
                setPage(id);
              }}>
              <FeatureIcon feature={id === "redraw" ? "image" : id} size={20} /><span>{pageLabels[id]}</span>{id === "output" && <OutputBadge />}
            </button>
          ))}
        </div>)}
        <button
          type="button"
          className="nav-rail-toggle"
          aria-label={navRailHidden ? "显示左侧导航栏" : "隐藏左侧导航栏"}
          aria-expanded={!navRailHidden}
          data-tooltip={navRailHidden ? "显示左侧导航栏" : "隐藏左侧导航栏"}
          onClick={() => setNavRailHidden((hidden) => !hidden)}
        >
          {navRailHidden && <OutputBadge />}
          <span
            className={`nav-rail-toggle-icon${navRailHidden ? " is-expand" : ""}`}
            aria-hidden="true"
          />
        </button>
      </nav>

      <div className="app-main">
        <div className={page === "chat" ? "literature-host" : "literature-host is-hidden"} aria-hidden={page !== "chat"} inert={page !== "chat"}>
          <DshWorkbench active={page === "chat" && backendReady} visible={!outputExpanded}
            models={modelCatalog} selectedModel={settings.model} resolveModel={(id) => resolveFeatureLlm(settings, id)} />
        </div>
        {/* Keep mounted so PDF + reading position survive nav switches.
            Hidden panes use visibility (not display:none) so PDF layout stays valid. */}
        <PagePanel feature="literature" active={page === "literature"}><LiteratureView
            visible={page === "literature"}
            ocrMode={settings.ocrMode}
            translateProvider={settings.translateProvider}
            translateSource={settings.translateSource}
            translateTarget={settings.translateTarget}
            translateMaxLength={settings.translateMaxLength}
            translateAutoChunk={settings.translateAutoChunk}
            translateClearLineBreaks={settings.translateClearLineBreaks}
            translateContextParagraphs={settings.translateContextParagraphs}
            translateGlossary={settings.translateGlossary}
            translatePromptCatalog={settings.translatePromptCatalog}
            translatePromptId={settings.translatePromptId}
            translatePromptKind={settings.translatePromptKind}
            translatePrompt={settings.translatePrompt}
            model={litLlm.model}
            apiUrl={litLlm.apiUrl}
            apiKey={litLlm.apiKey}
            onOpenImageOcr={openImageOcr}
            onOcrModeChange={async (ocrMode) => {
              await saveSettingsPatch({ ocrMode });
            }}
            onTranslateSourceChange={async (translateSource) => {
              await saveSettingsPatch({ translateSource });
            }}
            onTranslateTargetChange={async (translateTarget) => {
              await saveSettingsPatch({ translateTarget });
            }}
            onClearLineBreaksChange={async (translateClearLineBreaks) => {
              await saveSettingsPatch({ translateClearLineBreaks });
            }}
            onPromptCatalogChange={async ({ catalog, activeId, prompt }) => {
              await saveSettingsPatch({
                translatePromptCatalog:
                  stringifyLiteraturePromptCatalog(catalog),
                translatePromptId: activeId,
                translatePromptKind: activeId,
                translatePrompt: prompt,
              });
            }}
          /></PagePanel>
        <PagePanel feature="image" active={page === "image"}><ImageOcrView
            active={page === "image"}
            ocrMode={settings.imageOcrMode}
            visionModel={configuredImageModel}
            useVision={imageRecognition.useVision}
            onUseVision={() => updateImageRecognition({ useVision: true })}
            onOpenModelSettings={() => {
              setSettingsInitialTab("image");
              setPage("settings");
            }}
            autoTranslate={settings.ocrAutoTranslate}
            onAutoTranslateChange={async (ocrAutoTranslate) => {
              await saveSettingsPatch({ ocrAutoTranslate });
            }}
            translateProvider={settings.ocrTranslateProvider}
            translateSource={settings.ocrTranslateSource}
            translateTarget={settings.ocrTranslateTarget}
            translateMaxLength={settings.ocrTranslateMaxLength}
            translateAutoChunk={settings.ocrTranslateAutoChunk}
            model={ocrLlm.model}
            apiUrl={ocrLlm.apiUrl}
            apiKey={ocrLlm.apiKey}
            incomingImage={ocrIncoming}
            onIncomingHandled={() => setOcrIncoming(null)}
            onOcrModeChange={async (ocrMode) => {
              await saveSettingsPatch({ imageOcrMode: ocrMode });
              updateImageRecognition({ useVision: false });
            }}
            onTranslateSourceChange={async (ocrTranslateSource) => {
              await saveSettingsPatch({ ocrTranslateSource });
            }}
            onTranslateTargetChange={async (ocrTranslateTarget) => {
              await saveSettingsPatch({ ocrTranslateTarget });
            }}
          /></PagePanel>
        <PagePanel feature="text" active={page === "text"}><TextTranslateView settings={settings} active={page === "text"} onLanguageChange={async (field, code) => {
            await saveSettingsPatch({ [field === "source" ? "textTranslateSource" : "textTranslateTarget"]: code });
          }} /></PagePanel>
        <PagePanel feature="redraw" active={page === "redraw"}><StyleRedraw active={page === "redraw"}
          mosaicWorkflow={mosaicWorkflow} /></PagePanel>
        <PagePanel feature="speech" active={page === "speech"}><SpeechView active={page === "speech"} /></PagePanel>
        <PagePanel feature="unity" active={page === "unity"}><UnityTranslateView
            active={page === "unity"}
            settings={settings}
            onOpenGeneralSettings={() => {
              setSettingsInitialTab("general");
              setPage("settings");
            }}
          /></PagePanel>
        <PagePanel feature="stats" active={page === "stats"}><StatsView active={page === "stats"} /></PagePanel>
        <PagePanel feature="help" active={page === "help"}><ApplicationHelpPage onBack={() => setPage(helpReturnPage.current)} /></PagePanel>
        <PagePanel feature="settings" active={page === "settings"}><SettingsView
            settings={settings}
            imageVisionModel={imageRecognition.model}
            onImageVisionModelChange={model => updateImageRecognition({ model })}
            onSave={onSaveSettings}
            initialTab={settingsInitialTab}
            active={page === "settings"}
            onNavigate={(p) => {
              if (p === "chat") setSettingsInitialTab(undefined);
              setPage(p);
            }}
          /></PagePanel>
        {outputExpanded && <GlobalOutputView onClose={() => {
          document.querySelector<HTMLButtonElement>('[aria-controls="app-output-drawer"]')?.focus();
          setOutputExpanded(false);
        }} />}
        <SystemPerfBar />
      </div>
    </div>
  </>;
}
