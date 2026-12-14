import { expect, test } from "@playwright/test";

import { installBrowserDefaults } from "../support/browser-defaults.js";
import {
  activeLiveUpdateChannels,
  activeTaskProjection,
  canonicalTaskState,
  captureReviewScreenshot,
  emitTaskDetailBootstrap,
  installEventSourceMock,
  isScrolledToBottom,
  mockAgentModels,
} from "../support/task-fixtures.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

function taskRecord(threadId, title, now) {
  return {
    id: threadId,
    threadId,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title,
    preview: title,
    cwd: "src",
    cwdPath: "src",
    relativeCwd: ".",
    worktree: null,
    createdMs: now,
    updatedMs: now + 1,
    recencyMs: now + 1,
    lastEventSummary: title,
    unseen: false,
  };
}

function taskDetail(task, text, revision, nextCursor = null) {
  return {
    threadId: task.threadId,
    syncState: "ready",
    revision,
    eventRevision: revision,
    task,
    events: [assistantEvent(task.threadId, text, revision)],
    eventsPage: { nextCursor },
    pendingApprovals: [],
    eventsRange: { from: null, to: null },
    historyLoading: false,
    permissionMode: "approveForMe",
    model: "gpt-test",
    reasoningEffort: "xhigh",
    speed: "priority",
  };
}

function loadingDetail(threadId, revision) {
  return {
    threadId,
    syncState: "loading",
    revision,
    eventRevision: 0,
    task: null,
    events: [],
    eventsPage: { nextCursor: null },
    pendingApprovals: [],
    eventsRange: null,
    historyLoading: true,
  };
}

function assistantEvent(threadId, text, revision) {
  return {
    id: `event_${revision}`,
    threadId,
    type: "assistant_message",
    summary: "Assistant response",
    payload: { turnId: `turn_${revision}`, text },
    position: { anchorMs: 1_767_400_000_000 + revision, index: 0 },
  };
}

// The first message of a conversation the server already holds: the Task
// beside its conversation, with the page following it.
function withoutConversation(detail) {
  return {
    ...detail,
    eventRevision: 0,
    events: [],
    eventsPage: { nextCursor: null },
    eventsRange: null,
    historyLoading: true,
  };
}

function emitDetailSync(page, threadId, reason, detail) {
  return page.evaluate(({ id, syncReason, syncDetail }) => {
    window.__caffoldTaskSse.source(id).emit("task-sync", {
      threadId: id,
      revision: syncDetail.revision,
      reason: syncReason,
      detail: syncDetail,
    });
  }, { id: threadId, syncReason: reason, syncDetail: detail });
}

async function activeDetailSource(page, threadId) {
  await expect
    .poll(() =>
      page.evaluate(
        (id) => Boolean(window.__caffoldTaskSse?.source(id)),
        threadId,
      ),
    )
    .toBe(true);
  return threadId;
}

test("Git keeps its loading and recovery panel inside the Task area while the Task is unavailable", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  await installEventSourceMock(page, { autoOpen: true });
  await mockAgentModels(page);
  const threadId = "thread_git_waiting";
  const task = taskRecord(threadId, "Git during Task recovery", 1_767_400_000_000);
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.goto(`/tasks/${threadId}/git/log`);
  await activeDetailSource(page, threadId);
  const region = page.locator("caffold-task-detail .tasks-detail-region");
  const panel = region.getByRole("region", { name: "Git", exact: true });
  const heading = panel.getByRole("heading", { name: "Git", exact: true });
  const loading = panel.getByText("Loading Task context...", { exact: true });
  await expect(heading).toBeInViewport();
  await expect(loading).toBeInViewport();
  const area = await region.boundingBox();
  const box = await panel.boundingBox();
  expect(Math.abs(area.height - box.height)).toBeLessThanOrEqual(1);
  const title = await heading.boundingBox();
  expect((await loading.boundingBox()).y).toBeGreaterThan(title.y + title.height);

  const message = `Could not open /repositories/${"long-folder-name/".repeat(6)}${"c9a874bd".repeat(14)}/checkout`;
  await page.evaluate(({ id, detail, message }) => {
    window.__caffoldTaskSse.source(id).emit("task-sync", {
      threadId: id, revision: detail.revision, reason: "stream-bootstrap", detail,
      error: { code: "managed_worktree_unavailable", message, allowedActions: ["retry"] },
    });
  }, { id: threadId, detail: loadingDetail(threadId, 1), message });
  const diagnostic = panel.getByRole("alert").getByText(message, { exact: true });
  await expect(diagnostic).toBeInViewport();
  const text = await diagnostic.boundingBox();
  expect(text.x).toBeGreaterThan(box.x);
  expect(text.x + text.width).toBeLessThan(box.x + box.width);
  await expect(panel.getByRole("button", { name: "Retry", exact: true })).toBeInViewport();
  expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await captureReviewScreenshot(page, testInfo, "git-task-load-error");
});

