import { expect, test } from "@playwright/test";
import { resolve } from "node:path";
import {
  activateActionHint,
  workspaceTargets,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { elementHandles } from "../support/element-handles.js";
import {
  installTaskApiFixture,
  taskDetailFixture,
} from "../support/task-api-fixture.js";
import {
  activeListTask,
  activeTaskProjection,
  canonicalTaskState,
  emitTaskDetailBootstrap,
  installEventSourceMock,
  isScrolledToBottom,
  mockAgentModels,
  scrollTop,
} from "../support/task-fixtures.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

test("raw active flags prioritize approval over user input", { tag: "@server-steady" }, async ({ page }) => {
  await installTaskApiFixture(page);
  const detail = taskDetailFixture({ running: true });
  detail.task.threadStatus.activeFlags = [
    "waitingOnUserInput",
    "waitingOnApproval",
  ];
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);

  await expect(
    page.locator(
      '.task-detail-summary .task-status-chip[data-status="waiting_for_approval"]',
    ),
  ).toBeVisible();
  await expect(page.locator(".task-turn-active-state")).toHaveText(
    "Waiting for approval",
  );
});

test("takes a Task state change without rebuilding the conversation", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  const detail = {
    ...taskDetailFixture({ running: true }),
    context: { usedTokens: 32_147, windowTokens: 200_000 },
  };
  detail.events = [
    {
      id: "thread-1:answer",
      threadId: "thread-1",
      type: "assistant_message",
      summary: "Assistant response",
      payload: {
        turnId: "turn-1",
        itemId: "answer",
        text: "The conversation stays as it is.",
        phase: "final",
      },
      position: { anchorMs: detail.task.updatedMs, index: 0 },
    },
  ];
  let detailReads = 0;
  await page.route("**/api/tasks/thread-1", (route) => {
    detailReads += 1;
    return route.fulfill({ json: detail });
  });
  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const answer = page.locator(
    'caffold-task-detail:not([hidden]) .task-assistant-message[data-event-id="thread-1:answer"]',
  );
  await expect(answer).toBeVisible();
  await answer.evaluate((element) => {
    element.dataset.identityMarker = "kept";
  });
  const readsBeforeState = detailReads;

  await page.evaluate((next) => {
    window.__caffoldTaskSse.source(next.threadId).emit("task-state", next);
  }, {
    threadId: detail.threadId,
    revision: detail.revision + 1,
    task: { ...detail.task, title: "Renamed by the agent" },
    provider: detail.provider,
    permissionMode: null,
    model: null,
    reasoningEffort: null,
    speed: "default",
    context: { usedTokens: 50_000, windowTokens: 200_000 },
  });

  await expect(page.locator(".task-detail-summary")).toContainText(
    "Renamed by the agent",
  );
  await expect(
    page.locator(
      'caffold-task-detail:not([hidden]) caffold-task-composer:not([hidden]) .task-context-usage-button',
    ),
  ).toHaveAccessibleName("Context usage: 25%");
  await expect(answer).toHaveAttribute("data-identity-marker", "kept");
  expect(detailReads).toBe(readsBeforeState);
});

test("a later conversation update preserves newer Task settings and workspace access", { tag: "@server-changes" }, async ({ page }) => {
  await installTaskApiFixture(page);
  const detail = {
    ...taskDetailFixture(),
    workspaceAccess: { mode: "readWrite" },
  };
  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  await page.evaluate((message) => {
    window.__caffoldTaskSse.source(message.threadId).emit("task-state", message);
  }, {
    threadId: detail.threadId, revision: 12,
    task: { ...detail.task, title: "Task with read-only access" },
    workspaceAccess: { mode: "readOnly", ownerTaskId: "owner" },
    provider: detail.provider, permissionMode: detail.permissionMode,
  });
  const title = page.getByRole("heading", { name: "Task with read-only access" });
  const ownerLink = page.locator("caffold-task-follow-up-composer-dock").getByRole("link", { name: "Open the current Task" });
  await expect(title).toBeVisible();
  await expect(ownerLink).toHaveAttribute("href", "/tasks/owner");

  const message = {
    id: "later-reply", threadId: detail.threadId, type: "assistant_message",
    payload: { turnId: "turn", itemId: "reply", text: "A later conversation update.", phase: "final" },
    position: { anchorMs: 100, index: 0 },
  };
  await page.evaluate((snapshot) => {
    window.__caffoldTaskSse.source(snapshot.threadId).emit("task-sync", {
      threadId: snapshot.threadId, reason: "prompt-reconciliation", revision: snapshot.revision, detail: snapshot,
    });
  }, { ...detail, revision: 11, eventRevision: 2, events: [message] });

  await expect(page.getByText("A later conversation update.", { exact: true })).toBeVisible();
  await expect(title).toBeVisible();
  await expect(ownerLink).toBeVisible();
});

test("work details show only direct item times instead of repeating the turn anchor", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  const detail = taskDetailFixture();
  const anchor = Date.parse("2026-08-25T06:00:00.000Z");
  detail.task.latestTurnStatus = "completed";
  detail.task.updatedMs = anchor + 1_800_000;
  detail.task.recencyMs = detail.task.updatedMs;
  detail.events = [
    {
      id: "thread-1:turn-1:prompt",
      threadId: "thread-1",
      type: "user_message",
      summary: "User prompt",
      payload: { turnId: "turn-1", itemId: "prompt", text: "Inspect it" },
      position: { anchorMs: anchor, index: 1 },
      observedMs: null,
    },
    {
      id: "thread-1:turn-1:update-1",
      threadId: "thread-1",
      type: "assistant_message",
      summary: "Assistant response",
      payload: {
        turnId: "turn-1",
        itemId: "update-1",
        text: "First update",
        phase: "progress",
      },
      position: { anchorMs: anchor, index: 2 },
      observedMs: anchor + 300_000,
    },
    {
      id: "thread-1:turn-1:plan-1",
      threadId: "thread-1",
      type: "plan",
      summary: "Plan",
      payload: { turnId: "turn-1", itemId: "plan-1", text: "History only" },
      position: { anchorMs: anchor, index: 3 },
      observedMs: null,
    },
    {
      id: "thread-1:turn-1:update-2",
      threadId: "thread-1",
      type: "assistant_message",
      summary: "Assistant response",
      payload: {
        turnId: "turn-1",
        itemId: "update-2",
        text: "Second update",
        phase: "progress",
      },
      position: { anchorMs: anchor, index: 4 },
      observedMs: anchor + 900_000,
    },
    {
      id: "thread-1:turn-1:answer",
      threadId: "thread-1",
      type: "assistant_message",
      summary: "Assistant response",
      payload: {
        turnId: "turn-1",
        itemId: "answer",
        text: "Done",
        phase: "final",
      },
      position: { anchorMs: anchor, index: 5 },
      observedMs: anchor + 1_200_000,
    },
    {
      id: "thread-1:turn-1:completed",
      threadId: "thread-1",
      type: "turn_completed",
      summary: "Turn completed",
      payload: { turnId: "turn-1", status: "completed" },
      position: { anchorMs: anchor, index: 6 },
      observedMs: anchor + 1_200_000,
    },
  ];
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const workDetails = page.locator("caffold-task-work-details");
  await workDetails.locator("summary").click();
  const itemTimes = workDetails.locator(".task-work-details-item time");

  await expect(itemTimes).toHaveCount(2);
  const labels = await itemTimes.allTextContents();
  expect(new Set(labels).size).toBe(2);
  await expect(
    workDetails.locator('.task-work-details-item[data-event-type="plan"] time'),
  ).toHaveCount(0);
});

test("a Task working without a turn ID keeps Stop pending through older history and a working update", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  const detail = taskDetailFixture({ running: true });
  detail.task.latestTurnStatus = null;
  detail.task.activeTurn = null;
  detail.eventsPage.nextCursor = "earlier";
  let interruptRequests = 0;
  let releaseInterrupt;
  const interruptGate = new Promise((resolve) => { releaseInterrupt = resolve; });
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );
  await page.route("**/api/tasks/thread-1?cursor=earlier", (route) =>
    route.fulfill({ json: {
      ...taskDetailFixture(), revision: 3,
      events: [{
        id: "earlier-answer", threadId: detail.threadId, type: "assistant_message",
        payload: { turnId: "earlier-turn", text: "Answer from the earlier turn." },
        position: { anchorMs: 1, index: 0 },
      }],
      eventsRange: { from: null, to: { anchorMs: 1, index: 0 } },
    } }),
  );
  await page.route("**/api/tasks/thread-1/interrupt*", async (route) => {
    expect(new URL(route.request().url()).search).toBe("");
    interruptRequests += 1;
    await interruptGate;
    return route.fulfill({ json: detail });
  });

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);

  await expect(
    page.locator('.task-detail-summary .task-status-chip[data-status="running"]'),
  ).toBeVisible();
  await expect(
    page.locator(".task-detail-info-button .task-status-spinner"),
  ).toHaveCSS("color", "rgb(74, 74, 74)");
  await expect(page.getByRole("button", { name: "Interrupt" })).toHaveCount(0);
  const stop = page.getByRole("button", { name: "Stop current turn", exact: true });
  await expect(stop).toBeEnabled();
  const active = page.locator(".task-turn-active");
  await expect(active).toBeVisible();
  await expect(active).not.toHaveAttribute("data-active-turn-started-ms");
  await expect(active.locator(".task-turn-active-duration")).toHaveText("Working");

  await stop.click();
  await expect.poll(() => interruptRequests).toBe(1);
  const form = page.locator('.task-follow-up-form[data-task-form="follow-up"]');
  try {
    await page.getByRole("button", { name: "Load older messages" }).click();
    await expect(page.getByText("Answer from the earlier turn.", { exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Running task" })).toBeVisible();
    await expect(form).toHaveAttribute("aria-busy", "true");
    await expect(stop).toBeDisabled();

    await page.evaluate((message) => {
      window.__caffoldTaskSse.source(message.threadId).emit("task-state", message);
    }, {
      threadId: detail.threadId, revision: detail.revision + 1,
      task: { ...detail.task, title: "Background work continues" },
      provider: detail.provider,
    });
    await expect(page.getByRole("heading", { name: "Background work continues" })).toBeVisible();
    await expect(form).toHaveAttribute("aria-busy", "true");
    await expect(stop).toBeDisabled();
  } finally {
    releaseInterrupt();
  }
  await expect(stop).toBeEnabled();
});

test("keeps the composer Stop action stable while an interrupt request is pending", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  await installTaskApiFixture(page);
  const runningDetail = taskDetailFixture({ running: true });
  const stoppedDetail = taskDetailFixture();
  stoppedDetail.revision = 2;
  stoppedDetail.task.title = runningDetail.task.title;
  let interruptRequests = 0;
  let releaseInterrupt;
  const interruptGate = new Promise((resolve) => {
    releaseInterrupt = resolve;
  });
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: runningDetail }),
  );
  await page.route("**/api/tasks/thread-1/interrupt*", async (route) => {
    expect(new URL(route.request().url()).searchParams.get("expectedTurnId")).toBe(runningDetail.task.activeTurn.id);
    interruptRequests += 1;
    await interruptGate;
    return route.fulfill({ json: stoppedDetail });
  });

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, runningDetail);
  const form = page.locator('.task-follow-up-form[data-task-form="follow-up"]');
  const prompt = form.getByRole("textbox", { name: "Follow-up prompt" });
  const primaryAction = form.locator(".task-primary-action-button");
  await expect(primaryAction).toHaveAttribute("data-primary-action", "stop");

  await activateActionHint(page, /Stop current turn$/);
  await expect.poll(() => interruptRequests).toBe(1);
  await expect(form).toHaveAttribute("aria-busy", "true");
  await expect(primaryAction).toHaveAttribute("data-primary-action", "stop");
  await expect(primaryAction).toBeDisabled();

  await prompt.fill("Continue after the current turn stops");
  await expect(primaryAction).toHaveAttribute("data-primary-action", "stop");
  await expect(primaryAction).toBeDisabled();
  expect(interruptRequests).toBe(1);

  releaseInterrupt();
  await expect(form).toHaveAttribute("aria-busy", "false");
  await expect(primaryAction).toHaveAttribute("data-primary-action", "send");
  await expect(primaryAction).toBeEnabled();
});

