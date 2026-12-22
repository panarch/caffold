import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./alert.js");
const Alert = registry.element("caffold-settings-alert");
after(() => registry.restore());

test("announces itself as an alert once connected", (t) => {
  // Connecting listens on the window for the icons to arrive.
  globalThis.window = new EventTarget();
  t.after(() => delete globalThis.window);
  const attributes = new Map();
  // Its root and its drawing need a document; the role does not.
  const element = Object.assign(new Alert(), {
    renderRoot: {},
    enableUpdating() {},
    setAttribute: (name, value) => attributes.set(name, `${value}`),
  });

  element.connectedCallback();
  assert.equal(attributes.get("role"), "alert");
});
