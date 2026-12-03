import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after } from "node:test";

import {
  installCustomElementUnitRegistry,
} from "../tests/support/custom-element-unit.js";
import { parseRoute, routeUrl } from "../navigation-routes.js";
import { NavigationHistory } from "./navigation-history.js";

const previousDocument = globalThis.document;
const previousWindow = globalThis.window;
const previousMatchMedia = globalThis.matchMedia;
globalThis.document = {
  documentElement: {
    dataset: {},
    style: { colorScheme: "", setProperty() {} },
  },
  querySelector: () => null,
};
globalThis.window = {
  addEventListener() {},
  dispatchEvent() {},
  localStorage: { getItem: () => null, setItem() {} },
};
globalThis.matchMedia = () => ({ matches: false, addEventListener() {} });
const buildInfoHook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith("build-info.js")) {
      return {
        shortCircuit: true,
        url: "data:text/javascript,export const BUILD_INFO={id:'test',version:'test',number:0}",
      };
    }
    return nextResolve(specifier, context);
  },
});
const registry = installCustomElementUnitRegistry();
await import("./layout.js");
const appShell = registry.element("caffold-app-shell").prototype;
const { KeyboardContexts } = await import("#app/keyboard-navigation.js");

after(() => {
  registry.restore();
  buildInfoHook.deregister();
  restoreGlobal("document", previousDocument);
  restoreGlobal("window", previousWindow);
  restoreGlobal("matchMedia", previousMatchMedia);
});

test("About and bootstrap share health requests and expose failure before retry", async (t) => {
  const prior = globalThis.window;
  globalThis.window = { location: { origin: "http://caffold.test" }, setTimeout, clearTimeout };
  t.after(() => { globalThis.window = prior; });
  const requests = [];
  const health = { build: { id: "current" } };
  t.mock.method(globalThis, "fetch", () => new Promise((resolve, reject) => requests.push({ resolve, reject })));
  const published = [];
  const owner = Object.create(appShell, Object.getOwnPropertyDescriptors({
    healthRequest: null,
    updateBuildStatus: value => published.push(value),
    refreshCaffoldUpdate: async () => {},
  }));
  const bootstrap = owner.readBuildHealth();
  const about = owner.refreshAboutStatus();
  assert.equal(requests.length, 1);
  requests[0].resolve(Response.json(health));
  await Promise.all([bootstrap, about]);
  assert.deepEqual(published, [health]);
  const failed = owner.refreshAboutStatus();
  requests[1].reject(new Error("offline"));
  await assert.rejects(failed, /offline/);
  assert.equal(published.at(-1), null);
  const retry = owner.refreshAboutStatus();
  requests[2].resolve(Response.json(health));
  await retry;
  assert.deepEqual(published.at(-1), health);
});

test("composes one App Shell workspace context with public child contexts", () => {
  const presentation = {};
  const taskChild = { id: "task-child" };
  const updateChild = { id: "update-child" };
  const shortcutChild = { id: "shortcut-child" };
  const scrollScope = { surfaces: [{ id: "tasks" }] };
  const taskWorkspace = {
    actionHintEditingEscapeTarget: () => "escape-target",
    contains: () => true,
    keyboardNavigationContexts: () => [taskChild],
    scrollSurfaceScope: () => scrollScope,
  };
  const owner = Object.create(appShell, Object.getOwnPropertyDescriptors({
    actionHintScope: () => ({ targets: [{ id: "task" }] }),
    taskWorkspace,
    updateDialog: {
      value: { keyboardNavigationContexts: () => [updateChild] },
    },
    updateResultDialog: { value: { keyboardNavigationContexts: () => [] } },
    keyboardShortcutDialog: {
      value: { keyboardNavigationContexts: () => [shortcutChild] },
    },
  }));
  owner.keyboard = new KeyboardContexts(owner);
  owner.keyboard.presentations.add({}, {
    element: Object.assign(presentation, { parentElement: null }),
    value: null,
  });

  const contexts = appShell.keyboardNavigationContexts.call(owner);
  assert.equal(contexts.length, 4);
  assert.equal(contexts[0].id, "workspace");
  assert.equal(contexts[0].kind, "workspace");
  assert.equal(contexts[0].root, owner);
  assert.equal(contexts[0].presentation, presentation);
  assert.deepEqual(
    contexts[0].actionHints.targets.map(({ id }) => id),
    ["task"],
  );
  assert.deepEqual(contexts[0].scroll.surfaces, scrollScope.surfaces);
  assert.equal(contexts[0].editing.escapeTarget({}), "escape-target");
  assert.deepEqual(contexts.slice(1), [updateChild, shortcutChild, taskChild]);
});

