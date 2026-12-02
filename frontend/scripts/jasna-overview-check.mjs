import assert from "node:assert/strict";
import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const permissions = JSON.parse(await readFile(new URL("../src-tauri/capabilities/image-downloads.json", import.meta.url), "utf8"));
assert.ok(permissions.windows.includes("game-benchmark-review"));
assert.ok(permissions.permissions.includes("dialog:allow-save") && permissions.permissions.includes("allow-write-file-bytes"));
const root = fileURLToPath(new URL("../src/", import.meta.url));
const unit = await build({ stdin: { resolveDir: root, loader: "ts", contents: 'export * from "./benchmark/jasnaOverview";export {buildJasnaImageComparisons} from "./benchmark/jasnaImageComparisons";' },
  bundle: true, write: false, platform: "node", format: "esm" });
const api = await import("data:text/javascript;base64," + Buffer.from(unit.outputFiles[0].text).toString("base64"));
const boxes = [[20, 20, 100, 100], [180, 20, 260, 100], [340, 20, 420, 100]];
const sample = (id, count = 3) => ({ id: "image-" + id, sourceHash: "hash-" + id, file: "bust" + String(id).padStart(2, "0") + ".png", width: 640, height: 480,
  boxes: boxes.slice(0, count), category: "测试", checked: true });
const report = (input, changes) => ({ metricVersion: "rgb-diff8-v1", state: "changed", changed: changes.filter(Boolean).length, total: changes.length,
  variants: [{ index: 0, outsideChangedPixels: 0, regions: input.boxes.map((box, index) => ({ index, box, pixels: 6400,
    changedPixels: changes[index] ? 1 : 0, changedRatio: 0, meanAbsoluteDifference: 0, meanAbs: changes[index] ? .00001 : 0, changedFrac: 0, state: changes[index] ? "changed" : "unchanged" })) }] });
const run = (index, variants = 1) => ({ round: 1, label: ["01-整图-Lada025", "02-整图-RFD6-035", "03-整图-Large025", "04-局部512-Lada025", "05-局部512-Large025", "06-局部768-Large025", "07-分块1024-Large025"][index] || "旧配置",
  status: "完成", selected: 3, translated: 3, failed: 0, performance: { taskId: "run-" + index, elapsedMs: 10000 + index * 4000,
    benchmark: { batchIndex: index, config: { id: "config-" + index, jasna: { options: { seed: 111, steps: 35, strength: .6, model: "basicvsrpp", secondary: "none", cli: { "--sd15-variants": String(variants) } } } } } } });
const first = sample(0, 2), second = sample(1, 1), unmarked = sample(2, 0);
const a = { run: run(0), details: { samples: [first, second, unmarked], results: {
  0: { status: "完成", outputs: ["a-0.png"], inputPath: "source-0.png", repair: report(first, [true, false]) },
  1: { status: "失败", reason: "推理失败", inputPath: "source-1.png" }, 2: { status: "完成", outputs: ["a-2.png"], inputPath: "source-2.png" },
} } };
const two = report(first, [true, true]);two.variants.push({ ...report(first, [false, true]).variants[0], index: 1 });
const b = { run: run(1, 2), details: { samples: [second, first], results: {
  0: { status: "完成", outputs: ["b-1.png"] }, 1: { status: "完成", outputs: ["b-0.png", "b-0-v2.png"], repair: two },
} } };
const unreadable = { run: run(2), error: "归档损坏" };
const archives = [a, b, unreadable], original = JSON.stringify(archives), images = api.buildJasnaImageComparisons(archives);
let overview = api.buildJasnaOverview(archives, images);
assert.equal(overview.columns.length, 4);
assert.deepEqual(overview.rows[0].cells.map(cell => cell.state), ["partial", "covered", "partial", "unverified"]);
assert.deepEqual(overview.rows[0].cells[0].unchanged, [2]);
assert.deepEqual(overview.rows[1].cells.map(cell => cell.state), ["failed", "pending", "missing", "unverified"]);
assert.deepEqual(overview.rows[2].cells.map(cell => cell.state), ["unmarked", "excluded", "excluded", "unverified"]);
assert.deepEqual([overview.summaries[0].covered, overview.summaries[0].total, overview.summaries[0].verified], [1, 3, 2]);
assert.equal(api.jasnaSummaryCoverage(overview.summaries[0]), "33.3%");
assert.equal(api.recordedJasnaChanges(images[0].results[0])[0], true, "tiny meanAbs changes count without a >8 threshold");
const measured = new Map([[images[1].id, [{ id: "run-1:0", comparison: { regions: [{ changed: false }], wholeMean: 0 } }]]]);
overview = api.buildJasnaOverview(archives, images, measured);
assert.equal(overview.rows[1].cells[1].state, "unchanged");assert.equal(api.jasnaSummaryCoverage(overview.summaries[1]), "66.7%");
measured.set(images[1].id, [{ id: "run-1:0", error: "结果文件缺失" }]);
overview = api.buildJasnaOverview(archives, images, measured);
assert.equal(overview.rows[1].cells[1].state, "unverified");assert.equal(api.jasnaSummaryCoverage(overview.summaries[1]), "≥66.7%");
assert.equal(JSON.stringify(archives), original, "overview does not change archived records");
assert.equal(api.jasnaCoveragePercent(0, 0), "—");
const unsafe = api.renderJasnaOverviewSvg('<report "&">', overview);
assert.ok(unsafe.includes("&lt;report &quot;&amp;&quot;&gt;"));assert.ok(!unsafe.includes('<report "&">'));

