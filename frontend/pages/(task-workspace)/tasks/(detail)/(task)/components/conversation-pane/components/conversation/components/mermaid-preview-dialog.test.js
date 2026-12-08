import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../../../../../../../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./mermaid-preview-dialog.js");
const PreviewDialog = registry.element("caffold-task-mermaid-preview-dialog");
after(() => registry.restore());

test("hands each requested source to its retained diagram and shows it", () => {
  const diagram = { source: "", active: false };
  const content = contentStandIn();
  const opener = { isConnected: true, focus() {} };
  const owner = dialogHost({
    content: { value: content },
    diagram: { value: diagram },
  });

  owner.openMermaid({ source: "flowchart LR\n  A --> B", opener });
  assert.deepEqual(diagram, { source: "flowchart LR\n  A --> B", active: true });

  owner.openMermaid({ source: "pie\n  \"A\" : 1" });
  assert.equal(diagram.source, "pie\n  \"A\" : 1");
  assert.deepEqual(content.shown, [{ opener }, { opener: undefined }]);
});

test("hands the dialog its diagram's links and scrolling", () => {
  const diagramPulls = {};
  const diagram = {
    actionHintScope(pull) {
      diagramPulls.actions = pull;
      return { targets: [{ id: "diagram-link" }] };
    },
    scrollSurfaceScope(pull) {
      diagramPulls.scroll = pull;
      return { surfaces: [{ id: "diagram" }] };
    },
  };
  const owner = dialogHost({
    content: { value: contentStandIn() },
    diagram: { value: diagram },
  });
  const [shown] = owner.keyboardNavigationContexts();
  const root = {};
  const pull = {
    scopeId: "task-mermaid-preview:thread%2F1",
    clipRoots: [root],
    contextRoot: root,
  };

  assert.deepEqual(
    shown.actionHints(pull).targets.map(({ id }) => id),
    ["diagram-link"],
  );
  assert.deepEqual(diagramPulls.actions, {
    ...pull,
    scopeId: "task-mermaid-preview:thread%2F1:diagram",
  });
  assert.deepEqual(
    shown.scroll(pull).surfaces.map(({ id }) => id),
    ["diagram"],
  );
  assert.deepEqual(diagramPulls.scroll, {
    ...pull,
    scopeId: "task-mermaid-preview:thread%2F1:diagram",
    label: "Mermaid preview",
  });
});

test("stops its diagram when the dialog closes", () => {
  const diagram = { source: "flowchart LR\n  A --> B", active: true };
  const owner = dialogHost({ diagram: { value: diagram } });

  owner.handleClose();
  assert.equal(diagram.active, false);
});

test("dismisses the preview without returning focus to the old opener", () => {
  const content = contentStandIn();
  const owner = dialogHost({ content: { value: content } });

  owner.dismiss();
  assert.deepEqual(content.closed, [[undefined, { focusOpener: false }]]);
});

// The content dialog, recording what it is asked to do.
function contentStandIn() {
  return {
    shown: [],
    closed: [],
    show(options) {
      this.shown.push(options);
    },
    close(...args) {
      this.closed.push(args);
    },
    keyboardNavigationContexts(shown) {
      return [shown];
    },
  };
}

// A dialog whose content dialog and diagram are the given stand-ins.
function dialogHost(properties) {
  return Object.create(PreviewDialog.prototype, {
    ...Object.getOwnPropertyDescriptors({
      isConnected: true,
      threadId: "thread/1",
      content: { value: undefined },
      diagram: { value: undefined },
    }),
    ...Object.getOwnPropertyDescriptors(properties),
  });
}
