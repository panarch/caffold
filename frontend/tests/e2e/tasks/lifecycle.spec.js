import { expect, test } from "@playwright/test";
import { resolve } from "node:path";
import { taskDetailFixture } from "../support/task-api-fixture.js";
import {
  installBrowserDefaults,
  mockCodexStatus,
  mockTaskStoreStatus,
} from "../support/browser-defaults.js";
import {
  activeListTask,
  activeLiveUpdateChannels,
  activeTaskProjection,
  canonicalTaskState,
  captureReviewScreenshot,
  emitTaskDetailBootstrap,
  installEventSourceMock,
  mockAgentModels,
  pasteImage,
  scrollTop,
} from "../support/task-fixtures.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

async function advanceClockUntil(page, predicate, {
  budgetMs,
  stepMs = 50,
}) {
  let elapsedMs = 0;
  while (!(await predicate()) && elapsedMs < budgetMs) {
    const advanceMs = Math.min(stepMs, budgetMs - elapsedMs);
    await page.clock.runFor(advanceMs);
    elapsedMs += advanceMs;
    await page.evaluate(() => Promise.resolve());
  }
  expect(
    await predicate(),
    `Condition was not reached within ${budgetMs}ms of virtual time`,
  ).toBe(true);
}

function transportOverlayTask(threadId) {
  const now = 1_767_190_475_000;
  return {
    id: threadId,
    threadId,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Transport overlay stability",
    preview: "Stable conversation geometry",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    worktree: null,
    createdMs: now,
    updatedMs: now,
    recencyMs: now,
    lastEventSummary: "Stable conversation geometry",
    unseen: false,
  };
}

async function installTransportOverlayFixture(page, threadId, registryKey) {
  const task = transportOverlayTask(threadId);
  const tasks = [
    task,
    ...Array.from({ length: 24 }, (_, index) => ({
      ...task,
      id: `${threadId}_${index + 1}`,
      threadId: `${threadId}_${index + 1}`,
      title: `Scrollable transport task ${index + 1}`,
      updatedMs: task.updatedMs - index - 1,
      recencyMs: task.recencyMs - index - 1,
    })),
  ];
  const detail = {
    threadId,
    syncState: "ready",
    revision: 1,
    eventRevision: 1,
    task,
    events: [
      {
        id: "event_transport_overlay",
        threadId,
        type: "assistant_message",
        summary: "Assistant response",
        payload: {
          turnId: "turn_transport_overlay",
          text: "Conversation stays fixed while transport notices change.",
        },
        position: { anchorMs: task.updatedMs, index: 0 },
      },
    ],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  };
  const bootstrapFunctionKey = `${registryKey}Bootstrap`;
  await installEventSourceMock(page, {
    registryKey,
    autoOpen: true,
    bootstrapFunctionKey,
  });
  await page.exposeFunction(bootstrapFunctionKey, (requestedThreadId) =>
    requestedThreadId === threadId ? detail : null,
  );
  await mockAgentModels(page);
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection(tasks)),
    }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(detail),
    }),
  );
}

async function elementGeometry(locator) {
  await expect(locator).toBeVisible();
  return locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    };
  });
}

async function installConnectionMock(page) {
  await page.addInitScript(() => {
    const connection = new EventTarget();
    connection.type = "wifi";
    connection.effectiveType = "4g";
    Object.defineProperty(navigator, "connection", {
      configurable: true,
      value: connection,
    });
  });
}

// A foreground signal that arrives while a recovery is still running is
// coalesced into it and starts no new validation, so a test that owns such a
// signal has to wait for the running one. Settling publishes no request, DOM
// change, or presentation edge, so the value the coalescing decision reads is
// the only signal for it.
function foregroundRecoverySettled(page) {
  return page.locator("caffold-app-shell").evaluate((shell) => {
    const runtime = shell.foregroundRecoveryLifecycle.runtime.runtime;
    return runtime.inFlight === null && runtime.retryTimer === null;
  });
}

test("background Task tabs release list and detail streams", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const registryKey = "__taskLifecycleEventSources";
  await page.addInitScript(() => {
    window.__caffoldVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => window.__caffoldVisibilityState,
    });
  });
  await installEventSourceMock(page, {
    registryKey,
    autoOpen: true,
  });
  await mockAgentModels(page);

  const threadId = "thread_background_stream_lifecycle";
  const now = 1_767_190_400_000;
  const task = {
    id: threadId,
    threadId,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Background stream lifecycle",
    preview: "Canonical detail loaded",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    createdMs: now,
    updatedMs: now,
    recencyMs: now,
    lastEventSummary: "Canonical detail loaded",
  };
  const detail = {
    threadId,
    syncState: "ready",
    revision: 1,
    eventRevision: 1,
    task,
    events: [],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  };
  let detailReads = 0;
  let listReads = 0;

  await page.route(/\/api\/tasks(?:\?|$)/, (route) => {
    listReads += 1;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection([task])),
    });
  });
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) => {
    detailReads += 1;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(detail),
    });
  });

  await page.goto(`/tasks/${threadId}?cwd=src`);
  await emitTaskDetailBootstrap(page, detail);
  await expect(page.locator("caffold-detail-layout")).toContainText(
    "Background stream lifecycle",
  );
  await expect
    .poll(() => activeLiveUpdateChannels(page, { registryKey }))
    .toEqual(["task-detail", "task-list", "watch"]);

  await page.evaluate(() => {
    window.__caffoldVisibilityState = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__taskLifecycleEventSources.every(
          (source) => source.readyState === 2,
        ),
      ),
    )
    .toBe(true);

  await page.evaluate(() => {
    window.__caffoldVisibilityState = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(() => listReads).toBeGreaterThan(1);
  await expect
    .poll(() => activeLiveUpdateChannels(page, { registryKey }))
    .toEqual(["task-detail", "task-list", "watch"]);
  await emitTaskDetailBootstrap(page, detail);
  expect(detailReads).toBe(0);
});

test("foreground recovery refreshes status and reconciles the Task ledger and transports", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const registryKey = "__foregroundRecoverySources";
  await page.addInitScript(() => {
    window.__caffoldVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => window.__caffoldVisibilityState,
    });
  });
  await installEventSourceMock(page, {
    registryKey,
    autoOpen: true,
    bootstrapFunctionKey: "__foregroundRecoveryBootstrap",
  });
  await mockAgentModels(page);

  const threadId = "thread_foreground_recovery";
  const now = 1_767_190_450_000;
  const runtimeTask = {
    id: threadId,
    threadId,
    ...canonicalTaskState("active", {
      turnId: "turn_foreground_recovery",
      startedAtMs: now,
      latestTurnStatus: "inProgress",
    }),
    title: "Foreground recovery before backgrounding",
    preview: "Initial runtime projection",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    worktree: null,
    createdMs: now,
    updatedMs: now,
    recencyMs: now,
    lastEventSummary: "Initial runtime projection",
    conversationAvailable: true,
  };
  let foregroundState = false;
  let storeReads = 0;
  let listReads = 0;
  let detailReads = 0;
  const detail = () => ({
    threadId,
    syncState: "ready",
    revision: foregroundState ? 2 : 1,
    eventRevision: foregroundState ? 2 : 1,
    task: foregroundState
      ? { ...runtimeTask, title: "Foreground recovery renamed in Caffold" }
      : runtimeTask,
    events: [{
      id: foregroundState ? "event_recovered" : "event_initial",
      threadId,
      type: "assistant_message",
      summary: "Assistant response",
      payload: {
        turnId: "turn_foreground_recovery",
        text: foregroundState
          ? "Detail reconciled after foreground recovery."
          : "Detail loaded before backgrounding.",
      },
      position: { anchorMs: now + (foregroundState ? 2 : 1), index: 0 },
    }],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  });
  await page.exposeFunction("__foregroundRecoveryBootstrap", (requestedThreadId) =>
    requestedThreadId === threadId ? detail() : null,
  );

  await page.route(/\/api\/task-store\/status(?:\?|$)/, (route) => {
    storeReads += 1;
    return route.fulfill({ json: mockTaskStoreStatus() });
  });
  await page.route(/\/api\/tasks(?:\?|$)/, (route) => {
    listReads += 1;
    const ledgerTask = activeListTask(foregroundState
      ? {
        ...runtimeTask,
        ...canonicalTaskState("notLoaded"),
        title: "Foreground recovery renamed in Caffold",
      }
      : runtimeTask);
    return route.fulfill({
      json: {
        sections: [{
          id: foregroundState ? "section-after" : "section-before",
          name: foregroundState ? "src/Recovered Section" : "src/Original Section",
          repository: false,
          tasks: [ledgerTask],
        }],
        unsectioned: [],
      },
    });
  });
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) => {
    detailReads += 1;
    return route.fulfill({ json: detail() });
  });

  await page.goto(`/tasks/${threadId}?cwd=src`);
  const workspace = page.locator("caffold-task-workspace");
  const row = workspace.locator(`.task-row[data-thread-id="${threadId}"]`);
  const composer = workspace.locator('.task-follow-up-form textarea[name="prompt"]');
  await expect(row).toHaveAttribute("data-task-status", "running");
  await expect(workspace).toContainText("Detail loaded before backgrounding.");
  await composer.fill("Keep this foreground recovery draft");
  await expect
    .poll(() => activeLiveUpdateChannels(page, { registryKey }))
    .toEqual(["task-detail", "task-list", "watch"]);

  const readsBeforeHide = { storeReads, listReads, detailReads };
  foregroundState = true;
  await page.evaluate(() => {
    window.__caffoldVisibilityState = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__foregroundRecoverySources.every(
          (source) => source.readyState === 2,
        ),
      ),
    )
    .toBe(true);
  await page.waitForTimeout(300);
  expect({ storeReads, listReads, detailReads }).toEqual(readsBeforeHide);
  await expect(row).toHaveAttribute("data-task-status", "running");
  await expect(composer).toHaveValue("Keep this foreground recovery draft");

  await page.evaluate(() => {
    window.__caffoldVisibilityState = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(() => storeReads).toBeGreaterThan(readsBeforeHide.storeReads);
  await expect.poll(() => listReads).toBeGreaterThan(readsBeforeHide.listReads);
  expect(detailReads).toBe(readsBeforeHide.detailReads);
  await expect(row.locator(".task-row-title")).toHaveText(
    "Foreground recovery renamed in Caffold",
  );
  await expect(
    workspace.locator('.task-repository-select[title="src/Recovered Section"]'),
  ).toBeVisible();
  await expect(row).toHaveAttribute("data-task-status", "running");
  await expect(workspace).toContainText(
    "Detail reconciled after foreground recovery.",
  );
  await expect(composer).toHaveValue("Keep this foreground recovery draft");
  await expect(page).toHaveURL(new RegExp(`/tasks/${threadId}(?:\\?|$)`));
  await expect
    .poll(() => activeLiveUpdateChannels(page, { registryKey }))
    .toEqual(["task-detail", "task-list", "watch"]);

  await page.evaluate((row) => {
    const listSource = [...window.__foregroundRecoverySources]
      .reverse()
      .find((source) => source.url.startsWith("/api/tasks/stream"));
    listSource.emit("task-list-snapshot", { tasks: [row] });
  }, activeListTask({
    ...runtimeTask,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Foreground recovery renamed in Caffold",
  }));
  await expect(row).toHaveAttribute("data-task-status", "idle");
  await expect(row.locator(".task-row-title")).toHaveText(
    "Foreground recovery renamed in Caffold",
  );
});

