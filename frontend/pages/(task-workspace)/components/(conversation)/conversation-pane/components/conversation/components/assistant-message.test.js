import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../../../../../../../tests/support/custom-element-unit.js";
import { templateHtml } from "../../../../../../../../tests/support/lit-template.js";
import { formatDate } from "#app/pages/(task-workspace)/task-format.js";

const registry = installCustomElementUnitRegistry();
await import("./assistant-message.js");
const message = registry.element("caffold-assistant-message").prototype;
after(() => registry.restore());

function messageOwner({ copyButton, markdown, suggestedPrompts } = {}) {
  return Object.assign(Object.create(message), {
    performUpdate() {},
    copyButton: { value: copyButton },
    markdown: { value: markdown },
    suggestedPrompts: { value: suggestedPrompts },
  });
}

function childScope(target) {
  return {
    actionHintScope(options) {
      this.options = options;
      return { targets: [target], mutationRoots: [this] };
    },
  };
}

function presentationOf(properties) {
  return Object.create(message, Object.getOwnPropertyDescriptors({
    phase: null,
    turnCompletedMs: null,
    ...properties,
  })).presentation;
}

test("merges only the Copy, Markdown, and suggested prompt children it mounts", () => {
  const copyTarget = { id: "message:a:copy-button:copy" };
  const markdownTarget = { id: "message:a:markdown:link:1" };
  const promptTarget = { id: "message:a:suggested-prompts:prompt:1" };
  const copyButton = childScope(copyTarget);
  const markdown = childScope(markdownTarget);
  const suggestedPrompts = childScope(promptTarget);
  const owner = messageOwner({ copyButton, markdown, suggestedPrompts });
  const conversation = { id: "conversation" };

  const scope = owner.actionHintScope({
    scopeId: "message:a",
    clipRoots: [conversation],
  });
  assert.deepEqual(scope.targets, [copyTarget, markdownTarget, promptTarget]);
  assert.deepEqual(scope.mutationRoots, [copyButton, markdown, suggestedPrompts]);
  assert.equal(copyButton.options.scopeId, "message:a:copy-button");
  assert.equal(markdown.options.scopeId, "message:a:markdown");
  assert.equal(
    suggestedPrompts.options.scopeId,
    "message:a:suggested-prompts",
  );
  for (const child of [copyButton, markdown, suggestedPrompts]) {
    assert.deepEqual(child.options.clipRoots, [owner, conversation]);
  }
});

test("publishes nothing before its children are mounted", () => {
  const scope = messageOwner().actionHintScope({ scopeId: "message:a" });
  assert.deepEqual(scope.targets, []);
  assert.deepEqual(scope.mutationRoots, []);
});

test("delegates Scroll only to its Markdown child", () => {
  const surfaces = { surfaces: [{ id: "markdown-table" }] };
  const child = {
    scrollSurfaceScope(options) {
      this.options = options;
      return surfaces;
    },
  };
  const owner = messageOwner({ markdown: child });
  const conversation = { id: "conversation" };

  assert.equal(
    owner.scrollSurfaceScope({
      scopeId: "message:a",
      clipRoots: [conversation],
    }),
    surfaces,
  );
  assert.deepEqual(child.options, {
    scopeId: "message:a:markdown",
    clipRoots: [owner, conversation],
  });
});

test("shows the turn's time only on an answer the provider did not time", () => {
  const answer = {
    id: "message-1",
    type: "assistant_message",
    payload: { text: "Done." },
    observedMs: null,
  };

  assert.equal(
    presentationOf({ event: answer, turnCompletedMs: 1_800_000_000_000 }).time,
    formatDate(1_800_000_000_000),
  );
  assert.equal(
    presentationOf({
      event: { ...answer, observedMs: 1_700_000_000_000 },
      turnCompletedMs: 1_800_000_000_000,
    }).time,
    formatDate(1_700_000_000_000),
    "an item that has its own time keeps it",
  );
  assert.equal(
    presentationOf({ event: answer }).time,
    "",
    "a turn without a completion time of its own leaves the slot empty",
  );
});

test("hands its suggested prompts on and Copy only the text", () => {
  const suggested = [{ label: "Next", prompt: "Do the next thing." }];
  const presentation = presentationOf({
    event: {
      id: "message-1",
      type: "assistant_message",
      payload: { text: "Done.", suggestedPrompts: suggested },
    },
  });

  assert.deepEqual(presentation.suggestedPrompts, suggested);
  assert.equal(presentation.text, "Done.", "Copy takes the text alone");
});

test("hands Copy its text as the message, and hides it without text", () => {
  const drawn = (text) =>
    templateHtml(
      Object.create(message, Object.getOwnPropertyDescriptors({
        event: { id: "message-1", type: "assistant_message", payload: { text } },
        phase: null,
        turnCompletedMs: null,
        taskRoot: null,
        imagesActive: true,
        controlsDisabled: false,
        copyButton: { value: undefined },
        markdown: { value: undefined },
        suggestedPrompts: { value: undefined },
      })).render(),
    );

  assert.match(
    drawn("## Done\n\n- `planner.rs`"),
    /<caffold-copy-value\s+\?hidden="false"\s+\.value="## Done\n\n- `planner.rs`"\s+\.label="message"\s*>/,
  );
  assert.match(drawn(" \n"), /<caffold-copy-value\s+\?hidden="true"/);
});
