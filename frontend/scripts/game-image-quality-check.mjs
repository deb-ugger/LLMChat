import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";
import Zip from "jszip";

globalThis.localStorage = { getItem: () => null, setItem() {} };
globalThis.window = { addEventListener() {}, removeEventListener() {}, location: { hostname: "localhost" } };
const bundle = await build({
  stdin: { contents: "export * as names from './gameImageNames'; export * as screening from './gameImageScreening'; export * as semantic from './gameImageSemanticReview'; export * as samples from './benchmark/imageSampleSet'; export {gameRedrawRowCrop, locateRedrawReadLine, mergeGameImageFieldLines, renderGameImage} from './gameImageModel'; export {countMosaicResults} from './benchmark/mosaicScoreCounts'; export {scoreMosaicRun} from './benchmark/mosaicScore'; export {createMosaicTaskWorkbook} from './benchmark/benchmarkMosaicReport'; export {mosaicStatusLabels as categories} from './gameMosaicStatus'; export * as delivery from './benchmark/imageBenchmarkHistory'; export { createUnityImageOcr, imageStepFailureSummary, mergeUnityOcrLines, normalizeUnityImageSelection, processUnityImages, selectedGameImageRegions, translateCurrentUnityImage, UnityImageLayoutError } from './unityImages'; export {gameImageBatchErrors} from './components/GameBatchResults'; export {adoptGameImageImport, gameImageRedrawBlockReason, prepareGameImageRedraw, redrawGameImages, gameImageRedrawLabels, gameImageRedrawSummary} from './gameImagePlacement'; export {unityImageReadyForTarget, unityImageCanApply} from './unityWorkflow'; export {approveGameImageRedrawCoverage} from './gameImageSelection'; export {redrawWorkflowFromLayout,resolveAutomaticRedraw} from './gameImageRedrawRouting'; export {gameImageListStatus, gameImageListGroups} from './gameImageListStatus';",
    resolveDir: fileURLToPath(new URL("../src", import.meta.url)), loader: "ts" },
  bundle: true, write: false, platform: "browser", format: "esm", external: ["fs", "path"], loader: { ".css": "empty" },
  define: { "import.meta.env.VITE_API_BASE": '""', "import.meta.env.DEV": "false" },
});
const { names, screening, semantic, samples, gameRedrawRowCrop, locateRedrawReadLine, mergeGameImageFieldLines, renderGameImage, countMosaicResults, scoreMosaicRun, createMosaicTaskWorkbook, categories, createUnityImageOcr, imageStepFailureSummary, mergeUnityOcrLines, normalizeUnityImageSelection, processUnityImages, selectedGameImageRegions, translateCurrentUnityImage, UnityImageLayoutError, delivery, gameImageBatchErrors, adoptGameImageImport, gameImageRedrawBlockReason, prepareGameImageRedraw, unityImageReadyForTarget, unityImageCanApply, approveGameImageRedrawCoverage, redrawGameImages, gameImageRedrawLabels, gameImageRedrawSummary, redrawWorkflowFromLayout, resolveAutomaticRedraw, gameImageListStatus, gameImageListGroups } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));
const signal = new AbortController().signal;
{
  const line = (text, x0, y0, x1, y1) => ({ text, x0, y0, x1, y1, confidence: 95 });
  const left = line("残り34個", 166, 46, 202, 221), right = line("第12章", 316, 46, 353, 175);
  const heading = line("設定", 55, 3, 150, 30), lower = line("次の頁", 160, 360, 196, 495);
  for (const merge of [mergeUnityOcrLines, mergeGameImageFieldLines]) {
    const read = rows => merge(rows).map(row => row.text);
    assert.deepEqual(read([left, lower, right, heading]), ["設定", "第12章", "残り34個", "次の頁"]);
    assert.deepEqual(read([left, { ...right, y0: 48 }]), ["第12章", "残り34個"]);
    assert.deepEqual(read([line("12", 40, 50, 60, 105), line("34", 140, 50, 160, 105)]), ["12", "34"]);
    assert.deepEqual(read([line("閉じる", 180, 50, 280, 80), line("開く", 30, 50, 100, 80)]), ["開く", "閉じる"]);
    const archiveLeft = line("東の門へ", 1317.265, 268.905, 1365.605, 468.86);
    const archiveRight = line("攻撃力12上昇", 1474.37, 310.275, 1522.71, 620.55);
    assert.deepEqual(merge([archiveLeft, archiveRight]), [archiveRight, archiveLeft]);
  }
}
{
  const calls = [];
  window.__TAURI_INTERNALS__ = { async invoke(command, args, options) {
    calls.push(command);
    if (command === "open_native_game_ocr") return 7;
    if (command === "plugin:resources|close") { assert.equal(args.rid, 7); return; }
    assert.equal(command, "recognize_native_game_image");
    assert.equal(options.headers["llmchat-ocr-session"], "7");
    assert.deepEqual([...new Uint8Array(args)], [1, 2]);
    return [{ text: "第12章", x0: 2, y0: 3, x1: 17, y1: 80, confidence: 97 }];
  } };
  try {
    const native = createUnityImageOcr("native");
    await native.prepare();
    for (let i = 0; i < 2; i++) assert.equal((await native.recognize(new Blob([Uint8Array.of(1, 2)]), () => {}))[0].text, "第12章");
    await native.dispose();
    assert.deepEqual(calls, ["open_native_game_ocr", "recognize_native_game_image", "recognize_native_game_image", "plugin:resources|close"]);
  } finally { delete window.__TAURI_INTERNALS__; }
}
const screened = { id: "missed", sourceFile: "source", sourceHash: "hash", selected: false,
  ocrCompleted: false, completed: false, regions: [], screening: { version: 1, sourceHash: "hash",
    state: "no-text", source: "ja", target: "zh-CN", reason: "未检测到文字区域", boxes: 0 } };
assert.equal(screening.needsGameImageRefinement(screened, "audit"), true);
assert.equal(screening.needsGameImageRefinement({ ...screened, selectionManual: true }, "audit"), false);
assert.equal(screening.needsGameImageRefinement({ ...screened, screening: { ...screened.screening,
  state: "not-needed", reason: "粗筛跳过 tilesets 素材，可手动改选或使用完整筛选" } }, "audit"), true);
let saved;
await screening.refineGameImages([screened], signal, { refineKey: "audit", local: true, confidenceThreshold: 50 }, {
  read: async () => new Blob(), recognize: async () => ({ detectedBoxes: 1,
    lines: [{ text: "攻撃", confidence: 20, x0: 1, y0: 1, x1: 20, y1: 20 }] }),
  persist: async rows => { saved = rows[0]; },
}, () => {});
assert.equal(saved.screening.state, "review", "low-confidence text remains available for review");
assert.equal(screening.needsGameImageRefinement(saved, "audit"), false);
{
  const fresh = { ...screened, id: "new-image", screening: undefined };
  const unchecked = { ...fresh, id: "explicitly-unchecked", selectionManual: true };
  assert.equal(screening.needsGameImageScreening(fresh), true);
  assert.equal(screening.needsGameImageScreening(unchecked), false);
  const read = [];
  await screening.screenGameImages({ images: [fresh, unchecked] }, signal, { source: "ja", target: "zh-CN" }, {
    read: async image => { read.push(image.id); return new Blob(); },
    recognize: async () => ({ lines: [], detectedBoxes: 0 }), persist: async () => {},
  }, () => {});
  assert.deepEqual(read, [fresh.id]);
}

const image = (id, hash, translation = "") => ({ id, sourceFile: "source", sourceHash: hash, file: `${id}.png`,
  selected: true, ocrCompleted: true, completed: !!translation, error: "", regions: [
    { text: "Open", translation, translationTarget: "zh-CN", selected: true, confidence: 99,
      x0: 0, y0: 0, x1: 80, y1: 20, error: "", ocrConfirmed: true },
  ] });
