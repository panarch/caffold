import { expect, test } from "@playwright/test";
import { activateActionHint } from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { waitForDialogMotion } from "../support/dialog-frame.js";
import {
  activeTaskProjection,
  canonicalTaskState,
  captureReviewScreenshot,
  emitTaskDetailBootstrap,
  installEventSourceMock,
  mockAgentModels,
} from "../support/task-fixtures.js";

const threadId = "thread_agent_message";
const senderId = "019b0c2e-7d41-7a3e-9f20-5c8e1b6a4d93";
const requestId = "3f9c2a71-5b0e-4d8a-9c41-7e2b6d0f18a3";
const repliedId = "b81d4e0a-27c3-4f6e-8a95-0c4d3e2f7a61";
const now = 1_767_450_000_000;
const instruction =
  "Caffold moved this Task into its managed worktree. Continue the request below in this directory.";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
  await installEventSourceMock(page, {
    registryKey: "__agentMessageSources",
    autoOpen: true,
  });
  await mockAgentModels(page);
});

test("a message an agent sent is outlined and says so before its time", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await routeSender(page, { state: "active", displayName: "Release check" });
  await openTask(page, [
    ...finishedTurn("turn-1", now, [
      userMessage("prompt", "Hand the release check to its own Task."),
    ]),
    ...finishedTurn("turn-2", now + 60_000, [
      userMessage("reply", "Nothing is missing. Only the #716 description needs one line.", {
        sentByAgent: taskPrompt({ replyTo: repliedId }),
      }),
    ]),
  ]);

  const messages = page.locator(
    '.task-message[data-message-role="user"] > caffold-task-user-message',
  );
  await expect(messages).toHaveCount(2);
  const person = messages.nth(0);
  const agent = messages.nth(1);
  const sentBy = agent.getByRole("button", { name: "Sent by an agent" });
  await expect(sentBy).toBeVisible();
  await expect(person.getByRole("button", { name: "Sent by an agent" })).toHaveCount(0);

  const look = (message) =>
    message.evaluate((element) => {
      const root = element.shadowRoot;
      const probe = document.createElement("span");
      probe.style.color = "var(--border)";
      root.append(probe);
      const border = getComputedStyle(probe).color;
      probe.remove();
      const bubble = getComputedStyle(root.querySelector(".task-user-message-content"));
      return {
        background: bubble.backgroundColor,
        outline: bubble.boxShadow,
        border,
        header: root.querySelector(".task-user-message-header").getBoundingClientRect().height,
      };
    });
  const personLook = await look(person);
  const agentLook = await look(agent);
  expect(personLook.background).not.toBe("rgba(0, 0, 0, 0)");
  expect(agentLook.background).toBe("rgba(0, 0, 0, 0)");
  expect(agentLook.outline).toBe(`${agentLook.border} 0px 0px 0px 1px inset`);
  // A control-sized label leaves the header line as tall as a person's.
  expect(agentLook.header).toBeCloseTo(personLook.header, 1);

  const label = await agent.evaluate((element) => {
    const root = element.shadowRoot;
    const button = root.querySelector(".task-user-message-sent-by-agent");
    const time = root.querySelector("time").getBoundingClientRect();
    const probe = document.createElement("span");
    probe.style.cssText = "position: absolute; height: var(--interface-control-size)";
    root.append(probe);
    const control = probe.getBoundingClientRect().height;
    probe.remove();
    const box = button.getBoundingClientRect();
    return {
      height: box.height,
      control,
      beforeTime: box.right <= time.left,
      sameLine: Math.abs(box.top + box.height / 2 - (time.top + time.height / 2)) < 1,
      color: getComputedStyle(button).color,
    };
  });
  expect(label).toMatchObject({ beforeTime: true, sameLine: true });
  expect(label.height).toBeCloseTo(label.control, 1);
  await captureReviewScreenshot(page, testInfo, "agent-message-conversation");

  const time = await agent.locator("time").textContent();
  await sentBy.click();
  const agentDialog = page.locator("caffold-task-agent-message-dialog");
  const dialog = agentDialog.locator("caffold-task-content-dialog > dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("h2")).toHaveText("Message from an agent");
  await expect(dialog.locator(".content-dialog-titles p")).toHaveText("Task reply");
  await expect.poll(() => detailRows(agentDialog)).toEqual([
    ["Sending Task", "Release check"],
    ["Request ID", requestId],
    ["Replies to request ID", repliedId],
    ["Received", time],
  ]);
  await expect(agentDialog.getByRole("link", { name: "Release check" })).toHaveAttribute(
    "href",
    `/tasks/${senderId}`,
  );
  const block = agentDialog.locator("caffold-task-code-block");
  await expect(block.locator(".code-block-label")).toHaveText("Plain text");
  await expect(block.locator("pre")).toHaveText(taskPrompt({ replyTo: repliedId }).header);
  await waitForDialogMotion(dialog);
  const frame = await dialog.evaluate((element) => {
    const card = element.querySelector(".content-dialog-card");
    return {
      overflow: card.scrollWidth - card.clientWidth,
      height: element.getBoundingClientRect().height,
      greatest: parseFloat(getComputedStyle(element).maxHeight),
    };
  });
  expect(frame.overflow).toBe(0);
  // As tall as the message, short of the most the dialog may be.
  expect(frame.greatest).toBeGreaterThan(frame.height);
  await captureReviewScreenshot(page, testInfo, "agent-message-dialog");

  await page.emulateMedia({ colorScheme: "dark" });
  await captureReviewScreenshot(page, testInfo, "agent-message-dialog-dark");
  await dialog.getByRole("button", { name: "Close message from an agent" }).click();
  await expect(dialog).toBeHidden();
  await expect(sentBy).toBeFocused();
  await captureReviewScreenshot(page, testInfo, "agent-message-conversation-dark");
});