test("uses one SSE snapshot for initial detail, reconnect, and cursor history", { tag: "@all-viewports" }, async ({
  page,
}) => {
  await installEventSourceMock(page, { autoOpen: true });
  await mockAgentModels(page);
  const threadId = "thread_single_sse_bootstrap";
  const now = 1_767_400_000_000;
  const task = taskRecord(threadId, "Single SSE bootstrap", now);
  const initialDetail = taskDetail(
    task,
    "Initial detail arrived through SSE.",
    40,
    "older-cursor",
  );
  let initialDetailReads = 0;
  const historyCursors = [];

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    if (!cursor) {
      initialDetailReads += 1;
      return route.fulfill({ json: initialDetail });
    }
    historyCursors.push(cursor);
    return route.fulfill({
      json: taskDetail(task, "Older history loaded through REST.", 41),
    });
  });

  await page.goto(`/tasks/${threadId}?cwd=src`);
  const tasksPage = page.locator("caffold-tasks-page");
  await expect(tasksPage.getByText("Loading conversation…")).toBeVisible();
  await activeDetailSource(page, threadId);
  await expect.poll(() => initialDetailReads).toBe(0);

  const bootstrapAppliedOnce = await tasksPage.locator("caffold-task-detail").evaluate((taskDetail, { threadId: id, detail }) => {
    const source = window.__caffoldTaskSse.source(id);
    const message = {
      threadId: id,
      revision: detail.revision,
      reason: "stream-bootstrap",
      detail,
    };
    source.emit("task-sync", message);
    const applied = taskDetail.currentDetail();
    source.emit("task-sync", message);
    return Boolean(applied?.task) && taskDetail.currentDetail() === applied;
  }, { threadId, detail: initialDetail });

  expect(bootstrapAppliedOnce).toBe(true);
  await expect(tasksPage).toContainText("Initial detail arrived through SSE.");
  await expect.poll(() => initialDetailReads).toBe(0);
  await expect
    .poll(() =>
      tasksPage.locator("caffold-task-detail").evaluate((detail) => ({
        cursor: detail.conversation.eventsPage?.nextCursor,
        speed: detail.currentDetail()?.speed,
        model: detail.currentDetail()?.model,
        permissionMode: detail.currentDetail()?.permissionMode,
        reasoningEffort: detail.currentDetail()?.reasoningEffort,
      })),
    )
    .toEqual({
      cursor: "older-cursor",
      speed: "priority",
      model: "gpt-test",
      permissionMode: "approveForMe",
      reasoningEffort: "xhigh",
    });

  await tasksPage.locator(".task-conversation-scroll").evaluate((scroller) => {
    scroller.scrollTop = -scroller.scrollHeight;
    scroller.dispatchEvent(new Event("scroll"));
  });
  await expect(tasksPage).toContainText("Older history loaded through REST.");
  expect(historyCursors).toEqual(["older-cursor"]);
  expect(initialDetailReads).toBe(0);

  await page.evaluate((id) => {
    window.__caffoldTaskSse.source(id).emitError();
  }, threadId);
  await expect(
    page.locator(
      '.app-foreground-recovery[data-recovery-state="reconnecting"]',
    ),
  ).toContainText("Reconnecting to Caffold server");
  await page.evaluate((id) => {
    window.__caffoldTaskSse.source(id).emitOpen();
  }, threadId);
  await expect(
    page.locator(
      '.app-foreground-recovery[data-recovery-state="reconnecting"]',
    ),
  ).toContainText("Reconnecting to Caffold server");

  const restartedTask = {
    ...task,
    preview: "Lower revision after restart",
    lastEventSummary: "Lower revision after restart",
    updatedMs: now + 2,
    recencyMs: now + 2,
  };
  const restartedDetail = taskDetail(
    restartedTask,
    "Lower revision stream bootstrap is authoritative.",
    1,
  );
  await activeDetailSource(page, threadId);
  await page.evaluate(({ threadId: id, detail }) => {
    window.__caffoldTaskSse.source(id).emit("task-sync", {
      threadId: id,
      revision: detail.revision,
      reason: "stream-bootstrap",
      detail,
    });
  }, { threadId, detail: restartedDetail });

  await expect(tasksPage).toContainText(
    "Lower revision stream bootstrap is authoritative.",
  );
  await expect(page.locator(".app-foreground-recovery")).toBeHidden();
  expect(initialDetailReads).toBe(0);
});

