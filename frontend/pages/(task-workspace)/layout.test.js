import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after } from "node:test";

import { parseRoute } from "../../navigation-routes.js";
import {
  installCustomElementUnitRegistry,
} from "../../tests/support/custom-element-unit.js";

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
const workspace = registry.element("caffold-task-workspace").prototype;
after(() => {
  registry.restore();
  buildInfoHook.deregister();
});

test("leaving Settings ends its active lifetime before the retained page is reopened", () => {
  let active = false;
  let reads = 0;
  const owner = {
    mode: "tasks",
    performUpdate() {},
    updateChrome() {},
    tasksPage: { prepareRoute() {}, deactivate() {} },
    notesWorkspace: { prepareRoute() {}, deactivate() {} },
    settingsWorkspace: {
      prepareRoute() {
        if (!active) reads += 1;
        active = true;
      },

      deactivate() { active = false; },
    },
  };

  workspace.prepareRoute.call(owner, { kind: "settings", section: "claude" });
  workspace.prepareRoute.call(owner, { kind: "settings", section: "claude" });
  assert.equal(reads, 1);

  workspace.prepareRoute.call(owner, { kind: "tasks" });
  assert.equal(active, false);
  workspace.prepareRoute.call(owner, { kind: "settings", section: "claude" });
  assert.equal(reads, 2);
});

test("keeps the visible Task navigator scope when the detail-side Tasks host is hidden", () => {
  const navigatorSurface = { id: "task-list" };
  let calls = 0;
  const tasksPage = {
    getClientRects: () => [],
    scrollSurfaceScope() {
      calls += 1;
      return { surfaces: [navigatorSurface] };
    },
  };
  const owner = {
    hidden: false,
    mode: "tasks",
    tasksPage,
  };

  assert.deepEqual(
    workspace.scrollSurfaceScope.call(owner).surfaces,
    [navigatorSurface],
  );
  assert.equal(calls, 1);

  owner.hidden = true;
  assert.deepEqual(
    workspace.scrollSurfaceScope.call(owner).surfaces,
    [],
  );
  assert.equal(calls, 1);
});

test("composes the navigation pane resizer through its public scope", () => {
  let options = null;
  const masterResizer = {
    getClientRects: () => [{}],
    actionHintScope(input) {
      options = input;
      return { targets: [{ id: "separator" }] };
    },
  };
  const owner = {
    hidden: false,
    isConnected: true,
    mode: "tasks",
    hints: { scope: () => ({ targets: [] }) },
    masterResizer,
    masterDetail: {},
    masterPane: null,
    navigation: null,
    voiceChat: { actionHintScope: () => null },
    tasksPage: { actionHintScope: () => null },
  };

  assert.deepEqual(workspace.actionHintScope.call(owner).targets, [
    { id: "separator" },
  ]);
  assert.equal(options.scopeId, "workspace:navigation-pane");
  assert.equal(options.actionId, "control.separator.focus");
  assert.deepEqual(options.clipRoots, [owner, owner.masterDetail]);
});

test("declares navigation and its fade as occluders of content without occluding its own actions", () => {
  const navigationTarget = { id: "navigation" };
  const contentTarget = { id: "content" };
  const navigation = { getClientRects: () => [{}], actionHintScope: () => ({ targets: [navigationTarget] }) };
  const navigationFade = {};
  const owner = {
    hidden: false, mode: "tasks", masterPane: {}, navigation, navigationFade,
    hints: { scope: () => ({ targets: [] }) },
    voiceChat: { actionHintScope: () => null },
    tasksPage: { actionHintScope: () => ({ targets: [contentTarget] }) },
  };

  const targets = workspace.actionHintScope.call(owner).targets;
  assert.equal(targets[0], navigationTarget);
  assert.equal(targets[0].occlusionRoots, undefined);
  assert.deepEqual(targets[1].occlusionRoots, [navigation, navigationFade]);
  assert.equal(contentTarget.occlusionRoots, undefined);
});