test("a message an agent steered in with folds into work details and opens by keyboard", { tag: "@server-steady" }, async ({
  page,
}) => {
  const lookups = await routeSender(page, { state: "archived", displayName: "Release check" });
  await openTask(page, [
    ...finishedTurn("turn-1", now, [
      userMessage("prompt", "Check the release."),
      userMessage("steer", "Also check the changelog.", { sentByAgent: taskPrompt() }),
    ]),
  ]);

  await page.locator("caffold-task-work-details > details > summary").click();
  const folded = page.locator("caffold-task-work-details caffold-task-user-message");
  await expect(folded).toHaveCount(1);
  await expect(folded.getByRole("button", { name: "Sent by an agent" })).toBeVisible();
  await expect(folded.locator(".task-user-message-text")).toHaveText("Also check the changelog.");

  await activateActionHint(page, "Sent by an agent");
  const agentDialog = page.locator("caffold-task-agent-message-dialog");
  const dialog = agentDialog.locator("caffold-task-content-dialog > dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".content-dialog-titles p")).toHaveText("Task request");
  await expect.poll(() => detailRows(agentDialog)).toEqual([
    ["Sending Task", "Release check (archived)"],
    ["Request ID", requestId],
    ["Received", await folded.locator("time").textContent()],
  ]);
  await expect(agentDialog.getByRole("link")).toHaveCount(0);
  expect(lookups).toEqual([senderId]);
});

test("the sending Task opens from the dialog, which closes as that Task does", { tag: "@server-steady" }, async ({
  page,
}) => {
  await routeSender(page, { state: "active", displayName: "Release check" });
  await page.route(new RegExp(`/api/tasks/${senderId}(?:\\?|$)`), (route) =>
    route.fulfill({
      json: taskDetail({ ...completedTask(), id: senderId, threadId: senderId }, [], 1),
    }),
  );
  await openTask(page, [
    ...finishedTurn("turn-1", now, [
      userMessage("reply", "Version 4.7", { sentByAgent: taskPrompt({ replyTo: repliedId }) }),
    ]),
  ]);

  await page.getByRole("button", { name: "Sent by an agent" }).click();
  const agentDialog = page.locator("caffold-task-agent-message-dialog");
  const dialog = agentDialog.locator("caffold-task-content-dialog > dialog");
  await agentDialog.getByRole("link", { name: "Release check" }).click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${senderId}$`));
  await expect(dialog).toBeHidden();
});

test("Caffold moving a Task into its worktree gives the instruction and asks for no sender", { tag: "@server-steady" }, async ({
  page,
}) => {
  const lookups = await routeSender(page, { state: "deleted" });
  const header = [
    "```caffold",
    'type = "worktree-continuation"',
    `instruction = "${instruction}"`,
    "```",
  ].join("\n");
  await openTask(page, [
    ...finishedTurn("turn-1", now, [userMessage("prompt", "Isolate this Task first.")]),
    ...finishedTurn("turn-2", now + 60_000, [
      userMessage("continue", "Write the plan.", {
        sentByAgent: { type: "worktree-continuation", instruction, header },
      }),
    ]),
  ]);

  await page.getByRole("button", { name: "Sent by an agent" }).click();
  const agentDialog = page.locator("caffold-task-agent-message-dialog");
  await expect(agentDialog.locator(".content-dialog-titles p")).toHaveText(
    "Worktree continuation",
  );
  const rows = await detailRows(agentDialog);
  expect(rows.map(([name]) => name)).toEqual(["Instruction", "Received"]);
  expect(rows[0][1]).toBe(instruction);
  await expect(agentDialog.locator("caffold-task-code-block pre")).toHaveText(header);
  expect(lookups).toEqual([]);
});

