import { useRef, useState, type RefObject } from "react";
import { api, type Settings, type TranslateOptions, type TranslateProvider } from "../../api";
import { groupModelPresets, labelForModelId, resolveFeatureLlm, vendorOfModel,
  type ModelPreset, type ModelProfile, type VendorProfile } from "../../modelPresets";
import { GENERAL_PROMPT_ID } from "../../literaturePrompt";
import { isLlamaCppProfile } from "../../gameLlamaReview";
import { requestGameModelJson } from "../../gameModelRequest";
import { localModelConnectionError, prepareLocalModelService } from "../../localModelService";
import { toFriendlyError } from "../../friendlyError";
import { getEngineInfo, type classicEngines } from "../../translateEngines";
import { readCardTestResults, readSectionTestResults, writeCardTestResults, writeSectionTestResults } from "../../settingsTestSession";
import { confirmAction } from "../ConfirmDialog";

type Connection = { apiUrl: string; apiKey: string };
export type TranslationChannel = {
  field: "translateProvider" | "ocrTranslateProvider" | "textTranslateProvider";
  modelField: "translateModel" | "ocrTranslateModel" | "textTranslateModel";
  classic: TranslateProvider;
  remember: (provider: TranslateProvider) => void;
  source: string; target: string; model: string; maxLength: number; autoChunk: boolean;
};
export type TranslationFeature = "lit" | "ocr" | "text";
type Inputs = {
  form: Settings;
  formRef: RefObject<Settings>;
  setForm: (settings: Settings) => void;
  onSave: (settings: Settings) => void | Promise<void>;
  notify: (message: string, ok?: boolean) => void;
  activePresets: ModelPreset[];
  customModels: string[];
  profiles: Record<string, ModelProfile>;
  profilesWithCurrent: () => Record<string, ModelProfile>;
  vendorsWithCurrent: () => Record<string, VendorProfile>;
  modelDraft: Connection;
  expandedVendor: string | null;
  expandedModel: string | null;
  credsForVendor: (group: string) => Connection;
  credsForModel: (model: string) => Connection;
  ollamaUrl: string;
  validatedOllamaUrl: () => string;
  isOllamaModel: (model: string) => boolean;
  catalogEngines: ReturnType<typeof classicEngines>;
  configs: Record<TranslationFeature, TranslationChannel>;
};

/** Settings connection tests always attribute usage to settings_test. */
function settingsTranslate(
  text: string,
  init?: RequestInit,
  opts?: TranslateOptions,
): ReturnType<typeof api.translate> {
  return api.translate(text, init, { feature: "settings_test", ...opts });
}

export type TestResult = {
  ok: boolean;
  message: string;
};

