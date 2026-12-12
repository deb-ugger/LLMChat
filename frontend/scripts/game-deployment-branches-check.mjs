import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

const source = readFileSync(new URL("../src/components/UnityDeploymentPanel.tsx", import.meta.url), "utf8");
const planner = stripTypeScriptTypes(source.slice(source.indexOf("export const deploymentPhases"), source.indexOf("type CanvasNode =")));
const { loadDeploymentPlan, deploymentLayers, deploymentSequence, validateDeploymentPlan, runDeploymentSteps } =
  await import("data:text/javascript;base64," + Buffer.from(planner).toString("base64"));

let saved;
globalThis.localStorage = { getItem: () => saved };
const plan = loadDeploymentPlan("fixture");
assert.deepEqual(validateDeploymentPlan(plan).issues, []);
assert.deepEqual(deploymentLayers(plan), [["scan"], ["text", "image", "mosaic"], ["apply"]]);
for (const only of ["text", "image", "mosaic"]) {
  const one = loadDeploymentPlan("single", [only]);
  assert.deepEqual(deploymentSequence(one), ["scan", only, "apply"]);
  assert.deepEqual(validateDeploymentPlan(one).issues, []);
}

async function check(graph, expected, failures = [], stop, manual = false) {
  const calls = [];
  const controller = new AbortController();
  let running = false;
  const work = runDeploymentSteps(graph, deploymentSequence(graph), controller.signal, async id => {
    assert.equal(running, false);
    running = true;
    calls.push(id);
    await Promise.resolve();
    running = false;
    if (stop === id) {
      if (manual) return false;
      controller.abort();
    }
    if (failures.includes(id)) throw Error("failed-" + id);
  });
  if (stop && !manual) await assert.rejects(work, { name: "AbortError" });
  else if (failures.length) await assert.rejects(work, error =>
    failures.every(id => error.message.includes("failed-" + id)));
  else await work;
  assert.deepEqual(calls, expected);
}
const branches = ["scan", "text", "image", "mosaic"];
await check(plan, [...branches, "apply"]);
await check(plan, ["scan"], ["scan"]);
await check(plan, branches, ["text"]);
await check(plan, branches, ["image", "mosaic"]);
await check(plan, ["scan", "text"], [], "text");
await check(plan, ["scan", "text", "image"], [], "image", true);
await check({ ...plan, disabled: ["image", "apply"] }, ["scan", "text", "mosaic"], ["text"]);

saved = JSON.stringify({order:["mosaic", "text", "image"]});
const serial = loadDeploymentPlan("old");
await check(serial, ["scan", "mosaic", "text"], ["text"]);
const explicit = { ...serial, disabled:["text"] };
saved = JSON.stringify(explicit);
const restored = loadDeploymentPlan("saved");
assert.deepEqual(restored.edges, explicit.edges);
assert.deepEqual(restored.positions, explicit.positions);
await check(restored, ["scan", "mosaic"], ["mosaic"]);
await check(restored, ["scan", "mosaic", "image", "apply"]);
console.log("PASS independent branches, single-device serialization, custom dependencies, stop and no partial deployment");