test("an unreadable Stop response releases the button and shows the request error", { tag: "@server-steady" }, async ({ page }) => {
  await installTaskApiFixture(page);
  const running = taskDetailFixture({ running: true });
  await page.route("**/api/tasks/thread-1", (route) => route.fulfill({ json: running }));
  await page.route("**/api/tasks/thread-1/interrupt*", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: "" }),
  );
  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, running);
  const form = page.locator('.task-follow-up-form[data-task-form="follow-up"]');
  const stop = form.getByRole("button", { name: "Stop current turn", exact: true });
  await stop.click();
  await expect(form.locator(".task-composer-interrupt-error")).toHaveText("The server returned no result for the Stop request.");
  await expect(stop).toBeEnabled();
});

test("returns cancelled messages ahead of the draft after the stream has already ended the turn", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  const runningDetail = taskDetailFixture({ running: true });
  const stoppedDetail = taskDetailFixture();
  stoppedDetail.revision = 2;
  stoppedDetail.task.title = runningDetail.task.title;
  const withPicture =
    "And look at this.\n\nAttached files:\n- .caffold/uploads/20260926-153012-a1b2/shot.png";
  let interruptRequests = 0;
  let releaseInterrupt;
  const interruptGate = new Promise((resolve) => {
    releaseInterrupt = resolve;
  });
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: runningDetail }),
  );
  await page.route("**/api/tasks/thread-1/interrupt*", async (route) => {
    interruptRequests += 1;
    await interruptGate;
    return route.fulfill({
      json: {
        ...stoppedDetail,
        cancelledPrompts: [
          { prompt: "Also say pong." },
          { prompt: withPicture },
        ],
      },
    });
  });

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, runningDetail);
  const form = page.locator('.task-follow-up-form[data-task-form="follow-up"]');
  const prompt = form.getByRole("textbox", { name: "Follow-up prompt" });
  await form
    .getByRole("button", { name: "Stop current turn", exact: true })
    .click();
  await expect.poll(() => interruptRequests).toBe(1);
  await prompt.fill("Continue after the stop");

  await page.evaluate((detail) => {
    window.__caffoldTaskSse.source(detail.threadId).emit("task-sync", {
      threadId: detail.threadId, reason: "turn-completed", revision: detail.revision, detail,
    });
  }, stoppedDetail);
  await expect(form.getByRole("button", { name: "Send prompt", exact: true })).toBeEnabled();
  releaseInterrupt();

  // A message's files come back as the words that name them; they are still
  // where they were uploaded, so sending the words again points at them.
  await expect(prompt).toHaveValue(
    `Also say pong.\n\n${withPicture}\n\nContinue after the stop`,
  );
  await expect(form.locator(".task-composer-attachment")).toHaveCount(0);
});

test("an older Stop can return a prompt without settling a newer turn's Stop", { tag: "@server-changes" }, async ({ page }) => {
  await installTaskApiFixture(page);
  const running = taskDetailFixture({ running: true });
  await page.route("**/api/tasks/thread-1", (route) => route.fulfill({ json: running }));
  let firstReply;
  let secondReply;
  const firstGate = new Promise((resolve) => { firstReply = resolve; });
  const secondGate = new Promise((resolve) => { secondReply = resolve; });
  const stopped = taskDetailFixture();
  let requests = 0;
  await page.route("**/api/tasks/thread-1/interrupt*", async (route) => {
    requests += 1;
    if (requests === 1) {
      await firstGate;
      return route.fulfill({ json: { ...stopped, revision: 0, cancelledPrompts: [{ prompt: "First turn's message" }] } });
    }
    await secondGate;
    return route.fulfill({ json: { ...stopped, revision: 3, cancelledPrompts: [] } });
  });
  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, running);
  const form = page.locator('.task-follow-up-form[data-task-form="follow-up"]');
  const stop = form.getByRole("button", { name: "Stop current turn", exact: true });
  await stop.click();
  await expect.poll(() => requests).toBe(1);
  await page.evaluate((message) => {
    window.__caffoldTaskSse.source(message.threadId).emit("task-state", message);
  }, {
    threadId: running.threadId, revision: 2, provider: running.provider,
    task: { ...running.task, title: "Second turn", activeTurn: { id: "two", startedAtMs: 2 } },
  });
  await expect(page.getByRole("heading", { name: "Second turn" })).toBeVisible();
  await stop.click();
  await expect.poll(() => requests).toBe(2);
  try {
    firstReply();
    await expect(form.getByRole("textbox", { name: "Follow-up prompt" })).toHaveValue("First turn's message");
    await expect(form).toHaveAttribute("aria-busy", "true");
    await expect(stop).toBeDisabled();
    await expect(page.getByRole("heading", { name: "Second turn" })).toBeVisible();
  } finally {
    secondReply();
  }
  await expect(form.getByRole("button", { name: "Send prompt", exact: true })).toBeEnabled();
});

test("returning to a Task retires the Stop from its earlier visit", { tag: "@server-changes" }, async ({ page }) => {
  await installTaskApiFixture(page);
  const first = taskDetailFixture({ running: true });
  const other = taskDetailFixture();
  other.threadId = "other";
  other.task = { ...other.task, threadId: "other", id: "other", title: "Other Task" };
  await page.route("**/api/tasks", (route) =>
    route.fulfill({ json: activeTaskProjection([first.task, other.task]) }),
  );
  await page.route("**/api/tasks/thread-1", (route) => route.fulfill({ json: first }));
  await page.route("**/api/tasks/other", (route) => route.fulfill({ json: other }));
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const started = page.waitForRequest("**/api/tasks/thread-1/interrupt*");
  await page.route("**/api/tasks/thread-1/interrupt*", async (route) => {
    await gate;
    return route.fulfill({ json: {
      ...first, revision: first.revision + 1,
      task: { ...first.task, title: "Answer from previous visit" },
      cancelledPrompts: [{ prompt: "Earlier visit" }],
    } });
  });
  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, first);
  const form = page.locator('.task-follow-up-form[data-task-form="follow-up"]');
  await expect(form.getByRole("button", { name: "Stop current turn", exact: true })).toBeEnabled();
  // Await the completed action before checking that its reply had no effect.
  const finished = page.locator("caffold-task-detail").evaluate((detail) => detail.interruptSelectedTask());
  await started;
  await expect(form).toHaveAttribute("aria-busy", "true");
  const list = page.locator("caffold-task-navigator");
  await list.locator('.task-row[data-thread-id="other"]').click();
  await emitTaskDetailBootstrap(page, other);
  await expect(page.getByRole("heading", { name: "Other Task" })).toBeVisible();
  await list.locator('.task-row[data-thread-id="thread-1"]').click();
  await emitTaskDetailBootstrap(page, first);
  const prompt = form.getByRole("textbox", { name: "Follow-up prompt" });
  await prompt.fill("Draft on this visit");
  release();
  await finished;
  await expect(prompt).toHaveValue("Draft on this visit");
  await expect(page.getByRole("heading", { name: "Running task" })).toBeVisible();
  await expect(form.getByRole("button", { name: "Send prompt", exact: true })).toBeEnabled();
});

test("the open Task receives its Stop reply while Review is showing", { tag: "@server-changes" }, async ({ page }) => {
  await installTaskApiFixture(page);
  const running = taskDetailFixture({ running: true });
  await page.route("**/api/tasks", (route) => route.fulfill({ json: activeTaskProjection([running.task]) }));
  await page.route("**/api/tasks/thread-1", (route) => route.fulfill({ json: running }));
  const stopped = taskDetailFixture();
  stopped.revision = 2;
  stopped.task.title = "Stopped in Review";
  let releaseStop;
  const gate = new Promise((resolve) => { releaseStop = resolve; });
  await page.route("**/api/tasks/thread-1/interrupt*", async (route) => {
    await gate;
    return route.fulfill({ json: { ...stopped, cancelledPrompts: [{ prompt: "Try again" }] } });
  });

  await page.goto("/tasks/thread-1");
  await emitTaskDetailBootstrap(page, running);
  const form = page.locator(".task-follow-up-form");
  const prompt = form.getByRole("textbox", { name: "Follow-up prompt" });
  const started = page.waitForRequest("**/api/tasks/thread-1/interrupt*");
  await form.getByRole("button", { name: "Stop current turn" }).click();
  await started;
  await prompt.fill("My draft");
  const review = page.locator("caffold-task-review");
  try {
    await page.getByRole("button", { name: "Review", exact: true }).click();
    await expect(review).toBeVisible();
  } finally {
    releaseStop();
  }
  await expect(page.getByRole("heading", { name: "Stopped in Review" })).toBeVisible();
  await expect(review).toBeVisible();
  await page.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(prompt).toHaveValue("Try again\n\nMy draft");
  await expect(form.getByRole("button", { name: "Send prompt" })).toBeEnabled();
});

