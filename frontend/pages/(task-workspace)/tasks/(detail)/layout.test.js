import assert from "node:assert/strict";
import test, { after } from "node:test";
import { DetailSubject } from "./layout/subject.js";
import { TerminalNavigation } from "./layout/terminal-navigation.js";

import {
  elementStandIn,
  installCustomElementUnitRegistry,
} from "../../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./layout.js");
const { RepositorySurfaces } = await import("./layout/repository-surfaces.js");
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
    subject: {
      get identityKey() { return owner.subjectKind + ":subject-a"; },
      get presentedSurface() { return surface; },
    },
    botHeader: { value: null },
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
    repositories: {
      git: { actionHintScope: () => ({ targets: [gitTarget] }) },
      github: { actionHintScope: () => ({ targets: [githubTarget] }) },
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

  task.hidden = true;
  const hiddenTaskHints = owner.actionHintScope();
  assert.equal(hiddenTaskHints.blocked, false);
  assert.deepEqual(hiddenTaskHints.targets, [viewTarget]);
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
  const browserScope = { surfaces: [{ id: "address", axes: ["horizontal"] }] };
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
    subject: { identityKey: "task:thread-a", get presentedSurface() { return surface; } },
    taskDetail: { value: task },
    browserPage: { value: { scrollSurfaceScope: () => browserScope } },
    botHeader: { value: null },
    header: { value: null },
    reviews: { active: null },
    floatingConversation: { value: null },
  });

  assert.equal(owner.scrollSurfaceScope(), surfaceScope);
  assert.deepEqual(owner.keyboardNavigationContexts(), [modalContext]);

  surface = "browser";
  assert.equal(owner.scrollSurfaceScope(), browserScope);

  owner.floatingConversation.value = { open: true };
  assert.deepEqual(owner.scrollSurfaceScope().surfaces, [
    ...browserScope.surfaces,
    ...surfaceScope.surfaces,
  ]);

  owner.floatingConversation.value.open = false;
  surface = "review";
  assert.deepEqual(owner.scrollSurfaceScope().surfaces, []);
  assert.deepEqual(owner.keyboardNavigationContexts(), []);

  surface = "conversation";
  task.loading = true;
  assert.deepEqual(owner.scrollSurfaceScope().surfaces, []);
  assert.deepEqual(owner.keyboardNavigationContexts(), []);
});

test("Section New supplies its own keyboard and Scroll scopes while a retained Task is loading", () => {
  const subject = new DetailSubject();
  subject.selectSection({ id: "src", name: "src" });
  const headerContext = { id: "detail-header" };
  const sectionContext = { id: "section-composer" };
  const sectionScroll = { surfaces: [{ id: "section-form" }] };
  const section = {
    hidden: false,
    scrollSurfaceScope: () => sectionScroll,
    keyboardNavigationContexts: () => [sectionContext],
  };
  const owner = elementStandIn(detailLayout, {
    subject,
    botHeader: { value: null },
    header: { value: { keyboardNavigationContexts: () => [headerContext] } },
    taskDetail: { value: { loading: true } },
    sectionDetail: { value: section },
    floatingConversation: { value: null },
  });

  assert.deepEqual(owner.keyboardNavigationContexts(), [headerContext, sectionContext]);
  assert.equal(owner.scrollSurfaceScope(), sectionScroll);

  section.hidden = true;
  assert.deepEqual(owner.keyboardNavigationContexts(), [headerContext]);
  assert.deepEqual(owner.scrollSurfaceScope().surfaces, []);
});