test("merges only owner-declared Action Hint dependencies", () => {
  const taskRoot = {};
  const taskWorkspace = {
    actionHintScope: () => ({
      blocked: false,
      targets: [{ id: "task" }],
      mutationRoots: [taskRoot],
      scrollRoots: [],
    }),
  };
  const panel = {};
  const owner = {
    hints: {
      scope: () => ({
        blocked: false,
        targets: [],
        mutationRoots: [panel],
        scrollRoots: [],
      }),
    },
    buildMismatchAlert: { value: undefined },
    taskWorkspace,
  };

  const scope = appShell.actionHintScope.call(owner);
  assert.deepEqual(scope.targets, [{ id: "task" }]);
  assert.deepEqual(scope.mutationRoots, [panel, taskRoot]);
  assert.equal(scope.mutationRoots.includes(taskWorkspace), false);
});

test("cleans keyboard state before route state, URL, and workspace mutations", async () => {
  const calls = [];
  const owner = {
    initialPath: "/workspace",
    keyboardNavigation: {
      routeWillChange: () => calls.push("keyboard-cleanup"),
    },
    navigationHistory: new NavigationHistory(),
    historyVisit: 1,
    firstRetainedDepth: 0,
    historyBrowser: appShell.historyBrowser,
    writeHistoryEntry: appShell.writeHistoryEntry,
    set currentRoute(value) {
      calls.push(`route:${value.kind}`);
    },
    get currentRoute() {
      return null;
    },
    setBootstrapError: () => calls.push("bootstrap-clear"),
    taskWorkspace: {
      openRoute: async () => calls.push("workspace-open"),
    },
  };
  globalThis.window.location = {
    origin: "https://caffold.test",
    pathname: "/old",
    search: "",
  };
  globalThis.window.history = {
    replaceState: () => calls.push("history-replace"),
  };

  await appShell.applyRoute.call(owner, { kind: "tasks" });
  assert.deepEqual(calls, [
    "keyboard-cleanup",
    "history-replace",
    "route:tasks",
    "bootstrap-clear",
    "workspace-open",
  ]);
});

// A notification arrives from outside, so its Task opens over the screens it
// sits under and Back reaches the Task list rather than what was interrupted.
for (const [label, currentRoute, locationHref, locationPathname, expected] of [
  [
    "keeps the Task list it opens over",
    { kind: "tasks" },
    "https://caffold.test/tasks",
    "/tasks",
    ["history-push:/tasks/thread-1", "workspace-open", "update-status"],
  ],
  [
    "puts the Task list under the screen it interrupts",
    { kind: "settings", section: "appearance" },
    "https://caffold.test/settings/appearance",
    "/settings/appearance",
    [
      "history-push:/",
      "history-push:/tasks/thread-1",
      "workspace-open",
      "update-status",
    ],
  ],
  [
    "navigates to the Task conversation when open on another surface of the same Task",
    { kind: "task-terminal", threadId: "thread-1", terminal: { sessionNumber: 1 } },
    "https://caffold.test/tasks/thread-1/terminal",
    "/tasks/thread-1/terminal",
    ["history-push:/tasks/thread-1", "workspace-open", "update-status"],
  ],
]) {
  test(`a notification route ${label}`, async () => {
    const calls = [];
    const owner = {
      applyRoute: appShell.applyRoute,
      currentRoute,
      initialPath: "",
      navigationHistory: new NavigationHistory(),
      historyVisit: 1,
      firstRetainedDepth: 0,
      historyBrowser: appShell.historyBrowser,
      writeHistoryEntry: appShell.writeHistoryEntry,
      keyboardNavigation: { routeWillChange: () => {} },
      setBootstrapError: () => {},
      taskWorkspace: {
        openRoute: async () => calls.push("workspace-open"),
        recoverForeground: async () => ({ recovered: true }),
      },
      refreshCaffoldUpdate: () => calls.push("update-status"),
    };
    globalThis.window.location = {
      href: locationHref,
      origin: "https://caffold.test",
      pathname: locationPathname,
      search: "",
    };
    globalThis.window.history = {
      pushState: (_entry, _title, url) => calls.push(`history-push:${url}`),
      replaceState: (_entry, _title, url) => calls.push(`history-replace:${url}`),
    };

    owner.navigationHistory.arrive(currentRoute, { beneath: null, depth: 0 }, "initial", owner.historyBrowser());
    const recovery = await appShell.recoverForeground.call(owner, {
      activationRoute: "/tasks/thread-1",
      initialActivation: false,
      isCurrent: () => true,
      progress: { activatingRoute: () => {} },
    });

    assert.deepEqual(calls, expected);
    assert.deepEqual(recovery, { recovered: true });
  });
}

