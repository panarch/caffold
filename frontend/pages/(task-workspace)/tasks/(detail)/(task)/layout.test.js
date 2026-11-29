import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../../../../tests/support/custom-element-unit.js";
import { templateHtml } from "../../../../../tests/support/lit-template.js";
import { TaskArchive } from "./layout/archive.js";
import { TaskConversations } from "./layout/conversation.js";
import { HeldTurnChoices } from "./layout/held-turn-choices.js";
import { TaskMetadataState } from "./layout/task-metadata.js";

const registry = installCustomElementUnitRegistry();
await import("./layout.js");
const TaskDetail = registry.element("caffold-task-detail");
const taskDetail = TaskDetail.prototype;
after(() => registry.restore());

// A Task screen with only the state its drawing reads, and no conversation.
function screen({ taskDetail, ...state } = {}) {
  const metadata = new TaskMetadataState();
  if (taskDetail) metadata.applyDetail(taskDetail);
  return Object.create(TaskDetail.prototype, Object.getOwnPropertyDescriptors({
    reviewView: "conversation",
    selectedThreadId: "thread-a",
    metadata,
    detailLoadError: null,
    loading: false,
    conversations: new TaskConversations(),
    detailSession: { absence: null, state: "ready" },
    archive: new TaskArchive(),
    pane: null,
    presentation: "waiting",
    ...state,
  }));
}

function drawn(owner) {
  owner.willUpdate();
  return templateHtml(owner.render()).replace(/\s+/g, " ");
}

