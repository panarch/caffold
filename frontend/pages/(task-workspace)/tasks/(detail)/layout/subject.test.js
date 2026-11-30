import assert from "node:assert/strict";
import test from "node:test";
import { DetailSubject } from "./subject.js";

test("a Task route waits for its own detail before presenting Review or supplying a repository", () => {
  const subject = new DetailSubject();
  assert.equal(subject.identity, null);
  assert.equal(subject.presentedSurface, "");
  assert.equal(subject.observeTask({ threadId: "a", task: { threadId: "a" } }), false);
  subject.release();
  assert.equal(subject.route, null);

  subject.selectTask("a", { kind: "tasks", review: true });
  const row = { threadId: "a", title: "Listed", worktree: { rootPath: "list-root" } };
  subject.setListedTask({ task: row, repository: true, pinned: true });
  assert.deepEqual(subject.identity, { kind: "task", id: "a" });
  assert.equal(subject.listed.task, row);
  assert.equal(subject.canonicalTask, null);
  assert.equal(subject.requestedSurface, "review");
  assert.equal(subject.presentedSurface, "conversation");
  assert.equal(subject.hasRepository, false);
  assert.equal(subject.reviewRoot, "");
  assert.equal(subject.terminalDirectory, "");

  const task = { threadId: "a", cwdPath: "cwd", worktree: { rootPath: "repo", branch: "main" } };
  subject.observeTask({ threadId: "a", task, contextPath: "checkout" });
  assert.equal(subject.canonicalTask, task);
  assert.equal(subject.presentedSurface, "review");
  assert.deepEqual(subject.repository, { rootPath: "repo", branch: "main" });
  assert.equal(subject.reviewRoot, "checkout");

  subject.selectTask("a", { kind: "log" });
  // A creation handoff can also arrive after the URL already opened.
  subject.selectTask("a");
  assert.equal(subject.requestedSurface, "git");
  assert.equal(subject.canonicalTask, task);
  subject.observeTask({ threadId: "a", task, transportState: "reconnecting", workspaceAccess: { mode: "readOnly" } });
  assert.equal(subject.presentedSurface, "git");
  assert.equal(subject.canonicalTask, task);
  assert.equal(subject.terminalDirectory, "");

  subject.observeTask({ threadId: "a", task: null, transportState: "unavailable" });
  assert.equal(subject.requestedSurface, "git");
  assert.equal(subject.presentedSurface, "conversation");
  assert.equal(subject.listed.task, row);
  assert.equal(subject.canonicalTask, null);
  assert.equal(subject.repositoryRoot, "");
  subject.release();
  assert.equal(subject.listed, null);
  assert.equal(subject.identityKey, "");
});

test("an absent Task suppresses even newer list data until its session reopens", () => {
  const subject = new DetailSubject();
  subject.selectTask("a", { kind: "tasks", review: true });
  subject.observeTask({ threadId: "a", task: null, absent: true });
  const row = { threadId: "a", title: "Still listed" };
  subject.setListedTask({ task: row, repository: true, pinned: false });
  subject.selectTask("a", { kind: "compare" });
  assert.equal(subject.listed, null);
  assert.equal(subject.presentedSurface, "conversation");
  assert.equal(subject.hasRepository, false);

  const task = { threadId: "a", cwdPath: "workspace" };
  subject.observeTask({ threadId: "a", absent: true, task });
  assert.equal(subject.canonicalTask, null);
  assert.equal(subject.terminalDirectory, "");

  subject.observeTask({ threadId: "a", absent: false, task: null });
  assert.equal(subject.listed.task, row);
  assert.equal(subject.presentedSurface, "conversation");
  subject.observeTask({ threadId: "a", absent: false, task });
  assert.equal(subject.presentedSurface, "git");
  assert.equal(subject.hasRepository, false);
  assert.equal(subject.terminalDirectory, "workspace");

  subject.observeTask({ threadId: "a", absent: true, task: null });
  assert.equal(subject.listed, null);
  subject.observeTask({ threadId: "a", absent: false, task });
  assert.equal(subject.canonicalTask, task);
  subject.observeTask({ threadId: "a", absent: true, task: null });
  subject.release();
  assert.equal(subject.identity, null);
  assert.equal(subject.observeTask({ threadId: "a", task }), false);
});

