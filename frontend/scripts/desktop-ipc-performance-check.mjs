import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const directory = path.resolve(repo, "tmp", "desktop-ipc-performance-" + randomUUID());
const app = path.join(directory, "app");
const page = path.join(directory, "versions", "fixture");
const out = path.join(directory, "output");
const published = path.resolve(process.argv[2] ?? path.join(repo, "dist-portable"));
const samples = 6;
const slowMs = 1400;
const size = 8 * 1024 * 1024;
for (const dir of [app, page, out]) await mkdir(dir, { recursive: true });

const active = { data: app, projects: path.join(app, "text-projects"), ocr: path.join(app, "ocr"),
  unity: path.join(app, "resources"), temp: path.join(app, "temp"), webview: path.join(app, "webview") };
const listener = createServer();
await new Promise((resolve, reject) => listener.once("error", reject).listen(0, "127.0.0.1", resolve));
const port = listener.address().port;
await new Promise(resolve => listener.close(resolve));
await Promise.all([
  copyFile(path.join(published, "llmchat.exe"), path.join(app, "llmchat.exe")),
  copyFile(path.join(published, "llmchat-backend.exe"), path.join(app, "llmchat-backend.exe")),
  writeFile(path.join(app, "storage-paths.json"), JSON.stringify({ active })),
  writeFile(path.join(app, "config.ini"), "[General]\nport=" + port + "\n"),
  writeFile(path.join(directory, "active-version"), "fixture"),
  writeFile(path.join(page, "index.html"), '<meta charset="utf-8"><title>LLMChat IPC 验证</title><script type="module" src="./fixture.js"></script>'),
]);

const fixture = await build({
  stdin: {
    loader: "js",
    resolveDir: path.join(repo, "frontend", "src"),
    contents: `
      import { invoke } from "@tauri-apps/api/core";
      import { listen } from "@tauri-apps/api/event";
      import { writeLocalFile } from "./localFileWrite";
      const output = ${JSON.stringify(out + path.sep)};
      const text = new TextEncoder();
      let measurements = null;
      await listen("benchmark-queue-request", async ({payload: {id,request}}) => {
        if (request.operation === "validate") {
          await writeLocalFile(output + "slow-" + request.round, text.encode("ready"));
          await new Promise(resolve => setTimeout(resolve, ${slowMs}));
        }
        await invoke("benchmark_queue_reply", {id, reply:{version:1,ok:true,
          data: request.operation === "validate" ? {validation:"done"} : {fixture:true,measurements}}});
        if (request.operation === "remove") setTimeout(() => void invoke("finish_app_close"), 80);
      });
      await invoke("benchmark_queue_ready", {ready:true});
      try {
        const bytes = new Uint8Array(${size});
        for (let i=0;i<bytes.length;i++) bytes[i]=(i*17+(i>>>11))&255;
        const times=[];
        const save = async (format, name) => {
          const t0=performance.now();
          if (format==="binary") await writeLocalFile(output+name,bytes);
          else await invoke("write_file_bytes",{path:output+name,contents:Array.from(bytes)});
          return performance.now()-t0;
        };
        for (const format of ["binary","legacy"]) await save(format,format+"-warmup.bin");
        for(let i=0;i<${samples};i++) {
          const order=i%2 ? ["legacy","binary"] : ["binary","legacy"];
          for(const format of order) {
            const name=format+"-"+i+".bin";
            times.push({format,name,ms:await save(format,name)});
          }
        }
        measurements = {times};
      } catch(error) { measurements = {error:String(error)}; }
    `,
  },
  platform: "browser", format: "esm", bundle: true, write: false,
});
await writeFile(path.join(page, "fixture.js"), fixture.outputFiles[0].contents);

const sid = execFileSync("whoami.exe", ["/user", "/fo", "csv", "/nh"], { windowsHide: true }).toString().match(/S-1-[\d-]+/)?.[0];
assert.ok(sid);
let hash = 14695981039346656037n;
for (const byte of Buffer.from(app.toLowerCase())) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 1099511628211n);
const name = "\\\\.\\pipe\\LLMChat.TestQueue.v1." + sid + "." + hash.toString(16).padStart(16, "0");