function taskPrompt({ replyTo } = {}) {
  const header = [
    "```caffold",
    'type = "task-prompt"',
    `fromTaskId = "${senderId}"`,
    `requestId = "${requestId}"`,
    ...(replyTo ? [`replyTo = "${replyTo}"`] : []),
    "```",
  ].join("\n");
  return {
    type: "task-prompt",
    fromTaskId: senderId,
    requestId,
    ...(replyTo ? { replyTo } : {}),
    header,
  };
}

function userMessage(itemId, text, payload = {}) {
  return { type: "user_message", itemId, text, ...payload };
}

// A finished turn: the messages it was given, then a command, the answer, and
// its end, each with the time Caffold saw it.
function finishedTurn(turnId, anchorMs, messages) {
  const event = (id, type, offset, payload) => ({
    id: `${turnId}:${id}`,
    threadId,
    type,
    summary: type.replaceAll("_", " "),
    payload: { turnId, ...payload },
    position: { anchorMs: anchorMs + offset, index: 0 },
    observedMs: anchorMs + offset,
  });
  return [
    ...messages.map(({ type, ...payload }, index) =>
      event(payload.itemId, type, (index + 1) * 1_000, payload),
    ),
    event("command", "command_execution", 10_000, {
      itemId: "command",
      command: "git status",
      cwd: "src",
      status: "completed",
      exitCode: 0,
      durationMs: 400,
    }),
    event("answer", "assistant_message", 20_000, {
      itemId: "answer",
      phase: "final",
      text: "Done.",
    }),
    event("completed", "turn_completed", 30_000, { status: "completed" }),
  ];
}

// Answers what the dialog asks about the sending Task, keeping each ID asked.
async function routeSender(page, reference) {
  const lookups = [];
  await page.route(/\/api\/tasks\/[^/]+\/reference$/, (route) => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.split("/")[3]);
    lookups.push(id);
    route.fulfill({ json: { threadId: id, ...reference } });
  });
  return lookups;
}

function completedTask() {
  return {
    id: threadId,
    threadId,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Agent messages",
    preview: "Messages between Tasks",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    worktree: null,
    createdMs: now,
    updatedMs: now,
    recencyMs: now,
    lastEventSummary: "Done.",
    unseen: false,
  };
}

function taskDetail(task, events, revision) {
  return {
    threadId: task.threadId,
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

async function openTask(page, events) {
  const task = completedTask();
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: taskDetail(task, events, 1) }),
  );
  await page.goto(`/tasks/${threadId}`);
  await emitTaskDetailBootstrap(page, taskDetail(task, events, 1));
}

async function detailRows(agentDialog) {
  return agentDialog
    .locator(".task-agent-message-dialog-details > div")
    .evaluateAll((rows) =>
      rows.map((row) => [
        row.querySelector("dt").textContent.trim(),
        row.querySelector("dd").textContent.trim(),
      ]),
    );
}
