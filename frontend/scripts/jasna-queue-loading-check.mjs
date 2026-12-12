import ts from "typescript";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const src = readFileSync(new URL("../src/components/JasnaTaskImages.tsx", import.meta.url), "utf8");
const block = src.slice(src.indexOf("const fileName ="), src.indexOf("function QueueThumbnail("))
  + src.slice(src.indexOf("  const samplesByPath ="), src.indexOf("  function activate(id:"))
  + "return {queueByPath, visible, shown, active};";
const run = new Function("queuePaths", "samples", "path", "datasetIndex", "search", "filter", "page",
  "activePath", "pathsKey", "useMemo", "readFileBytes",
  ts.transpileModule(block, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText);
const rows = Array.from({ length: 5000 }, (_, i) => ({
  sourcePath: "D:/Set/Img" + i + ".png", image: { name: "Img" + i, annotation: i % 2 ? { mosaic: { boxes: [1] } } : {} },
}));
const paths = rows.map(row => row.sourcePath.replaceAll("/", "\\"));
const reads = [];
function render(samples, filter) {
  return run(paths, samples, samples.length ? "set" : "", new Map(), "", filter, 0, paths[4],
    JSON.stringify(paths), fn => fn(), async file => { reads.push(file); return new Uint8Array([1]); });
}
const known = render(rows, "masks");
assert.equal(known.visible.length, 2500);
assert.equal(known.active, rows[4]);
const manual = render([], "queued");
assert.equal(manual.queueByPath.size, 5000);
assert.equal(manual.shown.length, 48);
assert.deepEqual(reads, []);
const { image, read } = manual.active;
await assert.rejects(read(image, AbortSignal.abort()), { name: "AbortError" });
const pending = new AbortController();
const stale = read(image, pending.signal);
pending.abort();
await assert.rejects(stale, { name: "AbortError" });
assert.equal((await read(image, new AbortController().signal)).size, 1);
assert.deepEqual(reads, [paths[4], paths[4]]);
console.log("PASS 5000 queue entries, dataset masks, no eager reads, abort before and after file I/O");
