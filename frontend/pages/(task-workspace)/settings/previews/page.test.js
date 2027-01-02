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

test("one read per activation, even if a previous page's read finishes last", async (t) => {
  const page = elementStandIn(prototype, idle());
  const old = Promise.withResolvers();
  const latest = { server: null, groups: [] };
  const fetch = t.mock.method(globalThis, "fetch", answer(() => old.promise, 7443));
  const pending = page.activate();
  await page.activate();
  assert.deepEqual(
    fetch.mock.calls.map((call) => call.arguments[0].pathname),
    ["/api/previews", "/api/server/settings"],
  );

  page.deactivate();
  fetch.mock.mockImplementation(answer(() => Response.json(latest), 9443));
  await page.activate();
  old.resolve(Response.json({ groups: null }));
  await pending;
  assert.deepEqual(page.catalog, latest);
  assert.equal(page.proxyPort, 9443);
  assert.equal(page.error, null);
  page.deactivate();
  assert.equal(page.catalog, null);
});

test("a deletion confirmed during a read replaces it, so the item stays gone", async (t) => {
  const item = { previewId: "one", title: "Week", description: "", url: null };
  const listed = { server: null, groups: [{ kind: "task", id: "one", items: [item] }] };
  const emptied = { server: null, groups: [] };
  const page = elementStandIn(prototype, { ...idle(), active: true, catalog: listed });
  const old = Promise.withResolvers();
  const fetch = t.mock.method(globalThis, "fetch", answer(() => old.promise, 9443));
  page.proxyPortSaved({ detail: { port: 9443 } });

  fetch.mock.mockImplementation(answer(() => Response.json(emptied), 9443));
  page.removed({ detail: { previewId: "one", warning: "cleanupError" } });
  old.resolve(Response.json(listed));
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(fetch.mock.calls.length, 4);
  assert.deepEqual(page.catalog, emptied);
  assert.equal(page.error, "cleanupError");
});

test("leaving dismisses the group's confirmation and retires its result", (t) => {
  const list = { deactivate: t.mock.fn() };
  const page = elementStandIn(prototype, {
    ...idle(),
    active: true,
    catalog: { server: null, groups: [{ kind: "task", id: "one", items: [] }] },
    lists: { get: (key) => key === "task:one" ? list : null },
  });
  page.deactivate();
  assert.equal(list.deactivate.mock.calls.length, 1);
  page.removed({ detail: { previewId: "gone", warning: "cleanupError" } });
  assert.equal(page.catalog, null);
  assert.equal(page.error, null);
});

function idle() {
  return {
    active: false,
    catalog: null,
    proxyPort: null,
    error: null,
    read: undefined,
    port: { value: undefined },
    proxyPortCard: { value: undefined },
  };
}

function answer(catalog, previewProxyPort) {
  return async ({ pathname }) =>
    pathname === "/api/previews" ? catalog() : Response.json({ previewProxyPort });
}
