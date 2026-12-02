import assert from "node:assert/strict";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const fixtures = {
  systemPerformance: `export async function fetchRunSystemPerformance() {
    const metrics={cpu:24,memory:31,gpu:12,disk:200,network:1200};
    return {samples:2,average:metrics,peak:metrics,timelines:[[{at:100, ...metrics},{at:200, ...metrics}]]};
  }`,
  gameModelPerformance: "export const gameDuration = ms => String(ms);",
  gameTextBenchmark: `export const readGameFormalHistory=async()=>[];
    export const readGameBenchmarkHistory=async()=>[{
      label:'第一轮',selected:10,translated:8,failed:2,round:1,status:'完成',
      performance:{taskId:'run',elapsedMs:1000,models:{a:{model:'测试模型',requests:8,concurrency:2,tokens:80}}},
      quality:{tp:4,fp:1,tn:5,fn:0}
    }];
    export const groupBenchmarkTasks=runs=>[{id:'queue',runs}];`,
  benchmarkMosaicReport: "export const downloadMosaicTaskReport=()=>{},readMosaicComparisonRuns=()=>{},scoreMosaicComparisonRuns=()=>{};",
  formalRunHistory: "export const formalHistoryResults=()=>[],formalRecordProject=()=>'',formalRecordStep=()=>'';",
  gameAuxWindows: "export const pickRunReference=()=>{},runReferenceKey=id=>'test:'+id;",
};
const bundle = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL("../src/", import.meta.url)),
    loader: "tsx",
    contents: `
      import { StrictMode, useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { getInstanceByDom } from 'echarts/core';
      import { UsageBarChart } from './components/StatsChart';
      import { StatPieGroup } from './components/StatPie';
      import { RunPerformanceDetails } from './components/RunPerformanceDetails';
      import { BenchmarkReviewWindow } from './components/RunComparePanel';
      import { setTheme } from './theme';
      import './styles.css';
      window.chart = selector => getInstanceByDom(document.querySelector(selector));
      window.theme = setTheme;
      const slices=[{label:'成功',value:3,color:'#488767'},{label:'失败',value:1,color:'#a8574b'}];
      const run={taskId:'run',endedAt:'2026-12-02T00:00:00Z'};
      const setup={kind:'benchmark-review',queueId:'queue',label:'测试对照',step:'translate',itemUnit:'条'};
      function Fixture(){
        const [count,setCount]=useState(3),[height,setHeight]=useState(168);
        const [visible,setVisible]=useState(true);
        window.updateUsage=setCount;window.setPieHeight=setHeight;window.showReport=setVisible;
        return <>
          <section id="stats"><UsageBarChart groupBy="llm" metric="requests" currency="CNY"
            items={[{key:'测试模型',ok:count,fail:1,requests:count+1,supplement:0}]} events={[]}
            rangeFrom="" rangeTo="" pricingRules={[]} selectedActor={null} onSelectActor={()=>{}} /></section>
          <section id="pie"><StatPieGroup slices={slices} height={height}/></section>
          <RunPerformanceDetails run={run} source="benchmark" />
          {visible && <BenchmarkReviewWindow setup={setup} onClose={()=>{}} />}
        </>;
      }
      const root=createRoot(document.getElementById('root'));
      root.render(<StrictMode><Fixture/></StrictMode>);
      window.dispose=()=>root.unmount();
    `,
  },
  bundle: true, write: false, platform: "browser", format: "iife", outfile: "echarts-fixture.js", jsx: "automatic",
  define: { "import.meta.env.DEV": "false", "import.meta.env.VITE_API_BASE": '""' },
  plugins: [{ name: "local-records", setup(builder) {
    builder.onLoad({ filter: /[\\/](systemPerformance|gameModelPerformance|gameTextBenchmark|benchmarkMosaicReport|formalRunHistory|gameAuxWindows)\.ts$/ },
      args => ({ contents: fixtures[args.path.split(/[\\/]/).at(-1).slice(0, -3)], loader: "ts" }));
  } }],
});

