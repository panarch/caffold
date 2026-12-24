import assert from "node:assert/strict";
import test from "node:test";

globalThis.window = {
  location: { origin: "http://caffold.test" },
};

const { parseRoute, routeEquals, routeUrl } = await import(
  "../navigation-routes.js"
);
const { NAVIGATION_HISTORY_ACTION, NavigationHistory } = await import(
  "./navigation-history.js"
);

const { PUSH, REPLACE, TRAVERSE, NONE } = NAVIGATION_HISTORY_ACTION;

// Walks a person's route requests through the history and reports what the
// browser was asked to do at each step.
function walk(urls, { start = "/" } = {}) {
  const history = new NavigationHistory();
  let record;
  let length = 1;
  const port = {
    get length() { return length; },
    firstRetainedDepth: 0,

    write(entry, next) {
      if (entry.action === PUSH) length++;
      record = next;
    },

    saveTabs() {},
  };
  history.arrive(parseRoute(start), null, "initial", port);

  const steps = [];
  for (const url of urls) {
    const route = parseRoute(url);
    const entries = history.plan({ type: "open-route", route }).entries;
    const decision = entries.at(-1);
    steps.push({
      url,
      action: decision.action,
      beneath: decision.beneath ? routeUrl(decision.beneath) : null,
    });
    if (decision.action === TRAVERSE) {
      continue;
    }
    history.apply(entries, port);
  }

  return { history, steps, record };
}

// Plays route requests, links, tab choices, Back, and Forward against a list
// standing in for the browser history, the way the App Shell drives it. Back
// from the first entry answers null: it leaves the application.
function browser(start = "/", initialRecord = null) {
  const history = new NavigationHistory();
  const entries = [{ url: start, record: initialRecord }];
  let index = 0;
  let current = parseRoute(start);

  const port = {
    get index() { return index; },
    get length() { return entries.length; },
    firstRetainedDepth: 0,

    write(entry, record) {
      const written = { url: routeUrl(entry.route), record };
      if (entry.action === PUSH) {
        entries.splice(index + 1);
        entries.push(written);
        index++;
      } else {
        entries[index] = written;
      }
    },

    go(distance) { index += distance; },
    saveTabs() {},
  };

  function arrive(cause = "traversal") {
    const { url, record } = entries[index];
    const destination = history.arrive(parseRoute(url), record, cause, port);
    if (!destination) return arrive();
    if (!routeEquals(destination.route, parseRoute(entries[index].url))) {
      history.apply(history.plan({ type: "canonicalize", route: destination.route }).entries, port);
    }
    current = destination.route;
    return routeUrl(current);
  }
  arrive("initial");

  function navigate({ entries, destination }) {
    if (history.apply(entries, port)) current = destination.route;
    else arrive();
  }

  return {
    history,
    get url() {
      return routeUrl(current);
    },
    get selectedTab() { return history.selectedTab; },
    get record() { return entries[index].record; },
    get length() {
      return entries.length;
    },

    go(url, type = "open-route") {
      const route = parseRoute(url);
      navigate(history.plan({ type, route }));
    },

    follow(url) {
      const route = parseRoute(url);
      entries.splice(index + 1);
      entries.push({ url: routeUrl(route), record: null });
      index += 1;
      arrive("navigation");
    },

    tab(name, fallback) {
      navigate(history.plan({ type: "select-tab", tab: name, route: parseRoute(fallback) }));
    },

    back() {
      if (index === 0) {
        return null;
      }
      index -= 1;
      return arrive();
    },

    forward() {
      if (index === entries.length - 1) {
        return null;
      }
      index += 1;
      return arrive();
    },
  };
}

test("adds an entry when opening an ordinary detail above its source", () => {
  const { steps } = walk([
    "/tasks/thread",
    "/tasks/thread/review",
    "/tasks/thread/git/log",
    "/tasks/thread/git/log?sha=abc",
    "/tasks/thread/github/issues/42",
    "/tasks/thread/github/issues/43",
    "/?section=repo-1",
    "/?section=repo-1&surface=terminal",
    "/tasks/new",
  ]);

  assert.deepEqual(
    steps.map((step) => step.action),
    steps.map(() => PUSH),
  );
  // Each entry records the screen it was reached from.
  assert.deepEqual(
    steps.map((step) => step.beneath),
    ["/", ...steps.slice(0, -1).map((step) => step.url)],
  );
});