test("a return reconciles Tasks and asks Codex nothing", { tag: "@server-changes" }, async ({
  page,
}) => {
  const registryKey = "__codexHeldReturnSources";
  await page.addInitScript(() => {
    window.__caffoldVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => window.__caffoldVisibilityState,
    });
  });
  await installEventSourceMock(page, {
    registryKey,
    autoOpen: true,
    bootstrapFunctionKey: "__codexHeldReturnBootstrap",
  });
  await mockAgentModels(page);

  const threadId = "thread_codex_held_return";
  const now = 1_767_190_455_000;
  const task = {
    id: threadId,
    threadId,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Before the return",
    preview: "Initial projection",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    worktree: null,
    createdMs: now,
    updatedMs: now,
    recencyMs: now,
    lastEventSummary: "Initial projection",
    conversationAvailable: true,
  };
  let returned = false;
  let heldCodexReads = 0;
  const codexAnswer = Promise.withResolvers();
  const currentTask = () =>
    returned ? { ...task, title: "Renamed while away" } : task;
  const detail = () => ({
    threadId,
    syncState: "ready",
    revision: returned ? 2 : 1,
    eventRevision: returned ? 2 : 1,
    task: currentTask(),
    events: [{
      id: returned ? "event_after_return" : "event_before_return",
      threadId,
      type: "assistant_message",
      summary: "Assistant response",
      payload: {
        text: returned
          ? "Detail reconciled after the return."
          : "Detail loaded before leaving.",
      },
      position: { anchorMs: now + (returned ? 2 : 1), index: 0 },
    }],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  });
  await page.exposeFunction("__codexHeldReturnBootstrap", (requestedThreadId) =>
    requestedThreadId === threadId ? detail() : null,
  );
  await page.route(/\/api\/codex\/status(?:\?|$)/, async (route) => {
    if (returned) {
      heldCodexReads += 1;
      await codexAnswer.promise;
    }
    return route.fulfill({ json: mockCodexStatus() });
  });
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([currentTask()]) })
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: detail() }),
  );

  await page.goto(`/tasks/${threadId}?cwd=src`);
  const workspace = page.locator("caffold-task-workspace");
  const rowTitle = workspace.locator(
    `.task-row[data-thread-id="${threadId}"] .task-row-title`,
  );
  await expect(rowTitle).toHaveText("Before the return");
  await expect(workspace).toContainText("Detail loaded before leaving.");
  await expect.poll(() => foregroundRecoverySettled(page)).toBe(true);

  returned = true;
  await page.evaluate(() => {
    window.__caffoldVisibilityState = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect
    .poll(() =>
      page.evaluate((key) =>
        window[key].every((source) => source.readyState === 2), registryKey),
    )
    .toBe(true);
  await page.evaluate(() => {
    window.__caffoldVisibilityState = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
  });

  // Codex status is Codex Settings' to ask, the way Claude's and Grok's are
  // theirs, so the return reconciles everything without a Codex read. Any read
  // would be held unanswered here.
  await expect(rowTitle).toHaveText("Renamed while away");
  await expect(workspace).toContainText("Detail reconciled after the return.");
  await expect.poll(() => foregroundRecoverySettled(page)).toBe(true);
  await expect(page.locator(".app-foreground-recovery")).toBeHidden();
  expect(heldCodexReads).toBe(0);
  codexAnswer.resolve();
});

test("a return whose live connection stays silent reopens a fresh one and records it", { tag: "@server-changes" }, async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  const registryKey = "__silentReturnSources";
  await page.addInitScript(() => {
    window.__caffoldVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => window.__caffoldVisibilityState,
    });
  });
  await installEventSourceMock(page, {
    registryKey,
    autoOpen: true,
    bootstrapFunctionKey: "__silentReturnBootstrap",
  });
  await mockAgentModels(page);
  const threadId = "thread_silent_return";
  const task = transportOverlayTask(threadId);
  const detail = () => ({
    threadId,
    syncState: "ready",
    revision: 1,
    eventRevision: 1,
    task,
    events: [],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  });
  await page.exposeFunction("__silentReturnBootstrap", (requestedThreadId) =>
    requestedThreadId === threadId ? detail() : null,
  );
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) })
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: detail() }),
  );
  const records = [];
  await page.route(/\/api\/diagnostics\/foreground-recovery(?:\?|$)/, (route) => {
    records.push(...route.request().postDataJSON().records);
    return route.fulfill({ status: 204 });
  });
  const physicalConnections = () =>
    page.evaluate(() => window.__caffoldMockLiveEventSources.length);

  await page.goto(`/tasks/${threadId}`);
  await expect
    .poll(() => activeLiveUpdateChannels(page, { registryKey }))
    .toEqual(["task-detail", "task-list", "watch"]);
  await expect.poll(() => foregroundRecoverySettled(page)).toBe(true);

  await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
  await page.evaluate(() => {
    window.__caffoldVisibilityState = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const beforeReturn = await physicalConnections();
  await page.evaluate(() => {
    window.__caffoldTaskSse.silenceNextConnection();
    window.__caffoldVisibilityState = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(physicalConnections).toBe(beforeReturn + 1);

  const notice = page.locator(".app-foreground-recovery");
  await page.clock.runFor(7_900);
  expect(await physicalConnections()).toBe(beforeReturn + 1);
  await expect(notice).toBeHidden();

  // At eight seconds the silent connection gives way to a fresh one at once,
  // without waiting for a browser retry that is not happening.
  await page.clock.runFor(100);
  await expect.poll(physicalConnections).toBe(beforeReturn + 2);
  await expect
    .poll(() => activeLiveUpdateChannels(page, { registryKey }))
    .toEqual(["task-detail", "task-list", "watch"]);
  await expect(notice).toBeHidden();

  await expect.poll(() => records.length).toBe(1);
  const [record] = records;
  expect(record.end).toBe("settled");
  expect(record.connections).toEqual([
    {
      id: expect.any(Number),
      openedMs: 0,
      answeredMs: null,
      endedMs: 8_000,
      end: "stalled",
    },
    {
      id: expect.any(Number),
      openedMs: 8_000,
      answeredMs: 8_000,
      endedMs: null,
      end: null,
    },
  ]);
  expect(record.notice.map(({ state }) => state)).toEqual([
    "none",
    "reconnecting",
    "none",
  ]);
});

test("BFCache pageshow and top-level focus use the shared foreground recovery", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  await installEventSourceMock(page, {
    registryKey: "__foregroundSignalSources",
    autoOpen: true,
  });
  await mockAgentModels(page);
  const threadId = "thread_foreground_signals";
  const task = {
    id: threadId,
    threadId,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Foreground signal recovery",
    preview: "Visible Task projection",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    worktree: null,
    createdMs: 1_767_190_460_000,
    updatedMs: 1_767_190_460_000,
    recencyMs: 1_767_190_460_000,
    lastEventSummary: "Visible Task projection",
  };
  let storeReads = 0;
  let listReads = 0;
  await page.route(/\/api\/task-store\/status(?:\?|$)/, (route) => {
    storeReads += 1;
    return route.fulfill({ json: mockTaskStoreStatus() });
  });
  await page.route(/\/api\/tasks(?:\?|$)/, (route) => {
    listReads += 1;
    return route.fulfill({ json: activeTaskProjection([task]) });
  });

  await page.goto("/tasks");
  await expect(
    page.locator(`.task-row[data-thread-id="${threadId}"]`),
  ).toBeVisible();
  expect(storeReads).toBe(1);
  expect(listReads).toBe(1);
  const beforePageShow = { storeReads, listReads };
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pageshow", {
      persisted: true,
    }));
  });
  await expect.poll(() => storeReads).toBeGreaterThan(beforePageShow.storeReads);
  await expect.poll(() => listReads).toBeGreaterThan(beforePageShow.listReads);
  await expect(page.locator("caffold-app-shell")).toHaveAttribute(
    "data-foreground-recovery-trigger",
    "pageshow",
  );

  const beforeFocus = { storeReads, listReads };
  await page.evaluate(() => {
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
  });
  await expect.poll(() => storeReads).toBeGreaterThan(beforeFocus.storeReads);
  await expect.poll(() => listReads).toBeGreaterThan(beforeFocus.listReads);
  await expect(page.locator("caffold-app-shell")).toHaveAttribute(
    "data-foreground-recovery-trigger",
    "focus",
  );
});

test("notification activation recovers and opens its Task above the Tasks list", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const registryKey = "__notificationRecoverySources";
  await installEventSourceMock(page, {
    registryKey,
    autoOpen: true,
    bootstrapFunctionKey: "__notificationRecoveryBootstrap",
  });
  await mockAgentModels(page);
  const threadId = "thread_notification_pending_route";
  const now = 1_767_190_470_000;
  const task = {
    id: threadId,
    threadId,
    ...canonicalTaskState("notLoaded"),
    title: "Notification pending Task",
    preview: "",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    worktree: null,
    createdMs: now,
    updatedMs: now,
    recencyMs: now,
    conversationAvailable: false,
  };
  let ready = false;
  let storeReads = 0;
  const detail = {
    threadId,
    syncState: "ready",
    revision: 1,
    eventRevision: 1,
    task: {
      ...task,
      ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
      conversationAvailable: true,
    },
    events: [{
      id: "event_notification_recovered",
      threadId,
      type: "assistant_message",
      summary: "Assistant response",
      payload: {
        text: "Pending Task opened after notification foreground recovery.",
      },
      position: { anchorMs: now + 1, index: 0 },
    }],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  };
  await page.exposeFunction("__notificationRecoveryBootstrap", (requestedThreadId) =>
    ready && requestedThreadId === threadId ? detail : null,
  );
  await page.route(/\/api\/task-store\/status(?:\?|$)/, (route) => {
    storeReads += 1;
    return route.fulfill({ json: mockTaskStoreStatus() });
  });
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) })
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: detail }),
  );

  await page.goto("/");
  // The notification below opens its Task route directly while the return
  // reconciles the Task store.
  await expect(
    page.locator(`caffold-active-task-list .task-row[data-thread-id="${threadId}"]`),
  ).toBeVisible();
  const tabs = page.getByRole("navigation", { name: "Workspace" });
  await tabs.getByRole("button", { name: "Settings", exact: true }).click();
  await page.locator('button[data-settings-section="appearance"]').click();
  await expect(page).toHaveURL("/settings/appearance");
  const readsBeforeActivation = storeReads;

  ready = true;
  await page.evaluate(() => {
    window.__notificationDocument = "kept";
  });
  await page.evaluate((route) => {
    navigator.serviceWorker.dispatchEvent(new MessageEvent("message", {
      data: {
        type: "caffold:notification-activation",
        route,
      },
    }));
  }, `/tasks/${threadId}`);

  await expect.poll(() => storeReads).toBeGreaterThan(readsBeforeActivation);
  await expect(page.locator("caffold-task-detail")).toContainText(
    "Pending Task opened after notification foreground recovery.",
  );
  await expect(page).toHaveURL(new RegExp(`/tasks/${threadId}(?:\\?|$)`));
  await expect(page.locator("caffold-app-shell")).toHaveAttribute(
    "data-foreground-recovery-trigger",
    "notification",
  );
  await expect
    .poll(() => activeLiveUpdateChannels(page, { registryKey }))
    .toEqual(["task-detail", "task-list", "watch"]);
  expect(await page.evaluate(() => window.__notificationDocument)).toBe("kept");
  await page.goBack();
  await expect(page).toHaveURL("/");
  const notifiedRow = page.locator(
    `caffold-active-task-list .task-row[data-thread-id="${threadId}"]`,
  );
  await expect(notifiedRow).toBeVisible();
  await expect(notifiedRow).not.toHaveAttribute("aria-current", "true");
  await page.goForward();
  await expect(page).toHaveURL(`/tasks/${threadId}`);
});

