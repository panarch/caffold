import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../../../tests/support/custom-element-unit.js";
import { templateHtml } from "../../../../tests/support/lit-template.js";

const registry = installCustomElementUnitRegistry();
const { TASK_SWITCHER_SELECT_EVENT } = await import("./task-switcher-dialog.js");
const { ActionHints } = await import("#app/action-hints.js");
const { KeyboardContexts } = await import("#app/keyboard-navigation.js");
const { ScrollSurfaces } = await import("#app/scroll-scope.js");
const { DrawnRefs } = await import("#components/drawn-refs.js");
const Switcher = registry.element("caffold-task-switcher-dialog");
after(() => registry.restore());

test("closes and reports the chosen Task", () => {
  const switcher = openedSwitcher();
  const dispatched = [];
  switcher.dispatchEvent = (event) => dispatched.push(event);

  switcher.select({ taskId: "thread/1", recovery: true });

  assert.equal(switcher.dialog.open, false);
  assert.deepEqual(dispatched.map(({ type }) => type), [
    TASK_SWITCHER_SELECT_EVENT,
  ]);
  assert.deepEqual(dispatched[0].detail, {
    taskId: "thread/1",
    recovery: true,
  });
});

test("orders by when a Task last finished, not by when it was last looked at", () => {
  const switcher = openedSwitcher();
  switcher.dialog.open = false;

  assert.equal(
    switcher.open({
      rows: [
        // Opening a Claude Task moves its recency to now, which would carry a
        // Task nobody ran to the top.
        entry("looked-at", { recencyMs: 400, lastCompletedMs: 1 }),
        entry("finished-last", { lastCompletedMs: 3 }),
      ],
    }),
    true,
  );

  assert.equal(switcher.dialog.open, true);
  assert.equal(switcher.scrollport.value.scrollTop, 0);
  assert.deepEqual(taskIds(switcher), ["finished-last", "looked-at"]);
  assert.equal(switcher.open({ rows: [] }), false, "an open dialog stays as it is");
});

test("leads each part with the Tasks that have not finished a turn", () => {
  const switcher = openedSwitcher();
  switcher.dialog.open = false;

  switcher.open({
    rows: [
      entry("finished-last", { lastCompletedMs: 5 }),
      entry("started-earlier", { recencyMs: 1 }),
      entry("started-later", { recencyMs: 2 }),
      entry("pinned-finished", { lastCompletedMs: 4 }, true),
      entry("pinned-started", { recencyMs: 3 }, true),
    ],
  });

  assert.deepEqual(taskIds(switcher), [
    "pinned-started",
    "pinned-finished",
    "started-later",
    "started-earlier",
    "finished-last",
  ]);
});

test("puts the pinned Tasks first, each part by when it last finished", () => {
  const switcher = openedSwitcher();
  switcher.dialog.open = false;

  switcher.open({
    rows: [
      entry("finished-last", { lastCompletedMs: 5 }),
      entry("pinned-earlier", { lastCompletedMs: 1 }, true),
      entry("pinned-later", { lastCompletedMs: 3 }, true),
      entry("finished-before", { lastCompletedMs: 4 }),
    ],
  });

  assert.deepEqual(taskIds(switcher), [
    "pinned-later",
    "pinned-earlier",
    "finished-last",
    "finished-before",
  ]);
  assert.match(
    html(switcher),
    /data-task-id="pinned-earlier".*?<\/li><li class="task-switcher-divider" role="separator"><\/li><li[^>]*data-task-id="finished-last"/,
  );

  for (const pinned of [true, false]) {
    const single = openedSwitcher();
    single.dialog.open = false;
    single.open({ rows: [entry("a", {}, pinned), entry("b", {}, pinned)] });
    assert.doesNotMatch(html(single), /task-switcher-divider/);
  }
});

test("takes its order from the first loaded list when it opened without one", () => {
  const switcher = openedSwitcher();
  switcher.dialog.open = false;
  switcher.open({ rows: [], loaded: false });

  switcher.updateTasks({
    rows: [entry("older", { lastCompletedMs: 1 }), entry("newer", { lastCompletedMs: 2 })],
    loaded: true,
  });
  assert.deepEqual(taskIds(switcher), ["newer", "older"]);

  switcher.updateTasks({
    rows: [
      entry("older", { lastCompletedMs: 3 }),
      entry("newer", { lastCompletedMs: 2 }),
    ],
    loaded: true,
  });
  assert.deepEqual(taskIds(switcher), ["newer", "older"], "an open list holds its order");
});

test("drops the Tasks a newer snapshot no longer has and says why the list is empty", () => {
  const switcher = openedSwitcher();
  switcher.dialog.open = false;
  switcher.open({ rows: [entry("thread-1"), entry("thread-2")] });

  assert.equal(switcher.updateTasks({ rows: [entry("thread-2")] }), true);
  assert.deepEqual(taskIds(switcher), ["thread-2"]);

  switcher.updateTasks({ rows: [] });
  assert.match(html(switcher), /<p class="task-switcher-empty" \?hidden="false">No active tasks.<\/p>/);

  switcher.updateTasks({ rows: [], loaded: false });
  assert.match(html(switcher), />Active tasks have not loaded.<\/p>/);
});