test("preserves readable detail and buffers events through a loading reconnect bootstrap", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page, { autoOpen: true });
  await mockAgentModels(page);
  const threadId = "thread_loading_reconnect_bootstrap";
  const now = 1_767_400_050_000;
  const task = taskRecord(threadId, "Loading reconnect bootstrap", now);
  const initialDetail = taskDetail(
    task,
    "Readable detail stays mounted during reconnect.",
    40,
    "preserved-cursor",
  );
  const recoveredDetail = taskDetail(
    { ...task, updatedMs: now + 2, recencyMs: now + 2 },
    "Canonical reconnect snapshot replaced the baseline.",
    2,
  );
  // The readable snapshot was cut before the buffered publication below.
  // A backend snapshot watermark is strictly before a delta it does not yet
  // contain; equal values would describe an impossible publication order.
  recoveredDetail.eventRevision = 1;
  let detailReads = 0;

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) => {
    detailReads += 1;
    return route.fulfill({ json: initialDetail });
  });

  await page.goto(`/tasks/${threadId}?cwd=src`);
  const tasksPage = page.locator("caffold-tasks-page");
  await activeDetailSource(page, threadId);
  await page.evaluate(({ threadId: id, detail }) => {
    window.__caffoldTaskSse.bootstrap(detail);
  }, { threadId, detail: initialDetail });
  await expect(tasksPage).toContainText(
    "Readable detail stays mounted during reconnect.",
  );

  await activeDetailSource(page, threadId);
  await page.evaluate((id) => {
    const source = window.__caffoldTaskSse.source(id);
    source.emitError();
    source.emitOpen();
    source.emit("task-sync", {
      threadId: id,
      revision: 1,
      reason: "stream-bootstrap",
      detail: {
        threadId: id,
        syncState: "loading",
        revision: 1,
        eventRevision: 0,
        task: null,
        events: [],
        eventsPage: { nextCursor: null },
        pendingApprovals: [],
        eventsRange: null,
        historyLoading: true,
      },
    });
    source.emit("task-event", {
      threadId: id,
      revision: 3,
      eventRevision: 2,
      event: {
        id: "event_buffered_reconnect",
        threadId: id,
        type: "assistant_message",
        summary: "Buffered reconnect event",
        payload: {
          turnId: "turn_buffered_reconnect",
          text: "Buffered reconnect event was retained.",
        },
        position: { anchorMs: 1_767_400_050_100, index: 0 },
      },
    });
  }, threadId);

  await expect(tasksPage).toContainText(
    "Readable detail stays mounted during reconnect.",
  );
  // The channel answered, so nothing is reconnecting while the server reads
  // the conversation, and the conversation on screen goes without the
  // loading phrase.
  await expect(page.locator(".app-foreground-recovery")).toBeHidden();
  await expect(tasksPage.locator("caffold-task-detail > caffold-loading-text"))
    .toBeHidden();
  await activeDetailSource(page, threadId);
  await page.evaluate(({ threadId: id, detail }) => {
    window.__caffoldTaskSse.source(id).emit("task-sync", {
      threadId: id,
      revision: detail.revision,
      reason: "session-bootstrap",
      detail,
    });
  }, { threadId, detail: recoveredDetail });

  await expect(tasksPage).toContainText(
    "Canonical reconnect snapshot replaced the baseline.",
  );
  await expect(tasksPage).toContainText("Buffered reconnect event was retained.");
  await expect(page.locator(".app-foreground-recovery")).toBeHidden();
  expect(detailReads).toBe(0);
});