test("foreground recovery retries a blocking Task-store snapshot with bounded backoff", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  await installEventSourceMock(page, {
    registryKey: "__foregroundRetrySources",
    autoOpen: true,
  });
  await mockAgentModels(page);
  // Only the Task store earns the retry loop: it gates every agent, where a
  // blocked Codex gates only its own surfaces and is not waited on.
  const blockedStore = mockTaskStoreStatus({
    state: "failed",
    blocksTaskOperations: true,
    diagnosticMessage: "Foreground Task store has not recovered yet.",
  });
  let recoveryBlockedReads = 0;
  let foregroundRecovery = false;
  let storeReads = 0;
  let heldRecoveredRead = false;
  let releaseRecoveredRead = () => {};
  const recoveredRead = new Promise((resolve) => {
    releaseRecoveredRead = resolve;
  });
  await page.route(/\/api\/task-store\/status(?:\?|$)/, async (route) => {
    storeReads += 1;
    if (foregroundRecovery && recoveryBlockedReads < 2) {
      recoveryBlockedReads += 1;
      return route.fulfill({ json: blockedStore });
    }
    if (foregroundRecovery && !heldRecoveredRead) {
      // Hold the read that ends the retry loop, so the blocked surface is
      // asserted against a state this test releases rather than against how
      // long the next backoff delay happens to keep it on screen.
      heldRecoveredRead = true;
      await recoveredRead;
    }
    return route.fulfill({ json: mockTaskStoreStatus() });
  });
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection() })
  );

  await page.goto("/tasks");
  await expect(page.locator("caffold-task-new .task-new-form")).toBeVisible();
  // Initial activation never retries a blocked Task store, so this contract
  // belongs to the focus edge below. A focus that lands while the document's
  // own activation is still running would be coalesced into it and read no
  // status at all.
  await expect.poll(() => foregroundRecoverySettled(page)).toBe(true);
  const readsBeforeRecovery = storeReads;
  foregroundRecovery = true;
  await page.evaluate(() => {
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
  });

  await expect(
    page.locator('.task-store-recovery-card[data-task-store-state="failed"]'),
  ).toBeVisible();
  await expect.poll(() => recoveryBlockedReads).toBe(2);
  await expect.poll(() => storeReads).toBe(readsBeforeRecovery + 3);
  releaseRecoveredRead();
  await expect(page.locator("caffold-task-store-recovery")).toBeHidden();
  await expect(page.locator("caffold-task-new textarea")).toBeEnabled();
  // A spent budget and a pending fourth attempt both stop reading for a while,
  // so the settled lifecycle is what separates them.
  await expect.poll(() => foregroundRecoverySettled(page)).toBe(true);
  expect(storeReads).toBe(readsBeforeRecovery + 3);
});

test("fresh origin reachability recovers a foreground offline pause without an online edge", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  const registryKey = "__foregroundOfflineSources";
  await installEventSourceMock(page, {
    registryKey,
    autoOpen: true,
    bootstrapFunctionKey: "__foregroundOfflineBootstrap",
  });
  await mockAgentModels(page);
  const threadId = "thread_foreground_offline";
  const task = transportOverlayTask(threadId);
  let recovered = false;
  let storeReads = 0;
  let listReads = 0;
  let detailReads = 0;
  const detail = () => ({
    threadId,
    syncState: "ready",
    revision: recovered ? 2 : 1,
    eventRevision: recovered ? 2 : 1,
    task,
    events: [
      {
        id: "event_foreground_offline",
        threadId,
        type: "assistant_message",
        summary: "Assistant response",
        payload: {
          turnId: "turn_foreground_offline",
          text: recovered
            ? "Conversation reconciled after network recovery."
            : "Conversation stays available while offline.",
        },
        position: { anchorMs: task.updatedMs, index: 0 },
      },
    ],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  });
  await page.exposeFunction("__foregroundOfflineBootstrap", (requestedThreadId) =>
    requestedThreadId === threadId ? detail() : null,
  );

  await page.route(/\/api\/task-store\/status(?:\?|$)/, (route) => {
    storeReads += 1;
    return route.fulfill({ json: mockTaskStoreStatus() });
  });
  await page.route(/\/api\/tasks(?:\?|$)/, (route) => {
    listReads += 1;
    return route.fulfill({ json: activeTaskProjection([task]) });
  });
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) => {
    detailReads += 1;
    return route.fulfill({ json: detail() });
  });
  await page.route(
    (url) => url.pathname === "/api/language-servers/repository",
    (route) => route.fulfill({ json: { path: "src", enabled: false, servers: [] } }),
  );

  await page.goto(`/tasks/${threadId}`);
  const appShell = page.locator("caffold-app-shell");
  const tasksPage = page.locator("caffold-tasks-page");
  const composer = tasksPage.locator(
    'caffold-task-composer[data-composer-mode="follow-up"] textarea',
  );
  await expect(tasksPage).toContainText("Conversation stays available while offline.");
  await composer.fill("Keep this foreground offline draft");
  await expect
    .poll(() =>
      activeLiveUpdateChannels(page, { registryKey }),
    )
    .toEqual(["task-detail", "task-list", "watch"]);

  // Task details reads its repository's language servers ahead of opening.
  // Any answer that arrives while offline shows the origin is reachable, so
  // the page goes offline only once that read is answered.
  await expect
    .poll(() =>
      tasksPage
        .locator("caffold-task-detail-info-actions")
        .evaluate((actions) => actions.languageServersLifecycle.snapshot.fresh),
    )
    .toBe(true);
  const reads = () => ({
    detail: detailReads,
    list: listReads,
    store: storeReads,
  });
  const readsBeforeOffline = reads();
  await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
  await page.evaluate(() => {
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => false,
    });
    window.dispatchEvent(new Event("offline"));
  });

  const notice = appShell.locator(".app-foreground-recovery");
  await expect(notice).toBeVisible();
  await expect(notice).toHaveAttribute("data-recovery-state", "offline");
  await expect(notice).toContainText(
    "No network connection. Waiting to reconnect...",
  );
  await expect(notice.getByRole("button", { name: "Retry" })).toBeHidden();
  await expect(notice.locator(".app-foreground-recovery-spinner")).toBeHidden();
  await expect(tasksPage).toContainText("Conversation stays available while offline.");
  await expect(composer).toHaveValue("Keep this foreground offline draft");
  await expect
    .poll(() =>
      page.evaluate((key) =>
        window[key].every((source) => source.readyState === 2),
      registryKey),
    )
    .toBe(true);

  await page.clock.runFor(30_000);
  expect(reads()).toEqual(readsBeforeOffline);
  await captureReviewScreenshot(
    page,
    testInfo,
    "tasks-global-foreground-offline",
  );

  recovered = true;
  await page.evaluate(async () => {
    Object.defineProperty(navigator, "onLine", {
      configurable: true,
      get: () => true,
    });
    const { getHealth } = await import("/assets/api.js");
    await getHealth();
  });
  await expect(notice).toBeHidden();
  await expect(appShell).toHaveAttribute(
    "data-foreground-recovery-trigger",
    "origin",
  );
  await expect(tasksPage).toContainText(
    "Conversation reconciled after network recovery.",
  );
  await expect(composer).toHaveValue("Keep this foreground offline draft");
  expect(storeReads).toBe(readsBeforeOffline.store + 1);
  expect(listReads).toBe(readsBeforeOffline.list + 1);
  expect(detailReads).toBe(readsBeforeOffline.detail);
});

test("connection snapshots pause on missed offline and coalesce restored hints", { tag: "@server-changes" }, async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await installConnectionMock(page);
  const registryKey = "__connectionChangeSources";
  await installEventSourceMock(page, {
    registryKey,
    autoOpen: true,
    bootstrapFunctionKey: "__connectionChangeBootstrap",
  });
  await mockAgentModels(page);
  const threadId = "thread_connection_change";
  const task = transportOverlayTask(threadId);
  let disconnected = false;
  let recovered = false;
  let storeReads = 0;
  let listReads = 0;
  let detailReads = 0;
  const detail = () => ({
    threadId,
    syncState: "ready",
    revision: recovered ? 2 : 1,
    eventRevision: recovered ? 2 : 1,
    task,
    events: [
      {
        id: "event_connection_change",
        threadId,
        type: "assistant_message",
        summary: "Assistant response",
        payload: {
          turnId: "turn_connection_change",
          text: recovered
            ? "Conversation reconciled after connection recovery."
            : "Conversation remains useful before connection loss.",
        },
        position: { anchorMs: task.updatedMs, index: 0 },
      },
    ],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  });
  await page.exposeFunction("__connectionChangeBootstrap", (requestedThreadId) =>
    !disconnected && requestedThreadId === threadId ? detail() : null,
  );

  await page.route(/\/api\/task-store\/status(?:\?|$)/, (route) => {
    storeReads += 1;
    return disconnected
      ? route.abort("internetdisconnected")
      : route.fulfill({ json: mockTaskStoreStatus() });
  });
  await page.route(/\/api\/tasks(?:\?|$)/, (route) => {
    listReads += 1;
    return disconnected
      ? route.abort("internetdisconnected")
      : route.fulfill({ json: activeTaskProjection([task]) });
  });
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) => {
    detailReads += 1;
    return disconnected
      ? route.abort("internetdisconnected")
      : route.fulfill({ json: detail() });
  });
  // Offline, nothing the page asks of the server answers: one answer would
  // tell the page the server is reachable and end its pause. So while
  // disconnected every request fails, the three above counting their own, and
  // the cut waits until no request sent before it is still on its way.
  const counted = ["/api/task-store/status", "/api/tasks", `/api/tasks/${threadId}`];
  await page.route(/\/api\//, (route) =>
    disconnected && !counted.includes(new URL(route.request().url()).pathname)
      ? route.abort("internetdisconnected")
      : route.fallback(),
  );
  const pending = new Set();
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/")) {
      pending.add(request);
    }
  });
  page.on("requestfinished", (request) => pending.delete(request));
  page.on("requestfailed", (request) => pending.delete(request));

  await page.goto(`/tasks/${threadId}`);
  const appShell = page.locator("caffold-app-shell");
  const tasksPage = page.locator("caffold-tasks-page");
  const composer = tasksPage.locator(
    'caffold-task-composer[data-composer-mode="follow-up"] textarea',
  );
  await expect(tasksPage).toContainText(
    "Conversation remains useful before connection loss.",
  );
  await composer.fill("Keep the connection-change draft");
  await expect.poll(() => pending.size).toBe(0);
  const reads = () => ({
    detail: detailReads,
    list: listReads,
    store: storeReads,
  });
  const readsBeforeDisconnect = reads();

  disconnected = true;
  await page.evaluate(() => {
    navigator.connection.type = "none";
    navigator.connection.dispatchEvent(new Event("change"));
  });

  const notice = appShell.locator(".app-foreground-recovery");
  await expect(notice).toBeVisible();
  await expect(notice).toHaveAttribute("data-recovery-state", "offline");
  await expect(notice).toContainText(
    "No network connection. Waiting to reconnect...",
  );
  await expect(tasksPage).toContainText(
    "Conversation remains useful before connection loss.",
  );
  await expect(composer).toHaveValue("Keep the connection-change draft");
  expect(reads()).toEqual(readsBeforeDisconnect);

  await page.clock.runFor(30_000);
  expect(reads()).toEqual(readsBeforeDisconnect);

  disconnected = false;
  recovered = true;
  await page.evaluate(() => {
    navigator.connection.type = "cellular";
    navigator.connection.dispatchEvent(new Event("change"));
    window.dispatchEvent(new Event("online"));
  });

  await expect(notice).toBeHidden();
  await expect(tasksPage).toContainText(
    "Conversation reconciled after connection recovery.",
  );
  await expect(composer).toHaveValue("Keep the connection-change draft");
  expect(storeReads).toBe(readsBeforeDisconnect.store + 1);
  expect(listReads).toBe(readsBeforeDisconnect.list + 1);
  expect(detailReads).toBe(readsBeforeDisconnect.detail);
});

