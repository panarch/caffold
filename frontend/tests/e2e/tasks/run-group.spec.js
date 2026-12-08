import { expect, test } from "@playwright/test";
import {
  activateActionHint,
  enterActionHints,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import {
  PASTED_IMAGE_BASE64,
  activeTaskProjection,
  canonicalTaskState,
  captureReviewScreenshot,
  emitTaskDetailBootstrap,
  installEventSourceMock,
  isScrolledToBottom,
  mockAgentModels,
} from "../support/task-fixtures.js";
import { OTHER_WORK, TOOL_CALLS } from "../support/tool-call-fixture.js";

const threadId = "thread_command_group";
const turnId = "turn_command_group";
const now = 1_767_450_000_000;

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
  await installEventSourceMock(page, {
    registryKey: "__commandGroupSources",
    autoOpen: true,
  });
  await mockAgentModels(page);
});

test("a finished command folds into the group beside it and only its frame changes", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const task = activeTask();
  const fmt = commandEvent("fmt", now + 1_000, {
    command: "cargo fmt --check",
    status: "completed",
    exitCode: 0,
    durationMs: 1_250,
  });
  const clippy = commandEvent("clippy", now + 2_000, {
    command: "cargo clippy --all-targets",
    status: "inProgress",
  });
  await openTask(page, task, [started(), prompt(), fmt, clippy]);

  const conversation = page.locator("caffold-task-conversation");
  const standalone = conversation.locator(
    '.task-command > caffold-task-command[data-command-status="completed"]',
  );
  await expect(standalone).toHaveCount(1);
  const card = await rowGeometry(standalone);

  await emitTaskEvent(page, {
    ...clippy,
    payload: { ...clippy.payload, status: "completed", exitCode: 0, durationMs: 3_400 },
  }, 2);
  const group = conversation.locator(
    ".task-run-group > caffold-task-run-group",
  );
  const summary = group.locator(".task-run-group-summary");
  await expect(group).toHaveCount(1);
  await expect(conversation.locator(".task-command")).toHaveCount(0);
  await expect(summary).toContainText("Ran 2 commands");
  await expect(group.locator(".task-run-group-failed")).toBeHidden();
  // The group sits where the card was and is as tall as the card was.
  const folded = await hostGeometry(group);
  expect(folded.top).toBeCloseTo(card.top, 1);
  expect(folded.height).toBeCloseTo(card.height, 1);

  // A running command stays on its own until it ends, and a failure is
  // counted on the folded line.
  const cargoTest = commandEvent("test", now + 3_000, {
    command: "cargo test --package intentionally-missing",
    status: "inProgress",
  });
  await emitTaskEvent(page, cargoTest, 3);
  await expect(
    conversation.locator('.task-command > caffold-task-command[data-command-status="inProgress"]'),
  ).toHaveCount(1);
  await expect(summary).toContainText("Ran 2 commands");
  await emitTaskEvent(page, {
    ...cargoTest,
    payload: { ...cargoTest.payload, status: "failed", exitCode: 101, durationMs: 2_400 },
  }, 4);
  await expect(conversation.locator(".task-command")).toHaveCount(0);
  await expect(summary).toContainText("Ran 3 commands");
  await expect(group.locator(".task-run-group-failed")).toHaveText("1 failed");
  expect((await hostGeometry(group)).top).toBeCloseTo(card.top, 1);
  await expectNothingClipped(group);
  await captureReviewScreenshot(page, testInfo, "command-group-folded");

  await summary.click();
  await expect(group.locator(":scope > details")).toHaveAttribute("open", "");
  const rows = group.locator(".task-run-group-item > caffold-task-command");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText("cargo fmt --check");
  await expect(rows.nth(2)).toContainText("Failed");
  // The rows read exactly as the card did: only the frame moved to the group.
  const row = await rowGeometry(rows.nth(0));
  expect(row.status).toBeCloseTo(card.status, 1);
  expect(row.label).toBeCloseTo(card.label, 1);
  expect(row.action).toBeCloseTo(card.action, 1);
  expect(row.border).toBe(0);
  await expect(rows.nth(2)).toHaveAttribute("data-command-tone", "danger");
  await expectNothingClipped(group);
  await captureReviewScreenshot(page, testInfo, "command-group-expanded");
});

