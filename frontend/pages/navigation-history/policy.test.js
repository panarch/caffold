import assert from "node:assert/strict";
import test from "node:test";
import { initialWorkspace, transitionWorkspace } from "./policy.js";

const tasks = { kind: "tasks" };
const task = { kind: "tasks", threadId: "one" };
const notes = { kind: "notes", noteId: "" };
const journal = { kind: "notes", noteId: "journal" };
const draft = { kind: "notes", noteId: "draft" };
const settings = { kind: "settings", section: "voice" };

test("closing the browser returns to the same Task screen underneath", () => {
  const viewer = { ...task, browser: true };
  const state = {
    tab: "tasks",
    tabs: { tasks: { route: viewer } },
    beneath: task,
    depth: 2,
  };

  const close = transitionWorkspace(state, { type: "close-task-browser" });
  assert.deepEqual(close.plan, {
    destination: { route: task, tab: "tasks" },
    entries: [{ route: task, action: "traverse", beneath: null }],
  });
});

test("closing a direct browser link opens its Task above the Tasks list", () => {
  const viewer = { ...task, browser: true };
  const listRoute = { kind: "tasks", cwd: "", threadId: "", new: false };
  const taskRoute = { ...listRoute, threadId: "one" };
  const state = {
    tab: "tasks",
    tabs: { tasks: { route: viewer } },
    beneath: null,
    depth: 0,
  };

  const close = transitionWorkspace(state, { type: "close-task-browser" });
  assert.deepEqual(close.plan, {
    destination: { route: taskRoute, tab: "tasks" },
    entries: [
      { route: listRoute, action: "replace", beneath: null },
      { route: taskRoute, action: "push", beneath: listRoute },
    ],
  });
});

test("closing the browser outside its viewer leaves the current route in place", () => {
  const state = { ...initialWorkspace, tab: "tasks", tabs: { tasks: { route: task } } };
  const close = transitionWorkspace(state, { type: "close-task-browser" });
  assert.deepEqual(close.plan, { destination: null, entries: [] });
});

test("Back from a Task's linked Note returns to the exact Task screen", () => {
  const review = {
    kind: "tasks", threadId: "one", review: true, path: "src/lib.rs", line: 12,
  };
  const state = {
    tab: "tasks",
    tabs: {
      tasks: { route: journal, taskTrail: [review] },
      notes: { route: draft },
    },
    beneath: review,
    depth: 2,
  };
  const back = transitionWorkspace(state, { type: "note-back" });
  assert.equal(back.state, state);
  assert.deepEqual(back.plan, {
    destination: { route: review, tab: "tasks" },
    entries: [{ route: review, action: "traverse", beneath: null }],
  });
});

test("Back from the next linked Note retraces one link under Tasks", () => {
  const pair = { ...draft, secondaryNoteId: "reference" };
  const state = {
    tab: "tasks",
    tabs: { tasks: { route: journal, taskTrail: [task, pair] } },
    beneath: pair,
    depth: 3,
  };
  const back = transitionWorkspace(state, { type: "note-back" });
  assert.deepEqual(back.plan, {
    destination: { route: pair, tab: "tasks" },
    entries: [{ route: pair, action: "traverse", beneath: null, taskTrail: [task] }],
  });
});

test("Back under Notes opens its list even if another Note is underneath and Tasks remembers this URL", () => {
  const state = {
    tab: "notes",
    tabs: {
      notes: { route: journal },
      tasks: { route: journal, taskTrail: [task] },
    },
    beneath: draft,
    depth: 2,
  };
  const back = transitionWorkspace(state, { type: "note-back" });
  assert.deepEqual(back.plan, {
    destination: { route: notes, tab: "notes" },
    entries: [{ route: notes, action: "traverse", beneath: null, steps: 2 }],
  });
});

test("a Note Back intent outside a Note leaves the current screen in place", () => {
  const state = { ...initialWorkspace, tab: "tasks", tabs: { tasks: { route: task } } };
  const back = transitionWorkspace(state, { type: "note-back" });
  assert.equal(back.state, state);
  assert.deepEqual(back.plan, { destination: null, entries: [] });
});

