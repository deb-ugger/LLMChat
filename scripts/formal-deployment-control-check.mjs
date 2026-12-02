import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { adaptDirectoryDialog, createControlWriter, runWithCleanup } from "./formal-deployment-e2e.mjs";

function memoryFiles() {
  const target = "isolated/e2e-control.json";
  const files = new Map([[target, JSON.stringify({ id: "initial" })]]);
  return {
    target, files,
    write(filename, value) { files.set(filename, JSON.stringify(value)); },
    rename(from, to) {
      assert.ok(files.has(from), "temporary command must exist");
      files.set(to, files.get(from));
      files.delete(from);
    },
    read() { return JSON.parse(files.get(target)); },
  };
}

{
  const io = memoryFiles();
  let unlock, entered;
  const locked = new Promise(resolve => { entered = resolve; });
  const readerReleased = new Promise(resolve => { unlock = resolve; });
  let readerOpen = true;
  const written = [];
  const publish = createControlWriter(io.target, {
    write(filename, value) { written.push(filename); io.write(filename, value); },
    rename(from, to) {
      if (readerOpen) throw Object.assign(new Error("destination is open"), { code: "EPERM" });
      io.rename(from, to);
    },
    async wait(ms) { assert.equal(ms, 50); entered(); await readerReleased; },
  });
  const first = publish({ reload: true });
  const close = publish({ close: true });
  await locked;
  assert.deepEqual(io.read(), { id: "initial" }, "retry must retain the complete old command");
  assert.equal(written.length, 1, "later commands must wait for the earlier publish");
  readerOpen = false;
  unlock();
  const [firstId, closeId] = await Promise.all([first, close]);
  assert.notEqual(firstId, closeId);
  assert.deepEqual(io.read(), { id: closeId, close: true });
  assert.equal(new Set(written).size, 2, "each command uses its own temporary file");
  assert.equal(io.files.size, 1, "successful publication leaves only the destination");
}

for (const code of ["EACCES", "EBUSY"]) {
  const io = memoryFiles();
  let attempts = 0, waits = 0;
  const publish = createControlWriter(io.target, {
    write: io.write,
    rename(from, to) {
      if (++attempts < 3) throw Object.assign(new Error(code), { code });
      io.rename(from, to);
    },
    wait: async () => { waits++; },
  });
  const id = await publish({ fault: "pause" });
  assert.deepEqual(io.read(), { id, fault: "pause" });
  assert.equal(attempts, 3);
  assert.equal(waits, 2);
}

{
  const io = memoryFiles();
  const sharingError = Object.assign(new Error("persistent sharing violation"), { code: "EPERM" });
  let attempts = 0, waits = 0, blocked = true;
  const publish = createControlWriter(io.target, {
    write: io.write,
    rename(from, to) {
      attempts++;
      if (blocked) throw sharingError;
      io.rename(from, to);
    },
    wait: async () => { waits++; },
  });
  await assert.rejects(publish({ reload: true }), error => error === sharingError);
  assert.equal(attempts, 40);
  assert.equal(waits, 39);
  assert.deepEqual(io.read(), { id: "initial" });
  blocked = false;
  const id = await publish({ close: true });
  assert.deepEqual(io.read(), { id, close: true }, "a failed publish must not prevent cleanup commands");
}

{
  const io = memoryFiles();
  const unexpected = Object.assign(new Error("missing source"), { code: "ENOENT" });
  let attempts = 0;
  const publish = createControlWriter(io.target, {
    write: io.write,
    rename() { attempts++; throw unexpected; },
    wait: async () => { assert.fail("unexpected errors must not be retried"); },
  });
  await assert.rejects(publish({ close: true }), error => error === unexpected);
  assert.equal(attempts, 1);
}
console.log("PASS serialized atomic control publication, sharing retries and bounded failure recovery");

