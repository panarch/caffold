import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../../../../../tests/support/custom-element-unit.js";
import { templateHtml } from "../../../../../../tests/support/lit-template.js";

const registry = installCustomElementUnitRegistry();
await import("./section.js");
const { ActionHints } = await import("#app/action-hints.js");
const Section = registry.element("caffold-active-task-section");
after(() => registry.restore());

const taskOperations = {
  key: "ready",
  phase: "ready",
  blocked: false,
  title: "",
  message: "",
};

function snapshot(overrides = {}) {
  return {
    section: {
      id: "section-a",
      name: "/repo/alpha",
      repository: true,
      recovery: false,
      tasks: [{ taskId: "thread-a" }, { taskId: "thread-b" }],
    },
    selectedSectionId: "",
    selectedTaskId: "",
    taskOperations,
    reorderMode: "none",
    pending: false,
    ...overrides,
  };
}

test("merges its header's actions with its rows' unless Sections reorder or it is folded", () => {
  const pulls = [];
  const scope = (name) => (pull) => {
    pulls.push([name, pull]);
    return { targets: [{ id: name }] };
  };
  const section = sectionHost({
    snapshot: snapshot(),
    hints: { scope: scope("header") },
    rowComponents: () => [
      { actionHintScope: scope("thread-a") },
      { actionHintScope: scope("thread-b") },
    ],
  });
  const pull = { clipRoots: [{}] };

  assert.deepEqual(
    section.actionHintScope(pull).targets.map(({ id }) => id),
    ["header", "thread-a", "thread-b"],
  );
  assert.deepEqual(pulls, [
    ["header", pull],
    ["thread-a", pull],
    ["thread-b", pull],
  ]);

  section.snapshot = snapshot({ reorderMode: "sections" });
  assert.deepEqual(
    section.actionHintScope(pull).targets.map(({ id }) => id),
    ["header"],
  );

  section.snapshot = snapshot();
  section.folded = true;
  assert.deepEqual(
    section.actionHintScope(pull).targets.map(({ id }) => id),
    ["header"],
  );
});

test("draws a header that folds the Section, a New Task button that opens it and shows it open, and its handle", () => {
  const open = html(sectionHost({
    snapshot: snapshot({ selectedSectionId: "section-a" }),
  }));
  assert.match(open, /^<div class="task-repository-header"><button type="button" class="task-repository-select" title="\/repo\/alpha" data-section-id="section-a" aria-expanded="true" data-active-task-section-action="toggle-section" \?disabled="false" @click="">/);
  assert.match(open, /<span class="task-repository-title"><span class="task-repository-label">alpha<\/span>/);
  assert.match(open, /<\/button><span class="task-repository-end"><button type="button" class="section-open" data-section-id="section-a" data-active-task-section-action="open-section" aria-current="page" aria-label="New Task in alpha" title="New Task in alpha" @click="">/);
  assert.match(open, /<button type="button" class="section-reorder-handle" data-section-id="section-a" aria-label="Reorder alpha"/);
  assert.doesNotMatch(open, /task-repository-count/);
  assert.match(open, /<ol class="task-list" @caffold:active-task-row-intent=""><\/ol>$/);

  const folded = html(sectionHost({ snapshot: snapshot(), folded: true }));
  assert.match(folded, /aria-expanded="false" data-active-task-section-action="toggle-section"/);
  assert.match(
    html(sectionHost({ snapshot: snapshot({ reorderMode: "tasks", pending: true }) })),
    /data-active-task-section-action="toggle-section" \?disabled="true"/,
    "a move being saved holds the fold, as it holds the handles",
  );

  const reorderingTasks = html(sectionHost({
    snapshot: snapshot({ reorderMode: "tasks" }),
  }));
  assert.match(reorderingTasks, /data-active-task-section-action="toggle-section"/);
  assert.doesNotMatch(reorderingTasks, /task-repository-end/, "reordering takes the header's marks away");
  assert.doesNotMatch(
    html(sectionHost({
      snapshot: snapshot({
        reorderMode: "tasks",
        section: { ...snapshot().section, tasks: [{ taskId: "thread-a", unseen: true }] },
      }),
      folded: true,
    })),
    /task-repository-mark|task-unseen-complete/,
    "a folded header says nothing while its rows say nothing either",
  );

  const reorderingSections = html(sectionHost({
    snapshot: snapshot({ reorderMode: "sections" }),
    folded: true,
  }));
  assert.match(reorderingSections, /<div class="task-repository-select" title="\/repo\/alpha" data-section-id="section-a">/);
  assert.doesNotMatch(reorderingSections, /task-repository-end|aria-expanded/);

  const empty = html(sectionHost({
    snapshot: snapshot({ section: { ...snapshot().section, tasks: [] } }),
    folded: true,
  }));
  assert.match(empty, /<div class="task-repository-select" title="\/repo\/alpha" data-section-id="section-a">/);
  assert.match(empty, /class="section-open" data-section-id="section-a" data-active-task-section-action="open-section" aria-current="false"/);
  assert.match(empty, /class="section-open"/, "a Section without rows still opens");

  const recovery = html(sectionHost({
    snapshot: snapshot({
      section: { id: "unsectioned", recovery: true, repository: false, tasks: [] },
    }),
    folded: true,
  }));
  assert.match(recovery, /<div class="task-repository-select" title="Tasks awaiting Section recovery" data-section-id="">/);
  assert.doesNotMatch(recovery, /section-reorder-handle|section-open/);

  const pinned = html(sectionHost({
    snapshot: snapshot({
      section: {
        id: "pinned",
        repository: false,
        pinned: true,
        tasks: [{ taskId: "thread-a" }],
      },
    }),
  }));
  assert.match(pinned, /<button type="button" class="task-repository-select" title="Pinned Tasks" data-section-id="" aria-expanded="true" data-active-task-section-action="toggle-section" \?disabled="false" @click="">/);
  assert.match(pinned, /<span class="task-repository-end"><\/span><\/div>/);
  assert.doesNotMatch(pinned, /section-reorder-handle|section-open/);
});

