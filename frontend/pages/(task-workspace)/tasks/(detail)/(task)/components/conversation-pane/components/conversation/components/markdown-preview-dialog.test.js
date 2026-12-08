import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../../../../../../../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./markdown-preview-dialog.js");
const PreviewDialog = registry.element("caffold-task-markdown-preview-dialog");
after(() => registry.restore());

test("renders each requested Markdown from the top of the retained preview", () => {
  const rendered = [];
  const preview = {
    setMarkdown: (markdown, options) => rendered.push([markdown, options]),
  };
  const content = contentStandIn();
  const opener = { isConnected: true, focus() {} };
  const owner = dialogHost({
    content: { value: content },
    preview: { value: preview },
  });

  owner.openMarkdown({ markdown: "# One", opener });
  owner.openMarkdown({ markdown: "# Two" });

  assert.deepEqual(rendered, [
    ["# One", { scroll: { top: 0, left: 0 } }],
    ["# Two", { scroll: { top: 0, left: 0 } }],
  ]);
  assert.deepEqual(content.shown, [{ opener }, { opener: undefined }]);
});

test("hands the dialog its preview's links and scrolling", () => {
  const previewPulls = {};
  const preview = {
    actionHintScope(pull) {
      previewPulls.actions = pull;
      return { targets: [{ id: "preview-link" }] };
    },
    scrollSurfaceScope(pull) {
      previewPulls.scroll = pull;
      return { surfaces: [{ id: "preview" }] };
    },
  };
  const owner = dialogHost({
    content: { value: contentStandIn() },
    preview: { value: preview },
  });
  const [shown] = owner.keyboardNavigationContexts();
  const root = {};
  const pull = {
    scopeId: "task-markdown-preview:thread%2F1",
    clipRoots: [root],
    contextRoot: root,
  };

  assert.deepEqual(
    shown.actionHints(pull).targets.map(({ id }) => id),
    ["preview-link"],
  );
  assert.deepEqual(previewPulls.actions, {
    ...pull,
    scopeId: "task-markdown-preview:thread%2F1:preview",
    actions: { link: "link.open" },
  });
  assert.deepEqual(
    shown.scroll(pull).surfaces.map(({ id }) => id),
    ["preview"],
  );
  assert.deepEqual(previewPulls.scroll, {
    ...pull,
    scopeId: "task-markdown-preview:thread%2F1:preview",
    label: "Markdown preview",
  });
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

// A dialog whose content dialog and preview are the given stand-ins.
function dialogHost(properties) {
  return Object.create(PreviewDialog.prototype, {
    ...Object.getOwnPropertyDescriptors({
      isConnected: true,
      threadId: "thread/1",
      content: { value: undefined },
      preview: { value: undefined },
    }),
    ...Object.getOwnPropertyDescriptors(properties),
  });
}
