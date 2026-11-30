import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../../tests/support/custom-element-unit.js";

const registry = installCustomElementUnitRegistry();
await import("./layout.js");
const tasksPage = registry.element("caffold-tasks-page").prototype;
after(() => registry.restore());

test("retries foreground failures from the shared list and the current detail", async () => {
  const listError = new Error("list unavailable");
  const detailError = new Error("detail unavailable");
  for (const scenario of [
    { navigate: false, failList: false, expected: { retry: true, error: detailError } },
    { navigate: true, failList: false, expected: { retry: false } },
    { navigate: true, failList: true, expected: { retry: true, error: listError } },
  ]) {
    const list = Promise.withResolvers();
    const detail = Promise.withResolvers();
    let current = true;
    const recovery = tasksPage.recoverForeground.call({
      view: "detail",
      taskStoreOperationsBlocked: () => false,
      taskNavigator: () => ({ recoverForeground: () => list.promise }),
      taskDetail: () => ({ recoverForeground: () => detail.promise }),
    }, { isDetailCurrent: () => current });

    current = !scenario.navigate;
    detail.reject(detailError);
    if (scenario.failList) {
      list.reject(listError);
    } else {
      list.resolve();
    }
    assert.deepEqual(await recovery, scenario.expected);
  }
});

test("combines Navigator with only the active direct-child surface", () => {
  const navigatorTarget = { id: "navigator" };
  const newTarget = { id: "new" };
  const detailTarget = { id: "detail" };
  const recoveryTarget = { id: "recovery" };
  const navigatorRoot = {};
  const newRoot = {};
  const detailRoot = {};
  const recoveryRoot = {};
  let newCalls = 0;
  let detailCalls = 0;
  const navigatorOwner = {
    visible: true,
    getClientRects() {
      return this.visible ? [{}] : [];
    },
    actionHintScope: () => ({
      targets: [navigatorTarget],
      mutationRoots: [navigatorRoot],
      scrollRoots: [],
    }),
  };
  const owner = {
    visible: true,
    view: "new",
    getClientRects() {
      return this.visible ? [{}] : [];
    },
    performUpdate() {},
    taskNavigator() {
      return navigatorOwner;
    },
    taskNew: {
      value: {
        hidden: false,
        getClientRects: () => [{}],
        actionHintScope() {
          newCalls += 1;
          return {
            targets: [newTarget],
            mutationRoots: [newRoot],
            scrollRoots: [],
          };
        },
      },
    },
    taskDetail() {
      return {
        hidden: false,
        getClientRects: () => [{}],
        actionHintScope() {
          detailCalls += 1;
          return {
            blocked: true,
            targets: [detailTarget],
            mutationRoots: [detailRoot],
            scrollRoots: [],
          };
        },
      };
    },
    taskRecovery: {
      value: {
        hidden: false,
        getClientRects: () => [{}],
        actionHintScope: () => ({
          targets: [recoveryTarget],
          mutationRoots: [recoveryRoot],
          scrollRoots: [],
        }),
      },
    },
    taskStoreRecoveryVisible: () => false,
    activeDirectSurfaceOwners() {
      return tasksPage.activeDirectSurfaceOwners.call(this);
    },
  };

  assert.deepEqual(tasksPage.actionHintScope.call(owner), {
    blocked: false,
    targets: [navigatorTarget, newTarget],
    mutationRoots: [navigatorRoot, newRoot],
    scrollRoots: [],
  });
  assert.equal(newCalls, 1);
  assert.equal(detailCalls, 0);

  owner.view = "detail";
  assert.deepEqual(tasksPage.actionHintScope.call(owner), {
    blocked: true,
    targets: [navigatorTarget, detailTarget],
    mutationRoots: [navigatorRoot, detailRoot],
    scrollRoots: [],
  });
  assert.equal(newCalls, 1);
  assert.equal(detailCalls, 1);

  owner.view = "recovery";
  assert.deepEqual(tasksPage.actionHintScope.call(owner), {
    blocked: false,
    targets: [navigatorTarget, recoveryTarget],
    mutationRoots: [navigatorRoot, recoveryRoot],
    scrollRoots: [],
  });
  assert.equal(newCalls, 1);
  assert.equal(detailCalls, 1);

  owner.view = "new";
  owner.visible = false;
  assert.deepEqual(
    tasksPage.actionHintScope.call(owner).targets,
    [navigatorTarget],
  );
  assert.equal(newCalls, 1);

  owner.visible = true;
  navigatorOwner.visible = false;
  assert.deepEqual(
    tasksPage.actionHintScope.call(owner).targets,
    [newTarget],
  );
  assert.equal(newCalls, 2);
});