test("a late failed disconnect probe yields to a newer reconnect signal", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installConnectionMock(page);
  const registryKey = "__lateDisconnectProbeSources";
  await installEventSourceMock(page, {
    registryKey,
    autoOpen: true,
    bootstrapFunctionKey: "__lateDisconnectProbeBootstrap",
  });
  await mockAgentModels(page);
  const threadId = "thread_late_disconnect_probe";
  const task = transportOverlayTask(threadId);
  let recovered = false;
  let holdProbe = false;
  let heldProbe = false;
  let releaseProbe;
  let reportProbeStarted;
  let reportNewerProbeStarted;
  const probeGate = new Promise((resolve) => {
    releaseProbe = resolve;
  });
  const probeStarted = new Promise((resolve) => {
    reportProbeStarted = resolve;
  });
  const newerProbeStarted = new Promise((resolve) => {
    reportNewerProbeStarted = resolve;
  });
  let storeReads = 0;
  let listReads = 0;
  let detailReads = 0;
  let readsBeforeProbe = null;
  const detail = () => ({
    threadId,
    syncState: "ready",
    revision: recovered ? 2 : 1,
    eventRevision: recovered ? 2 : 1,
    task,
    events: [
      {
        id: "event_late_disconnect_probe",
        threadId,
        type: "assistant_message",
        summary: "Assistant response",
        payload: {
          turnId: "turn_late_disconnect_probe",
          text: recovered
            ? "Conversation reconciled after the late failure."
            : "Conversation remains useful before the late failure.",
        },
        position: { anchorMs: task.updatedMs, index: 0 },
      },
    ],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  });
  await page.exposeFunction("__lateDisconnectProbeBootstrap", (requestedThreadId) =>
    requestedThreadId === threadId ? detail() : null,
  );

  await page.route(/\/api\/task-store\/status(?:\?|$)/, async (route) => {
    storeReads += 1;
    if (readsBeforeProbe && storeReads === readsBeforeProbe.store + 2) {
      reportNewerProbeStarted();
    }
    if (holdProbe && !heldProbe) {
      heldProbe = true;
      reportProbeStarted();
      await probeGate;
      return route.abort("internetdisconnected");
    }
    return route.fulfill({ json: mockTaskStoreStatus() });
  });
  await page.route(/\/api\/tasks(?:\?|$)/, (route) => {
    listReads += 1;
    return route.fulfill({ json: activeTaskProjection([task]) });
  });
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) => {
    detailReads += 1;
    return route.fulfill({ json: detail() });
  });

  await page.goto(`/tasks/${threadId}`);
  const appShell = page.locator("caffold-app-shell");
  const tasksPage = page.locator("caffold-tasks-page");
  const composer = tasksPage.locator(
    'caffold-task-composer[data-composer-mode="follow-up"] textarea',
  );
  await expect(tasksPage).toContainText(
    "Conversation remains useful before the late failure.",
  );
  await composer.fill("Keep the late-failure draft");
  readsBeforeProbe = {
    detail: detailReads,
    list: listReads,
    store: storeReads,
  };

  holdProbe = true;
  await page.evaluate(() => {
    navigator.connection.type = "cellular";
    navigator.connection.dispatchEvent(new Event("change"));
  });
  await probeStarted;

  recovered = true;
  await page.evaluate(() => {
    navigator.connection.type = "wifi";
    navigator.connection.dispatchEvent(new Event("change"));
    window.dispatchEvent(new Event("online"));
  });
  releaseProbe();
  await newerProbeStarted;

  const notice = appShell.locator(".app-foreground-recovery");
  await expect(notice).toBeHidden();
  await expect(tasksPage).toContainText(
    "Conversation reconciled after the late failure.",
  );
  await expect(composer).toHaveValue("Keep the late-failure draft");
  expect(storeReads).toBe(readsBeforeProbe.store + 2);
  expect(listReads).toBeGreaterThan(readsBeforeProbe.list);
  expect(detailReads).toBe(readsBeforeProbe.detail);
});

test("failed server recovery keeps useful Task UI behind one bounded global fallback", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  const registryKey = "__offlineForegroundSources";
  await installEventSourceMock(page, {
    registryKey,
    autoOpen: true,
    bootstrapFunctionKey: "__offlineForegroundBootstrap",
  });
  await mockAgentModels(page);
  const threadId = "thread_offline_foreground";
  const task = transportOverlayTask(threadId);
  let unavailable = false;
  let recovered = false;
  let storeReads = 0;
  const detail = () => ({
    threadId,
    syncState: "ready",
    revision: recovered ? 2 : 1,
    eventRevision: recovered ? 2 : 1,
    task,
    events: [
      {
        id: "event_offline_foreground",
        threadId,
        type: "assistant_message",
        summary: "Assistant response",
        payload: {
          turnId: "turn_offline_foreground",
          text: recovered
            ? "Conversation reconciled after recovery."
            : "Conversation stays available during recovery.",
        },
        position: { anchorMs: task.updatedMs, index: 0 },
      },
    ],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  });
  await page.exposeFunction("__offlineForegroundBootstrap", (requestedThreadId) =>
    requestedThreadId === threadId ? detail() : null,
  );

  await page.route(/\/api\/task-store\/status(?:\?|$)/, (route) => {
    storeReads += 1;
    return unavailable
      ? route.fulfill({
          status: 502,
          json: { error: { message: "Caffold server unavailable." } },
        })
      : route.fulfill({ json: mockTaskStoreStatus() });
  });
  await page.route(/\/api\/codex\/status(?:\?|$)/, (route) =>
    unavailable
      ? route.fulfill({
          status: 502,
          json: { error: { message: "Caffold server unavailable." } },
        })
      : route.fulfill({ json: mockCodexStatus() })
  );
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    unavailable
      ? route.fulfill({
          status: 502,
          json: { error: { message: "Caffold server unavailable." } },
        })
      : route.fulfill({ json: activeTaskProjection([task]) })
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) =>
    unavailable
      ? route.fulfill({
          status: 502,
          json: { error: { message: "Caffold server unavailable." } },
        })
      : route.fulfill({ json: detail() })
  );

  await page.goto(`/tasks/${threadId}`);
  const appShell = page.locator("caffold-app-shell");
  const tasksPage = page.locator("caffold-tasks-page");
  const composer = tasksPage.locator(
    'caffold-task-composer[data-composer-mode="follow-up"] textarea',
  );
  await expect(tasksPage).toContainText("Conversation stays available during recovery.");
  await composer.fill("Keep this offline recovery draft");
  await expect
    .poll(() =>
      activeLiveUpdateChannels(page, { registryKey }),
    )
    .toEqual(["task-detail", "task-list", "watch"]);
  await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));

  const readsBeforeRecovery = storeReads;
  unavailable = true;
  await page.evaluate(() => {
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
  });

  const notice = appShell.locator(".app-foreground-recovery");
  await expect(notice).toBeVisible();
  await expect(notice).toHaveAttribute("data-recovery-state", "reconnecting");
  await expect(notice.getByRole("button", { name: "Retry" })).toBeHidden();
  await expect(tasksPage).toContainText("Conversation stays available during recovery.");
  await expect(composer).toHaveValue("Keep this offline recovery draft");
  await expect(page.locator(".task-list-stale-warning")).toHaveCount(0);
  await expect(page.locator(".task-list-availability, .task-stream-state")).toHaveCount(0);
  await expect.poll(() => storeReads).toBe(readsBeforeRecovery + 1);

  for (const [requestCount, presentation] of [
    [2, "reconnecting"],
    [3, "reconnecting"],
    [4, "unavailable"],
  ]) {
    await advanceClockUntil(
      page,
      () => storeReads >= readsBeforeRecovery + requestCount,
      { budgetMs: 5_000 },
    );
    expect(storeReads).toBe(readsBeforeRecovery + requestCount);
    await expect(notice).toHaveAttribute("data-recovery-state", presentation);
  }

  await expect(notice).toHaveAttribute("data-recovery-state", "unavailable");
  await expect(notice.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(1);
  await expect(tasksPage).toContainText("Conversation stays available during recovery.");
  await expect(composer).toHaveValue("Keep this offline recovery draft");
  await captureReviewScreenshot(
    page,
    testInfo,
    "tasks-global-foreground-recovery-unavailable",
  );

  unavailable = false;
  recovered = true;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(notice).toBeHidden();
  await expect(tasksPage).toContainText("Conversation reconciled after recovery.");
  await expect(composer).toHaveValue("Keep this offline recovery draft");
});

test("reopened Task detail waits for a readable stream bootstrap", { tag: "@server-changes" }, async ({
  page,
}) => {
  const registryKey = "__taskDetailReconnectSources";
  await installEventSourceMock(page, { registryKey, autoOpen: true });
  await mockAgentModels(page);

  const threadId = "thread_detail_stream_reconnect";
  const task = {
    ...transportOverlayTask(threadId),
    title: "Task detail stream reconnect",
  };
  const detail = (text, revision) => ({
    threadId,
    syncState: "ready",
    revision,
    eventRevision: revision,
    task,
    events: [
      {
        id: `event_detail_reconnect_${revision}`,
        threadId,
        type: "assistant_message",
        summary: "Assistant response",
        payload: { turnId: `turn_detail_reconnect_${revision}`, text },
        position: { anchorMs: task.updatedMs + revision, index: 0 },
      },
    ],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  });
  const initialDetail = detail("Conversation before stream reconnect.", 1);
  const recoveredDetail = detail("Conversation after stream reconnect.", 2);
  let detailReads = 0;

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) => {
    detailReads += 1;
    return route.fulfill({ json: initialDetail });
  });

  await page.goto(`/tasks/${threadId}?cwd=src`);
  await emitTaskDetailBootstrap(page, initialDetail);
  const tasksPage = page.locator("caffold-tasks-page");
  const notice = page.locator(".app-foreground-recovery");
  await expect(tasksPage).toContainText("Conversation before stream reconnect.");
  await expect(notice).toBeHidden();
  expect(detailReads).toBe(0);

  await page.evaluate((requestedThreadId) => {
    window.__caffoldTaskSse.source(requestedThreadId).emitError();
  }, threadId);
  await expect(notice).toHaveAttribute("data-recovery-state", "reconnecting");

  await page.evaluate((requestedThreadId) => {
    window.__caffoldTaskSse.open(
      window.__caffoldTaskSse.source(requestedThreadId),
    );
  }, threadId);
  await expect.poll(() => tasksPage.evaluate((element) => {
    const session = element.taskDetail().taskDetail.value.detailSession;
    return { phase: session.phase, state: session.state };
  })).toEqual({ phase: "waiting-bootstrap", state: "reconnecting" });
  await expect(notice).toHaveAttribute("data-recovery-state", "reconnecting");

  await page.evaluate(({ requestedThreadId, bootstrapDetail }) => {
    window.__caffoldTaskSse.source(requestedThreadId).emit("task-sync", {
      threadId: requestedThreadId,
      revision: bootstrapDetail.revision,
      detail: bootstrapDetail,
      reason: "stream-bootstrap",
    });
  }, { requestedThreadId: threadId, bootstrapDetail: recoveredDetail });
  await expect(notice).toBeHidden();
  await expect(tasksPage).toContainText("Conversation after stream reconnect.");
  expect(detailReads).toBe(0);
});

