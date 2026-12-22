import assert from "node:assert/strict";
import test, { after } from "node:test";
import { installCustomElementUnitRegistry } from "./tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
const { MarkdownImageLoader } = await import("./markdown-images.js");
after(() => registry.restore());

test("keeps a drawn picture while hidden and releases it on disconnection", (context) => {
  const revoked = [];
  context.mock.method(URL, "revokeObjectURL", (url) => revoked.push(url));
  const removed = [];
  const button = { hidden: false };
  const image = {
    hidden: false,
    closest: () => button,
    removeAttribute: (name) => removed.push(name),
  };
  const loading = { hidden: true };
  const slot = { querySelector: (selector) => selector === "img" ? image : loading };
  let disconnected = false;
  const owner = new MarkdownImageLoader();
  owner.observer = { disconnect: () => { disconnected = true; } };
  owner.slots.set(slot, { fetching: null, objectUrl: "blob:drawn" });

  owner.watch({ isConnected: true, contains: (node) => node === slot }, false);
  assert.equal(disconnected, true);
  assert.equal(button.hidden, false);
  assert.deepEqual(revoked, []);

  owner.releaseAll();
  assert.deepEqual(revoked, ["blob:drawn"]);
  assert.deepEqual(removed, ["src"]);
  assert.equal(image.hidden, true);
  assert.equal(button.hidden, true);
  assert.equal(loading.hidden, false);
  assert.equal(owner.slots.size, 0);
});

test("cancels only the removed picture and ignores its late observation", () => {
  const owner = new MarkdownImageLoader();
  const stale = { querySelector: () => null };
  const fetching = new AbortController();
  owner.slots.set(stale, { fetching, objectUrl: "" });
  const retained = {};
  owner.slots.set(retained, null);

  owner.watch({
    isConnected: true,
    contains: (node) => node === retained,
    querySelectorAll: () => [retained],
  });
  assert.equal(fetching.signal.aborted, true);
  assert.deepEqual([...owner.slots.keys()], [retained]);

  owner.fetchNearbyImages([{ target: stale, isIntersecting: true }]);
  assert.equal(owner.slots.has(stale), false);

  owner.releaseAll();
  assert.equal(owner.slots.size, 0);
});