test("keeps the open conversation scrollable while Review attaches and excludes it in the terminal", () => {
  const conversationScroll = { id: "conversation" };
  const owner = elementStandIn(detailLayout, {
    subject: new DetailSubject(),
    reviews: { active: null },
    taskDetail: { value: {
      loading: false,
      scrollSurfaceScope: () => ({ surfaces: [conversationScroll] }),
    } },
    terminalPage: { value: {} },
    floatingConversation: { value: { open: true } },
  });

  owner.subject.selectTask("thread-a", { kind: "tasks", review: true });
  owner.subject.observeTask({ threadId: "thread-a", task: { threadId: "thread-a" } });
  assert.deepEqual(owner.scrollSurfaceScope().surfaces, [conversationScroll]);

  owner.subject.selectTask("thread-a", { kind: "tasks", terminal: true });
  assert.deepEqual(owner.scrollSurfaceScope().surfaces, []);
});

test("deactivation closes the shared header and active surfaces", () => {
  const calls = [];
  const owner = {
    botHeader: { value: null },
    header: { value: { deactivate: () => calls.push("header") } },
    terminalPage: { value: { deactivate: () => calls.push("terminal") } },
    reviews: { deactivate: () => calls.push("review") },
    repositories: { deactivate: () => calls.push("repositories") },
  };

  detailLayout.deactivateSharedChildren.call(owner);

  assert.deepEqual(calls, [
    "header",
    "terminal",
    "review",
    "repositories",
  ]);
});

test("delegates Scroll to the presented layout across Task and Section routes", () => {
  const owner = elementStandIn(detailLayout, {
    subject: new DetailSubject(),
    hidden: false,
    taskDetail: { value: { loading: true } },
    reviews: { active: {
      scrollSurfaceScope: () => ({ surfaces: [{ id: "review-tree" }] }),
    } },
    repositories: {
      git: { scrollSurfaceScope: () => ({ surfaces: [{ id: "compare-tree" }] }) },
      github: { scrollSurfaceScope: () => ({ surfaces: [{ id: "pull-list" }] }) },
    },
    floatingConversation: { value: null },
  });
  owner.subject.selectTask("thread-a", { kind: "tasks", review: true });
  assert.deepEqual(owner.scrollSurfaceScope().surfaces, []);

  owner.subject.observeTask({ threadId: "thread-a", task: { threadId: "thread-a" } });
  owner.taskDetail.value.loading = false;
  assert.deepEqual(owner.scrollSurfaceScope().surfaces, [{ id: "review-tree" }]);

  owner.subject.selectTask("thread-a", { kind: "compare" });
  assert.deepEqual(owner.scrollSurfaceScope().surfaces, [{ id: "compare-tree" }]);

  owner.subject.selectSection({ id: "section-a" }, { sectionSurface: "github", sectionTool: "pulls" });
  assert.deepEqual(owner.scrollSurfaceScope().surfaces, [{ id: "pull-list" }]);

  owner.hidden = true;
  assert.deepEqual(owner.scrollSurfaceScope().surfaces, []);
});

test("floats the conversation over a Task's file screens and Browser view", () => {
  const owner = {
    subjectKind: "task",
    presentation: "code",
    subject: { presentedSurface: "review" },
  };
  const presentation = () => detailLayout.conversationPresentation.call(owner);

  assert.equal(presentation(), "floating");

  owner.subject.presentedSurface = "git";
  assert.equal(presentation(), "floating");

  owner.subject.presentedSurface = "github";
  assert.equal(presentation(), "floating");

  owner.subject.presentedSurface = "terminal";
  assert.equal(presentation(), "hidden");

  owner.subject.presentedSurface = "browser";
  assert.equal(presentation(), "floating");

  owner.subject.presentedSurface = "git";
  owner.presentation = "reading";
  assert.equal(presentation(), "hidden");

  owner.subject.presentedSurface = "conversation";
  assert.equal(presentation(), "docked");

  owner.subjectKind = "section";
  owner.subject.presentedSurface = "review";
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
  const headerContext = { id: "detail-header" };
  const reviewContext = { id: "review-context" };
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
    subject: { identityKey: "task:thread-a", presentedSurface: "review" },
    botHeader: { value: null },
    header: { value: {
      actionHintScope: () => ({ targets: [viewTarget] }),
      keyboardNavigationContexts: () => [headerContext],
    } },
    taskDetail: { value: task },
    reviews: { active: {
      actionHintScope: () => ({ targets: [reviewTarget] }),
      scrollSurfaceScope: () => ({ surfaces: [reviewScroll] }),
      keyboardNavigationContexts: () => [reviewContext],
    } },
    floatingConversation: { value: floating },
  });

  assert.deepEqual(owner.actionHintScope().targets, [
    viewTarget,
    reviewTarget,
    buttonTarget,
  ]);
  assert.deepEqual(owner.scrollSurfaceScope().surfaces, [reviewScroll]);
  assert.deepEqual(owner.keyboardNavigationContexts(), [headerContext, reviewContext]);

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
  assert.deepEqual(owner.keyboardNavigationContexts(), [headerContext, reviewContext, modalContext]);

  // A conversation still loading in the card offers nothing yet.
  task.loading = true;
  assert.deepEqual(owner.actionHintScope().targets, [
    viewTarget,
    reviewTarget,
    buttonTarget,
  ]);
  assert.deepEqual(owner.scrollSurfaceScope().surfaces, [reviewScroll]);
  assert.deepEqual(owner.keyboardNavigationContexts(), [headerContext, reviewContext]);
});

