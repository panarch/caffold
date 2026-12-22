import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { confirmedHostLocale, hostLocaleStatus, refreshHostLocale, saveHostLocale } from "./host-locale.js";
import { applyDisplayLocale, displayLocale } from "./localization.js";

const previousWindow = globalThis.window;
beforeEach(() => {
  globalThis.window = { location: new URL("https://caffold.test"), setTimeout, clearTimeout };
});
afterEach(() => {
  if (previousWindow === undefined) delete globalThis.window;
  else globalThis.window = previousWindow;
  applyDisplayLocale("en");
});

test("a late GET cannot undo a newer host notification", async (t) => {
  const first = Promise.withResolvers();
  const fetch = t.mock.method(globalThis, "fetch", () => first.promise);
  const pending = refreshHostLocale();
  fetch.mock.mockImplementation(() => Response.json({ displayLocale: "ko" }));
  await refreshHostLocale();
  first.resolve(Response.json({ displayLocale: "en" }));
  await pending;
  assert.equal(displayLocale(), "ko");
  assert.equal(hostLocaleStatus(), "ready");
});

test("a late PATCH rereads the language saved by the other window", async (t) => {
  const change = Promise.withResolvers();
  const fetch = t.mock.method(globalThis, "fetch", () => change.promise);
  const saving = saveHostLocale("ko");
  assert.deepEqual(JSON.parse(fetch.mock.calls[0].arguments[1].body), { displayLocale: "ko" });
  fetch.mock.mockImplementation(() => Response.json({ displayLocale: "en" }));
  await refreshHostLocale();
  change.resolve(Response.json({ displayLocale: "ko" }));
  await saving;
  assert.equal(displayLocale(), "en");
});

test("failed saves preserve the last confirmed language, and reads can retry", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () => Response.json({ displayLocale: "ko" }));
  await refreshHostLocale();

  fetch.mock.mockImplementation(() => Promise.reject(new Error("offline")));
  await assert.rejects(saveHostLocale("en"), /offline/);
  assert.equal(displayLocale(), "ko");

  await refreshHostLocale();
  assert.equal(hostLocaleStatus(), "unavailable");
  assert.equal(confirmedHostLocale(), "ko");
  assert.equal(displayLocale(), "ko");

  fetch.mock.mockImplementation(() => Response.json({ displayLocale: "en" }));
  await refreshHostLocale();
  assert.equal(hostLocaleStatus(), "ready");
  assert.equal(displayLocale(), "en");
});

test("a newer host answer takes precedence over a pending cold offline read", async (t) => {
  const cold = await import("./host-locale.js?cold-offline");
  const read = Promise.withResolvers();
  const started = Promise.withResolvers();
  const previous = globalThis.caches;
  globalThis.caches = {
    match() { started.resolve(); return read.promise; },
    open: async () => ({ put: async () => {} }),
  };
  t.after(() => {
    if (previous === undefined) delete globalThis.caches;
    else globalThis.caches = previous;
  });

  const network = t.mock.method(globalThis, "fetch", () => Promise.reject(new Error("offline")));
  const pending = cold.refreshHostLocale();
  await started.promise;

  network.mock.mockImplementation(() => Response.json({ displayLocale: "en" }));
  await cold.refreshHostLocale();
  read.resolve(new Response("ko"));
  await pending;
  assert.equal(cold.hostLocaleStatus(), "ready");
  assert.equal(cold.confirmedHostLocale(), "en");
  assert.equal(displayLocale(), "en");
});