test("replaces terminal Task streams and reconciles list and detail", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const registryKey = "__taskRecoveryEventSources";
  await page.addInitScript(() => {
    window.__taskRecoveryServerAvailable = true;
    window.__taskRecoveryEventSources = [];
    window.__taskRecoveryPhysicalSources = [];
    window.EventSource = class MockEventSource {
      constructor(url) {
        this.url = url;
        this.listeners = new Map();
        this.readyState = 0;
        this.closed = false;
        this.customRegistry = window.__taskRecoveryEventSources;
        window.__taskRecoveryPhysicalSources.push(this);
        window.__caffoldRegisterTaskSseSource?.(this);
        queueMicrotask(() => {
          if (window.__taskRecoveryServerAvailable && !this.closed) {
            this.emitOpen();
          }
        });
      }

      addEventListener(type, listener) {
        const listeners = this.listeners.get(type) ?? [];
        listeners.push(listener);
        this.listeners.set(type, listeners);
      }

      emit(type, payload) {
        for (const listener of this.listeners.get(type) ?? []) {
          listener({ data: JSON.stringify(payload) });
        }
      }

      emitOpen() {
        this.readyState = 1;
        for (const listener of this.listeners.get("open") ?? []) {
          listener({});
        }
      }

      emitTerminalError() {
        this.readyState = 2;
        window.__caffoldTaskSse?.forget(this);
        for (const listener of this.listeners.get("error") ?? []) {
          listener({});
        }
      }

      close() {
        this.closed = true;
        this.readyState = 2;
        window.__caffoldTaskSse?.forget(this);
        for (const source of this.virtuals?.values() ?? []) {
          source.close();
        }
      }
    };
  });
  await mockAgentModels(page);

  const threadId = "thread_terminal_stream_recovery";
  const now = 1_767_190_450_000;
  const initialTask = {
    id: threadId,
    threadId,
    ...canonicalTaskState("active", {
      turnId: "turn_before_terminal_disconnect",
      startedAtMs: now,
      latestTurnStatus: "inProgress",
    }),
    title: "Terminal stream recovery",
    preview: "Running before disconnect",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    worktree: null,
    createdMs: now,
    updatedMs: now,
    recencyMs: now,
    lastEventSummary: "Running before disconnect",
    unseen: false,
  };
  const recoveredTask = {
    ...initialTask,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    preview: "Recovered canonical task",
    updatedMs: now + 2,
    recencyMs: now + 2,
    lastEventSummary: "Recovered canonical task",
  };
  const archivedTask = {
    ...recoveredTask,
    id: "thread_archived_terminal_recovery",
    threadId: "thread_archived_terminal_recovery",
    title: "Archived terminal recovery",
    conversationAvailable: true,
  };
  const detail = (task, text, revision) => ({
    threadId,
    syncState: "ready",
    revision,
    eventRevision: revision,
    task,
    events: [
      {
        id: `event_${revision}`,
        threadId,
        type: "assistant_message",
        summary: "Assistant response",
        payload: { turnId: `turn_${revision}`, text },
        position: { anchorMs: now + revision, index: 0 },
      },
    ],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  });
  let canonicalTask = initialTask;
  let canonicalDetail = detail(initialTask, "Running before terminal disconnect.", 8);
  let listReads = 0;
  let detailReads = 0;

  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ tasks: [archivedTask], nextCursor: null }),
    }),
  );
  await page.route(/\/api\/tasks(?:\?|$)/, (route) => {
    listReads += 1;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection([canonicalTask])),
    });
  });
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), async (route) => {
    detailReads += 1;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(canonicalDetail),
    });
  });

  await page.goto(`/tasks/${threadId}?cwd=src`);
  await emitTaskDetailBootstrap(page, canonicalDetail);
  const navigator = page.locator("caffold-task-navigator");
  const tasksPage = page.locator("caffold-tasks-page");
  const taskRow = navigator.locator(`.task-row[data-thread-id="${threadId}"]`);
  const restoreButton = navigator.locator(
    '[data-task-action="restore-archived-task"]',
  );
  await expect(taskRow).toHaveAttribute("data-task-status", "running");
  await expect(tasksPage).toContainText("Running before terminal disconnect.");
  await expect(restoreButton).toBeEnabled();
  await expect
    .poll(() => activeLiveUpdateChannels(page, { registryKey }))
    .toEqual(["task-detail", "task-list", "watch"]);

  await page.evaluate(() => {
    window.__taskRecoveryServerAvailable = false;
    for (const source of window.__taskRecoveryPhysicalSources) {
      source.emitTerminalError();
    }
  });

  await expect(taskRow).toHaveAttribute("data-task-status", "running");
  await expect(restoreButton).toBeDisabled();
  await expect(
    page.locator('.app-foreground-recovery[data-recovery-state="reconnecting"]'),
  ).toBeVisible();
  await expect(page.locator(".app-foreground-recovery-spinner")).toHaveCSS("animation-name", "caffold-busy-spin");
  await expect
    .poll(() => page.evaluate(() => window.__taskRecoveryPhysicalSources.length))
    .toBe(2);

  canonicalTask = recoveredTask;
  canonicalDetail = detail(recoveredTask, "Recovered canonical baseline.", 1);
  await page.evaluate(() => {
    window.__taskRecoveryServerAvailable = true;
    for (const source of window.__taskRecoveryPhysicalSources) {
      if (source.readyState === 0 && !source.closed) {
        source.emitOpen();
      }
    }
    for (const source of window.__taskRecoveryEventSources) {
      if (source.readyState === 0 && !source.closed) {
        source.emitOpen();
      }
    }
  });

  await expect.poll(() => listReads).toBeGreaterThan(1);
  expect(detailReads).toBe(0);
  const replacementDetail = detail(
    recoveredTask,
    "Recovered without a page reload.",
    2,
  );
  await page.evaluate(({ threadId, detail }) => {
    const source = window.__taskRecoveryEventSources.findLast(
      (candidate) =>
        candidate.url.includes(`/api/tasks/${threadId}/stream`) &&
        !candidate.closed,
    );
    source.emit("task-sync", {
      threadId,
      revision: detail.revision,
      reason: "stream-bootstrap",
      detail,
    });
  }, { threadId, detail: replacementDetail });
  await expect(taskRow).toHaveAttribute("data-task-status", "idle");
  await expect(tasksPage).toContainText("Recovered without a page reload.");
  await expect(tasksPage).not.toContainText("Recovered canonical baseline.");
  await expect(page.locator(".app-foreground-recovery")).toBeHidden();
  await expect(restoreButton).toBeEnabled();
  await expect
    .poll(() => activeLiveUpdateChannels(page, { registryKey }))
    .toEqual(["task-detail", "task-list", "watch"]);

  await page.evaluate(
    ({ threadId, staleTask, staleRow }) => {
      const oldListSource = window.__taskRecoveryEventSources.find((source) =>
        source.url.startsWith("/api/tasks/stream"),
      );
      const oldDetailSource = window.__taskRecoveryEventSources.find((source) =>
        source.url.includes(`/api/tasks/${threadId}/stream`),
      );
      oldListSource.emit("task-updated", staleRow);
      oldDetailSource.emit("task-sync", {
        threadId,
        revision: 999,
        reason: "stale-generation",
        detail: {
          threadId,
          syncState: "ready",
          revision: 999,
          eventRevision: 999,
          task: staleTask,
          events: [
            {
              id: "event_stale_generation",
              threadId,
              type: "assistant_message",
              summary: "Assistant response",
              payload: {
                turnId: "turn_stale_generation",
                text: "Stale generation must stay hidden.",
              },
              position: { anchorMs: Date.now(), index: 0 },
            },
          ],
          eventsPage: { nextCursor: null },
          eventsRange: { from: null, to: null },
          pendingApprovals: [],
        },
      });
    },
    { threadId, staleTask: initialTask, staleRow: activeListTask(initialTask) },
  );
  await expect(taskRow).toHaveAttribute("data-task-status", "idle");
  await expect(tasksPage).not.toContainText("Stale generation must stay hidden.");

  await page.getByRole("button", { name: /Task details/ }).click();
  await expect(page.getByRole("button", { name: "Archive task" })).toBeEnabled();
  await navigator.getByRole("button", { name: "Task list actions" }).click();
  await navigator.getByRole("button", { name: "New Task", exact: true }).click();
  const newTaskForm = tasksPage.locator(".task-new-form");
  const prompt = newTaskForm.locator('textarea[name="prompt"]');
  await expect(prompt).toBeEnabled();
  await prompt.fill("Verify recovered task creation controls");
  await expect(newTaskForm.getByRole("button", { name: "Start task" })).toBeEnabled();
});

test("replaces a connection that stopped delivering instead of leaving the Task list reconnecting", { tag: "@server-changes" }, async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  const threadId = "thread_undelivered_connection";
  const registryKey = "__undeliveredSources";
  await installTransportOverlayFixture(page, threadId, registryKey);
  const physicalConnections = () =>
    page.evaluate(() => window.__caffoldMockLiveEventSources.length);
  const listSubscriptions = () =>
    page.evaluate(
      (key) =>
        window[key].filter(({ url }) => url.startsWith("/api/tasks/stream"))
          .length,
      registryKey,
    );
  const listState = () =>
    page.locator("caffold-task-workspace").evaluate(
      (workspace) => workspace.taskNavigator.streamState,
    );
  const notice = page.locator(".app-foreground-recovery");

  await page.goto(`/tasks/${threadId}`);
  await expect
    .poll(() => activeLiveUpdateChannels(page, { registryKey }))
    .toEqual(["task-detail", "task-list", "watch"]);
  await expect.poll(() => foregroundRecoverySettled(page)).toBe(true);
  await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
  const connectionsBefore = await physicalConnections();
  const subscriptionsBefore = await listSubscriptions();

  // The list's channel fails, then the connection stops delivering: the list's
  // next subscription is accepted, but its channel never opens.
  await page.evaluate(() => {
    window.__taskListSource.emitChannelError();
    window.__caffoldTaskSse.stopDelivering();
  });
  await page.clock.runFor(250);
  await expect.poll(listSubscriptions).toBe(subscriptionsBefore + 1);
  await expect(notice).toHaveAttribute("data-recovery-state", "reconnecting");

  await page.clock.runFor(7_900);
  expect(await physicalConnections()).toBe(connectionsBefore);
  expect(await listState()).toBe("reconnecting");

  // Eight seconds after the subscription was accepted, the connection gives way
  // to a fresh one after the first retry delay, which opens every channel again.
  await page.clock.runFor(100);
  await expect
    .poll(() => page.evaluate(() =>
      window.__caffoldMockLiveEventSources.at(-1).readyState))
    .toBe(2);
  await page.clock.runFor(250);
  await expect.poll(physicalConnections).toBe(connectionsBefore + 1);
  await expect.poll(listState).toBe("ready");
  await expect(notice).toBeHidden();
});

test("gives up on a Task list reading that never answers and reads again", { tag: "@server-changes" }, async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  const threadId = "thread_unanswered_list_read";
  const registryKey = "__unansweredListSources";
  await installTransportOverlayFixture(page, threadId, registryKey);
  let holdListReads = false;
  const heldListReads = [];
  await page.route(/\/api\/tasks(?:\?|$)/, (route) => {
    if (holdListReads) {
      heldListReads.push(route);
      return undefined;
    }
    return route.fallback();
  });
  const listState = () =>
    page.locator("caffold-task-workspace").evaluate(
      (workspace) => workspace.taskNavigator.streamState,
    );
  const notice = page.locator(".app-foreground-recovery");

  await page.goto(`/tasks/${threadId}`);
  await expect
    .poll(() => activeLiveUpdateChannels(page, { registryKey }))
    .toEqual(["task-detail", "task-list", "watch"]);
  await expect.poll(() => foregroundRecoverySettled(page)).toBe(true);
  await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));

  holdListReads = true;
  await page.evaluate(() => window.__taskListSource.emitChannelError());
  await page.clock.runFor(250);
  await expect.poll(() => heldListReads.length).toBe(1);
  holdListReads = false;
  await expect(notice).toHaveAttribute("data-recovery-state", "reconnecting");

  // The held reading gives up after thirty seconds, and the list reads again.
  await advanceClockUntil(page, async () => (await listState()) === "ready", {
    budgetMs: 32_000,
    stepMs: 250,
  });
  await expect(notice).toBeHidden();
});