test("a REST read of a Bot at a Task browser address reports a missing Task", { tag: "@server-steady" }, async ({ page }) => {
  await page.addInitScript(() => { delete window.EventSource; });
  await mockAgentModels(page);
  const task = { ...taskRecord("internal", "Bot", 1_767_400_100_000), botId: "coordinator" };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([]) }),
  );
  await page.route(/\/api\/tasks\/internal(?:\?|$)/, (route) =>
    route.fulfill({ json: taskDetail(task, "Bot message", 1) }),
  );

  const address = "/tasks/internal/browser?request=sample";
  await page.goto(address);
  await expect(page.locator("caffold-task-absence")).toContainText("Task not found");
  await expect(page).toHaveURL(address);
  await expect(page.getByText("Bot message")).toHaveCount(0);
});

test("uses one REST fallback per unsupported-EventSource attempt", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.addInitScript(() => {
    delete window.EventSource;
  });
  await mockAgentModels(page);
  const threadId = "thread_rest_bootstrap_fallback";
  const now = 1_767_400_100_000;
  const task = taskRecord(threadId, "REST bootstrap fallback", now);
  const detail = taskDetail(task, "Readable through one REST fallback.", 3);
  let detailReads = 0;

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) => {
    detailReads += 1;
    return route.fulfill({ json: detail });
  });

  await page.goto(`/tasks/${threadId}?cwd=src`);
  const tasksPage = page.locator("caffold-tasks-page");
  await expect(tasksPage).toContainText("Readable through one REST fallback.");
  await expect.poll(() => detailReads).toBe(1);
  const unavailable = page.locator(
    '.app-foreground-recovery[data-recovery-state="unavailable"]',
  );
  await expect(unavailable).toContainText("Caffold server unavailable.");

  await unavailable.getByRole("button", { name: "Retry" }).click();
  await expect.poll(() => detailReads).toBe(2);
});

test("bounds a detail stream that never opens and falls back once", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const threadId = "thread_never_open_fallback";
  const now = 1_767_400_150_000;
  const task = taskRecord(threadId, "Never-open fallback", now);
  const detail = taskDetail(task, "Readable after a bounded connection wait.", 3);
  let detailReads = 0;

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) => {
    detailReads += 1;
    return route.fulfill({ json: detail });
  });

  await page.goto(`/tasks/${threadId}?cwd=src`);
  const tasksPage = page.locator("caffold-tasks-page");
  await expect(tasksPage.getByText("Loading conversation…")).toBeVisible();
  await page.clock.runFor(40_000);

  await expect(tasksPage).toContainText(
    "Readable after a bounded connection wait.",
  );
  expect(detailReads).toBe(1);
});

test("uses one REST reconciliation when reconnect bootstrap retries exhaust", { tag: "@server-changes" }, async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await installEventSourceMock(page, { autoOpen: true });
  await mockAgentModels(page);
  const threadId = "thread_exhausted_reconnect_fallback";
  const now = 1_767_400_175_000;
  const task = taskRecord(threadId, "Exhausted reconnect fallback", now);
  const initialDetail = taskDetail(
    task,
    "Readable before reconnect exhaustion.",
    40,
  );
  const recoveredDetail = taskDetail(
    { ...task, updatedMs: now + 2, recencyMs: now + 2 },
    "REST reconciled missed updates after stream exhaustion.",
    1,
  );
  let detailReads = 0;

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) => {
    detailReads += 1;
    return route.fulfill({ json: recoveredDetail });
  });

  await page.goto(`/tasks/${threadId}?cwd=src`);
  const tasksPage = page.locator("caffold-tasks-page");
  await emitTaskDetailBootstrap(page, initialDetail);
  await expect(tasksPage).toContainText("Readable before reconnect exhaustion.");

  await activeDetailSource(page, threadId);
  await page.evaluate((id) => {
    window.__caffoldTaskSse.source(id).emitError({ closed: true });
  }, threadId);
  await page.clock.runFor(40_000);

  await expect(tasksPage).toContainText(
    "REST reconciled missed updates after stream exhaustion.",
  );
  expect(detailReads).toBe(1);
  await expect(
    page.locator(
      '.app-foreground-recovery[data-recovery-state="unavailable"]',
    ),
  ).toContainText("Caffold server unavailable.");
});

