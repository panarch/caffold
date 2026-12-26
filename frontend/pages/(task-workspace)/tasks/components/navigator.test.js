import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../../../tests/support/custom-element-unit.js";
import { templateHtml } from "../../../../tests/support/lit-template.js";

const registry = installCustomElementUnitRegistry();
await import("./navigator.js");
const { ActionHints } = await import("#app/action-hints.js");
const { KeyboardContexts } = await import("#app/keyboard-navigation.js");
const { ScrollSurfaces } = await import("#app/scroll-scope.js");
const Navigator = registry.element("caffold-task-navigator");
after(() => registry.restore());

const ready = {
  key: "ready",
  phase: "ready",
  blocked: false,
  title: "",
  message: "",
};

test("merges its header's actions with both lists', clipped by the navigator and the list's scroll", () => {
  const pulls = [];
  const scope = (name) => (pull) => {
    pulls.push([name, pull]);
    return { targets: [{ id: name }] };
  };
  const scrollRoot = {};
  const navigator = navigatorHost({
    scrollRoot,
    hints: { scope: scope("header") },
    switcher: { value: { actionHintScope: scope("switcher") } },
    activeTaskList: { actionHintScope: scope("active") },
    archivedTaskList: { actionHintScope: scope("archived") },
  });
  const clipRoots = [navigator, scrollRoot];

  assert.deepEqual(
    navigator.actionHintScope().targets.map(({ id }) => id),
    ["header", "switcher", "active", "archived"],
  );
  assert.deepEqual(pulls, [
    ["header", { clipRoots: [navigator] }],
    ["switcher", { scopeId: "task-list", clipRoots: [navigator] }],
    ["active", { clipRoots }],
    ["archived", { scopeId: "task-list:archived", clipRoots }],
  ]);

  navigator.reorderMode = "tasks";
  assert.deepEqual(
    navigator.actionHintScope().targets.map(({ id }) => id),
    ["header", "active"],
  );
});

test("keeps Scroll mode off the Task list while it reorders", () => {
  const navigator = navigatorHost({
    surfaces: { scope: () => ({ blocked: false, surfaces: [] }) },
  });

  assert.equal(navigator.scrollSurfaceScope().blocked, false);
  navigator.reorderMode = "sections";
  assert.equal(navigator.scrollSurfaceScope().blocked, true);
});

test("hands the switcher its Tasks beside their Sections and says whether they loaded", () => {
  const task = { taskId: "thread-1", title: "Task" };
  const recovery = { taskId: "thread-2", title: "Lost", recovery: {} };
  const state = { loaded: false, error: "" };
  const navigator = navigatorHost({
    activeTaskList: {
      listState: () => state,
      tasksWithSections: () => [
        { task, sectionName: "caffold", pinned: true },
        { task: recovery, sectionName: "", pinned: false },
      ],
    },
  });

  assert.equal(navigator.switcherList().state, "loading");
  state.error = "Load failed";
  assert.equal(navigator.switcherList().state, "failed");
  state.loaded = true;
  assert.deepEqual(navigator.switcherList(), {
    state: "loaded",
    conversations: [
      {
        id: "thread-1",
        title: "Task",
        place: "caffold",
        pinned: true,
        recovery: false,
        thread: task,
      },
      {
        id: "thread-2",
        title: "Lost",
        place: "",
        pinned: false,
        recovery: true,
        thread: recovery,
      },
    ],
  });
});

test("exits active reorder only for an unclaimed Escape key", () => {
  let exits = 0;
  const navigator = navigatorHost({
    reorderMode: "tasks",
    exitReorderMode() {
      exits += 1;
      this.reorderMode = "none";
    },
  });
  const escape = keyboardEvent();

  navigator.exitReorderOnEscape(escape);

  assert.equal(exits, 1);
  assert.equal(escape.prevented, true);
  assert.equal(escape.stopped, true);

  for (const ignored of [
    keyboardEvent({ key: "Enter" }),
    keyboardEvent({ defaultPrevented: true }),
    keyboardEvent({ isComposing: true }),
    keyboardEvent({ ctrlKey: true }),
    keyboardEvent({ altKey: true }),
    keyboardEvent({ metaKey: true }),
  ]) {
    navigator.reorderMode = "sections";
    navigator.exitReorderOnEscape(ignored);
    assert.equal(ignored.prevented, false);
    assert.equal(ignored.stopped, false);
  }

  navigator.reorderMode = "none";
  navigator.exitReorderOnEscape(keyboardEvent());
  assert.equal(exits, 1);
});