test("a folded header shows the most pressing state, or else the first unseen finish", () => {
  const tasks = [
    { taskId: "thread-a", threadStatus: { type: "active", activeFlags: [] } },
    { taskId: "thread-b", threadStatus: { type: "idle" }, unseen: true },
    {
      taskId: "thread-c",
      threadStatus: { type: "active", activeFlags: ["waitingOnApproval"] },
    },
  ];
  const resting = [
    { taskId: "thread-d", threadStatus: { type: "idle" } },
    tasks[1],
  ];

  const draw = (sectionTasks, overrides = {}) =>
    html(sectionHost({
      snapshot: snapshot({
        section: { ...snapshot().section, tasks: sectionTasks },
        ...overrides,
      }),
      folded: true,
    }));

  const mark = (sectionTasks) => {
    const section = sectionHost({
      snapshot: snapshot({ section: { ...snapshot().section, tasks: sectionTasks } }),
      folded: true,
    });
    return section.foldedMark(section.snapshot.section);
  };

  const pressing = draw(tasks);
  assert.match(
    pressing,
    /<span class="task-repository-end"><caffold-conversation-status-chip class="task-repository-mark" \.task="" staggered>/,
    "another Task's unseen finish does not hide what a hidden Task is doing",
  );
  assert.doesNotMatch(pressing, /task-unseen-complete/);
  assert.equal(mark(tasks).values[0], tasks[2], "approval comes before running");

  const background = {
    taskId: "thread-e",
    threadStatus: { type: "idle" },
    backgroundWork: true,
  };
  assert.equal(mark([tasks[1], background]).values[0], background);

  assert.match(draw(resting), /<span class="task-repository-end"><span class="task-repository-mark task-unseen-complete"/);
  assert.doesNotMatch(
    draw(resting, { selectedTaskId: "thread-b" }),
    /task-repository-mark/,
    "the open Task has been seen",
  );
  assert.doesNotMatch(
    draw([{ taskId: "thread-a", threadStatus: { type: "idle" } }]),
    /task-repository-mark/,
  );
  assert.doesNotMatch(
    html(sectionHost({ snapshot: snapshot({ section: { ...snapshot().section, tasks } }) })),
    /task-repository-mark/,
    "an unfolded header leaves the marks to its rows",
  );
});

test("takes the fold this browser stored, and unfolds when the selected Task comes in", () => {
  const stored = new Map([
    ["caffold:task-list-folded-groups", JSON.stringify(["section-a", "pinned"])],
  ]);
  globalThis.window = { localStorage: storage(stored) };
  const groups = () => JSON.parse(stored.get("caffold:task-list-folded-groups"));

  const section = sectionHost({ snapshot: emptySnapshot(), folded: false });
  const arrive = (next) => {
    const previous = section.snapshot;
    section.snapshot = next;
    section.settleFold(previous);
  };

  arrive(snapshot());
  assert.equal(section.folded, true);

  arrive(snapshot({ selectedTaskId: "thread-c" }));
  assert.equal(section.folded, true, "a Task elsewhere leaves it folded");

  arrive(snapshot({ selectedTaskId: "thread-b" }));
  assert.equal(section.folded, false);
  assert.deepEqual(groups(), ["pinned"]);

  section.toggleFold(new Event("click"));
  assert.equal(section.folded, true);
  assert.deepEqual(groups(), ["pinned", "section-a"]);
  arrive(snapshot({ selectedTaskId: "thread-b" }));
  assert.equal(section.folded, true, "folding the selected Task's group keeps it folded");

  const moved = snapshot({ selectedTaskId: "thread-z" });
  arrive(moved);
  arrive({
    ...moved,
    section: {
      ...moved.section,
      tasks: [...moved.section.tasks, { taskId: "thread-z" }],
    },
  });
  assert.equal(section.folded, false, "the selected Task moved in");

  stored.set("caffold:task-list-folded-groups", "not json");
  const fresh = sectionHost({ snapshot: emptySnapshot(), folded: true });
  const previous = fresh.snapshot;
  fresh.snapshot = snapshot();
  fresh.settleFold(previous);
  assert.equal(fresh.folded, false, "what cannot be read folds nothing");

  globalThis.window = {
    localStorage: {
      getItem: () => "[]",
      setItem() {
        throw new Error("storage unavailable");
      },
    },
  };
  fresh.toggleFold(new Event("click"));
  assert.equal(fresh.folded, true, "the fold still shows when it cannot be kept");
});

function emptySnapshot() {
  return snapshot({ section: null });
}

function storage(stored) {
  return {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
  };
}

function sectionHost(properties) {
  const section = Object.create(
    Section.prototype,
    Object.getOwnPropertyDescriptors({
      isConnected: true,
      folded: false,
      requestUpdate() {},
      ...properties,
    }),
  );
  section.hints ??= new ActionHints(section);
  return section;
}

function html(section) {
  return templateHtml(section.render())
    .replace(/\s+/g, " ")
    .replaceAll(" >", ">")
    .replaceAll("> <", "><")
    .trim();
}