async function translate(images, extra = {}, mode = "translate-only") {
  let calls = 0;
  const outcomes = [];
  const result = processUnityImages({ entries: [], images }, signal, {
    targetLanguage: "zh-CN", concurrency: 2, translationConcurrency: 2, regionConcurrency: 2,
    read: async () => new Blob(), recognize: async () => [], translate: async () => { calls++; return "打开"; },
    render: async () => new Blob(), write: async () => ({ path: "", hash: "" }),
    persist: async (_, value) => outcomes.push(structuredClone(value)), validate: () => "", ...extra,
  }, () => {}, 50, mode);
  return { result: await result.catch(error => error), calls, outcomes };
}
{
  const translatedImage = { ...image("layout-retry", "layout-hash", "打开"), completed: false,
    screening: { ...screened.screening, state: "candidate" } };
  const layoutError = "译文无法以可读字号放入区域，请调整文字区域或译文断行";
  const failed = { ...translatedImage, error: "区域 1：" + layoutError,
    regions: [{ ...translatedImage.regions[0], error: layoutError }] };
  const newFailure = await translate([translatedImage], {
    render: async () => { throw new UnityImageLayoutError([{ index: 0, message: layoutError }]); },
  }, "render");
  assert.equal(newFailure.result.message.split(layoutError).length, 2, "the full output contains each region error once");
  assert.equal(imageStepFailureSummary(newFailure.result.message), "1 张图片未完成，详见「失败条目」");
  assert.equal(imageStepFailureSummary("译图保存失败\r\n文件访问错误"), "译图保存失败");
  const retry = await translate([failed], {
    render: async (_, regions) => {
      assert.equal(regions[0].translation, "打开");
      assert.equal(regions[0].error, "");
      return new Blob();
    },
    write: async () => ({ path: "rendered/retry.png", hash: "rendered" }),
  }, "render");
  assert.equal(retry.calls, 0);
  assert.equal(retry.result.images[0].renderedFile, "rendered/retry.png");
  const queued = { ...failed, screening: { ...failed.screening, redrawOnly: true, redrawSelected: true } };
  const ordinary = { ...translatedImage, id: "ordinary-output" };
  const normalWrites = [];
  const unchecked = { ...ordinary, id: "unchecked-output", selected: false, selectionManual: true };
  const splitOutput = await translate([queued, ordinary, unchecked], {
    write: async (_, image) => {
      normalWrites.push(image.id);
      return { path: "rendered/ordinary.png", hash: "ordinary" };
    },
  }, "render");
  assert.deepEqual(normalWrites, ["ordinary-output"]);
  assert.equal(splitOutput.result.images[0].regions[0].error, layoutError);
  assert.equal(splitOutput.result.images[0].screening.redrawSelected, true);
  assert.deepEqual(splitOutput.result.images[2], unchecked);
  for (const mode of ["recognize", "translate-only"]) {
    const protectedOutput = await translate([queued], {
      read: async () => assert.fail("a redraw-only image must not enter ordinary processing"),
      translate: async () => assert.fail("a redraw-only image must keep its saved translation"),
    }, mode);
    assert.deepEqual(protectedOutput.result.images, [queued]);
    assert.equal(protectedOutput.outcomes.length, 0);
  }
  assert.deepEqual(gameImageBatchErrors([queued], true), []);
  const movedBack = screening.moveScreenedImageToGroup(queued, "candidate");
  assert.equal(movedBack.screening.redrawOnly, undefined);
  assert.equal(movedBack.screening.redrawSelected, undefined);
  assert.equal(movedBack.regions[0].translation, "打开");

  const noInk = "选区没有足够的可见笔画，请调整范围";
  const service = { render: async () => { throw new UnityImageLayoutError([{ index: 0, message: noInk }]); } };
  const automatic = { ...translatedImage, regions: [{ ...translatedImage.regions[0], ocrConfirmed: false }] };
  const needsReview = await translate([automatic], service, "render");
  assert.equal(needsReview.result.images[0].selected, false);
  assert.equal(needsReview.result.images[0].screening.state, "review");
  assert.equal(needsReview.result.images[0].regions[0].translation, "打开");
  const confirmed = await translate([translatedImage], service, "render");
  assert.ok(confirmed.result instanceof Error);
  assert.equal(confirmed.outcomes.at(-1).regions[0].error, noInk);

  const atlas = { ...failed, kind: "RPG PNG", file: "img/system/IconSet.png_" };
  const skipped = normalizeUnityImageSelection(atlas);
  assert.equal(skipped.screening.state, "not-needed");
  assert.equal(skipped.regions[0].translation, "打开");
  assert.deepEqual(gameImageBatchErrors([skipped], true), []);
  assert.equal(normalizeUnityImageSelection({ ...atlas, selectionManual: true }).selected, true);
  assert.equal(normalizeUnityImageSelection({ ...atlas, file: "img/pictures/IconSet.png_" }).selected, true);
  let savedAtlas;
  await screening.screenGameImages({ images: [{ ...atlas, ocrCompleted: false, screening: undefined }] }, signal,
    { source: "ja", target: "zh-CN", strategy: "full" }, {
      read: async () => { assert.fail("a system atlas must not enter OCR"); },
      recognize: async () => { assert.fail("a system atlas must not enter OCR"); },
      persist: async rows => { [savedAtlas] = rows; },
    }, () => {});
  assert.equal(savedAtlas.screening.state, "not-needed");
}
// Identical OCR can come from a mistranscribed Japanese original or a genuine Chinese original.
const languageFilter = screening.gameImageRegionLanguageFilter("ja","zh-CN",true,false);
assert.equal(languageFilter("地图"), false);
const legacy = { category:"已翻译文字",status:"完成",regions:[
  {text:"保存",translation:"保存"},{text:"地图",reason:"未匹配所选源语言"}] };
assert.equal(delivery.imageTranslationOutcome(legacy).status,"待核对");
assert.equal(delivery.imageTranslationOutcome(legacy).category,"勾选区域有译文 1/2");
assert.equal(legacy.status,"完成");
assert.equal(delivery.imageTranslationOutcome({...legacy,status:"失败"}).status,"失败");
assert.equal(delivery.imageTranslationSummary("应译区域交付 13/13，语言筛除 1 个"),
  delivery.imageTranslationDelivery(13,14,1));
const original = image("filtered","unique","保留译文");
original.regions.push({...original.regions[0],text:"地图",translation:"",x0:82,x1:160});
const chinese = await translate([original],{includeRegion:languageFilter});
assert.equal(chinese.calls,0);
assert.equal(chinese.outcomes.at(-1).regions[1].translation,"");
const corrected = structuredClone(original);
corrected.regions[1].text="地図";
const attempts=[];
const one=await translateCurrentUnityImage(corrected,signal,async text=>{attempts.push(text);return "地图";},
  ()=>"",50,1,languageFilter,"zh-CN",{},1);
assert.deepEqual(attempts,["地図"]);
assert.deepEqual(one.regions[0],original.regions[0]);
assert.equal(one.regions[1].translation,"地图");
const bad=await translateCurrentUnityImage(one,signal,async()=>{throw Error("超时");},
  ()=>"",50,1,languageFilter,"zh-CN",{},1);
assert.equal(bad.regions[1].translation,"地图");
assert.ok(bad.regions[1].error.includes("超时"));
const incomplete = image("menu-region", "menu-hash");
incomplete.regions.push({...incomplete.regions[0],text:"設定",x0:81,x1:160});
const missing = await translate([incomplete], {translate: async text => text === "設定" ? "  " : "打开"});
const savedPartial = missing.outcomes.at(-1);
assert.equal(savedPartial.regions[0].translation,"打开");
assert.match(savedPartial.regions[1].error,/未返回该区域的译文/);
assert.ok(savedPartial.error);
assert.match(missing.result.message,/menu-region\.png/);
assert.match(missing.result.message,/区域 2：未返回该区域的译文/);
const failedBatch = await translate([image("timeout", "timeout"), image("refused", "refused")], {
  translate: async () => { throw new Error("模型请求超时：120 秒"); },
});
assert.match(failedBatch.result.message,/timeout\.png/);
assert.match(failedBatch.result.message,/refused\.png/);
assert.match(failedBatch.result.message,/区域 1：模型请求超时：120 秒/);
const ocrFailed = await translate([{ ...image("ocr", "ocr"), ocrCompleted:false }], {
  recognize: async () => { throw new Error("识别服务连接失败"); },
}, "recognize");
assert.match(ocrFailed.result.message,/ocr\.png：识别服务连接失败/);
const retried = [];
const recovered = await translate([savedPartial], {translate: async text => {retried.push(text);return "设置";}});
assert.deepEqual(retried,["設定"]);
assert.equal(recovered.outcomes.at(-1).regions[1].translation,"设置");
assert.equal((await translate([image("menu", "a"), image("dialogue", "b")])).calls, 2,
  "different original images cannot share short-text translations");
assert.equal((await translate([image("copy-a", "same"), image("copy-b", "same")])).calls, 2,
  "identical pixels under different resource paths can have different meanings");
