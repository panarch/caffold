import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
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
  const owner = {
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
    floatingConversationActionHints: detailLayout.floatingConversationActionHints,
    openFloatingConversation: detailLayout.openFloatingConversation,
  };

  assert.deepEqual(detailLayout.actionHintScope.call(owner), {
    blocked: false,
    targets: [viewTarget, taskTarget],
    mutationRoots: [viewRoot, taskRoot],
    scrollRoots: [],
  });
  assert.equal(taskScopeCalls, 1);
  assert.equal(sectionScopeCalls, 0);

  task.loading = true;
  assert.deepEqual(detailLayout.actionHintScope.call(owner), {
    blocked: true,
    targets: [viewTarget, taskTarget],
    mutationRoots: [viewRoot, taskRoot],
    scrollRoots: [],
  });
  assert.equal(taskScopeCalls, 2);

  surface = "review";
  assert.deepEqual(detailLayout.actionHintScope.call(owner), {
    blocked: false,
    targets: [viewTarget, reviewTarget],
    mutationRoots: [viewRoot],
    scrollRoots: [],
  });
  assert.equal(taskScopeCalls, 2);

  owner.subjectKind = "section";
  surface = "new";
  assert.deepEqual(detailLayout.actionHintScope.call(owner), {
    blocked: false,
    targets: [viewTarget, sectionTarget],
    mutationRoots: [viewRoot, sectionRoot],
    scrollRoots: [],
  });
  assert.equal(taskScopeCalls, 2);
  assert.equal(sectionScopeCalls, 1);

  section.hidden = true;
  assert.deepEqual(detailLayout.actionHintScope.call(owner), {
    blocked: false,
    targets: [viewTarget],
    mutationRoots: [viewRoot],
    scrollRoots: [],
  });
  assert.equal(sectionScopeCalls, 1);

  surface = "git";
  assert.deepEqual(
    detailLayout.actionHintScope.call(owner).targets,
    [viewTarget, gitTarget],
  );
  surface = "github";
  assert.deepEqual(
    detailLayout.actionHintScope.call(owner).targets,
    [viewTarget, githubTarget],
  );
  surface = "terminal";
  assert.deepEqual(
    detailLayout.actionHintScope.call(owner).targets,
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
  const owner = {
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
    openFloatingConversation: detailLayout.openFloatingConversation,
  };

  assert.equal(detailLayout.scrollSurfaceScope.call(owner), surfaceScope);
  assert.deepEqual(detailLayout.keyboardNavigationContexts.call(owner), [modalContext]);
  surface = "review";
  assert.deepEqual(detailLayout.scrollSurfaceScope.call(owner).surfaces, []);
  assert.deepEqual(detailLayout.keyboardNavigationContexts.call(owner), []);
  surface = "conversation";
  task.loading = true;
  assert.deepEqual(detailLayout.scrollSurfaceScope.call(owner).surfaces, []);
  assert.deepEqual(detailLayout.keyboardNavigationContexts.call(owner), []);
});

test("deactivation closes the shared header and active surfaces", () => {
  const calls = [];
  const owner = {
    header: { value: { deactivate: () => calls.push("header") } },
    terminalPage: { value: { deactivate: () => calls.push("terminal") } },
    reviews: { deactivate: () => calls.push("review") },
    gitLayout: () => ({ deactivate: () => calls.push("git") }),
    githubLayout: () => ({ deactivate: () => calls.push("github") }),
    sectionActivationKey: "section",
    domainActivationPromise: Promise.resolve(),
  };

  detailLayout.deactivateSharedChildren.call(owner);

  assert.deepEqual(calls, [
    "header",
    "terminal",
    "review",
    "git",
    "github",
  ]);
  assert.equal(owner.sectionActivationKey, "");
  assert.equal(owner.domainActivationPromise, null);
});

test("delegates Scroll to each exact active Detail domain", () => {
  const surfaces = Object.fromEntries(
    ["review", "git", "github"].map((name) => [name, { id: name }]),
  );
  let surface = "review";
  const owner = {
    subjectKind: "task",
    hidden: false,
    subjectIdentity: () => ({ kind: "task", id: "thread-a" }),
    presentedSurface: () => surface,
    performUpdate() {},
    taskDetail: { value: null },
    reviews: { active: { scrollSurfaceScope: () => ({ surfaces: [surfaces.review] }) } },
    gitLayout: () => ({ scrollSurfaceScope: () => ({ surfaces: [surfaces.git] }) }),
    githubLayout: () => ({ scrollSurfaceScope: () => ({ surfaces: [surfaces.github] }) }),
    floatingConversation: { value: null },
    openFloatingConversation: detailLayout.openFloatingConversation,
  };
  for (const domain of ["review", "git", "github"]) {
    surface = domain;
    assert.deepEqual(detailLayout.scrollSurfaceScope.call(owner).surfaces, [surfaces[domain]]);
  }
  owner.hidden = true;
  assert.deepEqual(detailLayout.scrollSurfaceScope.call(owner).surfaces, []);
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
  const owner = {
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
    floatingConversationActionHints: detailLayout.floatingConversationActionHints,
    openFloatingConversation: detailLayout.openFloatingConversation,
  };

  assert.deepEqual(detailLayout.actionHintScope.call(owner).targets, [
    viewTarget,
    reviewTarget,
    buttonTarget,
  ]);
  assert.deepEqual(detailLayout.scrollSurfaceScope.call(owner).surfaces, [reviewScroll]);
  assert.deepEqual(detailLayout.keyboardNavigationContexts.call(owner), []);

  floating.open = true;
  assert.deepEqual(detailLayout.actionHintScope.call(owner).targets, [
    viewTarget,
    reviewTarget,
    buttonTarget,
    conversationTarget,
  ]);
  assert.deepEqual(detailLayout.scrollSurfaceScope.call(owner).surfaces, [
    reviewScroll,
    conversationScroll,
  ]);
  assert.deepEqual(detailLayout.keyboardNavigationContexts.call(owner), [modalContext]);

  // A conversation still loading in the card offers nothing yet.
  task.loading = true;
  assert.deepEqual(detailLayout.actionHintScope.call(owner).targets, [
    viewTarget,
    reviewTarget,
    buttonTarget,
  ]);
});