function taskOwner(state) {
  return Object.create(detailLayout, Object.getOwnPropertyDescriptors({
    subject: new DetailSubject(),
    streamState: "ready",
    terminalNavigation: new TerminalNavigation(),
    selectedTaskContextPath: () => "",
    reviews: { active: null },
    ...state,
  }));
}

test("opening a Task presents its published snapshot once before activating Review", async () => {
  const calls = [];
  const detail = { task: { threadId: "thread-a", title: "Loaded A", cwdPath: "src" } };
  const snapshot = { threadId: "thread-a", task: detail.task };
  const child = {
    async open() {
      owner.taskSubjectSnapshot({ target: this, detail: snapshot, stopPropagation() {} });
      return detail;
    },
    reconcileVisibleSurface: () => calls.push("viewport"),
  };
  const owner = taskOwner({
    performUpdate() {},
    taskDetail: { value: child },
    floatingConversation: { value: null },
    botHeader: { value: null },
    header: { value: null },
    terminalPage: { value: null },
    repositories: new RepositorySurfaces({ value: null }, { value: null }),
    reviews: { show: () => ({
      setDetailContext: ({ identity, path }) => calls.push([identity.id, path]),
    }) },
    draw() {
      calls.push(this.headerSnapshot(this.subject.presentedSurface).summary.task.title);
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
        owner.taskSubjectSnapshot({ target: this, detail: { threadId: "thread-a", task: null }, stopPropagation() {} });
      },
      reconcileVisibleSurface: () => calls.push("departing Task"),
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
    botHeader: { value: null },
    header: { value: null },
    terminalPage: { value: null },
    reviews: { deactivate() {} },
    repositories: new RepositorySurfaces({ value: null }, { value: null }),
  });

  const openingTask = owner.open("thread-a");
  const section = { id: "section-b", name: "notes" };
  assert.equal(await owner.openSection(section, { sectionSurface: "new" }), section);
  assert.deepEqual(calls, ["section-b"]);

  pendingTask.resolve(null);
  assert.equal(await openingTask, null);
  assert.deepEqual(calls, ["section-b"]);
});

