import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const bundle = await build({ stdin: { resolveDir: fileURLToPath(new URL("../src/", import.meta.url)), loader: "tsx", contents: `
import React,{useCallback,useRef,useState}from'react';import{createRoot}from'react-dom/client';
import{TrainingDatasetImage}from'./components/TrainingDatasetImage';import'./styles.css';import'./styles/trainingDatasets.css';import'./unityOffline.css';
const canvas=document.createElement('canvas');canvas.width=800;canvas.height=600;canvas.getContext('2d').fillRect(0,0,800,600);
window.picture=new Promise(resolve=>canvas.toBlob(resolve,'image/png'));window.saves=[];
const image={id:'fixture',name:'fixture.png',file:'fixture.png',width:800,height:600,sourceHash:'fixture'};
const initial=[{box:[100,100,220,220],part:'other'},{box:[300,100,420,220],part:'other'},{box:[600,400,700,500],part:'other'}];
function Fixture(){const[masks,setMasks]=useState(initial),[editable,setEditable]=useState(true),[busy,setBusy]=useState(false);
const past=useRef([]),future=useRef([]);window.masks=masks;window.setEditable=setEditable;window.setBusy=setBusy;
const read=useCallback(async()=>window.picture,[]);
return <TrainingDatasetImage image={image} read={read} masks={masks} editable={editable} busy={busy}
onChange={async next=>{past.current.push(structuredClone(masks));future.current=[];window.saves.push(structuredClone(next));setMasks(next);}}
onUndo={()=>{if(past.current.length){future.current.push(masks);setMasks(past.current.pop());}}} canUndo={!!past.current.length}
onRedo={()=>{if(future.current.length){past.current.push(masks);setMasks(future.current.pop());}}} canRedo={!!future.current.length} onPreview={()=>{}}/>;}
createRoot(document.getElementById('root')).render(<React.StrictMode><Fixture/></React.StrictMode>);
` }, bundle: true, write: false, platform: "browser", format: "iife", outfile: "fixture.js",
  define: { "import.meta.env.DEV": "false", "import.meta.env.VITE_API_BASE": '""' },
  plugins: [{ name: "mask-fixture", setup(builder) {
    builder.onLoad({ filter: /[\\/]benchmark[\\/]trainingDatasets\.ts$/ }, () => ({ contents: "export const datasetParts={male_external:'男',female_external:'女',other:'其他'};", loader: "ts" }));
    builder.onLoad({ filter: /[\\/]api\.ts$/ }, () => ({ contents: "export const API_BASE='';export const api={openPath:async()=>{},revealPath:async()=>{}};", loader: "ts" }));
  } }] });
