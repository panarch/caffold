import assert from "node:assert/strict";
import test from "node:test";
import { pendingApprovals } from "#app/pages/(task-workspace)/task-events.js";
import { ConversationProjection } from "./projection.js";

const item = (id, time, text = id) => ({
  id, taskId: "t", type: "assistant_message",
  position: { anchorMs: time, index: 0 }, payload: { itemId: id, text },
});

const snapshot = (events, eventRevision, eventsRange) => ({ events, eventRevision, eventsRange });
const from = (time) => ({ from: { anchorMs: time, index: 0 }, to: null });

test("publication order is scoped to a snapshot's extent and a delta's identity", () => {
  const model = new ConversationProjection();
  let events = model.snapshot([], snapshot([item("one", 1)], 10, from(1)));
  events = model.snapshot(events, snapshot([item("three", 3)], 30, from(3)));
  events = model.delta(events, item("two", 2), 20);
  assert.deepEqual(events.map(({ id }) => id), ["one", "two", "three"]);

  assert.equal(model.delta(events, item("three", 3, "stale"), 29), null);
  assert.equal(model.delta(events, item("two", 2), 20), null);
});

test("late recovery adds missing records while retaining newer identities and completion", () => {
  const model = new ConversationProjection();
  let events = model.delta([], item("three", 3, "complete"), 31);
  events = model.snapshot(events, snapshot([item("one", 1), item("two", 2)], 30, from(1)));
  assert.deepEqual(events.map(({ payload }) => payload.text), ["one", "two", "complete"]);
});

test("a deletion extent rejects even an unseen stale delta and stale snapshot", () => {
  const model = new ConversationProjection();
  let events = model.snapshot([], snapshot([], 20, from(1)));
  assert.equal(model.delta(events, item("deleted", 2), 19), null);
  events = model.snapshot(events, snapshot([item("deleted", 2)], 19, from(1)));
  assert.deepEqual(events, []);
  assert.equal(model.delta(events, item("new", 2), 21).length, 1);
});

test("repeated boundaries outside membership preserve their retained content and position", () => {
  const model = new ConversationProjection();
  let events = model.snapshot([], snapshot([item("prompt", 1)], 10, from(1)));
  events = model.snapshot(events, snapshot([item("prompt", 4, "repeat"), item("answer", 5)], 20, from(3)));
  assert.equal(events[0].payload.text, "prompt");
  assert.equal(events[0].position.anchorMs, 1);
});

test("a reconnect updates thread status and diff by identity while preserving earlier rows", () => {
  const model = new ConversationProjection();
  const updates = (status) => ["thread_status_changed", "diff_updated"].map((type) => ({
    id: type, type, scope: "identity", taskId: "t", position: { anchorMs: 2, index: 0 }, summary: status,
  }));
  let events = model.snapshot([], snapshot([...updates("running"), item("recent", 5)], 1, from(5)));
  events = model.snapshot(events, snapshot([item("one", 1), item("three", 3)], 2, {
    from: from(1).from, to: from(3).from,
  }));
  assert.equal(events.length, 5);

  model.reset();
  events = model.snapshot(events, snapshot([...updates("idle"), item("new", 6)], 3, from(6)));
  assert.deepEqual(events.map((event) => event.summary ?? event.id),
    ["one", "idle", "idle", "three", "recent", "new"]);
  assert.equal(model.delta(events, updates("stale")[0], 2), null);
});

for (const delivery of ["snapshot", "delta"]) {
  test(`an older page cannot reopen an approval closed by ${delivery}`, () => {
    const model = new ConversationProjection();
    const request = {
      ...item("request", 1), type: "approval_requested", scope: "identity",
      payload: { approvalId: "question" },
    };
    const answer = {
      ...request, id: "answer", type: "approval_resolved", position: from(3).from,
    };

    const initial = delivery === "snapshot" ? [request, answer] : [];
    let events = model.snapshot([], snapshot([...initial, item("current", 6)], 1, from(6)));
    if (delivery === "delta") {
      events = model.delta(events, request, 2);
      assert.deepEqual(pendingApprovals(events), [request]);
      events = model.delta(events, answer, 3);
    }
    assert.deepEqual(pendingApprovals(events), []);

    events = model.snapshot(events, snapshot([item("older", 2), item("last", 4)], 4, {
      from: from(2).from, to: from(4).from,
    }));
    assert.deepEqual(pendingApprovals(events), []);
    assert.deepEqual(events.map(({ id }) => id), ["request", "older", "answer", "last", "current"]);
  });
}

