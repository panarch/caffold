import assert from "node:assert/strict";
import test, { after } from "node:test";
import { installCustomElementUnitRegistry } from "../../../../../../tests/support/custom-element-unit.js";
import { templateHtml } from "../../../../../../tests/support/lit-template.js";

const registry = installCustomElementUnitRegistry();
await import("./conversation-pane.js");
const pane = registry.element("caffold-task-conversation-pane").prototype;
after(() => registry.restore());

test("mounts the transcript above the dock with Current Plan in its slot", () => {
  const html = templateHtml(pane.render.call({})).replace(/\s+/g, " ");
  assert.match(html, /<caffold-task-conversation .*?<\/caffold-task-conversation> <caffold-task-follow-up-composer-dock .*?<caffold-task-current-plan slot="current-plan".*?<\/caffold-task-current-plan> <\/caffold-task-follow-up-composer-dock>/);
});

test("reads Current Plan from the visible Task even without a follow-up input", () => {
  const contexts = [];
  const owner = {
    performUpdate() {},
    dock: {},
    handoffDialog: {},
    plan: { value: {
      setContext(context) { contexts.push(context); },
      deactivate() { contexts.push(null); },
    } },
    transcript: {},
    setComposer() {},
    setLiveUpdates() {},
  };
  pane.setSnapshot.call(owner, {
    transcript: { threadId: "task-a", task: { cwdPath: "repo/./subdir" } },
    workspaceRoot: "repo",
    composer: null,
  });
  assert.deepEqual(contexts, [{ threadId: "task-a", cwd: "repo/subdir", rootPath: "repo" }]);

  pane.setSnapshot.call(owner, {
    transcript: null,
    workspaceRoot: "repo",
    composer: { threadId: "task-a" },
  });
  assert.equal(contexts[1], null);
});

test("combines actions from the dock, transcript, and plan within the pane", () => {
  const pulls = [];
  const contribution = (id, root) => ({
    actionHintScope(pull) {
      pulls.push(pull);
      return { targets: [{ id }], mutationRoots: [root] };
    },
  });
  const dockRoot = {};
  const parent = {};
  const owner = {
    dock: { value: contribution("input", dockRoot) },
    handoffDialog: { value: undefined },
    transcript: { value: contribution("message", {}) },
    plan: { value: contribution("plan", {}) },
  };
  const scope = pane.actionHintScope.call(owner, "task:a", parent);
  assert.deepEqual(scope.targets.map(({ id }) => id), ["input", "message", "plan"]);
  assert.deepEqual(pulls.map(({ scopeId }) => scopeId), ["task:a", "task:a:conversation", "task:a:current-plan"]);
  assert.deepEqual(pulls[0].clipRoots, [parent, owner]);
  assert.ok(scope.mutationRoots.includes(dockRoot));

  owner.dock.value = undefined;
  assert.deepEqual(pane.actionHintScope.call(owner, "task:a", parent).targets.map(({ id }) => id), ["message", "plan"]);
});

test("offers the handoff modal and its input, plan, and transcript contexts", () => {
  const owner = {
    dock: { value: { keyboardNavigationContexts(scopeId) {
      assert.equal(scopeId, "task:a");
      return [{ id: "input" }];
    } } },
    handoffDialog: { value: { keyboardNavigationContexts: () => [{ id: "handoff" }] } },
    plan: { value: { keyboardNavigationContexts: () => [{ id: "plan" }] } },
    transcript: { value: { keyboardNavigationContexts: () => [{ id: "message" }] } },
  };
  assert.deepEqual(pane.keyboardNavigationContexts.call(owner, "task:a"), [{ id: "handoff" }, { id: "input" }, { id: "plan" }, { id: "message" }]);
  owner.plan.value = undefined;
  assert.deepEqual(pane.keyboardNavigationContexts.call(owner, "task:a"), [{ id: "handoff" }, { id: "input" }, { id: "message" }]);
});

test("only the mounted input can submit for its Task", () => {
  const rejected = [];
  const composer = {
    context: { threadId: "a" },
    resolveSubmission(id, result) { rejected.push([id, result.status, result.error.message]); },
  };
  const owner = { dock: { value: { activeComposer: composer } } };
  pane.submit.call(owner, composer, { threadId: "b", submissionId: "wrong-task" });
  assert.deepEqual(rejected[0], ["wrong-task", "rejected", "This prompt belongs to a task that is no longer selected."]);

  owner.dock.value.activeComposer = { context: { threadId: "a" } };
  pane.submit.call(owner, composer, { threadId: "a", submissionId: "previous-input" });
  assert.deepEqual(rejected[1], ["previous-input", "rejected", "This prompt belongs to a task that is no longer selected."]);
});