test("shows the compact Back and Switch conversation on Task, Section, and New Task roots and on a commit", (t) => {
  globalThis.window = { location: { origin: "http://caffold.test" } };
  t.after(() => {
    delete globalThis.window;
  });

  const backVisible = (url) => {
    const route = parseRoute(url);
    const owner = Object.assign(Object.create(workspace), {
      route,
      mode: route.kind === "settings" ? "settings" : "tasks",
      presentation: { taskDetailView: "conversation" },
    });
    owner.syncRouteControls();
    return owner.showBack;
  };

  const backToLog = (url) => {
    const owner = Object.assign(Object.create(workspace), {
      route: parseRoute(url),
      mode: "tasks",
      presentation: { taskDetailView: "git" },
    });
    owner.syncRouteControls();
    return owner.backToLog;
  };

  for (const url of [
    "/tasks/new",
    "/tasks/thread",
    "/tasks/thread/recovery",
    "/tasks/thread/review",
    "/tasks/thread/git/compare",
    "/tasks/thread/git/log",
    "/tasks/thread/github/issues",
    "/tasks/thread/github/pulls",
    "/?section=repo-1",
    "/?section=repo-1&surface=review",
    "/?section=repo-1&surface=git&tool=compare",
    "/?section=repo-1&surface=git&tool=log",
    "/?section=repo-1&surface=github&tool=issues",
    "/?section=repo-1&surface=github&tool=pulls",
    "/tasks/thread/git/log?sha=abcdef",
    "/?section=repo-1&surface=git&tool=log&sha=abcdef",
  ]) {
    assert.equal(backVisible(url), true, url);
  }

  // A commit's heading leaves its Back to this one, which leads to the Log.
  assert.equal(backToLog("/tasks/thread/git/log?sha=abcdef"), true);
  assert.equal(backToLog("/?section=repo-1&surface=git&tool=log&sha=abcdef"), true);
  assert.equal(backToLog("/tasks/thread/git/log"), false);
  assert.equal(backToLog("/tasks/thread"), false);

  for (const url of [
    "/",
    "/settings",
    "/tasks/thread/review?file=src%2Flib.rs",
    "/tasks/thread/git/compare?file=src%2Flib.rs",
    "/tasks/thread/github/issues/42",
    "/tasks/thread/github/pulls/12/files",
    "/?section=repo-1&surface=review&file=src%2Flib.rs",
    "/?section=repo-1&surface=git&tool=compare&file=src%2Flib.rs",
    "/?section=repo-1&surface=git&tool=log&sha=abcdef&file=src%2Flib.rs",
    "/?section=repo-1&surface=github&tool=issues&number=42",
    "/?section=repo-1&surface=github&tool=pulls&number=12&files=true",
  ]) {
    assert.equal(backVisible(url), false, url);
  }
});

test("leads the compact Back to the open screen's parent", (t) => {
  globalThis.window = { location: { origin: "http://caffold.test" } };
  t.after(() => {
    delete globalThis.window;
  });

  const requested = (url) => {
    const events = [];
    const owner = Object.assign(Object.create(workspace), {
      route: parseRoute(url),
      mode: "tasks",
      presentation: { taskDetailView: "conversation" },
      dispatchEvent: (event) => events.push(event),
    });
    owner.requestParent();
    assert.equal(events.length, 1);
    assert.equal(events[0].type, "caffold:request-tasks-route");
    return events[0].detail.route;
  };

  assert.deepEqual(requested("/tasks/thread"), parseRoute("/"));
  assert.deepEqual(
    requested("/tasks/thread/git/log?sha=abcdef"),
    parseRoute("/tasks/thread/git/log"),
  );
});

test("a Task absence notice at a file address leads straight to the Tasks list", (t) => {
  globalThis.window = { location: { origin: "http://caffold.test" } };
  t.after(() => { delete globalThis.window; });
  const route = parseRoute("/tasks/thread/review?file=sample.txt");
  const events = [];
  const owner = Object.assign(Object.create(workspace), {
    mode: "tasks",
    route,
    presentation: { taskDetailView: "absence" },
    dispatchEvent: (event) => events.push(event),
  });

  owner.syncRouteControls();
  assert.equal(owner.showBack, true);
  owner.requestParent();
  assert.deepEqual(events[0].detail.route, parseRoute("/"));
  assert.equal(owner.route, route);

  owner.presentation.taskDetailView = "review";
  owner.syncRouteControls();
  assert.equal(owner.showBack, false);
});