test("a turn-linked approval keeps its placement and accepts fresh fields after pagination", () => {
  const model = new ConversationProjection();
  const request = {
    ...item("request", 7), type: "approval_requested", scope: "identity",
    payload: { turnId: "turn", approvalId: "question", title: "one" },
  };

  let events = model.snapshot([], snapshot([item("current", 6), request], 1, from(6)));
  events = model.snapshot(events, snapshot([item("older", 2)], 2, {
    from: from(2).from, to: from(2).from,
  }));

  const update = { ...request, payload: { ...request.payload, title: "two" } };
  events = model.snapshot(events, snapshot([update, item("next", 8)], 3, from(8)));
  assert.deepEqual(pendingApprovals(events).map(({ payload }) => payload.title), ["two"]);
  assert.equal(model.delta(events, request, 2), null);
});

test("unscoped snapshots own exact identities only, and optimistic overlays survive deletion", () => {
  const model = new ConversationProjection();
  const optimistic = { ...item("local", 2), payload: { text: "pending", optimistic: true } };
  let events = model.snapshot([optimistic], snapshot([item("one", 1)], 10));
  events = model.snapshot(events, snapshot([item("one", 1, "new")], 11));
  assert.deepEqual(events.map(({ payload }) => payload.text), ["new", "pending"]);
  events = model.snapshot(events, snapshot([], 12, { from: null, to: null }));
  assert.deepEqual(events, [optimistic]);
});

test("invalid revisions are rejected and a new baseline may restart revision numbering", () => {
  const model = new ConversationProjection();
  for (const revision of [undefined, null, -1, 1.5, "12"]) {
    assert.equal(model.snapshot([], snapshot([], revision)), null);
    assert.equal(model.delta([], item("one", 1), revision), null);
  }

  let events = model.delta([], item("one", 1), 100);
  model.reset();
  events = model.snapshot(events, snapshot([item("one", 1, "restart")], 1, from(1)));
  assert.equal(events[0].payload.text, "restart");
});

test("display reconstruction removes old identities outside the latest page and fences stale history", () => {
  const model = new ConversationProjection();
  let events = model.snapshot([], { ...snapshot([item("old", 1)], 10, from(1)), eventEpoch: "old" });
  events = model.delta(events, item("new-live", 4), 25);
  events = model.snapshot(events, { ...snapshot([item("native", 3)], 24, from(3)), eventEpoch: "new", eventResetRevision: 20 });
  assert.deepEqual(events.map(({id}) => id), ["native", "new-live"]);

  assert.equal(model.delta(events, item("old", 1), 19), null);
  assert.equal(model.delta(events, { ...item("stale", 1), type: "diff_updated", scope: "identity" }, 19), null);
  assert.equal(model.snapshot(events, { ...snapshot([item("old", 1)], 19, from(1)), eventEpoch: "old" }), null);
});

test("ordinary reconnect keeps older pages while a new backend replaces display identities", () => {
  const model = new ConversationProjection();
  let events = model.snapshot([], { ...snapshot([item("old-page", 1), item("live", 3)], 10, from(1)), eventEpoch: "backend-one" });
  model.reset();
  events = model.snapshot(events, { ...snapshot([item("live", 3)], 11, from(3)), eventEpoch: "backend-one" });
  assert.deepEqual(events.map(({id}) => id), ["old-page", "live"]);

  model.reset();
  events = model.snapshot(events, { ...snapshot([item("native", 3)], 1, from(3)), eventEpoch: "backend-two" });
  assert.deepEqual(events.map(({id}) => id), ["native"]);
});

test("one edit in a fresh page and one delta share the same unchanged records", () => {
  const model = new ConversationProjection();
  const page = Array.from({ length: 100 }, (_, i) => item(String(i), i));
  const before = model.snapshot([], snapshot(page, 3, from(0)));
  const update = structuredClone(page);
  update[97].payload.text = "changed";
  const after = model.snapshot(before, snapshot(update, 5, from(0)));
  assert.deepEqual(after.filter((event, i) => event !== before[i]), [update[97]]);
  assert.equal(model.delta(after, item("1", 1, "stale"), 4), null);
  const next = model.delta(after, item("97", 10, "again"), 6);
  assert.equal(next[97].payload.text, "again");
  assert.equal(next[97].position.anchorMs, 97);
  assert.equal(next[98], after[98]);
  assert.equal(after[97].payload.text, "changed");
  assert.equal(model.delta(next, item("97", 97, "again"), 7), next);
  assert.equal(model.delta(next, item("97", 97, "stale"), 6), null);
});

test("a local overlay and a page reorder invalidate stream indices", () => {
  const model = new ConversationProjection();
  let events = model.delta([], item("a", 3), 1);
  events = model.delta(events, item("b", 4), 2);
  events = model.delta(events, item("c", 2), 3);
  events = model.delta([item("local", 1), ...events], item("a", 3, "updated"), 4);
  assert.deepEqual(events.map(e => e.payload.text), ["local", "c", "updated", "b"]);
  events = model.snapshot(events, snapshot([item("b", 2), item("a", 5)], 5, from(2)));
  events = model.delta(events, item("a", 5, "moved"), 6);
  assert.deepEqual(events.map(e => e.payload.text), ["local", "b", "moved"]);
});
