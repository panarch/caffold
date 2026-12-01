import assert from "node:assert/strict";
import test, { after } from "node:test";

import { installCustomElementUnitRegistry } from "../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./server-mark.js");
const ServerMark = registry.element("caffold-server-mark");
after(() => registry.restore());

// The head of the page names the icon the server shows.
function serveIcon(icon) {
  document.querySelector = (selector) =>
    selector === 'meta[name="caffold-server-icon"]'
      ? { getAttribute: () => icon }
      : null;
}

test("draws the meerkat of the icon the page names", () => {
  serveIcon("teal");
  assert.deepEqual(new ServerMark().render().values, ["/icons/teal/caffold.png"]);
});

test("is decoration that assistive technology passes over", () => {
  serveIcon("default");
  // Connected, it listens for the server's icon changing.
  globalThis.window = new EventTarget();
  try {
    const attributes = new Map();
    // Its root and its drawing need a document; the attribute does not.
    const mark = Object.assign(new ServerMark(), {
      renderRoot: {},
      enableUpdating() {},
      setAttribute: (name, value) => attributes.set(name, `${value}`),
    });
    mark.connectedCallback();
    assert.equal(attributes.get("aria-hidden"), "true");
  } finally {
    delete globalThis.window;
  }
});
