import assert from "node:assert/strict";
import test, { after } from "node:test";

import { installCustomElementUnitRegistry } from "../../../../../../../../../../tests/support/custom-element-unit.js";
import { templateHtml } from "../../../../../../../../../../tests/support/lit-template.js";

const registry = installCustomElementUnitRegistry();
await import("./agent-message-dialog.js");
const AgentMessageDialog = registry.element("caffold-task-agent-message-dialog");
const { ActionHints } = await import("#app/action-hints.js");
const { ScrollSurfaces } = await import("#app/scroll-scope.js");
after(() => registry.restore());

const header = '```caffold\ntype = "task-prompt"\nfromTaskId = "T2"\nrequestId = "R2"\n```';
const request = {
  type: "task-prompt",
  fromTaskId: "T2",
  requestId: "R2",
  header,
};
const reply = { ...request, replyTo: "R1" };
const continuation = {
  type: "worktree-continuation",
  instruction: "Caffold moved this Task into its managed worktree.",
  header: '```caffold\ntype = "worktree-continuation"\n```',
};

test("names who sent a request, which request it is, and when it came", () => {
  const drawn = html(
    dialogHost({ agentMessage: { sentByAgent: request, time: "2:09 PM" } }),
  );

  assert.match(
    drawn,
    /\.heading="Message from an agent" \.subheading="Task request" \.closeLabel="Close message from an agent"/,
  );
  // Until Caffold answers, the Task ID stands in for the Task.
  assert.match(drawn, /<dt>Sending Task<\/dt><dd><code dir="ltr">T2<\/code><\/dd>/);
  assert.match(drawn, /<dt>Request ID<\/dt><dd><code dir="ltr">R2<\/code><\/dd>/);
  assert.doesNotMatch(drawn, /Replies to request ID/);
  assert.match(drawn, /<dt>Received<\/dt><dd><time>2:09 PM<\/time><\/dd>/);
  // The block the agent read is plain text, with nothing named for it.
  assert.match(
    drawn,
    /<h3 id="task-agent-message-header-title">Header the agent received<\/h3><caffold-task-code-block \.text="```caffold type = "task-prompt" fromTaskId = "T2" requestId = "R2" ```" \.complete="true"><\/caffold-task-code-block>/,
  );
});

test("calls a message naming the request it answers a reply", () => {
  const drawn = html(dialogHost({ agentMessage: { sentByAgent: reply, time: "" } }));

  assert.match(drawn, /\.subheading="Task reply"/);
  assert.match(drawn, /<dt>Replies to request ID<\/dt><dd><code dir="ltr">R1<\/code><\/dd>/);
  assert.doesNotMatch(drawn, /<dt>Received<\/dt>/, "no time, no row");
});

test("gives a worktree continuation's instruction instead of a sender", () => {
  const drawn = html(
    dialogHost({ agentMessage: { sentByAgent: continuation, time: "2:15 PM" } }),
  );

  assert.match(drawn, /\.subheading="Worktree continuation"/);
  assert.match(
    drawn,
    /<dt>Instruction<\/dt><dd dir="auto">Caffold moved this Task into its managed worktree\.<\/dd>/,
  );
  assert.doesNotMatch(drawn, /Sending Task|Request ID/);
  assert.match(drawn, /<dt>Received<\/dt><dd><time>2:15 PM<\/time><\/dd>/);
});

test("links a sender still open, and says what became of one that is not", () => {
  const shown = (sender) =>
    html(
      dialogHost({
        agentMessage: { sentByAgent: request, time: "" },
        sender,
      }),
    ).match(/<dt>Sending Task<\/dt><dd>(.*?)<\/dd>/)[1];

  assert.equal(
    shown({ threadId: "T2", state: "active", displayName: "Release check" }),
    '<a href="/tasks/T2">Release check</a>',
  );
  assert.equal(
    shown({ threadId: "T2", state: "archived", displayName: "Release check" }),
    "Release check (archived)",
  );
  assert.equal(shown({ threadId: "T2", state: "deleted" }), "a deleted task");
  assert.equal(
    shown({ threadId: "T9", state: "active", displayName: "Another Task" }),
    '<code dir="ltr">T2</code>',
    "an answer about another Task is not this sender",
  );
});

test("keeps the sender of the message opened last when answers arrive out of order", async () => {
  const previousFetch = globalThis.fetch;
  const previousWindow = globalThis.window;
  globalThis.window = { location: { origin: "http://localhost" } };
  const answers = new Map();
  globalThis.fetch = (url) =>
    new Promise((resolve) => {
      answers.set(new URL(url).pathname, (reference) =>
        resolve(
          new Response(JSON.stringify(reference), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        ),
      );
    });
  try {
    const host = dialogHost({ openings: 0, content: { value: { show() {} } } });
    host.openAgentMessage({ sentByAgent: request, time: "" });
    const later = { ...request, fromTaskId: "T3" };
    host.openAgentMessage({ sentByAgent: later, time: "" });
    assert.deepEqual([...answers.keys()], [
      "/api/tasks/T2/reference",
      "/api/tasks/T3/reference",
    ]);

    answers.get("/api/tasks/T3/reference")({
      threadId: "T3",
      state: "active",
      displayName: "Opened last",
    });
    answers.get("/api/tasks/T2/reference")({
      threadId: "T2",
      state: "active",
      displayName: "Opened first",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.equal(host.sender?.displayName, "Opened last");
    assert.equal(host.agentMessage.sentByAgent, later);
    assert.equal(host.openings, 2);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test("asks for no sender when the message came from Caffold moving the Task", () => {
  const previousFetch = globalThis.fetch;
  let asked = 0;
  globalThis.fetch = () => {
    asked += 1;
    return new Promise(() => {});
  };
  try {
    const host = dialogHost({ content: { value: { show() {} } } });
    host.openAgentMessage({ sentByAgent: continuation, time: "" });
    assert.equal(asked, 0);
    assert.equal(host.sender, null);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

function dialogHost(properties) {
  const host = Object.create(AgentMessageDialog.prototype, {
    ...Object.getOwnPropertyDescriptors({
      isConnected: true,
      threadId: "thread-1",
      agentMessage: null,
      sender: null,
      openings: 1,
      senderLookup: new AbortController(),
      content: { value: undefined },
      body: { value: undefined },
      headerBlock: { value: undefined },
      performUpdate() {},
    }),
    ...Object.getOwnPropertyDescriptors(properties),
  });
  host.hints = new ActionHints(host);
  host.surfaces = new ScrollSurfaces(host);
  return host;
}

// Whitespace inside tags and between them goes; a directive's attribute
// leaves nothing behind.
function html(dialog) {
  return templateHtml(dialog.render())
    .replace(/<[^>]*>/g, (tag) => tag.replace(/\s+/g, " ").replace(" >", ">"))
    .replace(/>\s+</g, "><")
    .replace(/\s+/g, " ")
    .replace(/> </g, "><")
    .replaceAll("&quot;", '"')
    .trim();
}
