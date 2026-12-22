import assert from "node:assert/strict";
import test, { after } from "node:test";

import { installCustomElementUnitRegistry } from "../../../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./header.js");
const header = registry.element("caffold-detail-header").prototype;
after(() => registry.restore());

function present(snapshot) {
  const children = {};
  header.updated.call({
    snapshot,
    taskSummary: { value: { setSnapshot(value) { children.task = value; } } },
    sectionSummary: { value: { setSnapshot(value) { children.section = value; } } },
    viewSwitch: { value: { setSnapshot(value) { children.views = value; } } },
    gitMenu: { value: { setSnapshot(value) { children.git = value; } } },
    terminal: { value: { setSnapshot(value) { children.terminal = value; } } },
  });
  return children;
}

test("the Task view switch selects Review outside Git and the requested scope in a checkout", () => {
  const summary = { task: { title: "Notes" }, canonicalTaskAvailable: true };
  const outside = present({ kind: "task", surface: "review", summary, repositoryAvailable: false, reviewAvailable: true, terminalAvailable: true });
  assert.equal(outside.task, summary);
  assert.equal(outside.views.label, "Task view");
  assert.deepEqual(outside.views.choices.map(({ value }) => value), ["conversation", "review"]);
  assert.equal(outside.views.selected, "review");
  assert.deepEqual(outside.git, { available: false });
  assert.deepEqual(outside.terminal, { available: true, pressed: false });

  const checkout = { kind: "task", surface: "review", summary, repositoryAvailable: true, reviewAvailable: true };
  const working = present(checkout);
  assert.deepEqual(working.views.choices.map(({ value }) => value), ["conversation", "working", "branch"]);
  assert.equal(working.views.selected, "working");
  assert.equal(working.views.choices[2].title, "Compare with the default branch");
  assert.deepEqual(working.git, { available: true });

  const branch = present({ ...checkout, reviewScope: "branch", baseRef: "main" });
  assert.equal(branch.views.selected, "branch");
  assert.equal(branch.views.choices[2].title, "Compare with main");
});

test("a Section offers New Task, Review on its folder outside Git, and the two repository views in Git", () => {
  const section = { id: "notes", name: "Documents/notes" };
  const plain = present({ kind: "section", section, surface: "terminal", terminalAvailable: true, repositoryAvailable: false, reviewAvailable: true });
  assert.equal(plain.section.section, section);
  assert.equal(plain.views.label, "Section view");
  assert.deepEqual(plain.views.choices.map(({ value }) => value), ["new", "review"]);
  assert.equal(plain.views.selected, "terminal");
  assert.deepEqual(plain.terminal, { available: true, pressed: true });

  // A folder that is not there has nothing to review.
  const missing = present({ kind: "section", section, surface: "new", terminalAvailable: false, repositoryAvailable: false, reviewAvailable: false });
  assert.deepEqual(missing.views.choices.map(({ value }) => value), ["new"]);

  const repo = present({ kind: "section", section: { ...section, repository: true }, surface: "review", repositoryAvailable: true, reviewAvailable: true, reviewScope: "branch" });
  assert.deepEqual(repo.views.choices.map(({ value }) => value), ["new", "working", "branch"]);
  assert.equal(repo.views.selected, "branch");
});

test("header keyboard actions include Task Info only for a Task and clip controls to the header", () => {
  const detail = {};
  const owner = {
    snapshot: { kind: "task" },
    viewSwitch: { value: { actionHintScope(pull) {
      assert.equal(pull.actionId, "navigation.detail.view");
      assert.equal(pull.scopeId, "current:view");
      assert.deepEqual(pull.clipRoots, [detail, owner]);
      return { targets: ["view"] };
    } } },
    gitMenu: { value: {
      actionHintScope: () => ({ targets: ["git"] }),
      keyboardNavigationContexts: () => ["git"],
    } },
    terminal: { value: { actionHintScope: () => ({ targets: ["terminal"] }) } },
    taskSummary: { value: {
      actionHintScope: () => ({ targets: ["info"] }),
      keyboardNavigationContexts: () => ["info"],
    } },
  };

  const pull = { scopeId: "current", clipRoots: [detail] };
  assert.deepEqual(header.actionHintScope.call(owner, pull).targets, ["view", "git", "terminal", "info"]);
  assert.deepEqual(header.keyboardNavigationContexts.call(owner, pull), ["git", "info"]);

  owner.snapshot = { kind: "section" };
  assert.deepEqual(header.actionHintScope.call(owner, pull).targets, ["view", "git", "terminal"]);
  assert.deepEqual(header.keyboardNavigationContexts.call(owner, pull), ["git"]);
});
