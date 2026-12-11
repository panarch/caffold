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
