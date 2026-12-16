import assert from "node:assert/strict";
import test from "node:test";

import { applyDisplayLocale } from "#app/localization.js";
import { activeTurnDuration, activeTurnPresentation } from "./active-turn.js";

test("work Caffold has no surface for says what it is while it runs", () => {
  const task = activeTask();
  const running = otherWork("Working with a subagent", "inProgress");
  const finished = otherWork("Working with a subagent", "completed");

  assert.equal(
    activeTurnPresentation([running], task).state,
    "Working with a subagent…",
  );
  assert.equal(activeTurnPresentation([finished], task).state, "Thinking");
});

test("a context compaction is what the turn reports only while it runs", (t) => {
  const task = activeTask();
  const running = event("context_compaction", "inProgress");

  assert.equal(activeTurnPresentation([running], task).state, "Compacting context…");
  for (const status of ["completed", "failed"]) {
    assert.equal(
      activeTurnPresentation([event("context_compaction", status)], task).state,
      "Thinking",
    );
  }

  applyDisplayLocale("ko");
  t.after(() => applyDisplayLocale("en"));
  assert.equal(activeTurnPresentation([running], task).state, "컨텍스트 압축 중…");
});

test("a wait is what the turn reports, with the time asked, only while it runs", (t) => {
  const task = activeTask();
  const running = event("wait", "inProgress", { requestedMs: 30_000 });
  const finished = event("wait", "completed", { requestedMs: 30_000, waitedMs: 30_004 });

  assert.equal(activeTurnPresentation([running], task).state, "Waiting for 30s…");
  assert.equal(activeTurnPresentation([finished], task).state, "Thinking");

  applyDisplayLocale("ko");
  t.after(() => applyDisplayLocale("en"));
  assert.equal(activeTurnPresentation([running], task).state, "30초 대기 중…");
});

test("preserves active-turn label precedence and work labels", () => {
  const cases = [
    [event("plan", "inProgress"), "Updating plan"],
    [event("command_execution", "inProgress"), "Running command"],
    [event("file_change", "inProgress"), "Editing files"],
    [event("reasoning", "inProgress"), "Thinking"],
    [toolCall("mcp__caffold__read_note", "inProgress"), "mcp__caffold__read_note…"],
    [otherWork("Web search", "inProgress"), "Web search…"],
  ];

  for (const [activeEvent, expected] of cases) {
    assert.equal(
      activeTurnPresentation([activeEvent], activeTask()).state,
      expected,
    );
  }

  // What the agent is waiting for outranks what it was last doing.
  assert.equal(
    activeTurnPresentation(
      [event("command_execution", "inProgress")],
      activeTask(["waitingOnApproval"]),
    ).state,
    "Waiting for approval",
  );
});

test("the newest running item is what the turn reports", () => {
  const events = [
    event("command_execution", "completed"),
    event("file_change", "inProgress"),
  ];

  assert.equal(
    activeTurnPresentation(events, activeTask()).state,
    "Editing files",
  );
});

test("uses the canonical turn start for duration presentation", () => {
  assert.deepEqual(activeTurnPresentation([], activeTask()), {
    startedMs: 1_000,
    state: "Thinking",
  });
  assert.equal(activeTurnDuration(1_000, 3_000), "Working for 2s");
  assert.equal(activeTurnDuration(null, 3_500), "Working");
});

function activeTask(activeFlags = []) {
  return {
    threadStatus: { type: "active", activeFlags },
    activeTurn: { id: "turn-1", startedAtMs: 1_000 },
  };
}

function toolCall(name, status) {
  return event("tool_call", status, { name });
}

function otherWork(name, status) {
  return event("other_work", status, { name });
}

function event(type, status, payload = {}) {
  return {
    type,
    payload: { ...payload, status },
  };
}