test("the empty thinking around commands folds in as rows as tall as a command", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  // How a Claude turn arrives: an empty thinking block where the agent
  // thought, before each command.
  const task = activeTask();
  const opening = emptyThinking("t1", now + 500);
  const status = commandEvent("status", now + 1_000, {
    command: "git status --short",
    status: "completed",
    exitCode: 0,
  });
  const between = emptyThinking("t2", now + 1_500);
  const diff = commandEvent("diff", now + 2_000, {
    command: "git diff --stat",
    status: "inProgress",
  });
  await openTask(page, task, [started(), prompt(), opening, status, between, diff]);

  const conversation = page.locator("caffold-task-conversation");
  // One finished command is not a group yet: the thinking reads as it did.
  await expect(conversation.locator(".task-event-status")).toHaveCount(2);
  await expect(conversation.locator(".task-run-group")).toHaveCount(0);
  // A command with no duration still ends its View output at the row's edge.
  const card = conversation.locator(
    '.task-command > caffold-task-command[data-command-status="completed"]',
  );
  expect(
    await card.evaluate((element) => {
      const row = element.shadowRoot.querySelector(".task-command-summary");
      const action = row.querySelector(".task-command-summary-action");
      return row.getBoundingClientRect().right -
        parseFloat(getComputedStyle(row).paddingRight) -
        action.getBoundingClientRect().right;
    }),
  ).toBeCloseTo(0, 1);

  await emitTaskEvent(page, {
    ...diff,
    payload: { ...diff.payload, status: "completed", exitCode: 0 },
  }, 2);
  await emitTaskEvent(page, emptyThinking("t3", now + 2_500), 3);
  const group = conversation.locator(
    ".task-run-group > caffold-task-run-group",
  );
  await expect(group).toHaveCount(1);
  await expect(conversation.locator(".task-event-status")).toHaveCount(0);
  await expect(group.locator(".task-run-group-summary")).toContainText(
    "Ran 2 commands",
  );

  await group.locator(".task-run-group-summary").click();
  const rows = group.locator(".task-run-group-item");
  await expect(rows).toHaveCount(5);
  expect(
    await rows.evaluateAll((items) =>
      items.map((item) =>
        item.classList.contains("task-run-group-thinking")
          ? `Thinking ${item.querySelector("time").textContent ? "with time" : "no time"}`
          : "command"
      )
    ),
  ).toEqual([
    "Thinking with time",
    "command",
    "Thinking with time",
    "command",
    "Thinking with time",
  ]);
  const heights = await rows.evaluateAll((items) =>
    [...new Set(items.map((item) =>
      Math.round(
        (item.getBoundingClientRect().height -
          parseFloat(getComputedStyle(item).borderTopWidth)) * 10,
      ) / 10
    ))]
  );
  expect(heights).toHaveLength(1);
  // Every row ends at the same right edge, View output and time alike.
  const rightEdges = await group
    .locator(".task-command-summary-action, .task-run-group-thinking-row > time")
    .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().right));
  expect(Math.max(...rightEdges) - Math.min(...rightEdges)).toBeLessThan(0.5);
  await expectNothingClipped(group);
  await captureReviewScreenshot(page, testInfo, "command-group-thinking");
});

test("an open group stays open when its finished turn folds into work details", { tag: "@server-changes" }, async ({
  page,
}) => {
  const task = activeTask();
  const fmt = commandEvent("fmt", now + 1_000, {
    command: "cargo fmt --check",
    status: "completed",
    exitCode: 0,
  });
  const clippy = commandEvent("clippy", now + 2_000, {
    command: "cargo clippy --all-targets",
    status: "completed",
    exitCode: 0,
  });
  const work = [
    emptyThinking("opening", now + 500),
    fmt,
    emptyThinking("between", now + 1_500),
    clippy,
    emptyThinking("closing", now + 2_500),
  ];
  await openTask(page, task, [started(), prompt(), ...work]);
  const conversation = page.locator("caffold-task-conversation");
  const activeGroup = conversation.locator(
    ".task-run-group > caffold-task-run-group",
  );
  await activeGroup.locator(".task-run-group-summary").click();
  await expect(activeGroup.locator(":scope > details")).toHaveAttribute("open", "");

  const completedTask = {
    ...task,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    updatedMs: now + 4_000,
    recencyMs: now + 4_000,
  };
  await emitTaskSync(
    page,
    taskDetail(completedTask, [
      started(),
      prompt(),
      ...work,
      finalMessage(now + 3_000),
      turnCompleted(now + 4_000),
    ], 5),
    5,
  );
  await expect(conversation.locator(".task-run-group")).toHaveCount(0);
  const workDetails = conversation.locator("caffold-task-work-details > details");
  await expect(workDetails.locator(".task-work-details-count")).toHaveText("1 update");
  await workDetails.locator(":scope > summary").click();
  await expect(workDetails.locator(".task-work-details-item")).toHaveCount(1);
  const group = workDetails.locator(
    ".task-work-details-run-group > caffold-task-run-group",
  );
  await expect(group.locator(":scope > details")).toHaveAttribute("open", "");
  await expect(
    group.locator(".task-run-group-item > caffold-task-command"),
  ).toHaveCount(2);
});

