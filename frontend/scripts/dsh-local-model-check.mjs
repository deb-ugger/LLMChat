import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { createInterface } from "node:readline";

const model = createServer(async (request, response) => {
  const json = await Array.fromAsync(request);
  const { prompt } = JSON.parse(Buffer.concat(json));
  response.writeHead(prompt === "error" ? 503 : 200).end(prompt);
});
model.listen(0, "127.0.0.1");
await once(model, "listening");
const port = model.address().port;
await new Promise(resolve => model.close(resolve));
const endpoint = "http://127.0.0.1:" + port + "/v1/chat/completions";
const code = `
  import assert from "node:assert/strict";
  const endpoint = Object.values(JSON.parse(process.env.LLMCHAT_DSH_MODEL_ENDPOINTS))[0];
  const send = prompt => fetch(endpoint, { method:"POST", body:JSON.stringify({prompt}) });
  const initial = await Promise.all([send("first"), send("second")]);
  assert.deepEqual(await Promise.all(initial.map(response=>response.text())), ["first","second"]);
  assert.equal(await (await send("warm")).text(),"warm");
  assert.equal((await send("error")).status,503);
  assert.equal(await (await send("again")).text(),"again");
  process.stdin.destroy();
`;
const hook = new URL("../src-tauri/src/dsh_model_fetch.mjs", import.meta.url);
const child = spawn(process.execPath, ["--import", hook.href, "--input-type=module", "-e", code], {
  env: { ...process.env, LLMCHAT_DSH_MODEL_ENDPOINTS: JSON.stringify({2:endpoint}) },
  stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
});
let starts = 0;
let error = "";
child.stderr.on("data", bytes => { error += bytes; });
const lines = createInterface({ input: child.stdout });
lines.on("line", line => {
  if (!line.startsWith("llmchat-dsh-model-start: ")) return;
  const { id, index } = JSON.parse(line.slice("llmchat-dsh-model-start: ".length));
  assert.equal(index, 2);
  starts++;
  if (model.listening) throw new Error("Repeated launch when the service is already running");
  model.listen(port, "127.0.0.1", () => child.stdin.write(JSON.stringify({id,error:null}) + "\n"));
});
const timer = setTimeout(() => child.kill(), 12000);
try {
  const [status] = await once(child, "exit");
  assert.equal(status, 0, error);
  assert.equal(starts, 1);
  console.log("DSH local model checks passed: connection refused, one shared launch, same request replay, warm requests and upstream errors.");
} finally {
  clearTimeout(timer);
  lines.close();
  model.closeAllConnections();
  model.close();
}