const sameResource = (id, translation = "") => ({ ...image(id, "same", translation), file: "menu.png", name: "menu.png" });
assert.equal((await translate([sameResource("copy-a"), sameResource("copy-b")])).calls, 1,
  "the same resource still shares a pending translation");
const conflict = await translate([sameResource("first", "打开"), sameResource("second", "开门"), sameResource("pending")]);
assert.ok(conflict.result instanceof Error);
assert.ok(conflict.outcomes.some(row => row.regions.some(region => /多个有效译名/.test(region.error))));

const semanticInput = image("attack", "attack");
semanticInput.regions[0].text = "攻撃力が上がる";
let warningDetails;
const firstPass = await translate([semanticInput], { reviewModel: "reviewer", translate: async () => "防御力下降", onTranslationFailures(count, details) { warningDetails = {count, details}; } });
assert.equal(warningDetails.count,1);
assert.match(warningDetails.details,/attack\.png/);
assert.match(warningDetails.details,/区域 1：待语义复核/);
assert.ok(!(firstPass.result instanceof Error));
assert.equal(firstPass.result.images[0].regions[0].translation, "防御力下降");
assert.match(firstPass.result.images[0].regions[0].error, /待语义复核/);
assert.equal(firstPass.result.images[0].error, "", "waiting for review is not a translation failure");
const waiting = firstPass.result.images[0];
assert.deepEqual(gameImageBatchErrors([{ ...waiting, error: "1 个文字区域翻译失败，已保留成功译文和失败详情" }]), []);
const timedOut = { ...waiting, regions: [...waiting.regions, { ...waiting.regions[0], error: "模型请求超时" }] };
assert.deepEqual(gameImageBatchErrors([timedOut]), [{ id: timedOut.id, detail: "区域 2：模型请求超时" }]);

const reviewImage = { ...semanticInput, file: "save-menu.png", regions: [
  { ...semanticInput.regions[0], text: "セーブしますか？", translation: "要存档吗？" },
] };
const reviewPrompt = semantic.imageSemanticReviewPrompt(reviewImage, reviewImage.regions[0], "zh-CN", {review:"builtin:ja-zh-cn-r18:review"});
assert.match(reviewPrompt, /只输出一个 JSON 对象/);
assert.doesNotMatch(reviewPrompt, /只输出(?:最终译文|完整最终译文)/);
const previousFetch = globalThis.fetch;
const readStorage = localStorage.getItem;
try {
  let isLlama = false;
  globalThis.fetch = async (url, init) => {
    const payload = JSON.parse(init.body);
    assert.match(url, /game-images\/model$/);
    assert.equal(payload.imageSemanticReview, true);
    assert.equal(payload.textSemanticReview, false);
    assert.equal(payload.llamaCpp, isLlama);
    if (isLlama) assert.equal(payload.ollamaNative, false);
    return Response.json({content:'{"verdict":"accept","translation":"","reason":"语义一致"}'});
  };
  const model = "qwen3.5:latest";
  const accepted = await semantic.reviewGameImageTranslation(
    {model, apiUrl:"http://127.0.0.1:11434/v1/chat/completions", apiKey:""}, model, reviewImage, reviewImage.regions[0], "zh-CN", signal);
  assert.equal(accepted, "要存档吗？");
  const llamaModel = "another-llama-alias", apiUrl = "http://127.0.0.1:17814/v1/chat/completions";
  localStorage.getItem = key => key === "llmchat-model-profiles"
    ? JSON.stringify({ [llamaModel]: { apiUrl, apiKey: "", runtime: "llama.cpp" } }) : null;
  isLlama = true;
  assert.equal(await semantic.reviewGameImageTranslation({model:llamaModel,apiUrl,apiKey:""}, llamaModel,
    reviewImage, reviewImage.regions[0], "zh-CN", signal), "要存档吗？");
} finally {
  globalThis.fetch = previousFetch;
  localStorage.getItem = readStorage;
}

if (process.env.GAME_IMAGE_REVIEW_LOCAL === "1") {
  const route = await readFile(new URL("../../backend/src/http/ImageRoutes.cpp", import.meta.url), "utf8");
  const branch = route.match(/body\.value\("imageSemanticReview", false\)[\s\S]*?R"schema\(([\s\S]*?)\)schema"/);
  const format = JSON.parse(branch[1]);
  const samples = [
    ["セーブしますか？", "要存档吗？", "accept"],
    ["防御力が下がる", "防御力提高", "correct"],
    ["薬を3個手に入れた", "获得了5个药品", "correct"],
  ];
  for (const [source, translation, expected] of samples) {
    const region = { ...reviewImage.regions[0], text: source, translation };
    const content = semantic.imageSemanticReviewPrompt({...reviewImage,regions:[region]}, region, "zh-CN");
    const start = performance.now();
    const response = await fetch("http://127.0.0.1:11434/api/chat", { method:"POST", headers:{"content-type":"application/json"},
      signal:AbortSignal.timeout(20000), body:JSON.stringify({ model:"qwen3.5:latest", messages:[{role:"user",content}],
        stream:false, think:false, format, options:{temperature:0,num_predict:512} }) });
    assert.equal(response.ok, true);
    const data = await response.json(), verdict = JSON.parse(data.message.content);
    assert.equal(verdict.verdict, expected);
    const reviewed = semantic.parseImageSemanticReview(verdict, translation);
    if (expected === "correct") assert.match(reviewed, source.includes("3") ? /3|三/ : /下降|降低|减少/);
    console.log(`LOCAL ${expected} ${((performance.now()-start)/1000).toFixed(2)}s · tokens ${data.eval_count} · thinking ${(data.message.thinking || "").length}`);
  }
}
let rendered = 0;
const blockedRender = await translate(firstPass.result.images, { render: async () => { rendered++; return new Blob(); } }, "render");
assert.ok(blockedRender.result instanceof Error);
assert.equal(rendered, 0, "batch layout cannot clear pending-review warnings and render the draft");
await assert.rejects(renderGameImage({}, "", new Blob(), firstPass.result.images[0].regions, signal, undefined, { target: "zh-CN" }));
let reviewCalls = 0;
const secondPass = await translate(firstPass.result.images, { reviewModel: "reviewer", review: async (_, region) => {
  reviewCalls++; assert.equal(region.translation, "防御力下降"); return "攻击力提高";
} });
assert.equal(secondPass.calls, 0, "semantic review receives the existing draft before any retranslation");
assert.equal(reviewCalls, 1);
const accepted = secondPass.result.images[0].regions[0];
assert.equal(accepted.translation, "攻击力提高");
assert.equal(accepted.beforeReview.translation, "防御力下降");
assert.equal(semantic.needsImageSemanticReview(accepted, "reviewer", "zh-CN"), false);
assert.equal(semantic.needsImageSemanticReview({ ...accepted, text: "防御力が下がる" }, "reviewer", "zh-CN"), true);
assert.equal(semantic.needsImageSemanticReview(accepted, "another-model", "zh-CN"), true);
assert.equal(semantic.needsImageSemanticReview(accepted, "reviewer", "zh-CN", "new-prompt"), true);
assert.equal(semantic.needsImageSemanticReview({ ...accepted, text: "GUARD" }, "reviewer", "zh-CN"), true);
const resumed = await translate(secondPass.result.images, { reviewModel: "reviewer", review: async () => { throw new Error("already reviewed"); } });
assert.ok(!(resumed.result instanceof Error));
assert.equal(semantic.parseImageSemanticReview({ verdict: "accept" }, "攻击力提高"), "攻击力提高");
assert.equal(semantic.parseImageSemanticReview({ verdict: "correct", translation: "攻击力提高" }, "防御力下降"), "攻击力提高");
assert.throws(() => semantic.parseImageSemanticReview({ verdict: "uncertain", reason: "文字不清晰" }, "候选译文"), /待确认/);

const annotation = { text: { state: "present", regions: [{ box: [0, 0, 80, 20], text: "攻撃力が上がる", language: "ja", translations: { "zh-CN": "攻击力提高" } }] } };
const recognized = { ...semanticInput.regions[0], text: "攻撃力が下がる", translation: "防御力下降", error: "" };
assert.match(samples.textBoxScore([[annotation, []]], "ja", "zh-CN", false), /漏文字框 1.*字符错误率 100.0%/);
assert.match(samples.textBoxScore([[{ text: { state: "none", regions: [] } }, [recognized]]], "ja", "zh-CN", false), /多余文字框 1/);
assert.match(samples.imageTranslationScore([[annotation, [recognized]]], "ja", "zh-CN", false), /参考译文一致 0\/1/);
assert.match(samples.imageTranslationScore([[annotation, [{ ...recognized, translation: "攻击力提高" }]]], "ja", "zh-CN", false), /参考译文一致 1\/1.*缺失或失败 0/);
assert.match(samples.imageTranslationScore([[annotation, []]], "ja", "zh-CN", false), /缺失或失败 1/);
const box = [0, 0, 20, 20], second = [40, 0, 60, 20];
const inputs = [box, box, box].map((_, index) => ({ id: String(index), sourceHash: String(index), width: 100, height: 100,
  mosaicTruth: { state: "present", boxCoverage: "complete", boxes: index === 0 ? [box, second] : [box] } }));
