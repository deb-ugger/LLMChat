import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import JSZip from "jszip";

const source = fileURLToPath(new URL("../src", import.meta.url));
// Use the production parser in-process so the checks need no browser or worker thread.
const result = await build({
  stdin: { resolveDir: source, contents: [
    'export * from "./pdfNavigation";',
    'export * from "./ocr/imageOcrLayout";',
    'export * from "./pricingRules";',
    'export * from "./textSourceImport";',
    'export {processTextJob} from "./textProcessingWorker";',
  ].join("\n") },
  write: false, bundle: true, platform: "node", format: "cjs", packages: "external",
  plugins: [{ name: "in-process-parser", setup(builder) {
    builder.onLoad({ filter: /[\\/]textProcessing\.ts$/ }, () => ({
      loader: "ts", resolveDir: source, contents: 'export {processTextJob as runTextJob} from "./textProcessingWorker";',
    }));
  } }],
});
const fixture = { exports: {} };
new Function("module", "exports", "require", "self", result.outputFiles[0].text)(
  fixture, fixture.exports, createRequire(import.meta.url), {},
);
const helpers = fixture.exports;

const pdf = {
  async getDestination(name) { return name === "intro" ? [{ num: 1 }] : null; },
  async getPageIndex(ref) { if (ref.num !== 1) throw Error("invalid reference"); return 0; },
};
const [chapter] = await helpers.buildOutline(pdf, [
  { title: "Introduction", dest: Promise.resolve("intro"), items: [{ title: "", dest: [1], items: [] }] },
], ["i", "2"]);
assert.equal(chapter.pageNumber, 1);
assert.equal(chapter.pageLabel, "i");
assert.equal(chapter.items[0].pageNumber, 2);
assert.equal(chapter.items[0].pageLabel, null);
assert.equal(await helpers.resolveDestPage(pdf, [{ num: 2 }]), null);
assert.equal(helpers.sanitizePdfPage("iv", 3), 3);

const box = (text, x0, y0, width, height) => ({ text, x0, y0, x1:x0+width, y1:y0+height, lineH:height, confidence:1 });
const lines = [box("T:",0,0,32,18),box("2",10,9,6,8),box("Menu",0,45,65,18)];
const before = structuredClone(lines);
assert.deepEqual(helpers.repairPaddleLines(lines).map(line=>line.text), ["T2:", "Menu"]);
assert.deepEqual(lines,before);
const regions = helpers.groupMangaRegions([box("左",0,0,10,60),box("右",80,0,10,60),box("列",66,2,10,54)]);
assert.deepEqual(regions.map(row=>row.text),["右列","左"]);

const presets = [{model:"A", group:"Vendor"}];
const table = helpers.defaultPricingTable(presets);
const rule = table.rules[0];
const raw = {...table, lockedModels:[], rules:[
  {...rule,id:"old",to:"2024-03-01",locked:false}, {...rule,id:"new",from:"2024-03-01",locked:false},
]};
const restored = helpers.restorePricingTable(raw, presets);
assert.equal(restored.rules[0].to, "2024-02-29");
assert.equal(raw.rules[0].to, "2024-03-01");
helpers.validateRules(restored.rules);
assert.throws(()=>helpers.validateRules(raw.rules),/重叠/);
assert.throws(()=>helpers.validateRules([{...restored.rules[0], to:"2024-02-27"},restored.rules[1]]),/不连贯/);
const expanded = helpers.mergeTableWithPresets(restored, [{model:"B", group:"Vendor"}]);
assert.deepEqual(expanded.rules.map(row=>row.id).slice(1), ["old","new"]);
assert.deepEqual(expanded.lockedModels,["B"]);
const saved = helpers.pricingTableToSave(expanded, presets);
assert.ok(saved.rules.every(row=>row.locked));
assert.equal(expanded.rules[1].locked,false);

const options = {name:"fixture",sourceLang:"en",targetLang:"zh-CN",model:"local",glossary:[],preReplace:[],postReplace:[]};
const settings = {textTranslatePrompt:"plain",textPromptSubtitle:"sub",textPromptMtool:"dictionary"};
const imported = (name,text,bytes) => helpers.buildTextSourceProject(new File([bytes??text],name),text,settings,options);
const plain = await imported("sample.txt","  An example  ");
assert.equal(plain.entries[0].src,"  An example  ");
assert.equal(plain.prompt,"plain");
const json = await imported("sample.txt",'{"Word":"译文"}');
assert.equal(json.entries[0].dst,"译文");
assert.equal(json.prompt,"dictionary");
for (const [name, text, format] of [
  ["sample.SRT","1\n00:00:01,000 --> 00:00:02,000\nHello\n","srt"],
  ["sample.vtt","WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n","vtt"],
  ["sample.ssa","[Events]\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,Hello\n","ass"],
  ["sample.md","# Hello\n","markdown"],
]) {
  const project = await imported(name,text);
  assert.equal(project.format,format);
  assert.equal(project.prompt,format==="markdown"?"plain":"sub");
  assert.ok(project.entries.length);
  project.entries[0].dst = "你好";
  assert.match(await helpers.processTextJob({kind:"export", project}),/你好/);
}
const zip = new JSZip();
zip.file("META-INF/container.xml",'<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>');
zip.file("book.opf",'<package><manifest><item id="part" href="part.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="part"/></spine></package>');
zip.file("part.xhtml",'<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Hello</p></body></html>');
const epub = await imported("sample.epub","",await zip.generateAsync({type:"uint8array"}));
assert.deepEqual(epub.sourceMeta.epub.documents,["part.xhtml"]);
assert.equal(epub.entries[0].src,"Hello");
await assert.rejects(imported("broken.srt","bad"),/SRT/);
console.log("PASS PDF destinations, OCR line repair and grouping, pricing intervals and seven source formats");
