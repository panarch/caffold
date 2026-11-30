import assert from "node:assert/strict";
import test, { after } from "node:test";
import { TerminalNavigation } from "./layout/terminal-navigation.js";

import {
  elementStandIn,
  installCustomElementUnitRegistry,
} from "../../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./layout.js");
const detailLayout = registry.element("caffold-detail-layout").prototype;
after(() => registry.restore());

test("merges the header with only the active direct-child surface", () => {
  const viewTarget = { id: "view-switch" };
  const taskTarget = { id: "task-composer" };
  const sectionTarget = { id: "section-composer" };
  const reviewTarget = { id: "review" };
  const gitTarget = { id: "git" };
  const githubTarget = { id: "github" };
  const terminalTarget = { id: "terminal" };
  const viewRoot = {};
  const taskRoot = {};
  const sectionRoot = {};
  let surface = "conversation";
  let taskScopeCalls = 0;
  let sectionScopeCalls = 0;
  const task = {
    hidden: false,
    loading: false,
    actionHintScope() {
      taskScopeCalls += 1;
      return {
        targets: [taskTarget],
        mutationRoots: [taskRoot],
        scrollRoots: [],
      };
    },
  };
  const section = {
    hidden: false,
    actionHintScope() {
      sectionScopeCalls += 1;
      return {
        targets: [sectionTarget],
        mutationRoots: [sectionRoot],
        scrollRoots: [],
      };
    },
  };
  const owner = elementStandIn(detailLayout, {
    subjectKind: "task",
    hidden: false,
    performUpdate() {},
    subjectIdentity() {
      return { kind: this.subjectKind, id: "subject-a" };
    },
    presentedSurface() {
      return surface;
    },
    header: { value: {
      actionHintScope(options) {
        assert.equal(options.scopeId, `detail:${owner.subjectKind}:subject-a`);
        assert.deepEqual(options.clipRoots, [owner]);
        return { targets: [viewTarget], mutationRoots: [viewRoot], scrollRoots: [] };
      },
    } },
    taskDetail: { value: task },
    sectionDetail: { value: section },
    reviews: { active: { actionHintScope: () => ({ targets: [reviewTarget] }) } },
    gitLayout() {
      return { actionHintScope: () => ({ targets: [gitTarget] }) };
    },
    githubLayout() {
      return { actionHintScope: () => ({ targets: [githubTarget] }) };
    },
    terminalPage: { value: {
        actionHintScope(options) {
          assert.equal(options.scopeId, `detail:${owner.subjectKind}:subject-a`);
          return { targets: [terminalTarget] };
        },
      } },
    floatingConversation: { value: null },
  });

  assert.deepEqual(owner.actionHintScope(), {
    blocked: false,
    targets: [viewTarget, taskTarget],
    mutationRoots: [viewRoot, taskRoot],
    scrollRoots: [],
  });
  assert.equal(taskScopeCalls, 1);
  assert.equal(sectionScopeCalls, 0);

  task.loading = true;
  assert.deepEqual(owner.actionHintScope(), {
    blocked: true,
    targets: [viewTarget, taskTarget],
    mutationRoots: [viewRoot, taskRoot],
    scrollRoots: [],
  });
  assert.equal(taskScopeCalls, 2);

  surface = "review";
  assert.deepEqual(owner.actionHintScope(), {
    blocked: false,
    targets: [viewTarget, reviewTarget],
    mutationRoots: [viewRoot],
    scrollRoots: [],
  });
  assert.equal(taskScopeCalls, 2);

  owner.subjectKind = "section";
  surface = "new";
  assert.deepEqual(owner.actionHintScope(), {
    blocked: false,
    targets: [viewTarget, sectionTarget],
    mutationRoots: [viewRoot, sectionRoot],
    scrollRoots: [],
  });
  assert.equal(taskScopeCalls, 2);
  assert.equal(sectionScopeCalls, 1);

  section.hidden = true;
  assert.deepEqual(owner.actionHintScope(), {
    blocked: false,
    targets: [viewTarget],
    mutationRoots: [viewRoot],
    scrollRoots: [],
  });
  assert.equal(sectionScopeCalls, 1);

  surface = "git";
  assert.deepEqual(
    owner.actionHintScope().targets,
    [viewTarget, gitTarget],
  );
  surface = "github";
  assert.deepEqual(
    owner.actionHintScope().targets,
    [viewTarget, githubTarget],
  );
  surface = "terminal";
  assert.deepEqual(
    owner.actionHintScope().targets,
    [viewTarget, terminalTarget],
  );
});

