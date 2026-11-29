import { expect, test } from "@playwright/test";
import {
  actionHintDialog,
  activateActionHint,
  enterActionHints,
  waitForActionHintTarget,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { installTaskApiFixture, taskDetailFixture } from "../support/task-api-fixture.js";
import { installTaskLoopFixture } from "../support/task-loop-fixture.js";
import {
  activeTaskProjection,
  canonicalTaskState,
  captureReviewScreenshot,
  emitTaskDetailBootstrap,
} from "../support/task-fixtures.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

test("owns Thinking disclosure state, anchor, and exact target boundary", { tag: ["@server-changes", "@webkit"] }, async ({
  page,
}, testInfo) => {
  const scenario = await seedActiveThinkingTask(page);
  const thinkingDisclosure = page.locator("caffold-task-thinking > details");
  const thinkingSummary = thinkingDisclosure.locator(":scope > summary");
  const thinking = thinkingDisclosure.locator(
    ":scope > .task-thinking-content > caffold-task-markdown",
  );
  const thinkingSeam = () =>
    thinkingDisclosure.evaluate((element) => {
      const summary = element.querySelector(":scope > summary");
      const content = element.querySelector(":scope > .task-thinking-content");
      const line = (node, side) =>
        Boolean(node) && node.checkVisibility() &&
        parseFloat(getComputedStyle(node)[side]) > 0;
      return {
        content: content.checkVisibility(),
        lines: [
          line(summary, "borderBottomWidth"),
          line(content, "borderTopWidth"),
        ].filter(Boolean).length,
      };
    });

  await expect(thinkingDisclosure).toHaveAttribute("open", "");
  await expect.poll(thinkingSeam).toEqual({ content: true, lines: 1 });
  await thinkingSummary.scrollIntoViewIfNeeded();
  await nextPaint(page);
  const thinkingHints = await enterActionHints(page);
  await expect(thinkingHints.getByLabel(/Collapse Thinking$/)).toBeVisible();
  await captureReviewScreenshot(
    page,
    testInfo,
    "task-thinking-disclosure-hints",
  );
  await page.keyboard.press("Escape");

  const conversationScroll = page.locator(
    "caffold-task-conversation > .task-conversation-scroll",
  );
  const collapseHeight = await thinkingDisclosure.evaluate((element) =>
    element.getBoundingClientRect().height -
    element.querySelector(":scope > summary").getBoundingClientRect().height
  );
  const anchorSlack = await conversationScroll.evaluate(
    (element, requiredSlack) => {
      const maxScrollTop = Math.max(
        0,
        element.scrollHeight - element.clientHeight,
      );
      element.scrollTop = Math.max(0, maxScrollTop - requiredSlack);
      return maxScrollTop - element.scrollTop;
    },
    collapseHeight + 32,
  );
  expect(anchorSlack).toBeGreaterThan(collapseHeight);
  await nextPaint(page);
  const thinkingTop = await thinkingSummary.evaluate(
    (element) => element.getBoundingClientRect().top,
  );

  await activateActionHint(page, /Collapse Thinking$/);
  await expect(actionHintDialog(page)).toBeHidden();
  await expect(thinkingDisclosure).not.toHaveAttribute("open", "");
  await expect(thinking).not.toBeVisible();
  await expect.poll(thinkingSeam).toEqual({ content: false, lines: 0 });
  await expect
    .poll(() =>
      thinkingSummary.evaluate((element) => element.getRootNode().activeElement === element)
    )
    .toBe(true);
  await expect
    .poll(() =>
      thinkingSummary.evaluate((element) => element.getBoundingClientRect().top)
    )
    .toBeCloseTo(thinkingTop, 1);

  await thinkingSummary.scrollIntoViewIfNeeded();
  await nextPaint(page);
  await activateActionHint(page, /Expand Thinking$/);
  await expect(actionHintDialog(page)).toBeHidden();
  await expect(thinkingDisclosure).toHaveAttribute("open", "");
  await expect(thinking).toBeVisible();
  await expect
    .poll(() =>
      thinkingSummary.evaluate((element) => element.getBoundingClientRect().top)
    )
    .toBeCloseTo(thinkingTop, 1);

  const original = await thinkingDisclosure.elementHandle();
  const updated = scenario.eventRecord("turn_2_reasoning", "reasoning", "Reasoning summary", {
    turnId: "turn_2", summary: ["Updated thinking\n\n```text\nthinking-only\n```"],
  }, 21);
  await emitReasoningUpdate(page, updated, 2);
  await expect(thinking.getByText("Updated thinking", { exact: true })).toBeVisible();
  expect(await thinkingDisclosure.evaluate((element, previous) => element === previous, original)).toBe(true);
  await expect(thinkingDisclosure).toHaveAttribute("open", "");
  await expect
    .poll(() =>
      thinkingSummary.evaluate((element) => element.getBoundingClientRect().top)
    )
    .toBeCloseTo(thinkingTop, 1);

  await thinking.evaluate((markdown) => {
    const unrelated = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "Unrelated Markdown disclosure";
    unrelated.append(summary, "Third-party content");
    markdown.shadowRoot.querySelector(".markdown-body").append(unrelated);
  });
  await expect(thinking.getByText("Unrelated Markdown disclosure")).toBeVisible();
  const unrelatedHints = await enterActionHints(page);
  await expect(
    unrelatedHints.getByLabel(/Unrelated Markdown disclosure$/),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");

  await expect(thinking).toHaveAttribute("data-render-state", "markdown");
  await expect(thinking).not.toHaveAttribute("code-block-controls", "");
  await expect(thinking.locator("pre > code")).toHaveText("thinking-only\n");
  await expect(
    thinking.locator("caffold-task-code-block"),
  ).toHaveCount(0);
  await expect(thinking.locator("[data-code-action]")).toHaveCount(0);
  expect(scenario.pageErrors).toEqual([]);
});

test("remembers a folded Thinking row through live text changes and Task switches", { tag: ["@server-changes", "@webkit"] }, async ({ page }) => {
  await installTaskApiFixture(page);
  const a = taskDetailFixture({ running: true });
  a.events = [{
    id: "shared-reasoning", threadId: a.threadId, type: "reasoning",
    position: { anchorMs: 2, index: 0 },
    payload: { turnId: "turn-1", summary: ["First Task reasoning"] },
  }];
  const b = taskDetailFixture({ running: true });
  b.threadId = "thread-b";
  b.task = { ...b.task, id: b.threadId, threadId: b.threadId, title: "Second Task" };
  b.events = [{
    ...a.events[0], threadId: b.threadId,
    payload: { turnId: "turn-1", summary: ["Second Task reasoning"] },
  }];
  await page.route("**/api/tasks", (route) => route.fulfill({ json: activeTaskProjection([a.task, b.task]) }));
  await page.route("**/api/tasks/thread-1", (route) => route.fulfill({ json: a }));
  await page.route("**/api/tasks/thread-b", (route) => route.fulfill({ json: b }));

  await page.goto(`/tasks/${a.threadId}`);
  await emitTaskDetailBootstrap(page, a);
  const row = page.locator("caffold-task-thinking");
  const disclosure = row.locator("details");
  const summary = disclosure.locator("summary");
  const body = row.locator("caffold-task-markdown p");
  await expect(body).toHaveText("First Task reasoning");
  await expect(disclosure).toHaveAttribute("open", "");
  await summary.press("Enter");
  await expect(disclosure).not.toHaveAttribute("open", "");

  a.revision = 2;
  a.eventRevision = 2;
  a.events[0].payload.summary = ["First Task reasoning continued"];
  await emitReasoningUpdate(page, a.events[0], a.eventRevision);
  await expect(body).toHaveText("First Task reasoning continued");
  await expect(disclosure).not.toHaveAttribute("open", "");
  await expect.poll(() => body.evaluate((element) => element.checkVisibility())).toBe(false);
  await expect(summary).toBeFocused();

  const navigator = page.locator("caffold-task-navigator");
  await navigator.locator('.task-row[data-thread-id="thread-b"]').click();
  await emitTaskDetailBootstrap(page, b);
  await expect(body).toHaveText("Second Task reasoning");
  await expect(disclosure).toHaveAttribute("open", "");

  await navigator.locator('.task-row[data-thread-id="thread-1"]').click();
  await emitTaskDetailBootstrap(page, a);
  await expect(body).toHaveText("First Task reasoning continued");
  await expect(disclosure).not.toHaveAttribute("open", "");
  await summary.click();
  await expect(disclosure).toHaveAttribute("open", "");
  await expect.poll(() => body.evaluate((element) => element.checkVisibility())).toBe(true);
});

test("exposes the Markdown link and scrollable table of an open Thinking row", { tag: "@server-steady" }, async ({ page }) => {
  await installTaskApiFixture(page);
  const detail = taskDetailFixture({ running: true });
  const text = [
    "[Reasoning reference](https://example.com/reasoning)",
    "",
    "| File |",
    "| --- |",
    `| ${"long_filename_".repeat(32)} |`,
  ].join("\n");
  detail.events = [{
    id: "reasoning-with-table", threadId: detail.threadId, type: "reasoning",
    position: { anchorMs: 1, index: 0 },
    payload: { turnId: "turn-1", summary: [text] },
  }];
  await page.route("**/api/tasks", (route) => route.fulfill({ json: activeTaskProjection([detail.task]) }));
  await page.route("**/api/tasks/thread-1", (route) => route.fulfill({ json: detail }));
  await page.goto(`/tasks/${detail.threadId}`);
  await emitTaskDetailBootstrap(page, detail);
  const transcript = page.locator("caffold-task-conversation");
  const row = transcript.locator("caffold-task-thinking");
  const disclosure = row.locator("details");
  const summary = row.locator("summary");
  const table = row.locator(".markdown-table-scroll");
  const hasTableSurface = () => transcript.evaluate((owner) =>
    owner.scrollSurfaceScope().surfaces.some((surface) => surface.label === "Markdown table 1")
  );

  await expect(disclosure).toHaveAttribute("open", "");
  await expect(row.getByRole("link", { name: "Reasoning reference" })).toBeVisible();
  await expect.poll(() => table.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  expect(await hasTableSurface()).toBe(true);
  await waitForActionHintTarget(page, "Open Reasoning reference in a new tab");
  const hints = await enterActionHints(page);
  await expect(hints.getByLabel(/Open Reasoning reference in a new tab$/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(hints).toBeHidden();

  await summary.click();
  await expect(table).toBeHidden();
  expect(await hasTableSurface()).toBe(false);
  await waitForActionHintTarget(page, "Expand Thinking");
  await enterActionHints(page);
  await expect(hints.getByLabel(/Expand Thinking$/)).toBeVisible();
  await expect(hints.getByLabel(/Open Reasoning reference in a new tab$/)).toHaveCount(0);
});

async function emitReasoningUpdate(page, event, revision) {
  await page.evaluate(({ event, revision }) => {
    window.__caffoldTaskSse.source(event.threadId).emit("task-event", {
      threadId: event.threadId, revision, eventRevision: revision, event,
    });
  }, { event, revision });
}

async function seedActiveThinkingTask(page) {
  const scenario = await installTaskLoopFixture(page, {
    threadId: "thread_thinking_disclosure",
  });
  await scenario.seedCompletedTask();
  scenario.events = [
    ...scenario.events,
    scenario.eventRecord(
      "turn_2_started",
      "turn_started",
      "Turn started",
      { turnId: "turn_2" },
      20,
    ),
    scenario.eventRecord(
      "turn_2_reasoning",
      "reasoning",
      "Reasoning summary",
      {
        turnId: "turn_2",
        summary: ["Thinking details\n\n```text\nthinking-only\n```"],
      },
      21,
    ),
  ];
  scenario.updateTask({
    ...canonicalTaskState("active", {
      turnId: "turn_2",
      latestTurnStatus: "inProgress",
    }),
    lastEventSummary: "Reasoning summary",
  });
  await page.goto(`/tasks/${scenario.threadId}`);
  return scenario;
}

async function nextPaint(page) {
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  ));
}