test("rejects a late REST fallback after the session switches Tasks", { tag: "@server-changes" }, async ({
  page,
}) => {
  await page.addInitScript(() => {
    delete window.EventSource;
  });
  await mockAgentModels(page);
  const now = 1_767_400_200_000;
  const taskA = taskRecord("thread_late_fallback_a", "Late fallback A", now);
  const taskB = taskRecord("thread_late_fallback_b", "Current fallback B", now + 10);
  const detailA = taskDetail(taskA, "Late Task A fallback must stay hidden.", 2);
  const detailB = taskDetail(taskB, "Current Task B fallback remains visible.", 3);
  let releaseTaskA;
  let markTaskAStarted;
  const taskAGate = new Promise((resolve) => {
    releaseTaskA = resolve;
  });
  const taskAStarted = new Promise((resolve) => {
    markTaskAStarted = resolve;
  });
  const detailReads = new Map();

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([taskB, taskA]) }),
  );
  await page.route(/\/api\/tasks\/thread_late_fallback_[ab](?:\?|$)/, async (route) => {
    const id = new URL(route.request().url()).pathname.split("/").at(-1);
    detailReads.set(id, (detailReads.get(id) ?? 0) + 1);
    if (id === taskA.threadId) {
      markTaskAStarted();
      await taskAGate;
    }
    return route.fulfill({ json: id === taskA.threadId ? detailA : detailB });
  });

  await page.goto(`/tasks/${taskA.threadId}?cwd=src`);
  await taskAStarted;
  const tasksPage = page.locator("caffold-tasks-page");
  const heading = tasksPage.locator("caffold-task-detail-summary .task-detail-heading > h2");
  await expect(heading).toHaveText(taskA.title);
  await page.getByRole("button", { name: /Current fallback B/ }).click();
  await expect(heading).toHaveText(taskB.title);
  await expect(tasksPage).toContainText("Current Task B fallback remains visible.");

  const lateResponse = page.waitForResponse((response) =>
    new URL(response.url()).pathname === `/api/tasks/${taskA.threadId}`,
  );
  releaseTaskA();
  const response = await lateResponse;
  expect(await response.json()).toEqual(detailA);
  await expect(page).toHaveURL((url) => url.pathname === `/tasks/${taskB.threadId}`);
  await expect(heading).toHaveText(taskB.title);
  await expect(tasksPage).not.toContainText("Late Task A fallback must stay hidden.");
  await expect(tasksPage).toContainText("Current Task B fallback remains visible.");
  expect(detailReads.get(taskA.threadId)).toBe(1);
  expect(detailReads.get(taskB.threadId)).toBe(1);
});

test("does not let a pending REST fallback overwrite an explicit stream recovery", { tag: "@server-changes" }, async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.__allowRecoveredDetailStream = false;
  });
  await installEventSourceMock(page, {
    autoOpen: true,
    detailAvailabilityKey: "__allowRecoveredDetailStream",
  });
  await mockAgentModels(page);
  const threadId = "thread_pending_fallback_recovery";
  const now = 1_767_400_300_000;
  const task = taskRecord(threadId, "Pending fallback recovery", now);
  const fallbackDetail = taskDetail(task, "Late REST fallback must stay hidden.", 8);
  const recoveredDetail = taskDetail(task, "Recovered SSE remains authoritative.", 1);
  let releaseFallback;
  let markFallbackStarted;
  const fallbackGate = new Promise((resolve) => {
    releaseFallback = resolve;
  });
  const fallbackStarted = new Promise((resolve) => {
    markFallbackStarted = resolve;
  });
  let detailReads = 0;

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), async (route) => {
    detailReads += 1;
    markFallbackStarted();
    await fallbackGate;
    return route.fulfill({ json: fallbackDetail });
  });

  await page.goto(`/tasks/${threadId}?cwd=src`);
  await fallbackStarted;
  const tasksPage = page.locator("caffold-tasks-page");

  await page.evaluate(() => {
    window.__allowRecoveredDetailStream = true;
  });
  await tasksPage.locator("caffold-task-detail").evaluate((detail) => {
    detail.retryStream();
  });
  await activeDetailSource(page, threadId);
  await page.evaluate(({ threadId: id, detail }) => {
    window.__caffoldTaskSse.source(id).emit("task-sync", {
      threadId: id,
      revision: detail.revision,
      reason: "stream-bootstrap",
      detail,
    });
  }, { threadId, detail: recoveredDetail });
  await expect(tasksPage).toContainText("Recovered SSE remains authoritative.");
  await expect(page.locator(".app-foreground-recovery")).toBeHidden();

  releaseFallback();
  await expect(tasksPage).not.toContainText("Late REST fallback must stay hidden.");
  await expect(tasksPage).toContainText("Recovered SSE remains authoritative.");
  expect(detailReads).toBe(1);
});

