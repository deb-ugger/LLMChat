import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const bundle = await build({
  stdin: {
    contents: 'export * from "./pdfOcr"; export {tileOwnsLine} from "./ocr/pdfOcrLayout"; export {displayEpubPosition} from "./epubSession";',
    resolveDir: fileURLToPath(new URL("../src/", import.meta.url)), loader: "ts",
  },
  platform: "browser", format: "esm", write: false, bundle: true,
});
const { PdfTextCache, planMixedPdfTiles, tileOwnsLine, mergeMixedPdfLines, buildStructuredPdfText, displayEpubPosition } =
  await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));

const cache = new PdfTextCache();
for (let i = 0; i < 64; i++) cache.set(i, String(i));
assert.equal(cache.get(0), "0");
cache.set(64, "64");
assert.equal(cache.get(1), undefined);
assert.equal(cache.get(0), "0");
cache.clear();
for (const key of ["smart", "mixed", "ocr"]) cache.set(key, { text: key, status: "ok" });
assert.equal(cache.get("smart").text, "smart");
assert.equal(cache.get("ocr").text, "ocr");
assert.equal(cache.get("mixed").text, "mixed");
cache.set("big", "x".repeat(1024 * 1024));
assert.equal(cache.get("smart"), undefined);
cache.set("big", "");
cache.set("small", "kept");
cache.set("huge", "x".repeat(1024 * 1024 + 1));
assert.equal(cache.get("small"), "kept");
assert.equal(cache.get("huge"), undefined);
assert.equal(cache.get("big"), "");

const rect = { x0: 100, y0: 250, x1: 900, y1: 500 };
const tiles = planMixedPdfTiles([rect, { ...rect }, { ...rect, x0: 120 }, { ...rect, y0: 9900, y1: 11000 }], 1000, 1000);
assert.deepEqual(tiles, [{ x: 100, y: 250, width: 800, height: 250, coreX0: 100, coreY0: 250, coreX1: 900, coreY1: 500 }]);
assert.ok(tileOwnsLine(tiles[0], { x0: 0, y0: 0, x1: 20, y1: 50 }));
const large = planMixedPdfTiles([{ x0: -50, y0: 40, x1: 5200, y1: 3900 }], 5000, 3800);
assert.ok(large.length > 1);
for (const tile of large) {
  assert.ok(tile.width * tile.height <= 6_000_000);
  assert.ok(tile.x >= 0 && tile.y >= 40 && tile.x + tile.width <= 5000 && tile.y + tile.height <= 3800);
}
const line = (text, x0, y0, x1, y1) => ({ text, x0, y0, x1, y1 });
const native = [line("原生", 10, 40, 30, 50), line("文字", 30, 40, 50, 50)];
const scanned = [line("原生文宇", 20, 82, 100, 102), line("扫描", 25, 150, 65, 170),
  line("扫描", 26, 151, 66, 171), line("扫描", 25, 220, 65, 240)];
const merged = mergeMixedPdfLines(native, scanned, 2);
assert.deepEqual(merged.map(row => row.text), ["原生", "文字", "扫描", "扫描"]);
assert.equal(merged[0].y0, 80);
assert.equal(native[0].y0, 40);
const formatted = buildStructuredPdfText(merged, 500, 700).text;
assert.match(formatted, /原生\s*文字/);
assert.equal((formatted.match(/扫描/g) || []).length, 2);
assert.doesNotMatch(formatted, /文宇/);
const labels = [line("售价", 0, 20, 60, 40), line("元", 95, 20, 115, 40)];
const price = line("售价 540 元", 0, 20, 115, 40);
const withPrice = mergeMixedPdfLines(labels, [price, price], 1);
assert.deepEqual(withPrice.map(row => row.text), ["售价", "元", "540"]);
assert.deepEqual([withPrice[2].x0, withPrice[2].x1], [60, 95]);
assert.equal(price.text, "售价 540 元");
const shaded = [line("A", 0, 20, 30, 40), line("A", 1, 20, 31, 40)];
assert.equal(mergeMixedPdfLines(shaded, [line("正文", 0, 20, 100, 40)], 1).length, 3);

const position = { cfi: "epubcfi(/6/8!/4/2)", href: "chapter4.xhtml" };
for (const [input, failures, expected] of [
  [position, 0, [position.cfi]], [position, 1, [position.cfi, position.href]],
  [position, 2, [position.cfi, position.href, undefined]], [{ cfi: "old" }, 1, ["old", undefined]],
  [{ cfi: "", href: position.href }, 0, [position.href]], [{ cfi: "" }, 0, [undefined]],
]) {
  const attempts = [];
  const restored = await displayEpubPosition(input, async target => {
    attempts.push(target);
    if (attempts.length <= failures) throw Error("invalid");
  }, () => true);
  assert.deepEqual(attempts, expected);
  assert.equal(restored.cfi, expected.at(-1) === position.cfi ? position.cfi : "");
  assert.equal(restored.href, expected.at(-1) ? position.href : undefined);
}
for (const reject of [true, false]) {
  let active = true, calls = 0;
  const result = await displayEpubPosition(position, async () => {
    calls++;
    active = false;
    if (reject) throw Error("previous book");
  }, () => active);
  assert.equal(calls, 1);
  assert.equal(result, undefined);
}
await assert.rejects(displayEpubPosition(position, async () => { throw Error("bad book"); }, () => true), /bad book/);
console.log("PASS bounded PDF page caches, mixed image crops, native text deduplication, EPUB fallback and superseded displays");