test("reveals the Archived list once both lists have first answered", () => {
  const revealed = [];
  const active = {
    initialRequestSettled: false,
    listState: () => ({
      count: 2,
      empty: false,
      loaded: true,
      loading: false,
      error: "",
      selectedSection: null,
      selectedRecovery: null,
    }),
  };
  const archived = {
    initialRequestSettled: true,
    setRevealed: (value) => revealed.push(value),
    listState: () => ({ count: 1, loaded: true, loading: false, error: "" }),
  };
  const published = [];
  const navigator = navigatorHost({
    activeTaskList: active,
    archivedTaskList: archived,
    lastPublishedListState: "",
    dispatchEvent: (event) => published.push(event.detail),
  });
  const settled = { stopPropagation() {} };

  navigator.listSettled(settled);
  active.initialRequestSettled = true;
  navigator.listSettled(settled);

  assert.deepEqual(revealed, [false, true]);
  assert.deepEqual(published, [
    {
      count: 3,
      activeEmpty: false,
      activeError: "",
      archivedCount: 1,
      loaded: true,
      loading: false,
      error: "",
      selectedSection: null,
      selectedRecovery: null,
    },
  ]);
});

test("draws the header's actions for the reorder mode and the Task store", () => {
  const idle = html(navigatorHost({}));
  assert.match(idle, /class="task-list-header-action task-list-actions" data-task-action="toggle-task-list-actions" aria-label="Task list actions" aria-pressed="false" title="Task list actions" popovertarget="task-list-actions-test"/);
  // Its menu holds New Task, a divider, and the two reorder modes, each an
  // icon and its name.
  assert.match(idle, /<button type="button" data-task-action="open-new" title="" \?disabled="false" popovertarget="task-list-actions-test" popovertargetaction="hide" @click=""><span class="sr-only"><\/span><span>New Task<\/span><\/button><hr class="task-list-actions-divider"><button [^>]*data-reorder-mode="tasks"[^>]*><span class="sr-only"><\/span><span>Reorder Tasks<\/span><\/button><button [^>]*data-reorder-mode="sections"[^>]*><span class="sr-only"><\/span><span>Reorder Sections<\/span><\/button>/);
  assert.match(idle, /<div class="task-list-scroll"><caffold-active-task-list [^>]*><\/caffold-active-task-list><caffold-archived-task-list hidden [^>]*><\/caffold-archived-task-list><\/div>$/);

  const reordering = html(navigatorHost({
    reorderMode: "sections",
    taskOperations: {
      ...ready,
      key: "blocked",
      blocked: true,
      title: "The Task store is unavailable",
    },
  }));
  assert.match(reordering, /aria-label="Finish reordering Sections" aria-pressed="true" title="Finish reordering Sections"/);
  assert.match(reordering, /data-task-action="open-new" title="The Task store is unavailable" \?disabled="true"/);
});

// A navigator whose children and controls are the given stand-ins.
function navigatorHost(properties) {
  const navigator = Object.create(Navigator.prototype, {
    ...Object.getOwnPropertyDescriptors({
      active: true,
      hidden: false,
      isConnected: true,
      reorderMode: "none",
      taskOperations: ready,
      actionsPopoverId: "task-list-actions-test",
      scrollRoot: {},
      primaryHeader: {},
    }),
    ...Object.getOwnPropertyDescriptors(properties),
  });
  navigator.hints ??= new ActionHints(navigator);
  navigator.surfaces ??= new ScrollSurfaces(navigator);
  navigator.keyboard ??= new KeyboardContexts(navigator);
  return navigator;
}

function html(navigator) {
  return templateHtml(navigator.render())
    .replace(/\s+/g, " ")
    .replaceAll(" >", ">")
    .replaceAll("> <", "><")
    .trim();
}

function keyboardEvent(overrides = {}) {
  return {
    key: "Escape",
    defaultPrevented: false,
    isComposing: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    prevented: false,
    stopped: false,

    preventDefault() {
      this.prevented = true;
    },

    stopPropagation() {
      this.stopped = true;
    },

    ...overrides,
  };
}
