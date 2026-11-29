import assert from "node:assert/strict";
import test from "node:test";
import { TurnInterrupt } from "./turn-interrupt.js";

test("only the open working Task can start Stop and only its request can finish it", () => {
  const stop = new TurnInterrupt();
  const task = { threadId: "a", threadStatus: { type: "active" }, activeTurn: { id: "one" } };
  assert.equal(stop.start("", task), null);
  assert.equal(stop.start("a", null), null);
  assert.equal(stop.start("b", task), null);
  assert.equal(stop.start("a", { ...task, threadStatus: { type: "idle" } }), null);
  const request = stop.start("a", task);
  assert.equal(request.threadId, "a");
  assert.equal(stop.loading, true);
  assert.equal(stop.start("a", task), null);
  stop.observe(null);
  stop.observe({ threadId: "b", threadStatus: { type: "idle" } });
  stop.observe({ threadId: "a", threadStatus: { type: "notLoaded" } });
  stop.observe(task);
  assert.equal(stop.loading, true);
  assert.equal(stop.finish(request), "current");
  assert.equal(stop.loading, false);
  assert.equal(stop.finish(request, new Error("Late")), null);
  assert.equal(stop.error, undefined);
});

test("working without a turn ID keeps Stop pending and a failure available for retry", () => {
  const stop = new TurnInterrupt();
  const work = { threadId: "a", threadStatus: { type: "active" }, activeTurn: null };
  const first = stop.start("a", work);
  stop.observe(work);
  assert.equal(stop.loading, true);
  assert.equal(stop.start("a", work), null);
  const error = new Error("Agent is busy");
  assert.equal(stop.finish(first, error), "current");
  stop.observe(work);
  assert.equal(stop.loading, false);
  assert.equal(stop.error, error);

  const retry = stop.start("a", work);
  assert.equal(stop.error, undefined);
  assert.equal(stop.loading, true);
  stop.finish(retry, error);
  stop.observe({ ...work, threadStatus: { type: "idle" } });
  assert.equal(stop.error, undefined);
});

test("an ended turn can still return prompts while the next turn's Stop is pending", () => {
  const stop = new TurnInterrupt();
  const task = { threadId: "a", threadStatus: { type: "active" }, activeTurn: { id: "one" } };
  const first = stop.start("a", task);
  const nextTurn = { ...task, activeTurn: { id: "two" } };
  stop.observe(nextTurn);
  assert.equal(stop.loading, false);
  const next = stop.start("a", nextTurn);
  assert.equal(stop.finish(first), "superseded");
  assert.equal(stop.finish(first), null);
  assert.equal(stop.loading, true);
  assert.equal(stop.finish(next), "current");
  assert.equal(stop.loading, false);
});

test("a failure after the work ended can report Task absence without reviving an inline error", () => {
  const stop = new TurnInterrupt();
  const task = { threadId: "a", threadStatus: { type: "active" }, activeTurn: { id: "one" } };
  const request = stop.start("a", task);
  stop.observe({ ...task, threadStatus: { type: "idle" }, activeTurn: null });
  assert.equal(stop.loading, false);
  const absent = Object.assign(new Error("Task archived"), { code: "task_archived" });
  assert.equal(stop.finish(request, absent), "current");
  assert.equal(stop.error, undefined);
  assert.equal(stop.finish(request, absent), null);
});

test("leaving after the turn ends retires the late reply even before another Stop", () => {
  const stop = new TurnInterrupt();
  const task = { threadId: "a", threadStatus: { type: "active" }, activeTurn: { id: "one" } };
  const request = stop.start("a", task);
  stop.observe({ ...task, threadStatus: { type: "systemError" }, activeTurn: null });
  assert.equal(stop.loading, false);
  stop.leave();
  assert.equal(stop.finish(request), null);
});

test("leaving retires all replies, even when the same Task opens again", () => {
  const stop = new TurnInterrupt();
  const task = { threadId: "a", threadStatus: { type: "active" }, activeTurn: { id: "one" } };
  const first = stop.start("a", task);
  const nextTurn = { ...task, activeTurn: { id: "two" } };
  stop.observe(nextTurn);
  const second = stop.start("a", nextTurn);
  stop.leave();
  assert.equal(stop.loading, false);
  const reopened = stop.start("a", nextTurn);
  assert.equal(stop.finish(first), null);
  assert.equal(stop.finish(second, new Error("Previous visit")), null);
  assert.equal(stop.loading, true);
  const failure = new Error("Cannot stop this work");
  assert.equal(stop.finish(reopened, failure), "current");
  assert.equal(stop.error, failure);
  stop.leave();
  assert.equal(stop.error, undefined);
});