test("steering stays between command runs when a turn finishes and its history is reopened", { tag: "@server-changes" }, async ({ page }) => {
  const task = activeTask();
  const events = [
    started(),
    prompt(),
    commandEvent("format", now + 1_000, { command: "cargo fmt", status: "completed" }),
    commandEvent("check", now + 2_000, { command: "cargo check", status: "completed" }),
    turnEvent("event_steer", "user_message", now + 3_000, {
      itemId: "steer",
      text: "Check the screenshot too.",
      content: [{
        type: "image",
        url: `data:image/png;base64,${PASTED_IMAGE_BASE64}`,
        name: "screen.png",
      }],
    }),
    commandEvent("test", now + 4_000, { command: "cargo test", status: "completed" }),
  ];
  await openTask(page, task, events);

  const rows = page.locator("ol.task-conversation > li");
  await expect(rows).toHaveCount(4);
  await expect(rows).toContainText([
    "Run the checks.", "Ran 2 commands", "Check the screenshot too.", "cargo test",
  ]);

  const completedTask = {
    ...task,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
  };
  const history = [...events, finalMessage(now + 5_000), turnCompleted(now + 6_000)];
  await emitTaskSync(page, taskDetail(completedTask, history, 2), 2);

  const work = rows.locator("caffold-task-work-details");
  const summary = work.locator(":scope > details > summary");
  const steer = work.locator("caffold-task-user-message");
  await expect(rows).toHaveCount(3);
  await expect(rows).toContainText(["Run the checks.", "3 updates", "The checks ran."]);
  await expect(steer).toBeHidden();
  await summary.click();
  const items = work.locator(".task-work-details-body > article");
  await expect(items).toContainText(["Ran 2 commands", "Check the screenshot too.", "cargo test"]);
  const preview = steer.getByRole("button", { name: "Preview screen.png" });
  await preview.scrollIntoViewIfNeeded();
  await activateActionHint(page, /Preview screen\.png$/);
  const dialog = page.locator("caffold-task-image-preview-dialog > caffold-task-content-dialog > dialog:modal");
  await expect(dialog.locator("header p")).toHaveText("screen.png");

  await openTask(page, completedTask, history);
  await expect(rows).toHaveCount(3);
  await expect(steer).toBeHidden();
  await summary.click();
  await expect(items).toHaveCount(3);
  await expect(items).toContainText(["Ran 2 commands", "Check the screenshot too.", "cargo test"]);
  await expect(preview).toBeVisible();
});