test("switching Tasks never publishes the previous Task's provider or access with an empty subject", { tag: "@server-changes" }, async ({ page }) => {
  await installTaskApiFixture(page);
  const first = taskDetailFixture();
  first.workspaceAccess = { mode: "readOnly", ownerTaskId: "owner" };
  const second = taskDetailFixture();
  second.threadId = "other";
  second.provider = "claude";
  second.workspaceAccess = { mode: "readWrite" };
  second.task = { ...second.task, id: "other", threadId: "other", title: "Next Task" };
  await page.route("**/api/tasks", (route) => route.fulfill({ json: activeTaskProjection([first.task, second.task]) }));
  await page.route("**/api/tasks/thread-1", (route) => route.fulfill({ json: first }));
  await page.route("**/api/tasks/other", (route) => route.fulfill({ json: second }));
  await page.goto("/tasks/thread-1");
  await emitTaskDetailBootstrap(page, first);
  await expect(page.getByRole("link", { name: "Open the current Task" })).toBeVisible();

  const snapshots = await page.locator("caffold-task-detail").evaluateHandle((host) => {
    const published = [];
    host.addEventListener("caffold:task-subject-snapshot", ({ detail }) => {
      published.push({
        threadId: detail.threadId,
        taskId: detail.task?.threadId,
        provider: detail.provider,
        access: detail.workspaceAccess?.mode,
      });
    });
    return published;
  });
  await page.locator('caffold-task-navigator .task-row[data-thread-id="other"]').click();
  await emitTaskDetailBootstrap(page, second);
  await expect(page.getByRole("heading", { name: "Next Task" })).toBeVisible();
  const published = await snapshots.jsonValue();
  expect(published.at(-1)).toEqual({ threadId: "other", taskId: "other", provider: "claude", access: "readWrite" });
  const waiting = published.filter(({ taskId }) => !taskId);
  expect(new Set(waiting.map(({ threadId }) => threadId))).toEqual(new Set(["other"]));
  expect(waiting).not.toContainEqual(expect.objectContaining({ provider: "codex" }));
  expect(waiting).not.toContainEqual(expect.objectContaining({ access: "readOnly" }));
});

test("updates stable detail regions and preserves an active IME composition", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  const detail = taskDetailFixture({
    running: true,
    model: "gpt-test",
    reasoningEffort: "medium",
  });
  const liveEvent = {
    id: "event-live-render-boundary",
    threadId: "thread-1",
    type: "assistant_message",
    summary: "Assistant response",
    payload: {
      turnId: "turn-1",
      text: "Only the conversation changed.",
    },
    position: { anchorMs: 3, index: 0 },
  };
  const stableSiblingEvent = {
    id: "event-stable-sibling",
    threadId: "thread-1",
    type: "assistant_message",
    summary: "Assistant response",
    payload: {
      turnId: "turn-0",
      itemId: "stable-sibling",
      text: "Stable sibling response.",
      phase: "final",
    },
    position: { anchorMs: 5, index: 0 },
  };
  detail.events = [stableSiblingEvent];
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const tasksPage = page.locator("caffold-tasks-page");
  const form = page.locator("caffold-task-detail .task-follow-up-form");
  const prompt = form.locator('textarea[name="prompt"]');
  // The regions this test keeps hold of, each found in the root it is drawn
  // in: the summary heading, the conversation, the prompt, and two messages.
  const regions = () =>
    elementHandles(tasksPage, [
      "caffold-task-detail-summary .task-detail-heading > h2",
      ".task-conversation-scroll",
      'caffold-task-detail .task-follow-up-form textarea[name="prompt"]',
      '.task-message[data-event-id="event-live-render-boundary"], .task-assistant-message[data-event-id="event-live-render-boundary"]',
      '.task-message[data-event-id="event-stable-sibling"], .task-assistant-message[data-event-id="event-stable-sibling"]',
    ]);
  const messageOrder = () =>
    tasksPage
      .locator(".task-message[data-event-id], .task-assistant-message[data-event-id]")
      .evaluateAll((messages) => messages.map((message) => message.dataset.eventId));
  await expect(form.locator(".task-model-button")).toContainText("Test");
  await expect(form.locator(".task-permission-button")).toContainText(
    "Auto review",
  );
  await expect
    .poll(() => page.evaluate(() => Boolean(window.__taskDetailSource)))
    .toBe(true);

  await prompt.focus();
  const [summaryHeading, conversationScroller] = await regions();
  await prompt.evaluate((textarea, nodes) => {
    textarea.dispatchEvent(
      new CompositionEvent("compositionstart", {
        bubbles: true,
        composed: true,
        data: "ㅎ",
      }),
    );
    textarea.value = "한";
    textarea.setSelectionRange(1, 1);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    window.__detailRegionNodes = { ...nodes, prompt: textarea };
  }, { summaryHeading, conversationScroller });

  await page.evaluate((event) => {
    window.__taskDetailSource.emit("task-event", {
      threadId: "thread-1",
      revision: 2,
      eventRevision: 2,
      event,
    });
  }, liveEvent);

  await expect(tasksPage).toContainText("Only the conversation changed.");
  await expect(tasksPage).toContainText("Stable sibling response.");
  await page.evaluate((event) => {
    window.__taskDetailSource.emit("task-event", {
      threadId: "thread-1",
      revision: 99,
      eventRevision: 2,
      event: {
        ...event,
        summary: "Duplicate delta must be ignored",
        payload: {
          ...event.payload,
          text: "Duplicate delta must be ignored.",
        },
      },
    });
  }, liveEvent);
  await expect(tasksPage).not.toContainText("Duplicate delta must be ignored");
  await expect(
    tasksPage.locator('.task-assistant-message[data-event-id="event-live-render-boundary"]'),
  ).toContainText("Only the conversation changed.");
  expect(
    await page.evaluate(([summaryHeading, conversationScroller, prompt]) => {
      const nodes = window.__detailRegionNodes;
      let focused = document.activeElement;
      while (focused?.shadowRoot?.activeElement) {
        focused = focused.shadowRoot.activeElement;
      }
      return {
        summaryPreserved: summaryHeading === nodes.summaryHeading,
        conversationPreserved: conversationScroller === nodes.conversationScroller,
        promptPreserved: prompt === nodes.prompt,
        promptValue: nodes.prompt.value,
        promptFocused: focused === nodes.prompt,
      };
    }, await regions()),
  ).toEqual({
    summaryPreserved: true,
    conversationPreserved: true,
    promptPreserved: true,
    promptValue: "한",
    promptFocused: true,
  });

  await page.evaluate(([nodes, order]) => {
    const [summaryHeading, conversationScroller, prompt, message, siblingMessage] = nodes;
    window.__detailRegionNodes = {
      summaryHeading,
      conversationScroller,
      message,
      siblingMessage,
      prompt,
    };
    window.__detailRegionOrderBefore = order;
  }, [await regions(), await messageOrder()]);
  await page.evaluate((nextDetail) => {
    window.__taskDetailSource.emit("task-sync", {
      threadId: "thread-1",
      revision: nextDetail.revision,
      detail: nextDetail,
      reason: "equivalent-canonical-detail",
    });
  }, {
    ...detail,
    revision: 3,
    eventRevision: 2,
    task: { ...detail.task },
    events: [
      stableSiblingEvent,
      {
        ...liveEvent,
        position: { anchorMs: 6, index: 1 },
      },
    ],
  });
  expect(
    await page.evaluate(([nodes, orderAfter]) => {
      const [summaryHeading, conversationScroller, prompt, message, siblingMessage] = nodes;
      const before = window.__detailRegionNodes;
      return {
        summaryPreserved: summaryHeading === before.summaryHeading,
        conversationPreserved: conversationScroller === before.conversationScroller,
        messagePreserved: message === before.message,
        siblingMessagePreserved: siblingMessage === before.siblingMessage,
        orderBefore: window.__detailRegionOrderBefore,
        orderAfter,
        promptPreserved: prompt === before.prompt,
      };
    }, [await regions(), await messageOrder()]),
  ).toEqual({
    summaryPreserved: true,
    conversationPreserved: true,
    messagePreserved: true,
    siblingMessagePreserved: true,
    orderBefore: ["event-live-render-boundary", "event-stable-sibling"],
    orderAfter: ["event-stable-sibling", "event-live-render-boundary"],
    promptPreserved: true,
  });

  const completedDetail = {
    ...detail,
    revision: 4,
    eventRevision: 2,
    task: {
      ...detail.task,
      ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
      updatedMs: 4,
      recencyMs: 4,
    },
    events: [liveEvent],
  };
  await page.evaluate((nextDetail) => {
    window.__taskDetailSource.emit("task-sync", {
      threadId: "thread-1",
      revision: nextDetail.revision,
      detail: nextDetail,
      reason: "composition-boundary",
    });
  }, completedDetail);

  await expect(
    tasksPage.getByRole("button", { name: "Task details, idle" }),
  ).toBeVisible();
  const followUpComposer = page.locator(
    "caffold-task-detail .task-follow-up-composer-slot > caffold-task-composer",
  );
  expect(
    await followUpComposer.evaluate((composer) => ({
      promptPreserved:
        composer.shadowRoot.querySelector('.task-follow-up-form textarea[name="prompt"]') ===
        window.__detailRegionNodes.prompt,
      renderDeferred: composer.drewWhileComposing,
    })),
  ).toEqual({ promptPreserved: true, renderDeferred: true });
  await expect(prompt).not.toHaveAttribute("dir", "auto");

  await prompt.evaluate((textarea) => {
    textarea.value = "한글";
    textarea.setSelectionRange(2, 2);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.dispatchEvent(
      new CompositionEvent("compositionend", {
        bubbles: true,
        composed: true,
        data: "한글",
      }),
    );
  });

  await expect(prompt).toHaveValue("한글");
  await expect(prompt).toHaveAttribute("dir", "auto");
  await expect(prompt).toBeFocused();
  await expect
    .poll(() =>
      followUpComposer.evaluate(
        (composer) => !composer.compositionActive && !composer.drewWhileComposing,
      ),
    )
    .toBe(true);
});