test("adds an entry for another Review file, line, Note, or Settings page", () => {
  const { steps } = walk(
    [
      "/tasks/thread/review?file=a.rs",
      "/tasks/thread/review?file=b.rs",
      "/tasks/thread/review?file=b.rs&line=40",
      "/notes/note-1",
      "/notes/note-2",
      "/settings/appearance",
      "/settings/keyboard",
    ],
    { start: "/tasks/thread/review" },
  );

  assert.deepEqual(
    steps.map((step) => step.action),
    steps.map(() => PUSH),
  );
});

test("replaces the entry when only how the same screen is shown changes", () => {
  const cases = [
    ["/tasks/thread/review", "/tasks/thread/review?view=source"],
    ["/tasks/thread/review", "/tasks/thread/review?nav=files"],
    ["/tasks/thread/review", "/tasks/thread/review?scope=branch&base=main"],
    [
      "/tasks/thread/review?file=a.rs",
      "/tasks/thread/review?file=a.rs&find=references&at=a.rs%3A3%3A5",
    ],
    ["/tasks/thread/git/compare?base=a", "/tasks/thread/git/compare?base=b&head=c"],
    ["/tasks/thread/git/log", "/tasks/thread/git/log?page=2"],
    ["/tasks/thread/github/pulls", "/tasks/thread/github/pulls?page=3"],
    ["/tasks/new", "/tasks/new?cwd=%2Frepo"],
    ["/notes/note-1", "/notes/note-1?beside=note-2"],
    ["/notes/note-1?beside=note-2", "/notes/note-1?beside=note-3"],
    ["/?section=repo-1&surface=git&tool=log", "/?section=repo-1&surface=git&tool=log&page=2"],
  ];

  for (const [from, to] of cases) {
    const { steps } = walk([from, to]);
    assert.equal(steps[1].action, REPLACE, `${from} -> ${to}`);
    // The entry under it stays the one the screen was reached from.
    assert.equal(steps[1].beneath, steps[0].beneath, `${from} -> ${to}`);
  }
});

test("rewinds going up when the entry under shows that screen", () => {
  const { history } = walk([
    "/tasks/thread/review",
    "/tasks/thread/review?file=src%2Flib.rs",
  ]);

  const [up] = history.plan({ type: "open-route", route: parseRoute("/tasks/thread/review") }).entries;
  assert.equal(up.action, TRAVERSE);
});

test("rewinds going up to a screen the entry under shows in another way", () => {
  const { history } = walk([
    "/tasks/thread/review",
    "/tasks/thread/review?file=src%2Flib.rs",
    "/tasks/thread/review?view=source&file=src%2Flib.rs",
  ]);

  const [up] = history.plan({ type: "open-route", route: parseRoute("/tasks/thread/review?view=source") }).entries;
  assert.equal(up.action, TRAVERSE);
});

test("takes the entry's place going up when the entry under shows another screen", () => {
  // A screen above the one under it is two levels up, not the entry under.
  const deeper = walk([
    "/tasks/thread/git/log",
    "/tasks/thread/git/log?sha=abc",
    "/tasks/thread/git/log?sha=abc&file=a.rs",
  ]);
  const [toLog] = deeper.history.plan({ type: "open-route", route: parseRoute("/tasks/thread/git/log") }).entries;
  assert.equal(toLog.action, REPLACE);

  // Nothing is under the only entry.
  const { history } = browser("/tasks/thread/review?file=a.rs", { beneath: null });
  const [toReview] = history.plan({ type: "open-route", route: parseRoute("/tasks/thread/review") }).entries;
  assert.equal(toReview.action, REPLACE);
});

test("opens the last Settings page as one entry when choosing its tab", () => {
  const { history } = walk([
    "/tasks/thread/review",
    "/tasks/thread/review?file=src%2Flib.rs",
    "/notes/note-1",
    "/settings/voice",
    "/tasks/thread/review?file=src%2Flib.rs",
  ]);

  assert.equal(
    history.tabRoutes().tasks,
    "/tasks/thread/review?file=src%2Flib.rs",
  );
  assert.equal(history.tabRoutes().notes, "/notes/note-1");

  const toSettings = history.plan({ type: "select-tab", tab: "settings", route: parseRoute("/settings") }).entries;
  assert.deepEqual(toSettings.map((entry) => routeUrl(entry.route)), [
    "/settings/voice",
  ]);
  assert.deepEqual(toSettings.map((entry) => entry.action), [PUSH]);
});