test("backs off instead of waiting or pausing offline when a return's Task-store check never answers", { tag: "@server-changes" }, async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await page.addInitScript(() => {
    window.__caffoldVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => window.__caffoldVisibilityState,
    });
  });
  const threadId = "thread_unanswered_store_check";
  const registryKey = "__unansweredStoreSources";
  await installTransportOverlayFixture(page, threadId, registryKey);
  let holdStoreReads = false;
  const heldStoreReads = [];
  await page.route(/\/api\/task-store\/status(?:\?|$)/, (route) => {
    if (holdStoreReads) {
      heldStoreReads.push(route);
      return undefined;
    }
    return route.fulfill({ json: mockTaskStoreStatus() });
  });
  const notice = page.locator(".app-foreground-recovery");

  await page.goto(`/tasks/${threadId}`);
  await expect
    .poll(() => activeLiveUpdateChannels(page, { registryKey }))
    .toEqual(["task-detail", "task-list", "watch"]);
  await expect.poll(() => foregroundRecoverySettled(page)).toBe(true);
  await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));

  await page.evaluate(() => {
    window.__caffoldVisibilityState = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
  });
  holdStoreReads = true;
  await page.evaluate(() => {
    window.__caffoldVisibilityState = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(() => heldStoreReads.length).toBe(1);

  // Running out of time is no proof that the network is gone, so the return
  // backs off and checks again rather than pausing offline. The checks stay
  // unanswered until the notice is seen: answered at once, the second one
  // could end the notice before the test looks.
  await advanceClockUntil(
    page,
    async () => (await notice.getAttribute("data-recovery-state")) === "reconnecting",
    { budgetMs: 30_500, stepMs: 250 },
  );
  holdStoreReads = false;
  for (const read of heldStoreReads.slice(1)) {
    await read.fulfill({ json: mockTaskStoreStatus() });
  }
  await advanceClockUntil(page, () => foregroundRecoverySettled(page), {
    budgetMs: 2_000,
    stepMs: 250,
  });
  await expect(notice).toBeHidden();
});

test("a return subscribes the Task list and Detail once each", { tag: "@server-changes" }, async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.__caffoldVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => window.__caffoldVisibilityState,
    });
  });
  const threadId = "thread_single_return_subscription";
  const registryKey = "__singleReturnSources";
  await installTransportOverlayFixture(page, threadId, registryKey);
  let holdStoreReads = false;
  const heldStoreReads = [];
  await page.route(/\/api\/task-store\/status(?:\?|$)/, (route) => {
    if (holdStoreReads) {
      heldStoreReads.push(route);
      return undefined;
    }
    return route.fulfill({ json: mockTaskStoreStatus() });
  });
  const subscriptions = (channel) =>
    page.evaluate(({ key, name }) =>
      window[key].filter((source) => source.channel === name).length,
    { key: registryKey, name: channel });

  await page.goto(`/tasks/${threadId}`);
  await expect
    .poll(() => activeLiveUpdateChannels(page, { registryKey }))
    .toEqual(["task-detail", "task-list", "watch"]);
  await expect.poll(() => foregroundRecoverySettled(page)).toBe(true);
  const before = {
    list: await subscriptions("task-list"),
    detail: await subscriptions("task-detail"),
  };

  await page.evaluate(() => {
    window.__caffoldVisibilityState = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
  });
  holdStoreReads = true;
  await page.evaluate(() => {
    window.__caffoldVisibilityState = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
  });
  // The live connection reopens and publishes while recovery still checks
  // the store.
  await expect.poll(() => heldStoreReads.length).toBe(1);
  await expect
    .poll(() => page.evaluate(() =>
      Boolean(window.__caffoldMockLiveEventSources.at(-1).subscriptions)))
    .toBe(true);
  holdStoreReads = false;
  await heldStoreReads[0].fulfill({ json: mockTaskStoreStatus() });

  await expect
    .poll(() => activeLiveUpdateChannels(page, { registryKey }))
    .toEqual(["task-detail", "task-list", "watch"]);
  await expect.poll(() => foregroundRecoverySettled(page)).toBe(true);
  expect(await subscriptions("task-list")).toBe(before.list + 1);
  expect(await subscriptions("task-detail")).toBe(before.detail + 1);
  await expect(page.locator("caffold-tasks-page")).toContainText(
    "Conversation stays fixed while transport notices change.",
  );
});

