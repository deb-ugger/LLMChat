import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

async function fixture(name, customize = source => source) {
  const url = new URL(name, import.meta.url);
  let source = customize((await readFile(url, "utf8")).split("const {chromium}=")[0]);
  source = source.replaceAll("import.meta.url", JSON.stringify(url.href))
    .replace('from "esbuild"', "from " + JSON.stringify(new URL("../node_modules/esbuild/lib/main.js", import.meta.url).href))
    .replace('from "jszip"', "from " + JSON.stringify(new URL("../node_modules/jszip/lib/index.js", import.meta.url).href));
  return (await import("data:text/javascript;base64," + Buffer.from(source + "\nexport {bundle};").toString("base64"))).bundle;
}
const { chromium } = createRequire(import.meta.url)(process.env.IMAGE_BROWSER_TEST_PLAYWRIGHT);
const browser = await chromium.launch({ executablePath: process.env.IMAGE_BROWSER_TEST_EXECUTABLE, headless: true });
const errors = [];
async function open(bundle) {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const html = "<style>" + bundle.outputFiles.find(file => file.path.endsWith(".css")).text
    + "\n*{box-sizing:border-box}body{margin:0}#root{height:100vh}</style><div id='root'></div>";
  await context.route("http://localhost:14277/**", route => route.fulfill({ contentType: "text/html", body: html }));
  const page = await context.newPage(); page.on("pageerror", error => errors.push(error.message));
  await page.goto("http://localhost:14277/"); await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  return { page, context };
}
try {
  const scheme = await fixture("./scheme-test-page-check.mjs");
  let { page, context } = await open(scheme);
  await page.getByRole("combobox", { name: "数据集", exact: true }).selectOption("fixture");
  const rows = page.locator(".scheme-test-browser .scheme-test-tile");
  await rows.first().locator(".training-dataset-sample").click();
  for (const checkbox of await page.locator(".scheme-test-scheme-select input[type=checkbox]").all()) await checkbox.uncheck();
  await page.locator("[data-scheme-id=jasna]").getByRole("checkbox").check();
  await rows.first().getByRole("checkbox").check(); await rows.nth(1).getByRole("checkbox").check();
  await page.getByRole("button", { name: "加入任务队列", exact: true }).click();
  await page.getByRole("button", { name: "测试任务队列", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "测试完成" }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.schemeBatches.map(batch => batch.jobs.length)), [2]);
  assert.equal(await page.evaluate(() => new Set(window.runs.map(run => run.promptId)).size), 1);
  assert.ok(await page.evaluate(() => window.runs.every(run => run.engine === "jasna" && run.boxes.length === 1)));
  assert.match(await page.locator('.scheme-result:not(.scheme-result-original) .scheme-result-title').first().innerText(),/本批耗时 37\.6 秒/,'backend batch duration updates an already streamed result');
  await page.locator('.scheme-result:not(.scheme-result-original) .image-canvas-stage>img').first().waitFor();
  assert.equal(await page.locator('.scheme-result:not(.scheme-result-original) .image-canvas-stage>img').count(),1,'timing-only summaries keep the streamed image blob');
  const resultCount = await page.locator(".scheme-result:not(.scheme-result-original)").count();
  await page.evaluate(() => window.holdScheme = true);
  await page.getByRole("button", { name: "测试任务队列", exact: true }).click();
  await page.waitForFunction(() => window.runs.length === 3);
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "已停止" }).waitFor();
  assert.equal(await page.evaluate(() => window.runs.length), 3, "stop skips the untouched second item");
  assert.equal(await page.locator(".scheme-result:not(.scheme-result-original)").count(), resultCount);
  assert.ok(await page.evaluate(() => window.schemeCancellations.at(-1).id === window.schemeBatches.at(-1).promptId));
  await page.evaluate(() => window.holdScheme = false);
  await page.locator(".scheme-test-queue-item").nth(1).getByRole("checkbox").uncheck();
  await page.getByRole("button", { name: "测试已选图片", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "测试完成" }).waitFor();
  assert.equal(await page.evaluate(() => window.schemeBatches.at(-1).jobs.length), 1);
  await page.evaluate(()=>window.schemeCacheHit=true);
  await page.getByRole("button",{name:"测试当前图",exact:true}).click();await page.getByRole("status").filter({hasText:"测试完成"}).waitFor();
  assert.match(await page.locator('.scheme-result:not(.scheme-result-original) .scheme-result-title').last().innerText(),/复用缓存/);
  await page.evaluate(()=>window.cacheClearFail=true);
  await page.locator('.scheme-test-queue-item').first().click({button:'right'});await page.getByRole('menuitem',{name:'从队列移除',exact:true}).click();
  await page.waitForFunction(()=>window.notices.some(item=>item.message.includes('模拟缓存清理失败')));
  assert.equal(await page.locator('.scheme-test-queue-item').count(),2,'failed disk cleanup keeps the queue and its result references for retry');
  await page.evaluate(()=>window.cacheClearFail=false);
  await page.locator('.scheme-test-queue-item').first().click({button:'right'});await page.getByRole('menuitem',{name:'从队列移除',exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll('.scheme-test-queue-item').length===1);
  assert.ok(await page.evaluate(()=>window.cacheClears.at(-1).retained.length>0),'removal protects other images results');

  // Exercise the actual adapter independently of the page's model fixture.
  const protocol = await build({ stdin: { resolveDir: fileURLToPath(new URL("../src/", import.meta.url)), loader: "ts",
    contents: 'import {runJasnaSchemeBatch,clearJasnaSchemeCache} from "./benchmark/schemeTests";window.runProtocol=runJasnaSchemeBatch;window.clearProtocol=clearJasnaSchemeCache;' },
    bundle: true, write: false, platform: "browser", format: "iife", plugins: [{ name: "protocol", setup(builder) {
      builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: "core", namespace: "protocol" }));
      builder.onLoad({ filter: /.*/, namespace: "protocol" }, () => ({ contents: "export class Channel{};export const invoke=(...args)=>window.protocolInvoke(...args);export const isTauri=()=>true;" }));
      builder.onLoad({ filter: /[\\/]gameMosaic\.ts$/ }, () => ({ contents: "export const mosaicModelChoices=[],mosaicDefaultSteps={};export const redrawMosaic=()=>{},cancelMosaicRedraw=()=>{};", loader: "ts" }));
      builder.onLoad({ filter: /[\\/]jasna\.ts$/ }, () => ({ contents: "export const cancelJasna=()=>{};", loader: "ts" }));
    } }] });
  await page.addScriptTag({ content: protocol.outputFiles[0].text });
  const checked = await page.evaluate(async () => {
    const invokeCalls = [], events = [], statuses = [];
    const config = { executable: "E:/Jasna/jasna.exe", python: "D:/python.exe", stateDirectory: "E:/state", outputDirectory: "E:/out" };
    const jobs = ["one", "two"].map(id => ({ id, source: new Blob([id]), boxes: [[1, 2, 3, 4]] }));
    let controller = new AbortController(), mode = "normal";
    window.protocolInvoke = async (command, args) => {
      invokeCalls.push({ command, args });
      if (command === "write_file_bytes") { if (mode === "abort-stage") controller.abort(); return; }
      args.progress.onmessage("checking installation");
      const first = args.profile.jobs[0];
      args.progress.onmessage("JASNA_SCHEME_ITEM " + JSON.stringify({ id: first.id, running: true }));
      args.progress.onmessage("JASNA_SCHEME_ITEM " + JSON.stringify({ id: first.id, result: { image: btoa("restored") } }));
      if (mode === "abort-result") controller.abort();
      if (args.profile.jobs[1]) args.progress.onmessage("JASNA_SCHEME_ITEM " + JSON.stringify({ id: "two", result: { error: "bad item" } }));
      return { items: args.profile.jobs.map(job => ({ id: job.id,seconds:42.75,timingScope:'batch',cached:job.id==='two',cacheKey:'a'.repeat(64) })) };
    };
    const run = (variants = 1) => window.runProtocol({ config, options: { steps: 30, strength: .5, seed: 1, model: "ltx", secondary: "none", cli: { "--sd15-freeu": false, "--sd15-variants": String(variants) } },
      jobs, seed: 111, promptId: "batch-id", signal: controller.signal, progress: text => statuses.push(text), onItem: event => events.push(event) });
    await run();
    const request = invokeCalls.find(call => call.command === "run_style_redraw");
    const normal = { writes: invokeCalls.filter(call => call.command === "write_file_bytes").length,
      profile: request.args.profile, blob: await events.find(event => event.result?.blob).result.blob.text(), error: events.find(event=>event.result?.error).result.error,
      summary:events.slice(-2).map(event=>event.result),statuses };
    invokeCalls.length = 0;
    let variantsRejected = false;try { await run(2); } catch (error) { variantsRejected = error.message.includes("变体数量"); }
    const invalidCalls = invokeCalls.length;
    controller = new AbortController();mode = "abort-stage";invokeCalls.length = 0;events.length = 0;
    let stageAborted = false;try { await run(); } catch (error) { stageAborted = error.name === "AbortError"; }
    const stageCalls = invokeCalls.filter(call => call.command === "run_style_redraw").length;
    controller = new AbortController();mode = "abort-result";invokeCalls.length = 0;events.length = 0;
    let resultAborted = false;try { await run(); } catch (error) { resultAborted = error.name === "AbortError"; }
    return { normal, variantsRejected, invalidCalls, stageAborted, stageCalls, resultAborted, completed: events.filter(event => event.result).length };
  });
  assert.equal(checked.normal.writes, 2); assert.equal(checked.normal.blob, "restored");assert.equal(checked.normal.error, "bad item");
  assert.equal(checked.normal.profile.operation, "scheme-image-batch");assert.equal(checked.normal.profile.cli["--sd15-seed"], "111");
  assert.equal(checked.normal.profile.cli["--sd15-freeu"], false);
  assert.equal(checked.normal.summary[0].seconds,42.75);assert.equal(checked.normal.summary[0].timingScope,'batch');assert.equal(checked.normal.summary[1].cached,true);
  assert.ok(checked.normal.profile.jobs.every(job => job.input.startsWith("E:/state/scheme-uploads/") && !job.image && job.regions.length === 1));
  assert.ok(checked.variantsRejected);assert.equal(checked.invalidCalls, 0);
  assert.ok(checked.stageAborted && checked.resultAborted);assert.equal(checked.stageCalls, 0);assert.equal(checked.completed, 1);
  const cleanup=await page.evaluate(async()=>{
    const requests=[];window.protocolInvoke=async(command,args)=>{requests.push({command,args});return {removed:1};};
    const config={executable:'E:/Jasna/jasna.exe',python:'D:/python.exe',stateDirectory:'E:/state',outputDirectory:'E:/out'};
    const base={engine:'jasna',source:new Blob(['source']),image:{id:'one'},seed:111,jasnaOptions:{steps:25,strength:.6,seed:111,model:'basicvsrpp',secondary:'none'}};
    await window.clearProtocol(config,[{...base,cacheKey:'a'.repeat(64)}],[{...base,cacheKey:'a'.repeat(64)}]);
    const protectedCalls=requests.length;
    await window.clearProtocol(config,[{...base,cacheKey:'b'.repeat(64)}],[{...base,cacheKey:'a'.repeat(64)}]);
    await window.clearProtocol(config,[base],[]);
    return {protectedCalls,profiles:requests.map(request=>request.args.profile)};
  });
  assert.equal(cleanup.protectedCalls,0);assert.deepEqual(cleanup.profiles[0].cacheKeys,['b'.repeat(64)]);assert.deepEqual(cleanup.profiles[0].protectedKeys,['a'.repeat(64)]);
  assert.equal(cleanup.profiles[1].legacySources.length,1);assert.equal(cleanup.profiles[1].legacySources[0].configurations[0].seed,111);
  await context.close();

  // The dataset -> normal Jasna queue path must also remain a single batch.
  const dataset = "export const datasetParts={other:'其他'};export const readDatasetCatalog=()=>[{path:'fixture',title:'队列图片',count:3}];export async function openTrainingDataset(){return {reference:{path:'E:/set/manifest.json'},data:{images:[0,1,2].map(i=>({id:'image-'+i,name:'sample-'+i+'.png',width:800,height:600,sourceHash:'hash-'+i,annotation:{}})),read:()=>window.png()}};}";
  const jasna = await fixture("./jasna-page-check.mjs", source => source.replace("setup(builder){", "setup(builder){builder.onLoad({filter:/[\\\\/]benchmark[\\\\/]trainingDatasets\\.ts$/},()=>({contents:" + JSON.stringify(dataset) + ",loader:'ts'}));"));
  ({ page, context } = await open(jasna));
  await page.getByRole("combobox", { name: "数据集", exact: true }).selectOption("fixture");
  await page.getByRole("checkbox", { name: "选中 sample-0.png", exact: true }).check();
  await page.getByRole("checkbox", { name: "选中 sample-1.png", exact: true }).check();
  await page.getByRole("button", { name: "加入任务队列", exact: true }).click();
  await page.getByRole("button", { name: "开始处理", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "队列处理完成" }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.batchCalls.map(jobs => jobs.map(job => job.input))), [["E:/set/images/hash-0.png", "E:/set/images/hash-1.png"]]);
  assert.equal(await page.locator(".jasna-history-item").count(), 2);
  await context.close();assert.deepEqual(errors, []);
  console.log("Jasna batch checks passed: scheme queue, selected subset, cancellation, staged IPC and dataset-to-file-queue batching");
} finally { await browser.close(); }