test("opens an unvisited tab at the route its owner supplies", () => {
  const { history } = walk([]);

  const fallback = parseRoute("/settings/codex");
  const entries = history.plan({ type: "select-tab", tab: "settings", route: fallback }).entries;
  assert.equal(routeUrl(entries.at(-1).route), "/settings/codex");
  assert.equal(history.tabRoutes().settings, null);
});

test("repeats the current route without touching the history", () => {
  const { history } = walk(["/tasks/thread"]);

  const [decision] = history.plan({ type: "open-route", route: parseRoute("/tasks/thread") }).entries;
  assert.equal(decision.action, NONE);
});

test("replaces the entry for a correction and keeps the one under it", () => {
  const { history } = walk(["/tasks/thread", "/tasks/thread/review"]);

  const [correction] = history.plan({ type: "canonicalize", route: parseRoute("/") }).entries;
  assert.equal(correction.action, REPLACE);
  assert.equal(routeUrl(correction.beneath), "/tasks/thread");
});

test("records a native link on top of the screen it was followed from", () => {
  const { history } = walk(["/tasks/thread"]);

  for (const url of [
    "/tasks/thread/review?nav=files&view=source&file=planner.rs",
    "/notes/note-1",
  ]) {
    const [link] = history.plan({ type: "follow-link", route: parseRoute(url), browserPushed: true }).entries;
    // The browser already holds the entry, so only its record is written.
    assert.equal(link.action, REPLACE, url);
    assert.equal(routeUrl(link.route), url);
    assert.equal(routeUrl(link.beneath), "/tasks/thread", url);
  }
});

test("writes the screens under a route the browser reached from outside", () => {
  const cases = [
    ["/", ["/"]],
    ["/notes", ["/notes"]],
    ["/settings", ["/settings"]],
    ["/notes/note-1", ["/notes", "/notes/note-1"]],
    ["/settings/appearance", ["/settings", "/settings/appearance"]],
    ["/tasks/thread", ["/", "/tasks/thread"]],
    [
      "/tasks/thread/github/pulls/12/files?file=src%2Flib.rs",
      [
        "/",
        "/tasks/thread/github/pulls",
        "/tasks/thread/github/pulls/12",
        "/tasks/thread/github/pulls/12/files",
        "/tasks/thread/github/pulls/12/files?file=src%2Flib.rs",
      ],
    ],
  ];

  for (const [url, expected] of cases) {
    const history = new NavigationHistory();
    const entries = history.plan({ type: "open-address", route: parseRoute(url) }).entries;
    assert.deepEqual(entries.map((entry) => routeUrl(entry.route)), expected, url);
    // The entry the browser already holds is reused and the rest are added,
    // each recording the screen written before it.
    assert.deepEqual(
      entries.map((entry) => entry.action),
      expected.map((_, index) => (index === 0 ? REPLACE : PUSH)),
      url,
    );
    assert.deepEqual(
      entries.map((entry) => (entry.beneath ? routeUrl(entry.beneath) : null)),
      [null, ...expected.slice(0, -1)],
      url,
    );
  }
});

test("a notification above a Settings page reuses the visit's list", () => {
  const visit = browser("/settings/appearance");
  visit.go("/tasks/thread", "activate-task");
  assert.equal(visit.url, "/tasks/thread");
  assert.equal(visit.back(), "/");
  assert.equal(visit.forward(), "/tasks/thread");
  visit.tab("settings", "/settings");
  assert.equal(visit.url, "/settings/appearance");
});

test("a notification appends only its Conversation when Tasks is already at its list", () => {
  const fromHome = walk([]);
  const overHome = fromHome.history.plan({ type: "activate-task", route: parseRoute("/tasks/thread") }).entries;
  assert.deepEqual(overHome.map((entry) => routeUrl(entry.route)), [
    "/tasks/thread",
  ]);
  assert.deepEqual(overHome.map((entry) => entry.action), [PUSH]);
  assert.deepEqual(overHome.map((entry) => routeUrl(entry.beneath)), ["/"]);
});

