import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const fixture = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL("../src", import.meta.url)),
    loader: "tsx",
    contents: `
      import { StrictMode, useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { Sidebar } from './components/Sidebar';
      import { ConfirmDialogHost } from './components/ConfirmDialog';
      import { ContextMenu, contextMenuPoint } from './components/ContextMenu';
      import { ImageListToolbar, ImageListSearch, ImageListPagination, ImageSelectionCount } from './components/ImageListToolbar';
      import { StatusBadge } from './components/StatusBadge';
      import './styles.css';
      import './unityOffline.css';
      import './components/imageBrowser.css';
      window.actions = [];
      function App() {
        const [point, setPoint] = useState();
        const [selected, setSelected] = useState(0);
        const [page, setPage] = useState(0);
        const [search, setSearch] = useState('');
        return <>
          <Sidebar conversations={[{id:'a', title:'测试对话'}]} search="" onSearchChange={()=>{}} onNewChat={()=>{}} onSelect={()=>{}}
            onDelete={id=>window.actions.push(id)} onRename={async (id,title)=>window.actions.push(title)} />
          <div style={{position:'fixed', insetInlineEnd:'5px', insetBlockEnd:'5px'}}>
            <button onContextMenu={event=>{event.preventDefault();setPoint(contextMenuPoint(event));}}
              onClick={event=>setPoint(contextMenuPoint(event))}>图片操作</button>
            {point && <ContextMenu point={point} aria-label="样本操作" onDismiss={()=>setPoint(undefined)}>
              <button role="menuitem" disabled>不可用</button>
              <button role="menuitem">复制图片</button>
              <button role="menuitem" data-danger onClick={()=>setPoint(undefined)}>移除</button>
            </ContextMenu>}
          </div>
          <main>
            {[
              'pdf-ctx-menu ocr-ctx-menu',
              'image-copy-menu',
              'unity-gallery-menu',
              'speech-range-menu',
              'speech-layout-menu speech-tab-menu',
              'unity-tab-context-menu',
              'dpl-menu',
            ].map(className => <div key={className} className="speech-view dpl">
              <ContextMenu data-theme-probe="" className={className} style={{position:'relative', top:'auto', right:'auto', width:220}}>
                <button type="button" role="menuitem">常规</button>
                <button type="button" role="menuitemradio" aria-checked="true">选中</button>
                <button type="button" role="menuitem" data-danger>删除</button>
                <button type="button" role="menuitem" data-danger disabled>不可用</button>
              </ContextMenu>
            </div>)}
            <ImageListToolbar style={{maxWidth:'370px'}}>
              <ImageListSearch aria-label="搜索图片" placeholder="搜索图片" value={search} onSearch={value=>{setSearch(value);setPage(0);}} />
              <button onClick={()=>setSelected(12)}>选中本页</button>
              <ImageSelectionCount total={50} selected={selected} />
            </ImageListToolbar>
            <ImageListPagination label="图片分页" page={page} pages={5} onPage={setPage} commitOnBlur />
            <p id="query">{search}</p>
            <div id="badges">{['neutral','success','info','warning','danger'].map(tone=><StatusBadge key={tone} tone={tone}>{tone}</StatusBadge>)}</div>
          </main>
          <ConfirmDialogHost />
        </>;
      }
      createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>);
    `,
  },
  bundle: true, write: false, jsx: "automatic", platform: "browser", format: "iife", outfile: "workspace-fixture.js",
});

