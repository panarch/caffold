import assert from "node:assert/strict";
import test, { after } from "node:test";
import { installCustomElementUnitRegistry } from "../../../../../../../../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./force-archive-dialog.js");
const Dialog = registry.element("caffold-task-force-archive-dialog");
after(() => registry.restore());

function fixture() {
  const dialog = {
    open: false, returnValue: "", opener: null, closedWith: [],
    show({ opener }) { this.open = true; this.returnValue = ""; this.opener = opener; },
    close(value, { focusOpener = true } = {}) {
      this.closedWith.push({ value, focusOpener });
      this.open = false;
      if (value !== undefined) this.returnValue = value;
    },
  };
  const owner = Object.create(Dialog.prototype, Object.getOwnPropertyDescriptors({
    target: null, dialog: { value: dialog }, events: [],
    dispatchEvent(event) { this.events.push(event.detail); },
  }));
  return { owner, dialog };
}

const target = { threadId: "task", worktreeId: "owned", title: "Task", path: "/managed/owned" };

test("Cancel and Escape never confirm; only an explicit confirmation emits the captured identity once", () => {
  for (const result of ["", "cancel", "confirm"]) {
    const { owner, dialog } = fixture();
    const supplied = { ...target };
    owner.openTask(supplied);
    supplied.worktreeId = "different";
    dialog.close(result);
    owner.handleClose();
    owner.handleClose();
    assert.deepEqual(owner.events, result === "confirm" ? [{ threadId: "task", worktreeId: "owned" }] : []);
  }
});

test("leaving the Task invalidates a queued close and does not give the focus back", () => {
  const { owner, dialog } = fixture();
  owner.openTask(target);
  dialog.returnValue = "confirm";
  owner.reset();
  owner.handleClose();
  assert.deepEqual(owner.events, []);
  assert.deepEqual(dialog.closedWith, [{ value: undefined, focusOpener: false }]);
});

test("an open confirmation keeps its Task and the opener that gets the focus back", () => {
  const { owner, dialog } = fixture();
  const opener = {};
  owner.openTask(target, opener);
  owner.openTask({ ...target, threadId: "next" }, {});
  assert.equal(owner.target.threadId, "task");
  assert.equal(dialog.opener, opener);
});
