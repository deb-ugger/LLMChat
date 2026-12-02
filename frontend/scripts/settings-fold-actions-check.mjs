import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { build } from "esbuild";
import ts from "typescript";

const source = await readFile(new URL("../src/components/SettingsView.tsx", import.meta.url), "utf8");
const tree = ts.createSourceFile("SettingsView.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const sections = [];
const classOf = node => ts.isJsxElement(node) ? node.openingElement.attributes.properties.find(p =>
  ts.isJsxAttribute(p) && p.name.text === "className")?.initializer?.text : undefined;
function visit(node) {
  if (ts.isJsxElement(node) && node.openingElement.tagName.getText(tree) === "section") {
    for (const [key, title, handler] of [["llm", "大模型 API", "testAllModels"], ["engine", "翻译引擎", "testAllEngines"]]) {
      const header = node.children.find(child => classOf(child) === "settings-card-head settings-fold-head");
      if (!header?.getText(tree).includes(`<h2>${title}</h2>`)) continue;
      assert.ok(!header.getText(tree).includes(handler), title + " actions are absent from collapsed header");
      const condition = node.children.find(child => ts.isJsxExpression(child) && ts.isBinaryExpression(child.expression) &&
        child.expression.left.getText(tree) === "generalOpen." + key);
      assert.ok(condition);
      const body = condition.expression.right.expression ?? condition.expression.right;
      assert.equal(classOf(body), "settings-fold-body");
      const toolbar = body.children.find(child => classOf(child) === "settings-fold-toolbar");
      assert.ok(toolbar?.getText(tree).includes(handler), title + " test action is inside the open body");
      sections.push({ key, header: header.getText(tree), toolbar: toolbar.getText(tree) });
    }
  }
  ts.forEachChild(node, visit);
}
visit(tree);
assert.equal(sections.length, 2);
const fixture = await build({ stdin: { resolveDir: fileURLToPath(new URL("../src", import.meta.url)), loader: "tsx", contents: `
  import React,{useState} from 'react';import {createRoot} from 'react-dom/client';
  import './styles/foundation.css';import './styles/settings.css';import './styles/controls.css';
  window.tests=[];
  function Fixture(){
    const [generalOpen,setOpen]=useState({llm:false,engine:false});
    const toggleGeneral=key=>setOpen(value=>({...value,[key]:!value[key]}));
    const isTesting=()=>false,batchProgress={};
    const testAllModels=()=>window.tests.push('llm'),testAllEngines=()=>window.tests.push('engine');
    return <div className="settings-page"><div className="settings-tab-body">
      ${sections.map(({ key, header, toolbar }) => `<section className={'settings-card settings-fold'+(generalOpen.${key}?'':' is-collapsed')}>${header}{generalOpen.${key}&&<div className="settings-fold-body">${toolbar}<div className="settings-row">连接配置</div></div>}</section>`).join("\n")}
    </div></div>;
  }
  createRoot(document.getElementById('root')).render(<Fixture/>);
` }, jsx: "automatic", bundle: true, write: false, platform: "browser", format: "iife", outfile: "settings.js" });
const { chromium } = createRequire(import.meta.url)(process.env.GAME_FLOW_TEST_PLAYWRIGHT);
const browser = await chromium.launch({ executablePath: process.env.GAME_FLOW_TEST_EXECUTABLE, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 2400, height: 800 } });
  await page.setContent('<style>' + fixture.outputFiles.find(f => f.path.endsWith('.css')).text + '</style><div id="root"></div>');
  await page.addScriptTag({ content: fixture.outputFiles.find(f => f.path.endsWith('.js')).text });
  for (const width of [360, 2400]) {
    await page.setViewportSize({width,height:800});
    for (const [title, action] of [["大模型 API", "测试全部大模型"], ["翻译引擎", "测试全部引擎"]]) {
      assert.equal(await page.locator('.settings-test-btn').filter({hasText:action}).count(),0);
      await page.getByRole('button',{name:title,exact:true}).click();
      const button = page.locator('.settings-test-btn').filter({hasText:action});
      assert.equal(await button.isVisible(),true);
      const geometry=await button.evaluate(button=>{
        const toolbar=button.closest('.settings-fold-toolbar').getBoundingClientRect(),body=button.closest('.settings-fold-body'),rect=button.getBoundingClientRect();
        return {rightDelta:Math.abs(toolbar.right-rect.right),bodyDelta:Math.abs(body.getBoundingClientRect().right-parseFloat(getComputedStyle(body).paddingRight)-rect.right),overflow:document.documentElement.scrollWidth-innerWidth};
      });
      assert.ok(geometry.rightDelta<=1 && geometry.bodyDelta<=1 && geometry.overflow<=1,JSON.stringify(geometry));
      await button.click();
      await page.getByRole('button',{name:title,exact:true}).click();
      assert.equal(await button.count(),0);
    }
  }
  assert.deepEqual(await page.evaluate(()=>window.tests),['llm','engine','llm','engine']);
  console.log('PASS settings batch-test buttons hidden when collapsed, right-aligned when expanded, 360/2400px, click handlers retained');
} finally { await browser.close(); }