test("keeps a growing agent message inside the element already rendering it", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  const detail = taskDetailFixture({ running: true });
  const answer = {
    id: "event-growing-answer",
    threadId: "thread-1",
    type: "assistant_message",
    summary: "Assistant response",
    payload: {
      turnId: "turn-1",
      text: "The first half is written.",
    },
    position: { anchorMs: 3, index: 0 },
  };
  detail.events = [answer];
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const tasksPage = page.locator("caffold-tasks-page");
  await expect(tasksPage).toContainText("The first half is written.");
  await expect
    .poll(() => page.evaluate(() => Boolean(window.__taskDetailSource)))
    .toBe(true);
  const growingAnswer = () =>
    elementHandles(tasksPage, [
      '.task-assistant-message[data-event-id="event-growing-answer"]',
      '.task-assistant-message[data-event-id="event-growing-answer"] caffold-task-markdown',
    ]);
  await page.evaluate(([row, markdown]) => {
    window.__growingAnswerNodes = { row, markdown };
  }, await growingAnswer());

  await page.evaluate((event) => {
    window.__taskDetailSource.emit("task-event", {
      threadId: "thread-1",
      revision: 2,
      eventRevision: 2,
      event: {
        ...event,
        payload: {
          ...event.payload,
          text: "The first half is written. The second half follows.",
        },
      },
    });
  }, answer);

  await expect(tasksPage).toContainText("The second half follows.");
  // Longer text is the same message still being written, so the element that
  // parsed the first half keeps parsing rather than being replaced.
  expect(
    await page.evaluate(([row, markdown]) => {
      const nodes = window.__growingAnswerNodes;
      return {
        rowPreserved: row === nodes.row,
        markdownPreserved: markdown === nodes.markdown,
      };
    }, await growingAnswer()),
  ).toEqual({ rowPreserved: true, markdownPreserved: true });
});

test("keeps a folded agent message inside the element already rendering it", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  const detail = taskDetailFixture();
  detail.task.latestTurnStatus = "completed";
  const commentary = {
    id: "event-folded-commentary",
    threadId: "thread-1",
    type: "assistant_message",
    summary: "Assistant response",
    payload: {
      turnId: "turn-1",
      itemId: "commentary",
      text: "Checking the planner diff first.",
    },
    position: { anchorMs: 2, index: 0 },
  };
  const plan = {
    id: "event-folded-plan",
    threadId: "thread-1",
    type: "plan",
    summary: "Plan",
    payload: { turnId: "turn-1", itemId: "plan", text: "Inspect the planner" },
    position: { anchorMs: 3, index: 0 },
  };
  const answer = {
    id: "event-folded-answer",
    threadId: "thread-1",
    type: "assistant_message",
    summary: "Assistant response",
    payload: {
      turnId: "turn-1",
      itemId: "answer",
      text: "The planner diff is clean.",
      phase: "final",
    },
    position: { anchorMs: 4, index: 0 },
  };
  const turnCompleted = {
    id: "event-folded-turn-end",
    threadId: "thread-1",
    type: "turn_completed",
    summary: "Turn completed",
    payload: { turnId: "turn-1", status: "completed" },
    position: { anchorMs: 5, index: 0 },
  };
  detail.events = [commentary, plan, answer, turnCompleted];
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const tasksPage = page.locator("caffold-tasks-page");
  const foldedMarkdown =
    '.task-work-details-item[data-event-type="assistant_message"] caffold-task-markdown';
  await expect(tasksPage.locator(foldedMarkdown)).toHaveCount(1);
  await expect
    .poll(() => page.evaluate(() => Boolean(window.__taskDetailSource)))
    .toBe(true);
  await page.evaluate((selector) => {
    window.__foldedCommentaryMarkdown = document.querySelector(selector);
  }, foldedMarkdown);

  await page.evaluate((event) => {
    window.__taskDetailSource.emit("task-event", {
      threadId: "thread-1",
      revision: 2,
      eventRevision: 2,
      event: {
        ...event,
        payload: { ...event.payload, text: "Inspect the planner and its tests" },
      },
    });
  }, plan);

  // Redrawing the work details for a neighbouring item leaves the message
  // where it is, so what already parsed does not parse again.
  await expect(
    tasksPage.locator('.task-work-details-item[data-event-type="plan"]'),
  ).toContainText("Inspect the planner and its tests");
  expect(
    await page.evaluate(
      (selector) =>
        document.querySelector(selector) === window.__foldedCommentaryMarkdown,
      foldedMarkdown,
    ),
  ).toBe(true);
});

test("keeps the managed header and Archive escape hatch when canonical Detail disappears", { tag: "@all-viewports" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  const cachedTask = taskDetailFixture().task;
  const archivedTask = {
    ...cachedTask,
    conversationAvailable: false,
    preview: "Conversation unavailable",
    threadStatus: { type: "notLoaded" },
  };
  let activeTasks = [cachedTask];
  let archivedTasks = [];
  const loadingDetail = {
    threadId: "thread-1",
    syncState: "loading",
    revision: 0,
    eventRevision: 0,
    task: null,
    events: [],
    eventsPage: { nextCursor: null },
    pendingApprovals: [],
    eventsRange: null,
    historyLoading: true,
  };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection(activeTasks) }),
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: archivedTasks, nextCursor: null } }),
  );
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: loadingDetail }),
  );
  await page.route("**/api/tasks/thread-1/archive", (route) => {
    activeTasks = [];
    archivedTasks = [archivedTask];
    return route.fulfill({ json: archivedTask });
  });

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, loadingDetail);
  const loadingMessage = page.getByText("Loading conversation…");
  await expect(loadingMessage).toBeVisible();
  const loadingClearance = await loadingMessage.evaluate((message, close) => {
    const closeBounds = close.getBoundingClientRect();
    const textRange = document.createRange();
    textRange.selectNodeContents(message);
    return {
      closeVisible:
        getComputedStyle(close).display !== "none" && closeBounds.width > 0,
      closeRight: closeBounds.right,
      textLeft: textRange.getBoundingClientRect().left,
    };
  }, await page.locator(".task-workspace-back").elementHandle());
  if (loadingClearance.closeVisible) {
    expect(loadingClearance.textLeft).toBeGreaterThanOrEqual(
      loadingClearance.closeRight + 4,
    );
  }
  await expect(
    page.locator("caffold-task-detail-summary .task-detail-heading > h2"),
  ).toHaveText("New task");
  await expect(
    page.getByRole("button", { name: "Task details, unavailable" }),
  ).toBeVisible();
  await expect(page.locator(".task-detail")).toHaveCount(0);

  const detail = taskDetailFixture();
  detail.revision = 2;
  await page.evaluate((detail) => {
    window.__taskDetailSource.emit("task-sync", {
      threadId: detail.threadId,
      revision: detail.revision,
      detail,
      reason: "canonical-bootstrap",
    });
  }, detail);

  await expect(page.getByRole("heading", { name: "New task" })).toBeVisible();
  await expect(page.getByText("Loading conversation…")).toBeHidden();

  await page.evaluate(() => {
    const message = {
      threadId: "thread-1",
      revision: 3,
      detail: {
        threadId: "thread-1",
        syncState: "loading",
        revision: 3,
        eventRevision: 1,
        task: null,
        events: [],
        eventsPage: { nextCursor: null },
        pendingApprovals: [],
        eventsRange: null,
        historyLoading: true,
      },
      reason: "canonical-source-error",
      error: "Codex app-server is unavailable",
    };
    window.__taskDetailSource.emit("task-sync", message);
    window.__taskListSource.emit("task-sync", {
      threadId: message.threadId,
      revision: message.revision,
      task: null,
    });
  });

  await expect(
    page.getByText("Task details are temporarily unavailable."),
  ).toBeVisible();
  await expect(
    page.locator(".task-detail-error-message"),
  ).toHaveText("Codex app-server is unavailable");
  await expect(
    page.locator("caffold-task-detail-summary .task-detail-heading > h2"),
  ).toHaveText("New task");
  await expect(page.locator(".task-detail")).toHaveCount(1);
  await expect(page.locator(".task-detail")).toBeHidden();
  await expect(page.locator(".task-status-chip")).toHaveCount(0);
  await expect(
    page.locator('.task-list-section[data-task-section="managed"]'),
  ).not.toContainText("Codex app-server is unavailable");
  await expect(
    page.locator('.task-row[data-thread-id="thread-1"]'),
  ).toHaveCount(1);
  await expect(
    page.locator('[data-task-action="retry-task-detail"]'),
  ).toHaveCount(1);
  await expect(
    page.locator(
      '.task-list-section[data-task-section="managed"] [data-task-action="retry-task-list"]',
    ),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Task details" }).click();
  await expect(
    page.locator('.task-detail-popover [data-task-info-field="location"]'),
  ).toHaveCount(0);
  const archiveButton = page.getByRole("button", { name: "Archive task" });
  await expect(archiveButton).toBeEnabled();
  await expect(page.getByRole("button", { name: "Fork task" })).toBeDisabled();

  const archiveRequest = page.waitForRequest((request) =>
    request.method() === "POST" &&
    new URL(request.url()).pathname === "/api/tasks/thread-1/archive"
  );
  await archiveButton.click();
  await archiveRequest;

  await expect(page).toHaveURL("/");
  await expect(
    page.locator('.task-row[data-thread-id="thread-1"]'),
  ).toHaveCount(0);
  await expect(
    page.locator('.task-archived-row[data-thread-id="thread-1"]'),
  ).toContainText("New task");
});

