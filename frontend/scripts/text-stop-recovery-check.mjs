import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";
import { setImmediate } from "node:timers/promises";

const view = readFileSync(new URL("../src/components/TextTranslateView.tsx", import.meta.url), "utf8");
const callbacks = view.slice(view.indexOf("  const persistFullSnapshot = useCallback("), view.indexOf("  const persistFullSnapshotRef ="));
const code = transformSync(callbacks, { loader:"ts", target:"es2022" }).code;
const ref = current => ({current});
const noop = () => {};

async function check(fail) {
  const events = [], notices = [];
  let completeWrite, finishRun;
  const checkpointRef = ref(new Promise(resolve => { completeWrite = resolve; }));
  const activeRunRef = ref(new Promise(resolve => { finishRun = resolve; }));
  const project = { entries: [{status:"done",dst:"人工译文"},{status:"running",dst:""}], tokens:{totalTokens:31} };
  const controller = new AbortController();
  const state = {
    useCallback:fn=>fn, checkpointRef, activeRunRef, stoppingRef:ref(null), genRef:ref(1),
    abortRef:ref(controller), flushProgressRef:ref(()=>events.push("flush")),
    busyRef:ref(true), setBusy:noop, runStartedAtRef:ref(1), pipelineActiveRef:ref(false),
    projectRef:ref(project), textLlm:{}, projectFolderRef:ref("demo"), promptDraftRef:ref("翻译"),
    setStatusLine:value=>notices.push(value), setError:value=>notices.push(value), toFriendlyError:error=>error.message,
    setProject:noop, setSavedProject:noop, setElapsedMs:noop, computeElapsedNow:()=>111, storedProject:value=>value,
    projectSnapshot:value=>value, api:{ saveTextProject:async ({project})=>{
      events.push("save");
      assert.equal(project.entries[0].dst,"人工译文");
      assert.equal(project.entries[1].status,"pending");
      assert.equal(project.tokens.totalTokens,31);
      if(fail) throw new Error("磁盘不可用");
      return {};
    } },
  };
  const stop = new Function(...Object.keys(state), code+";return stop;")(...Object.values(state));
  const first = stop(), close = stop({requireSave:true});
  assert.equal(controller.signal.aborted,true);
  assert.deepEqual(events,["flush"]);
  completeWrite();
  await setImmediate();
  assert.deepEqual(events,["flush","save"]);
  assert.equal(state.busyRef.current,true);
  assert.ok(!notices.some(value=>value.includes("进度已保存")));
  finishRun();
  assert.equal(await first,!fail);
  if(fail) {
    await assert.rejects(close,/磁盘不可用/);
    assert.ok(!notices.some(value=>value.includes("进度已保存")));
  } else {
    assert.equal(await close,true);
    assert.equal(notices.at(-1),"已停止，进度已保存");
  }
  assert.equal(state.busyRef.current,false);
  assert.equal(state.stoppingRef.current,null);
  assert.equal(state.runStartedAtRef.current,null);
}
await check(false);
await check(true);
console.log("PASS text stop waits for pending writes and cleanup, saves once and preserves unsaved work on failure");
