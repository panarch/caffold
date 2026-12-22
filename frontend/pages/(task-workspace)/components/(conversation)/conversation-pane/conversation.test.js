import assert from "node:assert/strict";
import test from "node:test";
import { TaskConversations } from "./conversation.js";

test("a local prompt and its later withdrawal belong to the Task that sent it", () => {
  const conversations = new TaskConversations(() => null);
  const pending = { id: "local", taskId: "a", type: "user_message", payload: { optimistic: true } };
  conversations.setEvents("a", [pending]);
  assert.deepEqual(conversations.events("a"), [pending]);
  assert.deepEqual(conversations.events("b"), []);

  const reply = { id: "reply", taskId: "b", type: "assistant_message", payload: { text: "B" } };
  const visible = conversations.applySnapshot({ task: { taskId: "b" }, events: [reply], eventRevision: 1 });
  assert.deepEqual(visible, [reply]);

  conversations.setEvents("a", []);
  assert.deepEqual(conversations.events("a"), []);
  assert.strictEqual(conversations.events("b"), visible);
  assert.deepEqual(visible, [reply]);
});

test("equivalent snapshots keep the list and resolved file links given to the view", () => {
  const conversations = new TaskConversations((id, link) => `/${id}/${link.taskRelativePath}`);
  const event = {
    id: "note", taskId: "a", type: "assistant_message", position: { anchorMs: 1, index: 0 },
    payload: { phase: "final", text: "See file" },
  };
  const link = { eventId: "note", target: "README.md", taskRelativePath: "README.md" };
  const detail = {
    taskId: "a", eventRevision: 1, eventsRange: { from: null, to: null },
    events: [event], fileLinks: [link, { ...link, eventId: "other" }],
  };

  const first = conversations.applySnapshot(detail);
  const firstLink = { target: "README.md", href: "/a/README.md" };
  assert.deepEqual(first, [{ ...event, fileLinks: [firstLink] }]);

  const equivalent = { ...event, payload: { text: "See file", phase: "final" } };
  const repeated = conversations.applySnapshot({ ...detail, eventRevision: 2, events: [equivalent] });
  assert.strictEqual(repeated, first);
  assert.strictEqual(conversations.events("a"), first);

  const revisedLink = { ...link, taskRelativePath: "docs/README.md" };
  const accepted = conversations.applyEvent({
    taskId: "a", eventRevision: 3, event, fileLinks: [revisedLink],
  });
  const nextLink = { target: "README.md", href: "/a/docs/README.md" };
  assert.deepEqual(accepted, { ...event, fileLinks: [nextLink] });
  assert.deepEqual(conversations.events("a")[0].fileLinks, [nextLink]);
  assert.deepEqual(first[0].fileLinks, [firstLink]);
});

test("a reconnect lets just its Task accept a lower publication revision", () => {
  const conversations = new TaskConversations(() => null);
  const first = { id: "reply", taskId: "a", type: "assistant_message", payload: { text: "A" } };
  conversations.applyEvent({ taskId: "a", event: first, eventRevision: 10 });
  const second = { ...first, taskId: "b", payload: { text: "B" } };
  conversations.applyEvent({ taskId: "b", event: second, eventRevision: 12 });
  const beforeA = conversations.events("a");
  const beforeB = conversations.events("b");

  conversations.resetRevision("a");
  assert.strictEqual(conversations.events("a"), beforeA);
  const restarted = { ...first, payload: { text: "Restarted A" } };
  assert.deepEqual(conversations.applyEvent({ taskId: "a", event: restarted, eventRevision: 1 }), restarted);
  assert.equal(conversations.events("a")[0].payload.text, "Restarted A");

  assert.equal(conversations.applyEvent({ taskId: "b", event: second, eventRevision: 1 }), null);
  assert.strictEqual(conversations.events("b"), beforeB);
  assert.equal(conversations.applyEvent({ taskId: "b", event: first, eventRevision: 20 }), null);
  assert.strictEqual(conversations.events("b"), beforeB);
});
