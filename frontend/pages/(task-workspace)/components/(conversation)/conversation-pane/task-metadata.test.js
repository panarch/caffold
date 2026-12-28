import assert from "node:assert/strict";
import test from "node:test";
import { TaskMetadataState } from "./task-metadata.js";

test("current detail and streamed settings follow the same Task revision", () => {
  const metadata = new TaskMetadataState();
  const task = { taskId: "a", title: "Original", activeTurn: null };
  const access = { mode: "readWrite" };
  const detail = { task, revision: 3, browserPrepared: false, workspaceAccess: access, model: "first", historyLoading: true };
  assert.equal(metadata.applyState({ taskId: "a", task, revision: 8 }), false);
  assert.equal(metadata.current, null);
  assert.equal(metadata.revisionFor("a"), 0);

  assert.equal(metadata.applyDetail(detail), true);
  assert.equal(metadata.current.task, task);
  assert.equal(metadata.revisionFor("a"), 3);

  const first = metadata.current;
  assert.equal(metadata.applyState({ taskId: "b", task: { taskId: "b" }, revision: 7 }), false);
  assert.equal(metadata.current, first);
  assert.equal(metadata.revisionFor("b"), 0);
  assert.equal(metadata.applyState({ taskId: "a", task: null, revision: 8 }), false);
  assert.equal(metadata.current, first);
  assert.equal(metadata.revisionFor("a"), 3);

  const active = { ...task, title: "Running", activeTurn: { id: "turn" } };
  const state = {
    browserPrepared: true,
    previewCount: 2,
    taskId: "a", revision: 5, task: active, provider: "codex", permissionMode: "alwaysAsk",
    model: "second", reasoningEffort: "high", speed: "fast", context: { usedTokens: 25, windowTokens: 100 },
    commands: [{ name: "compact", description: "Free up context", argumentHint: null }],
  };
  assert.equal(metadata.applyState(state), true);
  assert.deepEqual(metadata.current, {
    browserPrepared: true,
    previewCount: 2,
    task: active, revision: 5, workspaceAccess: access, historyLoading: true, provider: "codex",
    permissionMode: "alwaysAsk", model: "second", reasoningEffort: "high", speed: "fast",
    context: { usedTokens: 25, windowTokens: 100 },
    commands: [{ name: "compact", description: "Free up context", argumentHint: null }],
  });
  assert.equal(metadata.revisionFor("a"), 5);

  const latest = metadata.current;
  assert.equal(metadata.applyDetail(detail), false);
  assert.equal(metadata.current, latest);
  assert.equal(metadata.applyState({ ...state, revision: 4, task }), false);
  assert.equal(metadata.current, latest);

  const equivalent = { ...active, activeTurn: { id: "turn" } };
  const readOnly = { mode: "readOnly", ownerTaskId: "b" };
  assert.equal(metadata.applyState({ ...state, task: equivalent, workspaceAccess: readOnly }), true);
  assert.equal(metadata.current.task, active);
  assert.equal(metadata.current.workspaceAccess, readOnly);
  assert.equal(metadata.applyState({ ...state, workspaceAccess: null }), true);
  assert.equal(metadata.current.workspaceAccess, readOnly);

  assert.equal(metadata.applyDetail({ ...detail, task: equivalent, revision: 6 }), true);
  assert.equal(metadata.current.task, active);
  assert.equal(metadata.current.model, "first");
  assert.equal(metadata.current.workspaceAccess, access);
});

test("an unversioned response can update the detail without lowering its revision", () => {
  const metadata = new TaskMetadataState();
  const task = { taskId: "a", title: "Read" };
  metadata.applyDetail({ task, revision: 2 }, 10);
  assert.equal(metadata.revisionFor("a"), 10);
  assert.equal(metadata.current.revision, 2);

  assert.equal(metadata.applyState({ taskId: "a", task, model: "stream" }), true);
  assert.equal(metadata.current.model, "stream");
  assert.equal(metadata.revisionFor("a"), 10);
  assert.equal(metadata.applyDetail({ task, revision: 0, model: "read" }), true);
  assert.equal(metadata.current.model, "read");
  assert.equal(metadata.revisionFor("a"), 10);
  assert.equal(metadata.applyDetail({ task, revision: 9, model: "stale" }), false);
  assert.equal(metadata.current.model, "read");
});

test("a history page or an older read seeds a missing detail without replacing current settings", () => {
  const metadata = new TaskMetadataState();
  const detail = { task: { taskId: "a", title: "Previous title" }, revision: 20 };
  metadata.seedIfMissing(detail);
  assert.deepEqual(metadata.current, detail);
  assert.equal(metadata.revisionFor("a"), 0);

  const latest = { task: { taskId: "a", title: "Current title" }, revision: 5 };
  assert.equal(metadata.applyDetail(latest), true);
  const current = metadata.current;
  metadata.seedIfMissing(detail);
  assert.equal(metadata.current, current);
  assert.equal(metadata.revisionFor("a"), 5);

  metadata.retainFor("a");
  assert.equal(metadata.current, current);
  metadata.retainFor("b");
  assert.equal(metadata.current, null);
  const taskB = { task: { taskId: "b" }, revision: 2 };
  assert.equal(metadata.applyDetail(taskB), true);
  assert.equal(metadata.revisionFor("b"), 2);

  metadata.retainFor("a");
  assert.equal(metadata.current, null);
  const oldRead = { task: { taskId: "a", title: "Older read" }, revision: 4 };
  assert.equal(metadata.applyDetail(oldRead), false);
  assert.deepEqual(metadata.current, oldRead);
  assert.equal(metadata.revisionFor("a"), 5);

  metadata.clear();
  assert.equal(metadata.current, null);
  assert.equal(metadata.revisionFor("a"), 5);
});

test("a loading reconnect keeps the readable Task while its revision starts again", () => {
  const metadata = new TaskMetadataState();
  metadata.applyDetail({ task: { taskId: "b" }, revision: 15 });
  metadata.retainFor("a");
  const loading = { taskId: "a", task: null, revision: 2 };
  assert.equal(metadata.keepsReadableOnBootstrap("a", loading), false);

  const readable = { task: { taskId: "a", title: "Readable" }, revision: 12 };
  metadata.applyDetail(readable);
  const current = metadata.current;
  assert.equal(metadata.keepsReadableOnBootstrap("a", readable), false);
  assert.equal(metadata.keepsReadableOnBootstrap("b", { taskId: "b", task: null }), false);
  assert.equal(metadata.keepsReadableOnBootstrap("a", loading), true);

  metadata.restartRevision("a", loading.revision);
  assert.equal(metadata.current, current);
  assert.equal(metadata.revisionFor("a"), 2);
  assert.equal(metadata.revisionFor("b"), 15);
  assert.equal(metadata.applyDetail({ ...readable, revision: 1 }), false);
  assert.equal(metadata.applyDetail({ ...readable, revision: 3, model: "restarted" }), true);
  assert.equal(metadata.current.model, "restarted");

  metadata.restartRevision("a");
  assert.equal(metadata.revisionFor("a"), 0);
  assert.equal(metadata.current.model, "restarted");
});
