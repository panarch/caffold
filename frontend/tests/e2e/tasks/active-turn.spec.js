import { expect, test } from "@playwright/test";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import {
  activeTaskProjection,
  canonicalTaskState,
  captureReviewScreenshot,
  emitTaskDetailBootstrap,
  installEventSourceMock,
  mockAgentModels,
} from "../support/task-fixtures.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
  await installEventSourceMock(page, {
    registryKey: "__activeTurnEventSources",
    autoOpen: true,
  });
  await mockAgentModels(page);
});

test("shows context compaction only while its lifecycle item is active", { tag: "@server-changes" }, async ({
  page,
}) => {
  const taskId = "thread_context_compaction_status";
  const turnId = "turn_context_compaction_status";
  const startedAtMs = Date.now() - 1_000;
  const task = activeTask({
    taskId,
    title: "Context compaction status",
    turnId,
    startedAtMs,
  });
  const turnStarted = turnEvent({
    id: "event_context_compaction_turn_started",
    taskId,
    turnId,
    type: "turn_started",
    anchorMs: startedAtMs,
    payload: { status: "inProgress" },
  });
  const initialDetail = taskDetail(task, [turnStarted], 1);

  await routeTaskList(page, [task]);
  await page.route(
    new RegExp(`/api/tasks/${taskId}(?:\\?|$)`),
    (route) => route.fulfill({ json: initialDetail }),
  );

  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, { ...initialDetail, taskId });
  const activeTurn = page.locator(".task-turn-active");
  const state = activeTurn.locator(".task-turn-active-state");
  await expect(state).toHaveText("Thinking");
  await rememberActiveTurnIdentity(page);

  const compactionStarted = turnEvent({
    id: `${turnId}:context-compaction-1`,
    taskId,
    turnId,
    type: "context_compaction",
    anchorMs: startedAtMs + 1_000,
    payload: {
      itemId: "context-compaction-1",
      status: "inProgress",
    },
  });
  const capsule = page.locator(
    '.task-event-status[data-event-type="context_compaction"] .task-event-capsule',
  );
  await emitTaskEvent(page, taskId, compactionStarted, 2);
  await expect(state).toHaveText("Compacting context…");
  await expect(state).toHaveAttribute("title", "Compacting context…");
  await expect(capsule).toHaveText("Compacting context");
  await expectActiveTurnIdentity(page, true);

  const compactionCompleted = {
    ...compactionStarted,
    summary: "Context compacted",
    payload: {
      ...compactionStarted.payload,
      status: "completed",
    },
  };
  await emitTaskEvent(page, taskId, compactionCompleted, 3);
  await expect(state).toHaveText("Thinking");
  await expect(state).toHaveAttribute("title", "Thinking");
  await expect(capsule).toHaveText("Context compacted");
  await expect(capsule).toHaveCount(1);
  await expectActiveTurnIdentity(page, true);
  await expect(
    page.getByText("Compacting context…", { exact: true }),
  ).toHaveCount(0);
});

test("a wait shows the time asked while it runs and the time it lasted once it ends", { tag: "@server-changes" }, async ({
  page,
}) => {
  const taskId = "thread_wait_status";
  const turnId = "turn_wait_status";
  const startedAtMs = Date.now() - 1_000;
  const task = activeTask({ taskId, title: "Wait status", turnId, startedAtMs });
  const turnStarted = turnEvent({
    id: "event_wait_turn_started",
    taskId,
    turnId,
    type: "turn_started",
    anchorMs: startedAtMs,
    payload: { status: "inProgress" },
  });
  const initialDetail = taskDetail(task, [turnStarted], 1);

  await routeTaskList(page, [task]);
  await page.route(
    new RegExp(`/api/tasks/${taskId}(?:\\?|$)`),
    (route) => route.fulfill({ json: initialDetail }),
  );

  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, { ...initialDetail, taskId });
  const state = page.locator(".task-turn-active .task-turn-active-state");
  await expect(state).toHaveText("Thinking");
  await rememberActiveTurnIdentity(page);

  const waitStarted = {
    ...turnEvent({
      id: `${turnId}:call_5ff5bc3855714b78916b3ad68c364db5`,
      taskId,
      turnId,
      type: "wait",
      anchorMs: startedAtMs + 1_000,
      payload: {
        itemId: "call_5ff5bc3855714b78916b3ad68c364db5",
        status: "inProgress",
        requestedMs: 20_000,
        waitedMs: null,
      },
    }),
    summary: "Waiting",
  };
  const capsule = page.locator('.task-event-status[data-event-type="wait"] .task-event-capsule');
  await emitTaskEvent(page, taskId, waitStarted, 2);
  await expect(state).toHaveText("Waiting for 20s…");
  await expect(capsule).toHaveText("Waiting for 20s");
  await expectActiveTurnIdentity(page, true);

  // New input ended the wait before the time it asked for.
  const waitEnded = {
    ...waitStarted,
    summary: "Waited",
    payload: { ...waitStarted.payload, status: "completed", waitedMs: 15_723 },
  };
  await emitTaskEvent(page, taskId, waitEnded, 3);
  await expect(state).toHaveText("Thinking");
  await expect(capsule).toHaveText("Waited 16s");
  await expect(capsule).toHaveCount(1);
  await expectActiveTurnIdentity(page, true);
});