test("the conversation pane stays once drawn, hidden under what shows in its place", () => {
  const owner = screen({ loading: true });
  assert.doesNotMatch(drawn(owner), /class="task-detail"/, "no pane before a Task is read");
  assert.equal(owner.pane, null);

  owner.loading = false;
  owner.metadata.applyDetail({ task: { threadId: "thread-a" } });
  const shown = drawn(owner);
  assert.match(shown, /class="task-detail" data-thread-id="thread-a" data-task-detail-view="conversation" \?hidden="false"/);
  assert.doesNotMatch(shown, /task-detail-placeholder/);
  assert.match(shown, /<caffold-task-conversation /);
  assert.match(shown, /<caffold-task-follow-up-composer-dock /);

  owner.selectedThreadId = "thread-b";
  owner.metadata.retainFor("thread-b");
  owner.loading = true;
  const waiting = drawn(owner);
  assert.match(waiting, /data-thread-id="thread-a" data-task-detail-view="conversation" \?hidden="true"/,
    "the pane keeps the Task it last showed");
  assert.match(waiting, /<div class="task-detail-placeholder"><\/div>/);

  owner.loading = false;
  owner.detailLoadError = Object.assign(new Error("Worktree is gone"), {
    allowedActions: ["deleteTask"],
  });
  const failed = drawn(owner);
  assert.match(failed, /task-detail-placeholder"><caffold-task-detail-notice /);
  assert.deepEqual(owner.presentation, {
    kind: "load-error", domain: null, error: owner.detailLoadError,
    hasMissingSection: false, archiving: false, archiveError: undefined,
  });

  owner.detailLoadError = null;
  owner.detailSession = { absence: "archived", state: "ready" };
  assert.match(drawn(owner), /task-detail-placeholder"><caffold-task-absence /);
});

test("projects the routed domain and current Section into the notice on each update", () => {
  const owner = screen({ reviewView: "github", loading: true });
  assert.match(drawn(owner), /<caffold-task-detail-notice /);
  assert.deepEqual(owner.presentation, { kind: "domain-loading", domain: "github" });

  owner.loading = false;
  owner.detailLoadError = { code: "managed_worktree_unavailable", message: "Missing repository" };
  drawn(owner);
  assert.equal(owner.presentation.domain, "github");
  assert.equal(owner.presentation.hasMissingSection, false);

  owner.requestUpdate = () => {};
  owner.setMissingSection("section-a");
  drawn(owner);
  assert.equal(owner.presentation.hasMissingSection, true);
});

test("offers the conversation, follow-up Composer, and Current Plan while the conversation shows", () => {
  const pulls = [];
  const part = (id, root) => ({
    actionHintScope(pull) {
      pulls.push(pull);
      return { targets: [{ id }], mutationRoots: [root] };
    },
  });
  const dockRoot = {};
  const pane = {};
  const owner = Object.assign(screen(), {
    presentation: "pane",
    absenceNotice: { value: undefined },
    detailNotice: { value: undefined },
    handoffDialog: { value: undefined },
    conversationPane: { value: pane },
    composerDock: { value: part("dock-action", dockRoot) },
    conversationComponent: { value: part("conversation-action", {}) },
    currentPlanComponent: { value: part("plan", {}) },
  });
  const scope = () => taskDetail.actionHintScope.call(owner);
  const ids = () => scope().targets.map(({ id }) => id);

  assert.deepEqual(ids(), ["dock-action", "conversation-action", "plan"]);
  assert.deepEqual(pulls.map(({ scopeId }) => scopeId), [
    "task:thread-a",
    "task:thread-a:conversation",
    "task:thread-a:current-plan",
  ]);
  assert.deepEqual(pulls[0].clipRoots, [owner, pane]);
  assert.ok(scope().mutationRoots.includes(dockRoot));

  owner.composerDock.value = undefined;
  assert.deepEqual(ids(), ["conversation-action", "plan"]);

  owner.presentation = { kind: "load-error" };
  owner.detailNotice.value = part("load-error", {});
  assert.deepEqual(ids(), ["load-error"], "a read that failed offers its action");
  assert.deepEqual(pulls.at(-1), { scopeId: "task:thread-a", clipRoots: [owner] });

  owner.absenceNotice = {
    value: { actionHintScope: ({ scopeId }) => ({ targets: [{ id: scopeId }] }) },
  };
  assert.deepEqual(ids(), ["task:thread-a:absence"]);
});

test("merges Task, Composer, Current Plan, and Conversation keyboard contexts", () => {
  const composerContext = { id: "composer-popover" };
  const planContext = { id: "current-plan" };
  const conversationContext = { id: "conversation-modal" };
  const dock = {
    keyboardNavigationContexts(scopeId) {
      assert.equal(scopeId, "task:thread-a");
      return [composerContext];
    },
  };
  const owner = {
    hidden: false,
    shownView: "conversation",
    selectedThreadId: "thread-a",
    performUpdate() {},
    brokenDeleteDialog: { value: undefined },
    forceArchiveDialog: { value: { keyboardNavigationContexts: () => [{ id: "force-archive" }] } },
    handoffDialog: { value: { keyboardNavigationContexts: () => [{ id: "handoff" }] } },
    forkDialog: { value: { keyboardNavigationContexts: () => [{ id: "task-fork" }] } },
    composerDock: { value: dock },
    currentPlanComponent: {
      value: { keyboardNavigationContexts: () => [planContext] },
    },
    conversationComponent: {
      value: { keyboardNavigationContexts: () => [conversationContext] },
    },
  };

  assert.deepEqual(
    taskDetail.keyboardNavigationContexts.call(owner),
    [
      { id: "force-archive" },
      { id: "handoff" },
      { id: "task-fork" },
      composerContext,
      planContext,
      conversationContext,
    ],
  );
  owner.currentPlanComponent = { value: undefined };
  assert.deepEqual(
    taskDetail.keyboardNavigationContexts.call(owner),
    [
      { id: "force-archive" },
      { id: "handoff" },
      { id: "task-fork" },
      composerContext,
      conversationContext,
    ],
  );
  owner.shownView = "review";
  assert.deepEqual(
    taskDetail.keyboardNavigationContexts.call(owner),
    [{ id: "force-archive" }, { id: "handoff" }, { id: "task-fork" }],
  );
});

test("one phrase covers an opening conversation until its Task details and history are read", () => {
  const waiting = (state) => taskDetail.waitsForConversation.call(screen(state));
  const readTask = (historyLoading) => ({
    task: { threadId: "thread-a" },
    historyLoading,
  });

  assert.equal(waiting({ loading: true }), true, "Task details are still being read");
  assert.equal(waiting({ taskDetail: readTask(true) }), true, "history is still being read");
  assert.equal(waiting({ taskDetail: readTask(false) }), false);
  assert.equal(waiting({}), false, "nothing is being read");
  assert.equal(
    waiting({ loading: true, taskDetail: { task: { threadId: "thread-b" } } }),
    true,
    "another Task's details do not end the wait for this one",
  );
  assert.equal(
    waiting({ detailLoadError: new Error("unavailable") }),
    false,
    "a failure shows its error instead",
  );
  assert.equal(
    waiting({
      loading: true,
      taskDetail: readTask(false),
      detailLoadError: { allowedActions: ["deleteTask"] },
    }),
    true,
    "while a read is under way the phrase follows the body, which hides a Task whose worktree is unavailable",
  );
  assert.equal(waiting({ loading: true, reviewView: "git" }), false, "Git shows its own pending panel");
  const conversations = new TaskConversations();
  conversations.setEvents("thread-a", [{ id: "thread-a:turn-1:assistant" }]);
  assert.equal(
    waiting({ taskDetail: readTask(true), conversations }),
    false,
    "a conversation on screen stays readable while its history is read",
  );
  assert.equal(
    waiting({ loading: true, conversations }),
    true,
    "kept entries are not on screen until their Task is read",
  );
});


test("force archive rejects a confirmation captured for another Task or worktree", async () => {
  const owner = screen({
    draw() { assert.fail("a stale confirmation must not start a request"); },
  });
  const request = owner.archive.start("thread-a");
  owner.archive.refuse(request, Object.assign(new Error("Worktree is dirty"), {
    allowedActions: ["forceArchive"], worktreeId: "current",
  }));
  await owner.archiveSelectedTask({ threadId: "thread-b", worktreeId: "current" });
  await owner.archiveSelectedTask({ threadId: "thread-a", worktreeId: "previous" });
  assert.equal(owner.archive.loading, false);
});

test("holds the Task's own requests while an archive runs", async () => {
  const outcomes = [];
  const composer = {
    context: { threadId: "thread-a" },
    resolveSubmission: (submissionId, { status, error }) =>
      outcomes.push([submissionId, status, error.message]),
  };
  const owner = screen({
    taskDetail: { task: { threadId: "thread-a" } },
    pinStateValue: { loading: false, error: null },
    composerDock: { value: { activeComposer: composer } },
    emitSubjectSnapshot() { assert.fail("a held request must not start"); },
  });
  owner.archive.start("thread-a");
  await owner.pinSelectedTask(true);
  assert.equal(owner.pinStateValue.loading, false);
  await owner.sendFollowUpSubmission(composer, {
    submissionId: "follow-up:1",
    threadId: "thread-a",
    prompt: "Keep going",
  });
  assert.deepEqual(outcomes, [
    ["follow-up:1", "rejected", "Unavailable while the Task is archiving."],
  ]);
});

test("a retained Composer cannot submit for the selected Task", async () => {
  let rejected = 0;
  const stale = {
    context: { threadId: "thread-a" },
    resolveSubmission(id, result) {
      assert.equal(id, "from-a");
      assert.equal(result.status, "rejected");
      assert.match(result.error.message, /no longer selected/);
      rejected++;
    },
  };
  const owner = screen({
    selectedThreadId: "thread-b",
    taskDetail: { task: { threadId: "thread-b" } },
    composerDock: { value: { activeComposer: { context: { threadId: "thread-b" } } } },
  });
  await owner.sendFollowUpSubmission(stale, { threadId: "thread-a", submissionId: "from-a", prompt: "Still A" });
  assert.equal(rejected, 1);
  await owner.sendFollowUpSubmission(stale, { threadId: "thread-b", submissionId: "from-a", prompt: "Still A" });
  assert.equal(rejected, 2);

  owner.selectedThreadId = "thread-a";
  owner.metadata.applyDetail({ task: { threadId: "thread-a" } });
  owner.composerDock.value.activeComposer = { context: { threadId: "thread-a" } };
  await owner.sendFollowUpSubmission(stale, { threadId: "thread-a", submissionId: "from-a", prompt: "Old input" });
  assert.equal(rejected, 3);
});

test("a rejected bootstrap preserves the Task revision and held Composer settings", () => {
  const threadId = "thread-a";
  const task = { threadId, title: "Current title" };
  const owner = screen({
    taskDetail: { task, revision: 12 },
    heldTurnChoices: new HeldTurnChoices(),
    history: { activate() {} },
  });
  owner.heldTurnChoices.hold(threadId, 15);

  const loading = { threadId, task: null };
  assert.equal(owner.applyTaskStreamSync({
    threadId, reason: "stream-bootstrap", revision: 1, detail: loading,
  }), false);
  assert.equal(owner.metadata.revisionFor(threadId), 12);
  assert.equal(owner.heldTurnChoices.forSettings(threadId, 12), "hold");

  const readable = { threadId, task: { threadId, title: "Stale title" } };
  assert.equal(owner.applyTaskStreamSync({
    threadId, reason: "stream-bootstrap", revision: 2, detail: readable,
  }), false);
  assert.equal(owner.metadata.revisionFor(threadId), 12);
  assert.equal(owner.currentDetail().task.title, "Current title");
  assert.equal(owner.heldTurnChoices.forSettings(threadId, 12), "hold");
  assert.equal(owner.applyTaskStreamState({
    threadId, revision: 11, task: { threadId, title: "Late title" },
  }), false);
  assert.equal(owner.currentDetail().task.title, "Current title");
});

test("open preserves a loaded task and marks an unseen completion as seen", async () => {
  let seenThreadId = null;
  const owner = screen({
    selectedThreadId: "thread-a",
    taskDetail: { task: { threadId: "thread-a", unseen: true, lastCompletedMs: 100 } },
    performUpdate() {},
    draw() {},
    activateThreadEvents() {},
    markDisplayedTaskSeen(threadId, task) {
      if (task?.unseen) {
        seenThreadId = threadId;
      }
    },
    detailSession: {
      attach() {},
    },
  });
  const detail = await owner.open("thread-a", { preserveLoadedTask: true });
  assert.equal(detail, owner.currentDetail());
  assert.equal(seenThreadId, "thread-a");
});

test("recoverForeground checks the open task and marks unseen completion as seen", async () => {
  let seenThreadId = null;
  const owner = screen({
    selectedThreadId: "thread-a",
    taskDetail: { task: { threadId: "thread-a", unseen: true, lastCompletedMs: 100 } },
    performUpdate() {},
    draw() {},
    markDisplayedTaskSeen(threadId, task) {
      if (task?.unseen) {
        seenThreadId = threadId;
      }
    },
    detailSession: {
      recover() {
        return Promise.resolve({ ok: true, skipped: true });
      },
    },
  });
  const outcome = await owner.recoverForeground();
  assert.equal(outcome.ok, true);
  assert.equal(seenThreadId, "thread-a");
});

test("markDisplayedTaskSeen delays marking seen when the document is hidden", () => {
  const seenRequestKeys = new Set();
  const owner = screen({
    selectedThreadId: "thread-a",
    seenRequestKeys,
  });
  const previousState = document.visibilityState;
  try {
    document.visibilityState = "hidden";
    taskDetail.markDisplayedTaskSeen.call(owner, "thread-a", {
      threadId: "thread-a",
      unseen: true,
      lastCompletedMs: 100,
    });
    assert.equal(seenRequestKeys.size, 0, "hidden document must not mark seen or capture request keys");

    document.visibilityState = "visible";
    taskDetail.markDisplayedTaskSeen.call(owner, "thread-a", {
      threadId: "thread-a",
      unseen: true,
      lastCompletedMs: 100,
    });
    assert.equal(seenRequestKeys.has("thread-a:100"), true, "visible document marks seen and records request key");
  } finally {
    document.visibilityState = previousState;
  }
});

// Runs `check` with the document visible, as a person reading the window.
function whileVisible(check) {
  const previousState = document.visibilityState;
  document.visibilityState = "visible";
  try {
    return check();
  } finally {
    document.visibilityState = previousState;
  }
}

test("markDisplayedTaskSeen marks a Task seen only while its conversation shows", () => {
  const unseenTask = { threadId: "thread-a", unseen: true, lastCompletedMs: 100 };
  const seenRequestKeys = new Set();
  const owner = screen({ seenRequestKeys });

  whileVisible(() => {
    for (const view of ["review", "git", "github", "terminal"]) {
      owner.reviewView = view;
      taskDetail.markDisplayedTaskSeen.call(owner, "thread-a", unseenTask);
      assert.equal(seenRequestKeys.size, 0, `${view} hides the conversation`);
    }
    owner.floatingConversationShown = true;
    taskDetail.markDisplayedTaskSeen.call(owner, "thread-a", unseenTask);
  });

  assert.deepEqual([...seenRequestKeys], ["thread-a:100"], "the open card shows it");
});

test("opening the floating card marks the Task's unseen finished turn seen", () => {
  const seenRequestKeys = new Set();
  const owner = screen({
    reviewView: "review",
    floatingConversationShown: false,
    taskDetail: { task: { threadId: "thread-a", unseen: true, lastCompletedMs: 100 } },
    seenRequestKeys,
    draw() {},
    conversationComponent: { value: { reconcileViewportResize() {} } },
  });

  whileVisible(() => {
    taskDetail.setFloatingConversationShown.call(owner, true);
  });

  assert.deepEqual([...seenRequestKeys], ["thread-a:100"]);
});

test("recoverForeground leaves a Task unseen behind the folded card", async () => {
  const seenRequestKeys = new Set();
  const owner = screen({
    reviewView: "review",
    taskDetail: { task: { threadId: "thread-a", unseen: true, lastCompletedMs: 100 } },
    seenRequestKeys,
    detailSession: {
      recover: () => Promise.resolve({ ok: true, skipped: true }),
    },
  });

  const previousState = document.visibilityState;
  document.visibilityState = "visible";
  try {
    const outcome = await owner.recoverForeground();
    assert.equal(outcome.ok, true);
  } finally {
    document.visibilityState = previousState;
  }

  assert.equal(seenRequestKeys.size, 0);
});