function taskOwner(state) {
  return Object.create(detailLayout, Object.getOwnPropertyDescriptors({
    subjectKind: "task",
    streamState: "ready",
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

test("the terminal toggle enters from any screen and returns to where it was", () => {
  const requested = [];
  const activations = [];
  let surface = "review";
  const reviewRoute = {
    kind: "tasks",
    threadId: "thread-a",
    review: true,
    reviewScope: "branch",
  };
  const owner = terminalOwner({
    subjectKind: "task",
    taskRoute: reviewRoute,
    taskSnapshot: { task: { threadId: "thread-a", cwdPath: "projects/app" } },
    activeSurface: () => surface,
    terminalPage: { value: { activate: (options) => activations.push(options) } },
    requestSubjectRoute: (route) => requested.push(route),
  });

  assert.equal(detailLayout.toggleTerminal.call(owner), true);
  assert.deepEqual(requested.at(-1), {
    kind: "tasks",
    threadId: "thread-a",
    terminal: true,
  });
  assert.equal(owner.pendingTerminalTake, "task:thread-a");

  // The terminal screen returns without asking for the terminal, whatever its
  // connection shows.
  surface = "terminal";
  assert.equal(detailLayout.toggleTerminal.call(owner), true);
  assert.deepEqual(requested.at(-1), reviewRoute);
  assert.deepEqual(activations, []);

  // Entered directly by a link, it returns to the Task's conversation.
  assert.equal(detailLayout.toggleTerminal.call(owner), true);
  assert.deepEqual(requested.at(-1), { kind: "tasks", threadId: "thread-a" });

  owner.taskSnapshot = { task: { threadId: "thread-a", cwdPath: "" } };
  assert.equal(detailLayout.toggleTerminal.call(owner), false);
});

test("a terminal that ended takes Detail back to where it was, only from its screen", () => {
  const requested = [];
  let surface = "terminal";
  const owner = terminalOwner({
    subjectKind: "task",
    taskSnapshot: { task: { threadId: "thread-a", cwdPath: "projects/app" } },
    activeSurface: () => surface,
    requestSubjectRoute: (route) => requested.push(route),
  });
  const reviewRoute = { kind: "tasks", threadId: "thread-a", review: true };
  owner.terminalReturnRoutes.set("task:thread-a", reviewRoute);

  detailLayout.leaveTerminal.call(owner);
  detailLayout.leaveTerminal.call(owner);
  surface = "review";
  detailLayout.leaveTerminal.call(owner);

  assert.deepEqual(requested, [
    reviewRoute,
    { kind: "tasks", threadId: "thread-a" },
  ]);
});

test("a Section's terminal toggle returns to its New Task screen", () => {
  const requested = [];
  let surface = "new";
  const owner = terminalOwner({
    subjectKind: "section",
    section: { id: "section-1", name: "notes" },
    sectionRoute: { sectionId: "section-1", sectionSurface: "new" },
    activeSurface: () => surface,
    requestSubjectRoute: (route) => requested.push(route),
  });

  detailLayout.toggleTerminal.call(owner);
  surface = "terminal";
  owner.terminalReturnRoutes.clear();
  detailLayout.toggleTerminal.call(owner);

  assert.deepEqual(requested, [
    { sectionId: "section-1", sectionSurface: "terminal" },
    { sectionId: "section-1" },
  ]);
});

test("the terminal opens with take only right after the toggle asked for it", () => {
  const activations = [];
  const owner = terminalOwner({
    subjectKind: "task",
    taskSnapshot: { task: { threadId: "thread-a", cwdPath: "projects/app" } },
    terminalPage: { value: { activate: (options) => activations.push(options.mode) } },
  });

  owner.pendingTerminalTake = "task:thread-a";
  detailLayout.activateTerminal.call(owner);
  detailLayout.activateTerminal.call(owner);
  owner.pendingTerminalTake = "task:thread-a";
  detailLayout.keepTerminalTakeFor.call(owner, "task:thread-a");
  detailLayout.activateTerminal.call(owner);
  owner.pendingTerminalTake = "task:thread-a";
  detailLayout.keepTerminalTakeFor.call(owner, "");
  detailLayout.activateTerminal.call(owner);

  assert.deepEqual(activations, ["take", "resume", "take", "resume"]);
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

function terminalOwner(fields) {
  const owner = {
    hidden: false,
    terminalReturnRoutes: new Map(),
    pendingTerminalTake: "",
    performUpdate() {},
    subjectIdentity: detailLayout.subjectIdentity,
    terminalDirectory: detailLayout.terminalDirectory,
    subjectHomeRoute: detailLayout.subjectHomeRoute,
    leaveTerminal: detailLayout.leaveTerminal,
    ...fields,
  };
  return owner;
}