const { chromium } = createRequire(import.meta.url)(process.env.IMAGE_BROWSER_TEST_PLAYWRIGHT);
const browser = await chromium.launch({ executablePath: process.env.IMAGE_BROWSER_TEST_EXECUTABLE, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }), errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const html = "<style>" + bundle.outputFiles.find(file => file.path.endsWith(".css")).text
    + "\n*{box-sizing:border-box}body{margin:0}#root{height:100vh;display:flex;padding:12px}</style><div id='root'></div>";
  await page.route("http://localhost:14279/**", route => route.fulfill({ contentType: "text/html", body: html }));
  await page.goto("http://localhost:14279/"); await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  const area = page.getByLabel("图片画布", { exact: true }), image = area.locator("img").first(), svg = area.getByLabel("去码蒙版", { exact: true });
  const masks = () => area.locator("rect[data-mosaic-box]");
  const selected = () => area.locator("rect[data-mosaic-box].is-selected");
  const tool = name => page.getByRole("button", { name, exact: true });
  await image.waitFor(); await page.waitForFunction(() => document.querySelector('.training-dataset-canvas img')?.naturalWidth === 800);
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await settle();
  const position = async (x, y) => { const box = await image.boundingBox();return { x: box.x + x / 800 * box.width, y: box.y + y / 600 * box.height }; };
  const scroll = () => area.evaluate(element => [element.scrollLeft, element.scrollTop]);
  const snapshot = () => page.evaluate(() => structuredClone(window.masks));
  async function drag(a, b, button = "left", during) {
    const start = await position(...a), end = await position(...b);
    await page.mouse.move(start.x, start.y);await page.mouse.down({ button });await page.mouse.move(end.x, end.y, { steps: 6 });
    if (during) await during();await page.mouse.up({ button });await settle();
  }
  const initial = await snapshot(), initialScroll = await scroll();
  await drag([500, 300], [540, 325]);
  assert.notDeepEqual(await scroll(), initialScroll, "default background drag pans");
  assert.deepEqual(await snapshot(), initial);
  let point = await position(160, 160);await page.mouse.click(point.x, point.y);
  assert.equal(await selected().count(), 1, "default mode can click an existing mask");
  assert.equal(await masks().first().getAttribute("aria-pressed"), "true");
  assert.equal(await page.evaluate(() => window.saves.length), 0);
  await drag([160, 160], [180, 175]);
  assert.deepEqual((await snapshot())[0].box, [120, 115, 240, 235]);
  await drag([240, 235], [250, 245]);
  assert.deepEqual((await snapshot())[0].box, [120, 115, 250, 245], "selected mask resize still works");
  await area.focus();await page.keyboard.press("Control+z");await page.keyboard.press("Control+z");await settle();
  assert.deepEqual(await snapshot(), initial);
  await page.keyboard.down("Control");point=await position(360,160);await page.mouse.click(point.x,point.y);await page.keyboard.up("Control");
  assert.equal(await selected().count(),2);
  await page.keyboard.down("Control");point=await position(160,160);await page.mouse.click(point.x,point.y);await page.keyboard.up("Control");
  assert.equal(await selected().count(),1);assert.equal(await masks().nth(1).getAttribute("aria-pressed"),"true");

  await tool("框选蒙版").click();assert.equal(await tool("框选蒙版").getAttribute("aria-pressed"), "true");
  assert.equal(await svg.evaluate(element => getComputedStyle(element).cursor), "crosshair");
  point=await position(500,300);await page.mouse.dblclick(point.x,point.y);await settle();
  assert.equal(await page.getByRole("dialog").count(),0,"selection mode does not open the original viewer");
  const beforeSelection = await scroll(), beforeWrites = await page.evaluate(() => window.saves.length);
  await drag([80, 80], [450, 250], "left", async () => assert.equal(await area.locator(".game-mosaic-mask-selection").count(), 1));
  assert.equal(await selected().count(), 2, "marquee selects existing masks");
  assert.deepEqual(await scroll(), beforeSelection, "marquee never pans");
  assert.deepEqual(await snapshot(), initial, "marquee never creates or modifies masks");
  assert.equal(await page.evaluate(() => window.saves.length), beforeWrites);
  await drag([160, 160], [170, 175]);
  assert.deepEqual((await snapshot()).map(mask => mask.box), [[110, 115, 230, 235], [310, 115, 430, 235], initial[2].box]);
  await area.focus();await page.keyboard.press("ArrowRight");
  assert.deepEqual((await snapshot())[1].box, [311, 115, 431, 235]);
  await page.keyboard.press("Delete");await settle();
  assert.deepEqual((await snapshot()).map(mask => mask.box), [initial[2].box]);
  await page.keyboard.press("Control+z");await settle();assert.equal((await snapshot()).length, 3);

  await drag([80, 80], [450, 250]);
  const beforeSpace = await snapshot(), selectedCount = await selected().count(), panStart = await scroll();
  point = await position(500, 300);await page.mouse.move(point.x, point.y);
  // This host's headless Edge does not expose :hover through Element.matches.
  // Mock only that browser guard; key and pointer events still exercise the editor.
  await area.evaluate(element => { const matches=element.matches.bind(element);element.matches=selector=>selector===":hover" || matches(selector); });
  await page.keyboard.down("Space");await settle();
  assert.equal(await svg.evaluate(element => getComputedStyle(element).cursor), "grab");
  await drag([500, 300], [525, 315]);await page.keyboard.up("Space");await area.evaluate(element => { delete element.matches; });await settle();
  assert.notDeepEqual(await scroll(), panStart);assert.deepEqual(await snapshot(), beforeSpace);assert.equal(await selected().count(), selectedCount);
  assert.equal(await svg.evaluate(element => getComputedStyle(element).cursor), "crosshair");
  await tool("添加蒙版").click();const middleStart = await scroll();
  await drag([500, 300], [525, 315], "middle");assert.notDeepEqual(await scroll(), middleStart);assert.deepEqual(await snapshot(), beforeSpace);
  await drag([450, 300], [500, 350]);assert.equal((await snapshot()).length, 4, "B adds a mask without panning");
  await page.keyboard.press("Escape");await settle();
  await tool("添加蒙版").click();const beforeCancel = await snapshot(), writesBeforeCancel = await page.evaluate(() => window.saves.length);
  await drag([450, 400], [500, 450], "left", async () => { await page.keyboard.press("Escape"); });
  assert.deepEqual(await snapshot(), beforeCancel);assert.equal(await page.evaluate(() => window.saves.length), writesBeforeCancel);
  await page.keyboard.press("Escape");assert.equal(await tool("添加蒙版").getAttribute("aria-pressed"), "false");
  await tool("框选蒙版").click();await tool("框选蒙版").click();assert.equal(await tool("框选蒙版").getAttribute("aria-pressed"), "false");
  point = await position(171, 175);await page.mouse.click(point.x, point.y);assert.equal(await selected().count(), 1);
  await page.mouse.dblclick(point.x, point.y);await page.getByRole("menu", { name: "选择部位", exact: true }).waitFor();await page.keyboard.press("Escape");
  await page.evaluate(() => window.setBusy(true));await settle();assert.equal(await tool("框选蒙版").isDisabled(), true);
  const protectedMasks = await snapshot();await drag([170, 170], [190, 190]);assert.deepEqual(await snapshot(), protectedMasks);
  await page.evaluate(() => { window.setBusy(false);window.setEditable(false); });await settle();
  assert.equal(await tool("添加蒙版").isDisabled(), true);await drag([500, 300], [520, 315]);assert.deepEqual(await snapshot(), protectedMasks);
  assert.deepEqual(errors, []);
  console.log("Training mask interactions passed: default pan/click, marquee and group selection, move/resize/delete/undo, temporary pan, add/cancel, busy and read-only");
} finally { await browser.close(); }