{
  const original = new Error("first regression failure"), close = new Error("close sharing violation");
  let saved;
  const secondary = [];
  await assert.rejects(runWithCleanup(
    async () => { throw original; },
    async () => { throw close; },
    async errors => { saved = [...errors]; },
    (...error) => secondary.push(error),
  ), error => error === original);
  assert.deepEqual(saved, [{ phase: "run", error: original }, { phase: "close", error: close }]);
  assert.deepEqual(secondary, [["close failed", close]]);

  const report = new Error("report write failed");
  const logged = [];
  await assert.rejects(runWithCleanup(
    async () => { throw original; },
    async () => { throw close; },
    async () => { throw report; },
    (...error) => logged.push(error),
  ), error => error === original);
  assert.deepEqual(logged, [["close failed", close], ["report failed", report]]);

  await assert.rejects(runWithCleanup(async () => {}, async () => { throw close; }, async () => {}),
    error => error === close);
  await assert.rejects(runWithCleanup(async () => {}, async () => {}, async () => { throw report; }),
    error => error === report);
  let cleaned = 0;
  assert.equal(await runWithCleanup(async () => 7, async () => { cleaned++; }, async errors => {
    assert.deepEqual(errors, []);
  }), 7);
  assert.equal(cleaned, 1);
}
console.log("PASS cleanup always saves evidence and preserves the first failure");

{
  const source = readFileSync(new URL("./formal-deployment-e2e.mjs", import.meta.url), "utf8");
  const block = source.slice(source.indexOf("function bootstrap("), source.indexOf("\nasync function run(fixture)"));
  const memory = new Map();
  const storage = { getItem: key => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value) };
  let tick, releaseWrite, writes = 0, nativeDialogs = 0;
  const window = {
    fetch: async () => Response.json({}),
    __TAURI_INTERNALS__: {},
  };
  const nativeInvoke = async command => {
    if (command === "plugin:dialog|open") { nativeDialogs++; return "native-other-dialog"; }
    assert.equal(command, "write_file_bytes");
    writes++;
    if (writes === 1) await new Promise(resolve => { releaseWrite = resolve; });
  };
  // Tauri's actual core.js exposes invoke with these property attributes.
  Object.defineProperty(window.__TAURI_INTERNALS__, "invoke", { value: nativeInvoke });
  const bootstrap = new Function("window", "localStorage", "sessionStorage", "setInterval", "document",
    block + "\nreturn bootstrap;")(window, storage, storage, callback => { tick = callback; }, { querySelectorAll: () => [] });
  bootstrap({ backend: "http://127.0.0.1:1", config: {}, reportPath: "isolated/probe.json", packageDirectory: "isolated/packages" });
  assert.equal(window.__TAURI_INTERNALS__.invoke, nativeInvoke);
  const snippet = 'async function open(a={}){return await U("plugin:dialog|open",{options:a})}; return open;';
  const adapted = adaptDirectoryDialog(snippet);
  assert.equal(adapted.calls, 1);
  const open = new Function("window", "U", adapted.script)(window, nativeInvoke);
  assert.equal(await open({ directory: true, title: "选择成品包输出目录" }), "isolated/packages");
  assert.equal(nativeDialogs, 0);
  assert.equal(await open({ directory: false, title: "other" }), "native-other-dialog");
  assert.equal(nativeDialogs, 1);
  const probe = JSON.parse(memory.get("llmchat-formal-e2e-probe"));
  assert.equal(probe.directorySelections, 1);
  assert.equal(probe.directoryAdapterReady, true);
  assert.deepEqual(probe.invokeDescriptor, { writable: false, configurable: false });
  assert.equal(adaptDirectoryDialog('const x = "unrelated";').calls, 0);
  const first = tick();
  while (!releaseWrite) await new Promise(resolve => setTimeout(resolve, 1));
  await tick();
  assert.equal(writes, 1, "WebView probe writes must not overlap");
  releaseWrite();
  await first;
  await tick();
  assert.equal(writes, 2);
}
console.log("PASS WebView polling serializes probe reads and writes");
console.log("PASS copied-preview directory adapter works with Tauri's read-only invoke and preserves other dialogs");
