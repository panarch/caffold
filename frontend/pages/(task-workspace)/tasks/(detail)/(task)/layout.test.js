import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../../../../tests/support/custom-element-unit.js";
import { templateHtml } from "../../../../../tests/support/lit-template.js";
import { TaskArchive } from "./layout/archive.js";
import { TaskConversations } from "#app/pages/(task-workspace)/components/(conversation)/conversation-pane/conversation.js";

const registry = installCustomElementUnitRegistry();
await import("./layout.js");
const TaskDetail = registry.element("caffold-task-detail");
const taskDetail = TaskDetail.prototype;
after(() => registry.restore());

// Exercise the real page and its retained conversation with transport stubs.
function screen({ taskDetail, conversations, seenRequestKeys, markDisplayedTaskSeen, ...state } = {}) {
  const owner = new TaskDetail();
  Object.assign(owner, {
    selectedThreadId: "thread-a",
    detailSession: {absence:null,state:"ready"},
    ...state,
  });
  const conversation=owner.conversation;
  conversation.selectedThreadId=owner.selectedThreadId;
  if(taskDetail)owner.metadata.applyDetail(taskDetail);
  if(conversations)conversation.conversations=conversations;
  if(seenRequestKeys)conversation.seenRequestKeys=seenRequestKeys;
  if(markDisplayedTaskSeen)conversation.markDisplayedTaskSeen=markDisplayedTaskSeen;
  return owner;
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
  assert.match(shown, /<caffold-conversation-pane /);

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
    kind: "load-error", threadId: "thread-b", title: undefined, domain: null, error: owner.detailLoadError,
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

test("offers the visible pane or its covering notice to Action Hints", () => {
  const owner = screen({
    presentation: "pane",
    absenceNotice: { value: undefined },
    detailNotice: { value: undefined },
    conversationPane: { value: {
      actionHintScope(id, parent) {
        assert.equal(id, "task:thread-a");
        assert.equal(parent, owner);
        return { targets: [{ id: "pane" }] };
      },
    } },
  });
  assert.deepEqual(owner.actionHintScope().targets.map(({ id }) => id), ["pane"]);

  owner.presentation = { kind: "load-error" };
  owner.detailNotice.value = { actionHintScope(pull) {
    assert.deepEqual(pull, { scopeId: "task:thread-a", clipRoots: [owner] });
    return { targets: [{ id: "load-error" }] };
  } };
  assert.deepEqual(owner.actionHintScope().targets.map(({ id }) => id), ["load-error"]);

  owner.absenceNotice.value = { actionHintScope: ({ scopeId }) => ({ targets: [{ id: scopeId }] }) };
  assert.deepEqual(owner.actionHintScope().targets.map(({ id }) => id), ["task:thread-a:absence"]);
});

test("the covering notice supplies its modal context and the visible conversation supplies its own", () => {
  const owner = screen({
    detailNotice: { value: { keyboardNavigationContexts: () => [{ id: "broken-delete" }] } },
    conversationPane: { value: { keyboardNavigationContexts(scopeId) {
      assert.equal(scopeId, "task:thread-a");
      return [{ id: "pane" }];
    } } },
  });
  assert.deepEqual(owner.keyboardNavigationContexts(), [{ id: "broken-delete" }]);
  owner.detailNotice.value = undefined;
  owner.handoffDialog={value:{keyboardNavigationContexts:()=>[{id:"handoff"}]}};
  assert.deepEqual(owner.keyboardNavigationContexts(), [{id:"handoff"}, { id: "pane" }]);
  owner.reviewView = "review";
  assert.deepEqual(owner.keyboardNavigationContexts(), []);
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
  const owner = screen({
    taskDetail: { task: { threadId: "thread-a" } },
    pinStateValue: { loading: false, error: null },
    emitSubjectSnapshot() { assert.fail("a held request must not start"); },
  });
  owner.archive.start("thread-a");
  await owner.pinSelectedTask(true);
  assert.equal(owner.pinStateValue.loading, false);
  await owner.conversation.sendFollowUpSubmission({
    submissionId: "follow-up:1",
    threadId: "thread-a",
    prompt: "Keep going",
  }, ({ status, error }) => outcomes.push([status, error.message]));
  assert.deepEqual(outcomes, [
    ["rejected", "Unavailable while the Task is archiving."],
  ]);
});

test("a late reply for another approval can supply the next Task revision", async (t) => {
  const { owner, replies } = approvalScreen(t);
  const read = owner.conversation.resolveApproval("read", "allow");
  const write = owner.conversation.resolveApproval("write", "deny");
  const detail = { task: { threadId: "thread-a" }, events: [] };

  replies[1].resolve(Response.json({ ...detail, revision: 2, eventRevision: 2 }));
  await write;
  assert.equal(owner.currentDetail()?.revision, 2);

  replies[0].resolve(Response.json({ ...detail, revision: 3, eventRevision: 3 }));
  await read;
  assert.equal(owner.currentDetail()?.revision, 3);
});

test("answering the same approval again supersedes only its previous decision", async (t) => {
  const { owner, replies } = approvalScreen(t);
  const first = owner.conversation.resolveApproval("read", "allow");
  const retry = owner.conversation.resolveApproval("read", "deny");
  const detail = { task: { threadId: "thread-a" }, events: [] };

  replies[0].resolve(Response.json({ ...detail, revision: 2, eventRevision: 2 }));
  await first;
  assert.equal(owner.currentDetail(), null);

  replies[1].resolve(Response.json({ ...detail, revision: 3, eventRevision: 3 }));
  await retry;
  assert.equal(owner.currentDetail()?.revision, 3);
});

test("an approval from an earlier visit cannot report the reopened Task as archived", async (t) => {
  const { owner, replies } = approvalScreen(t);
  const previous = owner.conversation.resolveApproval("read", "allow");
  owner.prepare("thread-b");
  owner.prepare("thread-a");
  const subjectGone = t.mock.method(owner.detailSession, "subjectGone");

  replies[0].resolve(Response.json({ error: { code: "task_archived" } }, { status: 409 }));
  await previous;
  assert.equal(subjectGone.mock.callCount(), 0);
});

test("an approval that finds the Task missing invalidates its other pending replies", async (t) => {
  const { owner, replies } = approvalScreen(t);
  owner.dispatchEvent = () => true;
  owner.setLiveUpdates({ subscribeTaskDetail: () => ({ close() {}, retry: () => false }) });
  const session = owner.detailSession.attach("thread-a");
  const read = owner.conversation.resolveApproval("read", "allow");
  const write = owner.conversation.resolveApproval("write", "deny");

  replies[0].resolve(Response.json({ error: { code: "task_not_found" } }, { status: 404 }));
  await read;
  assert.equal(owner.detailSession.absence, "not-found");
  await session;

  replies[1].resolve(Response.json({ task: { threadId: "thread-a" }, revision: 2, eventRevision: 2, events: [] }));
  await write;
  assert.equal(owner.currentDetail(), null);
});

function approvalScreen(t) {
  const previous = globalThis.window;
  globalThis.window = { location: { origin: "http://caffold.test" }, setTimeout, clearTimeout };
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  const replies = [];
  t.mock.method(globalThis, "fetch", () => {
    const reply = Promise.withResolvers();
    replies.push(reply);
    return reply.promise;
  });
  const owner = new TaskDetail();
  owner.performUpdate = () => {};
  owner.draw = () => {};
  owner.prepare("thread-a");
  return { owner, replies };
}

test("rejects a prompt whose Task is no longer selected", async () => {
  const owner = screen({
    selectedThreadId: "thread-b",
    taskDetail: { task: { threadId: "thread-b" } },
  });
  let result;
  await owner.conversation.sendFollowUpSubmission(
    { threadId: "thread-a", submissionId: "from-a", prompt: "Still A" },
    (answer) => { result = answer; },
  );
  assert.equal(result.status, "rejected");
  assert.match(result.error.message, /no longer selected/);
});

test("a worktree can change hands once the source's background work finishes", () => {
  const owner = screen({
    taskDetail: {
      task: { threadId: "thread-a", threadStatus: { type: "idle" }, backgroundWork: true },
      workspaceAccess: { mode: "readWrite", ownerTaskId: "thread-a" },
    },
  });
  assert.equal(owner.handoffAvailable(), false);

  owner.metadata.applyState({
    threadId: "thread-a",
    revision: 2,
    task: { threadId: "thread-a", threadStatus: { type: "idle" } },
  });
  assert.equal(owner.handoffAvailable(), true);
});

test("background work leaves an ordinary directory available for handoff", () => {
  const owner = screen({
    taskDetail: {
      task: { threadId: "thread-a", threadStatus: { type: "idle" }, backgroundWork: true },
      workspaceAccess: { mode: "readWrite" },
    },
  });
  assert.equal(owner.handoffAvailable(), true);
});

test("stops the first prompt handoff if another Task is selected during creation", () => {
  const owner = screen({
    prepare(threadId) { this.selectedThreadId = threadId; },
    conversationPane: { value: {
      adoptSubmission() { assert.fail("input must belong to the selected Task"); },
    } },
    detailSession: { attach() { assert.fail("superseded Task cannot attach"); } },
  });
  owner.conversation.applyCanonicalTaskDetail=()=>{
    owner.selectedThreadId="thread-b";
    return true;
  };
  assert.equal(owner.adoptCreatedDetail(
    { task: { threadId: "thread-a" } },
    { prompt: "First prompt" },
  ), false);
});

test("a rejected bootstrap preserves the Task revision and held Composer settings", () => {
  const threadId = "thread-a";
  const task = { threadId, title: "Current title" };
  const owner = screen({
    taskDetail: { task, revision: 12 },
  });
  owner.conversation.heldTurnChoices.hold(threadId, 15);

  const loading = { threadId, task: null };
  assert.equal(owner.conversation.applyTaskStreamSync({
    threadId, reason: "stream-bootstrap", revision: 1, detail: loading,
  }), false);
  assert.equal(owner.metadata.revisionFor(threadId), 12);
  assert.equal(owner.conversation.heldTurnChoices.forSettings(threadId, 12), "hold");

  const readable = { threadId, task: { threadId, title: "Stale title" } };
  assert.equal(owner.conversation.applyTaskStreamSync({
    threadId, reason: "stream-bootstrap", revision: 2, detail: readable,
  }), false);
  assert.equal(owner.metadata.revisionFor(threadId), 12);
  assert.equal(owner.currentDetail().task.title, "Current title");
  assert.equal(owner.conversation.heldTurnChoices.forSettings(threadId, 12), "hold");
  assert.equal(owner.conversation.applyTaskStreamState({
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
    owner.conversation.markDisplayedTaskSeen("thread-a", {
      threadId: "thread-a",
      unseen: true,
      lastCompletedMs: 100,
    });
    assert.equal(seenRequestKeys.size, 0, "hidden document must not mark seen or capture request keys");

    document.visibilityState = "visible";
    owner.conversation.markDisplayedTaskSeen("thread-a", {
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

test("Browser view pauses reading until the conversation opens over it", () => {
  const task = { threadId: "thread-a", unseen: true, lastCompletedMs: 100 };
  const seenRequestKeys = new Set();
  const owner = screen({
    taskDetail: { task },
    seenRequestKeys,
    performUpdate() {},
    draw() {},
    conversationPane: { value: null },
  });

  owner.prepare(task.threadId, {
    preserveLoadedTask: true,
    route: { kind: "tasks", threadId: task.threadId, browser: true },
  });

  whileVisible(() => {
    owner.conversation.markDisplayedTaskSeen(task.threadId, task);
    assert.equal(seenRequestKeys.size, 0);

    owner.setFloatingConversationShown(true);
    assert.deepEqual([...seenRequestKeys], ["thread-a:100"]);

    owner.setFloatingConversationShown(false);
    owner.conversation.markDisplayedTaskSeen(task.threadId, { ...task, lastCompletedMs: 200 });
    assert.deepEqual([...seenRequestKeys], ["thread-a:100"]);
  });
});

test("markDisplayedTaskSeen marks a Task seen only while its conversation shows", () => {
  const unseenTask = { threadId: "thread-a", unseen: true, lastCompletedMs: 100 };
  const seenRequestKeys = new Set();
  const owner = screen({ seenRequestKeys });

  whileVisible(() => {
    for (const view of ["review", "git", "github", "terminal"]) {
      owner.reviewView = view;
      owner.conversation.markDisplayedTaskSeen("thread-a", unseenTask);
      assert.equal(seenRequestKeys.size, 0, `${view} hides the conversation`);
    }
    owner.floatingConversationShown = true;
    owner.conversation.markDisplayedTaskSeen("thread-a", unseenTask);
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
    conversationPane: { value: { reconcileViewportResize() {} } },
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
