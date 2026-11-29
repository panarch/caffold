import assert from "node:assert/strict";
import test from "node:test";
import { TaskConversations } from "./conversation.js";

test("a local prompt and its later withdrawal belong to the Task that sent it", () => {
  const conversations = new TaskConversations();
  const pending = { id: "local", threadId: "a", type: "user_message", payload: { optimistic: true } };
  conversations.setEvents("a", [pending]);
  assert.deepEqual(conversations.events("a"), [pending]);
  assert.deepEqual(conversations.events("b"), []);

  const reply = { id: "reply", threadId: "b", type: "assistant_message", payload: { text: "B" } };
  const visible = conversations.applySnapshot({ task: { threadId: "b" }, events: [reply], eventRevision: 1 });
  assert.deepEqual(visible, [reply]);

  conversations.setEvents("a", []);
  assert.deepEqual(conversations.events("a"), []);
  assert.strictEqual(conversations.events("b"), visible);
  assert.deepEqual(visible, [reply]);
});

test("equivalent snapshots keep the list and resolved file links given to the view", () => {
  const conversations = new TaskConversations();
  const event = {
    id: "note", threadId: "a", type: "assistant_message", position: { anchorMs: 1, index: 0 },
    payload: { phase: "final", text: "See file" },
  };
  const link = { eventId: "note", target: "README.md", taskRelativePath: "README.md" };
  const detail = {
    threadId: "a", eventRevision: 1, eventsRange: { from: null, to: null },
    events: [event], fileLinks: [link, { ...link, eventId: "other" }],
  };
  const first = conversations.applySnapshot(detail);
  assert.deepEqual(first, [{ ...event, fileLinks: [link] }]);

  const equivalent = { ...event, payload: { text: "See file", phase: "final" } };
  const repeated = conversations.applySnapshot({ ...detail, eventRevision: 2, events: [equivalent] });
  assert.strictEqual(repeated, first);
  assert.strictEqual(conversations.events("a"), first);

  const revisedLink = { ...link, taskRelativePath: "docs/README.md" };
  const accepted = conversations.applyEvent({
    threadId: "a", eventRevision: 3, event, fileLinks: [revisedLink],
  });
  assert.deepEqual(accepted, { ...event, fileLinks: [revisedLink] });
  assert.deepEqual(conversations.events("a")[0].fileLinks, [revisedLink]);
  assert.deepEqual(first[0].fileLinks, [link]);
});

test("a reconnect lets just its Task accept a lower publication revision", () => {
  const conversations = new TaskConversations();
  const first = { id: "reply", threadId: "a", type: "assistant_message", payload: { text: "A" } };
  conversations.applyEvent({ threadId: "a", event: first, eventRevision: 10 });
  const second = { ...first, threadId: "b", payload: { text: "B" } };
  conversations.applyEvent({ threadId: "b", event: second, eventRevision: 12 });
  const beforeA = conversations.events("a");
  const beforeB = conversations.events("b");

  conversations.resetRevision("a");
  assert.strictEqual(conversations.events("a"), beforeA);
  const restarted = { ...first, payload: { text: "Restarted A" } };
  assert.deepEqual(conversations.applyEvent({ threadId: "a", event: restarted, eventRevision: 1 }), restarted);
  assert.equal(conversations.events("a")[0].payload.text, "Restarted A");

  assert.equal(conversations.applyEvent({ threadId: "b", event: second, eventRevision: 1 }), null);
  assert.strictEqual(conversations.events("b"), beforeB);
  assert.equal(conversations.applyEvent({ threadId: "b", event: first, eventRevision: 20 }), null);
  assert.strictEqual(conversations.events("b"), beforeB);
});
