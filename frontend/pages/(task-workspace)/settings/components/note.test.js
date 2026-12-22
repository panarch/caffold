import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./note.js");
const Note = registry.element("caffold-settings-note");
after(() => registry.restore());

test("announces itself as a note once connected", (t) => {
  // Connecting listens on the window for the icons to arrive.
  globalThis.window = new EventTarget();
  t.after(() => delete globalThis.window);
  const attributes = new Map();
  // Its root and its drawing need a document; the role does not.
  const element = Object.assign(new Note(), {
    renderRoot: {},
    enableUpdating() {},
    setAttribute: (name, value) => attributes.set(name, `${value}`),
  });

  element.connectedCallback();
  assert.equal(attributes.get("role"), "note");
});