function fixture(count = 75) {
  const samples = Array.from({ length: count }, (_, index) => sample(index, index === 1 ? 0 : 3));
  return Array.from({ length: 7 }, (_, index) => {
    const current = run(index);current.selected = count;
    const owned = index === 4 ? samples.filter((_, number) => number !== 6) : samples;
    return { run: current, details: { samples: owned, results: Object.fromEntries(owned.map((image, number) => {
      const id = Number(image.id.slice(6));
      const base = { status: "完成", inputPath: "E:/source/" + image.file, outputs: ["E:/output/" + current.performance.taskId + "/" + image.file],
        seed: 111, category: "Jasna 待复核", repair: report(image, image.boxes.map((_, region) => id >= 10 || (id + index + region) % 5 !== 0)) };
      if (index === 0 && (id === 2 || id === 60)) { base.status = "失败";base.reason = "模拟推理失败";base.outputs = []; }
      if (index === 3 && id === 4) base.outputs = [];
      return [number, base];
    })) } };
  });
}
const browserBundle = await build({ stdin: { resolveDir: root, loader: "tsx", contents: `
import React from'react';import{createRoot}from'react-dom/client';import{JasnaBenchmarkResultWindow}from'./components/JasnaBenchmarkResultWindow';import'./styles.css';import'./unityOffline.css';
window.exports=[];HTMLAnchorElement.prototype.click=function(){window.exports.push(fetch(this.href).then(response=>response.text()));};
const archives=window.fixture;window.details=Object.fromEntries(archives.map(item=>[item.run.performance.taskId,item.details]));
window.imageReads=[];window.failedPreviewPaths=[];window.nativeInvoke=async(command,args)=>{
  if(command==='plugin:dialog|open')return window.referencePath;
  if(command==='compare_jasna_regions'&&args.requests[0]?.reference){
    window.referenceRequest=args.requests[0];
    const pair={samples:12,input:4.6,output:6.5};
    return [{id:args.requests[0].id,comparison:{regions:[],reference:{maskedPixels:12,outsidePixels:60,outsideChangedPixels:2,
      maskedRgb:pair,interiorGradient:pair,boundaryGradient:{samples:0,input:null,output:null}}}}];
  }
  if(command==='plugin:dialog|save'){window.saveRequests=(window.saveRequests||0)+1;return window.savePath;}
  if(command==='write_file_bytes'){(window.nativeWrites??=[]).push(args);return;}
  if(command==='read_file_bytes'){window.imageReads.push(args.path);if(window.delayedPreviewPath===args.path)await new Promise(resolve=>window.releasePreview=resolve);if(window.failedPreviewPaths.includes(args.path))throw Error('模拟图片读取失败');return args.path.startsWith('E:/source/')?window.originalPng:window.png;}
  if(command==='compare_jasna_regions'){window.comparisons=(window.comparisons||0)+1;return args.requests.map(request=>({id:request.id,comparison:{wholeMean:1,regions:request.boxes.map(box=>({width:box[2]-box[0],height:box[3]-box[1],meanAbs:1,changedFrac:.5,changed:true}))}}));}
  return null;
};
const root=createRoot(document.getElementById('root'));function render(data,id,label){window.details=Object.fromEntries(data.map(item=>[item.run.performance.taskId,item.details]));root.render(<JasnaBenchmarkResultWindow key={id} setup={{queueId:id,label,jasnaRuns:data.map(item=>item.run)}} onClose={()=>{}}/>);}window.showQueue=data=>render(data,'another','另一任务');render(archives,'fixture','Jasna 图片测试 · 配置覆盖总览');
` }, bundle: true, write: false, platform: "browser", format: "iife", outfile: "fixture.js", define: { "import.meta.env.DEV": "false", "import.meta.env.VITE_API_BASE": '""' },
  plugins: [{ name: "overview-fixture", setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: "core", namespace: "overview" }));
    builder.onLoad({ filter: /.*/, namespace: "overview" }, () => ({ contents: "export class Channel{};export const isTauri=()=>!!window.nativeExport;export const invoke=(...args)=>window.nativeInvoke(...args);" }));
    builder.onLoad({ filter: /[\\/]benchmark[\\/]imageBenchmarkHistory\.ts$/ }, () => ({ loader: "ts", contents: "export const readImageBenchmarkDetails=async(_queue,id)=>window.details[id];" }));
    builder.onLoad({ filter: /[\\/]api\.ts$/ }, () => ({ contents: "export const API_BASE='';export const api={openPath:async()=>{},revealPath:async()=>{}};", loader: "ts" }));
  } }] });