test("delegates Scroll and keyboard contexts only to the active direct owner", () => {
  const surfaceScope = { surfaces: [{ id: "conversation" }] };
  const modalContext = { id: "current-plan" };
  const task = {
    hidden: false,
    loading: false,
    scrollSurfaceScope: () => surfaceScope,
    keyboardNavigationContexts: () => [modalContext],
  };
  let surface = "conversation";
  const owner = elementStandIn(detailLayout, {
    subjectKind: "task",
    hidden: false,
    performUpdate() {},
    subjectIdentity: () => ({ kind: "task", id: "thread-a" }),
    presentedSurface: () => surface,
    taskDetail: { value: task },
    header: { value: null },
    reviews: { active: null },
    gitLayout: () => null,
    githubLayout: () => null,
    floatingConversation: { value: null },
  });

  assert.equal(owner.scrollSurfaceScope(), surfaceScope);
  assert.deepEqual(owner.keyboardNavigationContexts(), [modalContext]);
  surface = "review";
  assert.deepEqual(owner.scrollSurfaceScope().surfaces, []);
  assert.deepEqual(owner.keyboardNavigationContexts(), []);
  surface = "conversation";
  task.loading = true;
  assert.deepEqual(owner.scrollSurfaceScope().surfaces, []);
  assert.deepEqual(owner.keyboardNavigationContexts(), []);
});

test("keeps the open conversation scrollable while Review attaches and excludes it in the terminal", () => {
  const conversationScroll = { id: "conversation" };
  const owner = elementStandIn(detailLayout, {
    subjectKind: "task",
    taskRoute: { kind: "tasks", threadId: "thread-a", review: true },
    taskSnapshot: { task: { threadId: "thread-a" } },
    reviews: { active: null },
    taskDetail: { value: {
      loading: false,
      scrollSurfaceScope: () => ({ surfaces: [conversationScroll] }),
    } },
    floatingConversation: { value: { open: true } },
  });

  assert.deepEqual(owner.scrollSurfaceScope().surfaces, [conversationScroll]);

  owner.taskRoute = { kind: "tasks", threadId: "thread-a", terminal: true };
  assert.deepEqual(owner.scrollSurfaceScope().surfaces, []);
});

test("deactivation closes the shared header and active surfaces", () => {
  const calls = [];
  const owner = {
    header: { value: { deactivate: () => calls.push("header") } },
    terminalPage: { value: { deactivate: () => calls.push("terminal") } },
    reviews: { deactivate: () => calls.push("review") },
    gitLayout: () => ({ deactivate: () => calls.push("git") }),
    githubLayout: () => ({ deactivate: () => calls.push("github") }),
  };

  detailLayout.deactivateSharedChildren.call(owner);

  assert.deepEqual(calls, [
    "header",
    "terminal",
    "review",
    "git",
    "github",
  ]);
});