test("recovers task detail and prompt submission across bootstrap races", { tag: "@server-changes" }, async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: { register: () => Promise.resolve() },
    });
    window.__detailRaceLiveAvailable =
      sessionStorage.getItem("detailRaceLiveUnavailable") !== "true";
  });
  await installEventSourceMock(page, {
    detailAvailabilityKey: "__detailRaceLiveAvailable",
  });
  await mockAgentModels(page);

  const now = 1_767_300_100_000;
  const taskRecord = (threadId, title) => ({
    id: threadId,
    threadId,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title,
    preview: `${title} response`,
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    worktree: null,
    createdMs: now,
    updatedMs: now,
    recencyMs: now,
    lastEventSummary: `${title} response`,
  });
  const detailFor = (task, revision, response) => ({
    threadId: task.threadId,
    syncState: "ready",
    revision,
    eventRevision: revision,
    task,
    events: [
      {
        id: `${task.threadId}_assistant`,
        threadId: task.threadId,
        type: "assistant_message",
        summary: "Assistant response",
        payload: { turnId: `${task.threadId}_turn`, text: response },
        position: { anchorMs: now, index: 0 },
      },
    ],
    eventsPage: { nextCursor: null },
    pendingApprovals: [],
    eventsRange: { from: null, to: null },
    historyLoading: false,
  });
  const taskBeforeFailure = taskRecord(
    "thread_sync_before_failure",
    "Sync before request failure",
  );
  const taskAfterFailure = taskRecord(
    "thread_sync_after_failure",
    "Sync after request failure",
  );
  const detailBeforeFailure = detailFor(
    taskBeforeFailure,
    2,
    "The stream arrived before the failed request.",
  );
  const detailAfterFailure = detailFor(
    taskAfterFailure,
    2,
    "The REST fallback kept the Task readable.",
  );
  const recoveredDetail = detailFor(
    taskAfterFailure,
    1,
    "The stream recovered after the REST fallback.",
  );

  const detailRequests = new Map();
  const submittedPrompts = [];

  await page.route("**/api/tasks**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const segments = url.pathname.split("/").filter(Boolean);
    if (request.method() === "GET" && segments.length === 2) {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(
          activeTaskProjection([taskBeforeFailure, taskAfterFailure]),
        ),
      });
    }
    if (
      request.method() === "GET" &&
      segments.length === 3 &&
      [taskBeforeFailure.threadId, taskAfterFailure.threadId].includes(segments[2])
    ) {
      const threadId = segments[2];
      detailRequests.set(threadId, (detailRequests.get(threadId) ?? 0) + 1);
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(
          threadId === taskAfterFailure.threadId
            ? detailAfterFailure
            : detailBeforeFailure,
        ),
      });
    }
    if (
      request.method() === "POST" &&
      segments.length === 4 &&
      segments[3] === "prompts"
    ) {
      const body = request.postDataJSON();
      submittedPrompts.push({ threadId: segments[2], prompt: body.prompt });
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          threadId: segments[2],
          turnId: `${segments[2]}_follow_up`,
          userMessageId: `${segments[2]}_message_follow_up`,
          steered: false,
        }),
      });
    }
    return route.continue();
  });

  const emitTaskSync = async (threadId, detail) => {
    await expect
      .poll(() =>
        page.evaluate(
          (id) => Boolean(window.__caffoldTaskSse.source(id)),
          threadId,
        ),
      )
      .toBe(true);
    await page.evaluate(({ threadId, detail }) => {
      const source = window.__caffoldTaskSse.source(threadId);
      window.__caffoldTaskSse.open(source);
      source.emit("task-sync", {
        threadId,
        revision: detail.revision,
        detail,
        reason: "stream-bootstrap",
      });
    }, { threadId, detail });
  };

  await page.goto(`/tasks/${taskBeforeFailure.threadId}?cwd=src`);
  const tasksPage = page.locator("caffold-tasks-page");
  await emitTaskSync(taskBeforeFailure.threadId, detailBeforeFailure);
  await expect(tasksPage).toContainText(
    "The stream arrived before the failed request.",
  );
  expect(detailRequests.get(taskBeforeFailure.threadId) ?? 0).toBe(0);

  let form = tasksPage.locator(".task-follow-up-form");
  let prompt = form.locator('textarea[name="prompt"]');
  await prompt.fill("Submitted after the delayed failure");
  await form.locator(".task-primary-action-button").click();
  await expect.poll(() => submittedPrompts).toEqual([
    {
      threadId: taskBeforeFailure.threadId,
      prompt: "Submitted after the delayed failure",
    },
  ]);

  await page.evaluate(() => {
    sessionStorage.setItem("detailRaceLiveUnavailable", "true");
  });
  await page.goto(`/tasks/${taskAfterFailure.threadId}?cwd=src`);
  await expect(tasksPage).toContainText(
    "The REST fallback kept the Task readable.",
  );
  expect(detailRequests.get(taskAfterFailure.threadId)).toBe(1);
  const unavailable = page.locator(
    '.app-foreground-recovery[data-recovery-state="unavailable"]',
  );
  await expect(unavailable).toBeVisible();

  await page.evaluate(() => {
    sessionStorage.removeItem("detailRaceLiveUnavailable");
    window.__detailRaceLiveAvailable = true;
  });
  await unavailable.getByRole("button", { name: "Retry" }).click();
  await emitTaskSync(taskAfterFailure.threadId, recoveredDetail);
  await expect(tasksPage).toContainText(
    "The stream recovered after the REST fallback.",
  );
  await expect(tasksPage).not.toContainText(
    "The stream arrived before the failed request.",
  );
  await expect(unavailable).toBeHidden();
  expect(detailRequests.get(taskAfterFailure.threadId)).toBe(1);

  form = tasksPage.locator(".task-follow-up-form");
  prompt = form.locator('textarea[name="prompt"]');
  await prompt.fill("Submitted after stream recovery");
  await expect(form.locator(".task-primary-action-button")).toBeEnabled();
  await prompt.press("Enter");
  await expect.poll(() => submittedPrompts).toEqual([
    {
      threadId: taskBeforeFailure.threadId,
      prompt: "Submitted after the delayed failure",
    },
    {
      threadId: taskAfterFailure.threadId,
      prompt: "Submitted after stream recovery",
    },
  ]);
});
test("keeps task context and retries after an initial detail timeout", { tag: "@server-changes" }, async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.EventSource = class MockEventSource {
      constructor() {
        throw new Error("EventSource is unavailable in this fixture");
      }
    };
  });
  await mockAgentModels(page);
  const threadId = "thread_detail_timeout_fixture";
  const now = 1_767_200_000_000;
  const task = {
    id: threadId,
    threadId,
    ...canonicalTaskState("idle"),
    title: "Recover delayed task detail",
    preview: "Canonical task summary",
    cwd: "src",
    relativeCwd: "",
    createdMs: now,
    updatedMs: now,
    recencyMs: now,
    lastEventSummary: "Canonical task summary",
  };
  let detailRequests = 0;

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection([task])),
    }),
  );
  await page.route(/\/api\/tasks\/thread_detail_timeout_fixture(?:\?|$)/, (route) => {
    detailRequests += 1;
    if (detailRequests === 1) {
      return route.fulfill({
        status: 504,
        contentType: "application/json",
        body: JSON.stringify({ error: "Codex app-server request timed out." }),
      });
    }
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        threadId,
        syncState: "ready",
        revision: 2,
        eventRevision: 2,
        task,
        events: [
          {
            id: "event_recovered",
            threadId,
            type: "assistant_message",
            summary: "Assistant response",
            payload: { text: "Recovered canonical response." },
            position: { anchorMs: now, index: 0 },
          },
        ],
        eventsPage: { nextCursor: null },
        eventsRange: { from: null, to: null },
        pendingApprovals: [],
      }),
    });
  });

  await page.goto(`/tasks/${threadId}?cwd=src`);
  const tasksPage = page.locator("caffold-tasks-page");
  const taskNavigator = page.locator("caffold-task-navigator");
  await expect(tasksPage.locator(".task-detail-load-error")).toContainText(
    "Task details are temporarily unavailable.",
  );
  await expect(tasksPage.locator(".task-detail-load-error")).toContainText(
    "Codex app-server request timed out.",
  );
  await expect(taskNavigator).toContainText("Recover delayed task detail");
  await expect.poll(() => workspaceTargets(page, `task:${threadId}:`))
    .toContainEqual(["load-error", "Retry"]);

  await tasksPage.locator('[data-task-action="retry-task-detail"]').click();
  await expect.poll(() => detailRequests).toBe(2);
  await expect(tasksPage).toContainText("Recovered canonical response.");
  await expect(tasksPage.locator(".task-detail-load-error")).toHaveCount(0);
});
test("preserves stable detail children through another task load failure", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    window.__stableDetailLiveAvailable = true;
  });
  await installTaskApiFixture(page, {
    detailAvailabilityKey: "__stableDetailLiveAvailable",
  });
  await page.unroute("**/api/tasks");

  const now = Date.now();
  const makeDetail = (threadId, title, { running = false } = {}) => {
    const detail = taskDetailFixture({
      running,
      model: "gpt-test",
      reasoningEffort: "medium",
    });
    detail.threadId = threadId;
    detail.task = {
      ...detail.task,
      id: threadId,
      threadId,
      title,
      preview: `${title} preview`,
      cwd: "src",
      cwdPath: "src",
      createdMs: now,
      updatedMs: now,
      recencyMs: now,
      activeTurn: running
        ? { id: `${threadId}-turn`, startedAtMs: now - 5_000 }
        : null,
    };
    detail.events = [
      {
        id: `${threadId}-assistant`,
        threadId,
        type: "assistant_message",
        summary: "Assistant response",
        payload: {
          turnId: `${threadId}-turn`,
          text: `${title} canonical response.`,
        },
        position: { anchorMs: now, index: 0 },
      },
    ];
    return detail;
  };
  const detailA = makeDetail("thread-stable-a", "Stable task A", {
    running: true,
  });
  const detailB = makeDetail("thread-stable-b", "Recover task B");
  let taskBRequests = 0;

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      json: activeTaskProjection([detailB.task, detailA.task]),
    }),
  );
  await page.route(/\/api\/tasks\/thread-stable-a(?:\?|$)/, (route) =>
    route.fulfill({ json: detailA }),
  );
  await page.route(/\/api\/tasks\/thread-stable-b(?:\?|$)/, (route) => {
    taskBRequests += 1;
    return taskBRequests === 1
      ? route.fulfill({
          status: 504,
          json: { error: "Codex app-server request timed out." },
        })
      : route.fulfill({ json: detailB });
  });

  await page.goto("/tasks/thread-stable-a?cwd=src");
  const tasksPage = page.locator("caffold-tasks-page");
  const taskNavigator = page.locator("caffold-task-navigator");
  await emitTaskDetailBootstrap(page, detailA);
  await expect(tasksPage).toContainText("Stable task A canonical response.");
  const prompt = tasksPage.getByRole("textbox", { name: "Follow-up prompt" });
  await prompt.fill("Draft retained for task A");
  await tasksPage.getByRole("button", { name: "Review", exact: true }).click();
  const review = tasksPage.locator("caffold-task-review");
  await expect(review).toBeVisible();
  const retainedReview = await review.elementHandle();
  await tasksPage.getByRole("button", { name: "Conversation", exact: true }).click();
  await tasksPage.locator("caffold-task-conversation").evaluate((element) => {
    element.dataset.stableChild = "conversation";
  });
  const retainedComposer = await tasksPage.locator("caffold-task-follow-up-composer-dock caffold-task-composer").elementHandle();
  await retainedComposer.evaluate((element) => { element.dataset.stableChild = "composer"; });
  const conversation = tasksPage.locator(
    '[data-stable-child="conversation"]',
  );
  await conversation.evaluate((element) => {
    window.__stableTaskActiveTurn = element.shadowRoot.querySelector(
      "caffold-task-active-turn",
    );
  });
  await expect
    .poll(() =>
      page.evaluate(() => Boolean(window.__stableTaskActiveTurn?.clockTimer)),
    )
    .toBe(true);

  await page.evaluate(() => {
    window.__stableDetailLiveAvailable = false;
  });

  await taskNavigator
    .locator('.task-row[data-thread-id="thread-stable-b"]')
    .click();
  await expect(tasksPage.locator(".task-detail-load-error")).toContainText(
    "Codex app-server request timed out.",
  );
  await expect(conversation).toHaveCount(1);
  await expect.poll(() => retainedComposer.evaluate((element) => element.isConnected)).toBe(false);
  await expect.poll(() => retainedReview.evaluate((element) => element.isConnected)).toBe(false);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const activeTurn = window.__stableTaskActiveTurn;
        return activeTurn?.clockTimer === null && !activeTurn.isConnected;
      }),
    )
    .toBe(true);

  await tasksPage.locator('[data-task-action="retry-task-detail"]').click();
  await expect.poll(() => taskBRequests).toBe(2);
  await expect(tasksPage).toContainText("Recover task B canonical response.");
  await expect(conversation).toBeVisible();

  await page.evaluate(() => {
    window.__stableDetailLiveAvailable = true;
  });
  await taskNavigator
    .locator('.task-row[data-thread-id="thread-stable-a"]')
    .click();
  await emitTaskDetailBootstrap(page, detailA);
  await expect(tasksPage).toContainText("Stable task A canonical response.");
  await expect(prompt).toHaveValue("Draft retained for task A");
  await expect(
    tasksPage.locator('[data-stable-child="composer"]'),
  ).toHaveCount(1);
  await tasksPage.getByRole("button", { name: "Review", exact: true }).click();
  await expect(review).toBeVisible();
  expect(await review.evaluate((element, retained) => element === retained, retainedReview)).toBe(true);
});
test("keeps prompt, interrupt, and approval request errors with their owning controls", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  const detail = taskDetailFixture({
    running: true,
    model: "gpt-test",
    reasoningEffort: "medium",
  });
  detail.events = [
    {
      id: "event-request-error-approval",
      threadId: detail.threadId,
      type: "approval_requested",
      summary: "Approval requested",
      payload: {
        turnId: detail.task.activeTurn.id,
        approvalId: "approval-request-error",
        title: "Command approval requested",
        reason: "Run the regression tests",
        command: "cargo test",
        cwd: "src",
        decisions: ["allow", "deny"],
      },
      position: { anchorMs: Date.now(), index: 0 },
    },
  ];
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );
  await page.route("**/api/tasks/thread-1/interrupt*", (route) =>
    route.fulfill({
      status: 503,
      json: {
        error: {
          code: "interrupt_failed",
          message: "Interrupt failed by fixture.",
        },
      },
    }),
  );
  await page.route(
    "**/api/tasks/thread-1/approvals/approval-request-error",
    (route) =>
      route.fulfill({
        status: 409,
        json: {
          error: {
            code: "approval_failed",
            message: "Approval failed by fixture.",
          },
        },
      }),
  );
  await page.route("**/api/tasks/thread-1/prompts", (route) =>
    route.fulfill({
      status: 422,
      json: {
        error: {
          code: "prompt_rejected",
          message: "Prompt rejected by fixture.",
        },
      },
    }),
  );

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const tasksPage = page.locator("caffold-tasks-page");
  const interruptError = tasksPage.locator(".task-composer-interrupt-error");
  const approvalCard = tasksPage.locator(
    '.task-approval-card:has([data-approval-id="approval-request-error"])',
  );
  const approvalError = approvalCard.locator(".task-approval-error");
  const composerError = tasksPage.locator(".task-composer-request-error");

  await tasksPage
    .getByRole("button", { name: "Stop current turn", exact: true })
    .click();
  await expect(interruptError).toHaveText("Interrupt failed by fixture.");
  await expect(approvalError).toBeHidden();
  await expect(composerError).toHaveCount(0);

  await activateActionHint(page, /Allow$/);
  await expect(approvalError).toHaveText("Approval failed by fixture.");
  await expect(interruptError).toHaveText("Interrupt failed by fixture.");
  await expect(composerError).toHaveCount(0);

  const composer = tasksPage.locator(".task-follow-up-form");
  await composer
    .getByRole("textbox", { name: "Follow-up prompt" })
    .fill("Keep prompt errors in this composer");
  await composer.locator(".task-primary-action-button").click();
  await expect(composerError).toHaveText("Prompt rejected by fixture.");
  await expect(interruptError).toHaveText("Interrupt failed by fixture.");
  await expect(approvalError).toHaveText("Approval failed by fixture.");

  const ownedErrors = await page.locator("caffold-task-detail").evaluate((detail, [summary, conversation, composer]) => {
    return {
      detailErrorFields: ["error", "interruptError", "approvalErrors"].filter(
        (field) => Object.hasOwn(detail, field),
      ),
      summaryOwnsInterruptError: Object.hasOwn(summary, "interruptError"),
      interrupt: composer.context.interruptError,
      conversationOwnsApprovalErrors: Object.hasOwn(conversation, "approvalErrors"),
      approval: conversation.shadowRoot.querySelector("caffold-task-approval").errorMessage,
      prompt: composer.context.requestError.message,
    };
  }, await elementHandles(tasksPage, [
    "caffold-task-detail-summary", "caffold-task-conversation",
    "caffold-task-follow-up-composer-dock caffold-task-composer",
  ]));
  expect(ownedErrors).toEqual({
    detailErrorFields: [],
    summaryOwnsInterruptError: false,
    interrupt: "Interrupt failed by fixture.",
    conversationOwnsApprovalErrors: false,
    approval: "Approval failed by fixture.",
    prompt: "Prompt rejected by fixture.",
  });
});