test("binds the created Task before handing off its first prompt and keeps it when the URL opens", () => {
  const created = { threadId: "new", task: { threadId: "new", title: "Created" } };
  const submission = { submissionId: "first", prompt: "Start here" };
  const calls = [];
  const child = {
    adoptCreatedDetail(detail, input) {
      assert.deepEqual(owner.subject.identity, { kind: "task", id: "new" });
      assert.equal(detail, created);
      assert.equal(input, submission);
      owner.taskSubjectSnapshot({ target: this, detail, stopPropagation() {} });
      return true;
    },
    prepare() { calls.push("prepare"); },
  };
  const owner = taskOwner({
    performUpdate() {},
    taskDetail: { value: child },
    floatingConversation: { value: null },
    syncTaskPresentation() { calls.push(this.subject.canonicalTask.title); },
    activateSharedSurface() { calls.push(this.subject.presentedSurface); },
  });
  owner.subject.selectTask("previous", { kind: "tasks", review: true });
  assert.equal(owner.adoptCreatedDetail({ threadId: "other", task: created.task }, submission), false);
  assert.equal(owner.subject.identityKey, "task:previous");
  assert.equal(owner.adoptCreatedDetail(created, submission), true);
  assert.deepEqual(calls, ["Created", "conversation"]);
  owner.prepare("new", { route: { kind: "tasks", threadId: "new", review: true } });
  assert.equal(owner.subject.canonicalTask, created.task);
  assert.equal(owner.subject.presentedSurface, "review");
  assert.deepEqual(calls, ["Created", "conversation", "prepare"]);
});

test("releasing a Task rejects the snapshot its child publishes during deactivation", () => {
  const calls = [];
  const child = {
    deactivate(options) {
      assert.equal(options.retainComposerDom, true);
      owner.taskSubjectSnapshot({ target: this, detail: { threadId: "a", task: null }, stopPropagation() {} });
    },
  };
  const owner = taskOwner({
    hasUpdated: true,
    requestUpdate() {},
    taskDetail: { value: child },
    floatingConversation: { value: null },
    deactivateSharedChildren() { calls.push("deactivate"); },
    syncTaskPresentation() { calls.push("draw"); },
    activateSharedSurface() { calls.push("activate"); },
  });
  owner.subject.selectTask("a", { kind: "compare" });
  owner.subject.observeTask({ threadId: "a", task: { threadId: "a" } });
  owner.deactivate({ retainComposerDom: true });
  assert.deepEqual(calls, ["deactivate"]);
  assert.equal(owner.subject.identity, null);
  assert.equal(owner.hasSelectedDetail(), false);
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
  const owner = taskOwner();
  owner.subject.selectTask("thread-a", { kind: "tasks", review: true });
  owner.subject.observeTask({ threadId: "thread-a", task: null, transportState: "unavailable" });
  owner.subject.setListedTask({ task: managed, repository: true, pinned: true });
  const listedHeader = owner.headerSnapshot(owner.subject.presentedSurface);
  assert.equal(listedHeader.surface, "conversation");
  assert.equal(listedHeader.summary.task, managed);
  assert.equal(listedHeader.summary.canonicalTaskAvailable, false);
  assert.equal(listedHeader.summary.archiveBlockedByWork, false);
  assert.equal(listedHeader.summary.pinned, true);
  assert.equal(listedHeader.listedRepository, true);
  assert.equal(listedHeader.repositoryAvailable, false);
  assert.equal(listedHeader.terminalAvailable, false);

  owner.subject.observeTask({ threadId: "thread-a", task: canonical });
  const loadedHeader = owner.headerSnapshot(owner.subject.presentedSurface);
  assert.equal(loadedHeader.surface, "review");
  assert.equal(loadedHeader.summary.task, canonical);
  assert.equal(loadedHeader.summary.canonicalTaskAvailable, true);
  assert.equal(loadedHeader.summary.archiveBlockedByWork, true);
  assert.equal(loadedHeader.repositoryAvailable, true);
  assert.equal(loadedHeader.terminalAvailable, true);
});

test("only uses a listed Task while the route still identifies it and the Task is present", () => {
  const managed = { threadId: "thread-a", title: "Notes" };
  const owner = taskOwner();
  owner.subject.selectTask("thread-a");
  owner.subject.setListedTask({ task: managed, repository: false, pinned: false });
  const listed = owner.headerSnapshot(owner.subject.presentedSurface);
  assert.equal(listed.summary.task, managed);
  assert.equal(listed.listedRepository, false);

  owner.subject.observeTask({ threadId: "thread-a", absent: true, task: null });
  assert.equal(owner.headerSnapshot(owner.subject.presentedSurface), null);

  owner.subject.observeTask({ threadId: "thread-a", absent: false, task: { ...managed, cwdPath: "Documents/notes", worktree: null } });
  const loaded = owner.headerSnapshot(owner.subject.presentedSurface);
  assert.equal(loaded.repositoryAvailable, false);
  assert.equal(loaded.terminalAvailable, true);

  owner.subject.selectTask("thread-b");
  assert.equal(owner.headerSnapshot(owner.subject.presentedSurface), null);
});

