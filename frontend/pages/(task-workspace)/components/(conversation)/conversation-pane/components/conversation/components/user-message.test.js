import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../../../../../../../tests/support/custom-element-unit.js";
import { templateHtml } from "../../../../../../../../tests/support/lit-template.js";

const registry = installCustomElementUnitRegistry();
await import("./user-message.js");
const message = registry.element("caffold-user-message").prototype;
const { ActionHints } = await import("#app/action-hints.js");
after(() => registry.restore());

function messageOwner(properties = {}) {
  const owner = Object.create(message, Object.getOwnPropertyDescriptors({
    hidden: false,
    text: "",
    attachments: [],
    deliveryState: "",
    time: "",
    uploadLines: [],
    uploadProgress: null,
    sentByAgent: null,
    threadId: "",
    taskRoot: null,
    imagesActive: true,
    fileLinks: [],
    copyButton: { value: undefined },
    attachmentList: { value: undefined },
    markdown: { value: undefined },
    performUpdate() {},
    ...properties,
  }));
  owner.hints ??= new ActionHints(owner);
  return owner;
}

const reply = {
  type: "task-prompt",
  fromTaskId: "T2",
  requestId: "R2",
  replyTo: "R1",
  header: '```caffold\ntype = "task-prompt"\n```',
};

function header(owner) {
  return templateHtml(owner.render())
    .replace(/\s+/g, " ")
    .match(/<div class="task-user-message-header">(.*?)<\/div>/)[1]
    .replaceAll(" >", ">")
    .replaceAll("> <", "><")
    .trim();
}

function delivery(owner) {
  return templateHtml(owner.render()).match(
    /<span class="task-user-message-delivery">([^<]*)<\/span>/,
  )[1];
}

// The bindings of the first template, this one or one nested in it, whose
// markup opens `tag` before its first binding, by attribute or property name.
function bindings(template, tag) {
  const found = [template];
  while (found.length) {
    const value = found.shift();
    if (!value?._$litType$) {
      continue;
    }
    if (value.strings[0].includes(`<${tag}`)) {
      return Object.fromEntries(
        value.values.flatMap((bound, index) => {
          const name = value.strings[index].match(/([.?@]?[\w-]+)=$/)?.[1];
          return name ? [[name, bound]] : [];
        }),
      );
    }
    found.push(...value.values);
  }
  return null;
}

test("says how far its files have gone and paints each line's share", () => {
  const uploading = {
    text: "Look\n- .caffold/uploads/a/server.log\n- .caffold/uploads/a/shot.png",
    deliveryState: "uploading",
    uploadLines: [
      { path: ".caffold/uploads/a/server.log", done: false },
      { path: ".caffold/uploads/a/shot.png", done: true },
    ],
  };
  const progress = (owner) =>
    [...templateHtml(owner.render()).matchAll(/--upload-progress: ([\d.]+)/g)].map(
      ([, share]) => share,
    );

  const before = messageOwner(uploading);
  assert.equal(delivery(before), "Uploading 0%");
  assert.deepEqual(progress(before), ["0", "0"]);

  const after = messageOwner({
    ...uploading,
    uploadProgress: { percent: 42, lines: [0.75, 0] },
  });
  assert.equal(delivery(after), "Uploading 42%");
  assert.deepEqual(progress(after), ["0.75", "0"]);
  // A file that has gone up keeps its line without a bar.
  assert.equal(
    [...templateHtml(after.render()).matchAll(/task-user-message-upload-bar/g)].length,
    1,
  );
});

test("names each later delivery state and none once the message is sent", () => {
  for (const [deliveryState, label] of [
    ["sending", "Sending..."],
    ["accepted", "Accepted - syncing..."],
    ["outcomeUnknown", "Delivery unconfirmed"],
    ["", ""],
  ]) {
    assert.equal(delivery(messageOwner({ deliveryState })), label, deliveryState);
  }
});

test("draws what an agent sent as Markdown, with an answer's code-block controls", () => {
  const fileLinks = [
    {
      eventId: "reply",
      linkId: 0,
      target: "src/lib.rs:7",
      status: "rejected",
      reason: "not_found",
    },
  ];
  const owner = messageOwner({
    text: "## Plan\n- `cargo test`",
    sentByAgent: reply,
    threadId: "thread-1",
    taskRoot: "src",
    fileLinks,
  });

  const drawn = templateHtml(owner.render());
  assert.match(drawn, /<caffold-markdown[^>]*\scode-block-controls\s/);
  assert.doesNotMatch(drawn, /task-user-message-text/);
  assert.deepEqual(bindings(owner.render(), "caffold-markdown"), {
    "thread-id": "thread-1",
    ".taskRoot": "src",
    ".imagesActive": true,
    ".fileLinks": fileLinks,
    ".markdown": "## Plan\n- `cargo test`",
  });
});

test("keeps a person's prompt as the characters typed", () => {
  const owner = messageOwner({ text: "## Plan\n- `cargo test`", threadId: "thread-1" });

  const drawn = templateHtml(owner.render());
  assert.match(
    drawn,
    /<div class="task-user-message-text" dir="auto">## Plan\n- `cargo test`<\/div>/,
  );
  assert.equal(bindings(owner.render(), "caffold-markdown"), null);
});