test("fits the state phrase to its words and ends a long one in an ellipsis", { tag: "@server-changes" }, async ({
  page,
}) => {
  const taskId = "thread_working_state_width";
  const turnId = "turn_working_state_width";
  const startedAtMs = Date.now() - 1_000;
  const task = activeTask({ taskId, title: "Working state width", turnId, startedAtMs });
  const detail = taskDetail(task, [], 1);
  await routeTaskList(page, [task]);
  await page.route(
    new RegExp(`/api/tasks/${taskId}(?:\\?|$)`),
    (route) => route.fulfill({ json: detail }),
  );
  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, detail);

  const activeTurn = page.locator(".task-turn-active");
  const state = activeTurn.locator(".task-turn-active-state");
  await expect(state).toHaveText("Thinking");

  const fit = () => state.evaluate((phrase) => {
    const words = document.createRange();
    words.selectNodeContents(phrase);
    const box = phrase.getBoundingClientRect();
    const row = phrase.getRootNode().host.getBoundingClientRect();
    const line = phrase.shadowRoot.querySelector("slot");
    return {
      // The highlight spans the phrase's box, so the box is its words.
      wordsWidth: Math.abs(box.width - words.getBoundingClientRect().width) <= 1,
      clipped: line.scrollWidth > line.clientWidth,
      insideRow: box.right <= row.right + 0.5,
      textOverflow: getComputedStyle(line).textOverflow,
    };
  });
  expect(await fit()).toEqual({
    wordsWidth: true,
    clipped: false,
    insideRow: true,
    textOverflow: "ellipsis",
  });

  const name = "Reading every archived Task history in this workspace ".repeat(6).trim();
  await emitTaskEvent(page, taskId, turnEvent({
    id: "long_tool_call",
    taskId,
    turnId,
    type: "tool_call",
    anchorMs: startedAtMs + 500,
    payload: { itemId: "long_tool_call", name, status: "inProgress" },
  }), 2);
  await expect(state).toHaveText(`${name}…`);
  expect(await fit()).toMatchObject({ clipped: true, insideRow: true });
});

