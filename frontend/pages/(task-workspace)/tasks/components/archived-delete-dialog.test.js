import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  elementStandIn,
  installCustomElementUnitRegistry,
} from "../../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./archived-delete-dialog.js");
const deleteDialog = registry.element("caffold-task-archived-delete-dialog").prototype;
after(() => registry.restore());

test("keeps a reopened retained dialog bound across a stale close event", () => {
  const target = { kind: "task", threadId: "thread/1", title: "Delete archived task" };
  const owner = elementStandIn(deleteDialog, {
    target,
    dialog: { value: { open: true, returnValue: "cancel" } },
    dispatchEvent() {
      throw new Error("A stale close event must not dispatch deletion.");
    },
  });

  owner.handleClose();

  assert.equal(owner.target, target);
});