test("delegates Scroll to the presented layout across Task and Section routes", () => {
  const owner = elementStandIn(detailLayout, {
    subjectKind: "task",
    hidden: false,
    taskRoute: { kind: "tasks", threadId: "thread-a", review: true },
    taskDetail: { value: { loading: true } },
    reviews: { active: {
      scrollSurfaceScope: () => ({ surfaces: [{ id: "review-tree" }] }),
    } },
    gitLayout: () => ({
      scrollSurfaceScope: () => ({ surfaces: [{ id: "compare-tree" }] }),
    }),
    githubLayout: () => ({
      scrollSurfaceScope: () => ({ surfaces: [{ id: "pull-list" }] }),
    }),
    floatingConversation: { value: null },
  });
  assert.deepEqual(owner.scrollSurfaceScope().surfaces, []);

  owner.taskSnapshot = { task: { threadId: "thread-a" } };
  owner.taskDetail.value.loading = false;
  assert.deepEqual(owner.scrollSurfaceScope().surfaces, [{ id: "review-tree" }]);

  owner.taskRoute = { kind: "compare", threadId: "thread-a" };
  assert.deepEqual(owner.scrollSurfaceScope().surfaces, [{ id: "compare-tree" }]);

  owner.subjectKind = "section";
  owner.section = { id: "section-a" };
  owner.sectionRoute = { sectionSurface: "github", sectionTool: "pulls" };
  assert.deepEqual(owner.scrollSurfaceScope().surfaces, [{ id: "pull-list" }]);

  owner.hidden = true;
  assert.deepEqual(owner.scrollSurfaceScope().surfaces, []);
});

test("shows the conversation floating only over a Task's screens that show a file", () => {
  const owner = {
    subjectKind: "task",
    presentation: "code",
    surface: "review",
    presentedSurface() {
      return this.surface;
    },
  };
  const presentation = () => detailLayout.conversationPresentation.call(owner);

  for (const surface of ["review", "git", "github"]) {
    owner.surface = surface;
    assert.equal(presentation(), "floating");
  }
  owner.surface = "terminal";
  assert.equal(presentation(), "hidden");
  owner.surface = "git";
  owner.presentation = "reading";
  assert.equal(presentation(), "hidden");
  owner.surface = "conversation";
  assert.equal(presentation(), "docked");
  owner.subjectKind = "section";
  owner.surface = "review";
  owner.presentation = "code";
  assert.equal(presentation(), "hidden");
});

test("merges the floating conversation beside a file, and its conversation only while open", () => {
  const viewTarget = { id: "view-switch" };
  const reviewTarget = { id: "review" };
  const buttonTarget = { id: "floating-button" };
  const conversationTarget = { id: "conversation" };
  const reviewScroll = { id: "review-scroll" };
  const conversationScroll = { id: "conversation-scroll" };
  const modalContext = { id: "conversation-context" };
  const floating = {
    floating: true,
    open: false,
    actionHintScope(options) {
      assert.equal(options.scopeId, "detail:task:thread-a:floating-conversation");
      return { targets: [buttonTarget] };
    },
  };
  const task = {
    hidden: false,
    loading: false,
    actionHintScope: () => ({ targets: [conversationTarget] }),
    scrollSurfaceScope: () => ({ surfaces: [conversationScroll] }),
    keyboardNavigationContexts: () => [modalContext],
  };
  const owner = elementStandIn(detailLayout, {
    subjectKind: "task",
    hidden: false,
    performUpdate() {},
    subjectIdentity: () => ({ kind: "task", id: "thread-a" }),
    presentedSurface: () => "review",
    header: { value: {
      actionHintScope: () => ({ targets: [viewTarget] }),
      keyboardNavigationContexts: () => [],
    } },
    taskDetail: { value: task },
    reviews: { active: {
      actionHintScope: () => ({ targets: [reviewTarget] }),
      scrollSurfaceScope: () => ({ surfaces: [reviewScroll] }),
      keyboardNavigationContexts: () => [],
    } },
    floatingConversation: { value: floating },
  });

  assert.deepEqual(owner.actionHintScope().targets, [
    viewTarget,
    reviewTarget,
    buttonTarget,
  ]);
  assert.deepEqual(owner.scrollSurfaceScope().surfaces, [reviewScroll]);
  assert.deepEqual(owner.keyboardNavigationContexts(), []);

  floating.open = true;
  assert.deepEqual(owner.actionHintScope().targets, [
    viewTarget,
    reviewTarget,
    buttonTarget,
    conversationTarget,
  ]);
  assert.deepEqual(owner.scrollSurfaceScope().surfaces, [
    reviewScroll,
    conversationScroll,
  ]);
  assert.deepEqual(owner.keyboardNavigationContexts(), [modalContext]);

  // A conversation still loading in the card offers nothing yet.
  task.loading = true;
  assert.deepEqual(owner.actionHintScope().targets, [
    viewTarget,
    reviewTarget,
    buttonTarget,
  ]);
});