test("canonical stream sync clears errors but waits for the prompt response identity", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  await installTaskApiFixture(page);
  const promptText = "Reconcile this prompt from the canonical refresh";
  const initialDetail = taskDetailFixture({
    model: "gpt-test",
    reasoningEffort: "medium",
  });
  initialDetail.eventsPage = { nextCursor: "older-matching-prompt" };
  let releasePrompt;
  const promptGate = new Promise((resolve) => {
    releasePrompt = resolve;
  });

  await page.route(/\/api\/tasks\/thread-1(?:\?|$)/, (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    if (cursor === "older-matching-prompt") {
      return route.fulfill({
        json: {
          ...initialDetail,
          revision: 2,
          events: [
            {
              id: "event-older-matching-prompt",
              threadId: "thread-1",
              type: "user_message",
              summary: "User prompt",
              payload: {
                turnId: "turn-older-matching-prompt",
                text: promptText,
              },
              position: { anchorMs: 1, index: 0 },
            },
          ],
          eventsPage: { nextCursor: null },
          eventsRange: { from: null, to: null },
        },
      });
    }
    return route.fulfill({ json: initialDetail });
  });
  await page.route("**/api/tasks/thread-1/prompts", async (route) => {
    await promptGate;
    return route.fulfill({
      json: {
        threadId: "thread-1",
        turnId: "turn-refresh-reconciled",
        userMessageId: "message-refresh-reconciled",
        steered: false,
      },
    });
  });

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, initialDetail);
  const tasksPage = page.locator("caffold-tasks-page");
  const pendingMessage = tasksPage.locator('caffold-task-user-message[data-delivery-state="sending"]');
  const composer = tasksPage.locator(".task-follow-up-form");
  await composer
    .getByRole("textbox", { name: "Follow-up prompt" })
    .fill(promptText);
  await composer.locator(".task-primary-action-button").click();
  await expect(pendingMessage).toHaveCount(1);
  await expect(composer).toHaveAttribute("aria-busy", "true");

  await tasksPage.getByRole("button", { name: "Load older messages", exact: true }).click();
  await expect(tasksPage.locator('[data-event-id="event-older-matching-prompt"]')).toBeVisible();
  await expect(pendingMessage).toHaveCount(1);
  await expect(composer).toHaveAttribute("aria-busy", "true");

  const unavailableDetail = {
    ...initialDetail,
    revision: 3,
  };
  await page.evaluate((detail) => {
    window.__taskDetailSource.emit("task-sync", {
      threadId: detail.threadId,
      revision: detail.revision,
      detail,
      reason: "canonical-source-error",
      error: "Canonical refresh temporarily failed.",
    });
  }, unavailableDetail);
  await expect(
    tasksPage.locator(".task-detail-load-error-inline"),
  ).toContainText("Canonical refresh temporarily failed.");

  const reconciledDetail = {
    ...initialDetail,
    revision: 4,
    events: [
      {
        id: "event-refresh-canonical-prompt",
        threadId: "thread-1",
        type: "user_message",
        summary: "User prompt",
        payload: {
          turnId: "turn-refresh-reconciled",
          itemId: "message-refresh-reconciled",
          text: promptText,
        },
        position: { anchorMs: Date.now(), index: 0 },
      },
    ],
  };
  await page.evaluate((detail) => {
    window.__taskDetailSource.emit("task-sync", {
      threadId: detail.threadId,
      revision: detail.revision,
      detail,
      reason: "prompt-reconciliation",
    });
  }, reconciledDetail);

  await expect(
    tasksPage.locator(".task-detail-load-error-inline"),
  ).toHaveCount(0);
  await expect(pendingMessage).toHaveCount(1);
  await expect(composer).toHaveAttribute("aria-busy", "true");

  releasePrompt();
  await expect(tasksPage.locator("caffold-task-user-message[data-delivery-state]")).toHaveCount(0);
  await expect(tasksPage.locator('[data-event-id="event-refresh-canonical-prompt"]')).toBeVisible();
  await expect(composer).toHaveAttribute("aria-busy", "false");
});

test("canonical action responses reject foreign tasks and preserve history cursors", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installTaskApiFixture(page);
  const initialDetail = taskDetailFixture({
    running: true,
    model: "gpt-test",
    reasoningEffort: "medium",
  });
  initialDetail.eventsPage = { nextCursor: "older-action-events" };
  let interruptRequests = 0;

  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: initialDetail }),
  );
  await page.route("**/api/tasks/thread-1?*", (route) =>
    route.fulfill({ json: { ...initialDetail, eventsPage: { nextCursor: null } } }),
  );
  await page.route("**/api/tasks/thread-1/interrupt*", (route) => {
    interruptRequests += 1;
    if (interruptRequests === 1) {
      return route.fulfill({
        json: {
          ...initialDetail,
          threadId: "foreign-thread",
          revision: 2,
          task: {
            ...initialDetail.task,
            id: "foreign-thread",
            threadId: "foreign-thread",
            title: "Foreign interrupt response",
          },
          cancelledPrompts: [{ prompt: "Message from the foreign Task" }],
          eventsPage: { nextCursor: null },
          eventsRange: null,
          historyLoading: true,
        },
      });
    }
    return route.fulfill({
      json: {
        ...initialDetail,
        revision: 3,
        task: {
          ...initialDetail.task,
          title: "Canonical interrupt response",
        },
        eventsPage: { nextCursor: null },
        eventsRange: null,
        historyLoading: true,
      },
    });
  });

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, initialDetail);
  const tasksPage = page.locator("caffold-tasks-page");
  await tasksPage
    .getByRole("button", { name: "Stop current turn", exact: true })
    .click();
  await expect.poll(() => interruptRequests).toBe(1);
  await expect(
    tasksPage.getByRole("heading", { name: "Running task" }),
  ).toBeVisible();

  await expect(tasksPage.getByRole("button", { name: "Stop current turn", exact: true })).toBeEnabled();
  await expect(tasksPage.getByRole("textbox", { name: "Follow-up prompt" })).toHaveValue("");
  await tasksPage
    .getByRole("button", { name: "Stop current turn", exact: true })
    .click();
  await expect.poll(() => interruptRequests).toBe(2);
  await expect(
    tasksPage.getByRole("heading", { name: "Canonical interrupt response" }),
  ).toBeVisible();
  const historyRequest = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return url.pathname === "/api/tasks/thread-1" && url.searchParams.has("cursor");
  });
  await tasksPage.getByRole("button", { name: "Load older messages" }).click();
  const cursor = new URL((await historyRequest).url()).searchParams.get("cursor");
  expect(cursor).toBe("older-action-events");
});