test("composes Scroll surfaces and keyboard contexts only from active owners", () => {
  const navigatorSurface = { id: "task-list" };
  const detailSurface = { id: "conversation" };
  const newSurface = { id: "new-task" };
  const navigatorContext = { id: "reorder" };
  const imageContext = { id: "image-preview" };
  const modalContext = { id: "current-plan" };
  const newContext = { id: "new-model" };
  const navigator = {
    getClientRects: () => [{}],
    scrollSurfaceScope: () => ({ surfaces: [navigatorSurface] }),
    keyboardNavigationContexts: () => [navigatorContext],
  };
  const detail = {
    hidden: false,
    getClientRects: () => [{}],
    scrollSurfaceScope: () => ({ surfaces: [detailSurface] }),
    keyboardNavigationContexts: () => [modalContext],
  };
  const taskNew = {
    hidden: false,
    getClientRects: () => [{}],
    scrollSurfaceScope: () => ({ surfaces: [newSurface] }),
    keyboardNavigationContexts: () => [newContext],
  };
  const owner = {
    view: "detail",
    performUpdate() {},
    getClientRects: () => [{}],
    taskNavigator: () => navigator,
    taskDetail: () => detail,
    imagePreviewDialog: {
      value: { keyboardNavigationContexts: () => [imageContext] },
    },
    taskNew: { value: taskNew },
    taskRecovery: { value: undefined },
    taskStoreRecoveryVisible: () => false,
    activeDirectSurfaceOwners() {
      return tasksPage.activeDirectSurfaceOwners.call(this);
    },
  };

  assert.deepEqual(
    tasksPage.scrollSurfaceScope.call(owner).surfaces,
    [navigatorSurface, detailSurface],
  );
  assert.deepEqual(
    tasksPage.keyboardNavigationContexts.call(owner),
    [navigatorContext, imageContext, modalContext],
  );
  owner.view = "new";
  assert.deepEqual(
    tasksPage.scrollSurfaceScope.call(owner).surfaces,
    [navigatorSurface, newSurface],
  );
  assert.deepEqual(
    tasksPage.keyboardNavigationContexts.call(owner),
    [navigatorContext, imageContext, newContext],
  );

  owner.getClientRects = () => [];
  assert.deepEqual(
    tasksPage.scrollSurfaceScope.call(owner).surfaces,
    [navigatorSurface],
  );
  assert.deepEqual(
    tasksPage.keyboardNavigationContexts.call(owner),
    [navigatorContext, imageContext],
  );
});

test("selects the store takeover or the visible page owner", () => {
  const taskNew = { hidden: false };
  const detail = { hidden: false };
  const recovery = { hidden: false };
  const storeRecovery = { hidden: false };
  const owner = {
    view: "new",
    takeover: false,
    taskNew: { value: taskNew },
    taskDetail: () => detail,
    taskRecovery: { value: recovery },
    taskStoreRecovery: { value: storeRecovery },
    taskStoreRecoveryVisible() {
      return this.takeover;
    },
  };

  assert.deepEqual(tasksPage.activeDirectSurfaceOwners.call(owner), [taskNew]);
  owner.view = "detail";
  assert.deepEqual(tasksPage.activeDirectSurfaceOwners.call(owner), [detail]);
  owner.view = "recovery";
  assert.deepEqual(tasksPage.activeDirectSurfaceOwners.call(owner), [recovery]);
  owner.takeover = true;
  assert.deepEqual(tasksPage.activeDirectSurfaceOwners.call(owner), [storeRecovery]);
  storeRecovery.hidden = true;
  assert.deepEqual(tasksPage.activeDirectSurfaceOwners.call(owner), []);
});

