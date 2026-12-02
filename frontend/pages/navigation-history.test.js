import assert from "node:assert/strict";
import test from "node:test";

globalThis.window = {
  location: { origin: "http://caffold.test" },
};

const { isWorkspaceList, parseRoute, routeEquals, routeSamePlace, routeUrl } = await import(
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
  let current = parseRoute(start);
  for (const entry of history.resolveEntry(null, current, true)) {
    history.commit(entry);
  }

  const steps = [];
  for (const url of urls) {
    const route = parseRoute(url);
    const entries = history.resolve(current, route);
    const decision = entries.at(-1);
    steps.push({
      url,
      action: decision.action,
      beneath: decision.beneath ? routeUrl(decision.beneath) : null,
    });
    if (decision.action === TRAVERSE) {
      continue;
    }
    for (const entry of entries) {
      history.commit(entry);
    }
    current = route;
  }

  return { history, steps, current };
}

// Plays route requests, links, tab choices, Back, and Forward against a list
// standing in for the browser history, the way the App Shell drives it. Back
// from the first entry answers null: it leaves the application.
function browser(start = "/") {
  const history = new NavigationHistory();
  const entries = [{ url: start, record: null }];
  let index = 0;
  let current = parseRoute(start);

  const write = (chain) => {
    for (const entry of chain) {
      history.commit(entry);
      const written = { url: routeUrl(entry.route), record: history.record() };
      if (entry.action === PUSH) {
        entries.splice(index + 1);
        entries.push(written);
        index += 1;
      } else {
        entries[index] = written;
      }
    }
  };
  const arrive = () => {
    const { url, record } = entries[index];
    current = parseRoute(url);
    history.restore(record, current);
    return routeUrl(current);
  };

  write(history.resolveEntry(null, current, true));

  return {
    history,
    get url() {
      return routeUrl(current);
    },
    get length() {
      return entries.length;
    },
    go(url, source) {
      const route = parseRoute(url);
      const chain = history.resolve(current, route, source);
      if (chain[0].action === TRAVERSE) {
        const [first, ...then] = chain;
        index -= first.steps ?? 1;
        if (isWorkspaceList(first.route)) {
          history.restore(entries[index].record, null);
          write([history.workspaceListEntry(first.route), ...then]);
          current = route;
          return;
        }
        arrive();
        // The screen asked for opens even when the entry shows it another way.
        if (!routeEquals(current, route) && routeSamePlace(current, route)) {
          write(history.resolveCorrection(route));
          current = route;
        }
        return;
      }
      if (chain[0].action !== NONE) {
        write(chain);
      }
      current = route;
    },
    follow(url) {
      const route = parseRoute(url);
      entries.splice(index + 1);
      entries.push({ url: routeUrl(route), record: null });
      index += 1;
      write(history.resolveFollowedLink(current, route));
      current = route;
    },
    tab(name, fallback) {
      const route = history.routeForTab(name, parseRoute(fallback));
      this.go(routeUrl(route), "workspace-tab");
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

test("adds an entry for every move to another screen", () => {
  const { steps } = walk([
    "/tasks/thread",
    "/tasks/thread/review",
    "/tasks/thread/git/log",
    "/tasks/thread/git/log?sha=abc",
    "/tasks/thread/github/issues/42",
    "/tasks/thread/github/issues/43",
    "/tasks/other",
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
  const { history, current } = walk([
    "/tasks/thread/review",
    "/tasks/thread/review?file=src%2Flib.rs",
  ]);

  const [up] = history.resolve(current, parseRoute("/tasks/thread/review"));
  assert.equal(up.action, TRAVERSE);
});

test("rewinds going up to a screen the entry under shows in another way", () => {
  const { history, current } = walk([
    "/tasks/thread/review",
    "/tasks/thread/review?file=src%2Flib.rs",
    "/tasks/thread/review?view=source&file=src%2Flib.rs",
  ]);

  const [up] = history.resolve(
    current,
    parseRoute("/tasks/thread/review?view=source"),
  );
  assert.equal(up.action, TRAVERSE);
});

test("takes the entry's place going up when the entry under shows another screen", () => {
  // A screen above the one under it is two levels up, not the entry under.
  const deeper = walk([
    "/tasks/thread/git/log",
    "/tasks/thread/git/log?sha=abc",
    "/tasks/thread/git/log?sha=abc&file=a.rs",
  ]);
  const [toLog] = deeper.history.resolve(
    deeper.current,
    parseRoute("/tasks/thread/git/log"),
  );
  assert.equal(toLog.action, REPLACE);

  // Nothing is under the only entry.
  const history = new NavigationHistory();
  const file = parseRoute("/tasks/thread/review?file=a.rs");
  history.commit({ route: file, action: REPLACE, beneath: null });
  const [toReview] = history.resolve(file, parseRoute("/tasks/thread/review"));
  assert.equal(toReview.action, REPLACE);
});

test("opens the last Settings page as one entry when choosing its tab", () => {
  const { history, current } = walk([
    "/tasks/thread/review",
    "/tasks/thread/review?file=src%2Flib.rs",
    "/notes/note-1",
    "/settings/voice",
    "/tasks/thread/review?file=src%2Flib.rs",
  ]);

  assert.equal(
    routeUrl(history.routeForTab("tasks")),
    "/tasks/thread/review?file=src%2Flib.rs",
  );
  assert.equal(routeUrl(history.routeForTab("notes")), "/notes/note-1");
  const toSettings = history.resolve(current, history.routeForTab("settings"), "workspace-tab");
  assert.deepEqual(toSettings.map((entry) => routeUrl(entry.route)), [
    "/settings/voice",
  ]);
  assert.deepEqual(toSettings.map((entry) => entry.action), [PUSH]);
});

test("opens an unvisited tab at the route its owner supplies", () => {
  const { history } = walk([]);

  const fallback = parseRoute("/settings/codex");
  assert.equal(routeUrl(history.routeForTab("settings", fallback)), "/settings/codex");
  assert.equal(history.routeForTab("settings"), null);
});

test("repeats the current route without touching the history", () => {
  const { history, current } = walk(["/tasks/thread"]);

  const [decision] = history.resolve(current, parseRoute("/tasks/thread"));
  assert.equal(decision.action, NONE);
});

test("replaces the entry for a correction and keeps the one under it", () => {
  const { history } = walk(["/tasks/thread", "/tasks/thread/review"]);

  const [correction] = history.resolveCorrection(parseRoute("/"));
  assert.equal(correction.action, REPLACE);
  assert.equal(routeUrl(correction.beneath), "/tasks/thread");
});

test("records a native link on top of the screen it was followed from", () => {
  const { history, current } = walk(["/tasks/thread"]);

  for (const url of [
    "/tasks/thread/review?nav=files&view=source&file=planner.rs",
    "/notes/note-1",
  ]) {
    const [link] = history.resolveFollowedLink(current, parseRoute(url));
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
    const entries = history.resolveEntry(null, parseRoute(url), true);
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

test("opens a notification's Task over the screens it sits under", () => {
  // The screens under the Task go in, whatever the notification interrupted,
  // so Back reaches the Task list rather than what was on screen.
  const fromSettings = walk(["/settings/appearance"]);
  const task = parseRoute("/tasks/thread");
  const overSettings = fromSettings.history.resolveEntry(
    fromSettings.current,
    task,
    false,
  );
  assert.deepEqual(overSettings.map((entry) => routeUrl(entry.route)), [
    "/",
    "/tasks/thread",
  ]);
  assert.deepEqual(overSettings.map((entry) => entry.action), [PUSH, PUSH]);
  assert.deepEqual(overSettings.map((entry) => routeUrl(entry.beneath)), [
    "/settings/appearance",
    "/",
  ]);

  // The Task list is already the entry being left, so it is not written twice.
  const fromHome = walk([]);
  const overHome = fromHome.history.resolveEntry(fromHome.current, task, false);
  assert.deepEqual(overHome.map((entry) => routeUrl(entry.route)), [
    "/tasks/thread",
  ]);
  assert.deepEqual(overHome.map((entry) => entry.action), [PUSH]);
  assert.deepEqual(overHome.map((entry) => routeUrl(entry.beneath)), ["/"]);
});

test("restores the record of the entry the browser reached", () => {
  const file = parseRoute("/tasks/thread/review?file=a.rs");
  const { history } = walk(["/tasks/thread/review", routeUrl(file)]);
  const record = history.record();
  assert.deepEqual(record, { beneath: "/tasks/thread/review", depth: 2 });

  const reached = new NavigationHistory();
  reached.restore(record, file);
  const [up] = reached.resolve(file, parseRoute("/tasks/thread/review"));
  assert.equal(up.action, TRAVERSE);

  // A record without the route under it, such as one written by an earlier
  // build, leaves nothing to rewind to.
  const earlier = new NavigationHistory();
  earlier.restore({ tabs: {}, descentRun: 2 }, parseRoute("/tasks/thread/review?file=a.rs"));
  assert.deepEqual(earlier.record(), { beneath: null, depth: 0 });
});

test("remembers each tab's last screen however it was reached", () => {
  const history = new NavigationHistory();
  history.commit({ route: parseRoute("/tasks/thread"), action: PUSH, beneath: null });
  history.restore({ beneath: "/tasks/thread" }, parseRoute("/notes/note-1"));

  assert.equal(routeUrl(history.routeForTab("tasks")), "/tasks/thread");
  assert.equal(routeUrl(history.routeForTab("notes")), "/notes/note-1");
  assert.deepEqual(history.tabRoutes(), {
    tasks: "/tasks/thread",
    notes: "/notes/note-1",
    settings: null,
  });
});

test("takes back kept tab screens only for the tab each belongs to", () => {
  const history = new NavigationHistory();
  history.restoreTabRoutes({
    tasks: "/notes/note-1",
    notes: "/notes/note-2",
    settings: "//elsewhere.test/settings/voice",
  });

  assert.equal(history.routeForTab("tasks"), null);
  assert.equal(routeUrl(history.routeForTab("notes")), "/notes/note-2");
  assert.equal(history.routeForTab("settings"), null);

  for (const stored of [null, "text", 3, { tasks: 4 }]) {
    const empty = new NavigationHistory();
    empty.restoreTabRoutes(stored);
    assert.deepEqual(empty.tabRoutes(), { tasks: null, notes: null, settings: null });
  }
});

test("Back returns to the screen just left", () => {
  const conversation = browser();
  conversation.go("/tasks/one");
  conversation.go("/tasks/one/review");
  assert.equal(conversation.back(), "/tasks/one");

  const tasks = browser();
  tasks.go("/tasks/one");
  tasks.go("/tasks/two");
  tasks.go("/tasks/three");
  assert.deepEqual(
    [tasks.back(), tasks.back(), tasks.back(), tasks.back()],
    ["/tasks/two", "/tasks/one", "/", null],
  );

  const otherTask = browser();
  otherTask.go("/tasks/one");
  otherTask.go("/tasks/one/github/pulls");
  otherTask.go("/tasks/one/github/pulls/7");
  otherTask.go("/tasks/one/github/pulls/7/files");
  otherTask.go("/tasks/two");
  assert.equal(otherTask.back(), "/tasks/one/github/pulls/7/files");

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

test("Back after choosing a remembered Settings or Task detail returns to the previous tab", () => {
  const settings = browser();
  settings.tab("settings", "/settings");
  settings.go("/settings/voice");
  settings.tab("tasks", "/");
  settings.go("/tasks/one");
  settings.tab("settings", "/settings");
  assert.equal(settings.url, "/settings/voice");
  assert.equal(settings.back(), "/tasks/one");

  const notes = browser();
  notes.go("/tasks/one");
  notes.tab("notes", "/notes");
  notes.go("/notes/note-1");
  notes.tab("tasks", "/");
  assert.equal(notes.url, "/tasks/one");
  assert.equal(notes.back(), "/notes/note-1");
  assert.equal(notes.back(), "/notes");
  assert.equal(notes.back(), null);
});

test("a Note link returns to its Task and the Notes tab reopens that Note above the list", () => {
  const link = browser();
  link.tab("notes", "/notes");
  link.go("/notes/note-0");
  link.tab("tasks", "/");
  link.go("/tasks/one");
  link.follow("/notes/note-1");
  assert.equal(link.back(), "/tasks/one");
  link.go("/tasks/two");
  link.tab("notes", "/notes");
  assert.equal(link.url, "/notes/note-1");
  assert.equal(link.back(), "/notes");
  assert.equal(link.back(), null);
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
  switched.go("/tasks/two", "task-switcher");
  switched.go("/tasks/two/review?file=old.rs");
  assert.equal(switched.back(), "/tasks/two");
  switched.go("/tasks/three", "task-switcher");
  assert.equal(switched.forward(), null);
  switched.go("/tasks/three/review?file=b.rs");
  assert.equal(switched.back(), "/tasks/three");
  assert.equal(switched.back(), "/");
  assert.equal(switched.forward(), "/tasks/three");
  assert.equal(switched.back(), "/");
  assert.equal(switched.back(), null);
});

test("choosing the same Task in the switcher keeps its existing Back destination", () => {
  const current = browser("/notes/note-1");
  current.go("/tasks/one");
  current.go("/tasks/one", "task-switcher");
  assert.equal(current.back(), "/notes/note-1");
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
