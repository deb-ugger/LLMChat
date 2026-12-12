import assert from "node:assert/strict";
import { fixtureModules } from "./test_fixtureModules.mts";

const active = new Set();
let cleanup, preview, previous, sequence = 0;
const { useImageBlobUrl } = fixtureModules({
  react: {
    useState: () => [preview, value => { preview = value; }],
    useEffect(effect, [blob]) {
      if (blob === previous) return;
      cleanup?.();
      previous = blob;
      cleanup = effect();
    },
  },
}, {
  URL: {
    createObjectURL() {
      const url = "blob:preview-" + ++sequence;
      active.add(url);
      return url;
    },
    revokeObjectURL(url) {
      assert.ok(active.delete(url), "a preview URL must be released exactly once");
    },
  },
})("hooks/useImageBlobUrl");

for (let index = 0; index < 100; index++) {
  const original = new Blob(["image-" + index]);
  const replacement = new Blob(["replacement-" + index]);
  assert.equal(useImageBlobUrl(original), "");
  assert.ok(active.has(useImageBlobUrl(original)));
  assert.equal(useImageBlobUrl(replacement), "", "the previous image cannot be shown while switching");
  assert.ok(active.has(useImageBlobUrl(replacement)));
  assert.equal(active.size, 1);
  assert.equal(useImageBlobUrl(undefined), "");
  assert.equal(preview, undefined, "hidden viewer must not retain the previous Blob");
  assert.equal(active.size, 0);
}
useImageBlobUrl(new Blob(["unmount"]));
cleanup();
assert.equal(active.size, 0);
console.log("PASS 100 preview switches and clears plus unmount, 201 URLs released");
