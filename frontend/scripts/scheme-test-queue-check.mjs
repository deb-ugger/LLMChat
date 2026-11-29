import assert from "node:assert/strict";
import {resolve} from "node:path";

// Run with SCHEME_QUEUE_CHECK=1 node scripts/scheme-test-page-check.mjs.
export async function checkSchemeQueue({context,openPage,javascript,errors}) {
  let page=await openPage();
  const queue=()=>page.getByRole("complementary",{name:"图片任务队列",exact:true});
  const browse=()=>page.locator(".scheme-test-browser>.image-browser-list");
  const rows=()=>browse().locator(".scheme-test-tile");
  const queued=()=>queue().locator(".scheme-test-queue-item");
  async function checkActiveHighlight(browser) {
    const tiles=()=>browser().locator(".dataset-picker-images .scheme-test-tile");
    const checkedBefore=await browser().getByRole("checkbox").evaluateAll(inputs=>inputs.filter(input=>input.checked).length);
    for(const theme of ["paper","ink"]){
      await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);await page.waitForTimeout(180);
      for(const mode of ["列表","缩略图"]){
        await browser().getByRole("button",{name:mode,exact:true}).click();
        await tiles().first().locator(".training-dataset-sample").click();
        await browser().getByRole("searchbox").focus();await page.mouse.move(0,0);
        const active=await tiles().first().evaluate(tile=>({outline:getComputedStyle(tile).outlineStyle,width:getComputedStyle(tile).outlineWidth,background:getComputedStyle(tile.querySelector(".training-dataset-sample")).backgroundColor}));
        assert.equal(active.outline,"solid");assert.equal(active.width,"2px");
        assert.notEqual(active.background,await tiles().nth(1).locator(".training-dataset-sample").evaluate(button=>getComputedStyle(button).backgroundColor),theme+" "+mode+" highlights the active image even after focus moves away");
        await tiles().nth(1).locator(".training-dataset-sample").click();assert.equal(await tiles().first().getAttribute("data-active"),"false");assert.equal(await tiles().nth(1).getAttribute("data-active"),"true");
        assert.equal(await browser().locator('[data-active="true"]').count(),1);
      }
    }
    assert.equal(await browser().getByRole("checkbox").evaluateAll(inputs=>inputs.filter(input=>input.checked).length),checkedBefore,"viewing an image does not change checked items");
    await page.evaluate(()=>document.documentElement.dataset.theme="paper");await browser().getByRole("button",{name:"列表",exact:true}).click();
  }
  async function cachedResults() {
    await page.evaluate(()=>window.closeSafely());
    return page.evaluate(()=>new Promise((resolve,reject)=>{
      const opening=indexedDB.open("llmchat-scheme-test-session",1);
      opening.onerror=()=>reject(opening.error);
      opening.onsuccess=()=>{
        const db=opening.result,transaction=db.transaction("session","readonly"),request=transaction.objectStore("session").get("current");
        transaction.oncomplete=()=>{const rows=request.result?.results??[];db.close();resolve(rows.map(row=>({imageId:row.image.id,error:!!row.error,blob:!!row.blob})));};
        transaction.onabort=()=>{db.close();reject(transaction.error);};
      };
    }));
  }
  await page.getByRole("combobox",{name:"数据集",exact:true}).selectOption("fixture");
  await rows().first().waitFor();assert.equal(await rows().count(),48);assert.equal(await queued().count(),0);
  await checkActiveHighlight(browse);
  await rows().first().locator(".training-dataset-sample").click();
  assert.equal(await page.getByRole("button",{name:"测试当前图",exact:true}).isDisabled(),true,"browsing alone never schedules a task");
  await rows().first().getByRole("checkbox").check();await rows().nth(1).getByRole("checkbox").check();
  await browse().getByRole("button",{name:"加入任务队列",exact:true}).click();await queued().nth(1).waitFor();
  assert.equal(await queued().count(),2);assert.equal(await browse().getByRole("button",{name:"加入任务队列",exact:true}).isDisabled(),true);
  await browse().getByRole("combobox",{name:"筛选图片",exact:true}).selectOption("queued");assert.equal(await rows().count(),2);
  await browse().getByRole("combobox",{name:"筛选图片",exact:true}).selectOption("unqueued");assert.equal(await rows().count(),48);
  await browse().getByRole("combobox",{name:"筛选图片",exact:true}).selectOption("no-masks");assert.equal(await rows().count(),0);
  await browse().getByRole("combobox",{name:"筛选图片",exact:true}).selectOption("all");
  await queue().getByRole("button",{name:"缩略图",exact:true}).click();assert.equal(await queue().locator(".scheme-test-images").getAttribute("data-layout"),"thumbnails");
  await queued().first().locator(".training-dataset-sample").click({button:"right"});
  await page.getByRole("menuitem",{name:"图片另存为",exact:true}).click();await page.waitForFunction(()=>window.saveCalls.length===1);
  await page.waitForFunction(()=>window.getDownloads().some(item=>item.status==='completed'));
  await queued().first().locator(".training-dataset-sample").click({button:"right"});await page.getByRole("menuitem",{name:"在文件夹中打开",exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>window.revealed),["E:/datasets/set/images/hash-0.png"]);
  await queued().first().getByRole("button",{name:"查看",exact:true}).click();await page.getByRole("dialog").waitFor();await page.getByRole("button",{name:"关闭图片",exact:true}).click();
  if(process.env.SCHEME_QUEUE_SCREENSHOTS)await page.screenshot({path:resolve("../tmp/scheme-test-queue-open.png")});
  await page.getByRole("button",{name:"关闭图片查看",exact:true}).click();assert.equal(await browse().count(),0);assert.equal(await queued().count(),2);
  assert.equal(await page.getByRole("combobox",{name:"数据集",exact:true}).inputValue(),"","closing the viewer clears its dataset selection");
  await page.locator('[data-scheme-id="codeformer"]').getByRole("checkbox").check();
  await page.getByRole("button",{name:"测试任务队列",exact:true}).click();await page.waitForFunction(()=>window.runs.length===4);await page.getByRole("status").filter({hasText:"测试完成"}).waitFor();
  assert.equal((await cachedResults()).length,4,"successful blobs and failed results are persisted before removal");
  await page.getByRole("combobox",{name:"数据集",exact:true}).selectOption("fixture");await rows().first().waitFor();
  await page.getByRole("combobox",{name:"数据集",exact:true}).selectOption("");assert.equal(await queued().count(),2,"changing sources preserves the queue");assert.equal(await browse().count(),0,"the first dataset option closes the viewer");
  if(process.env.SCHEME_QUEUE_SCREENSHOTS)await page.screenshot({path:resolve("../tmp/scheme-test-queue-closed.png")});
  await page.evaluate(()=>window.closeSafely());await page.close();page=await openPage();await queued().nth(1).waitFor();
  assert.equal(await browse().count(),0,"closed source viewer is restored");assert.equal(await page.getByRole("combobox",{name:"数据集",exact:true}).inputValue(),"");
  await queued().first().locator(".training-dataset-sample").click({button:"right"});await page.getByRole("menuitem",{name:"从队列移除",exact:true}).click();assert.equal(await queued().count(),1);
  const retained=await cachedResults();assert.equal(retained.length,2);assert.ok(retained.every(result=>result.imageId==="image-1"),"single removal deletes only the removed image's cached results");
  assert.ok(retained.some(result=>result.blob)&&retained.some(result=>result.error),"other images keep both successful and failed results");
  await queue().getByRole("button",{name:"移除已选",exact:true}).click();assert.equal(await queued().count(),0);
  assert.deepEqual(await cachedResults(),[],"batch removal releases all selected result blobs and records");
  await page.close();page=await openPage();assert.deepEqual(await cachedResults(),[],"removed result caches do not return after reopening");
  await page.getByRole("combobox",{name:"数据集",exact:true}).selectOption("fixture");await rows().first().waitFor();assert.equal(await rows().count(),48,"removal never removes source images");
  await rows().first().getByRole("checkbox").check();await browse().getByRole("button",{name:"加入任务队列",exact:true}).click();await queued().first().waitFor();
  assert.equal(await page.locator(".scheme-result:not(.scheme-result-original)").count(),0,"re-adding an image does not reuse removed results");
  await page.getByRole("button",{name:"测试任务队列",exact:true}).click();await page.getByRole("status").filter({hasText:"测试完成"}).waitFor();
  assert.equal((await cachedResults()).length,2);
  await queue().getByRole("button",{name:"清空队列",exact:true}).click();assert.equal(await queued().count(),0);
  assert.deepEqual(await cachedResults(),[],"clearing the queue also clears its result cache");
  await page.getByRole("combobox",{name:"数据集",exact:true}).selectOption("");await page.evaluate(()=>window.chosenPython="E:/uploads/new.png");
  await page.getByRole("button",{name:"上传图片",exact:true}).click();await rows().first().waitFor();
  await browse().getByRole("button",{name:"加入任务队列",exact:true}).click();await queued().first().waitFor();
  await queued().first().locator(".training-dataset-sample").click({button:"right"});await page.getByRole("menuitem",{name:"在文件夹中打开",exact:true}).click();
  assert.equal((await page.evaluate(()=>window.revealed)).at(-1),"E:/uploads/new.png","native uploads retain the full original path");
  assert.equal(await page.getByRole("combobox",{name:"数据集",exact:true}).inputValue(),"__local_uploads__","uploads have an explicit source, leaving the first option for closing");
  await page.getByRole("combobox",{name:"数据集",exact:true}).selectOption("");assert.equal(await browse().count(),0);assert.equal(await queued().count(),1);
  assert.deepEqual(errors,[]);await page.evaluate(()=>window.closeSafely());await page.close();

  page=await context.newPage();page.on("pageerror",error=>errors.push(error.message));await page.goto("http://localhost:14277/");
  await page.evaluate(()=>localStorage.setItem("fixture-page","jasna"));await page.addScriptTag({content:javascript});
  await page.getByRole("button",{name:"Jasna 设置",exact:true}).waitFor();
  await page.getByRole("combobox",{name:"数据集",exact:true}).selectOption("fixture");
  const jasnaBrowse=()=>page.locator(".jasna-dataset-browser");
  await jasnaBrowse().getByRole("checkbox").first().waitFor();await checkActiveHighlight(jasnaBrowse);await jasnaBrowse().getByRole("checkbox").first().check();
  await jasnaBrowse().getByRole("button",{name:"加入任务队列",exact:true}).click();assert.equal(await page.locator(".jasna-queue-item").count(),1);
  assert.match(await page.locator(".jasna-file").getAttribute("title"),/E:\/datasets\/set\/images\/hash-0.png/);
  assert.equal(await jasnaBrowse().getByRole("button",{name:"加入任务队列",exact:true}).isDisabled(),true);
  await jasnaBrowse().getByRole("combobox",{name:"筛选图片",exact:true}).selectOption("queued");assert.equal(await jasnaBrowse().locator(".scheme-test-tile").count(),1);
  await jasnaBrowse().getByRole("button",{name:"缩略图",exact:true}).click();
  await page.locator(".jasna-queue").getByRole("button",{name:"缩略图",exact:true}).click();await page.locator(".jasna-queue-thumbnail img").waitFor();
  assert.ok(await page.locator(".jasna-dataset-browser>.training-dataset-image-list").evaluate(n=>n.clientWidth>=200),"shared browser keeps the full panel width");
  await page.locator(".jasna-queue-item").click({button:"right"});await page.getByRole("menuitem",{name:"在文件夹中打开",exact:true}).click();
  assert.equal((await page.evaluate(()=>window.revealed)).at(-1),"E:/datasets/set/images/hash-0.png");
  if(process.env.SCHEME_QUEUE_SCREENSHOTS)await page.screenshot({path:resolve("../tmp/jasna-dataset-picker.png")});
  await jasnaBrowse().getByRole("button",{name:"关闭图片查看",exact:true}).click();assert.equal(await jasnaBrowse().count(),0);assert.equal(await page.locator(".jasna-queue-item").count(),1);
  assert.equal(await page.getByRole("combobox",{name:"数据集",exact:true}).inputValue(),"");
  await page.getByRole("combobox",{name:"数据集",exact:true}).selectOption("fixture");await jasnaBrowse().locator(".scheme-test-tile").first().waitFor();
  await page.getByRole("combobox",{name:"数据集",exact:true}).selectOption("");assert.equal(await jasnaBrowse().count(),0,"Jasna also closes when the first option is chosen");assert.equal(await page.locator(".jasna-queue-item").count(),1);
  await page.evaluate(()=>window.closeSafely());await page.close();
  page=await context.newPage();page.on("pageerror",error=>errors.push(error.message));await page.goto("http://localhost:14277/");await page.addScriptTag({content:javascript});
  await page.locator(".jasna-queue-item").waitFor();assert.equal(await page.locator(".jasna-dataset-browser").count(),0);
  assert.equal(await page.getByRole("combobox",{name:"数据集",exact:true}).inputValue(),"","a closed viewer restores with the placeholder selected");
  await page.getByRole("button",{name:"图片查看",exact:true}).click();await page.keyboard.press("Escape");assert.equal(await jasnaBrowse().count(),0,"opening the chooser does not show an empty browser");
  await page.getByRole("combobox",{name:"数据集",exact:true}).selectOption("fixture");await page.locator(".jasna-dataset-browser .scheme-test-tile").first().waitFor();
  assert.equal(await page.getByRole("combobox",{name:"数据集",exact:true}).inputValue(),"fixture");
  for(const width of [1440,1024,650]){await page.setViewportSize({width,height:1080});assert.ok(await page.locator(".jasna-page").evaluate(n=>n.scrollWidth<=n.clientWidth+1));}
  assert.deepEqual(errors,[]);assert.deepEqual(await page.evaluate(()=>window.notices.filter(notice=>notice.kind==='error')),[]);
  await page.close();
  console.log("Dataset/queue checks passed: independent persistent task queue, filters, duplicate prevention, list/thumbnail views, save/download history, exact file reveal, removal without source deletion, native uploads, source-panel close/reopen, queue execution and shared Jasna dataset picker.");
}