test("selecting Notes can keep the URL and change both the owner and Back destination", () => {
  const state = {
    tab: "tasks",
    beneath: task,
    depth: 2,
    tabs: {
      tasks: { route: journal, taskTrail: [task] },
      notes: { route: journal },
    },
  };
  const selection = transitionWorkspace(state, {
    type: "select-tab",
    tab: "notes",
    route: notes,
  });
  assert.equal(selection.state, state);
  assert.deepEqual(selection.plan, {
    destination: { route: journal, tab: "notes" },
    entries: [
      { route: notes, action: "traverse", beneath: null, steps: 2 },
      { route: journal, action: "push", beneath: notes },
    ],
  });
});

test("returning to Tasks restores its linked documents above their source", () => {
  const list = { kind: "tasks", new: false, threadId: "", cwd: "" };
  const state = {
    tab: "notes",
    beneath: notes,
    depth: 1,
    tabs: {
      tasks: { route: journal, taskTrail: [task, draft] },
      notes: { route: draft },
    },
  };
  const selection = transitionWorkspace(state, {
    type: "select-tab",
    tab: "tasks",
    route: tasks,
  });
  assert.equal(selection.state, state);
  assert.deepEqual(selection.plan, {
    destination: { route: journal, tab: "tasks" },
    entries: [
      { route: list, action: "traverse", beneath: null, steps: 1 },
      { route: task, action: "push", beneath: list },
      { route: draft, action: "push", beneath: task, taskTrail: [task] },
      {
        route: journal,
        action: "push",
        beneath: draft,
        taskTrail: [task, draft],
      },
    ],
  });
});

test("reselecting Tasks in the second linked Note returns to the first under Tasks", () => {
  const state = {
    tab: "tasks",
    beneath: draft,
    depth: 3,
    tabs: { tasks: { route: journal, taskTrail: [task, draft] } },
  };
  const selection = transitionWorkspace(state, {
    type: "select-tab",
    tab: "tasks",
    route: tasks,
  });
  assert.deepEqual(selection.plan, {
    destination: { route: draft, tab: "tasks" },
    entries: [
      { route: draft, action: "traverse", beneath: null, taskTrail: [task] },
    ],
  });
});

test("reselecting a detail in place of its navigator requests the semantic parent", () => {
  const state = {
    tab: "notes",
    tabs: { notes: { route: draft } },
    beneath: notes,
    depth: 1,
  };
  const selection = transitionWorkspace(state, {
    type: "select-tab",
    tab: "notes",
    route: notes,
    detailInPlace: true,
  });
  assert.deepEqual(selection.plan, {
    destination: { route: notes, tab: "notes" },
    entries: [{ route: notes, action: "traverse", beneath: null, steps: 1 }],
  });
});

test("following a Task link proposes a Tasks position and only its accepted write changes tab memory", () => {
  const state = {
    tab: "tasks",
    tabs: { tasks: { route: task }, notes: { route: draft } },
    beneath: tasks,
    depth: 1,
  };
  const followed = transitionWorkspace(state, {
    type: "follow-link",
    route: journal,
  });
  assert.equal(followed.state, state);
  assert.deepEqual(followed.plan, {
    destination: { route: journal, tab: "tasks" },
    entries: [
      { route: journal, action: "push", beneath: task, taskTrail: [task] },
    ],
  });
  const written = transitionWorkspace(state, {
    type: "entry-written",
    position: { route: journal, taskTrail: [task] },
    visit: { beneath: task, depth: 2 },
  });
  assert.deepEqual(written.state, {
    tab: "tasks",
    tabs: {
      tasks: { route: journal, taskTrail: [task] },
      notes: { route: draft },
    },
    beneath: task,
    depth: 2,
  });
  assert.deepEqual(state.tabs.tasks, { route: task });
});

test("a link to a list reuses the visit root before the browser appends a new entry", () => {
  const state = {
    tab: "tasks",
    tabs: { tasks: { route: task } },
    beneath: tasks,
    depth: 1,
  };
  const followed = transitionWorkspace(state, {
    type: "follow-link",
    route: notes,
  });
  assert.deepEqual(followed.plan, {
    destination: { route: notes, tab: "notes" },
    entries: [{ route: notes, action: "traverse", beneath: null, steps: 1 }],
  });
});