test("tells the floating conversation whether Task Detail's record has the Task unseen", () => {
  const snapshots = [];
  const owner = taskOwner({
    syncRepositoryContext() {},
    draw() {},
    syncHeaderVisibility() {},
    taskDetail: { value: { reconcileVisibleSurface() {} } },
    presentation: "code",
    floatingConversation: { value: { setSnapshot: (snapshot) => snapshots.push(snapshot) } },
  });

  // Task Detail's record decides, as it does for the header; the list's row
  // does not.
  owner.subject.selectTask("thread-a", { kind: "tasks", review: true });
  owner.subject.observeTask({ threadId: "thread-a", task: { threadId: "thread-a", unseen: true } });
  owner.subject.setListedTask({ task: { threadId: "thread-a", unseen: false }, repository: false, pinned: false });
  detailLayout.syncTaskPresentation.call(owner);
  owner.subject.observeTask({ threadId: "thread-a", task: { threadId: "thread-a", unseen: false } });
  owner.subject.setListedTask({ task: { threadId: "thread-a", unseen: true }, repository: false, pinned: false });
  detailLayout.syncTaskPresentation.call(owner);
  // Another Task's record says nothing about the Task now open.
  owner.subject.observeTask({ threadId: "thread-b", task: { threadId: "thread-b", unseen: true } });
  detailLayout.syncTaskPresentation.call(owner);

  assert.deepEqual(
    snapshots.map(({ unseen }) => unseen),
    [true, false, false],
  );
});

test("only the current Git child can request navigation to a Section file", () => {
  const requests = [];
  const git = { contains: (node) => node === git };
  const owner = elementStandIn(detailLayout, {
    subject: new DetailSubject(),
    repositories: { git },
    dispatchEvent: (event) => requests.push(event.detail),
  });
  owner.subject.selectSection({ id: "section-a", name: "src", repository: true });
  const detail = { route: { kind: "compare", path: "src/lib.rs" } };
  owner.handleGitRouteIntent({ target: {}, detail, stopPropagation() {} });
  assert.equal(requests.length, 0);

  owner.handleGitRouteIntent({ target: git, detail, stopPropagation() {} });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].type, "domain-route");
  assert.equal(requests[0].route.sectionId, "section-a");
  assert.equal(requests[0].route.path, "lib.rs");
});

test("a retained Section shortcut cannot open GitHub for a Task with the same ID", () => {
  const requests = [];
  const section = { contains: (node) => node === section };
  const owner = elementStandIn(detailLayout, {
    subject: new DetailSubject(),
    sectionDetail: { value: section },
    dispatchEvent: (event) => requests.push(event.detail.route),
  });
  const event = { target: section, detail: { type: "open-github", kind: "pulls" }, stopPropagation() {} };
  owner.subject.selectSection({ id: "shared", name: "repo", repository: true });
  owner.handleSectionDetailIntent(event);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].sectionId, "shared");
  assert.equal(requests[0].sectionTool, "pulls");

  owner.subject.selectTask("shared");
  owner.handleSectionDetailIntent(event);
  assert.equal(requests.length, 1);
});

