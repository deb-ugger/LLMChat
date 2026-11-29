import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

// Exercise the actual UI in fresh browser profiles, with native disk IPC simulated outside the profiles.
const fixtureUrl = new URL("./jasna-page-check.mjs", import.meta.url);
let source = (await readFile(fixtureUrl, "utf8")).split("const {chromium}=")[0];
source = source.replaceAll("import.meta.url", JSON.stringify(fixtureUrl.href))
  .replace('from "esbuild"', "from " + JSON.stringify(new URL("../node_modules/esbuild/lib/main.js", import.meta.url).href));
const { bundle } = await import("data:text/javascript;base64," + Buffer.from(source + "\nexport {bundle};").toString("base64"));
const { chromium } = createRequire(import.meta.url)(process.env.IMAGE_BROWSER_TEST_PLAYWRIGHT);
const browser = await chromium.launch({ executablePath: process.env.IMAGE_BROWSER_TEST_EXECUTABLE, headless: true });
let saved = null, failRead = false, failWrite = false, writes = 0;
const errors = [];
const html = "<style>" + bundle.outputFiles.find(file => file.path.endsWith(".css")).text
  + "\n*{box-sizing:border-box}body{margin:0}#root{height:100vh}</style><div id='root'></div>";
const javascript = bundle.outputFiles.find(file => file.path.endsWith(".js")).text;
async function freshPage(legacy, desktop = true) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1080 } });
  await context.route("http://localhost:14278/**", route => route.fulfill({ contentType: "text/html", body: html }));
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  await page.exposeFunction("nativeSessionRead", async () => {
    if (failRead) throw Error("fixture state file cannot be read");
    return structuredClone(saved);
  });
  await page.exposeFunction("nativeSessionWrite", async session => {
    if (failWrite) throw Error("fixture state file cannot be written");
    saved = structuredClone(session); writes++;
  });
  await page.goto("http://localhost:14278/");
  await page.evaluate(value => window.isTauri = value, desktop);
  if (legacy) await page.evaluate(session => new Promise((resolve, reject) => {
    const opening = indexedDB.open("llmchat-jasna-session", 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore("session");
    opening.onsuccess = () => {
      const db = opening.result, tx = db.transaction("session", "readwrite");
      tx.objectStore("session").put(session, "current");
      tx.oncomplete = () => { db.close(); resolve(); }; tx.onabort = () => reject(tx.error);
    };
  }), legacy);
  await page.addScriptTag({ content: javascript });
  return { page, context };
}
try {
  let { page, context } = await freshPage();
  await page.getByRole("button", { name: "Jasna 设置", exact: true }).waitFor();
  await page.getByRole("tab", { name: "图片", exact: true }).click();
  const seed = page.getByRole("textbox", { name: "种子", exact: true });
  await seed.fill("321"); await seed.press("Tab");
  await page.evaluate(() => window.files = ["E:/input/persist.png"]);
  await page.getByRole("button", { name: "添加文件", exact: true }).click();
  await page.getByRole("button", { name: "开始处理", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "队列处理完成" }).waitFor();
  assert.equal(await page.locator(".jasna-history-item").count(), 1);
  await page.evaluate(() => window.closeSafely());
  assert.equal(saved.history.length, 1); assert.equal(saved.items[0].state, "done");
  assert.equal(saved.options.seed, 321); assert.equal(saved.viewState.tab, "图片");
  const original = structuredClone(saved);
  await context.close();

  ({ page, context } = await freshPage());
  await page.locator(".jasna-history-item").waitFor();
  assert.equal(await page.locator(".jasna-queue-item").count(), 1);
  assert.equal(await page.getByRole("textbox", { name: "种子", exact: true }).inputValue(), "321");
  assert.equal(await page.getByRole("tab", { name: "图片", exact: true }).getAttribute("aria-selected"), "true");
  await page.locator(".jasna-history-item").click({ button: "right" });
  await page.getByRole("menuitem", { name: "移除历史记录", exact: true }).click();
  await page.evaluate(() => window.closeSafely());
  assert.deepEqual(saved.history, []);
  await context.close();

  // A deliberate removal in the native file takes priority over an older IndexedDB copy.
  ({ page, context } = await freshPage(original));
  await page.getByRole("button", { name: "Jasna 设置", exact: true }).waitFor();
  assert.equal(await page.locator(".jasna-history-item").count(), 0);
  await context.close();

  // Existing browser records migrate on the first native start.
  saved = null;
  ({ page, context } = await freshPage(original));
  await page.locator(".jasna-history-item").waitFor();
  await page.evaluate(() => window.closeSafely());
  assert.equal(saved.history[0].id, original.history[0].id);
  await context.close();

  // Read errors stay visible and never replace the saved records with an empty snapshot.
  failRead = true; const count = writes;
  ({ page, context } = await freshPage());
  await page.getByRole("alert").filter({ hasText: "fixture state file cannot be read" }).waitFor();
  assert.equal(writes, count); assert.equal(saved.history.length, 1);
  failRead = false; await page.getByRole("button", { name: "重试", exact: true }).click();
  await page.locator(".jasna-history-item").waitFor();
  failWrite = true;
  await page.getByRole("textbox", { name: "种子", exact: true }).fill("322");
  await page.waitForFunction(() => window.notices.some(notice => notice.message.includes("保存 Jasna 处理记录失败")));
  failWrite = false;
  await page.getByRole("textbox", { name: "种子", exact: true }).fill("323");
  await page.evaluate(() => window.closeSafely());
  assert.equal(saved.options.seed, 323); assert.equal(saved.history.length, 1);
  await context.close();

  saved = structuredClone(original);
  saved.viewState.dataset = { path: "", open: false, selected: ["image-51"], active: "image-51", search: "背景", filter: "masks", page: 1 };
  saved.items[0].state = "running";
  ({ page, context } = await freshPage());
  await page.locator(".jasna-queue-item").waitFor();
  assert.match(await page.locator(".jasna-queue-item").innerText(), /已停止/);
  assert.equal(await page.locator(".jasna-history-item").count(), 1);
  await page.evaluate(() => window.closeSafely());
  assert.deepEqual(saved.viewState.dataset, { path: "", open: false, selected: ["image-51"], active: "image-51", search: "背景", filter: "masks", page: 1 });
  await context.close();

  ({ page, context } = await freshPage(undefined, false));
  await page.getByRole("tab", { name: "图片", exact: true }).click();
  assert.equal(await page.locator(".jasna-history-item").count(), 0);
  await page.getByRole("textbox", { name: "种子", exact: true }).fill("432");
  await page.evaluate(() => window.closeSafely());
  await page.reload(); await page.addScriptTag({ content: javascript });
  assert.equal(await page.getByRole("textbox", { name: "种子", exact: true }).inputValue(), "432");
  await context.close();
  assert.deepEqual(errors, []);
  const root = new URL("../src-tauri/", import.meta.url);
  const caps = JSON.parse(await readFile(new URL("capabilities/jasna-session.json", root), "utf8"));
  assert.deepEqual(caps.windows, ["main", "game-benchmark"]);
  assert.ok(caps.permissions.includes("allow-write-jasna-session"));
  const historyCaps = JSON.parse(await readFile(new URL("capabilities/jasna-history.json", root), "utf8"));
  assert.ok(historyCaps.permissions.includes("allow-read-jasna-session"));
  assert.ok(!historyCaps.permissions.includes("allow-write-jasna-session"));
  const rust = await readFile(new URL("src/lib.rs", root), "utf8");
  assert.match(rust, /write_atomic_export\(&path, \|file\| serde_json::to_writer\(file, &session\)/);
  console.log("Jasna native persistence: fresh profiles, history removal, IndexedDB migration, visible failures and interrupted jobs passed");
} finally { await browser.close(); }