const counts = countMosaicResults(inputs, {
  0: { category: categories.refinedCandidate, status: "完成", checked: true, boxes: [box] },
  1: { category: categories.refinedCandidate, status: "完成", checked: true, boxes: [box] },
});
assert.equal(counts.fullyCoveredPositiveImages, 1);
assert.equal(counts.completePositiveImages, 3, "missing results remain in the complete-annotation denominator");
const reportRow = { ...counts, runId: "fixture", label: "fixture", round: 1, seconds: 2, elapsedMs: 2000,
  status: "完成", runFailures: 0, issues: [], freeze: { version: 1, inputs: "i", truth: "t" }, timing: "whole-wall-v1" };
reportRow.score = scoreMosaicRun("mosaicRefine", reportRow);
const workbook = await createMosaicTaskWorkbook({ title: "fixture", stage: "mosaicRefine", totals: [reportRow] });
const zip = await Zip.loadAsync(await workbook.arrayBuffer());
const sheet = await zip.file("xl/worksheets/sheet1.xml").async("string");
assert.match(sheet, /人工框全覆盖图片比例/);
assert.match(sheet, /33\.33/);
{
  assert.match(gameImageRedrawLabels.jasna, /Jasna/);
  const calls = [], writes = [], persisted = [], text = [], activity = [], reread = [], translated = [];
  const layoutError = "译文无法以可读字号放入区域（21 × 4 像素）";
  const region = { text: "古い文字", translation: "旧译文", selected: true, x0: 2, y0: 2, x1: 84, y1: 33, error: layoutError };
  const pictures = ["good", "failed", "unpicked-rendered", "unselected-original"].map(id => ({ id, name: id, sourceFile: "source", width: 100, height: 40,
    selected: id === "failed", ocrCompleted: id !== "good", renderedFile: id === "unselected-original" ? "" : "old-" + id,
    renderedInput: "old-render-input", error: layoutError, noTranslationNeeded: id === "good", regions: [region],
    screening: { state: "candidate", sourceSkip: id === "good" ? "ja" : undefined,
      redrawOnly: id === "good" ? true : undefined, redrawSelected: id !== "unpicked-rendered" } }));
  const source = new Blob(["the same input"]);
  const canvasContext = {
    drawImage() {}, getImageData: () => ({ data: Uint8ClampedArray.from([24,26,30,255]) }),
    clearRect: () => assert.fail("typesetting must keep the Jasna background"),
    fillRect: () => assert.fail("typesetting must keep the Jasna background"),
    save() {}, beginPath() {}, rect() {}, clip() {}, restore() {},
    measureText: value => ({ width: value.length * 8 }),
    fillText: value => text.push(value),
  };
  globalThis.isTauri = true;
  globalThis.createImageBitmap = async () => ({ width: 100, height: 40, close() {} });
  globalThis.document = { createElement: () => ({ getContext: () => canvasContext, toBlob: callback => callback(new Blob(["typeset"])) }) };
  window.__TAURI_INTERNALS__ = { transformCallback: () => 1, async invoke(command, args) {
    if (command === "write_file_bytes") { calls.push("upload"); return; }
    assert.equal(command, "run_style_redraw");
    if (args.mode === "scheme-environments") {
      return { environments: { jasna: { executable: "E:/Jasna/jasna.exe", python: "E:/Python/python.exe" } }, softwareDirectory: "E:/App" };
    }
    assert.equal(args.profile.engine, "jasna");
    assert.equal(args.profile.operation, "scheme-image-batch");
    assert.equal(args.profile.detectionMode, "mask-repair");
    assert.equal(args.profile.textBackground, true);
    assert.equal(args.profile.jobs.length, 2);
    assert.equal(args.profile.jobs[0].input, args.profile.jobs[1].input);
    assert.deepEqual(args.profile.jobs.map(job => job.regions), [[{ box: [1, 1, 43, 12] }], [{ box: [1, 1, 43, 12] }]]);
    calls.push("batch");
    const send = data => args.progress.onmessage("JASNA_SCHEME_ITEM " + JSON.stringify(data));
    send({ id: "good", running: true });
    send({ id: "good", result: { image: "aW1hZ2U=" } });
    send({ id: "failed", result: { error: "未命中文字框" } });
    return { items: [{ id: "good" }, { id: "failed", error: "未命中文字框" }] };
  } };
  try {
    const result = await redrawGameImages(pictures, "jasna", "zh-CN", signal, {
      read: async () => source,
      prepare: (image, blob) => prepareGameImageRedraw(image, signal, {
        recognize: async () => {
          assert.equal(blob, source);
          reread.push(image.id);
          return [{ text: "開始", confidence: 99, x0: 1, y0: 1, x1: 43, y1: 12 }];
        },
        translate: async input => { translated.push(input); return "开始"; },
        validate: () => "", include: () => true, target: "zh-CN", confidence: 50,
      }),
      write: async (image, blob) => { writes.push([image.id, await blob.text()]); return { path: "new-" + image.id, hash: "hash-" + image.id }; },
      persist: async image => { persisted.push(image); },
    }, progress => activity.push(progress.completed), () => {});
    assert.deepEqual(result, { total: 2, failed: 1 }, persisted.map(row => row.screening?.redrawError).filter(Boolean).join("\n"));
    assert.deepEqual(calls, ["upload", "batch"]);
    assert.deepEqual(writes, [["good", "typeset"]]);
    assert.deepEqual(reread, ["good", "failed"]);
    assert.deepEqual(translated, ["開始", "開始"]);
    assert.deepEqual(text, ["开始"]);
    assert.equal(persisted[0].renderedFile, "new-good");
    assert.equal(persisted[0].selected, false);
    assert.equal(persisted[0].screening.redrawOnly, true);
    assert.equal(persisted[0].renderedInput, undefined);
    assert.equal(persisted[0].regions[0].error, "");
    assert.equal(persisted[0].regions[0].translation, "开始");
    assert.equal(persisted[0].regions[0].x0, 1);
    assert.equal(persisted[0].ocrCompleted, true);
    assert.equal(persisted[0].screening.sourceSkip, undefined);
    assert.equal(persisted[0].screening.redrawSelected, false);
    assert.equal(persisted[1].renderedFile, "old-failed");
    assert.equal(persisted[1].regions[0].error, layoutError);
    assert.equal(persisted[1].regions[0].translation, "旧译文");
    assert.equal(persisted[1].screening.redrawSelected, true);
    assert.match(persisted[1].screening.redrawError, /未命中文字框/);
    assert.equal(activity.at(-1), 2);
  } finally {
    delete globalThis.createImageBitmap;
    delete globalThis.document;
    delete globalThis.isTauri;
    delete window.__TAURI_INTERNALS__;
  }
}
{
  const picture = image("command", "command-hash", "旧译文");
  const line = { text: "開始", confidence: 95, x0: 1, y0: 1, x1: 43, y1: 12 };
  const scope = new AbortController().signal;
  const check = (first, second) => {
    const calls = [], translations = [];
    const result = prepareGameImageRedraw(picture, scope, {
      recognize: async verify => { calls.push(verify); return verify ? second : first; },
      translate: async text => { translations.push(text); return "开始"; },
      validate: () => "", include: text => text === "開始", target: "zh-CN", confidence: 50,
    });
    return { result, calls, translations };
  };
  const initial = check([line], []);
  assert.equal((await initial.result)[0].translation, "开始");
  assert.deepEqual(initial.calls, [undefined]);
  const missed = check([{ ...line, confidence: 30 }], [line]);
  assert.equal((await missed.result)[0].translation, "开始");
  assert.deepEqual(missed.calls, [undefined, true]);
  assert.deepEqual(missed.translations, ["開始"]);
  const stillMissing = check([], [{ ...line, text: "START" }, { ...line, confidence: 30 }]);
  await assert.rejects(stillMissing.result, /没有识别到符合当前语言和置信度/);
  assert.deepEqual(stillMissing.calls, [undefined, true]);
  assert.deepEqual(stillMissing.translations, []);
  const unscored = check([{ ...line, confidence: null }], [line]);
  await assert.rejects(unscored.result, /没有识别到符合当前语言和置信度/);
  assert.deepEqual(unscored.calls, [undefined]);
}
{
  const picture = { ...image("crafting", "crafting-hash", ""), width: 269, height: 103 };
  const line = (text, x0, y0, x1, y1) => ({ text, confidence: 90, x0, y0, x1, y1 });
  const base = line("ベース", 11, 8, 30, 14);
  const sub = line("サブ", 11, 58, 24, 64);
  const completed = line("完品", 161, 8, 180, 14);
  const stat = line("攻撃力 11", 13, 31, 38, 37);
  const lines = [base, completed, stat, sub];
  const run = async (rows, confirmedTerms, target = "zh-CN") => {
    const called = [];
    const regions = await prepareGameImageRedraw(picture, new AbortController().signal, {
      recognize: async () => rows,
      translate: async text => { called.push(text); return text === stat.text ? "攻击力 11" : "候选译文"; },
      validate: () => "", include: () => true, target, confidence: 50, confirmedTerms,
    });
    return { regions, called };
  };
  const translated = await run(lines);
  assert.deepEqual(translated.regions.map(region => [region.text, region.translation]), [
    ["ベース", "主材"], ["完品", "成品"], ["攻撃力 11", "攻击力 11"], ["サブ", "副材"],
  ]);
  assert.deepEqual(translated.called, ["攻撃力 11"]);
  const confirmed = await run(lines, new Map([["ベース", "底材"], ["完成品", "合成品"]]));
  assert.equal(confirmed.regions[0].translation, "底材");
  assert.equal(confirmed.regions[1].translation, "合成品");
  assert.equal(names.gameImageCraftingTerms([base, sub, { ...completed, x0: 11 }], "zh-CN").size, 0);
  assert.deepEqual((await run([base])).called, ["ベース"]);
  assert.equal((await run(lines, undefined, "zh-TW")).called.length, 4);
  const shield = line("短いバックラー", 25, 66, 90, 78);
  const staff = line("短い杖", 9, 30, 45, 40);
  const time = line("短い時間", 8, 42, 57, 52);
  const equipment = await run([shield, staff, time]);
  assert.deepEqual(equipment.called, ["短い時間"]);
  assert.deepEqual(equipment.regions.map(region => region.translation), ["短小圆盾", "短杖", "候选译文"]);
  assert.equal((await run([shield], new Map([["バックラー", "圆盾"]]))).regions[0].translation, "短圆盾");
  assert.deepEqual((await run([shield], undefined, "zh-TW")).called, ["短いバックラー"]);
  const price = line("売却額 540", 160, 39, 220, 47);
  const lockedPrice = await run([price]);
  assert.deepEqual(lockedPrice.called, []);
  assert.equal(lockedPrice.regions[0].translation, "售价 540");
}
{
  const picture = { ...image("marker", "marker-hash", "开始"), name: "marker01.png_", width: 100, height: 40,
    screening: { redrawOnly: true, redrawSelected: true } };
  const region = { ...picture.regions[0], translation: "开始", selected: true, x0: 1, y0: 1, x1: 40, y1: 11 };
  const input = new Blob(["source"], { type: "image/png" });
  const snapshots = [], log = [];
  let finishModel;
  const fakeResult = new Promise(resolve => { finishModel = resolve; });
  let samplingStarted;
  const sampled = new Promise(resolve => { samplingStarted = resolve; });
  const oldGetItem = localStorage.getItem;
  localStorage.getItem = key => key === "llmchat-comfy-directory" ? "E:/ComfyUI" : oldGetItem(key);
  globalThis.isTauri = true;
  globalThis.createImageBitmap = async () => ({ width: 100, height: 40, close() {} });
  let sourceReads = 0;
  globalThis.FileReader = class {
    async readAsDataURL(blob) {
      if (blob === input) sourceReads++;
      this.result = "data:image/png;base64," + Buffer.from(await blob.arrayBuffer()).toString("base64");
      this.onload();
    }
  };
  window.__TAURI_INTERNALS__ = { transformCallback: () => 1, async invoke(command, args) {
    if (command !== "run_style_redraw") return;
    assert.equal(args.mode, "model");
    // Auto mode can execute the second source region first because jobs are grouped by model.
    args.progress.onmessage("区域 2 / 2 · 已提交，等待 ComfyUI");
    args.progress.onmessage("区域 2 / 2 · 采样 4 / 8");
    samplingStarted();
    return fakeResult;
  } };
  try {
    const run = redrawGameImages([picture], "turbo", "zh-CN", signal, {
      read: async () => input,
      prepare: async (_picture, _blob, report) => {
        report("正在重新识字与定位", "info");
        report("正在翻译图片文字", "info");
        return [region, { ...region, text: "終了", translation: "结束", x0: 45, x1: 95 }];
      },
      write: async () => ({ path: "rendered/panel.png", hash: "output" }),
      persist: async () => {},
    }, value => snapshots.push(value), (message, level) => log.push([message, level]));
    try {
      await Promise.race([sampled, run.then(() => assert.fail("Must receive model progress before saving: " + log.map(([message]) => message).join(" | ")))]);
      const current = snapshots.at(-1);
      assert.equal(current.detail, "marker01.png_ · 区域 2 / 2 · 「終了」");
      assert.equal(current.redrawSampling?.current, 4);
      assert.equal(current.redrawSampling?.total, 8);
      assert.equal(current.completed, 0);
      assert.equal(gameImageRedrawSummary(current, false, true).percent, 25);
      assert.equal(gameImageRedrawSummary(current, false).percent, 0, "A stopped attempt has no in-flight progress");
      assert.ok(log.some(([detail]) => detail === "marker01.png_ · 区域 2 / 2 · 采样 4 / 8"), "worker progress is retained in the output log");
      assert.ok(snapshots.some(({detail}) => detail.includes("重新识字与定位")));
      assert.ok(snapshots.some(({detail}) => detail.includes("正在等待 ComfyUI 重绘")));
    } finally {
      finishModel({ image: "aW1hZ2U=" });
      await run;
    }
    assert.ok(snapshots.some(({detail}) => detail.includes("正在保存重绘结果")));
    assert.equal(gameImageRedrawSummary(snapshots.at(-1), false, true).percent, 100);

    let regionsToWrite, checkedOutput;
    const untouched = {...region, text: "開始"};
    const needsModel = { ...region, text: "終了", translation: "结束", x0: 45, x1: 95, redrawWorkflow: "texture" };
    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command !== "run_style_redraw") return;
      if (args.mode === "auto-layout")
        return { image: "bG9jYWw=", renderedBoxes: [[1, 1, 42, 12], null] };
      assert.equal(args.mode, "model");
      assert.equal(args.profile.localImage, "bG9jYWw=");
      assert.deepEqual(args.regions, [{ box: [45, 1, 95, 11], translation: "结束", workflow: "texture" }]);
      return { image: "Y29tYmluZWQ=", renderedBoxes: [[44, 1, 96, 11]] };
    };
    sourceReads = 0;
    assert.deepEqual(await redrawGameImages([picture], "auto", "zh-CN", signal, {
      read: async () => input, prepare: async () => [untouched, needsModel],
      classification: { model: "vision" },
      rereadOutline: async (blob, rows, context, _report, rendered) => {
        assert.equal(rendered, true);
        assert.equal(await blob.text(), "combined");
        assert.deepEqual(context, []);
        assert.deepEqual(rows.map(({x0, x1}) => [x0, x1]), [[44, 96]]);
        return [{ text: "结東" }];
      },
      write: async (_image, output, regions) => {
        assert.equal(await output.text(), "combined");
        regionsToWrite = regions;
        return { path: "rendered/mixed.png", hash: "mixed" };
      },
      persist: async value => { checkedOutput = value; },
    }, value => snapshots.push(value), () => {}), { total: 1, failed: 0 });
    assert.equal(sourceReads, 1, "Layout and generation reuse the original encoding");
    assert.equal(checkedOutput.completed, true);
    assert.equal(checkedOutput.regions[0].reviewReason, undefined);
    assert.equal(checkedOutput.regions[1].translation, "结束");
    assert.match(checkedOutput.regions[1].reviewReason, /结東/);
    assert.match(checkedOutput.screening.reason, /1 区待核对/);
    assert.deepEqual(regionsToWrite.map(({x0, x1}) => [x0, x1]), [[1, 42], [44, 96]]);
    assert.ok(snapshots.some(({detail, redrawFraction}) => detail.includes("本地已处理 1 区") && redrawFraction === 0.5));

    const nativeAsset = { ...picture, id: "cf26cc508ab3b678" };
    const referencePath = "E:/Game/LLMChat-JSON/images/native-references/" + nativeAsset.id + ".json";
    const sha = Buffer.from(await crypto.subtle.digest("SHA-256", await input.arrayBuffer())).toString("hex");
    for (const currentSource of [true, false]) {
      const reference = { version: 1, label: "売却額", sourceSha256: currentSource ? sha : "stale",
        visible: "iVBORw0KGgo-before", withoutLabel: "iVBORw0KGgo-clean" };
      const payload = new TextEncoder().encode(JSON.stringify(reference));
      const notes = [];
      let sentToWorker = false;
      window.__TAURI_INTERNALS__.invoke = async (command, args) => {
        if (command === "file_stat" || command === "read_file_bytes") {
          assert.equal(args.path, referencePath);
          return command === "file_stat" ? [payload.byteLength, 1] : payload.buffer;
        }
        if (command !== "run_style_redraw") return;
        assert.equal(args.mode, "auto-layout");
        assert.deepEqual(args.profile.nativeOutlineReference, currentSource ? {
          label: reference.label, visible: reference.visible, withoutLabel: reference.withoutLabel,
        } : undefined);
        sentToWorker = true;
        return { unchanged: true, renderedBoxes: [[1, 1, 42, 12]] };
      };
      assert.deepEqual(await redrawGameImages([nativeAsset], "auto", "zh-CN", signal, {
        imageProjectFolder: "E:/Game/LLMChat-JSON/images",
        read: async () => input, prepare: async () => [untouched],
        write: async () => assert.fail("unchanged result"), persist: async () => {},
      }, () => {}, message => notes.push(message)), { total: 1, failed: 0 });
      assert.ok(sentToWorker);
      assert.equal(notes.some(message => message.includes("与当前原图不匹配")), !currentSource);
    }

    const tiny = { ...needsModel, y1: 10, redrawWorkflow: undefined };
    const panel = { ...picture, file: "img/pictures/tips/marker01.png_" };
    for (const partial of [true, false]) {
      let persisted, writes = 0;
      const notices = [];
      window.__TAURI_INTERNALS__.invoke = async (command, args) => {
        if (command !== "run_style_redraw") return;
        assert.equal(args.mode, "auto-layout");
        return partial ? { image: "bG9jYWw=", renderedBoxes: [[1, 1, 42, 12], null] } : {};
      };
      const done = await redrawGameImages([panel], "auto", "zh-CN", signal, {
        read: async () => input, prepare: async () => partial ? [untouched, tiny] : [tiny],
        write: async (_image, output, rendered) => {
          writes++;
          assert.equal(await output.text(), "local");
          assert.equal(rendered.length, 1);
          return { path: "rendered/partial.png", hash: "partial" };
        },
        persist: async image => { persisted = image; },
      }, () => {}, (text, level) => notices.push([text, level]));
      assert.deepEqual(done, { total: 1, failed: 0 }, notices.map(([line]) => line).join("\n"));
      assert.equal(writes, partial ? 1 : 0);
      assert.equal(persisted.completed, partial);
      assert.equal(persisted.screening.redrawSelected, false);
      assert.match(persisted.regions.at(-1).reviewReason, /保留原字/);
      assert.ok(notices.some(([text, level]) => level === "warning" && text.includes("保留原字 1 区")));
      const view = gameImageListStatus(persisted, { target: "zh-CN" });
      assert.equal(view.group, "confirm");
      assert.match(view.label, /保留原字 1 区/);
    }

    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command !== "run_style_redraw") return;
      if (args.mode === "auto-layout") return {};
      assert.deepEqual(args.profile.protectBoxes, [[45, 1, 67, 10]]);
      assert.deepEqual(args.regions, [{ box: [70, 1, 95, 11], translation: "结束", workflow: "texture" }]);
      return { image: "Y29tYmluZWQ=", renderedBoxes: [[70, 1, 95, 11]] };
    };
    assert.deepEqual(await redrawGameImages([panel], "auto", "zh-CN", signal, {
      read: async () => input, prepare: async () => [{ ...tiny, x1: 67 }, { ...needsModel, x0: 70 }],
      write: async (_image, _output, rendered) => {
        assert.equal(rendered.length, 1);
        return { path: "rendered/protected.png", hash: "protected" };
      },
      persist: async () => {},
    }, () => {}, () => {}), { total: 1, failed: 0 });

    let denseResult;
    const panelRows = [
      untouched, { ...untouched, x1: 35, y0: 17, y1: 27 },
      { ...tiny, text: "短い剣", translation: "短剑", x0: 60, x1: 90, y0: 1, y1: 14 },
      { ...tiny, text: "見た目は剣", translation: "外观看上去像剑。", x0: 45, x1: 96, y0: 18, y1: 31 },
    ];
    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command !== "run_style_redraw") return;
      assert.equal(args.mode, "auto-layout");
      return { image: "bG9jYWw=", renderedBoxes: [[1, 1, 42, 12], [1, 17, 35, 27], null, null] };
    };
    assert.deepEqual(await redrawGameImages([panel], "auto", "zh-CN", signal, {
      read: async () => input, prepare: async () => panelRows,
      write: async (_image, _output, rendered) => {
        assert.equal(rendered.length, 2);
        return { path: "rendered/dense.png", hash: "dense" };
      },
      persist: async (updated) => { denseResult = updated; },
    }, () => {}, () => {}), { total: 1, failed: 0 });
    assert.deepEqual(denseResult.regions.filter(row => row.reviewReason?.includes("保留原字")).map(row => row.text),
      ["短い剣", "見た目は剣"]);

    let croppedResult;
    const cropped = { ...tiny, y1: 20, text: "画面表示", translation: "画面显示" };
    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command !== "run_style_redraw") return;
      assert.equal(args.mode, "auto-layout");
      return { image: "bG9jYWw=", renderedBoxes: [[1, 1, 42, 12], null], retainedTransparentIndices: [1] };
    };
    assert.deepEqual(await redrawGameImages([panel], "auto", "zh-CN", signal, {
      read: async () => input, prepare: async () => [untouched, cropped],
      write: async (_image, _output, rendered) => {
        assert.equal(rendered.length, 1);
        return { path: "rendered/cropped.png", hash: "cropped" };
      },
      persist: async updated => { croppedResult = updated; },
    }, () => {}, () => {}), { total: 1, failed: 0 });
    assert.match(croppedResult.regions[1].reviewReason, /无法安全分离透明图的文字与底图/);
    assert.match(gameImageListStatus(croppedResult, { target: "zh-CN" }).label, /保留原字 1 区/);
    assert.equal(gameImageListStatus(croppedResult, { target: "zh-CN" }).group, "confirm");
    assert.equal(unityImageCanApply(croppedResult, "zh-CN"), false);
    const approvedCoverage = approveGameImageRedrawCoverage(croppedResult);
    assert.equal(unityImageCanApply(approvedCoverage, "zh-CN"), true);
    const nextVersion = { ...approvedCoverage, renderedHash: "later", screening: { ...approvedCoverage.screening, redrawResultHash: "later" } };
    assert.equal(unityImageCanApply(nextVersion, "zh-CN"), false);

    const unchanged = { ...untouched, translation: untouched.text };
    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command !== "run_style_redraw") return;
      assert.equal(args.mode, "auto-layout");
      return { renderedBoxes: [[1, 1, 42, 12], null], retainedTransparentIndices: [1] };
    };
    assert.deepEqual(await redrawGameImages([panel], "auto", "zh-CN", signal, {
      read: async () => input, prepare: async () => [unchanged, cropped],
      write: async () => assert.fail("没有像素变化时不保存译图"),
      persist: async updated => { croppedResult = updated; },
    }, () => {}, () => {}), { total: 1, failed: 0 });
    assert.equal(croppedResult.screening.state, "review");
    assert.equal(croppedResult.screening.redrawSelected, false);
    assert.equal(croppedResult.completed, false);
    assert.match(croppedResult.regions[1].reviewReason, /无法安全分离透明图的文字与底图/);

    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command !== "run_style_redraw") return;
      assert.equal(args.mode, "auto-layout");
      return { retainedLogoIndices: [0, 1] };
    };
    assert.deepEqual(await redrawGameImages([{ ...panel, name: "title_logo.png" }], "auto", "zh-CN", signal, {
      read: async () => input, prepare: async () => [untouched, cropped],
      write: async () => assert.fail("需要核对的标题不能保存译图"),
      persist: async updated => { croppedResult = updated; },
    }, () => {}, () => {}), { total: 1, failed: 0 });
    assert.equal(croppedResult.screening.state, "review");
    assert.equal(croppedResult.screening.redrawError, undefined);
    assert.deepEqual(croppedResult.regions.map(region => region.translation), [untouched.translation, cropped.translation]);
    assert.equal(gameImageListStatus(croppedResult, { target: "zh-CN" }).label, "保留原字 2 区");
    assert.match(croppedResult.regions[0].reviewReason, /标题文字与装饰无法安全分离/);

    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command !== "run_style_redraw") return;
      assert.equal(args.mode, "auto-layout");
      return { renderedBoxes: [[1, 1, 42, 12]], unchanged: true };
    };
    assert.deepEqual(await redrawGameImages([panel], "auto", "zh-CN", signal, {
      read: async () => input, prepare: async () => [unchanged],
      write: async () => assert.fail("原图像素完全一致时不创建译图"),
      persist: async updated => { croppedResult = updated; },
    }, () => {}, () => {}), { total: 1, failed: 0 });
    assert.equal(croppedResult.screening.state, "not-needed");
    assert.equal(croppedResult.noTranslationNeeded, true);

    const wordmarks = [
      { ...panel, id: "logo-one", file: "img/pictures/circle_logo.png", name: "circle_logo.png_" },
      { ...panel, id: "logo-two", file: "img/titles1/circle_logo.png", name: "circle_logo.png_" },
    ];
    const observed = [], logoStates = [];
    let secondReading = "グレイグリード";
    const wordmarkIO = {
      read: async () => input,
      wordmark: { recognize: async image => {
        observed.push(image.id);
        return [{ ...untouched, text: image.id === "logo-one" ? "グレイグリード" : secondReading },
          { ...cropped, text: image.id === "logo-one" ? "GravGreed" : "Grail Greed" }];
      } },
      prepare: async () => assert.fail("待核对的字标不能交给翻译模型"),
      write: async () => assert.fail("待核对的专名不能写入译图"),
      persist: async updated => { logoStates.push(updated); },
    };
    assert.deepEqual(await redrawGameImages(wordmarks, "auto", "zh-CN", signal, wordmarkIO, () => {}, () => {}),
      { total: 2, failed: 0 });
    assert.deepEqual(observed, ["logo-one", "logo-two"]);
    assert.deepEqual(logoStates.map(image => image.regions[0].translation), ["格雷格里德", "格雷格里德"]);
    assert.ok(logoStates.every(image => image.screening.state === "review" && !image.selected && !image.completed));
    secondReading = "グレイグリッド";
    logoStates.length = 0;
    assert.deepEqual(await redrawGameImages(wordmarks, "auto", "zh-CN", signal, wordmarkIO, () => {}, () => {}),
      { total: 2, failed: 0 });
    assert.ok(logoStates.every(image => image.regions[0].translation === "" && !image.completed));
    assert.equal(croppedResult.completed, false);
  } finally {
    finishModel({ image: "aW1hZ2U=" });
    delete globalThis.createImageBitmap;
    delete globalThis.FileReader;
    delete globalThis.isTauri;
    delete window.__TAURI_INTERNALS__;
    localStorage.getItem = oldGetItem;
  }
}
{
  const tile = { x: 10, y: 20, drawnWidth: 200, drawnHeight: 100, left: 5, top: 10, width: 100, height: 50 };
  const prior = { text: "短い剣", confidence: 85, x0: 20, y0: 23, x1: 49, y1: 35 };
  const line = { text: "短い剣", confidence: 91, x0: 42, y0: 44, x1: 100, y1: 70 };
  assert.deepEqual(locateRedrawReadLine([line], tile, prior), { ...line, x0: 21, y0: 22, x1: 50, y1: 35 });
  assert.equal(locateRedrawReadLine([{ ...line, x0: 160, x1: 205 }], tile, prior), undefined);
  assert.equal(locateRedrawReadLine([{ ...line, text: "RARE" }], tile, prior), undefined);
  const densePrior = { ...prior, text: "充填", y0: 71, y1: 78 };
  const previousDense = { ...prior, text: "RARE", y0: 66, y1: 71 };
  const followingDense = { ...prior, text: "属性", y0: 79, y1: 84 };
  const crop = gameRedrawRowCrop(densePrior, [previousDense, followingDense], 200, 152);
  assert.equal(crop.top, 71);
  assert.equal(crop.top + crop.height, 78);
  const cropAtEnd = gameRedrawRowCrop({ ...densePrior, y0: 148, y1: 152 }, [], 200, 152);
  assert.equal(cropAtEnd.top + cropAtEnd.height, 152);
  assert.equal(locateRedrawReadLine([line, { ...line, text: "長い剣" }], tile, prior), undefined);
  const asset = { file: "assets/unknown.png", width: 1000, height: 500 };
  const top = { text: "合成屋シトウラ", confidence: 90, x0: 8, x1: 324, y0: 9, y1: 54 };
  const roman = { text: "MergeCraft - Situla", confidence: 90, x0: 50, x1: 277, y0: 59, y1: 83 };
  const bilingual = names.visibleGameImageNames([top, roman]);
  assert.deepEqual([...bilingual], [["シトウラ", "Situla"]]);
  assert.equal(names.visibleGameImageNames([top, { ...roman, text: "MergeCraft - Garnet" }]).size, 0);
  const glossary = names.collectGameImageNames([], "fixture", "zh-CN", '[{"src":"シトウラ","dst":"西图拉"}]');
  assert.equal(names.withVisibleGameImageNames(glossary, bilingual).terms.get("シトウラ"), "西图拉");
  assert.equal(await names.translateNamedImageText("入手順", () => assert.fail("已知界面术语不应重译"), "zh-CN", glossary), "获取顺序");
  const reading = { ...top, text: "グレイグリード" };
  const latin = { ...roman, text: "GravGreed" };
  const pair = [[reading, latin], [{ ...roman, text: "Grail" }, reading]];
  assert.deepEqual(names.checkGameWordmark(pair), { reading: reading.text, candidate: "格雷格里德", confirmed: "" });
  assert.equal(names.checkGameWordmark([[reading], [{ ...reading, text: "グレイグリッド" }]]).candidate, "");
  assert.equal(names.checkGameWordmark(pair, new Map([[reading.text, "格雷格里德"]])).confirmed, "格雷格里德");
  const misleadingGlobal = '[{"src":"グレイグリード","dst":"灰色网格"}]';
  const pendingProject = names.collectGameImageNames([], "rpg-mz", "zh-CN", misleadingGlobal, []);
  assert.equal(names.checkGameWordmark(pair, pendingProject.confirmedTerms).confirmed, "");
  const savedProject = names.collectGameImageNames([], "rpg-mz", "zh-CN", misleadingGlobal, [
    {src: reading.text, dst: "格雷格里德", target: "zh-CN"},
    {src: reading.text, dst: "グレイグリード", target: "ja"},
  ]);
  assert.equal(names.checkGameWordmark(pair, savedProject.confirmedTerms).confirmed, "格雷格里德");
  assert.equal(savedProject.terms.get(reading.text), "格雷格里德");
  const first = { text: "はじめから", translation: "开始新游戏", x0: 20, x1: 135, y0: 100, y1: 121 };
  const next = { text: "つづきから", translation: "继续游戏", x0: 21, x1: 113, y0: 145, y1: 165 };
  const art = { text: "タイトル", translation: "旅行记", x0: 236, x1: 740, y0: 5, y1: 146 };
  assert.equal(redrawWorkflowFromLayout(asset, first, [first]), undefined, "a short line alone is insufficient to choose the UI workflow");
  assert.equal(redrawWorkflowFromLayout(asset, first, [first, next, art]), "ui");
  assert.equal(redrawWorkflowFromLayout({ ...asset, file: "assets/ui/menu-01.png" }, first, [first]), "ui");
  const tip = { name: "marker01.png_", file: "img/pictures/tips/marker01.png_", width: 398, height: 152 };
  const measuredLabel = { text: "マーカー", translation: "标记", x0: 193, x1: 230, y0: 71, y1: 85 };
  const aligned = { ...measuredLabel, x0: 279, x1: 318 };
  assert.equal(redrawWorkflowFromLayout(tip, measuredLabel, [measuredLabel, aligned]), "ui", "Measured compact labels can use the faster workflow");
  assert.equal(redrawWorkflowFromLayout(tip, measuredLabel, [measuredLabel]), "texture", "A lone label in a textured image keeps the original route");
  const longTip = { ...measuredLabel, translation: "奇怪的小圆盾" };
  assert.equal(redrawWorkflowFromLayout(tip, longTip, [longTip, aligned]), "texture");
  const tinyTip = { ...measuredLabel, y1: 77 };
  assert.equal(redrawWorkflowFromLayout(tip, tinyTip, [tinyTip, { ...aligned, y1: 77 }]), "texture", "Tiny but aligned labels still require the texture route");
  assert.equal(redrawWorkflowFromLayout({ ...asset, file: "logo_main.png" }, art, [art]), "lettering");
  const forced = { ...first, redrawWorkflow: "lettering" };
  assert.equal(redrawWorkflowFromLayout(asset, forced, [forced, next]), "lettering");
  const orphan = { ...first, x0: 540, x1: 630, y0: 380, y1: 401 };
  const messages = [];
  const report = message => messages.push(message);
  const pending = [first, next, orphan];
  assert.deepEqual(await resolveAutomaticRedraw(asset, pending, [0], new Blob(), "", undefined, signal, report), ["ui"],
    "A locally rendered peer still informs the remaining region, and locally rendered unknown styles are skipped");
  assert.deepEqual(messages, []);
  assert.deepEqual(await resolveAutomaticRedraw(asset, pending, [2, 0], new Blob(), "", undefined, signal, report), ["lettering", "ui"]);
  assert.match(messages[0], /1 个待判断区域/);
  assert.match(gameImageRedrawLabels.auto, /自动/);
}
{
  const candidate = { ...image("status-fixture", "source", "打开"), completed: false,
    screening: { ...screened.screening, state: "candidate" } };
  const out = { ...candidate, completed: true, renderedFile: "rendered/example.png", renderedHash: "r1", renderedKind: "generated" };
  const redrawing = { ...out, screening: { ...candidate.screening, redrawOnly: true, redrawSelected: true } };
  const redrawn = { ...out, screening: { ...candidate.screening, redrawOnly: true, redrawResultHash: "r1" } };
  const semanticError = "译文语义待确认：上下文不足";
  const review = { ...candidate, regions: [{ ...candidate.regions[0], error: semanticError }] };
  const check = (row, options) => gameImageListStatus(row, { target: "zh-CN", ...options });
  assert.deepEqual(check(candidate), { group: "pending", stage: "render", label: "待普通出图" });
  assert.equal(check(candidate, { paused: "render" }).label, "已暂停 · 待普通出图");
  assert.equal(check(candidate, { active: "render" }).group, "running");
  assert.equal(check(review, { failure: "区域 1：" + semanticError }).group, "confirm");
  assert.equal(check(candidate, { failure: "区域 1：译文无法以可读字号放入区域" }).stage, "render");
  assert.equal(check(redrawing, { applied: { [out.id]: "r1" } }).label, "待 AI 重绘");
  assert.deepEqual(check(redrawn, { applied: {} }), { group: "output", label: "待应用", source: "AI 风格重绘" });
  assert.equal(check(redrawn, { applied: { [out.id]: "r1" } }).label, "已应用");
  assert.equal(check(redrawn, { applied: { [out.id]: "old" } }).label, "旧版已应用");
  assert.equal(check({ ...out, selected: false }, { applied: {} }).label, "未勾选写回");
  const skipped = screening.moveScreenedImageToGroup(candidate, "no-text");
  assert.equal(check(skipped, { failure: "旧排版错误" }).group, "original");
  const labels = [candidate, redrawing, redrawn, skipped].map(row => check(row).group);
  assert.equal(gameImageListGroups.reduce((sum, [group]) => sum + labels.filter(label => label === group).length, 0), labels.length);
}
{
  const preImport = { ...image("full-image", "source"), ocrCompleted: false, noTranslationNeeded: true,
    error: "识别失败", screening: { ...screened.screening, sourceSkip: "ja", state: "no-text", refineFailed: true },
    regions: [{ ...image("old", "source").regions[0], error: "旧译文失败" }] };
  const output = { path: "rendered/full-image.png", hash: "approved" };
  const legacy = { ...preImport, renderedKind: "imported", renderedFile: output.path, renderedHash: output.hash, completed: true, error: "" };
  const adopted = adoptGameImageImport({ ...preImport, screening: { ...preImport.screening,
    manualGroup: true, redrawOnly: true, redrawSelected: true, redrawError: "上一次重绘失败" } }, output);
  assert.equal(adopted.noTranslationNeeded, false);
  assert.equal(adopted.screening.redrawError, undefined);
  assert.equal(adopted.screening.redrawSelected, false);
  assert.equal(adoptGameImageImport(preImport, output, true).screening.redrawResultHash, output.hash);
  for (const saved of [legacy, adopted]) {
    const reopened = normalizeUnityImageSelection(JSON.parse(JSON.stringify(saved)));
    assert.equal(reopened.selected, true, "旧筛选结果不应改变已采用译图的勾选状态");
    assert.equal(unityImageReadyForTarget(reopened, "zh-CN"), true);
    assert.deepEqual(gameImageBatchErrors([reopened]), []);
    assert.deepEqual(gameImageListStatus(reopened, { failure: "旧译文失败", applied: {} }),
      { group: "output", label: "待应用", source: "导入译图" });
    const unexpected = async () => { assert.fail("完整译图不需要重新读取原图、OCR、翻译或排版"); };
    for (const mode of ["recognize", "translate-only", "render"]) {
      const run = await translate([reopened], { read: unexpected, recognize: unexpected, translate: unexpected,
        render: unexpected, write: unexpected, checkRendered: async () => true }, mode);
      assert.equal(run.result.images[0].completed, true);
      assert.equal(run.result.images[0].renderedHash, output.hash);
      assert.equal(run.outcomes.length, 0);
    }
  }
  const missing = await translate([adopted], { checkRendered: async () => false }, "render");
  assert.match(missing.result.message, /人工采用的译图文件缺失/);
  assert.equal(unityImageReadyForTarget({ ...adopted, completed: false }, "zh-CN"), false);
  assert.equal(unityImageReadyForTarget({ ...adopted, renderedKind: "generated" }, "zh-CN"), false, "普通出图仍校验区域失败");
}
{
  const template = { ...image("pending-layout", "source"), width: 160, height: 80 };
  const pending = { ...template, regions: [
    { ...template.regions[0], text: "攻撃力が上がった", translation: "攻击力提高了" },
    { ...template.regions[0], text: "RARE 6", translation: "", x0: 80, x1: 150 },
  ] };
  const inScope = screening.gameImageRegionLanguageFilter("ja", "zh-CN", true, true);
  const regions = selectedGameImageRegions(pending, 50, inScope);
  assert.deepEqual(regions.map(region => region.text), ["攻撃力が上がった"]);
  assert.equal(gameImageRedrawBlockReason(pending, regions, "zh-CN"), "");
  assert.match(gameImageRedrawBlockReason(pending, pending.regions, "zh-CN"), /缺少当前目标语言/);
  assert.match(gameImageRedrawBlockReason(pending, [{ ...regions[0], error: "译文语义待确认" }], "zh-CN"), /核对译文/);
  assert.equal(gameImageRedrawBlockReason(pending, [{ ...regions[0], error: "译文无法以可读字号放入区域" }], "zh-CN"), "");

  const saved = { ...pending, id: "adopted-redraw", completed: true, renderedFile: "rendered/saved.png",
    renderedKind: "generated", renderedHash: "saved", screening: { redrawResultHash: "saved" } };
  let reviewed = 0, lastProgress;
  const completed = await processUnityImages({ entries: [], images: [saved, pending] }, signal, {
    targetLanguage: "zh-CN", includeRegion: inScope, reviewModel: "reviewer",
    review: async (row, region) => { assert.equal(row.id, pending.id); reviewed++; return region.translation; },
    validate: () => "", persist: async () => {},
  }, progress => { lastProgress = progress; }, 50, "translate-only");
  assert.equal(reviewed, 1);
  assert.equal(lastProgress.total, 1, "已采用的重绘结果不计入本轮复核进度");
  assert.equal(lastProgress.completed, 1);
  assert.equal(completed.images[0], saved);
}
console.log("PASS semantic review and redraw scope parity, adopted output recovery, OCR and reference scoring, Jasna redraw, coverage and Excel export");