function request(operation, fields) {
  const body = Buffer.from(JSON.stringify({ version: 1, requestId: randomUUID(), operation, ...fields }));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return new Promise((resolve, reject) => {
    const socket = connect(name);
    let received = Buffer.alloc(0);
    socket.once("error", reject);
    socket.setTimeout(5000, () => socket.destroy(new Error("IPC timed out")));
    socket.once("connect", () => socket.write(Buffer.concat([header, body])));
    socket.on("data", bytes => {
      received = Buffer.concat([received, bytes]);
      if (received.length < 4 || received.length < received.readUInt32LE() + 4) return;
      const reply = JSON.parse(received.subarray(4).toString());
      socket.end(Buffer.from([6]));
      resolve(reply);
    });
  });
}

async function until(action, label, timeout = 20000) {
  const deadline = performance.now() + timeout;
  let cause;
  while (performance.now() < deadline) {
    try { const result = await action(); if (result) return result; } catch (error) { cause = error; }
    await delay(30);
  }
  throw new Error(label, { cause });
}

const child = spawn(path.join(app, "llmchat.exe"), [], {
  cwd: app, env: { ...process.env, LLMCHAT_FRONTEND_PREVIEW: directory }, windowsHide: true, stdio: "ignore",
});
const exited = new Promise(resolve => child.once("exit", resolve));
child.once("error", error => console.error(error.message));
function median(values) {
  const sorted = values.toSorted((a,b) => a-b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}
try {
  const ready = () => until(async () => {
    if (child.exitCode !== null) throw new Error("Isolated app exited with " + child.exitCode);
    const reply = await request("status");
    return reply.ok && reply.data.fixture && reply.data.measurements;
  }, "WebView2 did not report file measurements");
  const measured = await ready();
  assert.equal(measured.error, undefined);
  assert.equal(measured.times.length, samples * 2);
  const expected = Buffer.alloc(size);
  for (let i = 0; i < size; i++) expected[i] = (i * 17 + (i >>> 11)) & 255;
  const checksum = bytes => createHash("sha256").update(bytes).digest("hex");
  const expectedHash = checksum(expected);
  for (const { name: filename } of measured.times) {
    assert.equal(checksum(await readFile(path.join(out, filename))), expectedHash, filename);
    await unlink(path.join(out, filename));
  }
  for (const format of ["binary", "legacy"]) await unlink(path.join(out, format + "-warmup.bin"));

  const idle = [];
  for (let i = 0; i < samples; i++) {
    const t0 = performance.now();
    assert.ok((await request("status")).ok);
    idle.push(performance.now() - t0);
  }
  const overlap = [];
  for (let round = 0; round < 3; round++) {
    const slow = request("validate", { round });
    const marker = path.join(out, "slow-" + round);
    await until(() => stat(marker), "slow request did not reach WebView");
    const t0 = performance.now();
    const status = await until(async () => {
      try { return await request("status"); }
      catch (error) { if (error.code !== "EBUSY") throw error; }
    }, "status request could not reach the named pipe");
    const statusMs = performance.now() - t0;
    assert.ok(status.ok);
    assert.equal((await slow).data.validation, "done");
    overlap.push(statusMs);
    await unlink(marker);
  }
  const byFormat = format => median(measured.times.filter(sample => sample.format === format).map(sample => sample.ms));
  const result = { binaryMedianMs: byFormat("binary"), legacyMedianMs: byFormat("legacy"),
    fileBytes: size, checksumSamples: measured.times.length, idleMedianMs: median(idle),
    concurrentMedianMs: median(overlap), slowFixtureMs: slowMs, samples: measured.times, idle, overlap };
  await writeFile(path.join(directory, "result.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ ...result, samples: undefined, idle: undefined, overlap: undefined, directory }, null, 2));
  if (process.env.LLMCHAT_ALLOW_SERIAL_BASELINE !== "1") {
    assert.ok(overlap.every(ms => ms < slowMs / 2), "status must finish independently of a slow validation");
  }
} finally {
  await request("remove").catch(() => {});
  const exit = await Promise.race([exited.then(() => true), delay(7000).then(() => false)]);
  if (!exit && child.exitCode === null && child.pid) {
    // This process runs an isolated fixture with no user data.
    execFileSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  }
}