test("keeps the working status in place as the new command row opens", { tag: ["@all-viewports", "@webkit"] }, async ({
  page,
}, testInfo) => {
  const taskId = "thread_working_status_during_command";
  const turnId = "turn_running_commands";
  const startedAtMs = Date.now() - 61_000;
  const task = activeTask({
    taskId,
    turnId,
    startedAtMs,
    title: "Running commands",
  });
  const prompt = turnEvent({
    id: "prompt",
    taskId,
    turnId,
    type: "user_message",
    anchorMs: startedAtMs,
    payload: { text: "Check the contents of this file.\n".repeat(60) },
  });
  // A command after a tool opens a new row. Two commands would share one.
  const tool = turnEvent({
    id: "tool",
    taskId,
    turnId,
    type: "tool_call",
    anchorMs: startedAtMs + 1,
    payload: { itemId: "tool", status: "inProgress", name: "read_file" },
  });
  const detail = taskDetail(task, [prompt, tool], 1);

  await routeTaskList(page, [task]);
  await page.route(
    new RegExp(`/api/tasks/${taskId}(?:\\?|$)`),
    (route) => route.fulfill({ json: detail }),
  );
  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, detail);

  const status = page.locator(".task-turn-active");
  const state = status.locator(".task-turn-active-state");
  await expect(state).toHaveText("read_file…");
  await page.evaluate(() => document.fonts.ready);
  const scroller = page.locator(".task-conversation-scroll");
  expect(await scroller.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  await expect(status).toBeInViewport({ ratio: 1 });
  const before = await status.boundingBox();

  await scroller.evaluate((element) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(".task-event[data-arriving-row] { animation-play-state: paused; }");
    element.getRootNode().adoptedStyleSheets.push(sheet);
  });
  const next = turnEvent({
    id: "next",
    taskId,
    turnId,
    type: "command_execution",
    anchorMs: startedAtMs + 2,
    payload: { itemId: "next", status: "inProgress", command: "pwd" },
  });
  await emitTaskEvent(page, taskId, next, 2);

  const row = scroller.locator('[data-event-id="next"]');
  const sizes = await row.evaluate((node) => {
    const animation = node.getAnimations().find((effect) => effect.animationName === "conversation-row-open");
    const start = node.getBoundingClientRect().height;
    animation.currentTime = 90;
    const middle = node.getBoundingClientRect().height;
    animation.finish();
    return { start, middle, end: node.getBoundingClientRect().height };
  });
  expect(sizes.middle).toBeGreaterThan(sizes.start);
  expect(sizes.end).toBeGreaterThan(sizes.middle);

  await expect(state).toHaveText("Running command");
  await expect(status).toBeInViewport({ ratio: 1 });
  expect(Math.abs((await status.boundingBox()).y - before.y)).toBeLessThanOrEqual(1);
  expect(await state.evaluate((label) => {
    const text = document.createRange();
    text.selectNodeContents(label);
    const { x, y, width, height } = text.getBoundingClientRect();
    return label.getRootNode().elementFromPoint(x + width / 2, y + height / 2) === label;
  })).toBe(true);
  await captureReviewScreenshot(page, testInfo, "active-turn-during-command-arrival", { animations: "allow" });
});

test("keeps the entry gap above the working row when history arrives", { tag: ["@server-changes", "@webkit"] }, async ({ page }) => {
  const taskId = "thread_working_row_history";
  const turnId = "turn_working_row_history";
  const startedAtMs = Date.now() - 35_000;
  const task = activeTask({ taskId, title: "Working row spacing", turnId, startedAtMs });
  const command = turnEvent({
    id: "command", taskId, turnId, type: "command_execution", anchorMs: startedAtMs,
    payload: { itemId: "command", status: "inProgress", command: "pwd" },
  });
  const approval = turnEvent({
    id: "approval", taskId, turnId, type: "approval_resolved", anchorMs: startedAtMs + 1,
    payload: { approvalId: "approval", outcome: "decided" },
  });
  const detail = taskDetail(task, [command, approval], 1);

  await routeTaskList(page, [task]);
  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, {
    ...detail, events: [], eventRevision: 0, eventsRange: null, historyLoading: true,
  });

  // Lay out the same working row against the empty list before releasing its page.
  const working = page.locator(".task-turn-active");
  const spacing = () => working.evaluate((row) => {
    const list = row.getRootNode().querySelector(".task-conversation");
    const last = list.lastElementChild ?? list;
    return {
      gap: row.getBoundingClientRect().top - last.getBoundingClientRect().bottom,
      entryGap: Number.parseFloat(getComputedStyle(list).rowGap),
    };
  });
  await expect(working).toBeVisible();
  expect((await spacing()).gap).toBe(0);

  await emitTaskSync(page, taskId, detail, detail.revision, "stream-page");
  await expect(page.locator('.task-conversation > li[data-event-type="approval_resolved"]')).toBeVisible();
  const { gap, entryGap } = await spacing();
  expect(entryGap).toBeGreaterThan(0);
  expect(gap).toBeCloseTo(entryGap, 1);
});