const { chromium } = createRequire(import.meta.url)(process.env.IMAGE_BROWSER_TEST_PLAYWRIGHT || "playwright");
const browser = await chromium.launch({ executablePath: process.env.IMAGE_BROWSER_TEST_EXECUTABLE, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 1050 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("http://localhost:14289/**", route => route.fulfill({ contentType: "text/html", body: "<div id='root'></div>" }));
  await page.goto("http://localhost:14289/");
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".css")).text });
  await page.addStyleTag({ content: "#pie, #stats { width: 540px } .game-run-system-chart { width:640px;height:240px }" });
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith(".js")).text });
  await page.getByText("系统性能", { exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll(".benchmark-report-chart canvas").length === 2
    && !!document.querySelector(".game-run-system-chart canvas"));
  const selectors = [".stats-chart", ".stat-pie-canvas", ".game-run-system-chart", ".benchmark-report-chart"];
  await page.evaluate(selectors => window.initial = selectors.map(selector => window.chart(selector)), selectors);
  await page.locator(".stats-chart-legend").getByRole("button", { name: "成功", exact: true }).click();
  await page.evaluate(() => window.theme("ink"));
  await page.waitForFunction(() => {
    const text = getComputedStyle(document.documentElement).getPropertyValue("--text").trim();
    return window.chart(".game-run-system-chart").getOption().textStyle.color === text
      && window.chart(".benchmark-report-chart").getOption().textStyle.color === text;
  });
  assert.ok(await page.evaluate(selectors => selectors.every((selector, index) =>
    window.chart(selector) === window.initial[index]), selectors), "theme updates keep every mounted chart");
  assert.equal(await page.evaluate(() => window.chart(".stats-chart").getOption().legend[0].selected["成功"]), false);
  await page.evaluate(() => window.updateUsage(6));
  await page.waitForFunction(() => window.chart(".stats-chart").getOption().series[0].data[0] === 6);
  assert.ok(await page.evaluate(() => window.chart(".stats-chart") === window.initial[0]));

  await page.locator(".stat-shared-legend li").first().click();
  await page.waitForFunction(() => window.chart(".stat-pie-canvas").getOption().series[0].data.length === 1);
  await page.evaluate(() => {
    const pie = window.initial[1], resize = pie.resize.bind(pie);
    window.resizes = 0;
    pie.resize = () => { window.resizes++; resize(); };
    document.querySelector("#pie").style.width = "440px";
    for (let index = 0; index < 5; index++) window.dispatchEvent(new Event("resize"));
  });
  await page.waitForFunction(() => window.initial[1].getWidth() === 440);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.evaluate(() => window.resizes), 1, "one layout change resizes once");
  await page.evaluate(() => window.setPieHeight(212));
  await page.waitForFunction(() => window.initial[1].getHeight() === 212);
  await page.evaluate(() => window.showReport(false));
  await page.locator(".benchmark-report-chart").first().waitFor({ state: "detached" });
  assert.ok(await page.evaluate(() => window.initial[3].isDisposed()));
  await page.evaluate(() => window.showReport(true));
  await page.waitForFunction(() => document.querySelectorAll(".benchmark-report-chart canvas").length === 2);
  assert.ok(await page.evaluate(() => window.chart(".benchmark-report-chart") !== window.initial[3]));
  await page.evaluate(() => {
    document.querySelector("#pie").style.width = "410px";
    window.dispatchEvent(new Event("resize"));
    window.dispose();
  });
  await page.waitForFunction(() => window.initial.every(chart => chart.isDisposed()));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await page.locator("#root canvas").count(), 0);
  assert.deepEqual(errors, []);
  console.log("ECharts lifecycle passed: usage, pie, system and benchmark charts, theme and data updates, layout resize, cleanup and remount.");
} finally {
  await browser.close();
}