test("restores the record of the entry the browser reached", () => {
  const file = parseRoute("/tasks/thread/review?file=a.rs");
  const { record } = walk(["/tasks/thread/review", routeUrl(file)]);
  assert.deepEqual(record, { beneath: "/tasks/thread/review", depth: 2 });

  const reached = browser(routeUrl(file), record);
  const [up] = reached.history.plan({ type: "open-route", route: parseRoute("/tasks/thread/review") }).entries;
  assert.equal(up.action, TRAVERSE);

  // A record without the route under it, such as one written by an earlier
  // build, leaves nothing to rewind to.
  const earlier = browser(routeUrl(file), { tabs: {}, descentRun: 2 });
  earlier.go("/tasks/thread/review");
  assert.deepEqual(earlier.record, { beneath: null, depth: 0 });
});

test("remembers each tab's last screen however it was reached", () => {
  const { history } = browser("/tasks/thread");
  history.arrive(parseRoute("/notes/note-1"), { beneath: "/tasks/thread" }, "traversal", { saveTabs() {} });
  assert.deepEqual(history.tabRoutes(), {
    tasks: "/tasks/thread",
    notes: "/notes/note-1",
    bots: null, settings: null,
  });
});

test("takes back kept tab screens only for the tab each belongs to", () => {
  const history = new NavigationHistory();
  history.restoreTabRoutes({
    tasks: "/notes/note-1",
    notes: "/notes/note-2",
    settings: "//elsewhere.test/settings/voice",
  });

  assert.deepEqual(history.tabRoutes(), { tasks: null, notes: "/notes/note-2", bots: null, settings: null });

  for (const stored of [null, "text", 3, { tasks: 4 }]) {
    const empty = new NavigationHistory();
    empty.restoreTabRoutes(stored);
    assert.deepEqual(empty.tabRoutes(), { tasks: null, notes: null, bots: null, settings: null });
  }
});

test("Back from Review returns to the Conversation it was opened from", () => {
  const conversation = browser();
  conversation.go("/tasks/one");
  conversation.go("/tasks/one/review");
  assert.equal(conversation.back(), "/tasks/one");
  assert.equal(conversation.back(), "/");
  assert.equal(conversation.forward(), "/tasks/one");
  assert.equal(conversation.forward(), "/tasks/one/review");
});

test("opening another Conversation starts its history at the Tasks list", () => {
  const tasks = browser();
  tasks.go("/tasks/one");
  tasks.go("/tasks/two");
  tasks.go("/tasks/three");
  assert.equal(tasks.back(), "/");
  assert.equal(tasks.forward(), "/tasks/three");
  assert.equal(tasks.back(), "/");
  assert.equal(tasks.back(), null);
});

test("explicitly choosing Conversation from Review opens it above the list", () => {
  const visit = browser("/tasks/one");
  visit.go("/tasks/one/review");
  visit.go("/tasks/one");
  assert.equal(visit.back(), "/");
  assert.equal(visit.forward(), "/tasks/one");
  assert.equal(visit.forward(), null);
});

test("Back through Review files retraces the files visited", () => {
  const files = browser("/tasks/one/review");
  files.go("/tasks/one/review?file=a.rs");
  files.go("/tasks/one/review?file=b.rs");
  files.go("/tasks/one/review?file=c.rs");
  assert.deepEqual(
    [files.back(), files.back(), files.back()],
    [
      "/tasks/one/review?file=b.rs",
      "/tasks/one/review?file=a.rs",
      "/tasks/one/review",
    ],
  );
});

test("choosing Notes opens only the list on a first visit or when the tab remembers the list", () => {
  const visit = browser("/tasks/one");
  visit.tab("notes", "/notes");
  assert.equal(visit.url, "/notes");
  assert.equal(visit.back(), null);

  visit.tab("tasks", "/");
  assert.equal(visit.url, "/tasks/one");
  visit.tab("notes", "/notes");
  assert.equal(visit.url, "/notes");
  assert.equal(visit.back(), null);
});

test("Back after choosing remembered Settings returns to the previous screen", () => {
  const settings = browser();
  settings.tab("settings", "/settings");
  settings.go("/settings/voice");
  settings.tab("tasks", "/");
  settings.go("/tasks/one");
  settings.tab("settings", "/settings");
  assert.equal(settings.url, "/settings/voice");
  assert.equal(settings.back(), "/tasks/one");
});

