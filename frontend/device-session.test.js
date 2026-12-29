import assert from "node:assert/strict";
import test from "node:test";
import { confirmSession, deviceFetch, observeDeviceSession } from "./device-session.js";

test("visible input reports use after ten minutes without sending on a timer", (t) => {
  fixture(t);
  document.visibilityState = "visible";
  t.mock.timers.enable({ apis: ["Date", "setInterval", "setTimeout"], now: 0 });
  const requests = [];
  t.mock.method(globalThis, "fetch", async (path, options) => {
    requests.push([path, options.method, options.headers.get("x-caffold")]);
    return new Response(null, { status: 204 });
  });

  observeDeviceSession();
  window.dispatchEvent(new Event("pointerdown"));
  t.mock.timers.tick(599_999);
  window.dispatchEvent(new Event("keydown"));
  assert.deepEqual(requests, [["/api/auth/activity", "POST", "1"]]);

  t.mock.timers.tick(1);
  assert.equal(requests.length, 1);
  window.dispatchEvent(new Event("wheel"));
  assert.equal(requests.length, 2);

  document.visibilityState = "hidden";
  t.mock.timers.tick(600_000);
  window.dispatchEvent(new Event("touchstart"));
  assert.equal(requests.length, 2);
});

test("only a confirmed rejection clears the app, and rejected requests share that check", async (t) => {
  const events = fixture(t);
  const check = Promise.withResolvers();
  const requests = [];

  t.mock.method(globalThis, "fetch", async (path, options) => {
    requests.push(path);
    if (path !== "/api/auth/session") return new Response(null, { status: 401 });

    assert.equal(options.method, "HEAD");
    assert.equal(options.cache, "no-store");
    return check.promise;
  });

  await Promise.all([deviceFetch("/api/tasks"), deviceFetch("/api/notes")]);
  assert.equal(requests.filter((path) => path === "/api/auth/session").length, 1);
  assert.deepEqual(events, []);

  check.resolve(new Response(null, { status: 401 }));
  await confirmSession();
  assert.deepEqual(events, ["clear", "reload"]);
});

test("suspension retires the previous answer, and an offline wake keeps the draft hidden", async (t) => {
  const events = fixture(t);
  const stale = Promise.withResolvers();
  const fetch = t.mock.method(globalThis, "fetch", () => stale.promise);

  observeDeviceSession();
  const beforeSleep = confirmSession();
  window.dispatchEvent(new Event("pagehide"));

  fetch.mock.mockImplementation(async () => {
    throw new Error("offline");
  });
  await confirmSession();

  stale.resolve(new Response(null, { status: 200 }));
  await beforeSleep;
  assert.deepEqual(events, ["hidden"]);

  fetch.mock.mockImplementation(async () => new Response(null, { status: 200 }));
  window.dispatchEvent(new Event("online"));
  await confirmSession();
  assert.deepEqual(events, ["hidden", "show"]);
});

test("only a visible return starts the wait and a second suspension cancels it", async (t) => {
  const events = fixture(t);
  const checks = [];
  t.mock.method(globalThis, "fetch", (path) => {
    if (path === "/api/auth/activity") return Promise.resolve(new Response(null, { status: 204 }));

    const check = Promise.withResolvers();
    checks.push(check);
    return check.promise;
  });
  observeDeviceSession();

  const setHidden = (hidden) => {
    document.hidden = hidden;
    document.visibilityState = hidden ? "hidden" : "visible";
    document.dispatchEvent(new Event("visibilitychange"));
  };

  setHidden(true);
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  assert.deepEqual(events, ["hidden"]);
  assert.equal(checks.length, 0);

  setHidden(false);
  assert.equal(checks.length, 1);
  const previous = confirmSession();

  setHidden(true);
  setHidden(false);
  assert.equal(checks.length, 2);

  checks[0].resolve(new Response(null, { status: 401 }));
  await previous;
  assert.deepEqual(events, ["hidden", "checking", "hidden", "checking"]);

  checks[1].resolve(new Response(null, { status: 204 }));
  await confirmSession();
  assert.deepEqual(events, ["hidden", "checking", "hidden", "checking", "show"]);
});

function fixture(t) {
  const old = [globalThis.window, globalThis.document, globalThis.location];
  const events = [];
  let pending;
  const shell = {
    getAttribute: () => pending,
    setAttribute: (_, value) => {
      pending = value;
      events.push(value);
    },
    removeAttribute: () => {
      pending = undefined;
      events.push("show");
    },
  };

  globalThis.location = { origin: "https://caffold.test", reload: () => events.push("reload") };
  globalThis.window = Object.assign(new EventTarget(), { location });
  globalThis.document = Object.assign(new EventTarget(), {
    body: { replaceChildren: () => events.push("clear") },
    hidden: false,
    visibilityState: "hidden",
    querySelector: (selector) => (selector === "caffold-app-shell" ? shell : null),
  });

  t.after(() => {
    [globalThis.window, globalThis.document, globalThis.location] = old;
  });

  return events;
}