function taskOwner(state) {
  return Object.create(detailLayout, Object.getOwnPropertyDescriptors({
    subjectKind: "task",
    streamState: "ready",
    terminalNavigation: new TerminalNavigation(),
    selectedTaskContextPath: () => "",
    ...state,
  }));
}

test("opening a Task presents its published snapshot once before activating Review", async () => {
  const calls = [];
  const detail = { task: { threadId: "thread-a", title: "Loaded A", cwdPath: "src" } };
  const snapshot = { task: detail.task };
  const child = {
    async open() {
      owner.taskSubjectSnapshot({ target: this, detail: snapshot, stopPropagation() {} });
      return detail;
    },
    detailSnapshot: () => snapshot,
    reconcileVisibleSurface: () => calls.push("viewport"),
  };
  const owner = taskOwner({
    performUpdate() {},
    taskDetail: { value: child },
    floatingConversation: { value: null },
    header: { value: null },
    terminalPage: { value: null },
    gitLayout: () => null,
    githubLayout: () => null,
    reviews: { show: () => ({
      setDetailContext: ({ identity, path }) => calls.push([identity.id, path]),
    }) },
    draw() {
      calls.push(this.headerSnapshot(this.presentedSurface()).summary.task.title);
    },
    syncHeaderVisibility() {},
  });

  const result = await owner.open("thread-a", {
    route: { kind: "tasks", threadId: "thread-a", review: true },
  });
  assert.equal(result, detail);
  assert.deepEqual(calls, ["Loaded A", "viewport", ["thread-a", "src"]]);
});

test("a Section activates with its own data and stays active when the previous Task open settles", async () => {
  const pendingTask = Promise.withResolvers();
  const calls = [];
  let boundSection = null;
  const owner = taskOwner({
    performUpdate() {},
    draw() {},
    syncHeaderVisibility() {},
    taskDetail: { value: {
      open: () => pendingTask.promise,
      deactivate() {
        owner.taskSubjectSnapshot({ target: this, detail: { task: null }, stopPropagation() {} });
      },
      reconcileVisibleSurface: () => calls.push("departing Task"),
      detailSnapshot: () => null,
    } },
    sectionDetail: { value: {
      setSection(section) { boundSection = section; },
      setTransportAvailable() {},
      setTaskStoreStatusSnapshot() {},
      activate() { calls.push(boundSection?.id); },
      deactivate() {
        if (boundSection) calls.push("deactivated Section");
      },
    } },
    floatingConversation: { value: null },
    header: { value: null },
    terminalPage: { value: null },
    reviews: { deactivate() {} },
    gitLayout: () => null,
    githubLayout: () => null,
  });

  const openingTask = owner.open("thread-a");
  const section = { id: "section-b", name: "notes" };
  assert.equal(await owner.openSection(section, { sectionSurface: "new" }), section);
  assert.deepEqual(calls, ["section-b"]);

  pendingTask.resolve(null);
  assert.equal(await openingTask, null);
  assert.deepEqual(calls, ["section-b"]);
});

