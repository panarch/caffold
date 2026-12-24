import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../../../tests/support/custom-element-unit.js";
import { templateHtml } from "../../../tests/support/lit-template.js";

const registry = installCustomElementUnitRegistry();
const { CONVERSATION_SWITCHER_SELECT_EVENT } = await import(
  "./conversation-switcher-dialog.js"
);
const { ActionHints } = await import("#app/action-hints.js");
const { KeyboardContexts } = await import("#app/keyboard-navigation.js");
const { ScrollSurfaces } = await import("#app/scroll-scope.js");
const { DrawnRefs } = await import("#components/drawn-refs.js");
const Switcher = registry.element("caffold-conversation-switcher-dialog");
after(() => registry.restore());

test("closes and reports the chosen conversation with its tab", () => {
  const switcher = switcherHost();
  switcher.dialog.open = true;
  const dispatched = [];
  switcher.dispatchEvent = (event) => dispatched.push(event);

  switcher.select({ tab: "tasks", id: "thread/1", recovery: true });

  assert.equal(switcher.dialog.open, false);
  assert.deepEqual(dispatched.map(({ type }) => type), [
    CONVERSATION_SWITCHER_SELECT_EVENT,
  ]);
  assert.deepEqual(dispatched[0].detail, {
    tab: "tasks",
    id: "thread/1",
    recovery: true,
  });
});

test("opens on the given tab with both lists at their top", () => {
  const switcher = switcherHost();

  assert.equal(
    switcher.open(lists({ bots: [entry("bot")], tasks: [entry("task")] }), "tasks"),
    true,
  );
  assert.equal(switcher.dialog.open, true);
  assert.equal(switcher.tab, "tasks");
  assert.deepEqual(
    ["bots", "tasks"].map((tab) => switcher.scrollports.get(tab).scrollTop),
    [0, 0],
  );
  assert.equal(switcher.open(lists(), "bots"), false, "an open dialog stays as it is");
  assert.equal(switcher.tab, "tasks");
  assert.deepEqual(ids(switcher, "bots"), ["bot"]);
  assert.deepEqual(ids(switcher, "tasks"), ["task"]);
});

test("lays both lists out and shows only the chosen one", () => {
  const switcher = switcherHost();
  switcher.open(lists({ bots: [entry("bot")], tasks: [entry("task")] }), "bots");
  assert.match(html(switcher), /data-switcher-tab="bots" \?data-shown="true" tabindex="-1" \?autofocus="true"/);
  assert.match(html(switcher), /data-switcher-tab="tasks" \?data-shown="false" tabindex="-1" \?autofocus="false"/);

  let stopped = false;
  switcher.chooseTab({
    detail: { value: "tasks" },
    stopPropagation() {
      stopped = true;
    },
  });
  assert.equal(stopped, true);
  assert.match(html(switcher), /data-switcher-tab="bots" \?data-shown="false"/);
  assert.match(html(switcher), /data-switcher-tab="tasks" \?data-shown="true"/);
});

test("moves the focus of a list that leaves to the one that replaces it", () => {
  const switcher = switcherHost();
  switcher.open(lists(), "bots");
  const focused = [];
  const row = {};
  for (const tab of ["bots", "tasks"]) {
    Object.assign(switcher.scrollports.get(tab), {
      contains: (element) => tab === "bots" && element === row,
      focus: () => focused.push(tab),
    });
  }
  const choose = (value) =>
    switcher.chooseTab({ detail: { value }, stopPropagation() {} });

  switcher.shadowRoot = { activeElement: {} };
  choose("tasks");
  assert.deepEqual(focused, [], "a tab that was pressed keeps the focus");

  choose("bots");
  switcher.shadowRoot = { activeElement: row };
  choose("tasks");
  assert.deepEqual(focused, ["tasks"]);
});