test("work details offer a folded group's rows to the keyboard only while it is open", { tag: "@server-steady" }, async ({
  page,
}) => {
  const task = {
    ...activeTask(),
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
  };
  const events = [
    started(),
    prompt(),
    commandEvent("fmt", now + 1_000, {
      command: "cargo fmt --check",
      status: "completed",
      exitCode: 0,
    }),
    commandEvent("clippy", now + 2_000, {
      command: "cargo clippy --all-targets",
      status: "completed",
      exitCode: 0,
    }),
    commandEvent("test", now + 3_000, {
      command: "cargo test --package intentionally-missing",
      status: "failed",
      exitCode: 101,
      output: "error: package `intentionally-missing` was not found",
    }),
    turnEvent("event_thinking", "reasoning", now + 4_000, {
      itemId: "thinking",
      summary: ["The package name is wrong."],
    }),
    commandEvent("retry", now + 5_000, {
      command: "cargo test --workspace",
      status: "completed",
      exitCode: 0,
    }),
    finalMessage(now + 6_000),
    turnCompleted(now + 7_000),
  ];
  await openTask(page, task, events);

  const conversation = page.locator("caffold-task-conversation");
  const workDetails = conversation.locator("caffold-task-work-details > details");
  await expect(workDetails.locator(".task-work-details-count")).toHaveText("3 updates");
  await activateActionHint(page, /Expand (?:Worked for|Work details)/);
  await expect(workDetails).toHaveAttribute("open", "");
  const group = workDetails.locator(
    ".task-work-details-run-group > caffold-task-run-group",
  );
  await expect(group).toContainText("Ran 3 commands");
  await expect(group).toContainText("1 failed");
  await expect(
    workDetails.locator(".task-work-details-command > caffold-task-command"),
  ).toHaveCount(1);

  let hints = await enterActionHints(page);
  await expect(hints.getByLabel("Expand Ran 3 commands")).toBeVisible();
  await expect(hints.getByLabel(/View output$/)).toHaveCount(1);
  await page.keyboard.press("Escape");

  await activateActionHint(page, "Expand Ran 3 commands");
  await expect(group.locator(":scope > details")).toHaveAttribute("open", "");
  hints = await enterActionHints(page);
  await expect(hints.getByLabel("Collapse Ran 3 commands")).toBeVisible();
  await expect(hints.getByLabel(/View output$/)).toHaveCount(4);
  await page.keyboard.press("Escape");

  await group
    .locator(".task-run-group-item")
    .nth(2)
    .getByRole("button", { name: "View output" })
    .click();
  const commandOutput = page.locator("caffold-task-command-dialog > caffold-task-content-dialog");
  await expect(commandOutput.locator(":scope > dialog")).toHaveAttribute("open", "");
  await expect(commandOutput).toContainText("intentionally-missing");
});

test("a reader anchored on a command keeps their place when it folds into a group", { tag: ["@server-changes", "@webkit"] }, async ({
  page,
}) => {
  const task = activeTask();
  const progress = (index, anchorMs) =>
    turnEvent(`event_progress_${index}`, "assistant_message", anchorMs, {
      itemId: `progress_${index}`,
      phase: "progress",
      text: `Progress note ${index}: ${"the checks keep running while this note stays readable. ".repeat(4)}`,
    });
  const lint = commandEvent("lint", now + 20_000, {
    command: "npm run lint",
    status: "completed",
    exitCode: 0,
  });
  const build = commandEvent("build", now + 21_000, {
    command: "cargo build",
    status: "inProgress",
    output: "Compiling caffold v0.19.0",
  });
  const docs = commandEvent("docs", now + 22_000, {
    command: "uv run zensical build --strict",
    status: "completed",
    exitCode: 0,
  });
  const events = [
    started(),
    prompt(),
    ...Array.from({ length: 8 }, (_, index) => progress(index, now + 1_000 + index)),
    lint,
    build,
    docs,
    ...Array.from({ length: 8 }, (_, index) =>
      progress(index + 8, now + 30_000 + index)
    ),
  ];
  await openTask(page, task, events);

  const conversation = page.locator("caffold-task-conversation");
  const scroller = conversation.locator(".task-conversation-scroll");
  await expect(conversation.locator(".task-assistant-message")).toHaveCount(16);
  await expect
    .poll(() =>
      conversation
        .locator("caffold-task-markdown")
        .evaluateAll((elements) =>
          elements.every((element) => element.dataset.renderState !== "loading")
        ),
    )
    .toBe(true);
  const docsEntry = conversation.locator('.task-command[data-event-id="event_command_docs"]');
  await docsEntry.evaluate((entry) => {
    const scroller = entry.closest(".task-conversation-scroll");
    scroller.scrollTop +=
      entry.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 40;
    scroller.dispatchEvent(new Event("scroll"));
  });
  const readingOffset = await entryOffset(docsEntry);
  // WebKit scrolls to whole pixels, which leaves the command within a pixel.
  expect(Math.abs(readingOffset - 40)).toBeLessThan(1);
  expect(await isScrolledToBottom(scroller)).toBe(false);

  await emitTaskEvent(page, {
    ...build,
    payload: { ...build.payload, status: "completed", exitCode: 0 },
  }, 2);
  const groupEntry = conversation.locator(".task-run-group");
  await expect(groupEntry.locator("caffold-task-run-group")).toContainText(
    "Ran 3 commands",
  );
  await expect(docsEntry).toHaveCount(0);
  // Within a pixel again: WebKit can place the group only at a whole pixel.
  const offsetFromReading = async () =>
    Math.abs((await entryOffset(groupEntry)) - readingOffset);
  await expect.poll(offsetFromReading).toBeLessThan(1);

  // Opening the group keeps its line where the reader is looking.
  const summary = groupEntry.locator(".task-run-group-summary");
  await summary.click();
  await expect(
    groupEntry.locator("caffold-task-run-group > details"),
  ).toHaveAttribute("open", "");
  await expect.poll(offsetFromReading).toBeLessThan(1);
});