const { chromium } = createRequire(import.meta.url)(process.env.IMAGE_BROWSER_TEST_PLAYWRIGHT);
const browser = await chromium.launch({ executablePath: process.env.IMAGE_BROWSER_TEST_EXECUTABLE, headless: true });
try {
  const errors = [], html = "<style>" + browserBundle.outputFiles.find(file => file.path.endsWith(".css")).text
    + "\n*{box-sizing:border-box}body{margin:0}#root{height:100vh}</style><div id='root'></div>";
  async function open(data = fixture()) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });page.on("pageerror", error => errors.push(error.message));
    await page.route("http://localhost:14281/**", route => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto("http://localhost:14281/");await page.evaluate(async data => {
      window.fixture = data;const canvas = document.createElement("canvas");canvas.width = 640;canvas.height = 480;
      const paint=canvas.getContext("2d");paint.fillStyle='#336699';paint.fillRect(0,0,640,480);const original=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));window.originalPng=await original.arrayBuffer();
      paint.fillStyle='#883344';paint.fillRect(0,0,640,480);const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));window.png = await blob.arrayBuffer();
    }, data);
    await page.addScriptTag({ content: browserBundle.outputFiles.find(file => file.path.endsWith(".js")).text });
    await page.getByRole("region", { name: "配置覆盖总览", exact: true }).waitFor();return page;
  }
  const page = await open();
  const navigation=page.getByRole("listbox",{name:"结果列表",exact:true});
  const showOverview=()=>navigation.getByRole("option").first().getByRole("button").click();
  assert.match(await navigation.getByRole("option").first().innerText(),/结果总览/);
  assert.equal(await navigation.getByRole("option").first().getAttribute("aria-selected"),"true");
  assert.equal(await page.getByRole("tab").count(),0,"overview navigation lives in the result list");
  assert.equal(await navigation.getByRole("option").count(),49);
  assert.equal(await page.evaluate(() => window.comparisons || 0), 0, "saved numeric reports need no image decoding");
  await navigation.getByRole("option").first().getByRole("button").focus();await page.keyboard.press("ArrowDown");
  await page.getByRole("region",{name:"图片对照",exact:true}).waitFor();
  await page.keyboard.press("ArrowUp");assert.equal(await navigation.getByRole("option").first().getAttribute("aria-selected"),"true");
  assert.equal(await page.locator(".jasna-overview-matrix td").count(),48*7);
  assert.equal(await page.locator("[data-image-header]").count(),48);
  const preview=page.getByRole('tooltip',{name:'图片预览',exact:true}),header=page.locator('[data-image-header]').first(),cell=page.locator('.jasna-overview-matrix tbody tr').first().locator('td').first();
  const previewPixel=()=>preview.locator('img').evaluate(img=>{const canvas=document.createElement('canvas');canvas.width=1;canvas.height=1;const paint=canvas.getContext('2d');paint.drawImage(img,0,0);return [...paint.getImageData(0,0,1,1).data];});
  await header.hover();await preview.getByRole('img',{name:'原图',exact:true}).waitFor();
  await page.waitForFunction(()=>document.querySelector('[aria-label="图片预览"] img')?.naturalWidth>0);
  assert.deepEqual(await previewPixel(),[51,102,153,255]);assert.equal(await preview.locator('header strong').innerText(),'原图');
  const sourcePath=await page.evaluate(()=>window.imageReads.at(-1));assert.ok(sourcePath.startsWith('E:/source/'));
  await cell.hover();await preview.getByRole('img',{name:'生成结果',exact:true}).waitFor();await page.waitForFunction(()=>document.querySelector('[aria-label="图片预览"] img')?.naturalWidth>0);
  assert.deepEqual(await previewPixel(),[136,51,68,255]);assert.doesNotMatch(await preview.innerText(),/bust|种子|第 1 轮|01-整图/);
  assert.equal(await cell.getByRole('button').getAttribute('title'),null,'native text tooltips are replaced by image previews');
  const captionBox=await preview.locator('header').boundingBox(),imageBox=await preview.locator('img').boundingBox();assert.ok(captionBox.y+captionBox.height<=imageBox.y+1,'preview descriptions appear above the image');
  const resultPath=await page.evaluate(()=>window.imageReads.at(-1));assert.ok(resultPath.startsWith('E:/output/run-0/'));
  await page.mouse.move(10,10);await page.evaluate(path=>window.delayedPreviewPath=path,resultPath);
  await cell.hover();await page.waitForFunction(()=>!!window.releasePreview);
  const otherCell=page.locator('.jasna-overview-matrix tbody tr').nth(1).locator('td').first();await otherCell.hover();
  await page.waitForFunction(()=>document.querySelector('[aria-label="图片预览"] img')?.naturalWidth>0);const newestUrl=await preview.locator('img').getAttribute('src');
  await page.evaluate(()=>{window.delayedPreviewPath=undefined;window.releasePreview();});await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await preview.locator('img').getAttribute('src'),newestUrl,'a late image read never replaces the currently hovered result');
  await page.mouse.move(10,10);await preview.waitFor({state:'detached'});
  await page.locator('.jasna-overview-matrix td[data-state="failed"]').first().hover();await preview.getByText('模拟推理失败',{exact:true}).waitFor();assert.equal(await preview.locator('img').count(),0,'failed results never substitute an original image');
  await page.mouse.move(10,10);await page.evaluate(path=>window.failedPreviewPaths=[path],resultPath);await cell.hover();await preview.getByRole('alert').filter({hasText:'模拟图片读取失败'}).waitFor();assert.equal(await preview.locator('img').count(),0);
  await page.mouse.move(10,10);await page.evaluate(()=>window.failedPreviewPaths=[]);
  await header.getByRole('button').focus();await preview.getByRole('img',{name:'原图',exact:true}).waitFor();await page.keyboard.press('Escape');await preview.waitFor({state:'detached'});
  await page.getByRole("button", { name: "导出总览图", exact: true }).click();
  const exported = await page.evaluate(async () => await window.exports[0]);
  assert.ok(exported.includes("bust74.png"), "export includes rows outside the current page");
  assert.equal(await page.evaluate(svg => { const doc = new DOMParser().parseFromString(svg, "image/svg+xml");return doc.querySelectorAll("parsererror,script").length; }, exported), 0);
  await page.evaluate(()=>{window.nativeExport=true;window.savePath="E:/report.svg";});
  await page.getByRole("button", { name: "导出总览图", exact: true }).click();
  await page.waitForFunction(()=>window.nativeWrites?.length===1);
  const native = await page.evaluate(() => {
    const frame = new Uint8Array(window.nativeWrites[0]);
    const length = new DataView(frame.buffer).getUint32(0, true);
    const decoder = new TextDecoder();
    return { path: decoder.decode(frame.subarray(4, 4 + length)), text: decoder.decode(frame.subarray(4 + length)) };
  });
  assert.equal(native.path,"E:/report.svg");assert.ok(native.text.includes("bust74.png"));
  await page.evaluate(()=>window.savePath=null);
  await page.getByRole("button", { name: "导出总览图", exact: true }).click();
  await page.waitForFunction(()=>window.saveRequests===2);assert.equal(await page.evaluate(()=>window.nativeWrites.length),1);
  await page.evaluate(()=>window.nativeExport=false);
  await page.getByRole("combobox", { name: "总览图片筛选", exact: true }).selectOption("unchanged");
  await page.getByRole("button", { name: /bust00\.png.*01-整图/ }).click();
  await page.getByRole("region",{name:"图片对照",exact:true}).waitFor();
  assert.equal(await navigation.getByRole("option").first().getAttribute("aria-selected"),"false");
  assert.equal(await page.locator(".jasna-comparison-grid > article").count(), 2);
  await page.getByRole("article", { name: "原图", exact: true }).locator("img").waitFor();
  const overviewBack=page.getByRole('button',{name:'返回总览',exact:true});
  assert.equal(await overviewBack.innerText(),'','overview return uses an icon');
  assert.equal(await overviewBack.evaluate(element=>getComputedStyle(element).borderTopWidth),'0px');
  await page.getByRole('button',{name:'配置',exact:true}).click();
  await page.getByText("干净参考图对照",{exact:true}).click();
  await page.getByRole("button",{name:"选择参考图"}).click();
  assert.equal(await page.evaluate(()=>window.referenceRequest),undefined);
  await page.evaluate(()=>window.referencePath="E:/clean/cabin.png");
  await page.getByRole("button",{name:"选择参考图"}).click();
  const referenceTable=page.getByRole("table",{name:"相对干净参考的误差"});
  await referenceTable.waitFor();
  assert.match(await referenceTable.innerText(),/4\.600\s+6\.500/);
  assert.match(await referenceTable.innerText(),/跨蒙版边界梯度\s+0\s+—\s+—/);
  assert.match(await page.evaluate(()=>window.referenceRequest.source),/^E:\/source\//);
  const comparisonBack=page.getByRole('button',{name:'返回对照',exact:true});
  assert.equal(await comparisonBack.innerText(),'返回对照','comparison return pairs its icon with an explicit destination');
  assert.equal(await comparisonBack.evaluate(element=>getComputedStyle(element).borderTopWidth),'1px');
  assert.notEqual(await overviewBack.locator('svg').innerHTML(),await comparisonBack.locator('svg').innerHTML(),'the two destinations use different icon shapes');
  await comparisonBack.click();
  assert.equal(await page.locator('.jasna-comparison-grid > article').count(),2,'returning from configuration preserves the selected comparison');
  await overviewBack.click();
  assert.equal(await navigation.getByRole('option').first().getAttribute('aria-selected'),'true');
  assert.equal(await page.getByRole('combobox',{name:'总览图片筛选',exact:true}).inputValue(),'unchanged','icon navigation preserves overview filters');
  await page.getByRole('button',{name:/bust00\.png.*01-整图/}).click();
  await page.getByRole("button", { name: "显示本图全部配置", exact: true }).click();
  assert.equal(await page.locator(".jasna-comparison-grid > article").count(), 8);
  await page.getByRole('button',{name:'返回总览',exact:true}).click();
  assert.equal(await page.getByRole("combobox", { name: "总览图片筛选", exact: true }).inputValue(), "unchanged", "drilldown retains overview filters");
  assert.match(await page.getByRole("button", { name: /bust00\.png.*01-整图/ }).innerText(), /2\/3/, "viewing files does not replace archived overview metrics");
  await page.getByRole("combobox", { name: "总览图片筛选", exact: true }).selectOption("failed");
  await page.getByRole("combobox", { name: "总览配置筛选", exact: true }).selectOption("run-0:0");
  assert.equal(await page.locator(".jasna-overview-matrix td").count(), 2);
  await page.getByRole("searchbox",{name:"查找图片",exact:true}).fill("bust60");
  assert.equal(await page.locator(".jasna-overview-matrix td").count(),1,"the result-list search also filters the overview");
  await page.getByRole("button",{name:/bust60\.png.*01-整图/}).click();await showOverview();
  assert.equal(await page.getByRole("searchbox",{name:"查找图片",exact:true}).inputValue(),"bust60","returning to overview retains the shared search");
  await page.getByRole("searchbox",{name:"查找图片",exact:true}).fill("");
  await page.getByRole("button", { name: /bust02\.png.*01-整图.*生成失败/ }).click();
  await page.getByRole("alert").filter({ hasText: "模拟推理失败" }).waitFor();
  await page.getByRole("button", { name: "配置", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "当前图片：模拟推理失败" }).waitFor();
  await showOverview();
  await page.getByRole("combobox", { name: "总览图片筛选", exact: true }).selectOption("all");
  await page.getByRole("combobox", { name: "总览配置筛选", exact: true }).selectOption("");
  if (process.env.JASNA_OVERVIEW_SCREENSHOT) await page.screenshot({ path: process.env.JASNA_OVERVIEW_SCREENSHOT,animations:"disabled" });
  await page.setViewportSize({ width: 900, height: 800 });
  await page.waitForFunction(()=>{const element=document.querySelector('.jasna-overview-scroll');return element.scrollWidth<=element.clientWidth+1;});
  assert.ok(await page.locator(".jasna-overview-scroll").evaluate(element => element.scrollWidth <= element.clientWidth+1),"matrix blocks wrap to the available width");
  assert.equal(await page.locator(".jasna-overview-matrix td").count(),48*7);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "narrow layouts scroll inside the matrix");
  if (process.env.JASNA_OVERVIEW_SCREENSHOT) await page.screenshot({ path: process.env.JASNA_OVERVIEW_SCREENSHOT.replace(/\.png$/, "-narrow.png"),animations:"disabled" });
  await page.getByRole("combobox", { name: "总览图片筛选", exact: true }).selectOption("failed");
  await page.getByRole("combobox", { name: "总览配置筛选", exact: true }).selectOption("run-0:0");
  await page.getByRole("button", { name: /bust02\.png.*01-整图.*生成失败/ }).click();
  await page.evaluate(data=>window.showQueue(data),fixture(2));
  await page.getByText("另一任务", {exact:true}).waitFor();
  await page.waitForFunction(()=>document.querySelectorAll('.jasna-overview-matrix td').length===14);
  assert.equal(await page.getByRole("combobox", { name: "总览图片筛选", exact: true }).inputValue(),"all","switching tasks resets task-specific filters");
  assert.equal(await navigation.getByRole("option").first().getAttribute("aria-selected"),"true");
  await page.close();
  const legacy = fixture(2);delete legacy[0].details.results[0].repair;
  const oldPage = await open(legacy);
  await oldPage.getByRole("status").filter({ hasText: "旧记录核验 1/1 张 · 完成" }).waitFor();
  assert.equal(await oldPage.evaluate(() => window.comparisons), 1);
  assert.equal(await oldPage.getByRole("button", { name: "导出总览图", exact: true }).isEnabled(), true);
  await oldPage.close();
  const densePage=await open(fixture(48).slice(0,2));await densePage.setViewportSize({width:2030,height:1100});
  await densePage.waitForFunction(()=>document.querySelectorAll('.jasna-overview-matrix').length===1&&document.querySelectorAll('[data-image-header]').length===48);
  assert.equal(await densePage.locator('.jasna-overview-matrix td').count(),96);
  assert.equal(await densePage.getByRole('button',{name:'下一页总览',exact:true}).count(),0);
  const density=await densePage.locator('.jasna-overview-scroll').evaluate(element=>({height:element.clientHeight,scroll:element.scrollHeight}));
  assert.ok(density.scroll<=density.height+1,'all 48 images for two configurations fit without vertical scrolling');
  assert.ok(density.height<260,'configuration rows replace 48 full-height image rows');
  await densePage.locator('[data-image-header]').last().hover();
  const edgePreview=densePage.getByRole('tooltip',{name:'图片预览',exact:true});await edgePreview.getByRole('img',{name:'原图',exact:true}).waitFor();
  const edgeBounds=await edgePreview.boundingBox();assert.ok(edgeBounds.x>=0&&edgeBounds.y>=0&&edgeBounds.x+edgeBounds.width<=2030&&edgeBounds.y+edgeBounds.height<=1100,'image previews stay inside the window near the matrix edge');
  await densePage.keyboard.press('Escape');await edgePreview.waitFor({state:'detached'});
  if(process.env.JASNA_OVERVIEW_SCREENSHOT)await densePage.screenshot({path:process.env.JASNA_OVERVIEW_SCREENSHOT.replace(/\.png$/,'-48-images.png'),animations:'disabled'});
  await densePage.close();
  const resumed=fixture(28).slice(0,2);
  resumed[0].run.performance.beginTime='2026-11-30T09:29:44.708Z';
  resumed[1].run.performance.beginTime='2026-11-30T09:30:50.702Z';
  const paused={run:{...resumed[0].run,status:'已暂停',translated:0,performance:{...resumed[0].run.performance,taskId:'paused-before-resume',beginTime:'2026-11-30T09:29:18.465Z'}},details:{samples:resumed[0].details.samples,results:{}}};
  const resumedPage=await open([resumed[1],resumed[0],paused]);
  assert.equal(await resumedPage.locator('.jasna-overview-matrix tbody tr').count(),2,'the empty pause attempt is not a third configuration row');
  assert.equal(await resumedPage.locator('.jasna-overview-matrix td').count(),56);
  assert.equal(await resumedPage.getByRole('listbox',{name:'结果列表',exact:true}).getByRole('option').count(),29);
  assert.equal(await resumedPage.getByText('任务已暂停',{exact:true}).count(),0);
  await resumedPage.close();
  const roomyPage=await open(fixture(4).slice(0,3));
  await roomyPage.waitForFunction(()=>{const table=document.querySelector('.jasna-overview-matrix'),scroll=document.querySelector('.jasna-overview-scroll');return table&&table.getBoundingClientRect().width>scroll.clientWidth*.9;});
  const roomy=await roomyPage.locator('.jasna-overview-matrix').evaluate(table=>({table:table.getBoundingClientRect().width,available:table.parentElement.clientWidth,
    name:table.querySelector('tbody th').getBoundingClientRect().width,result:table.querySelector('td').getBoundingClientRect().width}));
  assert.ok(roomy.name>260&&roomy.result>80,'few-image overview uses spare width for names and results');
  assert.ok(roomy.table<=roomy.available+1&&roomy.table>=roomy.available-16);
  await roomyPage.setViewportSize({width:2030,height:1100});
  await roomyPage.waitForFunction(previous=>document.querySelector('.jasna-overview-matrix td').getBoundingClientRect().width>previous+30,roomy.result);
  if(process.env.JASNA_ROOMY_VISUAL)console.log('IMAGE:'+(await roomyPage.screenshot({type:'jpeg',quality:40})).toString('base64'));
  await roomyPage.setViewportSize({width:390,height:780});
  await roomyPage.waitForFunction(()=>{const scroll=document.querySelector('.jasna-overview-scroll');return scroll.scrollWidth<=scroll.clientWidth+1;});
  assert.equal(await roomyPage.locator('.jasna-overview-matrix td').count(),12);await roomyPage.close();
  const emptyPage=await open(fixture(0));
  assert.equal(await emptyPage.locator('.jasna-overview-matrix tbody tr').count(),7,'configuration summaries remain visible without image records');
  await emptyPage.getByText('没有可读取的逐图记录。',{exact:true}).waitFor();
  assert.equal(await emptyPage.getByRole('listbox',{name:'结果列表',exact:true}).getByRole('option').count(),1);
  await emptyPage.close();assert.deepEqual(errors, []);
  console.log("Jasna overview passed: coverage and resume grouping; correct original/result hover images, concise captions above images, rapid switching, missing-file feedback, keyboard/edge placement, export, drilldown and narrow layout");
} finally { await browser.close(); }