test("orders each tab by when a conversation last finished, not by when it was last looked at", () => {
  const switcher = switcherHost();
  switcher.open(
    lists({
      bots: [
        entry("bot-earlier", { lastCompletedMs: 1, updatedMs: 900 }),
        entry("bot-later", { lastCompletedMs: 2, updatedMs: 3 }),
      ],
      tasks: [
        // Opening a Claude Task moves its recency to now, which would carry a
        // Task nobody ran to the top.
        entry("looked-at", { recencyMs: 400, lastCompletedMs: 1 }),
        entry("finished-last", { lastCompletedMs: 3 }),
      ],
    }),
    "bots",
  );

  assert.deepEqual(ids(switcher, "bots"), ["bot-later", "bot-earlier"]);
  assert.deepEqual(ids(switcher, "tasks"), ["finished-last", "looked-at"]);
});

test("leads each part with the conversations that have not finished a turn", () => {
  const switcher = switcherHost();
  switcher.open(
    lists({
      bots: [
        entry("bot-finished", { lastCompletedMs: 5 }),
        entry("bot-started-earlier", { updatedMs: 1 }),
        entry("bot-started-later", { updatedMs: 2 }),
      ],
      tasks: [
        entry("finished-last", { lastCompletedMs: 5 }),
        entry("started-earlier", { recencyMs: 1 }),
        entry("started-later", { recencyMs: 2 }),
        entry("pinned-finished", { lastCompletedMs: 4 }, { pinned: true }),
        entry("pinned-started", { recencyMs: 3 }, { pinned: true }),
      ],
    }),
    "tasks",
  );

  assert.deepEqual(ids(switcher, "bots"), [
    "bot-started-later",
    "bot-started-earlier",
    "bot-finished",
  ]);
  assert.deepEqual(ids(switcher, "tasks"), [
    "pinned-started",
    "pinned-finished",
    "started-later",
    "started-earlier",
    "finished-last",
  ]);
});

test("puts the pinned Tasks first, each part by when it last finished", () => {
  const switcher = switcherHost();
  switcher.open(
    lists({
      tasks: [
        entry("finished-last", { lastCompletedMs: 5 }),
        entry("pinned-earlier", { lastCompletedMs: 1 }, { pinned: true }),
        entry("pinned-later", { lastCompletedMs: 3 }, { pinned: true }),
        entry("finished-before", { lastCompletedMs: 4 }),
      ],
    }),
    "tasks",
  );

  assert.deepEqual(ids(switcher, "tasks"), [
    "pinned-later",
    "pinned-earlier",
    "finished-last",
    "finished-before",
  ]);
  assert.match(
    html(switcher),
    /data-conversation-id="pinned-earlier".*?<\/li><li class="switcher-divider" role="separator"><\/li><li[^>]*data-conversation-id="finished-last"/,
  );

  for (const pinned of [true, false]) {
    const single = switcherHost();
    single.open(
      lists({ tasks: [entry("a", {}, { pinned }), entry("b", {}, { pinned })] }),
      "tasks",
    );
    assert.doesNotMatch(html(single), /switcher-divider/);
  }
});

test("takes a tab's order from its first loaded list and holds it from then on", () => {
  const switcher = switcherHost();
  switcher.open(lists({ bots: "loading", tasks: "failed" }), "bots");

  const older = (lastCompletedMs) => entry("older", { lastCompletedMs });
  const newer = entry("newer", { lastCompletedMs: 2 });
  switcher.updateLists(lists({ bots: [older(1), newer], tasks: "failed" }));
  assert.deepEqual(ids(switcher, "bots"), ["newer", "older"]);

  switcher.updateLists(lists({ bots: [older(3), newer], tasks: [older(3), newer] }));
  assert.deepEqual(ids(switcher, "bots"), ["newer", "older"], "a loaded list holds its order");
  assert.deepEqual(ids(switcher, "tasks"), ["older", "newer"]);
});

test("drops the conversations a newer snapshot no longer has", () => {
  const switcher = switcherHost();
  switcher.open(lists({ tasks: [entry("thread-1"), entry("thread-2")] }), "tasks");

  assert.equal(switcher.updateLists(lists({ tasks: [entry("thread-2")] })), true);
  assert.deepEqual(ids(switcher, "tasks"), ["thread-2"]);
});