test("composes the keyboard contexts of the shown workspace mode", () => {
  const tasksContext = { id: "tasks" };
  const notesContext = { id: "notes" };
  const settingsContext = { id: "settings-modal" };
  const dialog = { keyboardNavigationContexts: () => [] };
  const owner = {
    hidden: false,
    mode: "notes",
    performUpdate() {},
    voiceChat: dialog,
    tasksPage: { keyboardNavigationContexts: () => [tasksContext] },
    notesWorkspace: { keyboardNavigationContexts: () => [notesContext] },
    settingsWorkspace: { keyboardNavigationContexts: () => [settingsContext] },
    codexRuntimeRestartDialog: dialog,
    codexRuntimeUpdateDialog: dialog,
    codexResetCreditDialog: dialog,
    updateTaskDialog: dialog,
    languageServerInstallDialog: dialog,
    archivedDeleteDialog: dialog,
    conversationSwitcherDialog: dialog,
  };

  assert.deepEqual(workspace.keyboardNavigationContexts.call(owner), [notesContext]);
  owner.mode = "tasks";
  assert.deepEqual(workspace.keyboardNavigationContexts.call(owner), [tasksContext]);
  owner.mode = "settings";
  assert.deepEqual(workspace.keyboardNavigationContexts.call(owner), [settingsContext]);
  owner.mode = "notes";
  owner.hidden = true;
  assert.deepEqual(workspace.keyboardNavigationContexts.call(owner), []);
});

test("opens the switcher over any screen on the side viewed last, asking for both lists", () => {
  const bots = { state: "loaded", conversations: [] };
  const tasks = { state: "loading", conversations: [] };
  const asked = [];
  let opened = null;
  const owner = Object.create(workspace, Object.getOwnPropertyDescriptors({
    hidden: false,
    performUpdate() {},
    liveUpdates: "live",
    lastConversationTab: "tasks",
    route: { kind: "bots", botId: "bot-1" },
    botNavigator: {
      activate: (live) => asked.push(["bots", live]),
      switcherList: () => bots,
    },
    taskNavigator: {
      activate: async () => asked.push(["tasks"]),
      switcherList: () => tasks,
    },
    conversationSwitcherDialog: {
      open(...given) {
        opened = given;
        return true;
      },
    },
  }));

  assert.equal(owner.openConversationSwitcher(), true);
  assert.deepEqual(asked, [["tasks"], ["bots", "live"]]);
  assert.deepEqual(opened, [{ bots, tasks, openId: "bot-1" }, "tasks"]);

  for (const [route, openId] of [
    [{ kind: "tasks", taskId: "thread-1" }, "thread-1"],
    [{ kind: "notes", noteId: "note-1" }, ""],
    [{ kind: "settings", section: "" }, ""],
  ]) {
    owner.route = route;
    owner.openConversationSwitcher();
    assert.equal(opened[0].openId, openId, route.kind);
  }

  opened = null;
  owner.hidden = true;
  assert.equal(owner.openConversationSwitcher(), false);
  assert.equal(opened, null);
});

test("offers the terminal toggle only where Tasks is shown", () => {
  let toggles = 0;
  const owner = {
    hidden: false,
    mode: "tasks",
    performUpdate() {},
    tasksPage: {
      toggleTerminal() {
        toggles += 1;
        return true;
      },
    },
  };

  assert.equal(workspace.toggleTerminal.call(owner), true);

  for (const refusal of [
    { hidden: true },
    { mode: "notes" },
    { mode: "settings" },
  ]) {
    Object.assign(owner, { hidden: false, mode: "tasks" }, refusal);
    assert.equal(workspace.toggleTerminal.call(owner), false);
  }
  assert.equal(toggles, 1);
});