test("finished tool calls fold into a group that reads as a group of commands does", { tag: ["@desktop", "@phone"] }, async ({
  page,
}, testInfo) => {
  const task = activeTask();
  const running = toolCall("grokRunning", now + 4_000);
  await openTask(page, task, [
    started(),
    prompt(),
    commandEvent("fmt", now + 1_000, {
      command: "cargo fmt --check",
      status: "completed",
      exitCode: 0,
    }),
    commandEvent("clippy", now + 2_000, {
      command: "cargo clippy --all-targets",
      status: "completed",
      exitCode: 0,
    }),
    progress("between", now + 2_500),
    toolCall("codexMcp", now + 3_000),
    running,
  ]);

  const conversation = page.locator("caffold-task-conversation");
  const commandGroup = conversation
    .locator(".task-run-group > caffold-task-run-group")
    .filter({ hasText: "Ran 2 commands" });
  const standalone = conversation.locator(".task-tool-call > caffold-task-tool-call");
  await expect(commandGroup).toHaveCount(1);
  // One finished call is not a group yet, and a running one stays on its own.
  await expect(standalone).toHaveCount(2);
  const card = await hostGeometry(standalone.first());

  await emitTaskEvent(page, {
    ...running,
    payload: { ...running.payload, ...TOOL_CALLS.grokFinished },
  }, 2);
  const group = conversation
    .locator(".task-run-group > caffold-task-run-group")
    .filter({ hasText: "Called" });
  const summary = group.locator(".task-run-group-summary");
  await expect(summary).toContainText("Called 2 tools");
  await expect(standalone).toHaveCount(0);
  await expect(group.locator(".task-run-group-failed")).toBeHidden();
  // The group sits where the first call's row was and is as tall as it was,
  // and as tall as a folded group of commands.
  const folded = await hostGeometry(group);
  expect(folded.top).toBeCloseTo(card.top, 1);
  expect(folded.height).toBeCloseTo(card.height, 1);
  expect(folded.height).toBeCloseTo((await hostGeometry(commandGroup)).height, 1);

  await emitTaskEvent(page, toolCall("failed", now + 5_000), 3);
  await emitTaskEvent(page, toolCall("longName", now + 6_000), 4);
  await expect(summary).toContainText("Called 4 tools");
  await expect(group.locator(".task-run-group-failed")).toHaveText("1 failed");
  await expectNothingClipped(group);
  await captureReviewScreenshot(page, testInfo, "tool-call-group-folded");

  await commandGroup.locator(".task-run-group-summary").click();
  await summary.click();
  await expect(group.locator(":scope > details")).toHaveAttribute("open", "");
  const rows = group.locator(".task-run-group-item > caffold-task-tool-call");
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toContainText("create_note");
  await expect(rows.nth(2)).toHaveAttribute("data-tool-call-tone", "danger");
  // A call's row in the group reads as a command's row in its group: no frame
  // of its own, the same height, and the same edges.
  const commandRow = await rowGeometry(
    commandGroup.locator(".task-run-group-item > caffold-task-command").first(),
  );
  for (let index = 0; index < 4; index += 1) {
    const row = await rowGeometry(rows.nth(index), "tool-call");
    expect(row.height).toBeCloseTo(commandRow.height, 1);
    expect(row.status).toBeCloseTo(commandRow.status, 1);
    expect(row.action).toBeCloseTo(commandRow.action, 1);
    expect(row.border).toBe(0);
  }
  expect(
    await rows.nth(3).evaluate((element) => {
      const label = element.shadowRoot.querySelector(".task-tool-call-summary-label");
      return {
        ellipsized: label.scrollWidth > label.clientWidth,
        overflow: element.scrollWidth - element.clientWidth,
      };
    }),
  ).toEqual({ ellipsized: true, overflow: 0 });
  await expectNothingClipped(group);
  await captureReviewScreenshot(page, testInfo, "tool-call-group-expanded");
});