test("tells a list that is loading from one that failed and one that is empty", () => {
  const switcher = switcherHost();
  switcher.open(lists({ bots: "loading", tasks: "loading" }), "bots");
  assert.match(html(switcher), /<caffold-loading-text class="switcher-empty">Loading bots…<\/caffold-loading-text>/);
  assert.match(html(switcher), /<caffold-loading-text class="switcher-empty">Loading tasks…<\/caffold-loading-text>/);

  switcher.updateLists(lists({ bots: "failed", tasks: "failed" }));
  assert.match(html(switcher), /<p class="switcher-empty" role="alert">Could not load bots.<\/p>/);
  assert.match(html(switcher), /<p class="switcher-empty" role="alert">Could not load tasks.<\/p>/);

  switcher.updateLists(lists({ bots: [], tasks: [] }));
  assert.match(html(switcher), /<p class="switcher-empty">No bots yet<\/p>/);
  assert.match(html(switcher), /<p class="switcher-empty">No active tasks.<\/p>/);
});

test("draws each row's title, place, and the one thing it says about the conversation", () => {
  const switcher = switcherHost();
  switcher.open(
    lists({
      bots: [entry("bot-1", {}, { title: "Planner", place: "Caffold" })],
      tasks: [
        entry(
          "thread-1",
          { unseen: true },
          { title: "Recovering task", place: "caffold", recovery: true },
        ),
        entry(
          "thread-2",
          { threadStatus: { type: "active", activeFlags: [] }, lastCompletedMs: 0 },
          { title: "Running task" },
        ),
      ],
    }),
    "tasks",
  );

  const drawn = html(switcher);
  assert.match(drawn, /<li class="switcher-item" data-conversation-id="bot-1" data-conversation-recovery="false"><button type="button" class="switcher-row" data-conversation-status="idle" title="Planner" aria-label="Open bot: Planner in Caffold"/);
  assert.match(drawn, /<li class="switcher-item" data-conversation-id="thread-1" data-conversation-recovery="true"><button type="button" class="switcher-row" data-conversation-status="idle" title="Recovering task" aria-label="Open task: Recovering task in caffold"/);
  assert.match(drawn, /<span class="switcher-row-place" dir="auto" title="caffold">caffold<\/span>/);
  assert.match(drawn, /<span class="switcher-row-meta switcher-row-unseen" title="Completed - not viewed"/);
  assert.match(drawn, /data-conversation-recovery="false"><button type="button" class="switcher-row" data-conversation-status="running" title="Running task" aria-label="Open task: Running task"/);
  assert.match(drawn, /<caffold-conversation-status-chip class="switcher-row-meta switcher-row-status" \.task="" staggered><\/caffold-conversation-status-chip>/);
});

test("draws no unviewed completion on the conversation open now", () => {
  const switcher = switcherHost();
  const tasks = [
    entry("thread-open", { unseen: true, lastCompletedMs: 2_000 }),
    entry("thread-other", { unseen: true, lastCompletedMs: 1_000 }),
  ];

  switcher.open(lists({ tasks }, "thread-open"), "tasks");
  assert.doesNotMatch(row(switcher, "thread-open"), /switcher-row-unseen/);
  assert.match(row(switcher, "thread-open"), /<time class="switcher-row-meta switcher-row-time"/);
  assert.match(row(switcher, "thread-other"), /switcher-row-unseen/);

  switcher.updateLists(lists({ tasks }, "thread-other"));
  assert.match(row(switcher, "thread-open"), /switcher-row-unseen/);
  assert.doesNotMatch(row(switcher, "thread-other"), /switcher-row-unseen/);
});

test("draws what a conversation is doing before its unviewed completion", () => {
  const switcher = switcherHost();
  switcher.open(
    lists({
      tasks: [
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
      ],
    }),
    "tasks",
  );

  for (const id of ["thread-running", "thread-background"]) {
    assert.match(row(switcher, id), /<caffold-conversation-status-chip class="switcher-row-meta switcher-row-status"/);
    assert.doesNotMatch(row(switcher, id), /switcher-row-unseen/);
  }
  assert.match(row(switcher, "thread-resting"), /switcher-row-unseen/);
});

