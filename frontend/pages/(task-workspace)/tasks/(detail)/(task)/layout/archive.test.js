import assert from "node:assert/strict";
import test from "node:test";
import { TaskArchive } from "./archive.js";

test("ordinary archive waits for its own response and accepts success once", () => {
  const archive = new TaskArchive();
  assert.deepEqual(archive.snapshot, { loading: false, error: null, forceOffered: false });
  assert.equal(archive.start(""), null);
  assert.equal(archive.start("task-a", { threadId: "task-a", worktreeId: "unoffered" }), null);
  const request = archive.start("task-a");
  assert.deepEqual(request, { threadId: "task-a", expectedWorktreeId: null });
  assert.deepEqual(archive.snapshot, { loading: true, error: null, forceOffered: false });
  assert.equal(archive.start("task-a"), null);
  assert.equal(archive.succeed(request), true);
  assert.deepEqual(archive.snapshot, { loading: false, error: null, forceOffered: false });
  assert.equal(archive.succeed(request), false);
});

test("an offer accepts only its captured Task and worktree and keeps the diagnosis during force archive", () => {
  const archive = new TaskArchive();
  const ordinary = archive.start("task-a");
  const dirty = Object.assign(new Error("Uncommitted changes"), {
    allowedActions: ["deleteTask", "forceArchive"], worktreeId: "tree-1", worktreePath: "/managed/tree-1",
  });
  assert.equal(archive.refuse(ordinary, dirty), "inline");
  assert.deepEqual(archive.snapshot, { loading: false, error: dirty, forceOffered: true });
  assert.equal(archive.targetFor("task-b"), null);
  const target = archive.targetFor("task-a");
  assert.deepEqual(target, { threadId: "task-a", worktreeId: "tree-1", path: "/managed/tree-1" });
  assert.equal(archive.start("task-b", target), null);
  assert.equal(archive.start("task-a", { threadId: "task-b", worktreeId: "tree-1" }), null);
  assert.equal(archive.start("task-a", { threadId: "task-a", worktreeId: "tree-2" }), null);
  const forced = archive.start("task-a", target);
  assert.deepEqual(forced, { threadId: "task-a", expectedWorktreeId: "tree-1" });
  assert.deepEqual(archive.snapshot, { loading: true, error: dirty, forceOffered: true });
  assert.equal(archive.targetFor("task-a"), null);
  assert.equal(archive.start("task-a", target), null);
  assert.equal(archive.start("task-a"), null);
  assert.equal(archive.succeed(forced), true);
  assert.deepEqual(archive.snapshot, { loading: false, error: null, forceOffered: false });
});

test("an ordinary retry clears the prior offer and only the new refusal can name a target", () => {
  const archive = new TaskArchive();
  const first = archive.start("task-a");
  const firstError = Object.assign(new Error("First checkout is dirty"), {
    allowedActions: ["forceArchive"], worktreeId: "tree-1",
  });
  archive.refuse(first, firstError);
  const oldTarget = archive.targetFor("task-a");
  assert.deepEqual(oldTarget, { threadId: "task-a", worktreeId: "tree-1", path: "" });
  const retry = archive.start("task-a");
  assert.deepEqual(retry, { threadId: "task-a", expectedWorktreeId: null });
  assert.deepEqual(archive.snapshot, { loading: true, error: null, forceOffered: false });
  const secondError = Object.assign(new Error("Replacement checkout is dirty"), {
    allowedActions: ["forceArchive"], worktreeId: "tree-2",
  });
  archive.refuse(retry, secondError);
  assert.equal(archive.start("task-a", oldTarget), null);
  const forced = archive.start("task-a", { threadId: "task-a", worktreeId: "tree-2" });
  assert.equal(forced.expectedWorktreeId, "tree-2");
  const unavailable = new Error("Checkout changed");
  assert.equal(archive.refuse(forced, unavailable), "inline");
  assert.deepEqual(archive.snapshot, { loading: false, error: unavailable, forceOffered: false });
  assert.equal(archive.targetFor("task-a"), null);
});

test("routes explicit recovery actions to Task Detail and keeps an incomplete force offer inline", () => {
  const archive = new TaskArchive();
  const broken = Object.assign(new Error("Worktree is unavailable"), {
    allowedActions: ["deleteTask"], worktreeId: "tree-1",
  });
  assert.equal(archive.refuse(archive.start("task-a"), broken), "detail");
  assert.deepEqual(archive.snapshot, { loading: false, error: broken, forceOffered: false });
  const occupied = Object.assign(new Error("Archive path is occupied"), { allowedActions: [] });
  assert.equal(archive.refuse(archive.start("task-a"), occupied), "detail");
  assert.equal(archive.targetFor("task-a"), null);
  const incomplete = Object.assign(new Error("Missing checkout identity"), { allowedActions: ["forceArchive"] });
  assert.equal(archive.refuse(archive.start("task-a"), incomplete), "inline");
  assert.deepEqual(archive.snapshot, { loading: false, error: incomplete, forceOffered: false });
  archive.leave();
  assert.deepEqual(archive.snapshot, { loading: false, error: null, forceOffered: false });
});

test("leaving retires the confirmation and any late response even when the same Task reopens", () => {
  const archive = new TaskArchive();
  const dirty = Object.assign(new Error("Uncommitted changes"), {
    allowedActions: ["forceArchive"], worktreeId: "tree-1",
  });
  archive.refuse(archive.start("task-a"), dirty);
  const target = archive.targetFor("task-a");
  archive.leave();
  assert.equal(archive.start("task-a", target), null);
  const firstVisit = archive.start("task-a");
  archive.leave();
  const otherTask = archive.start("task-b");
  assert.equal(archive.refuse(firstVisit, dirty), null);
  assert.deepEqual(archive.snapshot, { loading: true, error: null, forceOffered: false });
  archive.leave();
  const reopened = archive.start("task-a");
  assert.equal(archive.succeed(firstVisit), false);
  assert.equal(archive.refuse(otherTask, dirty), null);
  assert.deepEqual(archive.snapshot, { loading: true, error: null, forceOffered: false });
  assert.equal(archive.succeed(reopened), true);
});
