import assert from "node:assert/strict";
import test from "node:test";
import { transitionNavigation } from "./machine.js";

const ready = { node: "ready" };
const route = { kind: "tasks" };
const write = {
  type: "request",
  entries: [{ action: "replace", route, beneath: null }],
  available: 0,
};
const rewind = {
  type: "request",
  entries: [{ action: "traverse", route, steps: 3 }],
  available: 2,
  index: 4,
  depth: 3,
};

test("accepts browser arrivals and settles an unchanged route while ready", () => {
  assert.deepEqual(
    transitionNavigation(ready, { type: "arrival", traversal: true }),
    {
      state: ready,
      effect: { type: "restore" },
    },
  );
  assert.deepEqual(
    transitionNavigation(ready, { type: "request", entries: [], available: 0 }),
    {
      state: ready,
      effect: { type: "settled" },
    },
  );
  assert.equal(
    transitionNavigation(ready, { type: "written" }).effect.type,
    "ignore",
  );
});

test("a chain ignores its own arrivals and competing requests until the last write", () => {
  const started = transitionNavigation(ready, write);
  assert.deepEqual(started, {
    state: { node: "writing" },
    effect: { type: "write", entries: write.entries },
  });
  assert.equal(
    transitionNavigation(started.state, { type: "arrival", traversal: false })
      .effect.type,
    "ignore",
  );
  assert.equal(
    transitionNavigation(started.state, rewind).effect.type,
    "ignore",
  );

  assert.deepEqual(transitionNavigation(started.state, { type: "written" }), {
    state: ready,
    effect: { type: "settled" },
  });
});

test("a write failure releases the writer", () => {
  const started = transitionNavigation(ready, write);
  assert.deepEqual(transitionNavigation(started.state, { type: "failed" }), {
    state: ready,
    effect: { type: "settled" },
  });
});

test("at the first retained entry a rewind writes the root in place", () => {
  assert.deepEqual(transitionNavigation(ready, { ...rewind, available: 0 }), {
    state: { node: "writing" },
    effect: {
      type: "write",
      entries: [{ route, action: "replace", beneath: null }],
    },
  });
});

test("waits for the reached entry before resuming the rest of a rewind", () => {
  const started = transitionNavigation(ready, rewind);
  assert.equal(started.state.node, "traversing");
  assert.deepEqual(started.effect, { type: "go", distance: 2 });
  assert.equal(
    transitionNavigation(started.state, write).effect.type,
    "ignore",
  );
  assert.equal(
    transitionNavigation(started.state, { type: "written" }).effect.type,
    "ignore",
  );

  const reached = transitionNavigation(started.state, {
    type: "arrival",
    traversal: true,
    index: 2,
    depth: 1,
  });
  assert.deepEqual(reached, {
    state: ready,
    effect: { type: "restore", rewind: { route, then: [] } },
  });
});

test("an unrelated browser arrival supersedes the pending destination", () => {
  const started = transitionNavigation(ready, rewind);
  const newer = transitionNavigation(started.state, {
    type: "arrival",
    traversal: false,
  });
  assert.equal(newer.state.node, "ready");
  assert.equal(newer.effect.rewind, undefined);

  const otherEntry = transitionNavigation(started.state, {
    type: "arrival",
    traversal: true,
    index: 1,
    depth: 0,
  });
  assert.equal(otherEntry.state.node, "ready");
  assert.equal(otherEntry.effect.rewind, undefined);
});

test("a failed browser traversal accepts new requests", () => {
  const started = transitionNavigation(ready, rewind);
  const failed = transitionNavigation(started.state, { type: "failed" });
  assert.equal(failed.state.node, "ready");
  assert.equal(transitionNavigation(failed.state, write).effect.type, "write");
});
