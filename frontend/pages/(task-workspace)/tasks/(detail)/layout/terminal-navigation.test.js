import assert from "node:assert/strict";
import test from "node:test";
import { TerminalNavigation } from "./terminal-navigation.js";

test("a Task and a Section with the same ID each return to the file they opened the terminal from", () => {
  const navigation = new TerminalNavigation();
  const task = { kind: "task", id: "shared" };
  const taskFile = {
    kind: "tasks", threadId: "shared", review: true,
    reviewScope: "branch", reviewViewer: "source", path: "first.rs", line: 12,
  };
  const terminal = navigation.enter(task, taskFile);
  assert.deepEqual(terminal, { kind: "tasks", threadId: "shared", terminal: true });
  taskFile.path = "second.rs";

  const section = { kind: "section", id: "shared" };
  const sectionFile = {
    kind: "tasks", sectionId: "shared", sectionSurface: "github",
    sectionTool: "pulls", number: 3, files: true, path: "lib.rs", page: 2,
  };
  const sectionTerminal = navigation.enter(section, sectionFile);
  assert.deepEqual(sectionTerminal, { kind: "tasks", sectionId: "shared", sectionSurface: "terminal" });

  assert.deepEqual(navigation.leave(task), {
    kind: "tasks", threadId: "shared", review: true,
    reviewScope: "branch", reviewViewer: "source", path: "first.rs", line: 12,
  });
  assert.deepEqual(navigation.leave(task), { kind: "tasks", threadId: "shared" });
  assert.deepEqual(navigation.leave(section), sectionFile);
  assert.deepEqual(navigation.leave(section), { kind: "tasks", sectionId: "shared" });
});

test("an explicit opening survives preparation of the same terminal and takes it once", () => {
  const navigation = new TerminalNavigation();
  const task = { kind: "task", id: "a" };
  assert.equal(navigation.consumeActivationMode(task), "resume");
  const terminal = navigation.enter(task, null);
  navigation.followRoute(terminal);
  navigation.followRoute({ ...terminal, new: false, cwd: "" });
  assert.equal(navigation.consumeActivationMode(task), "take");
  assert.equal(navigation.consumeActivationMode(task), "resume");
  assert.deepEqual(navigation.leave(task), { kind: "tasks", threadId: "a" });

  const section = { kind: "section", id: "a" };
  const sectionTerminal = navigation.enter(section, null);
  navigation.followRoute({ ...sectionTerminal, threadId: "" });
  assert.equal(navigation.consumeActivationMode(section), "take");
  assert.equal(navigation.consumeActivationMode(section), "resume");
});

test("visiting a different Task terminal cancels the first opening even if its route comes back", () => {
  const navigation = new TerminalNavigation();
  const first = { kind: "task", id: "a" };
  const terminal = navigation.enter(first, { kind: "log", threadId: "a", sha: "abc" });
  navigation.followRoute({ kind: "tasks", threadId: "b", terminal: true });
  navigation.followRoute(terminal);
  assert.equal(navigation.consumeActivationMode(first), "resume");
  assert.deepEqual(navigation.leave(first), { kind: "log", threadId: "a", sha: "abc" });
});

test("a Task terminal cannot take a Section's opening, even with the same ID", () => {
  const navigation = new TerminalNavigation();
  const section = { kind: "section", id: "shared" };
  navigation.enter(section, null);
  assert.equal(navigation.consumeActivationMode({ kind: "task", id: "shared" }), "resume");
  assert.equal(navigation.consumeActivationMode(section), "resume");
});

test("leaving a Section terminal route before activation cancels its take", () => {
  const navigation = new TerminalNavigation();
  const section = { kind: "section", id: "shared" };
  const terminal = navigation.enter(section, null);
  navigation.followRoute({ kind: "tasks", sectionId: "shared", sectionSurface: "new" });
  navigation.followRoute(terminal);
  assert.equal(navigation.consumeActivationMode(section), "resume");
});
