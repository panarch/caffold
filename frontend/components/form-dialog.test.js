import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  elementStandIn,
  installCustomElementUnitRegistry,
} from "../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./form-dialog.js");
const FormDialog = registry.element("caffold-form-dialog");

// A button the actions slot holds, for the clicks the dialog reads.
class Button extends globalThis.HTMLElement {}
const previousButton = globalThis.HTMLButtonElement;
globalThis.HTMLButtonElement = Button;
after(() => {
  registry.restore();
  if (previousButton === undefined) {
    delete globalThis.HTMLButtonElement;
  } else {
    globalThis.HTMLButtonElement = previousButton;
  }
});

test("opens once, clears its last answer, and keeps the first opener until another is given", () => {
  const first = control();
  const second = control();
  const native = nativeDialog();
  native.returnValue = "restart";
  const dialog = formDialog(native);

  dialog.show({ opener: first });
  dialog.show();
  assert.equal(native.shown, 1);
  assert.equal(native.returnValue, "");
  assert.equal(dialog.opener, first);

  dialog.show({ opener: second });
  assert.equal(dialog.opener, second);
});

test("focuses itself as it opens, not again while open", () => {
  const native = nativeDialog();
  const dialog = formDialog(native);

  dialog.show();
  dialog.show();
  assert.equal(native.focused, 1);
});

test("focuses the field marked autofocus instead of itself", () => {
  const field = control();
  const native = nativeDialog();
  const dialog = formDialog(native, {
    querySelector: (selector) => (selector === "[autofocus]" ? field : null),
  });

  dialog.show();
  assert.equal(field.focused, 1);
  assert.equal(native.focused, 0);
});

test("takes what had the focus as the opener when none is given", () => {
  const focused = control();
  globalThis.document.activeElement = focused;
  const dialog = formDialog(nativeDialog());

  dialog.show();
  assert.equal(dialog.opener, focused);
  delete globalThis.document.activeElement;
});

test("closes with its value and gives the focus back", () => {
  const opener = control();
  const native = nativeDialog({ open: true });
  const dialog = formDialog(native, { opener });

  dialog.close("restart");
  assert.equal(native.open, false);
  assert.deepEqual(native.closedWith, ["restart"]);
  assert.equal(opener.focused, 1);
  assert.equal(dialog.opener, null);
});

test("leaves the focus where it is when the close is not the person's", () => {
  const opener = control();
  const native = nativeDialog({ open: true });
  const dialog = formDialog(native, { opener });

  dialog.close(undefined, { focusOpener: false });
  assert.equal(native.open, false);
  assert.equal(opener.focused, 0);
});

test("Escape leaves a field for the dialog, unless the owner's field uses it", () => {
  const native = nativeDialog({ open: true });
  const dialog = formDialog(native, {
    keyboard: { contexts: (capabilities) => capabilities },
  });

  assert.equal(dialog.keyboardNavigationContexts().editing.escapeTarget({}), native);

  const editing = { escapeTarget: () => null };
  assert.equal(dialog.keyboardNavigationContexts({ editing }).editing, editing);
});

test("a request to close asks its owner, who can keep it open", () => {
  const native = nativeDialog({ open: true });
  let keep = true;
  const dialog = formDialog(native, {
    dispatchEvent(event) {
      this.events.push(event.type);
      if (keep && event.type === "cancel") event.preventDefault();
      return !event.defaultPrevented;
    },
  });
  let nativePrevented = 0;
  const request = { preventDefault: () => (nativePrevented += 1) };

  dialog.cancel(request);
  assert.equal(native.open, true);
  assert.deepEqual(dialog.events, ["cancel"]);

  keep = false;
  dialog.cancel(request);
  assert.equal(native.open, false);
  assert.deepEqual(native.closedWith, [undefined]);
  assert.equal(nativePrevented, 2, "the browser never closes it on its own");
});

test("a button with a value ends it with that value; others leave it open", () => {
  const native = nativeDialog({ open: true });
  const dialog = formDialog(native);
  const press = (button, { defaultPrevented = false } = {}) =>
    dialog.chooseAction({ composedPath: () => [button], defaultPrevented });

  press(button({ value: null }));
  press(button({ value: "restart", disabled: true }));
  press(button({ value: "restart" }), { defaultPrevented: true });
  assert.equal(native.open, true);

  press(button({ value: "restart" }));
  assert.equal(native.open, false);
  assert.deepEqual(native.closedWith, ["restart"]);
});

test("says it closed once, and not for a close that arrives after it opened again", () => {
  const dialog = formDialog(nativeDialog({ open: true }));
  dialog.closed();
  assert.deepEqual(dialog.events, []);

  dialog.dialog.value.open = false;
  dialog.closed();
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

function button({ value, disabled = false }) {
  return Object.assign(new Button(), {
    value: value ?? "",
    disabled,
    hasAttribute: (name) => name === "value" && value !== null,
  });
}

// A native dialog that records how it was opened and closed.
function nativeDialog({ open = false } = {}) {
  return {
    open,
    shown: 0,
    focused: 0,
    returnValue: "",
    closedWith: [],

    showModal() {
      this.shown += 1;
      this.open = true;
    },

    focus() {
      this.focused += 1;
    },

    close(value) {
      this.closedWith.push(value);
      this.open = false;
    },
  };
}

function formDialog(native, values = {}) {
  const events = [];
  return elementStandIn(FormDialog.prototype, {
    isConnected: true,
    opener: null,
    dialog: { value: native },
    events,
    performUpdate() {},
    querySelector: () => null,
    dispatchEvent(event) {
      events.push(event.type);
      return !event.defaultPrevented;
    },
    ...values,
  });
}