test("switching Tasks during a foreground store check still recovers the Task list", { tag: "@server-changes" }, async ({
  page,
}) => {
  const tasks = ["a", "b", "c"].map((name) => ({
    ...transportOverlayTask(`thread_return_${name}`),
    title: `Task ${name.toUpperCase()}`,
  }));
  const [a, b, c] = tasks;
  const details = new Map([a, b].map((task) => [
    task.threadId,
    { ...taskDetailFixture(), threadId: task.threadId, task },
  ]));
  await installEventSourceMock(page, {
    autoOpen: true,
    bootstrapFunctionKey: "__returnWhileSwitchingBootstrap",
  });
  const bootstraps = [];
  await page.exposeFunction("__returnWhileSwitchingBootstrap", (id) => {
    bootstraps.push(id);
    return details.get(id);
  });
  await mockAgentModels(page);
  for (const [id, detail] of details) {
    await page.route(`**/api/tasks/${id}`, (route) => route.fulfill({ json: detail }));
  }
  let listReads = 0;
  await page.route("**/api/tasks", (route) => {
    listReads += 1;
    return route.fulfill({ json: activeTaskProjection(tasks) });
  });
  const listSubscriptions = () => page.evaluate(() =>
    window.__caffoldMockEventSources.filter((source) => source.channel === "task-list").length,
  );
  const row = (task) => page.locator(
    `caffold-active-task-list .task-row[data-thread-id="${task.threadId}"]`,
  );
  const heading = page.locator("caffold-task-detail-summary .task-detail-heading > h2");
  await page.goto(`/tasks/${a.threadId}`);
  await expect(heading).toHaveText(a.title);
  await expect.poll(listSubscriptions).toBe(1);
  await expect.poll(() => foregroundRecoverySettled(page)).toBe(true);
  const before = { reads: listReads, subscriptions: await listSubscriptions() };

  const storeCheck = Promise.withResolvers();
  await page.route("**/api/task-store/status", (route) => storeCheck.resolve(route), { times: 1 });
  const setVisibility = (state) => page.evaluate((value) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => value });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);
  await setVisibility("hidden");
  await setVisibility("visible");
  const held = await storeCheck.promise;
  await row(b).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${b.threadId}(?:\\?|$)`));
  await held.fulfill({ json: mockTaskStoreStatus() });
  await expect(heading).toHaveText(b.title);
  await expect.poll(() => foregroundRecoverySettled(page)).toBe(true);
  await expect.poll(async () => ({
    reads: listReads - before.reads,
    subscriptions: await listSubscriptions() - before.subscriptions,
  })).toEqual({ reads: 1, subscriptions: 1 });

  await expect(row(c)).toHaveAttribute("data-task-status", "idle");
  await page.evaluate(
    (running) => window.__taskListSource.emit("task-updated", running),
    activeListTask({ ...c, ...canonicalTaskState("active") }),
  );
  await expect(row(c)).toHaveAttribute("data-task-status", "running");
  await expect(heading).toHaveText(b.title);
  expect(bootstraps).toEqual([a.threadId, b.threadId]);
});

test("a return outside Tasks resumes the Task list for when Tasks shows again", { tag: "@server-changes" }, async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.__caffoldVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => window.__caffoldVisibilityState,
    });
  });
  const threadId = "thread_return_outside_tasks";
  const registryKey = "__returnOutsideTasksSources";
  await installTransportOverlayFixture(page, threadId, registryKey);

  await page.goto(`/tasks/${threadId}`);
  await expect
    .poll(() => activeLiveUpdateChannels(page, { registryKey }))
    .toEqual(["task-detail", "task-list", "watch"]);
  await expect.poll(() => foregroundRecoverySettled(page)).toBe(true);
  await followLink(page, "/notes");
  await expect(page).toHaveURL(/\/notes$/);

  await page.evaluate(() => {
    window.__caffoldVisibilityState = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.evaluate(() => {
    window.__caffoldVisibilityState = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(() => foregroundRecoverySettled(page)).toBe(true);
  await expect
    .poll(() => activeLiveUpdateChannels(page, { registryKey }))
    .toContain("task-list");

  await followLink(page, `/tasks/${threadId}`);
  const row = page.locator(
    `caffold-task-navigator .task-row[data-thread-id="${threadId}"]`,
  );
  await expect(row).toBeVisible();
  await page.evaluate(({ key, renamed }) => {
    const listSource = [...window[key]]
      .reverse()
      .find((source) => source.channel === "task-list" && source.readyState !== 2);
    listSource.emit("task-list-snapshot", { tasks: [renamed] });
  }, {
    key: registryKey,
    renamed: activeListTask({
      ...transportOverlayTask(threadId),
      title: "Renamed while outside Tasks",
    }),
  });
  await expect(row.locator(".task-row-title")).toHaveText(
    "Renamed while outside Tasks",
  );
});

// A link the app follows in place, as a person clicking one would.
function followLink(page, href) {
  return page.evaluate((target) => {
    const anchor = document.createElement("a");
    anchor.href = target;
    anchor.textContent = target;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
  }, href);
}

test("shows one viewport recovery notice without moving Task surfaces", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  const threadId = "thread_transport_overlay_geometry";
  await installTransportOverlayFixture(
    page,
    threadId,
    "__taskOverlayEventSources",
  );
  const notice = page.locator("caffold-app-shell > .app-foreground-recovery");
  const noticeState = () => notice.getAttribute("data-recovery-state");
  // A physical error the browser keeps retrying leaves every Task stream
  // reconnecting. While connections are refused, its replacements run out of
  // retries and leave the streams unavailable until Retry.
  const loseConnection = (sourceKey) =>
    page.evaluate((key) => {
      window.__caffoldTaskSse.refuseConnections();
      window[key].emitError();
    }, sourceKey);
  const runUntilUnavailable = () =>
    advanceClockUntil(page, async () => (await noticeState()) === "unavailable", {
      budgetMs: 15_000,
      stepMs: 250,
    });
  const retryConnection = async () => {
    await page.evaluate(() => window.__caffoldTaskSse.refuseConnections(false));
    await notice.getByRole("button", { name: "Retry" }).click();
  };

  await page.goto("/tasks");
  const navigator = page.locator("caffold-task-navigator");
  const primaryHeader = navigator.locator(":scope > .task-list-primary-header");
  const scroller = navigator.locator(":scope > .task-list-scroll");
  const taskRow = navigator.locator(`.task-row[data-thread-id="${threadId}"]`);
  const initialHeader = await elementGeometry(primaryHeader);
  const initialTaskRow = await elementGeometry(taskRow);
  await expect(notice).toHaveCount(1);
  await expect.poll(() => foregroundRecoverySettled(page)).toBe(true);
  await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));

  await loseConnection("__taskListSource");
  await expect(notice).toBeVisible();
  await expect(notice).toHaveAttribute("data-recovery-state", "reconnecting");
  await expect(notice).toHaveCSS("position", "fixed");
  expect(await elementGeometry(taskRow)).toEqual(initialTaskRow);

  await runUntilUnavailable();
  await expect(notice).toHaveCSS("position", "fixed");
  const listRetry = notice.getByRole("button", { name: "Retry" });
  await expect(listRetry).toBeVisible();
  await listRetry.focus();
  await expect(listRetry).toBeFocused();
  const initialNotice = await elementGeometry(notice);
  await scroller.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect
    .poll(() => scroller.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  expect(await elementGeometry(primaryHeader)).toEqual(initialHeader);
  expect(await elementGeometry(notice)).toEqual(initialNotice);
  await captureReviewScreenshot(
    page,
    testInfo,
    "tasks-global-list-transport-unavailable",
  );
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
  });
  expect(await elementGeometry(taskRow)).toEqual(initialTaskRow);

  await retryConnection();
  await expect(notice).toBeHidden();
  expect(await elementGeometry(taskRow)).toEqual(initialTaskRow);

  await page.clock.resume();
  await page.goto(`/tasks/${threadId}`);
  const tasksPage = page.locator("caffold-tasks-page");
  const conversation = tasksPage.locator("caffold-task-conversation");
  const composer = tasksPage.locator(
    'caffold-task-composer[data-composer-mode="follow-up"]',
  );
  const initialConversation = await elementGeometry(conversation);
  const initialComposer = await elementGeometry(composer);
  await expect.poll(() => foregroundRecoverySettled(page)).toBe(true);
  await page.clock.pauseAt(new Date("2026-01-01T00:05:00Z"));

  await loseConnection("__taskDetailSource");
  await expect(notice).toBeVisible();
  await expect(notice).toHaveAttribute("data-recovery-state", "reconnecting");
  await expect(notice).toHaveCSS("position", "fixed");
  expect(await elementGeometry(conversation)).toEqual(initialConversation);
  expect(await elementGeometry(composer)).toEqual(initialComposer);

  await runUntilUnavailable();
  await expect(notice).toHaveCSS("position", "fixed");
  const detailRetry = notice.getByRole("button", { name: "Retry" });
  await expect(detailRetry).toBeVisible();
  await detailRetry.focus();
  await expect(detailRetry).toBeFocused();
  await captureReviewScreenshot(
    page,
    testInfo,
    "tasks-global-detail-transport-unavailable",
  );
  expect(await elementGeometry(conversation)).toEqual(initialConversation);
  expect(await elementGeometry(composer)).toEqual(initialComposer);

  await retryConnection();
  await expect(notice).toBeHidden();
  expect(await elementGeometry(conversation)).toEqual(initialConversation);
  expect(await elementGeometry(composer)).toEqual(initialComposer);
});

test("routes the single viewport Retry through app-shell foreground recovery", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  const threadId = "thread_parent_owned_transport_retry";
  const registryKey = "__taskRetryEventSources";
  await installTransportOverlayFixture(page, threadId, registryKey);
  let storeReads = 0;
  await page.route(/\/api\/task-store\/status(?:\?|$)/, (route) => {
    storeReads += 1;
    return route.fulfill({ json: mockTaskStoreStatus() });
  });
  // While set, Task list reads fail, so only the list stream spends its retries.
  let listReadsFail = false;
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    listReadsFail
      ? route.fulfill({
          status: 500,
          json: { error: { message: "Task list unavailable." } },
        })
      : route.fallback(),
  );
  await page.goto(`/tasks/${threadId}`);

  await expect
    .poll(() => activeLiveUpdateChannels(page, { registryKey }))
    .toEqual(["task-detail", "task-list", "watch"]);
  await expect.poll(() => foregroundRecoverySettled(page)).toBe(true);

  const sourceCounts = () =>
    page.evaluate(
      ({ key, threadId: selectedThreadId }) => ({
        list: window[key].filter((source) =>
          source.url.startsWith("/api/tasks/stream"),
        ).length,
        detail: window[key].filter((source) =>
          source.url.includes(`/api/tasks/${selectedThreadId}/stream`),
        ).length,
      }),
      { key: registryKey, threadId },
    );
  const streamStates = () =>
    page.locator("caffold-task-workspace").evaluate((workspace) => {
      return {
        list: workspace.taskNavigator.streamState,
        detail: workspace.tasksPage.taskDetail().streamState,
      };
    });
  const waitForReady = () =>
    expect.poll(streamStates).toEqual({ list: "ready", detail: "ready" });
  const globalNotice = page.locator(
    '.app-foreground-recovery[data-recovery-state="unavailable"]',
  );

  await page.clock.pauseAt(new Date("2026-01-01T00:01:00Z"));
  listReadsFail = true;
  await page.evaluate(() => window.__taskListSource.emitChannelError());
  await advanceClockUntil(
    page,
    async () => (await streamStates()).list === "unavailable",
    { budgetMs: 15_000, stepMs: 250 },
  );
  expect(await streamStates()).toEqual({ list: "unavailable", detail: "ready" });
  await expect(globalNotice).toBeVisible();

  const before = await sourceCounts();
  const storeBefore = storeReads;
  listReadsFail = false;
  await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(1);
  await globalNotice.getByRole("button", { name: "Retry" }).click();
  await expect.poll(sourceCounts).toEqual({
    list: before.list + 1,
    detail: before.detail + 1,
  });
  await expect.poll(() => storeReads).toBe(storeBefore + 1);
  await waitForReady();
  await expect(globalNotice).toBeHidden();
});

test("reattaches Tasks component lifecycles without rebuilding stable children", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  await installEventSourceMock(page, { autoOpen: true });
  await mockAgentModels(page);
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection()),
    }),
  );

  await page.goto("/tasks");
  const taskWorkspace = page.locator("caffold-task-workspace");
  const tasksPage = page.locator("caffold-tasks-page");
  await expect(taskWorkspace.locator("caffold-task-navigator")).toBeVisible();
  await expect(
    tasksPage.locator("caffold-task-new caffold-task-directory-field"),
  ).toHaveAttribute("data-node", "closed");

  // A picker whose lists have settled has nothing to ask for when it returns.
  await expect
    .poll(() =>
      tasksPage
        .locator("caffold-task-new caffold-task-turn-options")
        .evaluate((element) => element.readyForSubmission()),
    )
    .toBe(true);

  const lifecycle = await taskWorkspace.evaluate((workspace) => {
    // The workspace and the Tasks page each draw in their own root.
    const element = workspace.shadowRoot.querySelector("caffold-tasks-page");
    const parent = element.parentNode;
    const nextSibling = element.nextSibling;
    const navigator = workspace.shadowRoot.querySelector("caffold-task-navigator");
    const taskNew = element.shadowRoot.querySelector("caffold-task-new");
    const taskDetail = () =>
      element.shadowRoot
        .querySelector("caffold-detail-layout")
        .shadowRoot.querySelector("caffold-task-detail");
    const detail = taskDetail();
    // New Task draws Task creation, which draws the Composer, each in its root.
    const composer = taskNew.shadowRoot
      .querySelector("caffold-task-create")
      .shadowRoot.querySelector("caffold-task-composer");
    const turnOptions = composer.shadowRoot.querySelector("caffold-task-turn-options");
    turnOptions.agentLists.find((list) => list.provider === "codex").requestId = 1;
    turnOptions.permissionRequest = { key: "still-on-its-way" };
    turnOptions.modelLoadingFeedback.visible = true;
    turnOptions.permissionLoadingFeedback.visible = true;

    element.remove();
    const detached = !element.isConnected;
    const turnOptionRequestsReleased =
      turnOptions.agentLists.every((list) => list.requestId === 0) &&
      turnOptions.permissionRequest === null &&
      !turnOptions.modelLoadingFeedback.visible &&
      turnOptions.modelLoadingFeedback.timer === null &&
      !turnOptions.permissionLoadingFeedback.visible &&
      turnOptions.permissionLoadingFeedback.timer === null;
    parent.insertBefore(element, nextSibling);
    const attached = element.isConnected;
    window.dispatchEvent(new CustomEvent("caffold:icons-ready"));

    return {
      attached,
      detached,
      sameNavigator: navigator === workspace.shadowRoot.querySelector("caffold-task-navigator"),
      navigatorStillConnected: element.taskNavigator() === navigator,
      sameTaskNew: taskNew === element.shadowRoot.querySelector("caffold-task-new"),
      sameDetail: detail !== null && detail === taskDetail(),
      turnOptionRequestsReleased,
      settledTurnOptionsNotAskedAgain:
        turnOptions.permissionRequest === null &&
        turnOptions.readyForSubmission(),
    };
  });

  expect(lifecycle).toEqual({
    attached: true,
    detached: true,
    sameNavigator: true,
    navigatorStillConnected: true,
    sameTaskNew: true,
    sameDetail: true,
    turnOptionRequestsReleased: true,
    settledTurnOptionsNotAskedAgain: true,
  });
});
test("keeps task list and detail revisions independent", { tag: "@server-changes" }, async ({ page }, testInfo) => {
  await installEventSourceMock(page, {
    registryKey: "__taskEventSources",
  });
  await mockAgentModels(page);

  const threadId = "thread_independent_stream_revisions";
  const now = 1_767_190_500_000;
  const task = {
    id: threadId,
    threadId,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Independent task stream revisions",
    preview: "Initial answer",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    createdMs: now,
    updatedMs: now,
    recencyMs: now,
    lastEventSummary: "Initial answer",
  };
  const initialEvents = [
    {
      id: "event_normalized_user_prompt",
      threadId,
      type: "user_message",
      summary: "User prompt",
      payload: {
        turnId: "turn_initial",
        prompt: "Initial prompt",
        text: "Only this request should be visible.",
      },
      position: { anchorMs: now, index: 0 },
    },
    {
      id: "event_initial_answer",
      threadId,
      type: "assistant_message",
      summary: "Assistant response",
      payload: { turnId: "turn_initial", text: "Initial answer" },
      position: { anchorMs: now + 1, index: 0 },
    },
  ];
  const detail = (revision, events = initialEvents) => ({
    revision,
    eventRevision: revision,
    task,
    events,
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  });
  const submittedPrompts = [];

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection([task])),
    }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify(detail(1)) }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}/prompts(?:\\?|$)`), async (route) => {
    submittedPrompts.push(route.request().postDataJSON().prompt);
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        threadId,
        turnId: "turn_follow_up",
        userMessageId: "message_follow_up",
        steered: false,
      }),
    });
  });

  await page.goto(`/tasks/${threadId}?cwd=src`);
  await emitTaskDetailBootstrap(page, detail(1));
  const tasksPage = page.locator("caffold-tasks-page");
  await expect(tasksPage).toContainText("Only this request should be visible.");

  await expect
    .poll(() => page.evaluate(() => window.__taskEventSources.length))
    .toBeGreaterThanOrEqual(2);
  await page.evaluate(({ threadId, task }) => {
    const listSource = window.__taskEventSources.find(
      (source) => source.url.startsWith("/api/tasks/stream"),
    );
    listSource.emit("task-sync", { threadId, revision: 100, task });
  }, {
    threadId,
    task: activeListTask({ ...task, updatedMs: task.updatedMs + 100 }),
  });

  const externalEvent = {
    id: "event_external_detail_update",
    threadId,
    type: "assistant_message",
    summary: "Assistant response",
    payload: { turnId: "turn_external", text: "Detail stream update is visible." },
    position: { anchorMs: now + 2, index: 0 },
  };
  await page.evaluate(({ threadId, detail }) => {
    const detailSource = window.__taskEventSources.find((source) =>
      source.url.includes(`/api/tasks/${threadId}/stream`),
    );
    detailSource.emit("task-sync", {
      threadId,
      revision: detail.revision,
      detail,
      reason: "external-update",
    });
  }, { threadId, detail: detail(2, [...initialEvents, externalEvent]) });
  await expect(tasksPage).toContainText("Detail stream update is visible.");

  const runningTask = {
    ...task,
    ...canonicalTaskState("active", { latestTurnStatus: "inProgress" }),
    lastEventSummary: "Running command",
  };
  await page.evaluate(({ threadId, detail }) => {
    const detailSource = window.__taskEventSources.find((source) =>
      source.url.includes(`/api/tasks/${threadId}/stream`),
    );
    detailSource.emit("task-sync", {
      threadId,
      revision: detail.revision,
      detail,
      reason: "canonical-status-sync",
    });
  }, {
    threadId,
    detail: {
      ...detail(3, [...initialEvents, externalEvent]),
      task: runningTask,
    },
  });
  await expect(
    tasksPage.locator('.task-detail-summary .task-status-chip[data-status="running"]'),
  ).toBeVisible();

  const historyEvent = {
    id: "event_history_after_status",
    threadId,
    type: "assistant_message",
    summary: "Assistant progress",
    payload: { turnId: "turn_external", text: "History synchronized after status." },
    position: { anchorMs: now + 3, index: 0 },
  };
  await page.evaluate(({ threadId, detail }) => {
    const detailSource = window.__taskEventSources.find((source) =>
      source.url.includes(`/api/tasks/${threadId}/stream`),
    );
    detailSource.emit("task-sync", {
      threadId,
      revision: detail.revision,
      detail,
      reason: "canonical-sync",
    });
  }, {
    threadId,
    detail: {
      ...detail(4, [...initialEvents, externalEvent, historyEvent]),
      task: runningTask,
    },
  });
  await expect(tasksPage).toContainText("History synchronized after status.");
  await expect(
    tasksPage.locator('.task-detail-summary .task-status-chip[data-status="running"]'),
  ).toBeVisible();

  await page.evaluate(({ threadId, detail }) => {
    const detailSource = window.__taskEventSources.find((source) =>
      source.url.includes(`/api/tasks/${threadId}/stream`),
    );
    detailSource.emit("task-sync", {
      threadId,
      revision: detail.revision,
      detail,
      reason: "canonical-status-sync",
    });
  }, {
    threadId,
    detail: detail(5, [...initialEvents, externalEvent, historyEvent]),
  });
  await expect(
    tasksPage.locator('.task-detail-summary .task-status-chip[data-status="running"]'),
  ).toHaveCount(0);

  const form = tasksPage.locator(".task-follow-up-form");
  await form.locator('textarea[name="prompt"]').fill("Follow-up after list update");
  await form.getByRole("button", { name: "Send prompt" }).click();
  await expect.poll(() => submittedPrompts).toEqual(["Follow-up after list update"]);
});
test("isolates task detail responses and conversation scroll by thread", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  await installEventSourceMock(page, {
    registryKey: "__isolatedTaskDetailSources",
    autoOpen: true,
  });
  await mockAgentModels(page);

  const now = 1_767_191_000_000;
  const makeTask = (threadId, title, offset) => ({
    id: threadId,
    threadId,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title,
    preview: `${title} preview`,
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    createdMs: now,
    updatedMs: now + offset,
    recencyMs: now + offset,
    lastEventSummary: `${title} preview`,
    worktree: {
      rootPath: `${threadId}-worktree`,
      branch: `${threadId}-branch`,
      headSha: "0123456789abcdef",
      relativeCwd: "",
      linked: false,
    },
  });
  const taskA = makeTask("thread_scroll_a", "Thread A", 1);
  const taskB = makeTask("thread_scroll_b", "Thread B", 2);
  const tasks = [taskB, taskA];
  const detailFor = (task) => ({
    revision: 1,
    eventRevision: 1,
    task,
    model: "gpt-5.6-sol",
    reasoningEffort: task.threadId === taskA.threadId ? "xhigh" : "low",
    permissionMode:
      task.threadId === taskA.threadId
        ? "askForApproval"
        : "approveForMe",
    events: Array.from({ length: 20 }, (_, index) => ({
      id: `${task.threadId}_event_${index}`,
      threadId: task.threadId,
      type: "assistant_message",
      summary: "Assistant response",
      payload: {
        turnId: `${task.threadId}_turn_${index}`,
        text: `${task.title} response ${index + 1}.\n\n${"Thread-specific scroll content. ".repeat(16)}`,
      },
      position: { anchorMs: now + index, index: 0 },
    })),
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  });
  let releaseThreadAGitStatus;
  const threadAGitStatusGate = new Promise((resolve) => {
    releaseThreadAGitStatus = resolve;
  });

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection(tasks)),
    }),
  );
  await page.route(/\/api\/tasks\/thread_scroll_[ab](?:\?|$)/, async (route) => {
    const threadId = new URL(route.request().url()).pathname.split("/").at(-1);
    const task = threadId === taskA.threadId ? taskA : taskB;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(detailFor(task)),
    });
  });
  await page.route(/\/api\/git\/status(?:\?|$)/, async (route) => {
    const rootPath = new URL(route.request().url()).searchParams.get("path");
    if (rootPath === taskA.worktree.rootPath) {
      await threadAGitStatusGate;
    }
    const task = rootPath === taskA.worktree.rootPath ? taskA : taskB;
    const marker = task.threadId === taskA.threadId ? "thread-a.rs" : "thread-b.rs";
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        repository: {
          rootPath: task.worktree.rootPath,
          branch: task.worktree.branch,
          dirty: true,
        },
        additions: 1,
        deletions: 0,
        files: [
          {
            path: marker,
            repoRelativePath: marker,
            status: "M",
            category: "unstaged",
            staged: false,
            unstaged: true,
            untracked: false,
          },
        ],
      }),
    });
  });

  await page.goto(`/tasks/${taskB.threadId}?cwd=src`);
  await emitTaskDetailBootstrap(page, detailFor(taskB));
  const tasksPage = page.locator("caffold-tasks-page");
  const taskNavigator = page.locator("caffold-task-navigator");
  const scroller = tasksPage.locator(".task-conversation-scroll");
  await expect(tasksPage).toContainText("Thread B response 20.");
  await expect
    .poll(() => scroller.evaluate((element) => element.scrollHeight > element.clientHeight))
    .toBe(true);
  const followUp = tasksPage.locator(".task-follow-up-form");
  const followUpPrompt = followUp.getByRole("textbox", {
    name: "Follow-up prompt",
  });
  await expect(
    followUp.getByRole("button", { name: /Choose model/ }),
  ).toContainText("low");
  await expect(
    followUp.getByRole("button", { name: "Choose approval mode" }),
  ).toContainText("Auto review");
  await followUpPrompt.fill("Draft for thread B");
  await scroller.evaluate((element) => {
    element.scrollTop = -140;
    element.dispatchEvent(new Event("scroll"));
  });

  await taskNavigator.locator(`.task-row[data-thread-id="${taskA.threadId}"]`).click();
  await expect
    .poll(() =>
      page.evaluate((threadId) =>
        window.__isolatedTaskDetailSources.some((source) =>
          source.url.includes(`/api/tasks/${threadId}/stream`),
        ), taskA.threadId),
    )
    .toBe(true);
  await taskNavigator.locator(`.task-row[data-thread-id="${taskB.threadId}"]`).click();
  await emitTaskDetailBootstrap(page, detailFor(taskB));
  await page.evaluate(({ threadId, detail }) => {
    const source = window.__isolatedTaskDetailSources.find((candidate) =>
      candidate.url.includes(`/api/tasks/${threadId}/stream`),
    );
    source.emit("task-sync", {
      threadId,
      revision: detail.revision,
      detail,
      reason: "stream-bootstrap",
    });
  }, { threadId: taskA.threadId, detail: detailFor(taskA) });
  await expect(page).toHaveURL(`/tasks/${taskB.threadId}`);
  await expect(tasksPage).toContainText("Thread B response 20.");
  await expect(tasksPage).not.toContainText("Thread A response 20.");
  await expect
    .poll(() => scroller.evaluate((element) => Math.round(element.scrollTop)))
    .toBe(-140);

  await taskNavigator.locator(`.task-row[data-thread-id="${taskA.threadId}"]`).click();
  await emitTaskDetailBootstrap(page, detailFor(taskA));
  await expect(tasksPage).toContainText("Thread A response 20.");
  await expect(
    tasksPage.locator('caffold-task-markdown[data-render-state="markdown"]'),
  ).toHaveCount(20);
  await expect(followUpPrompt).toHaveValue("");
  await expect(
    followUp.getByRole("button", { name: /Choose model/ }),
  ).toContainText("xhigh");
  await expect(
    followUp.getByRole("button", { name: "Choose approval mode" }),
  ).toContainText("Ask approval");
  await followUpPrompt.fill("Draft for thread A");
  await pasteImage(followUpPrompt, "thread-a.png");
  await expect(followUp.locator(".task-composer-attachment")).toHaveCount(1);
  const taskAAnchor = await scroller.evaluate(async (element) => {
    element.scrollTop = -250;
    element.dispatchEvent(new Event("scroll"));
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const scrollerRect = element.getBoundingClientRect();
    const messages = [...element.querySelectorAll(
      ".task-message[data-event-id], .task-assistant-message[data-event-id]",
    )];
    const index = messages.findIndex(
      (message) => message.getBoundingClientRect().bottom > scrollerRect.top + 1,
    );
    const message = messages[index];
    return {
      eventId: message?.dataset.eventId ?? "",
      offset: Math.round(message.getBoundingClientRect().top - scrollerRect.top),
    };
  });
  expect(taskAAnchor.eventId).not.toBe("");
  await taskNavigator.locator(`.task-row[data-thread-id="${taskB.threadId}"]`).click();
  await emitTaskDetailBootstrap(page, detailFor(taskB));
  await expect(tasksPage).toContainText("Thread B response 20.");
  await expect(followUpPrompt).toHaveValue("Draft for thread B");
  await expect(followUp.locator(".task-composer-attachment")).toHaveCount(0);
  await expect(
    followUp.getByRole("button", { name: /Choose model/ }),
  ).toContainText("low");
  await expect(
    followUp.getByRole("button", { name: "Choose approval mode" }),
  ).toContainText("Auto review");
  await expect
    .poll(() => scroller.evaluate((element) => Math.round(element.scrollTop)))
    .toBe(-140);
  await taskNavigator.locator(`.task-row[data-thread-id="${taskA.threadId}"]`).click();
  await emitTaskDetailBootstrap(page, detailFor(taskA));
  await expect(tasksPage).toContainText("Thread A response 20.");
  await expect(followUpPrompt).toHaveValue("Draft for thread A");
  await expect(followUp.locator(".task-composer-attachment")).toHaveCount(1);
  await expect(
    followUp.getByRole("button", { name: /Choose model/ }),
  ).toContainText("xhigh");
  await expect(
    followUp.getByRole("button", { name: "Choose approval mode" }),
  ).toContainText("Ask approval");
  await expect(
    tasksPage.locator('caffold-task-markdown[data-render-state="markdown"]'),
  ).toHaveCount(20);
  await expect
    .poll(() =>
      scroller.evaluate(
        (element, anchor) => {
          const scrollerRect = element.getBoundingClientRect();
          const message = [...element.querySelectorAll(
            ".task-message[data-event-id], .task-assistant-message[data-event-id]",
          )].find(
            (candidate) => candidate.dataset.eventId === anchor.eventId,
          );
          return message
            ? Math.abs(
                Math.round(message.getBoundingClientRect().top - scrollerRect.top) -
                  anchor.offset,
              ) <= 2
            : false;
        },
        taskAAnchor,
      ),
    )
    .toBe(true);

  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await expect(tasksPage.locator(".task-detail")).toHaveAttribute(
    "data-task-detail-view",
    "review",
  );
  await tasksPage.getByRole("button", { name: "Conversation", exact: true }).click();
  await taskNavigator.locator(`.task-row[data-thread-id="${taskB.threadId}"]`).click();
  await emitTaskDetailBootstrap(page, detailFor(taskB));
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const reviewTree = tasksPage.locator(
    "caffold-task-review caffold-git-diff-changes-tree",
  );
  await expect(
    reviewTree.locator('button[data-file-tree-relative-path="thread-b.rs"]'),
  ).toBeVisible();
  releaseThreadAGitStatus();
  await expect(
    reviewTree.locator('button[data-file-tree-relative-path="thread-a.rs"]'),
  ).toHaveCount(0);
  await expect(
    reviewTree.locator('button[data-file-tree-relative-path="thread-b.rs"]'),
  ).toBeVisible();
});
