import assert from "node:assert/strict";
import test, { after } from "node:test";
import { installCustomElementUnitRegistry } from "../../../../../tests/support/custom-element-unit.js";
import { DetailSubject } from "./subject.js";

const registry = installCustomElementUnitRegistry();
const { RepositorySurfaces } = await import("./repository-surfaces.js");
after(() => registry.restore());

test("a Task and a Section with the same ID and checkout have separate repository bindings", () => {
  const subject = new DetailSubject();
  const gitSlot = { value: null };
  const githubSlot = { value: null };
  const screens = new RepositorySurfaces(gitSlot, githubSlot);
  subject.selectTask("shared");
  const task = { threadId: "shared", worktree: { rootPath: "src" } };
  subject.observeTask({ threadId: "shared", task });
  assert.equal(screens.rebind(subject), true);

  const gitCalls = [];
  const git = {
    deactivate: () => gitCalls.push("deactivate"),
    reset: () => gitCalls.push("reset"),
  };
  gitSlot.value = { querySelector: () => git };
  const githubCalls = [];
  const github = {
    deactivate: () => githubCalls.push("deactivate"),
    reset: () => githubCalls.push("reset"),
  };
  githubSlot.value = { querySelector: () => github };
  subject.observeTask({ threadId: "shared", task: { ...task, title: "Renamed" } });
  assert.equal(screens.rebind(subject), false);
  assert.deepEqual(gitCalls, []);
  assert.deepEqual(githubCalls, []);

  subject.selectSection({ id: "shared", name: "src", repository: true });
  assert.equal(screens.rebind(subject), true);
  assert.deepEqual(gitCalls, ["deactivate", "reset"]);
  assert.deepEqual(githubCalls, ["deactivate", "reset"]);
});

test("a Git route without a checkout prepares the retained screen without starting a read", () => {
  const calls = [];
  const git = {
    deactivate: () => calls.push("deactivate"),
    reset: () => calls.push("reset"),
    prepareRoute: (route) => calls.push(route),
  };
  const screens = new RepositorySurfaces({ value: { querySelector: () => git } }, { value: null });
  const subject = new DetailSubject();
  const route = { kind: "log", threadId: "alpha", page: 3 };
  subject.selectTask("alpha", route);
  subject.observeTask({ threadId: "alpha", task: { threadId: "alpha", cwdPath: "notes" } });
  assert.equal(screens.activate("git", subject, null), git);
  assert.deepEqual(calls, ["deactivate", "reset", route]);
});

test("a released subject or a missing host slot cannot start a repository screen", () => {
  const subject = new DetailSubject();
  const githubSlot = { value: null };
  const screens = new RepositorySurfaces({ value: null }, githubSlot);
  subject.selectSection({ id: "a", name: "src", repository: true }, { sectionSurface: "github" });
  assert.equal(screens.activate("github", subject, null), null);
  assert.equal(screens.github, null);

  subject.release();
  githubSlot.value = { querySelector: () => assert.fail("a released subject tried to mount GitHub") };
  assert.equal(screens.activate("github", subject, null), null);
});

test("clearing Detail removes both mounted screens and releases their repository binding", () => {
  const subject = new DetailSubject();
  subject.selectSection({ id: "a", name: "src", repository: true });
  const gitSlot = { value: null };
  const githubSlot = { value: null };
  const screens = new RepositorySurfaces(gitSlot, githubSlot);
  assert.equal(screens.rebind(subject), true);
  assert.equal(screens.rebind(subject), false);

  const removed = [];
  gitSlot.value = { querySelector: () => ({ remove: () => removed.push("git") }) };
  githubSlot.value = { querySelector: () => ({ remove: () => removed.push("github") }) };
  screens.clear();
  assert.deepEqual(removed, ["git", "github"]);

  gitSlot.value = null;
  githubSlot.value = null;
  assert.equal(screens.rebind(subject), true);
});
