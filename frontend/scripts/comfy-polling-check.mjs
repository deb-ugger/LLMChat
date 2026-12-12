import assert from "node:assert/strict";
import { watchComfyQueue } from "../src/comfyPolling.ts";

const events = new EventTarget();
globalThis.document = Object.assign(events, { hidden: true });
const timers = new Map();
let sequence = 0;
globalThis.window = {
  setTimeout(fn, delay) {
    timers.set(++sequence, { fn, delay });
    return sequence;
  },
  clearTimeout(id) { timers.delete(id); },
};
let calls = 0;
let queue = { online: true };
const stop = watchComfyQueue(async () => { calls++; return queue; });
assert.equal(calls, 0);
async function visibility(hidden) {
  document.hidden = hidden;
  events.dispatchEvent(new Event("visibilitychange"));
  await Promise.resolve();
}
await visibility(false);
assert.equal(calls, 1);
assert.equal(timers.get(sequence).delay, 10000);
queue = { online: true, running: [{}] };
await timers.get(sequence).fn();
assert.equal(timers.get(sequence).delay, 3000);
await visibility(true);
assert.equal(timers.size, 0);
queue = { online: false };
await visibility(false);
assert.equal(timers.get(sequence).delay, 15000);
stop();
await visibility(false);
assert.equal(calls, 3);
assert.equal(timers.size, 0);
console.log("PASS ComfyUI queue activity, hidden window, resume and teardown");