test("reserves the working row while idle and reconnecting", { tag: ["@all-viewports", "@webkit"] }, async ({ page }) => {
  const taskId = "thread_working_row_space";
  const turnId = "turn_working_row_space";
  const startedAtMs = Date.now();
  const active = activeTask({ taskId, title: "Working row space", turnId, startedAtMs });
  const idle = { ...active, ...canonicalTaskState("idle", { latestTurnStatus: "completed" }) };
  const prompt = turnEvent({ id: "prompt", type: "user_message", taskId, turnId, anchorMs: startedAtMs,
    payload: { text: "A prompt above the working row.\n".repeat(75) } });
  const initial = taskDetail(idle, [prompt], 1);

  await routeTaskList(page, [idle]);
  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, initial);
  const slot = page.locator(".task-turn-active");
  await expect(slot).toHaveAttribute("inert", "");
  await expect(slot).toBeHidden();
  await page.evaluate(() => document.fonts.ready);

  const layout = () => slot.evaluate((status) => {
    const prompt = status.getRootNode().querySelector('[data-event-id="prompt"]');
    return {
      height: status.getBoundingClientRect().height,
      promptBottom: prompt.getBoundingClientRect().bottom,
    };
  });
  const atRest = await layout();
  expect(atRest.height).toBeGreaterThan(0);

  await emitTaskSync(page, taskId, taskDetail(active, [prompt], 2), 2);
  await expect(slot).toBeVisible();
  const working = await layout();
  expect(working.height).toBe(atRest.height);
  expect(Math.abs(working.promptBottom - atRest.promptBottom)).toBeLessThanOrEqual(1);

  await slot.evaluate((status) => {
    const conversation = status.getRootNode().host;
    conversation.setSnapshot({ ...conversation.snapshot, transportState: "reconnecting" });
  });
  await expect(slot).toBeHidden();
  await expect(slot).toHaveAttribute("inert", "");
  const reconnecting = await layout();
  expect(reconnecting.height).toBe(atRest.height);
  expect(Math.abs(reconnecting.promptBottom - atRest.promptBottom)).toBeLessThanOrEqual(1);

  await emitTaskSync(page, taskId, taskDetail(idle, [prompt], 3), 3);
  await expect(slot).toBeHidden();
  const finished = await layout();
  expect(finished.height).toBe(atRest.height);
  expect(Math.abs(finished.promptBottom - atRest.promptBottom)).toBeLessThanOrEqual(1);
});