const { chromium } = createRequire(import.meta.url)(process.env.GAME_FLOW_TEST_PLAYWRIGHT || "playwright");
const browser = await chromium.launch({ executablePath: process.env.GAME_FLOW_TEST_EXECUTABLE, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 640 } });
  await page.setContent("<div id='root'></div>");
  await page.addStyleTag({ content: fixture.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addScriptTag({ content: fixture.outputFiles.find(file => file.path.endsWith(".js")).text });
  const focus = () => page.evaluate(() => document.activeElement.textContent);
  const conversation = page.getByRole("button", { name: "测试对话", exact: true });
  await conversation.click({ button: "right" });
  const conversationMenu = page.getByRole("menu", { name: "对话操作" });
  await conversationMenu.waitFor();
  assert.equal(await focus(), "重命名");
  await page.keyboard.press("End");
  assert.equal(await focus(), "删除");
  await page.keyboard.press("Escape");
  await conversationMenu.waitFor({ state: "hidden" });
  assert.equal(await focus(), "测试对话");
  await conversation.click({ button: "right" });
  await conversationMenu.getByRole("menuitem", { name: "删除", exact: true }).click();
  await page.getByRole("dialog", { name: "删除对话" }).getByRole("button", { name: "删除对话" }).click();
  assert.deepEqual(await page.evaluate(() => window.actions), ["a"]);

  const imageButton = page.getByRole("button", { name: "图片操作" });
  await imageButton.click({ button: "right" });
  const menu = page.getByRole("menu", { name: "样本操作" });
  await menu.waitFor();
  assert.equal(await focus(), "复制图片");
  await page.keyboard.press("ArrowUp");
  assert.equal(await focus(), "移除");
  await menu.getByRole("menuitem", { name: "复制图片", exact: true }).hover();

  const palettes = new Set();
  const menuPalettes = new Set();
  let minimumTextContrast = Infinity;
  for (const theme of ["paper", "mist", "forest", "ink"]) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    const themeData = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const luminance = value => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = value;
        ctx.fillRect(0, 0, 1, 1);
        const channels = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
          .map(channel => channel / 255)
          .map(channel => channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
        return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
      };
      const contrast = (foreground, background) => {
        const a = luminance(foreground), b = luminance(background);
        return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
      };
      return {
        surfaces: [".app-context-menu:popover-open", ".image-list-search"].map(selector => getComputedStyle(document.querySelector(selector)).backgroundColor),
        menus: [...document.querySelectorAll(".app-context-menu:popover-open, [data-theme-probe]")].map(menu => {
          const style = getComputedStyle(menu);
          return {
            name: menu.className,
            background: style.backgroundColor,
            border: contrast(style.borderTopColor, style.backgroundColor),
            buttons: [...menu.querySelectorAll("button")].map(button => {
              const item = getComputedStyle(button);
              const background = item.backgroundColor === "rgba(0, 0, 0, 0)" ? style.backgroundColor : item.backgroundColor;
              const focus = button === document.activeElement;
              return {
                label: button.textContent,
                foreground: item.color,
                background,
                contrast: contrast(item.color, background),
                focus: focus ? contrast(item.outlineColor, background) : null,
                outlineWidth: focus ? item.outlineWidth : null,
                checked: button.getAttribute("aria-checked") === "true",
                disabled: button.disabled,
                hoverExample: menu.matches(":popover-open") && button.textContent === "复制图片",
                opacity: item.opacity,
                cursor: item.cursor,
              };
            }),
          };
        }),
        badges: [...document.querySelectorAll("#badges .app-status-badge")].map(badge => {
          const style = getComputedStyle(badge);
          const a = luminance(style.color), b = luminance(style.backgroundColor);
          return { color: style.color, contrast: (Math.max(a, b) + .05) / (Math.min(a, b) + .05), tone: badge.dataset.statusTone };
        }),
      };
    });
    assert.equal(new Set(themeData.badges.map(badge => badge.color)).size, 5);
    for (const badge of themeData.badges) assert.ok(badge.contrast >= 4.5, JSON.stringify({ theme, ...badge }));
    palettes.add(JSON.stringify(themeData.surfaces));
    menuPalettes.add(JSON.stringify(themeData.menus[0].buttons.map(button => [button.foreground, button.background])));
    for (const menuStyle of themeData.menus) {
      assert.equal(menuStyle.background, themeData.surfaces[0], menuStyle.name);
      assert.ok(menuStyle.border >= 3, JSON.stringify({ theme, ...menuStyle }));
      for (const button of menuStyle.buttons) {
        const detail = JSON.stringify({ theme, menu: menuStyle.name, ...button });
        assert.ok(button.contrast >= 4.5, detail);
        minimumTextContrast = Math.min(minimumTextContrast, button.contrast);
        if (button.checked || button.focus !== null || button.hoverExample) assert.notEqual(button.background, menuStyle.background, detail);
        if (button.focus !== null) {
          assert.ok(button.focus >= 3, detail);
          assert.equal(button.outlineWidth, "2px", detail);
        }
        if (button.disabled) {
          assert.equal(button.opacity, "1", detail);
          assert.equal(button.cursor, "not-allowed", detail);
        }
      }
    }
  }
  assert.equal(palettes.size, 4);
  assert.equal(menuPalettes.size, 4);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 320, height: 480 });
  await imageButton.click({ button: "right" });
  const bounds = await menu.boundingBox();
  assert.ok(bounds.x + bounds.width <= 320 && bounds.y + bounds.height <= 480);
  await page.keyboard.press("Escape");
  const query = page.getByRole("searchbox", { name: "搜索图片" });
  await query.fill("样本");
  assert.equal(await page.locator("#query").textContent(), "样本");
  await page.getByRole("button", { name: "选中本页" }).click();
  assert.match(await page.locator(".image-list-selection").textContent(), /已选 12 张/);
  const pageField = page.getByRole("textbox", { name: "当前页码" });
  await pageField.fill("４");
  await pageField.press("Enter");
  assert.equal(await pageField.inputValue(), "4");
  await pageField.fill("2");
  await pageField.press("Escape");
  assert.equal(await pageField.inputValue(), "4");
  await page.getByRole("button", { name: "下一页" }).click();
  assert.equal(await pageField.inputValue(), "5");
  await query.fill("其他");
  assert.equal(await pageField.inputValue(), "1");
  console.log(`PASS menu text contrast ${minimumTextContrast.toFixed(2)}:1 or better across four themes. Border, keyboard focus, badges, pagination and narrow viewport also passed.`);
} finally {
  await browser.close();
}
