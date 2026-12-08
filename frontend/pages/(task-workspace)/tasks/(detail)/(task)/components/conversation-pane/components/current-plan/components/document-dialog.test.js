import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../../../../../../../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./document-dialog.js");
const DocumentDialog = registry.element("caffold-current-plan-document-dialog");
after(() => registry.restore());

test("hands the dialog its Retry with its preview's links and scrolling", () => {
  const previewPulls = {};
  const preview = {
    actionHintScope(pull) {
      previewPulls.actions = pull;
      return { targets: [{ id: "document-link" }] };
    },
    scrollSurfaceScope(pull) {
      previewPulls.scroll = pull;
      return { surfaces: [{ id: "preview" }] };
    },
  };
  const owner = dialogHost({
    current: { path: "task/PLAN.md", label: "Plan" },
    hints: { scope: () => ({ targets: [{ id: "retry" }] }) },
    content: { value: contentStandIn() },
    preview: { value: preview },
  });
  const [shown] = owner.keyboardNavigationContexts();
  const root = {};
  const pull = {
    scopeId: "current-plan-document:task/PLAN.md",
    clipRoots: [root],
    contextRoot: root,
  };

  assert.deepEqual(
    shown.actionHints(pull).targets.map(({ id }) => id),
    ["retry", "document-link"],
  );
  assert.deepEqual(previewPulls.actions, {
    ...pull,
    scopeId: "current-plan-document:task/PLAN.md:preview",
    actions: { link: "link.open" },
  });
  assert.deepEqual(
    shown.scroll(pull).surfaces.map(({ id }) => id),
    ["preview"],
  );
  assert.deepEqual(previewPulls.scroll, {
    ...pull,
    scopeId: "current-plan-document:task/PLAN.md:preview",
    label: "Plan document",
  });
});

test("drops its read and its images once the dialog has closed", () => {
  let aborted = false;
  let imagesReleased = false;
  const owner = dialogHost({
    requestId: 4,
    requestController: {
      abort() {
        aborted = true;
      },
    },
    current: { path: "task/PLAN.md" },
    preview: {
      value: {
        releaseImages() {
          imagesReleased = true;
        },
      },
    },
  });

  owner.handleClose();

  assert.equal(aborted, true);
  assert.equal(imagesReleased, true);
  assert.equal(owner.requestId, 5);
  assert.equal(owner.requestController, null);
  assert.equal(owner.current, null);
});

test("closes without taking the focus back when it is deactivated, keeping the document while it leaves", () => {
  const content = contentStandIn({ open: true });
  const current = { path: "task/PLAN.md" };
  const owner = dialogHost({
    requestId: 4,
    requestController: null,
    current,
    content: { value: content },
  });

  owner.deactivate();

  assert.deepEqual(content.closed, [["deactivate", { focusOpener: false }]]);
  assert.equal(owner.current, current);
  assert.equal(owner.requestId, 4);
});

test("lets go of the document at once when it is deactivated while closed", () => {
  const content = contentStandIn();
  const owner = dialogHost({
    requestId: 4,
    requestController: null,
    current: { path: "task/PLAN.md" },
    content: { value: content },
  });

  owner.deactivate();

  assert.deepEqual(content.closed, []);
  assert.equal(owner.current, null);
  assert.equal(owner.requestId, 5);
});

// The content dialog, recording what it is asked to do.
function contentStandIn({ open = false } = {}) {
  return {
    open,
    closed: [],
    close(...args) {
      this.closed.push(args);
    },
    keyboardNavigationContexts(shown) {
      return [shown];
    },
  };
}

// A document dialog whose content dialog and preview are the given stand-ins.
function dialogHost(properties) {
  return Object.create(DocumentDialog.prototype, {
    ...Object.getOwnPropertyDescriptors({
      isConnected: true,
      content: { value: undefined },
      preview: { value: undefined },
    }),
    ...Object.getOwnPropertyDescriptors(properties),
  });
}