test("binding another Task discards the old binding and rejects late ready, empty and absent snapshots", () => {
  const subject = new DetailSubject();
  subject.selectTask("a");
  const a = { threadId: "a", worktree: { rootPath: "first-repo" } };
  subject.observeTask({ threadId: "a", task: a });
  subject.setListedTask({ task: a, repository: true, pinned: true });
  subject.selectTask("b", { kind: "tasks", threadId: "a", review: true });
  assert.equal(subject.identityKey, "task:b");
  assert.equal(subject.route.threadId, "b");
  assert.equal(subject.snapshot, null);
  assert.equal(subject.listed, null);
  assert.equal(subject.repositoryRoot, "");

  const b = { threadId: "b", cwdPath: "second" };
  subject.observeTask({ threadId: "b", task: b });
  subject.setListedTask({ task: b, repository: false, pinned: false });
  assert.equal(subject.observeTask({ threadId: "a", task: a }), false);
  assert.equal(subject.observeTask({ threadId: "a", task: null }), false);
  assert.equal(subject.observeTask({ threadId: "a", task: null, absent: true }), false);
  assert.equal(subject.observeTask({ threadId: "b", task: a }), false);
  assert.equal(subject.setListedTask({ task: a, repository: true, pinned: true }), false);
  assert.equal(subject.canonicalTask, b);
  assert.equal(subject.listed.task, b);
  assert.equal(subject.presentedSurface, "review");
  assert.equal(subject.reviewRoot, "second");
  assert.equal(subject.setListedTask(null), true);
  assert.equal(subject.setListedTask(null), false);
  assert.equal(subject.canonicalTask, b);
  subject.release();
  assert.equal(subject.terminalDirectory, "");
});

test("a Section uses its own directory, settings and repository, including when it shares a Task's ID", () => {
  const subject = new DetailSubject();
  const section = { id: "shared", name: "notes", repository: true };
  subject.selectSection(section, { sectionSurface: "github" });
  assert.equal(subject.identityKey, "section:shared");
  assert.equal(subject.presentedSurface, "github");
  assert.equal(subject.reviewRoot, "notes");
  assert.equal(subject.hasRepository, true);
  assert.equal(subject.setListedTask({ task: { threadId: "shared" }, repository: true, pinned: false }), false);

  const settings = { model: "edited" };
  assert.equal(subject.updateSection({ ...section, composerSettings: settings }), true);
  assert.equal(subject.section.composerSettings, settings);
  assert.equal(subject.updateSection({ ...section, composerSettings: settings }), false);
  assert.equal(subject.matchesSection({ ...section, name: "moved" }), false);
  assert.equal(subject.updateSection({ ...section, repository: false }), false);

  subject.selectTask("shared", { kind: "tasks", terminal: true });
  assert.equal(subject.identityKey, "task:shared");
  assert.equal(subject.section, null);
  assert.equal(subject.presentedSurface, "conversation");
  subject.selectSection(section, { sectionSurface: "git" });
  assert.equal(subject.observeTask({ threadId: "shared", task: null, absent: true }), false);
  assert.equal(subject.presentedSurface, "git");

  subject.selectSection({ id: "next", name: "moved", repository: true, directory: { status: "missing" } }, { sectionSurface: "git" });
  assert.equal(subject.identityKey, "section:next");
  assert.equal(subject.presentedSurface, "new");
  assert.equal(subject.hasRepository, false);
  assert.equal(subject.terminalDirectory, "");
  subject.selectSection({ id: "next", name: "moved", repository: false }, { sectionSurface: "terminal" });
  assert.equal(subject.terminalDirectory, "moved");
  assert.equal(subject.hasRepository, false);
  subject.release();
  assert.equal(subject.section, null);
  assert.equal(subject.presentedSurface, "");
});

test("selecting a Section ends either a readable Task or a confirmed absence", () => {
  const subject = new DetailSubject();
  subject.selectTask("a");
  subject.observeTask({ threadId: "a", task: { threadId: "a", cwdPath: "task" } });
  subject.selectSection({ id: "s", name: "folder" });
  assert.equal(subject.snapshot, null);
  assert.equal(subject.terminalDirectory, "folder");

  subject.selectTask("a");
  subject.observeTask({ threadId: "a", task: null, absent: true });
  subject.selectSection({ id: "s", name: "folder" });
  assert.equal(subject.identityKey, "section:s");
  assert.equal(subject.presentedSurface, "new");

  assert.equal(subject.selectTask(" "), false);
  assert.equal(subject.selectSection({ id: " ", name: "invalid" }), false);
  assert.equal(subject.identityKey, "section:s");
});