test("the header toggle requests the Task terminal and the page returns Detail to its Review", () => {
  const requested = [];
  const activations = [];
  const reviewRoute = { kind: "tasks", threadId: "thread-a", review: true, path: "planner.rs" };
  const page = { activate: (options) => activations.push(options) };
  const owner = taskOwner({
    hidden: false,
    performUpdate() {},
    floatingConversation: { value: null },
    taskDetail: { value: null },
    terminalPage: { value: page },
    dispatchEvent: (event) => requested.push(event.detail.route),
  });

  owner.subject.selectTask("thread-a", reviewRoute);
  owner.subject.observeTask({ threadId: "thread-a", task: { threadId: "thread-a", cwdPath: "projects/app" } });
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
    requestUpdate() {},
    taskDetail: { value: null },
    floatingConversation: { value: null },
    terminalPage: { value: { activate: ({ mode }) => activations.push(mode), deactivate() {} } },
    deactivateSharedChildren() {},
    dispatchEvent: (event) => requested.push(event.detail.route),
  });

  owner.subject.selectTask("thread-a");
  const snapshot = { threadId: "thread-a", task: { threadId: "thread-a", cwdPath: "projects/app" } };
  owner.subject.observeTask(snapshot);
  owner.toggleTerminal();
  owner.deactivate();
  owner.prepare("thread-a", { route: requested[0] });
  owner.subject.observeTask(snapshot);
  owner.activateTerminal();
  assert.deepEqual(activations, ["resume"]);
});

test("a hidden Detail or a Task without a writable directory cannot open its terminal", () => {
  const requested = [];
  const owner = taskOwner({
    hidden: true,
    performUpdate() {},
    dispatchEvent: (event) => requested.push(event.detail.route),
  });

  owner.subject.selectTask("thread-a");
  const task = { threadId: "thread-a", cwdPath: "projects/app" };
  owner.subject.observeTask({ threadId: "thread-a", task });
  assert.equal(owner.toggleTerminal(), false);
  owner.hidden = false;
  owner.subject.observeTask({ threadId: "thread-a", task, workspaceAccess: { mode: "readOnly" } });
  assert.equal(owner.toggleTerminal(), false);
  owner.subject.observeTask({ threadId: "thread-a", task: { ...task, cwdPath: "" } });
  assert.equal(owner.toggleTerminal(), false);
  assert.deepEqual(requested, []);
});

test("a lost terminal socket reports the Detail transport as unavailable", () => {
  let surface = "terminal";
  let terminal = "ready";
  const owner = {
    subjectKind: "task",
    subject: { get presentedSurface() { return surface; } },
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

test("marks an open Integrated Review or Git file, whose heading a phone puts in the header's place", async (t) => {
  const { parseRoute } = await import("#app/navigation-routes.js");
  const previousWindow = globalThis.window;
  globalThis.window = { location: { origin: "http://caffold.test" } };
  t.after(() => {
    globalThis.window = previousWindow;
  });
  const attributes = new Set();
  const owner = Object.assign(Object.create(detailLayout), {
    subject: { route: null },
    terminalPage: { value: null },
    hasAttribute: (name) => attributes.has(name),
    toggleAttribute: (name, on) => (on ? attributes.add(name) : attributes.delete(name)),
    dispatchEvent() {},
  });
  const fileOpen = (url, surface) => {
    owner.subject.route = parseRoute(url);
    detailLayout.syncHeaderVisibility.call(owner, surface);
    return owner.fileOpen;
  };

  assert.equal(fileOpen("/tasks/thread-a/review?file=src%2Flib.rs", "review"), true);
  assert.equal(fileOpen("/tasks/thread-a/review", "review"), false);
  assert.equal(fileOpen("/tasks/thread-a/git/log?sha=abcdef&file=src%2Flib.rs", "git"), true);
  assert.equal(fileOpen("/tasks/thread-a/git/log?sha=abcdef", "git"), false);
  assert.equal(
    fileOpen("/?section=section-a&surface=git&tool=compare&base=main&head=topic&file=a.rs", "git"),
    true,
  );
  // A Pull Request's file keeps the header.
  assert.equal(
    fileOpen("/tasks/thread-a/github/pulls/7/files?file=src%2Flib.rs", "github"),
    false,
  );
});