test("correcting a missing Task to its list brings the visit back to its first entry", () => {
  const state = {
    tab: "tasks",
    tabs: { tasks: { route: task } },
    beneath: settings,
    depth: 3,
  };
  const corrected = transitionWorkspace(state, {
    type: "correct-route",
    route: tasks,
  });
  assert.deepEqual(corrected.plan, {
    destination: { route: tasks, tab: "tasks" },
    entries: [{ route: tasks, action: "traverse", beneath: null, steps: 3 }],
  });
});

test("canonicalizing a Task's linked Note keeps its owner and the original link beneath it", () => {
  const state = {
    tab: "tasks",
    tabs: { tasks: { route: journal, taskTrail: [task] } },
    beneath: task,
    depth: 2,
  };
  const pair = { ...journal, secondaryNoteId: "draft" };
  const corrected = transitionWorkspace(state, {
    type: "canonicalize",
    route: pair,
  });
  assert.deepEqual(corrected.plan, {
    destination: { route: pair, tab: "tasks" },
    entries: [
      { route: pair, action: "replace", beneath: task, taskTrail: [task] },
    ],
  });
});

test("a direct Note address opens under Notes even when Tasks remembers the same URL", () => {
  const saved = { tasks: { route: journal, taskTrail: [task] } };
  const restored = transitionWorkspace(initialWorkspace, {
    type: "restore-tabs",
    tabs: saved,
  });
  assert.deepEqual(restored.state, { ...initialWorkspace, tabs: saved });
  const opened = transitionWorkspace(restored.state, {
    type: "browser-arrived",
    route: journal,
    record: null,
    initial: true,
  });
  assert.equal(opened.state.tab, null);
  assert.deepEqual(opened.plan, {
    destination: { route: journal, tab: "notes" },
    entries: [
      { route: notes, action: "replace", beneath: null },
      { route: journal, action: "push", beneath: notes },
    ],
  });
});

test("restoring saved positions updates inactive tabs and preserves the browser's active entry", () => {
  const state = {
    tab: "tasks",
    beneath: tasks,
    depth: 1,
    tabs: { tasks: { route: task }, notes: { route: notes } },
  };
  const restored = transitionWorkspace(state, {
    type: "restore-tabs",
    tabs: { tasks: { route: tasks }, notes: { route: draft } },
  });
  assert.deepEqual(restored.state, {
    ...state,
    tabs: { tasks: { route: task }, notes: { route: draft } },
  });
  assert.equal(restored.plan.destination, null);
});

test("an intermediate stop in a list rewind leaves every tab's remembered position intact", () => {
  const state = {
    tab: "tasks",
    tabs: {
      tasks: { route: journal, taskTrail: [task] },
      notes: { route: draft },
    },
    beneath: task,
    depth: 2,
  };
  const stopped = transitionWorkspace(state, {
    type: "browser-arrived",
    route: settings,
    record: { beneath: tasks },
    initial: false,
    rewind: {
      route: notes,
      then: [{ action: "push", route: draft, beneath: notes }],
    },
  });
  assert.equal(stopped.state.tabs, state.tabs);
  assert.equal(stopped.state.tab, "tasks");
  assert.deepEqual(stopped.plan, {
    destination: { route: draft, tab: "notes" },
    entries: [
      { route: notes, action: "traverse", beneath: null, steps: 1 },
      { route: draft, action: "push", beneath: notes },
    ],
  });
});

test("Back or reload adopts the reached entry's owner for an identical URL", () => {
  const state = {
    tab: "notes",
    tabs: { notes: { route: journal } },
    beneath: notes,
    depth: 1,
  };
  const reached = transitionWorkspace(state, {
    type: "browser-arrived",
    route: journal,
    record: { beneath: task, depth: 2, taskTrail: [task] },
    initial: false,
  });
  assert.deepEqual(reached.plan, {
    entries: [],
    destination: { route: journal, tab: "tasks" },
  });
  assert.deepEqual(reached.state, {
    tab: "tasks",
    tabs: {
      notes: { route: journal },
      tasks: { route: journal, taskTrail: [task] },
    },
    beneath: task,
    depth: 2,
  });
});