test("accepts canonical task detail after stream revisions restart", { tag: "@server-changes" }, async ({ page }) => {
  await installEventSourceMock(page, {
    registryKey: "__taskEventSources",
    autoOpen: true,
  });
  await mockAgentModels(page);

  const threadId = "thread_stream_bootstrap_after_completion";
  const now = 1_767_190_450_000;
  const staleTask = {
    id: threadId,
    threadId,
    ...canonicalTaskState("active", {
      turnId: "turn_initial",
      startedAtMs: now,
      latestTurnStatus: "inProgress",
    }),
    title: "Stream bootstrap regression",
    preview: "Waiting for canonical response",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    createdMs: now,
    updatedMs: now,
    recencyMs: now,
    lastEventSummary: "Working",
  };
  const rawAmbientPrompt = [
    "This block is automatically supplied ambient UI state, not part of the user's request.",
    "## My request for Codex:",
    "Show only the canonical request.",
  ].join("\n");
  const userEvent = {
    id: "event_bootstrap_user_prompt",
    threadId,
    type: "user_message",
    summary: "User prompt",
    payload: {
      turnId: "turn_initial",
      id: "item_bootstrap_user_prompt",
      type: "userMessage",
      content: [{ type: "input_text", text: rawAmbientPrompt }],
    },
    position: { anchorMs: now, index: 0 },
  };
  const staleDetail = {
    revision: 43,
    eventRevision: 43,
    task: staleTask,
    events: [userEvent],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  };
  const canonicalDetail = {
    revision: 1,
    eventRevision: 1,
    task: {
      ...staleTask,
      ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
      preview: "Canonical response arrived before the stream connected.",
      updatedMs: now + 2,
      lastEventSummary: "Canonical response arrived before the stream connected.",
    },
    events: [
      userEvent,
      {
        id: "event_bootstrap_assistant_response",
        threadId,
        type: "assistant_message",
        summary: "Assistant response",
        payload: {
          turnId: "turn_initial",
          text: "Canonical response arrived before the stream connected.",
        },
        position: { anchorMs: now + 2, index: 0 },
      },
    ],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  };

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection([staleTask])),
    }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify(staleDetail) }),
  );

  await page.goto(`/tasks/${threadId}?cwd=src`);
  const tasksPage = page.locator("caffold-tasks-page");
  await emitTaskDetailBootstrap(page, {
    ...staleDetail,
    threadId,
  });
  await expect(tasksPage).toContainText("Show only the canonical request.");
  await expect(tasksPage).not.toContainText("automatically supplied ambient UI state");

  await expect
    .poll(() =>
      page.evaluate(
        (id) =>
          window.__taskEventSources.some((source) =>
            source.url.includes(`/api/tasks/${id}/stream`),
          ),
        threadId,
      ),
    )
    .toBe(true);
  await page.evaluate((id) => {
    const source = window.__taskEventSources.find((candidate) =>
      candidate.url.includes(`/api/tasks/${id}/stream`),
    );
    source.emitError();
    source.emitOpen();
  }, threadId);
  await page.evaluate(({ threadId, detail }) => {
    const source = window.__taskEventSources.find((candidate) =>
      candidate.url.includes(`/api/tasks/${threadId}/stream`),
    );
    source.emit("task-sync", {
      threadId,
      revision: detail.revision,
      detail,
      reason: "stream-bootstrap",
    });
  }, { threadId, detail: canonicalDetail });

  await expect(tasksPage).toContainText(
    "Canonical response arrived before the stream connected.",
  );
  await expect(
    tasksPage.locator('.task-detail-summary .task-status-chip[data-status="running"]'),
  ).toHaveCount(0);
  await expect(tasksPage).not.toContainText("Working for");
  await expect(tasksPage.locator(".task-detail-loading")).toHaveCount(0);
});

test("reconciles a canonical final answer over a retained transient item after reconnect", { tag: "@server-changes" }, async ({
  page,
}) => {
  const registryKey = "__canonicalItemRecoverySources";
  await installEventSourceMock(page, { registryKey, autoOpen: true });
  await mockAgentModels(page);

  const threadId = "thread_canonical_item_recovery";
  const turnId = "turn_canonical_item_recovery";
  const itemId = "item_canonical_item_recovery";
  const now = 1_767_190_455_000;
  const task = {
    id: threadId,
    threadId,
    ...canonicalTaskState("active", {
      turnId,
      startedAtMs: now,
      latestTurnStatus: "inProgress",
    }),
    title: "Canonical item recovery",
    preview: "Preparing response",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    createdMs: now,
    updatedMs: now,
    recencyMs: now,
    lastEventSummary: "Preparing response",
  };
  const eventId = `${threadId}:${turnId}:${itemId}`;
  const transient = {
    id: eventId,
    threadId,
    type: "assistant_message",
    summary: "Preparing response",
    payload: {
      threadId,
      turnId,
      itemId,
      status: "inProgress",
    },
    position: { anchorMs: now + 200, index: 0 },
  };
  const canonicalAnswer = {
    id: eventId,
    threadId,
    type: "assistant_message",
    summary: "Assistant response",
    payload: {
      threadId,
      turnId,
      itemId,
      phase: "final",
      text: "The canonical final answer survived the reconnect.",
    },
    position: { anchorMs: now + 100, index: 2 },
  };
  const canonicalTask = {
    ...task,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    preview: canonicalAnswer.payload.text,
    updatedMs: canonicalAnswer.position.anchorMs,
    recencyMs: canonicalAnswer.position.anchorMs,
    lastEventSummary: canonicalAnswer.payload.text,
  };
  const initialDetail = {
    threadId,
    syncState: "ready",
    revision: 43,
    eventRevision: 43,
    task,
    events: [transient],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  };

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) =>
    route.fulfill({
      json: initialDetail,
    }),
  );

  await page.goto(`/tasks/${threadId}?cwd=src`);
  await emitTaskDetailBootstrap(page, initialDetail);
  const tasksPage = page.locator("caffold-tasks-page");
  const transientStatus = tasksPage.locator(`.task-event-status[data-event-id="${eventId}"]`);
  await expect(transientStatus).toContainText("Preparing response");

  await expect
    .poll(() =>
      page.evaluate(
        ({ registryKey, threadId }) =>
          window[registryKey].some((source) =>
            source.url.includes(`/api/tasks/${threadId}/stream`),
          ),
        { registryKey, threadId },
      ),
    )
    .toBe(true);
  await page.evaluate(({ registryKey, threadId }) => {
    const source = window[registryKey].find((candidate) =>
      candidate.url.includes(`/api/tasks/${threadId}/stream`),
    );
    source.emitError();
    source.emitOpen();
  }, { registryKey, threadId });
  await expect
    .poll(() =>
      page.locator("caffold-task-detail").evaluate((detail) => {
        return {
          phase: detail.detailSession.phase,
          buffering: Boolean(detail.detailSession.bootstrap),
        };
      }),
    )
    .toEqual({ phase: "waiting-bootstrap", buffering: true });
  await page.evaluate(
    ({ registryKey, threadId, event }) => {
      const source = window[registryKey].find((candidate) =>
        candidate.url.includes(`/api/tasks/${threadId}/stream`),
      );
      source.emit("task-event", {
        threadId,
        revision: 1,
        eventRevision: 1,
        event: {
          ...event,
          summary: "Replayed transient item",
        },
      });
    },
    { registryKey, threadId, event: transient },
  );
  await page.evaluate(
    ({ registryKey, threadId, canonicalTask, answer }) => {
      const source = window[registryKey].find((candidate) =>
        candidate.url.includes(`/api/tasks/${threadId}/stream`),
      );
      source.emit("task-sync", {
        threadId,
        revision: 1,
        detail: {
          threadId,
          syncState: "ready",
          revision: 1,
          eventRevision: 2,
          task: canonicalTask,
          events: [answer],
          eventsPage: { nextCursor: null },
          eventsRange: { from: null, to: null },
          pendingApprovals: [],
        },
        reason: "stream-bootstrap",
      });
    },
    { registryKey, threadId, canonicalTask, answer: canonicalAnswer },
  );

  const finalAnswer = tasksPage.locator(
    `.task-assistant-message[data-event-id="${eventId}"]`,
  );
  await expect(finalAnswer).toContainText(
    "The canonical final answer survived the reconnect.",
  );
  await expect(transientStatus).toHaveCount(0);
  expect(await finalAnswer.locator("caffold-task-assistant-message").evaluate(
    (message) => message.event.position,
  )).toEqual(canonicalAnswer.position);
});

