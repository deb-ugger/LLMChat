import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

function load(name, deps = {}) {
  const code = ts.transpileModule(readFileSync(new URL("../src/" + name, import.meta.url), "utf8"), {
    fileName: name, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const api = {};
  new Function("exports", "require", "localStorage", code)(api, dep => deps[dep] ?? {}, { getItem: () => null });
  return api;
}
const commands = load("jasnaCommands.ts", {
  "./runtimeLog": load("runtimeLog.ts"), "./mediaCommands": load("mediaCommands.ts"),
  "./jasnaSession": load("jasnaSession.ts"),
  "./localDocFile": { fileStat: async path => { if (path.endsWith("missing.png")) throw Error("missing"); } },
});
const config = { executable: "D:/jasna.exe", python: "D:/python.exe", outputDirectory: "D:/output" };
const options = { operation: "process", model: "fixture", secondary: "none", fileConflict: "overwrite",
  steps: 25, strength: .6, seed: 77, outdatedProgress: "ask", cli: { "--post-export-action": "command", "--post-export-command": "sensitive" } };
let items = [], active, submitted;
const actions = commands.jasnaCommands({
  config: async () => config, options, busy: () => false, current: () => active, status: "ready", items: () => items,
  update: value => { items = value; }, validate: () => options,
  run: request => { submitted = request; active = { id: request.id, stopping: false }; },
  stop: async () => { active.stopping = true; },
});
assert.equal(JSON.stringify(await actions.config()).includes("sensitive"), false);
await assert.rejects(actions.import({ path: "relative.png" }), /绝对文件路径/);
await assert.rejects(actions.import({ paths: ["D:/one.png", "D:/missing.png"] }), /missing/);
assert.equal(items.length, 0);
const added = await actions.import({ paths: ["D:/one.png", "D:/one.png", "D:/two.mp4"] });
assert.equal(added.added, 2);
assert.equal((await actions.import({ path: "D:/one.png" })).added, 0);
assert.equal(actions.queue({ offset: 1, limit: 1 }).items[0].input, "D:/two.mp4");
items[1].state = "done";
items[1].output = "D:/output/two.mp4";
items[1].log = "sensitive";
assert.equal(actions.result({}).items[0].output, items[1].output);
assert.equal("log" in actions.result({}).items[0], false);
await assert.rejects(actions.start({ ids: ["obsolete"] }));
const first = await actions.start({});
assert.deepEqual(first.ids, [items[0].id]);
assert.equal(submitted.settings.fileConflict, "auto_rename");
assert.equal(submitted.settings.outdatedProgress, "skip");
assert.equal(submitted.settings.cli["--post-export-command"], undefined);
assert.equal(options.cli["--post-export-command"], "sensitive");
await assert.rejects(actions.start({}), /正在处理/);
await assert.rejects(actions.stop({ taskId: "stale" }), /任务已切换/);
assert.equal((await actions.stop(first)).accepted, true);
assert.equal(actions.status().stopping, true);
active = undefined;
items[0].state = "done";
await assert.rejects(actions.start({}), /没有待处理/);
await actions.start({ ids: [items[1].id], outdatedProgress: "start_over", fileConflict: "skip" });
assert.deepEqual(submitted.items.map(row => row.id), [items[1].id]);

// Exercise the mounted workspace while another benchmark tab is visible.
// All persistence, picker and official-process ports are replaced with fixtures.
let registered, stopExecution, cancelled, resolved = false;
const noop = () => {};
const react = {
  useId: () => "id", useMemo: make => make(), useRef: current => ({ current }),
  useState: initial => [typeof initial === "function" ? initial() : initial, noop],
  useEffect: noop, useLayoutEffect: effect => effect(),
};
const session = { items: [{ ...items[0], state: "queued" }], options, drafts: { steps: "25", strength: "0.6", seed: "77" } };
const registeredSignal = new Error("registered");
const { JasnaPage } = load("components/JasnaPage.tsx", {
  react: { ...react, useState: function(initial) {
    if (!resolved && !arguments.length) { resolved = true; return [session, noop]; }
    return react.useState(initial);
  } },
  "react/jsx-runtime": { jsx: (component, props) => typeof component === "function" && component(props), jsxs: noop },
  "../appCommands": { registerAppCommands: (name, handlers) => {
    assert.equal(name, "jasna"); registered = handlers; throw registeredSignal;
  } },
  "../jasnaCommands": commands, "./ImageBrowser": { useImageListLayout: () => [] },
  "../hooks/useDatasetListSplit": { useDatasetListSplit: noop },
  "../hooks/usePersistedWidth": { usePersistedWidth: () => ({ width: 200 }) },
  "../hooks/usePersistedHeight": { usePersistedHeight: () => ({ setHeight: noop }) },
  "../jasnaHistory": { restoreJasnaHistory: () => [], createJasnaOutputRecords: () => [] },
  "../jasnaHistoryWindow": { useJasnaHistoryHost: noop },
  "./JasnaConfigurationPanel": { createJasnaParameterControls: () => ({}), numericFields: [] },
  "../jasnaPreprocess": { validateJasnaPreprocess: noop },
  "../jasnaLayout": { jasnaOptionsForInput: value => value },
  "../jasna": {
    jasnaCliFields: [], loadJasnaConfig: async () => config, isJasnaImage: () => true, planJasna: async () => ({}),
    processJasna: async (env, input, settings, promptId) => {
      assert.equal(env.executable, config.executable);
      assert.equal(input, session.items[0].input);
      assert.equal(settings.cli["--post-export-action"], undefined);
      return new Promise(resolve => { stopExecution = () => { cancelled = promptId; resolve({ skipped: true }); }; });
    },
    cancelJasna: async id => { stopExecution(); assert.equal(cancelled, id); },
    finishJasnaQueue: () => assert.fail("no post-export command"),
  },
});
assert.throws(() => JasnaPage({ active: false }), error => error === registeredSignal);
assert.equal((await registered.config()).outputDirectory, config.outputDirectory);
const started = await registered.start({});
await new Promise(resolve => setImmediate(resolve));
assert.equal(registered.status().taskId, started.taskId);
assert.equal((await registered.stop(started)).accepted, true);
assert.ok(cancelled);
console.log("PASS Jasna inactive tab, lazy config, path imports, paging, explicit targets, job identity, cancellation and output paths");
