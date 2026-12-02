import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { open } from "node:fs/promises";
import { Writable } from "node:stream";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../src/", import.meta.url));
async function load(development = false) {
  const f = globalThis.modelFixture = {
    native:true, installed:true, ensured:[], reads:[], created:[], stopped:[], missing:"", failGpu:false,
    cacheDir:"E:/cache-local", bundledDir:"E:/portable/resources/web-assets/ocr/",
    async read(command, { path, range }) {
      assert.equal(command, "read_file_bytes");
      this.reads.push(path);
      assert.deepEqual(range, { offset:0, length:4 });
      if (path.includes(this.missing) && this.missing) throw Error("模型文件不存在");
      if (this.waitRead && path.includes("rec_")) return this.waitRead();
      return Uint8Array.from([1,2,3,4]).buffer;
    },
    async ensure(mode) {
      this.ensured.push(mode);
      if (!this.installed) { this.downloaded = true; this.installed = true; }
      return { cacheDir:this.cacheDir };
    },
    async create(config) {
      const urls = [config.textDetectionModelAsset.url, config.textRecognitionModelAsset.url];
      this.created.push({ urls, backend:config.ortOptions.backend });
      if (this.native && !development) for (const url of urls) {
        assert.match(url, /^blob:/);
        assert.deepEqual(Array.from(new Uint8Array(await (await fetch(url)).arrayBuffer())), [1,2,3,4]);
      }
      if (this.failGpu && config.ortOptions.backend === "webgpu") throw Error("GPU initialization failed");
      return { predict:async () => [], getInitializationSummary:() => null };
    },
  };
  const mocks = new Map([
    ["../api", "export const API_BASE='http://127.0.0.1:17800';export const api={ensureOcrMode:m=>globalThis.modelFixture.ensure(m)};"],
    ["./api", "export const API_BASE='http://127.0.0.1:17800';"],
    ["../localDocFile", "export const fileStat=async()=>({size:4});"],
    ["@tauri-apps/api/core", "export const isTauri=()=>globalThis.modelFixture.native;export const invoke=(c,a)=>globalThis.modelFixture.read(c,a);"],
    ["@tauri-apps/api/path", "export const resolveResource=async file=>'E:/portable/'+file;"],
    ["@paddleocr/paddleocr-js", "export const createPaddleWorker=()=>({terminate:()=>globalThis.modelFixture.stopped.push(1)});export const PaddleOCR={create:c=>globalThis.modelFixture.create(c)};"],
  ]);
  const bundle = await build({ stdin:{ contents:"export {LocalPaddleOcr} from './ocr/paddleOcr';", resolveDir:root },
    platform:"node", bundle:true, write:false, format:"esm", define:{ "import.meta.env.DEV":String(development) },
    plugins:[{ name:"ocr-fixture", setup(b) {
      b.onResolve({ filter:/.*/ }, args => mocks.has(args.path) ? {path:args.path,namespace:"ocr-fixture"} : undefined);
      b.onLoad({ filter:/.*/, namespace:"ocr-fixture" }, args => ({contents:mocks.get(args.path)}));
    } }],
  });
  const { LocalPaddleOcr } = await import("data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0].text).toString("base64"));
  return { f, LocalPaddleOcr };
}

Object.defineProperty(globalThis, "navigator", { configurable:true, value:{ gpu:{ requestAdapter:async () => ({}) } } });
globalThis.document = { baseURI:"http://localhost:1420/" };
const { f, LocalPaddleOcr } = await load();
const createdUrls = new Set();
const createUrl = URL.createObjectURL.bind(URL);
const revokeUrl = URL.revokeObjectURL.bind(URL);
URL.createObjectURL = value => {
  const url = createUrl(value);
  createdUrls.add(url);
  return url;
};
URL.revokeObjectURL = url => { assert.ok(createdUrls.delete(url)); revokeUrl(url); };
try {
  for (const [mode, detector, recognizer] of [
    ["fast", "PP-OCRv6_small_det", "PP-OCRv6_small_rec"],
    ["precise", "PP-OCRv6_medium_det", "PP-OCRv6_medium_rec"],
    ["english", "PP-OCRv6_medium_det", "en_PP-OCRv5_mobile_rec"],
    ["manga", "PP-OCRv6_medium_det", "PP-OCRv6_small_rec"],
  ]) {
    f.reads.length = f.created.length = f.ensured.length = 0;
    f.installed = mode !== "precise";
    f.failGpu = mode === "precise";
    const engine = new LocalPaddleOcr(mode);
    await engine.prepare();
    assert.deepEqual(f.ensured, mode === "fast" ? [] : [mode]);
    assert.deepEqual(f.reads, [detector, recognizer].map(name =>
      (name.includes("small") ? f.bundledDir : f.cacheDir+"/") + name + "_onnx_infer.tar"));
    if (f.failGpu) {
      assert.equal(f.downloaded, true);
      assert.deepEqual(f.created.map(v=>v.backend), ["webgpu", "wasm"]);
      assert.deepEqual(f.created[0].urls, f.created[1].urls);
    }
    assert.equal(createdUrls.size, 0);
    await engine.dispose();
  }
  f.missing = "small_rec";
  const missing = new LocalPaddleOcr("fast");
  await assert.rejects(missing.prepare(), /模型文件不存在/);
  assert.equal(createdUrls.size, 0, "a failed second read releases the detector");
  await missing.dispose();
  f.missing = "";
  let entered, finish;
  const reading = new Promise(resolve=>entered=resolve);
  f.waitRead = () => { entered(); return new Promise(resolve=>finish=resolve); };
  const cancelled = new LocalPaddleOcr("fast");
  const pending = assert.rejects(cancelled.prepare(), /取消/);
  await reading;
  await Promise.all([pending, cancelled.dispose()]);
  finish(new ArrayBuffer(4));
  assert.equal(createdUrls.size, 0);
  delete f.waitRead;

  f.native = false;
  f.reads.length = 0;
  const browser = new LocalPaddleOcr("precise", {backend:"wasm"});
  await browser.prepare();
  assert.deepEqual(f.created.at(-1).urls, ["det","rec"].map(role=>"http://127.0.0.1:17800/api/ocr/model-data/PP-OCRv6_medium_"+role));
  assert.equal(f.reads.length, 0);
  await browser.dispose();
  const dev = await load(true);
  dev.f.native = false;
  const fast = new dev.LocalPaddleOcr("fast", {backend:"wasm"});
  await fast.prepare();
  assert.deepEqual(dev.f.created[0].urls, ["det","rec"].map(role=>"http://localhost:1420/ocr-model-data/PP-OCRv6_small_"+role));
  await fast.dispose();
} finally {
  URL.createObjectURL = createUrl;
  URL.revokeObjectURL = revokeUrl;
}
// Feed the actual Vite middleware an HTTP-shaped stream; no browser, socket or external handler.
process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const { default:config } = await import("../vite.config.ts");
const options = await config({ command:"serve", mode:"development" });
let handler;
options.plugins.find(plugin=>plugin.name==="prepare-bundled-assets").configureServer({
  middlewares:{ use(path, callback) { assert.equal(path,"/ocr-model-data"); handler=callback; } },
});
for (const name of ["PP-OCRv6_small_det","PP-OCRv6_small_rec","unknown"]) {
  let received, mime;
  const response = new Writable({ write(chunk, _encoding, done) {
    received=Buffer.from(chunk.subarray(0,32));
    done();
    this.destroy();
  } });
  response.setHeader = (key, value) => { if(key==="Content-Type") mime=value; };
  const closed = once(response,"close");
  handler({url:"/"+name},response);
  await closed;
  if(name==="unknown") assert.equal(response.statusCode,404);
  else {
    assert.equal(mime,"application/octet-stream");
    const file=await open("public/ocr/"+name+"_onnx_infer.tar");
    try { assert.deepEqual(received,(await file.read(Buffer.alloc(32),0,32,0)).buffer); }
    finally { await file.close(); }
  }
}
console.log("Passed four desktop OCR modes, missing model, mid-read cancellation, GPU fallback, Blob URL release, development and release browser routes.");