export function useConnectionTests({ form, formRef, setForm, onSave, notify, activePresets, customModels, profiles,
  profilesWithCurrent, vendorsWithCurrent, modelDraft, expandedVendor, expandedModel, credsForVendor, credsForModel,
  ollamaUrl, validatedOllamaUrl, isOllamaModel, catalogEngines, configs }: Inputs) {
  /** Concurrent in-flight test/refresh keys (multi-test allowed). */
  const [testingKeys, setTestingKeys] = useState<string[]>([]);
  const testingKeysRef = useRef<Set<string>>(new Set());
  const [testMsg, setTestMsgState] = useState<{
    llm?: TestResult;
    lit?: TestResult;
    litLlm?: TestResult;
    ocr?: TestResult;
    ocrLlm?: TestResult;
    text?: TestResult;
    textLlm?: TestResult;
  }>(() => readSectionTestResults());
  const [cardTestMsg, setCardTestMsgState] = useState<
    Record<string, TestResult>
  >(() => readCardTestResults());
  const [modelTestStatus, setModelTestStatus] = useState<Record<string, string>>({});
  const [batchProgress, setBatchProgress] = useState<Record<string, string>>(
    {},
  );
  const isTesting = (key: string) =>
    testingKeysRef.current.has(key) || testingKeys.includes(key);

  /** Start a concurrent test slot; returns false if already running. */
  const beginTest = (key: string): boolean => {
    if (testingKeysRef.current.has(key)) return false;
    testingKeysRef.current.add(key);
    setTestingKeys([...testingKeysRef.current]);
    return true;
  };

  const endTest = (key: string) => {
    if (!testingKeysRef.current.has(key)) return;
    testingKeysRef.current.delete(key);
    setTestingKeys([...testingKeysRef.current]);
  };

  const isCardTesting = (key: string) => isTesting(key);

  const setTestMsg: typeof setTestMsgState = (updater) => {
    setTestMsgState((prev) => {
      const next =
        typeof updater === "function"
          ? (
              updater as (
                p: typeof prev,
              ) => typeof prev
            )(prev)
          : updater;
      writeSectionTestResults(next);
      return next;
    });
  };

  const setCardTestMsg: typeof setCardTestMsgState = (updater) => {
    setCardTestMsgState((prev) => {
      const next =
        typeof updater === "function"
          ? (
              updater as (
                p: Record<string, TestResult>,
              ) => Record<string, TestResult>
            )(prev)
          : updater;
      writeCardTestResults(next);
      return next;
    });
  };

  const runTest = async (
    kind: "llm" | "lit" | "litLlm" | "ocr" | "ocrLlm" | "text" | "textLlm",
  ) => {
    if (!beginTest(kind)) return;
    setTestMsg((m) => ({ ...m, [kind]: undefined }));
    const t0 = performance.now();
    const ac = new AbortController();
    const timer = window.setTimeout(() => ac.abort(), 15000);
    let provider: TranslateProvider = "llm";
    try {
      let options: TranslateOptions;
      if (kind === "llm") {
        await onSave(form);
        if (!form.apiUrl.trim()) throw new Error("请先填写 API URL");
        options = { provider, source: "en", target: "zh-CN", apiUrl: form.apiUrl, apiKey: form.apiKey,
          model: form.model, maxLength: 32, autoChunk: false };
      } else {
        const feature = kind === "litLlm" ? "lit" : kind === "ocrLlm" ? "ocr" : kind === "textLlm" ? "text" : kind;
        const config = configs[feature];
        if (kind === feature) {
          const selected = form[config.field];
          provider = selected === "llm" ? config.classic : selected;
          config.remember(provider);
        }
        const nextForm = { ...form, [config.field]: provider };
        setForm(nextForm);
        await onSave(nextForm);
        options = { provider, source: config.source, target: config.target, maxLength: config.maxLength, autoChunk: config.autoChunk };
        if (kind !== feature) {
          const llm = resolveFeatureLlm(nextForm, config.model, profilesWithCurrent(), vendorsWithCurrent(), activePresets);
          if (!llm.apiUrl.trim()) throw new Error("请先在「通用」为所选模型填写 API URL");
          Object.assign(options, { apiUrl: llm.apiUrl, apiKey: llm.apiKey, model: llm.model, autoChunk: feature === "text" });
          if (feature === "text") options.prompt = nextForm.textTranslatePrompt;
          if (feature === "lit" && nextForm.translatePromptId !== GENERAL_PROMPT_ID &&
              nextForm.translatePrompt?.trim() && !nextForm.translatePrompt.includes("【内置，不可修改】"))
            options.prompt = nextForm.translatePrompt;
        }
      }
      const res = await settingsTranslate(kind === "llm" ? "ping" : "Hello", { signal: ac.signal }, options);
      if (!(res.translation || "").trim())
        throw new Error(kind === "lit" ? "引擎返回空译文，请换引擎或检查网络/代理" : "引擎返回空译文");
      const ms = Math.round(performance.now() - t0);
      setTestMsg((m) => ({
        ...m,
        [kind]: { ok: true, message: `连接正常 · 延迟 ${ms} ms` },
      }));
    } catch (e) {
      const ms = Math.round(performance.now() - t0);
      const aborted = ac.signal.aborted;
      let msg = toFriendlyError(e, "Test failed（测试失败）");
      if (aborted) {
        msg =
          provider === "google"
            ? "Timed out after 15s（连接超时；谷歌翻译在国内通常需要系统代理，建议改用 Bing/有道）"
            : "Timed out after 15s（连接超时，请检查网络或稍后重试）";
      } else if (
        provider === "google" &&
        /timeout|proxy|googleapis|无法连接|超时|代理/i.test(msg) &&
        !/（/.test(msg)
      ) {
        msg = `${msg}（谷歌翻译在国内通常需要系统代理）`;
      }
      setTestMsg((m) => ({
        ...m,
        [kind]: { ok: false, message: `${msg} · ${ms} ms` },
      }));
    } finally {
      window.clearTimeout(timer);
      endTest(kind);
    }
  };

  const testOneVendor = async (group: string) => {
    const models = activePresets.filter((p) => p.group === group);
    const model =
      models.find((m) => m.model === form.model)?.model ||
      models[0]?.model ||
      "";
    if (!model) return;
    const key = `vendor:${group}`;
    if (!beginTest(key)) return;
    setCardTestMsg((m) => {
      const next = { ...m };
      delete next[key];
      return next;
    });
    const t0 = performance.now();
    const ac = new AbortController();
    const timer = window.setTimeout(() => ac.abort(), 15000);
    try {
      const creds = expandedVendor === group ? modelDraft : credsForVendor(group);
      if (!creds.apiUrl.trim()) {
        throw new Error("请先填写 API URL");
      }
      const res = await settingsTranslate("ping", { signal: ac.signal }, {
        provider: "llm",
        source: "en",
        target: "zh-CN",
        apiUrl: creds.apiUrl,
        apiKey: creds.apiKey,
        model,
        maxLength: 32,
        autoChunk: false,
      });
      if (!(res.translation || "").trim()) {
        throw new Error("引擎返回空译文");
      }
      const ms = Math.round(performance.now() - t0);
      notify(group + " 连接正常 · " + ms + " ms");
      setCardTestMsg((m) => ({
        ...m,
        [key]: { ok: true, message: `连接正常 · ${ms} ms` },
      }));
    } catch (e) {
      const ms = Math.round(performance.now() - t0);
      const msg = ac.signal.aborted
        ? "连接超时"
        : toFriendlyError(e, "测试失败");
      notify(group + " · " + msg, false);
      setCardTestMsg((m) => ({
        ...m,
        [key]: { ok: false, message: `${msg} · ${ms} ms` },
      }));
    } finally {
      window.clearTimeout(timer);
      endTest(key);
    }
  };

  const testOneModel = async (model: string) => {
    const key = `model:${model}`;
    if (!beginTest(key)) return;
    setCardTestMsg((m) => {
      const next = { ...m };
      delete next[key];
      return next;
    });
    const local = !!profiles[model] && !vendorOfModel(model, activePresets);
    const ollama = isOllamaModel(model);
    const llama = isLlamaCppProfile(model, profiles[model]);
    const llamaVision = llama && profiles[model]?.vision;
    const t0 = performance.now();
    const ac = new AbortController();
    const timer = window.setTimeout(() => ac.abort(), ollama ? 310000 : local ? 120000 : 15000);
    try {
      const creds = isOllamaModel(model) ? { apiUrl: ollamaUrl.trim(), apiKey: "" } : expandedModel === model ? modelDraft : credsForModel(model);
      if (!creds.apiUrl.trim()) {
        throw new Error("请先填写 API URL");
      }
      const apiUrl = ollama ? validatedOllamaUrl() : creds.apiUrl;
      await prepareLocalModelService({ ...creds, apiUrl, model }, message =>
        setModelTestStatus(current => ({ ...current, [key]: message })), ac.signal);
      if (llamaVision) {
        const canvas = document.createElement("canvas");
        canvas.width = 240; canvas.height = 72;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("无法准备视觉测试图");
        ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, 240, 72);
        ctx.fillStyle = "#111"; ctx.font = "32px sans-serif"; ctx.fillText("SAVE GAME", 14, 46);
        const result = await requestGameModelJson({ ...form, ...creds, model }, model,
          '按原样抄录图上的英文。JSON 格式：{"regions":[{"text":"原文","confidence":99,"x0":0,"y0":0,"x1":1000,"y1":1000}]}。',
          ac.signal, canvas.toDataURL("image/png"), "game-images", undefined, { role: "recognize", maxOutputTokens: 256 });
        const lines = (result as { regions?: { text?: string }[] })?.regions;
        if (!Array.isArray(lines) || !lines.some(line => /SAVE\s+GAME/i.test(line?.text || ""))) throw new Error("视觉测试未正确识别 SAVE GAME");
      }
      const res = llamaVision ? { translation: "SAVE GAME" } : ollama ? { translation: (await api.testOllamaModel(apiUrl, model, ac.signal)).content } : await settingsTranslate("ping", { signal: ac.signal }, {
        provider: "llm",
        localModel: local,
        ...(llama ? { llamaCpp: true } : {}),
        source: "en",
        target: "zh-CN",
        apiUrl,
        apiKey: creds.apiKey,
        model,
        maxLength: 32,
        autoChunk: false,
      });
      if (!(res.translation || "").trim()) {
        throw new Error("引擎返回空译文");
      }
      const ms = Math.round(performance.now() - t0);
      notify(labelForModelId(model) + " 测试成功 · " + ms + " ms");
      setCardTestMsg((m) => ({
        ...m,
        [key]: { ok: true, message: `模型可生成输出 · ${ms} ms` },
      }));
    } catch (e) {
      const ms = Math.round(performance.now() - t0);
      const msg = ac.signal.aborted
        ? ollama ? "模型加载或测试超过 5 分钟，请检查 Ollama 日志和显存占用" : local ? "模型测试超过 120 秒，请检查模型加载和本机资源" : "连接超时"
        : localModelConnectionError(e, llama ? "llama.cpp" : ollama ? "Ollama" : undefined) ?? toFriendlyError(e, "测试失败");
      notify(labelForModelId(model) + " · " + msg, false);
      setCardTestMsg((m) => ({
        ...m,
        [key]: { ok: false, message: `${msg} · ${ms} ms` },
      }));
    } finally {
      window.clearTimeout(timer);
      setModelTestStatus(current => {
        const next = { ...current };
        delete next[key];
        return next;
      });
      endTest(key);
    }
  };

  const confirmBatchTest = (title: string) => confirmAction({
    title,
    description: "将使用当前配置发送实际测试请求，可能消耗 API 额度或产生费用。",
    confirmLabel: "开始测试",
  });

  const testAllModels = async () => {
    if (isTesting("llm-all") || !await confirmBatchTest("测试全部大模型")) return;
    if (!beginTest("llm-all")) return;
    setTestMsg((m) => ({ ...m, llm: undefined }));
    const vendorGroups = groupModelPresets(activePresets).map((g) => g.group);
    const targets: { key: string; kind: "vendor" | "model"; id: string }[] = [
      ...vendorGroups.map((g) => ({
        key: `vendor:${g}`,
        kind: "vendor" as const,
        id: g,
      })),
      ...customModels.map((m) => ({
        key: `model:${m}`,
        kind: "model" as const,
        id: m,
      })),
    ];
    const total = targets.length;
    let done = 0;
    let ok = 0;
    let fail = 0;
    setBatchProgress((p) => ({ ...p, "llm-all": `0/${total}` }));

    await Promise.all(
      targets.map(async (t) => {
        if (!beginTest(t.key)) {
          done += 1;
          setBatchProgress((p) => ({
            ...p,
            "llm-all": `${done}/${total}`,
          }));
          return;
        }
        setCardTestMsg((m) => {
          const next = { ...m };
          delete next[t.key];
          return next;
        });
        const t0 = performance.now();
        const ac = new AbortController();
        const timer = window.setTimeout(() => ac.abort(), 12000);
        try {
          let model = t.id;
          let creds = { apiUrl: "", apiKey: "" };
          if (t.kind === "vendor") {
            const models = activePresets.filter((p) => p.group === t.id);
            model =
              models.find((m) => m.model === formRef.current.model)?.model ||
              models[0]?.model ||
              "";
            creds = credsForVendor(t.id);
          } else {
            creds = credsForModel(t.id);
          }
          if (!model || !creds.apiUrl.trim()) {
            throw new Error("未填写 API URL");
          }
          const res = await settingsTranslate("ping", { signal: ac.signal }, {
            provider: "llm",
            source: "en",
            target: "zh-CN",
            apiUrl: creds.apiUrl,
            apiKey: creds.apiKey,
            model,
            maxLength: 32,
            autoChunk: false,
          });
          if (!(res.translation || "").trim()) {
            throw new Error("空译文");
          }
          const ms = Math.round(performance.now() - t0);
          setCardTestMsg((m) => ({
            ...m,
            [t.key]: { ok: true, message: `连接正常 · ${ms} ms` },
          }));
          ok += 1;
        } catch (e) {
          const ms = Math.round(performance.now() - t0);
          const msg = ac.signal.aborted
            ? "连接超时"
            : toFriendlyError(e, "失败");
          setCardTestMsg((m) => ({
            ...m,
            [t.key]: { ok: false, message: `${msg} · ${ms} ms` },
          }));
          fail += 1;
        } finally {
          window.clearTimeout(timer);
          endTest(t.key);
          done += 1;
          setBatchProgress((p) => ({
            ...p,
            "llm-all": `${done}/${total}`,
          }));
        }
      }),
    );

    setTestMsg((m) => ({
      ...m,
      llm: {
        ok: fail === 0 && ok > 0,
        message: `全部测试完成：成功 ${ok}，失败 ${fail}`,
      },
    }));
    setBatchProgress((p) => {
      const next = { ...p };
      delete next["llm-all"];
      return next;
    });
    endTest("llm-all");
  };

  const testOneEngine = async (engineId: TranslateProvider) => {
    const key = `engine:${engineId}`;
    if (!beginTest(key)) return;
    setCardTestMsg((m) => {
      const next = { ...m };
      delete next[key];
      return next;
    });
    const t0 = performance.now();
    const ac = new AbortController();
    const timer = window.setTimeout(() => ac.abort(), 15000);
    try {
      await onSave(formRef.current);
      const res = await settingsTranslate("Hello", { signal: ac.signal }, {
        provider: engineId,
        source: formRef.current.translateSource || "en",
        target: formRef.current.translateTarget || "zh-CN",
        maxLength: 200,
        autoChunk: true,
      });
      if (!(res.translation || "").trim()) {
        throw new Error("引擎返回空译文");
      }
      const ms = Math.round(performance.now() - t0);
      notify((getEngineInfo(engineId)?.label || engineId) + " 测试成功 · " + ms + " ms");
      setCardTestMsg((m) => ({
        ...m,
        [key]: { ok: true, message: `连接正常 · ${ms} ms` },
      }));
    } catch (e) {
      const ms = Math.round(performance.now() - t0);
      let msg = ac.signal.aborted
        ? "连接超时"
        : toFriendlyError(e, "测试失败");
      if (
        engineId === "google" &&
        /timeout|proxy|googleapis|无法连接|超时|代理/i.test(msg) &&
        !/（/.test(msg)
      ) {
        msg = `${msg}（谷歌翻译在国内通常需要系统代理）`;
      }
      notify((getEngineInfo(engineId)?.label || engineId) + " · " + msg, false);
      setCardTestMsg((m) => ({
        ...m,
        [key]: { ok: false, message: `${msg} · ${ms} ms` },
      }));
    } finally {
      window.clearTimeout(timer);
      endTest(key);
    }
  };

  const testAllEngines = async () => {
    if (isTesting("engine-all") || !await confirmBatchTest("测试全部引擎")) return;
    if (!beginTest("engine-all")) return;
    setTestMsg((m) => ({ ...m, lit: undefined }));
    const list = catalogEngines;
    await onSave(formRef.current);
    const total = list.length;
    let done = 0;
    let ok = 0;
    let fail = 0;
    setBatchProgress((p) => ({ ...p, "engine-all": `0/${total}` }));

    await Promise.all(
      list.map(async (e) => {
        const key = `engine:${e.id}`;
        if (!beginTest(key)) {
          done += 1;
          setBatchProgress((p) => ({
            ...p,
            "engine-all": `${done}/${total}`,
          }));
          return;
        }
        setCardTestMsg((m) => {
          const next = { ...m };
          delete next[key];
          return next;
        });
        const t0 = performance.now();
        const ac = new AbortController();
        const timer = window.setTimeout(() => ac.abort(), 12000);
        try {
          const res = await settingsTranslate("Hello", { signal: ac.signal }, {
            provider: e.id,
            source: formRef.current.translateSource || "en",
            target: formRef.current.translateTarget || "zh-CN",
            maxLength: 200,
            autoChunk: true,
          });
          if (!(res.translation || "").trim()) {
            throw new Error("空译文");
          }
          const ms = Math.round(performance.now() - t0);
          setCardTestMsg((m) => ({
            ...m,
            [key]: { ok: true, message: `连接正常 · ${ms} ms` },
          }));
          ok += 1;
        } catch (err) {
          const ms = Math.round(performance.now() - t0);
          let msg = ac.signal.aborted
            ? "连接超时"
            : toFriendlyError(err, "失败");
          if (
            e.id === "google" &&
            /timeout|proxy|googleapis|无法连接|超时|代理/i.test(msg) &&
            !/（/.test(msg)
          ) {
            msg = `${msg}（谷歌翻译在国内通常需要系统代理）`;
          }
          setCardTestMsg((m) => ({
            ...m,
            [key]: { ok: false, message: `${msg} · ${ms} ms` },
          }));
          fail += 1;
        } finally {
          window.clearTimeout(timer);
          endTest(key);
          done += 1;
          setBatchProgress((p) => ({
            ...p,
            "engine-all": `${done}/${total}`,
          }));
        }
      }),
    );

    setTestMsg((m) => ({
      ...m,
      lit: {
        ok: fail === 0 && ok > 0,
        message: `全部测试完成：成功 ${ok}，失败 ${fail}`,
      },
    }));
    setBatchProgress((p) => {
      const next = { ...p };
      delete next["engine-all"];
      return next;
    });
    endTest("engine-all");
  };

  return { beginTest, endTest, isTesting, isCardTesting, testMsg, cardTestMsg, setCardTestMsg, modelTestStatus, batchProgress,
    runTest, testOneVendor, testOneModel, testAllModels, testOneEngine, testAllEngines };
}
