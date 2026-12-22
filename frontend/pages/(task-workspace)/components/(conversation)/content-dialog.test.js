import assert from "node:assert/strict";
import test, { after, beforeEach } from "node:test";

import {
  elementStandIn,
  installCustomElementUnitRegistry,
} from "../../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./content-dialog.js");
const ContentDialog = registry.element("caffold-content-dialog");
const previousWindow = globalThis.window;
after(() => {
  registry.restore();
  if (previousWindow === undefined) {
    delete globalThis.window;
  } else {
    globalThis.window = previousWindow;
  }
});

let reducedMotion = false;
let timers = [];
beforeEach(() => {
  reducedMotion = false;
  timers = [];
  globalThis.window = {
    matchMedia: () => ({ matches: reducedMotion }),

    setTimeout(run) {
      timers.push(run);
      return timers.length;
    },

    clearTimeout() {},
    addEventListener() {},
    removeEventListener() {},
  };
});

test("opens once and keeps the first opener until another is given", () => {
  const first = control();
  const second = control();
  const native = nativeDialog();
  const dialog = contentDialog(native);

  dialog.show({ opener: first });
  dialog.show();
  assert.equal(native.shown, 1);
  assert.equal(dialog.opener, first);

  dialog.show({ opener: second });
  assert.equal(dialog.opener, second);
});

test("takes what had the focus as the opener when none is given", () => {
  const focused = control();
  globalThis.document.activeElement = focused;
  const dialog = contentDialog(nativeDialog());

  dialog.show();
  assert.equal(dialog.opener, focused);
  delete globalThis.document.activeElement;
});

test("closes after its leaving motion, once, with what it was given", () => {
  const native = nativeDialog({ open: true });
  const dialog = contentDialog(native);

  dialog.close("done");
  dialog.close("again");
  assert.equal(native.open, true, "the dialog stays while it leaves");
  assert.equal(native.attributes.has("data-leaving"), true);
  assert.equal(timers.length, 1);

  dialog.motionEnded({ target: native });
  assert.equal(native.open, false);
  assert.deepEqual(native.closedWith, ["done"]);
  assert.equal(native.attributes.has("data-leaving"), false);

  timers[0]();
  assert.deepEqual(native.closedWith, ["done"], "the fallback finds nothing left");
});

test("waits for its own motion, not its backdrop's", () => {
  const native = nativeDialog({ open: true });
  const dialog = contentDialog(native);

  dialog.close();
  dialog.motionEnded({ target: native, pseudoElement: "::backdrop" });
  assert.equal(native.open, true);

  dialog.motionEnded({ target: native, pseudoElement: "" });
  assert.equal(native.open, false);
});

test("closes even when the leaving motion never reports its end", () => {
  const native = nativeDialog({ open: true });
  const dialog = contentDialog(native);

  dialog.close();
  timers[0]();
  assert.equal(native.open, false);
});

test("closes at once when motion is reduced", () => {
  reducedMotion = true;
  const native = nativeDialog({ open: true });
  const dialog = contentDialog(native);

  dialog.close("done");
  assert.equal(native.open, false);
  assert.deepEqual(native.closedWith, ["done"]);
  assert.equal(timers.length, 0);
});

test("a request to close, from Escape or a press outside, leaves through the same motion", () => {
  const native = nativeDialog({ open: true });
  const dialog = contentDialog(native);
  let prevented = false;

  dialog.cancel({ preventDefault: () => (prevented = true) });
  assert.equal(prevented, true);
  assert.equal(native.open, true);
  assert.equal(native.attributes.has("data-leaving"), true);

  dialog.motionEnded({ target: native });
  assert.equal(native.open, false);
});

test("gives the focus back as it closes, and only says so when the close event arrives", () => {
  const opener = control();
  const native = nativeDialog({ open: true });
  const dialog = contentDialog(native, { opener });

  dialog.close();
  dialog.motionEnded({ target: native });
  assert.equal(opener.focused, 1);
  assert.equal(dialog.opener, null);
  assert.deepEqual(dialog.events, []);

  dialog.closed();
  assert.equal(opener.focused, 1, "the close event leaves the focus where it moved since");
  assert.deepEqual(dialog.events, ["close"]);
});

test("gives the focus back at once when motion is reduced", () => {
  reducedMotion = true;
  const opener = control();
  const dialog = contentDialog(nativeDialog({ open: true }), { opener });

  dialog.close();
  assert.equal(opener.focused, 1);
});

test("ignores a close that arrives after it opened again", () => {
  const dialog = contentDialog(nativeDialog({ open: true }));

  dialog.closed();
  assert.deepEqual(dialog.events, []);
});

test("leaves the focus where it is when the close is not the person's", () => {
  const opener = control();
  const native = nativeDialog({ open: true });
  const dialog = contentDialog(native, { opener });

  dialog.close(undefined, { focusOpener: false });
  dialog.motionEnded({ target: native });
  dialog.closed();
  assert.equal(opener.focused, 0);
  assert.deepEqual(dialog.events, ["close"]);
});

// A focusable control that counts the times it took the focus.
function control() {
  return Object.assign(new globalThis.HTMLElement(), {
    isConnected: true,
    focused: 0,
    focus() {
      this.focused += 1;
    },
  });
}

// A native dialog that records how it was opened and closed.
function nativeDialog({ open = false } = {}) {
  return {
    open,
    shown: 0,
    closedWith: [],
    attributes: new Set(),

    showModal() {
      this.shown += 1;
      this.open = true;
    },

    close(value) {
      this.closedWith.push(value);
      this.open = false;
    },

    setAttribute(name) {
      this.attributes.add(name);
    },

    removeAttribute(name) {
      this.attributes.delete(name);
    },
  };
}

function contentDialog(native, values = {}) {
  const events = [];
  return elementStandIn(ContentDialog.prototype, {
    isConnected: true,
    opener: null,
    leaving: null,
    dialog: { value: native },
    events,

    performUpdate() {},

    dispatchEvent(event) {
      events.push(event.type);
    },

    ...values,
  });
}
