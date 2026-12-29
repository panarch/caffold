import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import {
  elementStandIn,
  installCustomElementUnitRegistry,
} from "../../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./page.js");
const prototype = registry.element("caffold-settings-previews-page").prototype;

before(() => {
  globalThis.window = { location: { origin: "http://localhost" }, setTimeout, clearTimeout };
});

after(() => {
  delete globalThis.window;
  registry.restore();
});

test("one catalog per activation, even if a previous page's read finishes last", async (t) => {
  const page = elementStandIn(prototype, { catalog: null, error: null, read: undefined });
  const old = Promise.withResolvers();
  const latest = { server: null, groups: [] };
  const fetch = t.mock.method(globalThis, "fetch", () => old.promise);
  const pending = page.activate();
  await page.activate();
  assert.equal(fetch.mock.calls.length, 1);
  assert.equal(fetch.mock.calls[0].arguments[0].pathname, "/api/previews");

  page.deactivate();
  fetch.mock.mockImplementation(() => Promise.resolve(Response.json(latest)));
  await page.activate();
  old.resolve(Response.json({ groups: null }));
  await pending;
  assert.deepEqual(page.catalog, latest);
  assert.equal(page.error, null);
  page.deactivate();
  assert.equal(page.catalog, null);
});

test("leaving dismisses the group's confirmation and retires its result", (t) => {
  const list = { deactivate: t.mock.fn() };
  const page = elementStandIn(prototype, {
    catalog: { server: null, groups: [{ kind: "task", id: "one", items: [] }] },
    error: null,
    read: new AbortController(),
    lists: { get: (key) => key === "task:one" ? list : null },
  });
  page.deactivate();
  assert.equal(list.deactivate.mock.calls.length, 1);
  page.removed({ detail: { previewId: "gone", warning: "cleanupError" } });
  assert.equal(page.catalog, null);
  assert.equal(page.error, null);
});
