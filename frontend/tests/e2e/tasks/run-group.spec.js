import { expect, test } from "@playwright/test";
import {
  activateActionHint,
  enterActionHints,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { waitForDialogMotion } from "../support/dialog-frame.js";
import { setPageDisplayLocale } from "../support/display-locale.js";
import { importPageModule } from "../support/page-modules.js";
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

const taskId = "thread_command_group";
const turnId = "turn_command_group";
const now = 1_767_450_000_000;

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
  await page.clock.setFixedTime(now + 161_000);
  await installEventSourceMock(page, {
    registryKey: "__commandGroupSources",
    autoOpen: true,
  });
  await mockAgentModels(page);
});

test("a command joins its group when it starts and the folded row stays put", { tag: "@all-viewports" }, async ({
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
  await openTask(page, task, [started(), prompt(), fmt]);

  const conversation = page.locator("caffold-conversation");
  const standalone = conversation.locator(
    '.task-command > caffold-command[data-command-status="completed"]',
  );
  await expect(standalone).toHaveCount(1);
  const card = await rowGeometry(standalone);

  await emitTaskEvent(page, clippy, 2);
  const group = conversation.locator(
    ".task-run-group > caffold-run-group",
  );
  const summary = group.locator(".task-run-group-summary");
  await expect(group).toHaveCount(1);
  await expect(conversation.locator(".task-command")).toHaveCount(0);
  await expect(summary).toContainText("2 commands");
  const progress = summary.locator(".task-run-group-progress");
  await expect(summary).toHaveAccessibleName("2 commands Running");
  await expect(progress).toBeVisible();
  await expect(group.locator(".task-run-group-failed")).toBeHidden();
  // The group sits where the card was and is as tall as the card was.
  const folded = await hostGeometry(group);
  expect(folded.top).toBeCloseTo(card.top, 1);
  expect(folded.height).toBeCloseTo(card.height, 1);

  await emitTaskEvent(page, {
    ...clippy,
    payload: { ...clippy.payload, status: "completed", exitCode: 0, durationMs: 3_400 },
  }, 3);
  await expect(progress).toBeHidden();
  expect(await hostGeometry(group)).toEqual(folded);

  const cargoTest = commandEvent("test", now + 3_000, {
    command: "cargo test --package intentionally-missing",
    status: "inProgress",
  });
  await emitTaskEvent(page, cargoTest, 4);
  await expect(summary).toContainText("3 commands");
  await expect(progress).toBeVisible();
  await expect(conversation.locator(".task-command")).toHaveCount(0);
  expect(await hostGeometry(group)).toEqual(folded);

  await emitTaskEvent(page, {
    ...cargoTest,
    payload: { ...cargoTest.payload, status: "failed", exitCode: 101, durationMs: 2_400 },
  }, 5);
  await expect(progress).toBeHidden();
  await expect(conversation.locator(".task-command")).toHaveCount(0);
  await expect(summary).toContainText("3 commands");
  await expect(group.locator(".task-run-group-failed")).toHaveText("1");
  await expect(summary).toHaveAccessibleName("3 commands 1 failed");
  expect((await hostGeometry(group)).top).toBeCloseTo(card.top, 1);
  await expectSummaryEdges(summary, card);
  await expectNothingClipped(group);
  await captureReviewScreenshot(page, testInfo, "command-group-folded");

  await summary.click();
  await expect(group.locator(":scope > details")).toHaveAttribute("open", "");
  const rows = group.locator(".task-run-group-item > caffold-command");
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

test("an automatic approval with a target stays out of the timeline even if its command never arrives", { tag: "@server-changes" }, async ({
  page,
}) => {
  const decision = (id, targetItemId, percent) => ({
    ...turnEvent(id, "approval_resolved", now + 200 + percent, {
      approvalId: id,
      targetItemId,
      outcome: "allow",
      reviewed: { provider: "OpenAI", concern: percent / 100, allows: true },
    }),
    summary: `Approved by OpenAI · ${percent}% concern`,
    observedMs: now + 200 + percent,
  });
  const task = activeTask();
  const events = [
    started(),
    prompt(),
    decision("first", "late", 2),
    decision("second", "absent", 3),
    decision("third", null, 4),
  ];
  await openTask(page, task, events);

  const capsules = page.locator("caffold-event-capsule .task-event-capsule");
  await expect(capsules).toHaveText(["Approved by OpenAI · 4% concern"]);
  await expect(page.locator("caffold-event-capsule time")).toBeVisible();

  const command = commandEvent("late", now + 300, { command: "pwd", status: "completed" });
  await emitTaskEvent(page, command, 2);
  await page.getByRole("button", { name: "View output" }).click();
  const decisions = page.locator("caffold-command-dialog dd").filter({ hasText: "OpenAI" });
  await expect(decisions).toContainText("OpenAI · 2% sure this needs your confirmation");
  await expect(decisions.locator("time")).toBeVisible();
  await page.keyboard.press("Escape");

  const idle = { ...task, ...canonicalTaskState("idle", { latestTurnStatus: "completed" }) };
  const ended = [...events, command, finalMessage(now + 400), turnCompleted(now + 500)];
  await emitTaskSync(page, taskDetail(idle, ended, 3), 3);

  await page.locator("caffold-work-details > details > summary").click();
  await expect(capsules).toHaveText(["Approved by OpenAI · 4% concern"]);
});

test("only the approved attempt shows the decision in View output", { tag: ["@all-viewports", "@webkit"] }, async ({
  page,
}, testInfo) => {
  const command = "gh api repos/example/project/commits/main";
  const first = commandEvent("first", now + 200, { command, status: "failed", exitCode: 1 });
  const retry = commandEvent("retry", now + 300, { command, status: "inProgress" });

  const reviewed = { provider: "OpenAI", concern: 0.02, allows: true };
  const answer = {
    ...turnEvent("answer", "approval_resolved", now + 500, {
      approvalId: "permission",
      targetItemId: "retry",
      outcome: "allow",
      reviewed,
    }),
    summary: "Approved by OpenAI · 2% concern",
    observedMs: now + 500,
  };

  const task = activeTask();
  const events = [started(), prompt(), first, retry];
  await openTask(page, task, events);

  const group = page.locator("caffold-run-group");
  await group.locator("summary").click();
  const actions = group.getByRole("button", { name: "View output" });
  const output = page.locator("caffold-command-dialog");
  const dialog = output.getByRole("dialog", { name: "Command output" });
  const decision = output.locator(".task-command-dialog-details > div")
    .filter({ has: page.getByText(/^(Automatic approval|자동 승인)$/) })
    .locator("dd");

  await actions.nth(1).click();
  await expect(dialog).toBeVisible();
  await expect(decision).toHaveCount(0);

  await waitForDialogMotion(dialog);
  const script = output.locator(".task-command-dialog-details code").first();
  await script.evaluate((element) => {
    const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode();
    window.getSelection().setBaseAndExtent(text, 0, text, text.length);
  });
  const selection = () => page.evaluate(() => window.getSelection().toString());
  expect(await selection()).toBe(command);

  const completed = { ...retry, payload: { ...retry.payload, status: "completed", output: "ok" } };
  const updated = [started(), prompt(), first, completed, answer];
  await emitTaskSync(page, taskDetail(task, updated, 2), 2);

  await expect(decision).toContainText("OpenAI · 2% sure this needs your confirmation");
  await expect(decision.locator("time")).toBeVisible();
  await expect(output.locator("pre")).toHaveText("ok");
  await expect(page.locator("caffold-event-capsule")).toHaveCount(0);
  expect(await selection()).toBe(command);
  await page.evaluate(() => window.getSelection().removeAllRanges());

  await setPageDisplayLocale(page, "ko");
  await expect(decision).toContainText("OpenAI · 사용자 확인이 필요할 확률 2%");
  await expect(output.getByRole("button", { name: "명령 출력 닫기" })).toBeVisible();
  expect(await decision.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await captureReviewScreenshot(page, testInfo, "command-automatic-approval");

  await page.keyboard.press("Escape");
  await expect(group.getByRole("button", { name: "출력 보기" }).nth(1)).toBeFocused();

  await setPageDisplayLocale(page, "en");
  await actions.first().click();
  await expect(dialog).toBeVisible();
  await expect(decision).toHaveCount(0);
  await page.keyboard.press("Escape");

  const idle = { ...task, ...canonicalTaskState("idle", { latestTurnStatus: "completed" }) };
  const ended = [...updated, finalMessage(now + 600), turnCompleted(now + 700)];
  await emitTaskSync(page, taskDetail(idle, ended, 3), 3);

  await page.locator("caffold-work-details > details > summary").click();
  await expect(group.locator("summary")).toHaveAccessibleName("2 commands 1 failed");
  await expect(page.locator("caffold-event-capsule")).toHaveCount(0);
  await actions.nth(1).click();
  await expect(decision).toContainText("OpenAI · 2%");
});

test("a second running command shares the first row without moving the working status", { tag: ["@all-viewports", "@webkit"] }, async ({
  page,
}) => {
  const first = commandEvent("list", now + 1_000, { command: "ls", status: "inProgress" });
  const second = commandEvent("path", now + 2_000, { command: "pwd", status: "inProgress" });
  await openTask(page, activeTask(), [
    started(),
    prompt(),
    ...Array.from({ length: 24 }, (_, index) => progress(index, now + 500 + index)),
    first,
  ]);

  const scroller = page.locator(".task-conversation-scroll");
  const status = scroller.locator(".task-turn-active");
  await expect(scroller.locator('.task-command > caffold-command[data-command-tone="active"]')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  expect(await scroller.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  await expect.poll(() => isScrolledToBottom(scroller)).toBe(true);
  await expect(status).toBeInViewport({ ratio: 1 });
  const before = await status.boundingBox();
  const height = await scroller.evaluate((element) => element.scrollHeight);

  await emitTaskEvent(page, second, 2);
  const group = scroller.locator(".task-run-group > caffold-run-group");
  await expect(group.locator(".task-run-group-summary")).toHaveAccessibleName("2 commands Running");
  await expect(group.locator('[data-command-tone="active"]')).toHaveCount(0);
  await expect(scroller.locator(".task-command")).toHaveCount(0);
  expect(await scroller.evaluate((element) => element.scrollHeight)).toBe(height);
  expect(Math.abs((await status.boundingBox()).y - before.y)).toBeLessThanOrEqual(1);
  expect(await isScrolledToBottom(scroller)).toBe(true);
  await group.locator(".task-run-group-summary").click();
  await expect(group.locator('[data-command-tone="active"]')).toHaveCount(2);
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
  await openTask(page, task, [started(), prompt(), opening, status, between]);

  const conversation = page.locator("caffold-conversation");
  // One finished command is not a group yet: the thinking reads as it did.
  await expect(conversation.locator(".task-event-status")).toHaveCount(2);
  await expect(conversation.locator(".task-run-group")).toHaveCount(0);
  // A command with no duration still ends its View output at the row's edge.
  const card = conversation.locator(
    '.task-command > caffold-command[data-command-status="completed"]',
  );
  expect(
    await card.evaluate((element) => {
      const row = element.shadowRoot.querySelector(".task-command-summary");
      const text = document.createRange();
      text.selectNodeContents(row.querySelector(".task-command-summary-action"));
      return row.getBoundingClientRect().right -
        parseFloat(getComputedStyle(row).paddingRight) -
        text.getBoundingClientRect().right;
    }),
  ).toBeCloseTo(0, 1);

  await emitTaskEvent(page, diff, 2);
  await expect(conversation.locator(".task-run-group-progress")).toBeVisible();
  await expect(conversation.locator(".task-event-status")).toHaveCount(0);

  await emitTaskEvent(page, {
    ...diff,
    payload: { ...diff.payload, status: "completed", exitCode: 0 },
  }, 3);
  await emitTaskEvent(page, emptyThinking("t3", now + 2_500), 4);
  const group = conversation.locator(
    ".task-run-group > caffold-run-group",
  );
  await expect(group).toHaveCount(1);
  await expect(conversation.locator(".task-event-status")).toHaveCount(0);
  await expect(group.locator(".task-run-group-summary")).toContainText(
    "2 commands",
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
  // Every row's text ends at the same right edge, View output and time alike.
  const rightEdges = await group
    .locator(".task-command-summary-action, .task-run-group-thinking-row > time")
    .evaluateAll((nodes) =>
      nodes.map((node) => {
        const text = document.createRange();
        text.selectNodeContents(node);
        return text.getBoundingClientRect().right;
      }),
    );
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

  const conversation = page.locator("caffold-conversation");
  const activeGroup = conversation.locator(
    ".task-run-group > caffold-run-group",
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
  const workDetails = conversation.locator("caffold-work-details > details");
  await expect(workDetails.locator(".task-work-details-count")).toHaveText("1 update");
  await workDetails.locator(":scope > summary").click();
  await expect(workDetails.locator(".task-work-details-item")).toHaveCount(1);
  const group = workDetails.locator(
    ".task-work-details-run-group > caffold-run-group",
  );
  await expect(group.locator(":scope > details")).toHaveAttribute("open", "");
  await expect(
    group.locator(".task-run-group-item > caffold-command"),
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
    "Run the checks.", "2 commands", "Check the screenshot too.", "cargo test",
  ]);

  const completedTask = {
    ...task,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
  };
  const history = [...events, finalMessage(now + 5_000), turnCompleted(now + 6_000)];
  await emitTaskSync(page, taskDetail(completedTask, history, 2), 2);

  const work = rows.locator("caffold-work-details");
  const summary = work.locator(":scope > details > summary");
  const steer = work.locator("caffold-user-message");
  await expect(rows).toHaveCount(3);
  await expect(rows).toContainText(["Run the checks.", "3 updates", "The checks ran."]);
  await expect(steer).toBeHidden();
  await summary.click();
  const items = work.locator(".task-work-details-body > article");
  await expect(items).toContainText(["2 commands", "Check the screenshot too.", "cargo test"]);
  const preview = steer.getByRole("button", { name: "Preview screen.png" });
  await preview.scrollIntoViewIfNeeded();
  await activateActionHint(page, /Preview screen\.png$/);
  const dialog = page.locator("caffold-image-preview-dialog > caffold-content-dialog > dialog:modal");
  await expect(dialog.locator("header p")).toHaveText("screen.png");

  await openTask(page, completedTask, history);
  await expect(rows).toHaveCount(3);
  await expect(steer).toBeHidden();
  await summary.click();
  await expect(items).toHaveCount(3);
  await expect(items).toContainText(["2 commands", "Check the screenshot too.", "cargo test"]);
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

  const conversation = page.locator("caffold-conversation");
  const workDetails = conversation.locator("caffold-work-details > details");
  await expect(workDetails.locator(".task-work-details-count")).toHaveText("3 updates");
  await activateActionHint(page, /Expand (?:Worked for|Work details)/);
  await expect(workDetails).toHaveAttribute("open", "");
  const group = workDetails.locator(
    ".task-work-details-run-group > caffold-run-group",
  );
  await expect(group).toContainText("3 commands");
  await expect(group).toContainText("1 failed");
  await expect(
    workDetails.locator(".task-work-details-command > caffold-command"),
  ).toHaveCount(1);

  let hints = await enterActionHints(page);
  await expect(hints.getByLabel("Expand 3 commands")).toBeVisible();
  await expect(hints.getByLabel(/View output$/)).toHaveCount(1);
  await page.keyboard.press("Escape");

  await activateActionHint(page, "Expand 3 commands");
  await expect(group.locator(":scope > details")).toHaveAttribute("open", "");
  hints = await enterActionHints(page);
  await expect(hints.getByLabel("Collapse 3 commands")).toBeVisible();
  await expect(hints.getByLabel(/View output$/)).toHaveCount(4);
  await page.keyboard.press("Escape");

  await group
    .locator(".task-run-group-item")
    .nth(2)
    .getByRole("button", { name: "View output" })
    .click();
  const commandOutput = page.locator("caffold-command-dialog > caffold-content-dialog");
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

  const build = commandEvent("build", now + 21_000, {
    command: "cargo build",
    status: "inProgress",
    output: "Compiling caffold v0.19.0",
  });
  const docs = commandEvent("docs", now + 22_000, {
    command: "node --test docs/tests/*.test.mjs",
    status: "completed",
    exitCode: 0,
  });
  const events = [
    started(),
    prompt(),
    ...Array.from({ length: 8 }, (_, index) => progress(index, now + 1_000 + index)),
    docs,
    ...Array.from({ length: 8 }, (_, index) =>
      progress(index + 8, now + 30_000 + index)
    ),
  ];
  await openTask(page, task, events);

  const conversation = page.locator("caffold-conversation");
  const scroller = conversation.locator(".task-conversation-scroll");
  await expect(conversation.locator(".task-assistant-message")).toHaveCount(16);
  await expect
    .poll(() =>
      conversation
        .locator("caffold-markdown")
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

  // An earlier command arrives while the reader is looking at the later one.
  await emitTaskEvent(page, build, 2);
  const groupEntry = conversation.locator(".task-run-group");
  await expect(groupEntry.locator(".task-run-group-progress")).toBeVisible();
  await expect(docsEntry).toHaveCount(0);
  // Within a pixel again: WebKit can place the group only at a whole pixel.
  const offsetFromReading = async () =>
    Math.abs((await entryOffset(groupEntry)) - readingOffset);
  await expect.poll(offsetFromReading).toBeLessThan(1);

  await emitTaskEvent(page, {
    ...build,
    payload: { ...build.payload, status: "completed", exitCode: 0 },
  }, 3);
  await expect(groupEntry.locator(".task-run-group-progress")).toBeHidden();
  await expect.poll(offsetFromReading).toBeLessThan(1);

  // Opening the group keeps its line where the reader is looking.
  const summary = groupEntry.locator(".task-run-group-summary");
  await summary.click();
  await expect(
    groupEntry.locator("caffold-run-group > details"),
  ).toHaveAttribute("open", "");
  await expect.poll(offsetFromReading).toBeLessThan(1);
});

test("tool calls share a row as soon as the second starts", { tag: "@all-viewports" }, async ({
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
  ]);

  const conversation = page.locator("caffold-conversation");
  const commandGroup = conversation
    .locator(".task-run-group > caffold-run-group")
    .filter({ hasText: "2 commands" });
  const standalone = conversation.locator(".task-tool-call > caffold-tool-call");
  await expect(commandGroup).toHaveCount(1);
  await expect(standalone).toHaveCount(1);
  const card = await rowGeometry(standalone, "tool-call");

  await emitTaskEvent(page, running, 2);
  const group = conversation
    .locator(".task-run-group > caffold-run-group")
    .filter({ hasText: "tool calls" });
  const summary = group.locator(".task-run-group-summary");
  await expect(summary).toContainText("2 tool calls");
  await expect(summary.locator(".task-run-group-progress")).toBeVisible();
  await expect(summary).toHaveAccessibleName("2 tool calls Running");
  await expect(standalone).toHaveCount(0);
  await expect(group.locator(".task-run-group-failed")).toBeHidden();
  // The group sits where the first call's row was and is as tall as it was,
  // and as tall as a folded group of commands.
  const folded = await hostGeometry(group);
  expect(folded.top).toBeCloseTo(card.top, 1);
  expect(folded.height).toBeCloseTo(card.height, 1);
  expect(folded.height).toBeCloseTo((await hostGeometry(commandGroup)).height, 1);
  await expectSummaryEdges(summary, card);

  await emitTaskEvent(page, {
    ...running,
    payload: { ...running.payload, ...TOOL_CALLS.grokFinished },
  }, 3);
  await expect(summary.locator(".task-run-group-progress")).toBeHidden();
  expect(await hostGeometry(group)).toEqual(folded);

  await emitTaskEvent(page, toolCall("failed", now + 5_000), 4);
  await emitTaskEvent(page, toolCall("longName", now + 6_000), 5);
  await expect(summary).toContainText("4 tool calls");
  await expect(group.locator(".task-run-group-failed")).toHaveText("1");
  await expectNothingClipped(group);
  await captureReviewScreenshot(page, testInfo, "tool-call-group-folded");

  await commandGroup.locator(".task-run-group-summary").click();
  await summary.click();
  await expect(group.locator(":scope > details")).toHaveAttribute("open", "");
  const rows = group.locator(".task-run-group-item > caffold-tool-call");
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toContainText("create_note");
  await expect(rows.nth(2)).toHaveAttribute("data-tool-call-tone", "danger");
  // A call's row in the group reads as a command's row in its group: no frame
  // of its own, the same height, and the same edges.
  const commandRow = await rowGeometry(
    commandGroup.locator(".task-run-group-item > caffold-command").first(),
  );
  expect(commandRow.status).toBeCloseTo(card.status, 1);
  expect(commandRow.action).toBeCloseTo(card.action, 1);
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

test("only the collapsed running group takes on the active row's colors", { tag: "@server-changes" }, async ({ page }) => {
  const first = toolCall("grokRunning", now + 1_000);
  await openTask(page, activeTask(), [started(), prompt(), first]);
  const colors = (locator) => locator.evaluate((node) => {
    const style = getComputedStyle(node);
    return [style.backgroundColor, style.borderTopColor];
  });
  const active = await colors(page.locator('.task-tool-call > caffold-tool-call[data-tool-call-tone="active"]'));

  await emitTaskEvent(page, toolCall("claudeRead", now + 2_000), 2);
  const details = page.locator("caffold-run-group > details");
  const summary = details.locator("summary");
  const progress = summary.locator(".task-run-group-progress");
  const spinner = progress.locator(".task-run-group-spinner");
  await expect(spinner).toBeVisible();
  await expect(progress).toHaveCSS("transition-duration", "0.65s");
  await expect(spinner).toHaveCSS("animation-name", "caffold-busy-spin");
  await expect.poll(() => colors(details)).toEqual(active);
  await expect(progress).toHaveCSS("opacity", "1");

  await summary.click();
  await expect(details).toHaveAttribute("open", "");
  const neutral = await colors(details);
  expect(neutral[0]).not.toBe(active[0]);
  expect(neutral[1]).not.toBe(active[1]);
  const row = details.locator('caffold-tool-call[data-tool-call-tone="active"]');
  await expect(row).toHaveCSS("background-color", active[0]);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await summary.click();
  await expect(details).not.toHaveAttribute("open", "");
  await expect(spinner).toHaveCSS("animation-name", "none");
  await expect(progress).toHaveCSS("transition-duration", "0s");
  await expect(details).toHaveCSS("transition-duration", "0s");
  expect(await colors(details)).toEqual(active);

  await emitTaskEvent(page, {
    ...first,
    payload: { ...first.payload, ...TOOL_CALLS.grokFinished },
  }, 3);
  await expect(spinner).toBeHidden();
  expect(await colors(details)).toEqual(neutral);
});

test("parallel calls keep one line and the bottom in place until the last finishes", { tag: ["@all-viewports", "@webkit"] }, async ({
  page,
}, testInfo) => {
  const first = toolCall("grokRunning", now + 3_000);
  const last = turnEvent("event_long", "tool_call", now + 4_000, {
    itemId: "long",
    name: TOOL_CALLS.longName.name,
    status: "inProgress",
  });
  await openTask(page, activeTask(), [
    started(),
    prompt(),
    ...Array.from({ length: 16 }, (_, index) => progress(index, now + 500 + index)),
    toolCall("failed", now + 1_000),
    turnEvent("event_declined", "tool_call", now + 2_000, {
      itemId: "declined",
      name: "Read",
      status: "declined",
    }),
  ]);
  await setPageDisplayLocale(page, "ko");

  const scroller = page.locator(".task-conversation-scroll");
  const group = scroller.locator(".task-run-group > caffold-run-group");
  const summary = group.locator(".task-run-group-summary");
  const running = summary.locator(".task-run-group-progress");
  const failed = summary.locator(".task-run-group-failed");
  const declined = summary.locator(".task-run-group-declined");
  await expect(summary).toHaveAccessibleName("도구 2개 호출 실패 1 · 거절 1");
  await expect(failed).toHaveText("1");
  await expect(declined).toHaveText("1");
  await expect(failed.locator("svg")).toBeVisible();
  await expect(declined.locator("svg")).toBeVisible();
  await expect.poll(() => isScrolledToBottom(scroller)).toBe(true);

  const folded = await group.boundingBox();
  const failedBox = await failed.boundingBox();
  const declinedBox = await declined.boundingBox();
  const expectStableSummary = async () => {
    expect(await group.boundingBox()).toEqual(folded);
    expect(await failed.boundingBox()).toEqual(failedBox);
    expect(await declined.boundingBox()).toEqual(declinedBox);
  };

  await emitTaskEvent(page, first, 2);
  await expect(summary).toHaveAccessibleName("도구 3개 호출 진행 중 · 실패 1 · 거절 1");
  await expect(running).toBeVisible();
  expect((await running.boundingBox()).x).toBeLessThan(failedBox.x);
  expect(failedBox.x).toBeLessThan(declinedBox.x);
  await expectStableSummary();
  await emitTaskEvent(page, last, 3);
  await expect(summary).toContainText("도구 4개 호출");
  await expect(group.locator('[data-tool-call-tone="active"]')).toHaveCount(0);
  await expectNothingClipped(group);
  await expectStableSummary();
  await captureReviewScreenshot(page, testInfo, "parallel-tools");

  await emitTaskEvent(page, {
    ...first,
    payload: { ...first.payload, ...TOOL_CALLS.grokFinished },
  }, 4);
  await expect(group.locator('[data-tool-call-tone="active"]')).toHaveCount(0);
  await expect(running).toBeVisible();
  await expectStableSummary();
  await emitTaskEvent(page, {
    ...last,
    payload: { ...last.payload, ...TOOL_CALLS.longName },
  }, 5);
  await expect(running).toBeHidden();
  await expect(summary).toHaveAccessibleName("도구 4개 호출 실패 1 · 거절 1");
  await expectStableSummary();
  expect(await isScrolledToBottom(scroller)).toBe(true);
  await summary.click();
  await expect(group.locator("caffold-tool-call")).toHaveCount(4);
  await expect(group.locator('[data-tool-call-tone="active"]')).toHaveCount(0);
});

test("a running command's output follows completion inside the open group", { tag: ["@server-changes", "@webkit"] }, async ({
  page,
}) => {
  const check = commandEvent("check", now + 2_000, {
    command: "cargo check --workspace --all-targets --all-features",
    status: "inProgress",
  });
  await openTask(page, activeTask(), [
    started(),
    prompt(),
    commandEvent("fmt", now + 1_000, { command: "cargo fmt", status: "completed" }),
    check,
  ]);

  const group = page.locator(".task-run-group > caffold-run-group");
  await activateActionHint(page, "Expand 2 commands");
  const row = group.locator("caffold-command").last();
  await expect(row).toHaveAttribute("data-command-tone", "active");
  const output = row.getByRole("button", { name: "View output" });
  await output.click();
  const dialog = page.locator("caffold-command-dialog");
  await expect(dialog.getByRole("dialog", { name: "Command output" })).toBeVisible();

  await emitTaskEvent(page, {
    ...check,
    payload: { ...check.payload, status: "completed", exitCode: 0, output: "Finished checking." },
  }, 2);
  await expect(dialog.locator(".task-command-dialog-output pre")).toContainText("Finished checking.");
  await page.keyboard.press("Escape");
  await expect(output).toBeFocused();
  await expect(row).not.toHaveAttribute("data-command-tone", "active");
  await expect(group.locator(".task-run-group-progress")).toBeHidden();
});

test("a running call's details follow completion inside the open group", { tag: ["@all-viewports", "@webkit"] }, async ({
  page,
}, testInfo) => {
  const running = toolCall("grokRunning", now + 2_000);
  await openTask(page, activeTask(), [
    started(), prompt(), toolCall("claudeRead", now + 1_000), running,
  ]);

  const group = page.locator(".task-run-group > caffold-run-group");
  await group.locator(".task-run-group-summary").click();
  const row = group.locator("caffold-tool-call").last();
  await expect(row).toHaveAttribute("data-tool-call-tone", "active");
  await setPageDisplayLocale(page, "ko");
  await expect(group.locator(".task-run-group-summary")).toHaveAccessibleName("도구 2개 호출 진행 중");
  await expect(row.locator(".task-tool-call-summary-status")).toHaveText("진행 중");
  await captureReviewScreenshot(page, testInfo, "running-tool-expanded");
  await setPageDisplayLocale(page, "en");

  const details = row.getByRole("button", { name: "View details" });
  await details.click();
  const dialog = page.locator("caffold-tool-call-dialog");
  await expect(dialog.getByRole("dialog", { name: "Tool call details" })).toBeVisible();

  await emitTaskEvent(page, {
    ...running,
    payload: { ...running.payload, ...TOOL_CALLS.grokFinished },
  }, 2);
  await expect(dialog.locator('[data-tool-call-dialog-section="result"] pre')).toContainText("d-1");
  await page.keyboard.press("Escape");
  await expect(details).toBeFocused();
  await expect(row).not.toHaveAttribute("data-tool-call-tone", "active");
  await expect(group.locator(".task-run-group-progress")).toBeHidden();
});

test("a command or other work between tool calls keeps them apart", { tag: "@server-steady" }, async ({
  page,
}) => {
  await openTask(page, activeTask(), [
    started(),
    prompt(),
    toolCall("claudeRead", now + 1_000),
    otherWork("subagent", now + 2_000),
    toolCall("claudeMcp", now + 3_000),
    commandEvent("status", now + 4_000, {
      command: "git status --short",
      status: "completed",
      exitCode: 0,
    }),
    toolCall("codexMcp", now + 5_000),
    toolCall("antigravityMcp", now + 6_000),
  ]);

  const conversation = page.locator("caffold-conversation");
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
    "2 tool calls",
  );
});

test("an open group of tool calls stays open in work details and offers each call's View details", { tag: "@server-changes" }, async ({
  page,
}) => {
  const task = activeTask();
  const read = toolCall("claudeRead", now + 1_000);
  const mcp = toolCall("claudeMcp", now + 2_000);
  await openTask(page, task, [started(), prompt(), read, mcp]);

  const conversation = page.locator("caffold-conversation");
  const activeGroup = conversation.locator(
    ".task-run-group > caffold-run-group",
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
  const workDetails = conversation.locator("caffold-work-details > details");
  await expect(workDetails.locator(".task-work-details-count")).toHaveText("1 update");
  await activateActionHint(page, /Expand (?:Worked for|Work details)/);
  const group = workDetails.locator(
    ".task-work-details-run-group > caffold-run-group",
  );
  await expect(group.locator(":scope > details")).toHaveAttribute("open", "");

  const hints = await enterActionHints(page);
  await expect(hints.getByLabel("Collapse 2 tool calls")).toBeVisible();
  const viewDetails = hints.getByLabel("View details");
  await expect(viewDetails).toHaveCount(2);
  const code = await viewDetails.first().getAttribute("data-action-hint-code");
  await page.keyboard.type(code.toLowerCase());

  const dialog = page.locator("caffold-tool-call-dialog > caffold-content-dialog > dialog");
  await expect(dialog).toBeVisible();
  await expect(page.locator('caffold-tool-call-dialog [data-tool-call-dialog-section="input"] pre')).toHaveText(
    JSON.stringify(TOOL_CALLS.claudeRead.input, null, 2),
  );
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(
    group
      .locator(".task-run-group-item > caffold-tool-call")
      .first()
      .getByRole("button", { name: "View details" }),
  ).toBeFocused();
});

test("a narrow summary fits the spinner and both icon counts at large text sizes", { tag: "@phone" }, async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 844 });
  const statuses = [
    ...Array(12).fill("failed"),
    ...Array(10).fill("declined"),
    "inProgress",
  ];
  await openTask(page, activeTask(), [
    started(),
    prompt(),
    ...statuses.map((status, index) =>
      turnEvent(`read_${index}`, "tool_call", now + 500 + index, {
        itemId: `read_${index}`,
        name: "Read",
        status,
      })
    ),
  ]);
  const settings = await importPageModule(page, "/assets/settings.js");
  await settings.evaluate((module) => {
    module.setAppearanceRangeSetting("interfaceScalePercent", 120);
  });

  const group = page.locator(".task-run-group > caffold-run-group");
  const summary = group.locator(".task-run-group-summary");
  const results = summary.locator(".task-run-group-results");
  const folded = await hostGeometry(group);
  for (const [locale, label, full] of [
    ["ko", "도구 23개 호출", "진행 중 · 실패 12 · 거절 10"],
    ["en", "23 tool calls", "Running · 12 failed · 10 declined"],
    ["ja", "ツール23回", "進行中 · 失敗 12 · 拒否 10"],
    ["de", "23 Toolaufrufe", "Läuft · 12 Fehler · 10 abgelehnt"],
    ["ar", "الأدوات: 23", "قيد التنفيذ · فشل 12 · رفض 10"],
  ]) {
    await setPageDisplayLocale(page, locale);
    await expect(summary.locator(".task-run-group-label-text")).toHaveText(label);
    await expect(results).toHaveAttribute("title", full);
    await expect(summary).toHaveAccessibleName(`${label} ${full}`);
    await expect(results.locator("svg")).toHaveCount(2);
    await expect(results.locator(".task-run-group-failed")).toHaveText("12");
    await expect(results.locator(".task-run-group-declined")).toHaveText("10");
    expect(await hostGeometry(group)).toEqual(folded);
    await expect(results.locator(".task-run-group-spinner")).toBeVisible();
    await expectNothingClipped(group);
    await captureReviewScreenshot(page, testInfo, `narrow-tool-group-${locale}`);
  }
});

function activeTask() {
  return {
    id: taskId,
    taskId,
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
    taskId,
    type,
    summary: type.replaceAll("_", " "),
    payload: { turnId, ...payload },
    position: { anchorMs, index: 0 },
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

async function openTask(page, task, events) {
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${taskId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: taskDetail(task, events, 1) }),
  );
  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, taskDetail(task, events, 1));
}

async function emitTaskEvent(page, event, revision) {
  await page.evaluate(({ taskId, event, revision }) => {
    const source = window.__commandGroupSources.find((candidate) =>
      candidate.url.includes(`/api/tasks/${taskId}/stream`),
    );
    source.emit("task-event", {
      taskId,
      revision,
      eventRevision: revision,
      event,
    });
  }, { taskId, event, revision });
}

async function emitTaskSync(page, detail, revision) {
  await page.evaluate(({ taskId, detail, revision }) => {
    const source = window.__commandGroupSources.find((candidate) =>
      candidate.url.includes(`/api/tasks/${taskId}/stream`),
    );
    source.emit("task-sync", { taskId, revision, detail });
  }, { taskId, detail, revision });
}

// A command or tool call row's frame and the edges of what it shows, measured
// from the top of the conversation list so scrolling cannot move them.
async function rowGeometry(row, kind = "command") {
  return row.evaluate((element, { listElement, kind }) => {
    const box = element.getBoundingClientRect();
    const list = listElement.getBoundingClientRect();
    const edge = (part, side) => {
      // The button's hit area extends past the text into the padding.
      const range = document.createRange();
      range.selectNodeContents(element.shadowRoot.querySelector(`.task-${kind}-summary-${part}`));
      return range.getBoundingClientRect()[side];
    };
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

async function expectSummaryEdges(summary, card) {
  const edges = await summary.evaluate((element) => {
    const label = element.querySelector(".task-run-group-label");
    const results = element.querySelector(".task-run-group-results");
    return { left: label.getBoundingClientRect().left, right: results.getBoundingClientRect().right };
  });
  expect(edges.left).toBeCloseTo(card.status, 1);
  expect(edges.right).toBeCloseTo(card.action, 1);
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
        element.shadowRoot.querySelector(".task-run-group-label-text"),
        element.shadowRoot.querySelector(".task-run-group-results"),
      ].map((node) => node.scrollWidth - node.clientWidth),
    ),
  ).toEqual([0, 0, 0]);
}