test("the side pane key combination acts only where the corner button would", () => {
  let collapsed = false;
  let shown = true;
  const pane = {
    collapsible: true,
    get collapsed() {
      return collapsed;
    },
    setCollapsed(value) {
      collapsed = value;
    },
  };
  const owner = {
    hidden: false,
    performUpdate() {},
    currentSidePane: () => pane,
    sidePaneToggleShown: () => shown,
    syncSidePaneToggle() {},
    toggleSidePane: workspace.toggleSidePane,
  };

  assert.equal(workspace.toggleSidePaneFromKeyboard.call(owner), true);
  assert.equal(collapsed, true);
  assert.equal(workspace.toggleSidePaneFromKeyboard.call(owner), true);
  assert.equal(collapsed, false);

  for (const [name, refuse, restore] of [
    ["hidden workspace", () => { owner.hidden = true; }, () => { owner.hidden = false; }],
    ["button not shown", () => { shown = false; }, () => { shown = true; }],
    ["nothing to collapse", () => { pane.collapsible = false; }, () => { pane.collapsible = true; }],
  ]) {
    refuse();
    assert.equal(workspace.toggleSidePaneFromKeyboard.call(owner), false, name);
    assert.equal(collapsed, false, name);
    restore();
  }
});

test("Escape stays in the terminal, New Task directory or New Bot workspace editor", () => {
  const pane = { id: "detail-pane" };
  const terminalInput = { id: "terminal-input" };
  const directoryInput = { id: "directory-input" };
  const workspaceInput = { id: "workspace-input" };
  const composer = { id: "composer" };
  const owner = {
    mode: "tasks",
    tasksPage: {
      ownsTerminalInput: (element) => element === terminalInput,
      ownsEditingEscape: (element) => element === directoryInput,
      contains: () => true,
      editingEscapeTarget: () => pane,
    },
    botsPage: {
      ownsEditingEscape: (element) => element === workspaceInput,
    },
  };

  assert.equal(workspace.actionHintEditingEscapeTarget.call(owner, terminalInput), null);
  assert.equal(workspace.actionHintEditingEscapeTarget.call(owner, directoryInput), null);
  assert.equal(workspace.actionHintEditingEscapeTarget.call(owner, composer), pane);

  owner.mode = "bots";
  assert.equal(workspace.actionHintEditingEscapeTarget.call(owner, workspaceInput), null);
});

test("requests the switched Task and holds its focus target until the route opens", () => {
  const requested = [];
  const owner = {
    dispatchEvent: (event) => requested.push(event),
  };

  workspace.openSwitchedTask.call(owner, { taskId: "one" });
  assert.deepEqual(requested[0].detail, {
    route: { kind: "tasks", taskId: "one" }, switchedTask: true,
  });
  assert.equal(owner.switchedConversationToFocus, "one");

  workspace.openSwitchedTask.call(owner, {
    taskId: "two",
    recovery: true,
  });
  workspace.openSwitchedTask.call(owner, { taskId: "" });
  workspace.openSwitchedTask.call(owner);

  assert.equal(requested.length, 2);
  assert.deepEqual(requested[1].detail, {
    route: { kind: "tasks", taskId: "two", recovery: true }, switchedTask: true,
  });
  assert.equal(owner.switchedConversationToFocus, "two");
});

test("requests the Bot chosen in the switcher and holds its focus target", () => {
  const requested = [];
  const owner = { dispatchEvent: (event) => requested.push(event) };
  workspace.openSelectedConversation.call(owner, {
    detail: { tab: "bots", id: "bot-1", recovery: false },
    stopPropagation() {},
  });

  assert.deepEqual(requested[0].detail, {
    route: { kind: "bots", botId: "bot-1" },
  });
  assert.equal(owner.switchedConversationToFocus, "bot-1");
});