test("a resumed Conversation opens over Tasks and preserves the Notes tab", () => {
  const notes = browser();
  notes.go("/tasks/one");
  notes.tab("notes", "/notes");
  notes.go("/notes/note-1");
  notes.tab("tasks", "/");
  assert.equal(notes.url, "/tasks/one");
  assert.equal(notes.back(), "/");
  assert.equal(notes.forward(), "/tasks/one");
  notes.tab("notes", "/notes");
  assert.equal(notes.url, "/notes/note-1");
});

test("after going Back from a Task link the Notes tab still reopens its own Note", () => {
  const link = browser();
  link.tab("notes", "/notes");
  link.go("/notes/note-0");
  link.tab("tasks", "/");
  link.go("/tasks/one");
  link.follow("/notes/note-1");
  assert.equal(link.back(), "/tasks/one");
  link.go("/tasks/two");
  link.tab("notes", "/notes");
  assert.equal(link.url, "/notes/note-0");
  assert.equal(link.back(), "/notes");
  assert.equal(link.back(), null);
});

test("Tasks resumes linked Notes with their return path and independent Notes position", () => {
  const visit = browser("/notes/draft");
  visit.tab("tasks", "/");
  visit.go("/tasks/one");
  visit.follow("/notes/journal");
  assert.equal(visit.selectedTab, "tasks");
  visit.follow("/notes/next");
  visit.go("/notes/next?beside=other");
  assert.deepEqual(visit.history.tabRoutes(), {
    tasks: { route: "/notes/next?beside=other", taskTrail: ["/tasks/one", "/notes/journal"] },
    notes: "/notes/draft", bots: null, settings: null,
  });

  visit.tab("notes", "/notes");
  assert.equal(visit.url, "/notes/draft");
  assert.equal(visit.selectedTab, "notes");
  visit.tab("tasks", "/");
  assert.equal(visit.url, "/notes/next?beside=other");
  assert.equal(visit.selectedTab, "tasks");

  assert.equal(visit.back(), "/notes/journal");
  assert.equal(visit.selectedTab, "tasks");
  assert.equal(visit.back(), "/tasks/one");
  assert.equal(visit.back(), "/");
  assert.equal(visit.forward(), "/tasks/one");
  assert.equal(visit.forward(), "/notes/journal");
  assert.equal(visit.selectedTab, "tasks");
});

test("a bot keeps its own path through Notes and back to its list", () => {
  const visit = browser("/bots");
  visit.go("/bots/one");
  visit.follow("/notes/shared");
  assert.equal(visit.selectedTab, "bots");
  visit.tab("tasks", "/");
  visit.tab("bots", "/bots");
  assert.equal(visit.url, "/notes/shared");
  assert.equal(visit.back(), "/bots/one");
  assert.equal(visit.back(), "/bots");
});

test("the same Note has separate owners and Back destinations", () => {
  const visit = browser("/notes/same");
  visit.tab("tasks", "/");
  visit.go("/tasks/one");
  visit.follow("/notes/same");
  visit.tab("notes", "/notes");
  assert.equal(visit.url, "/notes/same");
  assert.equal(visit.selectedTab, "notes");
  assert.equal(visit.back(), "/notes");
  assert.equal(visit.forward(), "/notes/same");

  visit.tab("tasks", "/");
  assert.equal(visit.url, "/notes/same");
  assert.equal(visit.selectedTab, "tasks");
  assert.equal(visit.back(), "/tasks/one");
});

test("reselecting Tasks can retrace nested Notes after the browser evicts their entries", () => {
  const visit = browser("/notes/journal", {
    beneath: "/notes/first",
    depth: 3,
    taskTrail: ["/tasks/one", "/notes/first"],
  });

  visit.tab("tasks", "/");
  assert.equal(visit.url, "/notes/first");
  assert.equal(visit.selectedTab, "tasks");
  assert.deepEqual(visit.record, { beneath: null, depth: 0, taskTrail: ["/tasks/one"] });

  visit.tab("tasks", "/");
  assert.equal(visit.url, "/tasks/one");
  assert.equal(visit.selectedTab, "tasks");
  assert.equal(visit.history.tabRoutes().notes, null);
  assert.equal(visit.back(), "/");
  assert.equal(visit.forward(), "/tasks/one");
});