// A shell owner whose browser history is a stub, with the popstate listener
// the shell installs, as browsers without the Navigation API use.
function historyOwner({ currentUrl, beneath, calls }) {
  const listeners = {};
  globalThis.window.location = locationAt(currentUrl);
  globalThis.window.navigation = undefined;
  globalThis.window.addEventListener = (type, listener) => {
    listeners[type] = listener;
  };
  globalThis.window.history = {
    state: null,
    length: 5,
    go: (distance) => calls.push(`history-go:${distance}`),
    pushState: (state, _title, url) => {
      calls.push(`history-push:${url}`);
      globalThis.window.history.state = state;
      globalThis.window.location = locationAt(url);
    },
    replaceState: (state, _title, url) => {
      calls.push(`history-replace:${url}`);
      globalThis.window.history.state = state;
      globalThis.window.location = locationAt(url);
    },
  };
  const navigationHistory = new NavigationHistory();
  const owner = Object.create(appShell, Object.getOwnPropertyDescriptors({
    currentRoute: parseRoute(currentUrl),
    initialPath: "",
    navigationHistory,
    historyVisit: 1,
    firstRetainedDepth: 0,
    keyboardNavigation: { routeWillChange: () => {} },
    setBootstrapError: () => {},
    taskWorkspace: {
      openRoute: async (route) => calls.push(`open:${routeUrl(route)}`),
    },
  }));
  navigationHistory.arrive(owner.currentRoute, { beneath, depth: beneath ? 1 : 0 }, "initial", owner.historyBrowser());
  owner.installNavigationHandlers();
  // The browser reaching an entry: its address, its state, then the event.
  const reach = (url, state) => {
    globalThis.window.location = locationAt(url);
    globalThis.window.history.state = state;
    listeners.popstate();
  };
  return { owner, reach };
}

function locationAt(url) {
  const parsed = new URL(url, "https://caffold.test");
  return {
    href: parsed.href,
    origin: parsed.origin,
    pathname: parsed.pathname,
    search: parsed.search,
  };
}

test("returning to the same Note URL under Tasks refreshes its Back control when the link source changes", () => {
  const { owner, reach } = historyOwner({
    currentUrl: "/notes/journal",
    beneath: "/notes",
    calls: [],
  });
  const targets = [];
  owner.taskWorkspace.openRoute = (_route, options) => {
    targets.push(options.noteBackTarget);
  };

  reach("/notes/journal", {
    caffoldNavigation: {
      beneath: "/tasks/one",
      depth: 2,
      taskTrail: ["/tasks/one"],
    },
  });
  assert.deepEqual(targets, ["task"]);

  reach("/notes/journal", {
    caffoldNavigation: {
      beneath: "/notes/draft",
      depth: 4,
      taskTrail: ["/tasks/one", "/notes/journal", "/notes/draft"],
    },
  });
  assert.deepEqual(targets, ["task", "note"]);
});

test("going up rewinds one entry and opens the screen asked for", async () => {
  const calls = [];
  const { owner, reach } = historyOwner({
    currentUrl: "/tasks/one/review?view=source&file=a.rs",
    beneath: "/tasks/one/review",
    calls,
  });

  assert.equal(
    owner.navigateToRoute(parseRoute("/tasks/one/review?view=source")),
    true,
  );
  assert.deepEqual(calls, ["history-go:-1"]);
  // Another request waits for the rewind to arrive.
  assert.equal(owner.navigateToRoute(parseRoute("/notes")), false);

  // The entry under shows the list in the viewer it had before the person
  // chose Source, and the viewer they chose is what opens.
  reach("/tasks/one/review", { caffoldNavigation: { beneath: "/" } });
  await Promise.resolve();
  assert.deepEqual(calls, [
    "history-go:-1",
    "history-replace:/tasks/one/review?view=source",
    "open:/tasks/one/review?view=source",
  ]);
  assert.deepEqual(globalThis.window.history.state, {
    caffoldNavigation: { beneath: "/", visit: 1 },
  });
  assert.equal(owner.navigationHistory.ready, true);
});

