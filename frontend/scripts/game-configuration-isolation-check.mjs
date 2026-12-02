process.on("uncaughtException", error => { console.error(error.message); process.exit(1); });
import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

globalThis.window = { location: { hostname: "localhost", search: "" } };
globalThis.localStorage = { getItem: () => null };
globalThis.FileReader = class {
  async readAsDataURL(blob) {
    this.result = "data:;base64," + Buffer.from(await blob.arrayBuffer()).toString("base64");
    this.onload();
  }
};
const requests = [];
globalThis.fixtureInvoke = async (command, args) => {
  requests.push({ command, args });
  assert.equal(command, "run_style_redraw", "Jasna does not start or prepare a ComfyUI workflow");
  return { image: Buffer.from("fixture-result").toString("base64") };
};
const output = await build({
  stdin: { contents: 'export {redrawMosaic,defaultMosaicSettings} from "./gameMosaic"; export {mosaicRedrawStepCount} from "./components/game-mosaic/mosaicBatchRunner";', resolveDir: fileURLToPath(new URL("../src/", import.meta.url)), loader: "ts" },
  platform: "node", format: "esm", bundle: true, write: false, external: ["fs", "path"],
  define: { "import.meta.env.VITE_API_BASE": '""' },
  plugins: [{ name: "native-fixture", setup(builder) {
    builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: "core", namespace: "fixture" }));
    builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: "export const isTauri=()=>!!globalThis.fixtureNative;export const invoke=(...args)=>globalThis.fixtureInvoke(...args);export class Channel{};" }));
  } }],
});
const { redrawMosaic, defaultMosaicSettings, mosaicRedrawStepCount } = await import("data:text/javascript;base64," + Buffer.from(output.outputFiles[0].text).toString("base64")).catch(error => { console.error(error.message); process.exit(1); });
globalThis.fixtureNative = true;
const jasna = {
  options: { steps: 42, strength: .5, seed: 2468, model: "basicvsrpp", secondary: "none", detectionMode: "mask-repair", cli: { "--detection-model": "rfdetr-v6-large" } },
  config: { executable: "E:/fixture/jasna.exe", python: "E:/fixture/python.exe", outputDirectory: "E:/fixture/output" },
};
const before = structuredClone(jasna);
assert.equal(defaultMosaicSettings.model, "jasna");
assert.equal(mosaicRedrawStepCount({ models: ["jasna"], steps: 35, jasna }, "jasna"), 42);
const result = await redrawMosaic({ source: new Blob(["fixture-input"]), boxes: [[1,2,30,40]], keep: [[5,6,7,8]], model: "jasna", steps: 35, seed: 999,
  jasna, signal: new AbortController().signal, promptId: "fixture-id", progress() {} });
assert.equal(await result.text(), "fixture-result");
assert.equal(requests.length, 1);
const { args } = requests[0];
assert.equal(args.steps, 42);
assert.equal(args.profile.strength, .5);
assert.equal(args.profile.seed, 2468);
assert.equal(args.profile.python, jasna.config.python);
assert.equal(args.profile.cli["--detection-model"], "rfdetr-v6-large");
assert.equal(args.profile.gameRedraw, true);
assert.deepEqual(args.regions, [{ box: [1,2,30,40] }]);
assert.deepEqual(args.profile.keep, [[5,6,7,8]]);
assert.deepEqual(jasna, before);
console.log("PASS Jasna routing, per-configuration runtime and image parameters, masks, protection and step reporting");