test("one retained phrase stands for an opening conversation until its history arrives", { tag: "@all-viewports" }, async ({
  page,
}) => {
  await installEventSourceMock(page, { autoOpen: true });
  await mockAgentModels(page);
  const threadId = "thread_opening_phrase";
  const task = taskRecord(threadId, "Opening phrase", 1_767_400_300_000);
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  const emitSync = (reason, detail) =>
    page.evaluate(({ id, reason: syncReason, detail: syncDetail }) => {
      window.__caffoldTaskSse.source(id).emit("task-sync", {
        threadId: id,
        revision: syncDetail.revision,
        reason: syncReason,
        detail: syncDetail,
      });
    }, { id: threadId, reason, detail });

  await page.goto(`/tasks/${threadId}?cwd=src`);
  const tasksPage = page.locator("caffold-tasks-page");
  const phrase = tasksPage.locator("caffold-task-detail > caffold-loading-text");
  await expect(phrase).toHaveText("Loading conversation…");
  await expect(phrase).toHaveAttribute("role", "status");
  await expect(phrase).toBeVisible();

  await activeDetailSource(page, threadId);
  await emitSync("stream-bootstrap", loadingDetail(threadId, 1));
  await expect(phrase).toBeVisible();
  const placement = await phrase.evaluate((element) => {
    element.dataset.openingPhrase = "first";
    const { x, y } = element.getBoundingClientRect();
    return { x, y };
  });

  await emitSync("session-bootstrap", {
    ...taskDetail(task, "", 2),
    events: [],
    eventsRange: null,
    historyLoading: true,
  });
  const composer = tasksPage.locator("caffold-follow-up-composer-dock");
  await expect(composer).toBeVisible();
  await expect(phrase).toHaveAttribute("data-opening-phrase", "first");
  expect(
    await phrase.evaluate((element) => {
      const { x, y } = element.getBoundingClientRect();
      return { x, y };
    }),
    "the phrase stays put when the Composer appears",
  ).toEqual(placement);
  const phraseBox = await phrase.boundingBox();
  const composerBox = await composer.boundingBox();
  expect(phraseBox.y + phraseBox.height).toBeLessThanOrEqual(composerBox.y);
  await expect(
    tasksPage.locator("caffold-conversation caffold-loading-text"),
  ).toHaveCount(0);

  await emitSync("session-bootstrap", taskDetail(task, "History arrived.", 3));
  await expect(tasksPage).toContainText("History arrived.");
  await expect(phrase).toBeHidden();
});

test("takes a page that arrives in parts for longer than a channel has to open", { tag: "@server-changes" }, async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await installEventSourceMock(page, { autoOpen: true });
  await mockAgentModels(page);
  const threadId = "thread_page_in_parts";
  const task = taskRecord(threadId, "Page in parts", 1_767_400_400_000);
  const detail = taskDetail(task, "Every part of the page arrived.", 2);
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  const physicalConnections = () =>
    page.evaluate(() => window.__caffoldMockLiveEventSources.length);

  await page.goto(`/tasks/${threadId}?cwd=src`);
  const tasksPage = page.locator("caffold-tasks-page");
  // On a slow link a channel's opening waits behind the large page.
  await page.evaluate(() => window.__caffoldTaskSse.holdChannelOpens("watch"));
  await activeDetailSource(page, threadId);
  await emitDetailSync(page, threadId, "stream-bootstrap", withoutConversation(detail));
  await expect(tasksPage.locator(".task-detail-summary")).toContainText("Page in parts");
  // Knowing the Task's directory, the current plan asks for its Watch.
  await expect.poll(() => activeLiveUpdateChannels(page)).toContain("watch");
  const connections = await physicalConnections();

  const parts = await page.evaluate(({ id, pageDetail }) =>
    window.__caffoldTaskSse.source(id).parts("task-sync", {
      threadId: id,
      revision: pageDetail.revision,
      reason: "stream-page",
      detail: pageDetail,
    }, 6), { id: threadId, pageDetail: detail });
  for (const part of parts) {
    await page.clock.runFor(2_000);
    await page.evaluate(({ id, data }) => {
      window.__caffoldTaskSse.source(id).emitPart(data);
    }, { id: threadId, data: part });
  }

  await expect(tasksPage).toContainText("Every part of the page arrived.");
  expect(await physicalConnections()).toBe(connections);
  await expect(page.locator(".app-foreground-recovery")).toBeHidden();
  await page.evaluate(() => window.__caffoldTaskSse.releaseChannelOpens("watch"));
  await page.clock.runFor(8_000);
  expect(await physicalConnections()).toBe(connections);
});