test("says an agent sent it, before its Copy and time, with what to press for the rest", () => {
  const sent = header(
    messageOwner({ text: "Done.", sentByAgent: reply, time: "2:09 PM" }),
  );
  assert.match(
    sent,
    /<button type="button" class="task-user-message-sent-by-agent" aria-haspopup="dialog" @click="">Sent by an agent<\/button><caffold-copy-value [^>]*><\/caffold-copy-value><time>2:09 PM<\/time>$/,
  );
  assert.doesNotMatch(
    header(messageOwner({ time: "2:09 PM" })),
    /task-user-message-sent-by-agent/,
    "a person's prompt says nothing about who sent it",
  );
});

test("offers Copy of the text it holds just before its time, and none without text", () => {
  const text = "Look\n- .caffold/uploads/a/server.log";
  for (const sentByAgent of [null, reply]) {
    const owner = messageOwner({ text, sentByAgent, time: "2:09 PM" });
    assert.match(
      header(owner),
      /<caffold-copy-value \?hidden="false" \.value="[^"]*" \.label="message"><\/caffold-copy-value><time>2:09 PM<\/time>$/,
    );
    assert.ok(templateHtml(owner.render()).includes(`.value="${text}"`));
  }
  assert.match(
    header(messageOwner({ time: "2:09 PM" })),
    /<caffold-copy-value \?hidden="true" \.value="" \.label="message">/,
  );
});

test("asks for the details of the message an agent sent", () => {
  const sent = [];
  let stopped = false;
  const owner = messageOwner({
    sentByAgent: reply,
    time: "2:09 PM",
    dispatchEvent: (intent) => sent.push(intent),
  });

  message.requestAgentMessage.call(owner, {
    stopPropagation() {
      stopped = true;
    },
  });

  assert.equal(stopped, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, "caffold:agent-message-intent");
  assert.equal(sent[0].bubbles, true);
  assert.equal(sent[0].composed, true);
  assert.deepEqual(sent[0].detail, {
    type: "agent-message-details",
    sentByAgent: reply,
    time: "2:09 PM",
  });
});

test("offers its Copy under the Copy's scope", () => {
  const target = { id: "message:a:copy-button:copy" };
  const copyButton = {
    actionHintScope(options) {
      this.options = options;
      return { targets: [target], mutationRoots: [this] };
    },
  };
  const owner = messageOwner({ copyButton: { value: copyButton } });
  const conversation = { id: "conversation" };

  const scope = owner.actionHintScope({
    scopeId: "message:a",
    clipRoots: [conversation],
  });
  assert.deepEqual(scope.targets, [target]);
  assert.ok(scope.mutationRoots.includes(copyButton));
  assert.equal(copyButton.options.scopeId, "message:a:copy-button");
  assert.deepEqual(copyButton.options.clipRoots, [owner, conversation]);
});

test("offers a person's prompt's attachment actions under the list's scope", () => {
  const target = { id: "message:a:attachments:preview:1" };
  const attachments = {
    actionHintScope(options) {
      this.options = options;
      return { targets: [target], mutationRoots: [this] };
    },
  };
  const owner = messageOwner({ attachmentList: { value: attachments } });
  const conversation = { id: "conversation" };

  const scope = owner.actionHintScope({
    scopeId: "message:a",
    clipRoots: [conversation],
  });
  assert.deepEqual(scope.targets, [target]);
  assert.ok(scope.mutationRoots.includes(attachments));
  assert.equal(attachments.options.scopeId, "message:a:attachments");
  assert.deepEqual(attachments.options.clipRoots, [owner, conversation]);
});

test("offers the actions of the Markdown an agent's prompt draws under its scope", () => {
  const target = { id: "message:a:markdown:code-block:1:wrap" };
  const markdown = {
    actionHintScope(options) {
      this.options = options;
      return { targets: [target], mutationRoots: [this] };
    },
  };
  const owner = messageOwner({ sentByAgent: reply, markdown: { value: markdown } });
  const conversation = { id: "conversation" };

  const scope = owner.actionHintScope({
    scopeId: "message:a",
    clipRoots: [conversation],
  });
  assert.deepEqual(scope.targets, [target]);
  assert.ok(scope.mutationRoots.includes(markdown));
  assert.equal(markdown.options.scopeId, "message:a:markdown");
  assert.deepEqual(markdown.options.clipRoots, [owner, conversation]);
});

test("hands Scroll to the Markdown an agent's prompt draws, and has none without it", () => {
  const surfaces = { surfaces: [{ id: "code-block" }] };
  const markdown = {
    scrollSurfaceScope(options) {
      this.options = options;
      return surfaces;
    },
  };
  const owner = messageOwner({ sentByAgent: reply, markdown: { value: markdown } });
  const conversation = { id: "conversation" };

  assert.equal(
    owner.scrollSurfaceScope({ scopeId: "message:a", clipRoots: [conversation] }),
    surfaces,
  );
  assert.deepEqual(markdown.options, {
    scopeId: "message:a:markdown",
    clipRoots: [owner, conversation],
  });
  assert.equal(messageOwner().scrollSurfaceScope({ scopeId: "message:a" }), undefined);
});