test("preserves the active turn and its state phrase until the turn changes", { tag: "@server-changes" }, async ({
  page,
}) => {
  const taskId = "thread_active_turn_identity";
  const firstTurnId = "turn_active_identity_first";
  const secondTurnId = "turn_active_identity_second";
  const startedAtMs = Date.now() - 1_500;
  const initialTask = activeTask({
    taskId,
    title: "Active turn identity",
    turnId: firstTurnId,
    startedAtMs,
  });
  const started = turnEvent({
    id: "event_turn_started",
    taskId,
    turnId: firstTurnId,
    type: "turn_started",
    anchorMs: startedAtMs,
    payload: { status: "inProgress" },
  });
  const initialDetail = taskDetail(initialTask, [started], 1);

  await routeTaskList(page, [initialTask]);
  await page.route(
    new RegExp(`/api/tasks/${taskId}(?:\\?|$)`),
    (route) => route.fulfill({ json: initialDetail }),
  );

  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, {
    ...initialDetail,
    taskId,
  });
  const activeTurn = page.locator(
    `.task-turn-active[data-turn-id="${firstTurnId}"]`,
  );
  const duration = activeTurn.locator(".task-turn-active-duration");
  const state = activeTurn.locator(".task-turn-active-state");
  await expect(activeTurn).toBeVisible();
  await expect(state).toHaveText("Thinking");
  await expect(state).toHaveAttribute("role", "status");
  await rememberActiveTurnIdentity(page);

  expect(
    await page.evaluate(
      ({ taskId, detail, element }) => {
        const observer = new MutationObserver(() => {});
        const options = {
          attributes: true,
          characterData: true,
          childList: true,
          subtree: true,
        };
        observer.observe(element, options);
        observer.observe(
          element.shadowRoot,
          options,
        );
        const source = window.__activeTurnEventSources.find((candidate) =>
          candidate.url.includes(`/api/tasks/${taskId}/stream`),
        );
        if (!source) {
          throw new Error(`Missing detail stream for ${taskId}`);
        }
        source.emit("task-sync", { taskId, revision: 2, detail });
        const mutationCount = observer.takeRecords().filter((mutation) => {
          const target =
            mutation.target.nodeType === Node.ELEMENT_NODE
              ? mutation.target
              : mutation.target.parentElement;
          return !target?.closest(".task-turn-active-duration");
        }).length;
        observer.disconnect();
        return mutationCount;
      },
      {
        taskId,
        detail: taskDetail(initialTask, [started], 2),
        element: await activeTurn.elementHandle(),
      },
    ),
  ).toBe(0);
  await expectActiveTurnIdentity(page, true);
  await rememberActiveTurnAttachment(page);

  const initialDuration = await duration.textContent();
  await expect.poll(() => duration.textContent()).not.toBe(initialDuration);
  await expectActiveTurnIdentity(page, true);

  const command = turnEvent({
    id: "event_command_started",
    taskId,
    turnId: firstTurnId,
    type: "command_execution",
    anchorMs: startedAtMs + 2_000,
    payload: {
      itemId: "command_started",
      status: "inProgress",
      command: "cargo test",
    },
  });
  await emitTaskEvent(page, taskId, command, 3);
  await expect(state).toHaveText("Running command");
  await expect(state).toHaveAttribute("title", "Running command");
  await expectActiveTurnIdentity(page, true);
  await expectActiveTurnAttachment(page);

  const fileChange = turnEvent({
    id: "event_file_change_started",
    taskId,
    turnId: firstTurnId,
    type: "file_change",
    anchorMs: startedAtMs + 3_000,
    payload: {
      itemId: "file_change_started",
      status: "inProgress",
      paths: ["src/lib.rs"],
    },
  });
  const canonicalStartedAtMs = startedAtMs - 500;
  const canonicalTask = {
    ...initialTask,
    activeTurn: {
      ...initialTask.activeTurn,
      startedAtMs: canonicalStartedAtMs,
    },
  };
  await emitTaskSync(
    page,
    taskId,
    taskDetail(canonicalTask, [started, command, fileChange], 4),
    4,
  );
  await expect(state).toHaveText("Editing files");
  await expect(state).toHaveAttribute("title", "Editing files");
  await expect(activeTurn).toHaveAttribute(
    "data-active-turn-started-ms",
    `${canonicalStartedAtMs}`,
  );
  await expectActiveTurnIdentity(page, true);
  await expectActiveTurnAttachment(page);

  const highlight = state.locator(".highlight");
  await expect(highlight).toHaveCSS("animation-name", "caffold-loading-text-sweep");
  await expect(duration).toHaveCSS("animation-name", "none");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(highlight).toHaveCSS("animation-name", "none");
  await expectActiveTurnIdentity(page, true);
  await expectActiveTurnAttachment(page);
  await forgetActiveTurnAttachment(page);

  const completed = turnEvent({
    id: "event_turn_completed",
    taskId,
    turnId: firstTurnId,
    type: "turn_completed",
    anchorMs: startedAtMs + 4_000,
    payload: { status: "completed" },
  });
  const completedTask = {
    ...initialTask,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    updatedMs: startedAtMs + 4_000,
    recencyMs: startedAtMs + 4_000,
  };
  await emitTaskSync(
    page,
    taskId,
    taskDetail(
      completedTask,
      [started, command, fileChange, completed],
      5,
    ),
    5,
  );
  await expect(page.locator(".task-turn-active")).toBeHidden();
  await expectActiveTurnIdentity(page, false);

  const secondStartedAtMs = Date.now();
  const secondTask = activeTask({
    taskId,
    title: "Active turn identity",
    turnId: secondTurnId,
    startedAtMs: secondStartedAtMs,
  });
  const secondStarted = turnEvent({
    id: "event_second_turn_started",
    taskId,
    turnId: secondTurnId,
    type: "turn_started",
    anchorMs: secondStartedAtMs,
    payload: { status: "inProgress" },
  });
  await emitTaskSync(
    page,
    taskId,
    taskDetail(
      secondTask,
      [started, command, fileChange, completed, secondStarted],
      6,
    ),
    6,
  );

  const secondActiveTurn = page.locator(
    `.task-turn-active[data-turn-id="${secondTurnId}"]`,
  );
  await expect(secondActiveTurn).toBeVisible();
  await expect(secondActiveTurn).toHaveAttribute(
    "data-active-turn-started-ms",
    `${secondStartedAtMs}`,
  );
  expect(
    await secondActiveTurn.evaluate(
      (element) =>
        element !== window.__activeTurnIdentity.element &&
        element.shadowRoot.querySelector(".task-turn-active-state") !==
          window.__activeTurnIdentity.state,
    ),
  ).toBe(true);

  await rememberActiveTurnIdentity(page);
  const interrupted = turnEvent({
    id: "event_second_turn_interrupted",
    taskId,
    turnId: secondTurnId,
    type: "turn_completed",
    anchorMs: secondStartedAtMs + 1_000,
    payload: { status: "interrupted" },
  });
  const interruptedTask = {
    ...secondTask,
    ...canonicalTaskState("idle", { latestTurnStatus: "interrupted" }),
    updatedMs: secondStartedAtMs + 1_000,
    recencyMs: secondStartedAtMs + 1_000,
  };
  await emitTaskSync(
    page,
    taskId,
    taskDetail(
      interruptedTask,
      [started, command, fileChange, completed, secondStarted, interrupted],
      7,
    ),
    7,
  );
  await expect(page.locator(".task-turn-active")).toBeHidden();
  await expectActiveTurnIdentity(page, false);
});