test("keeps a conversation on screen through its first message and takes the page that follows", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page, { autoOpen: true });
  await mockAgentModels(page);
  const now = 1_767_400_500_000;
  const viewed = taskRecord("thread_viewed_before", "Viewed before", now);
  const other = taskRecord("thread_viewed_between", "Viewed between", now - 10);
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([viewed, other]) }),
  );
  for (const task of [viewed, other]) {
    await page.route(new RegExp(`/api/tasks/${task.threadId}(?:\\?|$)`), (route) =>
      route.fulfill({ json: taskDetail(task, "Read over REST.", 1) }),
    );
  }
  const tasksPage = page.locator("caffold-tasks-page");
  const taskNavigator = page.locator("caffold-task-navigator");
  const phrase = tasksPage.locator("caffold-task-detail > caffold-loading-text");

  await page.goto(`/tasks/${viewed.threadId}?cwd=src`);
  await activeDetailSource(page, viewed.threadId);
  await emitDetailSync(
    page,
    viewed.threadId,
    "stream-bootstrap",
    taskDetail(viewed, "The conversation seen before switching.", 2),
  );
  await expect(tasksPage).toContainText("The conversation seen before switching.");

  await taskNavigator.locator(`.task-row[data-thread-id="${other.threadId}"]`).click();
  await activeDetailSource(page, other.threadId);
  await emitDetailSync(
    page,
    other.threadId,
    "stream-bootstrap",
    taskDetail(other, "The conversation in between.", 2),
  );
  await expect(tasksPage).toContainText("The conversation in between.");

  await taskNavigator.locator(`.task-row[data-thread-id="${viewed.threadId}"]`).click();
  await activeDetailSource(page, viewed.threadId);
  const renamed = { ...viewed, title: "Renamed while away" };
  await emitDetailSync(
    page,
    viewed.threadId,
    "stream-bootstrap",
    withoutConversation(taskDetail(renamed, "", 3)),
  );
  await expect(tasksPage.locator(".task-detail-summary")).toContainText(
    "Renamed while away",
  );
  await expect(tasksPage).toContainText("The conversation seen before switching.");
  await expect(phrase).toBeHidden();

  await emitDetailSync(
    page,
    viewed.threadId,
    "stream-page",
    taskDetail(renamed, "The page that followed.", 3),
  );
  await expect(tasksPage).toContainText("The page that followed.");
  await expect(tasksPage).not.toContainText("The conversation seen before switching.");
});

test("a Task whose page follows its first message opens at the newest entry", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page, { autoOpen: true });
  await mockAgentModels(page);
  const threadId = "thread_page_after_first_message";
  const task = taskRecord(threadId, "Page after first message", 1_767_400_600_000);
  const detail = {
    ...taskDetail(task, "", 40),
    events: Array.from({ length: 40 }, (_, index) => ({
      ...assistantEvent(threadId, `Entry ${index + 1}. ${"Long conversation text. ".repeat(12)}`, index + 1),
    })),
  };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );

  await page.goto(`/tasks/${threadId}?cwd=src`);
  const tasksPage = page.locator("caffold-tasks-page");
  await activeDetailSource(page, threadId);
  await emitDetailSync(page, threadId, "stream-bootstrap", withoutConversation(detail));
  await expect(tasksPage.locator(".task-detail-summary")).toContainText(
    "Page after first message",
  );
  await emitDetailSync(page, threadId, "stream-page", detail);

  await expect(tasksPage).toContainText("Entry 40.");
  const scroller = tasksPage.locator(".task-conversation-scroll");
  await expect.poll(() => isScrolledToBottom(scroller)).toBe(true);
  expect(await scroller.evaluate((element) =>
    element.scrollHeight > element.clientHeight)).toBe(true);
  // The page still opens the Task, so it stands at its end without sliding.
  await expect(scroller.locator("[data-arriving-row]")).toHaveCount(0);

  // Live delivery follows the newly appended message.
  await page.evaluate(({ id, event }) => {
    window.__caffoldTaskSse.source(id).emit("task-event", {
      threadId: id,
      revision: 41,
      eventRevision: 41,
      event,
    });
  }, { id: threadId, event: assistantEvent(threadId, "Entry 41 arrives live.", 41) });
  await expect(tasksPage).toContainText("Entry 41 arrives live.");
  await expect(scroller.locator(".task-event").last()).toBeInViewport();
  await expect.poll(() => isScrolledToBottom(scroller)).toBe(true);
});

