import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../../../../../../../tests/support/custom-element-unit.js";
import { templateHtml } from "../../../../../../../../tests/support/lit-template.js";

const registry = installCustomElementUnitRegistry();
await import("./row.js");
const { ActionHints } = await import("#app/action-hints.js");
const Row = registry.element("caffold-active-task-row");
after(() => registry.restore());

const taskOperations = {
  key: "ready",
  phase: "ready",
  blocked: false,
  title: "",
  message: "",
};

function listedTask(overrides = {}) {
  return {
    taskId: "thread-a",
    title: "Alpha",
    threadStatus: { type: "idle" },
    unseen: false,
    lastCompletedMs: Date.UTC(2026, 0, 1),
    recencyMs: null,
    updatedMs: Date.UTC(2026, 0, 1),
    worktree: false,
    ...overrides,
  };
}

function snapshot(overrides = {}) {
  return {
    task: listedTask(),
    selectedTaskId: "",
    taskOperations,
    reorderMode: false,
    reorderable: true,
    pending: false,
    ...overrides,
  };
}

test("draws one thing beside the title: recovery, the agent's status, an unseen finish, or the time", () => {
  const draw = (overrides) => html(rowHost({ snapshot: snapshot(overrides) }));

  const idle = draw();
  assert.match(idle, /^<button type="button" class="task-row" data-active-task-row-action="open-task" data-task-id="thread-a" data-task-status="idle"/);
  assert.match(idle, /<time class="task-row-meta task-row-time" dir="ltr" datetime="2026-01-01T00:00:00.000Z"/);

  const running = draw({
    task: listedTask({ threadStatus: { type: "active", activeFlags: [] } }),
  });
  assert.match(running, /aria-busy="true"/);
  assert.match(running, /<caffold-conversation-status-chip class="task-row-meta" \.task="" staggered><\/caffold-conversation-status-chip>/);

  const unseen = draw({ task: listedTask({ unseen: true }) });
  assert.match(unseen, /class="task-row-meta task-unseen-complete"[^>]*style="--task-unseen-attention-delay: -\d+ms"/);
  assert.doesNotMatch(
    draw({ task: listedTask({ unseen: true }), selectedTaskId: "thread-a" }),
    /task-unseen-complete/,
    "the open Task has been seen",
  );

  for (const state of [
    { threadStatus: { type: "active", activeFlags: [] } },
    { threadStatus: { type: "active", activeFlags: ["waitingOnApproval"] } },
    { threadStatus: { type: "active", activeFlags: ["waitingOnUserInput"] } },
    { threadStatus: { type: "systemError" } },
    { threadStatus: { type: "idle" }, backgroundWork: true },
  ]) {
    const working = draw({ task: listedTask({ ...state, unseen: true }) });
    assert.match(
      working,
      /<caffold-conversation-status-chip class="task-row-meta"/,
      `${JSON.stringify(state)} comes before an unseen finish`,
    );
    assert.doesNotMatch(working, /task-unseen-complete/);
  }

  const recovery = draw({
    task: listedTask({
      recovery: { reason: "codexArchived", actions: ["restoreToActive"] },
    }),
  });
  assert.match(recovery, /data-active-task-row-action="open-task-recovery"/);
  assert.match(recovery, /data-task-recovery-reason="codexArchived"/);
  assert.match(recovery, /title="Alpha — Archived in Codex"/);
  assert.match(recovery, /<span class="task-row-recovery-status" title="Archived in Codex">/);

  const busyRecovery = draw({
    task: listedTask({
      threadStatus: { type: "active", activeFlags: [] },
      unseen: true,
      recovery: { reason: "codexArchived", actions: ["restoreToActive"] },
    }),
  });
  assert.match(busyRecovery, /<span class="task-row-recovery-status" title="Archived in Codex">/);
  assert.doesNotMatch(busyRecovery, /caffold-conversation-status-chip|task-unseen-complete/);
});

test("draws the title beside a handle while Tasks reorder", () => {
  const reordering = html(rowHost({ snapshot: snapshot({ reorderMode: true }) }));
  assert.match(reordering, /^<div class="task-row task-row-reorder-mode"/);
  assert.match(reordering, /<button type="button" class="task-reorder-handle" aria-label="Reorder Alpha. Use Up and Down arrow keys to move."/);

  const recovery = html(
    rowHost({ snapshot: snapshot({ reorderMode: true, reorderable: false }) }),
  );
  assert.match(recovery, /^<button type="button" class="task-row"/);
});

function rowHost(properties) {
  const row = Object.create(Row.prototype, Object.getOwnPropertyDescriptors({
    isConnected: true,
    ...properties,
  }));
  row.hints = new ActionHints(row);
  return row;
}

function html(row) {
  return templateHtml(row.render())
    .replace(/\s+/g, " ")
    .replaceAll(" >", ">")
    .trim();
}
