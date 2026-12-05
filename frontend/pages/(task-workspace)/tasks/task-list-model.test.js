import assert from "node:assert/strict";
import test from "node:test";

import {
  groupTasksByRepository,
  mergeTaskListPage,
  sortTasksByRecency,
  taskDetailId,
  taskIdOf,
  upsertTask,
} from "./task-list-model.js";

function task(threadId, recencyMs, overrides = {}) {
  return {
    threadId,
    title: threadId,
    cwdPath: "workspace/project",
    recencyMs,
    ...overrides,
  };
}

test("list and detail helpers read the existing Task ID fields", () => {
  assert.equal(taskIdOf({ threadId: "listed", id: "other" }), "listed");
  assert.equal(taskIdOf({ id: "fallback" }), "fallback");
  assert.equal(taskIdOf({ threadId: "", id: "other" }), "");
  assert.equal(taskIdOf(null), "");
  assert.equal(taskDetailId({ task: { threadId: "nested" } }), "nested");
  assert.equal(taskDetailId(undefined), "");
});

test("incoming canonical list records replace cached page records by task ID", () => {
  const stale = task("thread-1", 200, { title: "Stale" });
  const canonical = task("thread-1", 100, { title: "Canonical" });
  const other = task("thread-2", 150);

  const merged = mergeTaskListPage([stale, other], [canonical]);

  assert.equal(merged.length, 2);
  assert.equal(merged.find(({ threadId }) => threadId === "thread-1").title, "Canonical");
  assert.deepEqual(sortTasksByRecency(merged).map(({ threadId }) => threadId), [
    "thread-2",
    "thread-1",
  ]);
});

test("repository grouping sorts groups and tasks by canonical recency", () => {
  const grouped = groupTasksByRepository([
    task("cwd-old", 10),
    task("repo-new", 40, {
      worktree: {
        repositoryRootPath: "workspace/repository",
        rootPath: "workspace/repository/.worktrees/new",
        relativeCwd: "",
        branch: "feature",
      },
    }),
    task("cwd-new", 30),
    task("repo-old", 20, {
      worktree: {
        repositoryRootPath: "workspace/repository",
        rootPath: "workspace/repository/.worktrees/old",
        relativeCwd: "",
        branch: "old",
      },
    }),
  ]);

  assert.deepEqual(grouped.map(({ key }) => key), [
    "repository:workspace/repository",
    "cwd:workspace/project",
  ]);
  assert.deepEqual(grouped[0].tasks.map(({ threadId }) => threadId), [
    "repo-new",
    "repo-old",
  ]);
  assert.deepEqual(grouped[1].tasks.map(({ threadId }) => threadId), [
    "cwd-new",
    "cwd-old",
  ]);
});

test("upsert and detail identity use canonical task IDs", () => {
  const next = task("thread-1", 20, { title: "Next" });
  const tasks = upsertTask([task("thread-1", 10), task("thread-2", 5)], next);

  assert.deepEqual(tasks.map(({ threadId }) => threadId), ["thread-1", "thread-2"]);
  assert.equal(tasks[0].title, "Next");
  assert.equal(taskDetailId({ threadId: "detail-thread", task: next }), "detail-thread");
});

test("archived worktrees group by their recorded repository after their directories are removed", () => {
  const archived = (id, repositoryPath, recency) => task(id, recency, {
    cwd: `/caffold/worktrees/${id}`,
    cwdPath: null,
    worktree: null,
    repositoryPath,
  });
  const groups = groupTasksByRepository([
    archived("alpha-old", "projects/alpha", 10),
    archived("beta", "projects/beta", 20),
    archived("alpha-new", "projects/alpha", 30),
  ]);

  assert.deepEqual(groups.map(({ key, label, rootPath, repository, tasks }) => ({
    key, label, rootPath, repository, tasks: tasks.map(({ threadId }) => threadId),
  })), [
    { key: "repository:projects/alpha", label: "alpha", rootPath: "projects/alpha", repository: true, tasks: ["alpha-new", "alpha-old"] },
    { key: "repository:projects/beta", label: "beta", rootPath: "projects/beta", repository: true, tasks: ["beta"] },
  ]);
});