test("does not reuse active-turn state between tasks with the same turn id", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const sharedTurnId = "turn_shared_between_tasks";
  const firstStartedAtMs = Date.now() - 5_000;
  const secondStartedAtMs = Date.now() - 1_000;
  const firstTask = activeTask({
    taskId: "thread_active_turn_first",
    title: "First active task",
    turnId: sharedTurnId,
    startedAtMs: firstStartedAtMs,
  });
  const secondTask = activeTask({
    taskId: "thread_active_turn_second",
    title: "Second active task",
    turnId: sharedTurnId,
    startedAtMs: secondStartedAtMs,
    activeFlags: ["waitingOnApproval"],
  });
  const details = new Map(
    [firstTask, secondTask].map((task) => [
      task.taskId,
      taskDetail(
        task,
        [
          turnEvent({
            id: `${task.taskId}_started`,
            taskId: task.taskId,
            turnId: sharedTurnId,
            type: "turn_started",
            anchorMs: task.activeTurn.startedAtMs,
            payload: { status: "inProgress" },
          }),
        ],
        1,
      ),
    ]),
  );

  await routeTaskList(page, [firstTask, secondTask]);
  await page.route(
    /\/api\/tasks\/thread_active_turn_(?:first|second)(?:\?|$)/,
    (route) => {
      const taskId = new URL(route.request().url()).pathname.split("/").at(-1);
      return route.fulfill({ json: details.get(taskId) });
    },
  );

  await page.goto(`/tasks/${firstTask.taskId}`);
  await emitTaskDetailBootstrap(page, {
    ...details.get(firstTask.taskId),
    taskId: firstTask.taskId,
  });
  const firstActiveTurn = page.locator(".task-turn-active");
  await expect(firstActiveTurn).toHaveAttribute(
    "data-conversation-entry-key",
    `active-turn:${firstTask.taskId}:${sharedTurnId}`,
  );
  await rememberActiveTurnIdentity(page);

  const secondTaskRow = page.locator(
    `caffold-task-navigator .task-row[data-task-id="${secondTask.taskId}"]`,
  );
  if (testInfo.project.name === "phone") {
    await page.getByRole("button", { name: "Back to tasks" }).click();
    await expect(page).toHaveURL("/");
  }
  await expect(secondTaskRow).toBeVisible();
  await secondTaskRow.click();
  await emitTaskDetailBootstrap(page, {
    ...details.get(secondTask.taskId),
    taskId: secondTask.taskId,
  });
  await expect(page).toHaveURL(`/tasks/${secondTask.taskId}`);
  const secondActiveTurn = page.locator(".task-turn-active");
  await expect(secondActiveTurn).toHaveAttribute(
    "data-conversation-entry-key",
    `active-turn:${secondTask.taskId}:${sharedTurnId}`,
  );
  await expect(secondActiveTurn).toHaveAttribute(
    "data-active-turn-started-ms",
    `${secondStartedAtMs}`,
  );
  await expect(secondActiveTurn.locator(".task-turn-active-state")).toHaveText(
    "Waiting for approval",
  );
  expect(
    await secondActiveTurn.evaluate(
      (element) =>
        element !== window.__activeTurnIdentity.element &&
        element.shadowRoot.querySelector(".task-turn-active-state") !==
          window.__activeTurnIdentity.state,
    ),
  ).toBe(true);
});

