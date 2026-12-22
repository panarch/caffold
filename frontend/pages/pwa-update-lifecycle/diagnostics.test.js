import assert from "node:assert/strict";
import test from "node:test";
import { UpdateHandoffDiagnostics } from "./diagnostics.js";

test("retains a quick handoff across reload without restoring an intent or probing the previous controller", t => {
  const previousDelay = "previous delayed handoff";
  let saved = JSON.stringify({ latest: previousDelay, delayed: previousDelay });
  let controller = { postMessage: () => assert.fail("unexpected probe") };
  const target = {};
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: { get controller() { return controller; } },
  });
  globalThis.window = { setTimeout, clearTimeout };
  const previousStorage = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: { setItem: (_, value) => { saved = value; }, getItem: () => saved },
  });
  t.after(() => {
    delete navigator.serviceWorker;
    delete globalThis.window;
    if (previousStorage) Object.defineProperty(globalThis, "sessionStorage", previousStorage);
    else delete globalThis.sessionStorage;
  });

  const trace = new UpdateHandoffDiagnostics(() => {});
  trace.begin(target, "old", "new", "reload");
  const attempt = trace.sendingActivation("reload");
  trace.acknowledge(controller, attempt, Date.now());
  assert.doesNotMatch(trace.report(), /skipWaiting/);
  trace.acknowledge(target, attempt, Date.now());
  controller = target;
  trace.observeController();

  const restored = new UpdateHandoffDiagnostics(() => {});
  assert.equal(restored.report(), trace.report());
  assert.ok(restored.report().startsWith(previousDelay));
  assert.match(restored.report(), /handoff old -> new \(reload\)/);
  assert.match(restored.report(), /skipWaiting #1 called/);
  assert.match(restored.report(), /target controls document/);
  assert.doesNotMatch(restored.report(), /outgoing worker sample/);

  restored.connect();
  restored.observeController();
  assert.equal(restored.report(), trace.report());
});

test("a sampled notification can finish after a retry without changing the next handoff", async (t) => {
  let port;
  const controller = { postMessage(_, ports) { [port] = ports; } };
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: { controller },
  });
  const timers = new Set();
  globalThis.window = {
    setTimeout(callback) { timers.add(callback); return callback; },
    clearTimeout(callback) { timers.delete(callback); },
  };
  let changed = Promise.withResolvers();
  const trace = new UpdateHandoffDiagnostics(() => changed.resolve());
  t.after(() => {
    trace.stop();
    port?.close();
    delete navigator.serviceWorker;
    delete globalThis.window;
  });

  const target = { state: "activating" };
  trace.begin(target, "old", "new", "reload");
  const [sample] = timers;
  timers.delete(sample);
  sample();

  const reply = (work, watching) => {
    changed = Promise.withResolvers();
    port.postMessage({ buildId: "old", work, watching });
    return changed.promise;
  };

  await reply("open notification #1 openWindow pending", true);
  assert.match(trace.report(), /outcome not yet observed/);
  assert.equal(timers.size, 0);

  trace.begin(target, "old", "new", "reload");
  assert.equal(timers.size, 0);
  trace.stateChanged(target);
  await reply("open notification #1 finished openWindow ok", false);
  assert.match(trace.report(), /openWindow ok/);
  assert.match(trace.report(), /openWindow pending/);
  assert.match(trace.report(), /target state activating/);
  assert.doesNotMatch(trace.report(), /not yet observed/);

  for (let i = 0; i < 40; i++) trace.begin(target, "old", "new", "reload");
  assert.match(trace.report(), /openWindow pending/);
  assert.match(trace.report(), /openWindow ok/);

  trace.begin({}, "old", "newer", "reload");
  assert.equal(timers.size, 1);
  assert.match(trace.report(), /openWindow ok[\s\S]*handoff old -> newer/);
});