test("a command or other work between tool calls keeps them apart", { tag: "@server-steady" }, async ({
  page,
}) => {
  await openTask(page, activeTask(), [
    started(),
    prompt(),
    toolCall("claudeRead", now + 1_000),
    otherWork("compaction", now + 2_000),
    toolCall("claudeMcp", now + 3_000),
    commandEvent("status", now + 4_000, {
      command: "git status --short",
      status: "completed",
      exitCode: 0,
    }),
    toolCall("codexMcp", now + 5_000),
    toolCall("antigravityMcp", now + 6_000),
  ]);

  const conversation = page.locator("caffold-task-conversation");
  const entries = conversation.locator(".task-conversation > li");
  await expect(conversation.locator(".task-run-group")).toHaveCount(1);
  expect(
    await entries.evaluateAll((items) =>
      items
        .map((item) =>
          ["task-tool-call", "task-tool-card", "task-command", "task-run-group"].find(
            (name) => item.classList.contains(name),
          )
        )
        .filter(Boolean)
    ),
  ).toEqual([
    "task-tool-call",
    "task-tool-card",
    "task-tool-call",
    "task-command",
    "task-run-group",
  ]);
  await expect(conversation.locator(".task-run-group-summary")).toContainText(
    "Called 2 tools",
  );
});

test("an open group of tool calls stays open in work details and offers each call's View details", { tag: "@server-changes" }, async ({
  page,
}) => {
  const task = activeTask();
  const read = toolCall("claudeRead", now + 1_000);
  const mcp = toolCall("claudeMcp", now + 2_000);
  await openTask(page, task, [started(), prompt(), read, mcp]);
  const conversation = page.locator("caffold-task-conversation");
  const activeGroup = conversation.locator(
    ".task-run-group > caffold-task-run-group",
  );
  await activeGroup.locator(".task-run-group-summary").click();
  await expect(activeGroup.locator(":scope > details")).toHaveAttribute("open", "");

  const completedTask = {
    ...task,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    updatedMs: now + 4_000,
    recencyMs: now + 4_000,
  };
  await emitTaskSync(
    page,
    taskDetail(completedTask, [
      started(),
      prompt(),
      read,
      mcp,
      finalMessage(now + 3_000),
      turnCompleted(now + 4_000),
    ], 5),
    5,
  );
  await expect(conversation.locator(".task-run-group")).toHaveCount(0);
  const workDetails = conversation.locator("caffold-task-work-details > details");
  await expect(workDetails.locator(".task-work-details-count")).toHaveText("1 update");
  await activateActionHint(page, /Expand (?:Worked for|Work details)/);
  const group = workDetails.locator(
    ".task-work-details-run-group > caffold-task-run-group",
  );
  await expect(group.locator(":scope > details")).toHaveAttribute("open", "");

  const hints = await enterActionHints(page);
  await expect(hints.getByLabel("Collapse Called 2 tools")).toBeVisible();
  const viewDetails = hints.getByLabel("View details");
  await expect(viewDetails).toHaveCount(2);
  const code = await viewDetails.first().getAttribute("data-action-hint-code");
  await page.keyboard.type(code.toLowerCase());

  const dialog = page.locator("caffold-task-tool-call-dialog > caffold-task-content-dialog > dialog");
  await expect(dialog).toBeVisible();
  await expect(page.locator('caffold-task-tool-call-dialog [data-tool-call-dialog-section="input"] pre')).toHaveText(
    JSON.stringify(TOOL_CALLS.claudeRead.input, null, 2),
  );
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(
    group
      .locator(".task-run-group-item > caffold-task-tool-call")
      .first()
      .getByRole("button", { name: "View details" }),
  ).toBeFocused();
});

function activeTask() {
  return {
    id: threadId,
    threadId,
    ...canonicalTaskState("active", {
      turnId,
      startedAtMs: now,
      latestTurnStatus: "inProgress",
    }),
    title: "Command groups",
    preview: "Running the checks",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    worktree: null,
    createdMs: now,
    updatedMs: now,
    recencyMs: now,
    lastEventSummary: "Running command",
    unseen: false,
  };
}

function started() {
  return turnEvent("event_turn_started", "turn_started", now, {
    status: "inProgress",
  });
}