test("uses managed identity only as a header fallback and prefers canonical Detail", () => {
  const managed = {
    threadId: "thread-a",
    title: "Cached title",
    threadStatus: { type: "active", activeFlags: [] },
    worktree: { rootPath: "cached-worktree" },
  };
  const canonical = {
    ...managed,
    title: "Canonical title",
    cwdPath: "canonical-worktree",
    worktree: { rootPath: "canonical-worktree" },
  };
  const owner = taskOwner({
    taskRoute: { threadId: "thread-a", review: true },
    taskSnapshot: { task: null, transportState: "unavailable" },
    managedTask: managed,
    managedTaskRepository: true,
    managedTaskPinned: true,
  });
  const listedHeader = owner.headerSnapshot(owner.presentedSurface());
  assert.equal(listedHeader.surface, "conversation");
  assert.equal(listedHeader.summary.task, managed);
  assert.equal(listedHeader.summary.canonicalTaskAvailable, false);
  assert.equal(listedHeader.summary.archiveBlockedByActive, false);
  assert.equal(listedHeader.summary.pinned, true);
  assert.equal(listedHeader.listedRepository, true);
  assert.equal(listedHeader.repositoryAvailable, false);
  assert.equal(listedHeader.terminalAvailable, false);

  owner.taskSnapshot = { ...owner.taskSnapshot, task: canonical };
  const loadedHeader = owner.headerSnapshot(owner.presentedSurface());
  assert.equal(loadedHeader.surface, "review");
  assert.equal(loadedHeader.summary.task, canonical);
  assert.equal(loadedHeader.summary.canonicalTaskAvailable, true);
  assert.equal(loadedHeader.summary.archiveBlockedByActive, true);
  assert.equal(loadedHeader.repositoryAvailable, true);
  assert.equal(loadedHeader.terminalAvailable, true);
});

test("only uses a listed Task while the route still identifies it and the Task is present", () => {
  const managed = { threadId: "thread-a", title: "Notes" };
  const owner = taskOwner({
    taskRoute: { threadId: "thread-a" },
    taskSnapshot: { task: null },
    managedTask: managed,
    managedTaskRepository: false,
  });
  const listed = owner.headerSnapshot(owner.presentedSurface());
  assert.equal(listed.summary.task, managed);
  assert.equal(listed.listedRepository, false);

  owner.taskSnapshot = { absent: true, task: null };
  assert.equal(owner.headerSnapshot(owner.presentedSurface()), null);

  owner.taskSnapshot = { task: { ...managed, cwdPath: "Documents/notes", worktree: null } };
  const loaded = owner.headerSnapshot(owner.presentedSurface());
  assert.equal(loaded.repositoryAvailable, false);
  assert.equal(loaded.terminalAvailable, true);

  owner.taskRoute = { threadId: "thread-b" };
  assert.equal(owner.headerSnapshot(owner.presentedSurface()), null);
});

test("tells the floating conversation whether Task Detail's record has the Task unseen", () => {
  const snapshots = [];
  const owner = taskOwner({
    rebindSharedDomainContext() {},
    draw() {},
    syncHeaderVisibility() {},
    taskDetail: { value: { reconcileVisibleSurface() {} } },
    taskRoute: { threadId: "thread-a", review: true },
    taskSnapshot: { task: { threadId: "thread-a", unseen: true } },
    managedTask: { threadId: "thread-a", title: "Listed", unseen: false },
    activeSurface: () => "review",
    presentation: "code",
    floatingConversation: { value: { setSnapshot: (snapshot) => snapshots.push(snapshot) } },
  });

  // Task Detail's record decides, as it does for the header; the list's row
  // does not.
  detailLayout.syncTaskPresentation.call(owner);
  owner.taskSnapshot = { task: { threadId: "thread-a", unseen: false } };
  owner.managedTask = { ...owner.managedTask, unseen: true };
  detailLayout.syncTaskPresentation.call(owner);
  // Another Task's record says nothing about the Task now open.
  owner.taskSnapshot = { task: { threadId: "thread-b", unseen: true } };
  detailLayout.syncTaskPresentation.call(owner);

  assert.deepEqual(
    snapshots.map(({ unseen }) => unseen),
    [true, false, false],
  );
});

test("a Section file route removes the repository prefix once and rejects parent segments", () => {
  let requestedRoute;
  const owner = elementStandIn(detailLayout, {
    subjectKind: "section",
    section: { id: "section-a", name: "src" },
    dispatchEvent(event) {
      requestedRoute = event.detail.route;
      return true;
    },
  });

  owner.requestRepositoryRoute("git", { kind: "compare", path: "src/src/example.rs" });
  assert.equal(requestedRoute.path, "src/example.rs");

  owner.requestRepositoryRoute("git", { kind: "compare", path: "src/../example.rs" });
  assert.equal(requestedRoute.path, "");
});