test("draws each row's title, Section, and the one thing it says about the Task", () => {
  const switcher = openedSwitcher();
  switcher.dialog.open = false;
  switcher.open({
    rows: [
      {
        task: {
          ...entry("thread-1").task,
          title: "Recovering task",
          recovery: { reason: "threadMissing", actions: [] },
          unseen: true,
        },
        sectionName: "caffold",
      },
      entry("thread-2", {
        title: "Running task",
        threadStatus: { type: "active", activeFlags: [] },
        lastCompletedMs: 0,
      }),
    ],
  });

  const drawn = html(switcher);
  assert.match(drawn, /<li class="task-switcher-item" data-task-id="thread-1" data-task-recovery="true"><button type="button" class="task-switcher-row" data-task-status="idle" title="Recovering task" aria-label="Open task: Recovering task in caffold"/);
  assert.match(drawn, /<span class="task-switcher-row-context" title="caffold">caffold<\/span>/);
  assert.match(drawn, /<span class="task-switcher-row-meta task-switcher-row-unseen" title="Completed - not viewed"/);
  assert.match(drawn, /data-task-recovery="false"><button type="button" class="task-switcher-row" data-task-status="running" title="Running task" aria-label="Open task: Running task"/);
  assert.match(drawn, /<caffold-conversation-status-chip class="task-switcher-row-meta task-switcher-row-status" \.task="" staggered><\/caffold-conversation-status-chip>/);
});

test("draws no unviewed completion on the Task open now", () => {
  const switcher = openedSwitcher();
  switcher.dialog.open = false;
  const rows = [
    entry("thread-open", { unseen: true, lastCompletedMs: 2_000 }),
    entry("thread-other", { unseen: true, lastCompletedMs: 1_000 }),
  ];
  const row = (taskId) =>
    html(switcher).match(new RegExp(`data-task-id="${taskId}".*?</li>`))[0];

  switcher.open({ rows, selectedTaskId: "thread-open" });
  assert.doesNotMatch(row("thread-open"), /task-switcher-row-unseen/);
  assert.match(row("thread-open"), /<time class="task-switcher-row-meta task-switcher-row-time"/);
  assert.match(row("thread-other"), /task-switcher-row-unseen/);

  switcher.updateTasks({ rows, selectedTaskId: "thread-other" });
  assert.match(row("thread-open"), /task-switcher-row-unseen/);
  assert.doesNotMatch(row("thread-other"), /task-switcher-row-unseen/);
});

test("draws what a Task is doing before its unviewed completion", () => {
  const switcher = openedSwitcher();
  switcher.dialog.open = false;
  const rows = [
    entry("thread-running", {
      threadStatus: { type: "active", activeFlags: [] },
      unseen: true,
      lastCompletedMs: 3_000,
    }),
    entry("thread-background", {
      backgroundWork: true,
      unseen: true,
      lastCompletedMs: 2_000,
    }),
    entry("thread-resting", { unseen: true, lastCompletedMs: 1_000 }),
  ];
  const row = (taskId) =>
    html(switcher).match(new RegExp(`data-task-id="${taskId}".*?</li>`))[0];

  switcher.open({ rows });
  for (const taskId of ["thread-running", "thread-background"]) {
    assert.match(row(taskId), /<caffold-conversation-status-chip class="task-switcher-row-meta task-switcher-row-status"/);
    assert.doesNotMatch(row(taskId), /task-switcher-row-unseen/);
  }
  assert.match(row("thread-resting"), /task-switcher-row-unseen/);
});

test("takes no snapshot while it is closed", () => {
  const switcher = openedSwitcher();
  switcher.dialog.open = false;

  assert.equal(switcher.updateTasks({ rows: [entry("thread-1")] }), false);
  assert.deepEqual(taskIds(switcher), []);
});

// A switcher whose dialog is open.
function openedSwitcher() {
  const dialog = {
    open: true,

    close() {
      this.open = false;
    },

    showModal() {
      this.open = true;
    },
  };
  const switcher = Object.create(
    Switcher.prototype,
    Object.getOwnPropertyDescriptors({
      tasksLoaded: true,
      order: [],
      pinnedAtOpen: new Set(),
      entries: new Map(),
      dialog,
      scrollport: { value: { scrollTop: 120 } },
      draw() {},
      dispatchEvent() {},
    }),
  );
  switcher.hints = new ActionHints(switcher);
  switcher.surfaces = new ScrollSurfaces(switcher);
  switcher.keyboard = new KeyboardContexts(switcher);
  switcher.items = new DrawnRefs(switcher);
  return switcher;
}

function entry(taskId, task = {}, pinned = false) {
  return {
    task: {
      taskId,
      title: taskId,
      threadStatus: { type: "idle" },
      unseen: false,
      lastCompletedMs: null,
      recencyMs: null,
      updatedMs: 0,
      worktree: false,
      ...task,
    },
    sectionName: "",
    pinned,
  };
}

function taskIds(switcher) {
  return [...html(switcher).matchAll(/data-task-id="([^"]+)"/g)].map(
    ([, taskId]) => taskId,
  );
}

function html(switcher) {
  return templateHtml(switcher.render())
    .replace(/\s+/g, " ")
    .replaceAll(" >", ">")
    .replaceAll("> <", "><")
    .trim();
}
