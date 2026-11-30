import assert from "node:assert/strict";
import test, { after } from "node:test";
import { installCustomElementUnitRegistry } from "../../../../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./permission-picker.js");
const PermissionPicker = registry.element("caffold-task-permission-picker");
after(() => registry.restore());

test("cancelling a dangerous mode keeps the menu open and restores focus to the retained option", (t) => {
  const frames = [];
  const confirmations = [];
  const previousWindow = globalThis.window;
  const previousElement = globalThis.Element;
  globalThis.Element = HTMLElement;
  globalThis.window = {
    confirm(message) {
      confirmations.push(message);
      return false;
    },
    requestAnimationFrame(callback) {
      frames.push(callback);
    },
  };
  t.after(() => {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousElement === undefined) delete globalThis.Element;
    else globalThis.Element = previousElement;
  });

  const focus = [];
  const control = Object.assign(new HTMLElement(), {
    dataset: { turnOptionsAction: "select-permission", permissionMode: "fullAccess" },
    closest() { return this; },
    focus(options) { focus.push(options); },
  });
  const menu = Object.assign(new HTMLElement(), {
    matches: (selector) => selector === ":popover-open",
    contains: (option) => option === control,
    hidePopover: () => assert.fail("cancel closed the menu"),
  });
  const picker = Object.assign(new PermissionPicker(), {
    isConnected: true,
    menu: { value: menu },
    performUpdate() {},
    dispatchEvent: () => assert.fail("cancel selected a different mode"),
  });
  const selected = {
    mode: "approveForMe", label: "Approve for me", allowed: true, dangerous: false,
  };
  picker.setSnapshot({
    hasModel: true,
    selected,
    list: {
      error: "",
      options: [
        selected,
        { mode: "fullAccess", label: "Full access", allowed: true, dangerous: true },
      ],
    },
    showLoading: false, locked: false, lockedReason: "", fixed: false, placement: "below",
  });

  picker.handleClick({ target: control });
  assert.equal(confirmations.length, 1);
  assert.equal(frames.length, 1);
  frames.shift()();
  assert.deepEqual(focus, []);
  assert.equal(frames.length, 1);
  frames.shift()();
  assert.deepEqual(focus, [{ preventScroll: true }]);
});