test("a Task opened again at its end shows it there without sliding", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page, { autoOpen: true });
  await mockAgentModels(page);
  const now = 1_767_400_700_000;
  const viewed = taskRecord("thread_opened_again", "Opened again", now);
  const other = taskRecord("thread_opened_between", "Opened between", now - 10);
  const longDetail = {
    ...taskDetail(viewed, "", 40),
    events: Array.from({ length: 40 }, (_, index) => ({
      ...assistantEvent(viewed.threadId, `Entry ${index + 1}. ${"Long conversation text. ".repeat(12)}`, index + 1),
    })),
  };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([viewed, other]) }),
  );
  const tasksPage = page.locator("caffold-tasks-page");
  const taskNavigator = page.locator("caffold-task-navigator");
  const scroller = tasksPage.locator(".task-conversation-scroll");

  await page.goto(`/tasks/${viewed.threadId}?cwd=src`);
  await activeDetailSource(page, viewed.threadId);
  await emitDetailSync(page, viewed.threadId, "stream-bootstrap", longDetail);
  await expect(tasksPage).toContainText("Entry 40.");
  await expect.poll(() => isScrolledToBottom(scroller)).toBe(true);

  await taskNavigator.locator(`.task-row[data-thread-id="${other.threadId}"]`).click();
  await activeDetailSource(page, other.threadId);
  await emitDetailSync(
    page,
    other.threadId,
    "stream-bootstrap",
    taskDetail(other, "The conversation in between.", 2),
  );
  await expect(tasksPage).toContainText("The conversation in between.");

  // The conversation comes back at the end it was left at, placed there at
  // once rather than slid in from where an empty conversation stood.
  await taskNavigator.locator(`.task-row[data-thread-id="${viewed.threadId}"]`).click();
  await activeDetailSource(page, viewed.threadId);
  await emitDetailSync(
    page,
    viewed.threadId,
    "stream-bootstrap",
    withoutConversation({ ...longDetail, revision: 41 }),
  );
  await expect(tasksPage).toContainText("Entry 40.");
  await expect.poll(() => isScrolledToBottom(scroller)).toBe(true);
  await expect(scroller.locator("[data-arriving-row]")).toHaveCount(0);
});

test("replacing all entry identities opens the new page at its end", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page, { autoOpen: true });
  await mockAgentModels(page);
  const threadId = "thread_renamed_entries";
  const task = taskRecord(threadId, "Renamed entries", 1_767_400_800_000);
  const entries = (name, count) =>
    Array.from({ length: count }, (_, index) => ({
      ...assistantEvent(threadId, `Entry ${index + 1}. ${"Long conversation text. ".repeat(12)}`, index + 1),
      id: `${name}_${index + 1}`,
    }));
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  const tasksPage = page.locator("caffold-tasks-page");
  const scroller = tasksPage.locator(".task-conversation-scroll");

  await page.goto(`/tasks/${threadId}?cwd=src`);
  await activeDetailSource(page, threadId);
  await emitDetailSync(page, threadId, "stream-bootstrap", {
    ...taskDetail(task, "", 20),
    events: entries("first", 20),
  });
  await expect(tasksPage).toContainText("Entry 20.");
  await expect(
    tasksPage.locator('caffold-markdown[data-render-state="loading"]'),
  ).toHaveCount(0);
  await expect.poll(() => isScrolledToBottom(scroller)).toBe(true);

  await emitDetailSync(page, threadId, "app-server-notification", {
    ...taskDetail(task, "", 22),
    events: entries("second", 21),
  });
  await expect(tasksPage).toContainText("Entry 21.");
  await expect(scroller.locator("[data-arriving-row]")).toHaveCount(0);
  await expect(scroller.locator(".task-event").last()).toBeInViewport();
  expect(await isScrolledToBottom(scroller)).toBe(true);
});