test("the header toggle requests the Task terminal and the page returns Detail to its Review", () => {
  const requested = [];
  const activations = [];
  const reviewRoute = { kind: "tasks", threadId: "thread-a", review: true, path: "planner.rs" };
  const page = { activate: (options) => activations.push(options) };
  const owner = taskOwner({
    hidden: false,
    performUpdate() {},
    taskRoute: reviewRoute,
    taskSnapshot: { task: { threadId: "thread-a", cwdPath: "projects/app" } },
    floatingConversation: { value: null },
    taskDetail: { value: null },
    terminalPage: { value: page },
    dispatchEvent: (event) => requested.push(event.detail.route),
  });

  assert.equal(owner.toggleTerminal(), true);
  assert.deepEqual(requested, [{ kind: "tasks", threadId: "thread-a", terminal: true }]);
  owner.prepare("thread-a", { route: requested[0] });
  owner.activateTerminal();
  assert.deepEqual(activations, [{
    subject: { kind: "task", id: "thread-a" }, cwd: "projects/app", mode: "take",
  }]);

  owner.terminalLeave({ target: page, stopPropagation() {} });
  assert.deepEqual(requested.at(-1), reviewRoute);
  owner.prepare("thread-a", { route: reviewRoute });
  owner.terminalLeave({ target: page, stopPropagation() {} });
  assert.equal(requested.length, 2);
});

test("leaving Detail before the terminal opens lets a later visit resume it", () => {
  const requested = [];
  const activations = [];
  const owner = taskOwner({
    hidden: false,
    hasUpdated: true,
    performUpdate() {},
    taskRoute: { kind: "tasks", threadId: "thread-a" },
    taskSnapshot: { task: { threadId: "thread-a", cwdPath: "projects/app" } },
    taskDetail: { value: null },
    floatingConversation: { value: null },
    terminalPage: { value: { activate: ({ mode }) => activations.push(mode), deactivate() {} } },
    deactivateSharedChildren() {},
    dispatchEvent: (event) => requested.push(event.detail.route),
  });

  owner.toggleTerminal();
  owner.deactivate();
  owner.prepare("thread-a", { route: requested[0] });
  owner.activateTerminal();
  assert.deepEqual(activations, ["resume"]);
});

test("a hidden Detail or a Task without a writable directory cannot open its terminal", () => {
  const requested = [];
  const owner = taskOwner({
    hidden: true,
    performUpdate() {},
    taskSnapshot: { task: { threadId: "thread-a", cwdPath: "projects/app" } },
    dispatchEvent: (event) => requested.push(event.detail.route),
  });

  assert.equal(owner.toggleTerminal(), false);
  owner.hidden = false;
  owner.taskSnapshot.workspaceAccess = { mode: "readOnly" };
  assert.equal(owner.toggleTerminal(), false);
  owner.taskSnapshot = { task: { threadId: "thread-a", cwdPath: "" } };
  assert.equal(owner.toggleTerminal(), false);
  assert.deepEqual(requested, []);
});

test("a lost terminal socket reports the Detail transport as unavailable", () => {
  let surface = "terminal";
  let terminal = "ready";
  const owner = {
    subjectKind: "task",
    presentedSurface: () => surface,
    terminalPage: {
      get value() {
        return { transportState: terminal };
      },
    },
    taskDetail: { value: { streamState: "reconnecting" } },
  };
  const streamState = () =>
    Object.getOwnPropertyDescriptor(detailLayout, "streamState").get.call(owner);

  assert.equal(streamState(), "reconnecting");
  terminal = "unavailable";
  assert.equal(streamState(), "unavailable");
  owner.subjectKind = "section";
  terminal = "ready";
  assert.equal(streamState(), "ready");
  surface = "new";
  assert.equal(streamState(), "inactive");
});