test("marks a tab as a folded group's header is marked", () => {
  const switcher = switcherHost();
  const status = /<caffold-conversation-status-chip slot="(\w+)"/g;
  const unseen = /<span slot="(\w+)"/g;
  const marks = (pattern) =>
    [...html(switcher).matchAll(pattern)].map(([, tab]) => tab);

  switcher.open(
    lists(
      {
        bots: [entry("bot-open", { unseen: true }), entry("bot-resting")],
        tasks: [
          entry("resting", { unseen: true }),
          entry("running", { threadStatus: { type: "active", activeFlags: [] } }),
        ],
      },
      "bot-open",
    ),
    "bots",
  );
  assert.deepEqual(marks(status), ["tasks"]);
  assert.deepEqual(marks(unseen), [], "the open Bot's own completion is no news");

  switcher.updateLists(
    lists({
      bots: [entry("bot-open", { unseen: true }), entry("bot-resting")],
      tasks: [entry("resting"), entry("running")],
    }),
  );
  assert.deepEqual(marks(status), []);
  assert.deepEqual(marks(unseen), ["bots"]);
});

test("takes no snapshot while it is closed", () => {
  const switcher = switcherHost();

  assert.equal(switcher.updateLists(lists({ tasks: [entry("thread-1")] })), false);
  assert.deepEqual(ids(switcher, "tasks"), []);
});

function switcherHost() {
  const dialog = {
    open: false,

    close() {
      this.open = false;
    },

    showModal() {
      this.open = true;
    },
  };
  const held = () => ({
    state: "loading",
    order: [],
    pinnedAtOpen: new Set(),
    conversations: new Map(),
  });
  const scrollports = new Map(
    ["bots", "tasks"].map((tab) => [
      tab,
      { scrollTop: 120, contains: () => false },
    ]),
  );
  const switcher = Object.create(
    Switcher.prototype,
    Object.getOwnPropertyDescriptors({
      tab: "bots",
      openId: "",
      lists: { bots: held(), tasks: held() },
      dialog,
      shadowRoot: { activeElement: null },
      draw() {},
      dispatchEvent() {},
    }),
  );
  switcher.hints = new ActionHints(switcher);
  switcher.surfaces = new ScrollSurfaces(switcher);
  switcher.keyboard = new KeyboardContexts(switcher);
  switcher.items = new DrawnRefs(switcher);
  switcher.scrollports = {
    get: (tab) => scrollports.get(tab),
    of: (tab) => new DrawnRefs(switcher).of(tab),
  };
  return switcher;
}

// A list is given as its conversations, or as why it has none.
function lists({ bots = [], tasks = [] } = {}, openId = "") {
  const list = (given) =>
    typeof given === "string"
      ? { state: given, conversations: [] }
      : { state: "loaded", conversations: given };
  return { bots: list(bots), tasks: list(tasks), openId };
}

function entry(id, thread = {}, conversation = {}) {
  return {
    id,
    title: id,
    place: "",
    pinned: false,
    recovery: false,
    ...conversation,
    thread: {
      taskId: id,
      threadStatus: { type: "idle" },
      backgroundWork: false,
      unseen: false,
      lastCompletedMs: null,
      recencyMs: null,
      updatedMs: 0,
      ...thread,
    },
  };
}

function ids(switcher, tab) {
  const list = html(switcher)
    .split("data-switcher-tab=")
    .find((part) => part.startsWith(`"${tab}"`));
  return [...list.matchAll(/data-conversation-id="([^"]+)"/g)].map(
    ([, id]) => id,
  );
}

function row(switcher, id) {
  return html(switcher).match(
    new RegExp(`data-conversation-id="${id}".*?</li>`),
  )[0];
}

function html(switcher) {
  return templateHtml(switcher.render())
    .replace(/\s+/g, " ")
    .replaceAll(" >", ">")
    .replaceAll("> <", "><")
    .trim();
}