function prompt() {
  return turnEvent("event_prompt", "user_message", now + 100, {
    itemId: "prompt",
    text: "Run the checks.",
  });
}

function finalMessage(anchorMs) {
  return turnEvent("event_final", "assistant_message", anchorMs, {
    itemId: "final",
    phase: "final",
    text: "The checks ran.",
  });
}

function turnCompleted(anchorMs) {
  return turnEvent("event_turn_completed", "turn_completed", anchorMs, {
    status: "completed",
  });
}

function progress(itemId, anchorMs) {
  return turnEvent(`event_${itemId}`, "assistant_message", anchorMs, {
    itemId,
    phase: "progress",
    text: "Now the notes.",
  });
}

function emptyThinking(itemId, anchorMs) {
  return {
    ...turnEvent(`event_thinking_${itemId}`, "reasoning", anchorMs, {
      itemId,
      summary: [],
      content: [""],
    }),
    observedMs: anchorMs,
  };
}

function commandEvent(itemId, anchorMs, payload) {
  return turnEvent(`event_command_${itemId}`, "command_execution", anchorMs, {
    itemId,
    cwd: "src",
    ...payload,
  });
}

function toolCall(name, anchorMs) {
  return turnEvent(`event_tool_${name}`, "tool_call", anchorMs, {
    itemId: `tool_${name}`,
    ...TOOL_CALLS[name],
  });
}

function otherWork(name, anchorMs) {
  return turnEvent(`event_work_${name}`, "other_work", anchorMs, {
    itemId: `work_${name}`,
    ...OTHER_WORK[name],
  });
}

function turnEvent(id, type, anchorMs, payload = {}) {
  return {
    id,
    threadId,
    type,
    summary: type.replaceAll("_", " "),
    payload: { turnId, ...payload },
    position: { anchorMs, index: 0 },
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

async function openTask(page, task, events) {
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${threadId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: taskDetail(task, events, 1) }),
  );
  await page.goto(`/tasks/${threadId}`);
  await emitTaskDetailBootstrap(page, taskDetail(task, events, 1));
}

async function emitTaskEvent(page, event, revision) {
  await page.evaluate(({ threadId, event, revision }) => {
    const source = window.__commandGroupSources.find((candidate) =>
      candidate.url.includes(`/api/tasks/${threadId}/stream`),
    );
    source.emit("task-event", {
      threadId,
      revision,
      eventRevision: revision,
      event,
    });
  }, { threadId, event, revision });
}

async function emitTaskSync(page, detail, revision) {
  await page.evaluate(({ threadId, detail, revision }) => {
    const source = window.__commandGroupSources.find((candidate) =>
      candidate.url.includes(`/api/tasks/${threadId}/stream`),
    );
    source.emit("task-sync", { threadId, revision, detail });
  }, { threadId, detail, revision });
}

// A command or tool call row's frame and the edges of what it shows, measured
// from the top of the conversation list so scrolling cannot move them.
async function rowGeometry(row, kind = "command") {
  return row.evaluate((element, { listElement, kind }) => {
    const box = element.getBoundingClientRect();
    const list = listElement.getBoundingClientRect();
    const edge = (part, side) =>
      element.shadowRoot
        .querySelector(`.task-${kind}-summary-${part}`)
        .getBoundingClientRect()[side];
    return {
      top: box.top - list.top,
      height: box.height,
      status: edge("status", "left"),
      label: edge("label", "left"),
      action: edge("action", "right"),
      border: parseFloat(getComputedStyle(element).borderTopWidth),
    };
  }, {
    listElement: await row.page().locator(".task-conversation").elementHandle(),
    kind,
  });
}

async function hostGeometry(locator) {
  return locator.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const list = element.closest(".task-conversation").getBoundingClientRect();
    return { top: box.top - list.top, height: box.height };
  });
}

async function entryOffset(entry) {
  return entry.evaluate((element) => {
    const scroller = element.closest(".task-conversation-scroll");
    return element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  });
}

async function expectNothingClipped(group) {
  expect(
    await group.evaluate((element) =>
      [
        element,
        element.shadowRoot.querySelector(".task-run-group-label"),
        element.shadowRoot.querySelector(".task-run-group-results"),
      ].map((node) => node.scrollWidth - node.clientWidth),
    ),
  ).toEqual([0, 0, 0]);
}