test("rewinds legacy entries to the first Caffold screen before presenting the list", () => {
  const calls = [];
  const { owner, reach } = historyOwner({
    currentUrl: "/tasks/one",
    beneath: "/tasks/two",
    calls,
  });

  owner.navigateToRoute(parseRoute("/"));
  reach("/tasks/two", { caffoldNavigation: { beneath: "/notes" } });
  assert.deepEqual(calls, ["history-go:-1", "history-go:-1"]);
  reach("/notes", { caffoldNavigation: { beneath: null } });
  assert.deepEqual(calls, ["history-go:-1", "history-go:-1", "history-replace:/", "open:/"]);
  assert.deepEqual(globalThis.window.history.state, {
    caffoldNavigation: { beneath: null, depth: 0, visit: 1 },
  });
});

test("a notification waits for an in-flight rewind before opening its Task", async () => {
  const calls = [];
  const { owner, reach } = historyOwner({ currentUrl: "/tasks/one", beneath: "/", calls });
  owner.taskWorkspace.recoverForeground = async () => ({ recovered: true });
  const notification = {
    activationRoute: "/tasks/notified",
    initialActivation: true,
    isCurrent: () => true,
    progress: { activatingRoute() {} },
  };

  owner.navigateToRoute(parseRoute("/notes"));
  assert.deepEqual(await owner.recoverForeground(notification), { retry: true });
  assert.deepEqual(calls, ["history-go:-1"]);
  assert.equal(routeUrl(owner.currentRoute), "/tasks/one");

  reach("/", { caffoldNavigation: { beneath: null, depth: 0 } });
  assert.deepEqual(await owner.recoverForeground(notification), { recovered: true });
  assert.deepEqual(calls, [
    "history-go:-1",
    "history-replace:/notes",
    "open:/notes",
    "history-push:/",
    "history-push:/tasks/notified",
    "open:/tasks/notified",
  ]);
});

test("an unrelated traversal during a Notes list request restores the reached Note's Task", () => {
  const calls = [];
  const { owner, reach } = historyOwner({ currentUrl: "/tasks/one", beneath: "/", calls });

  owner.navigateToRoute(parseRoute("/notes"));
  assert.deepEqual(calls, ["history-go:-1"]);
  assert.equal(owner.navigationHistory.tabRoutes().notes, null);

  reach("/notes/other", {
    caffoldNavigation: { beneath: "/tasks/two", depth: 2, taskTrail: ["/tasks/two"] },
  });
  assert.deepEqual(calls, ["history-go:-1", "open:/notes/other"]);
  assert.equal(owner.navigationHistory.selectedTab, "tasks");
  assert.deepEqual(owner.navigationHistory.tabRoutes(), {
    tasks: { route: "/notes/other", taskTrail: ["/tasks/two"] },
    notes: null,
    settings: null,
  });
});

test("an interrupted entry chain shows the screen the browser accepted and resumes from it", async () => {
  const calls = [];
  const { owner } = historyOwner({ currentUrl: "/settings/voice", beneath: "/settings", calls });
  const pushState = window.history.pushState;
  const task = parseRoute("/tasks/notified");
  window.history.pushState = (state, title, url) => {
    if (url === "/tasks/notified") {
      throw new Error("write rejected");
    }
    pushState(state, title, url);
  };

  await assert.rejects(owner.applyRoute(task, { activation: true }), /write rejected/);
  assert.equal(window.location.pathname, "/");
  assert.equal(routeUrl(owner.currentRoute), "/");
  assert.deepEqual(calls, ["history-push:/", "open:/"]);

  window.history.pushState = pushState;
  await owner.applyRoute(task, { activation: true });
  assert.deepEqual(calls, ["history-push:/", "open:/", "history-push:/tasks/notified", "open:/tasks/notified"]);
});

test("records the screen a native link was followed from", async () => {
  const calls = [];
  const { reach } = historyOwner({
    currentUrl: "/tasks/one",
    beneath: "/",
    calls,
  });

  reach("/notes/note-1", null);
  await Promise.resolve();
  assert.deepEqual(calls, [
    "history-replace:/notes/note-1",
    "open:/notes/note-1",
  ]);
  assert.deepEqual(globalThis.window.history.state, {
    caffoldNavigation: { beneath: "/tasks/one", depth: 2, taskTrail: ["/tasks/one"], visit: 1 },
  });
});