test("sends focus to the conversation's screen when no visible control opened it", () => {
  const previousWindow = globalThis.window;
  globalThis.window = { matchMedia: () => ({ matches: true }) };
  try {
    const destinations = [];
    const owner = Object.create(workspace, Object.getOwnPropertyDescriptors({
      isConnected: true,
      mode: "tasks",
      route: { kind: "tasks", taskId: "one" },
      tasksPage: {
        focusActionHintDestination() {
          destinations.push("task");
        },
      },
      workspaceSurface: {
        focus: () => destinations.push("surface"),
      },
    }));

    const queued = [];
    const previousQueue = globalThis.queueMicrotask;
    globalThis.queueMicrotask = (callback) => queued.push(callback);
    try {
      owner.focusOpenedConversation("one");
      owner.focusOpenedConversation("other");
      for (const callback of queued.splice(0)) {
        callback();
      }
      owner.mode = "bots";
      owner.route = { kind: "bots", botId: "pm" };
      owner.focusOpenedConversation("pm");
      queued.pop()();
    } finally {
      globalThis.queueMicrotask = previousQueue;
    }

    assert.deepEqual(destinations, ["task", "surface"]);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

function recoveryOwner({
  storeCheck = async () => ({ state: "ready" }),
  storeAnswer = null,
  tasksRecovery = async () => ({ retry: false }),
  storeBlocked = false,
} = {}) {
  const calls = [];
  const owner = {
    mode: "tasks",
    taskStoreStatusLifecycle: {
      resume: () => calls.push("store:resume"),
      check: () => {
        calls.push("store:check");
        return storeCheck();
      },
      snapshot: () => ({ readiness: storeAnswer, retryAvailable: false }),
    },
    codexStatusLifecycle: {
      resume: () => calls.push("codex:resume"),
      refresh: () => {
        calls.push("codex:refresh");
        return new Promise(() => {});
      },
    },
    tasksPage: {
      recoverForeground: (options) => {
        calls.push("tasks:recover");
        return tasksRecovery(options);
      },
      taskStoreOperationsBlocked: () => storeBlocked,
    },
    liveUpdates: {
      resume: () => calls.push("live:resume"),
      retry: () => calls.push("live:retry"),
    },
    notesWorkspace: { reload() {} },
    settingsWorkspace: { resumeForeground() {} },
  };
  return { owner, calls };
}

test("foreground recovery reads the Task store first and asks Codex nothing", async () => {
  // Codex status belongs to Codex Settings, which asks when it opens, the way
  // Claude's and Grok's pages ask for theirs.
  let answerStore;
  const { owner, calls } = recoveryOwner({
    storeCheck: () => new Promise((resolve) => {
      answerStore = resolve;
    }),
  });

  const recovery = workspace.recoverForeground.call(owner);
  assert.deepEqual(calls, [
    "store:resume",
    "codex:resume",
    "store:check",
  ]);
  await Promise.resolve();
  assert.equal(calls.includes("tasks:recover"), false);

  answerStore({ state: "ready" });
  assert.deepEqual(await recovery, { retry: false, error: null });
  assert.deepEqual(calls.slice(3), ["tasks:recover", "live:resume", "live:retry"]);
  assert.equal(calls.includes("codex:refresh"), false);
});

test("a Task-store check failure asks recovery to retry with that error", async () => {
  const failure = new TypeError("Load failed");
  const { owner, calls } = recoveryOwner({
    storeCheck: () => Promise.reject(failure),
  });

  const result = await workspace.recoverForeground.call(owner);

  assert.equal(result.retry, true);
  assert.equal(result.error, failure);
  assert.equal(calls.includes("tasks:recover"), true);
});

test("initial activation reuses the connect-time answers and never retries a blocked store", async () => {
  const answered = recoveryOwner({
    storeAnswer: { state: "migrating", blocksTaskOperations: true },
    storeBlocked: true,
  });
  assert.deepEqual(
    await workspace.recoverForeground.call(answered.owner, {
      initialActivation: true,
    }),
    { retry: false, error: null },
  );
  assert.equal(answered.calls.includes("codex:refresh"), false);
  assert.equal(answered.calls.includes("store:check"), false);
  assert.equal(answered.calls.includes("tasks:recover"), true);

  const unanswered = recoveryOwner();
  await workspace.recoverForeground.call(unanswered.owner, {
    initialActivation: true,
  });
  assert.equal(
    unanswered.calls.includes("store:check"),
    true,
    "a store that has not answered yet is still checked",
  );

  const returning = recoveryOwner({ storeBlocked: true });
  assert.equal(
    (await workspace.recoverForeground.call(returning.owner)).retry,
    true,
    "a blocked store keeps a later recovery retrying",
  );
});

test("a recovery made stale while the store answers stops before the Task surfaces", async () => {
  const { owner, calls } = recoveryOwner();

  assert.deepEqual(
    await workspace.recoverForeground.call(owner, { isCurrent: () => false }),
    { stale: true, retry: false },
  );
  assert.equal(calls.includes("tasks:recover"), false);
});