test("accepts canonical task sync after stream revisions restart", { tag: "@server-changes" }, async ({ page }) => {
  await installEventSourceMock(page, {
    sourceKey: "__taskListEventSource",
    autoOpen: true,
  });
  await mockAgentModels(page);

  const threadId = "thread_list_revision_restart";
  const now = 1_767_190_475_000;
  let task = {
    id: threadId,
    threadId,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Task list revision restart",
    preview: "Initial result",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    createdMs: now,
    updatedMs: now,
    recencyMs: now,
    lastEventSummary: "Initial result",
  };
  let taskListRequests = 0;

  await page.route(/\/api\/tasks(?:\?|$)/, (route) => {
    taskListRequests += 1;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection([task])),
    });
  });
  await page.goto("/tasks");
  const row = page.locator(
    `caffold-task-navigator .task-row[data-thread-id="${threadId}"]`,
  );
  await expect(row).toHaveAttribute("data-task-status", "idle");

  await page.evaluate((threadId) => {
    window.__taskListEventSource.emit("task-event", {
      threadId,
      revision: 43,
      event: {
        id: "event_running_before_restart",
        threadId,
        type: "thread_status_changed",
        payload: { status: "running" },
        position: { anchorMs: Date.now(), index: 0 },
      },
    });
  }, threadId);
  await expect(row).toHaveAttribute("data-task-status", "idle");

  task = {
    ...task,
    ...canonicalTaskState("active", {
      turnId: "turn_before_restart",
      startedAtMs: now,
      latestTurnStatus: "inProgress",
    }),
  };
  await page.evaluate(() => {
    window.__taskListEventSource.emitError();
    window.__taskListEventSource.emitOpen();
  });
  await expect.poll(() => taskListRequests).toBe(2);
  await expect(row).toHaveAttribute("data-task-status", "running");

  await page.evaluate(({ threadId, task }) => {
    window.__taskListEventSource.emit("task-sync", {
      threadId,
      revision: 1,
      task,
    });
  }, {
    threadId,
    task: activeListTask({
      ...task,
      ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    }),
  });
  await expect(row).toHaveAttribute("data-task-status", "idle");
});
test("opens a running conversation at the latest message from the stream bootstrap", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  await installEventSourceMock(page, {
    registryKey: "__taskEventSources",
    autoOpen: true,
  });
  await page.route("https://esm.sh/**", (route) => route.abort());
  await mockAgentModels(page);

  const threadId = "thread_reload_scroll_race";
  const now = 1_767_191_500_000;
  const task = {
    id: threadId,
    threadId,
    ...canonicalTaskState("active", {
      turnId: "turn_active",
      startedAtMs: now,
      latestTurnStatus: "inProgress",
    }),
    title: "Reload scroll race",
    preview: "Latest running response",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    createdMs: now,
    updatedMs: now + 20,
    recencyMs: now + 20,
    lastEventSummary: "Latest running response",
  };
  const events = Array.from({ length: 20 }, (_, index) => ({
    id: `event_reload_scroll_${index}`,
    threadId,
    type: "assistant_message",
    summary: "Assistant response",
    payload: {
      turnId: `turn_reload_scroll_${index}`,
      text: `Reload race response ${index + 1}.\n\n${"Long running conversation content. ".repeat(16)}`,
    },
    position: { anchorMs: now + index, index: 0 },
  }));
  const detail = (revision) => ({
    threadId,
    syncState: "ready",
    revision,
    eventRevision: revision,
    task,
    events,
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  });
  let detailReads = 0;

  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) => {
    detailReads += 1;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(detail(2)),
    });
  });

  await page.goto(`/tasks/${threadId}?cwd=src`);
  const tasksPage = page.locator("caffold-tasks-page");
  const scroller = tasksPage.locator(".task-conversation-scroll");
  await emitTaskDetailBootstrap(page, {
    ...detail(1),
    threadId,
  });
  await expect(tasksPage).toContainText("Reload race response 20.");
  await expect
    .poll(() => scroller.evaluate((element) => element.scrollHeight > element.clientHeight))
    .toBe(true);

  expect(detailReads).toBe(0);
  await expect.poll(() => isScrolledToBottom(scroller)).toBe(true);
});
test("makes disconnected task state unavailable and preserves an unidentifiable prompt", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installEventSourceMock(page, {
    registryKey: "__taskEventSources",
  });
  await mockAgentModels(page);

  const threadId = "thread_self_host_restart";
  const now = 1_767_210_000_000;
  const promptText = "Prompt accepted before the server stopped";
  let task = {
    id: threadId,
    threadId,
    ...canonicalTaskState("active", {
      turnId: "turn_before_restart",
      startedAtMs: now,
      latestTurnStatus: "inProgress",
    }),
    title: "Self-host restart fixture",
    preview: "Work is active",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    createdMs: now,
    updatedMs: now,
    recencyMs: now,
    lastEventSummary: "Work is active",
  };
  let revision = 1;
  let detailReads = 0;
  let events = [
    {
      id: "event_before_restart",
      threadId,
      type: "assistant_message",
      summary: "Assistant response",
      payload: {
        turnId: "turn_before_restart",
        text: "Work is active before the restart.",
      },
      position: { anchorMs: now, index: 0 },
    },
  ];
  let promptAccepted = false;
  const detail = () => ({
    threadId,
    syncState: "ready",
    revision,
    eventRevision: revision,
    task,
    events,
    eventsPage: { nextCursor: null },
    pendingApprovals: [],
    eventsRange: { from: null, to: null },
    historyLoading: false,
  });

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection([task])),
    }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) => {
    detailReads += 1;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(detail()),
    });
  });
  await page.route(new RegExp(`/api/tasks/${threadId}/prompts(?:\\?|$)`), (route) => {
    promptAccepted = true;
    revision += 1;
    task = {
      ...task,
      ...canonicalTaskState("idle", { latestTurnStatus: "interrupted" }),
      preview: "Restart interrupted the host task",
      updatedMs: now + 2,
      recencyMs: now + 2,
      lastEventSummary: "Restart interrupted the host task",
    };
    events = [
      ...events,
      {
        id: "event_prompt_after_restart",
        threadId,
        type: "user_message",
        summary: "User prompt",
        payload: {
          turnId: "turn_after_restart",
          text: promptText,
        },
        position: { anchorMs: now + 1, index: 0 },
      },
      {
        id: "event_interrupted_after_restart",
        threadId,
        type: "assistant_message",
        summary: "Assistant response",
        payload: {
          turnId: "turn_after_restart",
          phase: "progress",
          text: "The host stopped after accepting the prompt.",
        },
        position: { anchorMs: now + 2, index: 0 },
      },
    ];
    return route.abort("failed");
  });

  await page.goto(`/tasks/${threadId}?cwd=src`);
  const tasksPage = page.locator("caffold-tasks-page");
  await emitTaskDetailBootstrap(page, detail());
  const form = tasksPage.locator(".task-follow-up-form");
  const textarea = form.locator('textarea[name="prompt"]');
  const taskRow = page.locator(
    `caffold-task-navigator .task-row[data-thread-id="${threadId}"]`,
  );
  await expect(tasksPage).toContainText("Work is active before the restart.");

  await page.evaluate((threadId) => {
    for (const source of window.__taskEventSources) {
      if (
        source.url.startsWith("/api/tasks/stream") ||
        source.url.includes(`/api/tasks/${threadId}/stream`)
      ) {
        source.emitOpen();
      }
    }
  }, threadId);

  await textarea.fill(promptText);
  await expect(form.locator(".task-primary-action-button")).toBeEnabled();
  await textarea.press("Enter");
  await expect.poll(() => promptAccepted).toBe(true);
  await expect(tasksPage.locator(".task-turn-active")).toBeVisible();

  await page.evaluate((threadId) => {
    for (const source of window.__taskEventSources) {
      if (
        source.url.startsWith("/api/tasks/stream") ||
        source.url.includes(`/api/tasks/${threadId}/stream`)
      ) {
        source.emitError();
      }
    }
  }, threadId);

  const uncertainPrompt = tasksPage
    .locator("caffold-task-user-message")
    .filter({ hasText: promptText });
  await expect(uncertainPrompt).toHaveAttribute(
    "data-delivery-state",
    "outcomeUnknown",
  );
  await expect(
    tasksPage.locator(
      '.task-detail-summary .task-status-chip[data-status="reconnecting"]',
    ),
  ).toHaveCount(0);
  await expect(
    tasksPage.locator(
      '.task-detail-summary .task-status-chip[data-status="running"]',
    ),
  ).toBeVisible();
  await expect(
    tasksPage.getByRole("button", { name: "Stop current turn", exact: true }),
  ).toBeDisabled();
  await expect(textarea).toBeEnabled();
  await expect(taskRow).toHaveAttribute("data-task-status", "running");
  await expect(
    page.locator(
      '.app-foreground-recovery[data-recovery-state="reconnecting"]',
    ),
  ).toContainText("Reconnecting to Caffold server");
  await expect(tasksPage.locator(".task-turn-active")).toBeHidden();

  await page.evaluate((threadId) => {
    for (const source of window.__taskEventSources) {
      if (
        source.url.startsWith("/api/tasks/stream") ||
        source.url.includes(`/api/tasks/${threadId}/stream`)
      ) {
        source.emitOpen();
      }
    }
  }, threadId);

  await expect(
    tasksPage.locator(
      '.task-detail-summary .task-status-chip[data-status="reconnecting"]',
    ),
  ).toHaveCount(0);
  await expect(
    tasksPage.locator(
      '.task-detail-summary .task-status-chip[data-status="running"]',
    ),
  ).toBeVisible();
  await expect(
    page.locator(
      '.app-foreground-recovery[data-recovery-state="reconnecting"]',
    ),
  ).toBeVisible();
  await emitTaskDetailBootstrap(page, detail());
  await expect(tasksPage).toContainText(
    "The host stopped after accepting the prompt.",
  );
  const canonicalPrompt = tasksPage
    .locator('.task-message[data-message-role="user"]')
    .filter({ hasText: promptText });
  await expect(canonicalPrompt).toHaveCount(2);
  await expect(
    tasksPage
      .locator('caffold-task-user-message[data-delivery-state="outcomeUnknown"]')
      .filter({ hasText: promptText }),
  ).toHaveCount(1);
  await expect(
    tasksPage
      .locator("caffold-task-user-message:not([data-delivery-state])")
      .filter({ hasText: promptText }),
  ).toHaveCount(1);
  await expect(page.locator(".app-foreground-recovery")).toBeHidden();
  await expect(
    tasksPage.locator(
      '.task-detail-summary .task-status-chip[data-status="running"]',
    ),
  ).toHaveCount(0);
  await expect(taskRow).toHaveAttribute("data-task-status", "idle");
  await expect(textarea).toBeEnabled();
  expect(detailReads).toBe(0);

  await page.evaluate(() => {
    const listSource = window.__taskEventSources.find(
      (source) => source.url.startsWith("/api/tasks/stream") && !source.closed,
    );
    listSource.emitError();
  });
  if (testInfo.project.name === "phone") {
    await page
      .locator("caffold-task-workspace .task-workspace-back")
      .click();
    await expect(page).toHaveURL("/");
  }
  const navigator = page.locator("caffold-task-navigator");
  await navigator.getByRole("button", { name: "Task list actions" }).click();
  await navigator.getByRole("button", { name: "New Task", exact: true }).click();
  const newTaskForm = tasksPage.locator(".task-new-form");
  await expect(newTaskForm.locator('textarea[name="prompt"]')).toBeEnabled();
  await expect(
    newTaskForm.getByRole("button", { name: "Start task" }),
  ).toBeDisabled();
});