test("a Task link leaves an unvisited Notes tab at its list", () => {
  const visit = browser("/tasks/one");
  visit.follow("/notes/journal");
  visit.tab("notes", "/notes");
  assert.equal(visit.url, "/notes");
  visit.tab("tasks", "/");
  assert.equal(visit.url, "/notes/journal");
  visit.tab("tasks", "/");
  assert.equal(visit.url, "/tasks/one");
});

test("restores a Task's linked Note only with a valid same-origin Task return path", () => {
  const history = new NavigationHistory();
  history.restoreTabRoutes({
    tasks: { route: "/notes/log?beside=other", taskTrail: ["/tasks/one", "/notes/references"] },
    notes: "/notes/draft",
  });
  assert.deepEqual(history.tabRoutes(), {
    tasks: { route: "/notes/log?beside=other", taskTrail: ["/tasks/one", "/notes/references"] },
    notes: "/notes/draft", bots: null, settings: null,
  });

  const invalid = new NavigationHistory();
  invalid.restoreTabRoutes({ tasks: { route: "/notes/log", taskTrail: ["https://elsewhere.test/tasks/one"] } });
  assert.equal(invalid.tabRoutes().tasks, null);
  invalid.restoreTabRoutes({ tasks: { route: "/notes/log", taskTrail: ["/notes/draft"] } });
  assert.equal(invalid.tabRoutes().tasks, null);
  invalid.restoreTabRoutes({ tasks: { route: "/notes/log", taskTrail: ["/tasks/one", "/settings"] } });
  assert.equal(invalid.tabRoutes().tasks, null);

  invalid.arrive(parseRoute("/notes/draft"), { beneath: "/tasks/one" }, "initial", { saveTabs() {} });
  assert.equal(invalid.selectedTab, "notes");
});

test("a failed write only remembers the entries the browser accepted", () => {
  const history = new NavigationHistory();
  const target = parseRoute("/notes/draft");
  const plan = history.plan({ type: "open-address", route: target }).entries;
  const displayed = [];
  let accepted;
  const port = {
    length: 1,
    firstRetainedDepth: 0,

    write(entry, record) {
      if (entry.action === PUSH) {
        throw new Error("write rejected");
      }
      accepted = record;
    },

    saveTabs() {},
    showAfterInterruptedWrite: (route) => displayed.push(routeUrl(route)),
  };

  assert.throws(() => history.apply(plan, port), /write rejected/);
  assert.deepEqual(displayed, ["/notes"]);
  assert.equal(history.ready, true);
  assert.deepEqual(history.tabRoutes(), { tasks: null, notes: "/notes", bots: null, settings: null });
  assert.deepEqual(accepted, { beneath: null, depth: 0 });
});

test("the Notes tab reopens the last Note reached by Back", () => {
  const walkedBack = browser();
  walkedBack.tab("notes", "/notes");
  walkedBack.go("/notes/note-1");
  walkedBack.go("/notes/note-2");
  assert.equal(walkedBack.back(), "/notes/note-1");
  walkedBack.tab("tasks", "/");
  walkedBack.tab("notes", "/notes");
  assert.equal(walkedBack.url, "/notes/note-1");
});

test("reopens a Note pair from the Tasks list and restores both Notes on Forward", () => {
  const visit = browser("/notes/one?beside=two");
  visit.tab("tasks", "/");
  assert.equal(visit.url, "/");
  visit.tab("notes", "/notes");
  assert.equal(visit.url, "/notes/one?beside=two");
  assert.equal(visit.back(), "/notes");
  assert.equal(visit.forward(), "/notes/one?beside=two");
  assert.equal(visit.back(), "/notes");
  assert.equal(visit.back(), null);
});

test("reopens a Note from a nested Settings visit with the Notes list at its start", () => {
  const visit = browser("/settings/appearance");
  visit.follow("/notes/one");
  assert.equal(visit.back(), "/settings/appearance");
  visit.go("/settings/voice");
  visit.tab("notes", "/notes");
  assert.equal(visit.url, "/notes/one");
  assert.equal(visit.back(), "/notes");
  assert.equal(visit.back(), null);
});