test("passes only the selected managed Task to Detail and clears it off-route", () => {
  const task = { threadId: "thread-a", title: "Cached task" };
  const received = [];
  const owner = {
    view: "detail",
    selectedThreadId: "thread-a",
    selectedSectionId: "",
    taskNavigator: () => ({
      recoveryFor: () => null,
      taskFor(threadId) {
        return threadId === task.threadId ? task : null;
      },
      sectionForTask(threadId) {
        return threadId === task.threadId ? { id: "app", repository: true } : null;
      },
      isPinned(threadId) {
        return threadId === task.threadId;
      },
    }),
    taskDetail: () => ({
      setManagedTask(value, { repository, pinned }) {
        received.push([value, repository, pinned]);
      },
    }),
  };

  tasksPage.syncSelectedManagedTask.call(owner);
  owner.selectedThreadId = "thread-b";
  tasksPage.syncSelectedManagedTask.call(owner);
  owner.view = "home";
  owner.selectedThreadId = "thread-a";
  tasksPage.syncSelectedManagedTask.call(owner);

  assert.deepEqual(received, [
    [task, true, true],
    [null, false, false],
    [null, false, false],
  ]);
});

test("reopens the selected route after a store takeover through ordinary route preparation", () => {
  const calls = [];
  const route = { kind: "tasks", threadId: "thread-a" };
  const owner = {
    view: "detail",
    currentRoute: route,
    taskStoreStatusSnapshot: { blocked: true },
    performUpdate() {},
    taskStoreRecoveryVisible() { return this.taskStoreStatusSnapshot.blocked; },
    taskNew: { value: null },
    taskDetail: () => null,
    taskNavigator: () => null,
    taskStoreRecovery: { value: null },
    openRoute(route, options) { calls.push([route, options]); },
    draw() {},
  };

  tasksPage.setTaskStoreStatusSnapshot.call(owner, { blocked: false });
  assert.deepEqual(calls, [[route, { preserveLoadedTask: true }]]);
});

test("a late navigator read for a Section cannot bind over the next route", async () => {
  const navigatorReady = Promise.withResolvers();
  const calls = [];
  const owner = {
    prepareRoute(route) { this.currentRoute = { ...route }; return {}; },
    taskNew: { value: null },
    taskNavigator: () => ({
      activate: () => navigatorReady.promise,
      sectionFor() { calls.push("read old Section"); },
    }),
    taskDetail: () => ({ openSection() { calls.push("open old Section"); } }),
    requestRoute() { calls.push("correct route"); },
    taskStoreRecoveryVisible: () => false,
  };
  const opening = tasksPage.openRoute.call(owner, { kind: "tasks", sectionId: "old" });
  owner.prepareRoute({ kind: "tasks", threadId: "next" });
  navigatorReady.resolve();
  assert.equal(await opening, null);
  assert.deepEqual(calls, []);
});

test("the terminal toggle and its input belong to an open Task or Section", () => {
  const input = {};
  let toggles = 0;
  const detail = {
    toggleTerminal() {
      toggles += 1;
      return true;
    },
    ownsTerminalInput: (element) => element === input,
  };
  const owner = { view: "detail", taskDetail: () => detail };

  assert.equal(tasksPage.toggleTerminal.call(owner), true);
  assert.equal(tasksPage.ownsTerminalInput.call(owner, input), true);
  for (const view of ["home", "new", "recovery"]) {
    owner.view = view;
    assert.equal(tasksPage.toggleTerminal.call(owner), false, view);
    assert.equal(tasksPage.ownsTerminalInput.call(owner, input), false, view);
  }
  assert.equal(toggles, 1);
});

test("delivers the Recovery projection only after the route refresh completes", async () => {
  const recovery = {
    threadId: "thread-recovery",
    title: "Recovery Task",
    recovery: { reason: "temporarilyUnavailable", actions: ["recheck"] },
  };
  const refresh = Promise.withResolvers();
  const started = Promise.withResolvers();
  const updates = [];
  const navigator = {
    activate({ force } = {}) {
      if (force) {
        started.resolve();
        return refresh.promise;
      }
      return Promise.resolve();
    },
    recoveryFor: () => recovery,
  };
  const owner = {
    prepareRoute: () => ({}),
    taskNavigator: () => navigator,
    taskNew: { value: undefined },
    taskDetail: () => null,
    taskRecovery: { value: { updateRecovery: (value) => updates.push(value) } },
    draw() {},
  };
  const opened = tasksPage.openRoute.call(owner, {
    kind: "tasks", threadId: recovery.threadId, recovery: true,
  });
  await started.promise;
  assert.deepEqual(updates, []);
  refresh.resolve();
  assert.equal(await opened, recovery);
  assert.deepEqual(updates, [recovery]);
});