test("keeps where each tab reopens for this browser tab", () => {
  const calls = [];
  const stored = new Map();
  const { owner } = historyOwner({ currentUrl: "/tasks/one", beneath: "/", calls });
  globalThis.window.sessionStorage = {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
  };

  owner.navigateToRoute(parseRoute("/notes/note-1"));
  assert.deepEqual(JSON.parse(stored.get("caffold:workspace-tab-routes")), {
    tasks: "/tasks/one",
    notes: "/notes/note-1",
    settings: null,
  });

  // A browser that cannot keep it still moves.
  globalThis.window.sessionStorage = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("denied");
    },
  };
  assert.equal(owner.navigateToRoute(parseRoute("/settings/voice")), true);
  assert.equal(calls.at(-1), "open:/settings/voice");
  delete globalThis.window.sessionStorage;
});

test("asks for the update status only after a recovery that reached Caffold", async () => {
  globalThis.window.location = {
    href: "https://caffold.test/tasks",
    origin: "https://caffold.test",
    pathname: "/tasks",
    search: "",
  };
  for (const [initialActivation, recovery, asks] of [
    [false, { retry: false }, 1],
    [true, { retry: false }, 0],
    [false, { retry: true }, 0],
    [false, { stale: true, retry: false }, 0],
  ]) {
    let asked = 0;
    const owner = {
      currentRoute: { kind: "tasks" },
      taskWorkspace: { recoverForeground: async () => recovery },
      refreshCaffoldUpdate: () => {
        asked += 1;
      },
    };

    assert.equal(
      await appShell.recoverForeground.call(owner, {
        activationRoute: null,
        initialActivation,
        isCurrent: () => true,
        progress: { activatingRoute: () => {} },
      }),
      recovery,
    );
    assert.equal(asked, asks, JSON.stringify({ initialActivation, recovery }));
  }
});

test("a check shows the last answer meanwhile and outranks a read that left before it", async () => {
  const previousFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = (url, options) => {
    const answer = Promise.withResolvers();
    requests.push({
      url: String(url),
      method: options.method,
      answer: (status) => answer.resolve({ ok: true, status: 200, json: async () => status }),
    });
    return answer.promise;
  };
  Object.assign(globalThis.window, {
    location: { origin: "https://caffold.test" },
    setTimeout,
    clearTimeout,
  });
  const published = [];
  const owner = {
    caffoldUpdate: null,
    caffoldUpdateRead: null,
    caffoldUpdateCheck: null,
    caffoldUpdateGeneration: 0,
    requestCaffoldUpdate: appShell.requestCaffoldUpdate,
    applyCaffoldUpdate(snapshot) {
      this.caffoldUpdate = snapshot;
      published.push(snapshot);
    },
  };
  const upToDate = { version: "0.18.2", updateAvailable: false };
  const available = { version: "0.18.2", updateAvailable: true };
  try {
    const first = appShell.refreshCaffoldUpdate.call(owner);
    requests[0].answer(upToDate);
    await first;
    assert.deepEqual(published, [{ checking: false, status: upToDate, error: null }]);

    const staleRead = appShell.refreshCaffoldUpdate.call(owner);
    const check = appShell.checkCaffoldUpdate.call(owner);
    assert.deepEqual(published.at(-1), { checking: true, status: upToDate, error: null });
    assert.deepEqual(
      requests.map(({ url, method }) => `${method} ${new URL(url).pathname}`),
      ["GET /api/caffold/update", "GET /api/caffold/update", "POST /api/caffold/update/check"],
    );

    // Reads and checks that start during the check wait for it.
    assert.equal(appShell.refreshCaffoldUpdate.call(owner), check);
    assert.equal(appShell.checkCaffoldUpdate.call(owner), check);
    assert.equal(requests.length, 3);

    requests[2].answer(available);
    await check;
    requests[1].answer(upToDate);
    await staleRead;
    assert.deepEqual(published.at(-1), { checking: false, status: available, error: null });
    assert.equal(published.length, 3);
  } finally {
    globalThis.fetch = previousFetch;
    delete globalThis.window.location;
    delete globalThis.window.setTimeout;
    delete globalThis.window.clearTimeout;
  }
});

function restoreGlobal(name, value) {
  if (value === undefined) {
    delete globalThis[name];
  } else {
    globalThis[name] = value;
  }
}