test("going up never adds an entry, whatever is under the screen", () => {
  // Opened from the list, so going up rewinds and Forward returns.
  const list = browser();
  list.go("/tasks/one");
  const length = list.length;
  list.go("/");
  assert.equal(list.length, length);
  assert.equal(list.url, "/");
  assert.equal(list.forward(), "/tasks/one");

  // A tab reopened its last page. Going up puts its list at the start.
  const settings = browser();
  settings.tab("settings", "/settings");
  settings.go("/settings/appearance");
  settings.tab("tasks", "/");
  settings.go("/tasks/one");
  settings.tab("settings", "/settings");
  assert.equal(settings.url, "/settings/appearance");
  settings.go("/settings");
  assert.equal(settings.back(), null);

  // The viewer chosen on the file stays when going up rewinds to the list.
  const viewer = browser("/tasks/one/review");
  viewer.go("/tasks/one/review?file=a.rs");
  viewer.go("/tasks/one/review?view=source&file=a.rs");
  const before = viewer.length;
  viewer.go("/tasks/one/review?view=source");
  assert.equal(viewer.length, before);
  assert.equal(viewer.url, "/tasks/one/review?view=source");
  assert.equal(viewer.forward(), "/tasks/one/review?view=source&file=a.rs");
});

test("opens a switched Task over the Tasks list even from another Task's file", () => {
  const switched = browser("/notes/note-1");
  switched.go("/tasks/one");
  switched.go("/tasks/one/review?file=a.rs");
  switched.go("/tasks/two", "switch-task");
  switched.go("/tasks/two/review?file=old.rs");
  assert.equal(switched.back(), "/tasks/two");
  switched.go("/tasks/three", "switch-task");
  assert.equal(switched.forward(), null);
  switched.go("/tasks/three/review?file=b.rs");
  assert.equal(switched.back(), "/tasks/three");
  assert.equal(switched.back(), "/");
  assert.equal(switched.forward(), "/tasks/three");
  assert.equal(switched.back(), "/");
  assert.equal(switched.back(), null);
});

test("a recovery screen chosen in the switcher opens over the Tasks list from any screen", () => {
  for (const from of ["/bots/pm", "/notes/draft", "/settings/about", "/?section=repo-1", "/"]) {
    const visit = browser(from);
    visit.go("/tasks/lost/recovery", "switch-task");
    assert.equal(visit.back(), "/", from);
    assert.equal(visit.forward(), "/tasks/lost/recovery", from);
  }
});

test("choosing the same Conversation in the switcher keeps its entry", () => {
  const current = browser("/tasks/one");
  current.go("/tasks/one/review");
  assert.equal(current.back(), "/tasks/one");
  current.go("/tasks/one", "switch-task");
  assert.equal(current.forward(), "/tasks/one/review");
});

test("a committed browser link to a Conversation rebuilds its Tasks list", () => {
  const visit = browser("/notes/draft");
  visit.follow("/tasks/one");
  assert.equal(visit.url, "/tasks/one");
  assert.equal(visit.back(), "/");
  assert.equal(visit.forward(), "/tasks/one");
  visit.tab("notes", "/notes");
  assert.equal(visit.url, "/notes/draft");
});

test("creating a Task at Tasks home keeps the list underneath it", () => {
  const visit = browser("/");
  visit.go("/tasks/created", "correct-route");
  assert.equal(visit.back(), "/");
  assert.equal(visit.forward(), "/tasks/created");
});

test("creating a Task from explicit New Task replaces its entry", () => {
  const visit = browser("/tasks/new?cwd=src");
  visit.go("/tasks/created", "correct-route");
  assert.equal(visit.length, 2);
  assert.equal(visit.back(), "/");
  assert.equal(visit.forward(), "/tasks/created");
});

test("restoring a Conversation whose list entry was evicted rebuilds the list", () => {
  const visit = browser("/tasks/one", { beneath: "/", depth: 1 });
  assert.equal(visit.url, "/tasks/one");
  assert.equal(visit.back(), "/");
  assert.equal(visit.forward(), "/tasks/one");
});

test("changing how a screen is shown adds no entry", () => {
  const review = browser("/tasks/one/review");
  const length = review.length;
  review.go("/tasks/one/review?view=source");
  review.go("/tasks/one/review?view=source&nav=files");
  review.go("/tasks/one/git/log");
  review.go("/tasks/one/git/log?page=2");
  assert.equal(review.length, length + 1);
  assert.equal(review.back(), "/tasks/one/review?nav=files&view=source");
});

test("Back from an address opened from outside walks up its screens", () => {
  const deep = browser("/tasks/one/review?file=a.rs");
  assert.deepEqual(
    [deep.back(), deep.back(), deep.back()],
    ["/tasks/one/review", "/", null],
  );
});