function activeTask({
  taskId,
  title,
  turnId,
  startedAtMs,
  activeFlags = [],
}) {
  return {
    id: taskId,
    taskId,
    ...canonicalTaskState("active", {
      activeFlags,
      turnId,
      startedAtMs,
      latestTurnStatus: "inProgress",
    }),
    title,
    preview: "Working",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    worktree: null,
    createdMs: startedAtMs,
    updatedMs: startedAtMs,
    recencyMs: startedAtMs,
    lastEventSummary: "Working",
    unseen: false,
  };
}

function taskDetail(task, events, revision) {
  return {
    taskId: task.taskId,
    syncState: "ready",
    revision,
    eventRevision: revision,
    task,
    events,
    eventsPage: { nextCursor: null },
    pendingApprovals: [],
    eventsRange: { from: null, to: null },
    historyLoading: false,
  };
}

function turnEvent({ id, taskId, turnId, type, anchorMs, payload = {} }) {
  return {
    id,
    taskId,
    type,
    summary: type.replaceAll("_", " "),
    payload: { turnId, ...payload },
    position: { anchorMs, index: 0 },
  };
}

async function routeTaskList(page, tasks) {
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection(tasks) }),
  );
}

async function rememberActiveTurnIdentity(page) {
  await page.locator(".task-turn-active").evaluate((element) => {
    const turn = element.shadowRoot;
    window.__activeTurnIdentity = {
      element,
      state: turn.querySelector(".task-turn-active-state"),
    };
  });
}

async function expectActiveTurnIdentity(page, connected) {
  const current = connected
    ? await page.locator(".task-turn-active").first().elementHandle()
    : null;
  expect(
    await page.evaluate(({ connected, current }) => {
      const identity = window.__activeTurnIdentity;
      if (!identity) {
        return false;
      }
      if (!connected) {
        return !identity.element.isConnected && !identity.state.isConnected;
      }
      const turn = current.shadowRoot;
      return (
        current === identity.element &&
        turn.querySelector(".task-turn-active-state") === identity.state
      );
    }, { connected, current }),
  ).toBe(true);
}

async function rememberActiveTurnAttachment(page) {
  await page.locator(".task-turn-active").evaluate((activeTurn) => {
    const list = activeTurn.parentElement;
    if (!list) {
      throw new Error("Active turn is missing its conversation list");
    }

    const records = [];
    const collect = (mutations) => {
      for (const mutation of mutations) {
        if (
          [...mutation.addedNodes].includes(activeTurn) ||
          [...mutation.removedNodes].includes(activeTurn)
        ) {
          records.push({
            added: [...mutation.addedNodes].includes(activeTurn),
            removed: [...mutation.removedNodes].includes(activeTurn),
          });
        }
      }
    };

    const observer = new MutationObserver(collect);
    observer.observe(list, { childList: true });
    window.__activeTurnAttachment = {
      activeTurn,
      collect,
      observer,
      records,
    };
  });
}

async function expectActiveTurnAttachment(page) {
  expect(
    await page.evaluate(() => {
      const attachment = window.__activeTurnAttachment;
      attachment.collect(attachment.observer.takeRecords());
      return attachment.records.splice(0);
    }),
  ).toEqual([]);
}

async function forgetActiveTurnAttachment(page) {
  await page.evaluate(() => {
    window.__activeTurnAttachment?.observer.disconnect();
    delete window.__activeTurnAttachment;
  });
}

async function emitTaskEvent(page, taskId, event, revision) {
  await page.evaluate(({ taskId, event, revision }) => {
    const source = window.__activeTurnEventSources.find((candidate) =>
      candidate.url.includes(`/api/tasks/${taskId}/stream`),
    );
    if (!source) {
      throw new Error(`Missing detail stream for ${taskId}`);
    }
    source.emit("task-event", {
      taskId,
      revision,
      eventRevision: revision,
      event,
    });
  }, { taskId, event, revision });
}

async function emitTaskSync(page, taskId, detail, revision, reason) {
  await page.evaluate(({ taskId, detail, revision, reason }) => {
    const source = window.__activeTurnEventSources.find((candidate) =>
      candidate.url.includes(`/api/tasks/${taskId}/stream`),
    );
    if (!source) {
      throw new Error(`Missing detail stream for ${taskId}`);
    }
    source.emit("task-sync", { taskId, revision, detail, reason });
  }, { taskId, detail, revision, reason });
}
