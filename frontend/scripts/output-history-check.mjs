import ts from "typescript";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const js = ts.transpileModule(readFileSync(new URL("../src/appOutput.ts", import.meta.url), "utf8"),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } })
  .outputText.replace(/^import .*;\s*/gm, "").replace(/^export /gm, "");
function create(count) {
  const lines = Array.from({ length: count }, (_, id) => JSON.stringify({
    id: String(id), text: "item" + id, time: new Date().toISOString(), level: "info",
  }));
  const api = {
    readOutputLog: async () => ({ text: "" }),
    readOutputRecords: async (n,full) => {
      const records = (full ? lines : lines.slice(-n)).map(line=>JSON.parse(line));
      return {logPath:"log.jsonl", records, incomplete:false, lineCount:records.length};
    },
    appendOutputLog: async () => ({}),
  };
  return new Function("api", "isTauri", "localStorage", js + "\nreturn {api, viewAppOutput, initializeAppOutput, loadAppOutputHistory, exportAppOutput, snap:()=>snapshot, writeOutput};")(
    api, () => true, { getItem: () => null, setItem() {} });
}

for (const count of [0, 1, 499, 500, 501, 7869]) {
  const t = create(count);
  await t.initializeAppOutput();
  const close = t.viewAppOutput();
  assert.equal(t.snap().rows.length, Math.min(500, count));
  assert.equal(t.snap().hasOlder, count > 500);
  const all = await t.loadAppOutputHistory();
  assert.equal(all.length, count);
  assert.equal(new Set(all.map(x => x.id)).size, count);
  close();
  assert.equal(t.snap().rows.length, Math.min(500, count));
}
const t = create(7869);
await t.initializeAppOutput();
const close = t.viewAppOutput();
const old = t.api.readOutputLog;
let rejectRead;
t.api.readOutputLog = (n, legacy, full) => legacy ? new Promise((_, reject) => { rejectRead = reject; }) : old(n, legacy, full);
const earlier = t.loadAppOutputHistory();
await new Promise(resolve => setImmediate(resolve));
close();
const closeNext = t.viewAppOutput();
rejectRead(new Error("stale read"));
await earlier;
t.api.readOutputLog = old;
t.api.appendOutputLog = async () => { throw new Error("disk full"); };
t.writeOutput(["test"], "unique-unsaved");
const result = await t.exportAppOutput();
assert.equal(result.match(/unique-unsaved/g)?.length, 1);
assert.match(t.snap().warning, /disk full/);
t.api.appendOutputLog = async () => ({});
t.writeOutput(["test"], "new entry");
await new Promise(resolve => setImmediate(resolve));
assert.equal(t.snap().rows.length, 500);
assert.equal(t.snap().warning, "");
closeNext();
console.log("PASS log boundaries, complete history, stale failures, write retry and export of pending records");
