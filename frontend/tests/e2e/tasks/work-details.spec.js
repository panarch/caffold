import { expect, test } from "@playwright/test";
import {
  activateActionHint,
  enterActionHints,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { installTaskLoopFixture } from "../support/task-loop-fixture.js";
import { captureReviewScreenshot } from "../support/task-fixtures.js";
import { textReach } from "../support/text-reach.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

test("owns disclosure presentation and preserves its identity across canonical updates", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const scenario = await installTaskLoopFixture(page, {
    contextPath: "Users/taehoon/Workspace/rust/codger",
    taskId: "thread_work_details_owner",
  });
  await scenario.seedCompletedTask();
  await page.goto(`/tasks/${scenario.taskId}`);

  const owner = page.locator("caffold-work-details");
  const disclosure = owner.locator(":scope > details");
  const summary = disclosure.locator(":scope > summary");
  const count = summary.locator(".task-work-details-count");
  const items = disclosure.locator(".task-work-details-body > .task-work-details-item");
  const collapsedChevron = summary.locator(
    ".task-work-details-chevron-collapsed",
  );
  const expandedChevron = summary.locator(
    ".task-work-details-chevron-expanded",
  );
  const chevronCenterDelta = (chevronSelector) =>
    summary.evaluate((element, selector) => {
      const label = element.querySelector(".task-work-details-label-text");
      const chevron = element.querySelector(selector);
      const labelRect = label.getBoundingClientRect();
      const chevronRect = chevron.getBoundingClientRect();
      return Math.abs(
        labelRect.top + labelRect.height / 2 -
          (chevronRect.top + chevronRect.height / 2),
      );
    }, chevronSelector);
  const itemSeams = () =>
    owner.evaluate((element) =>
      [...element.shadowRoot.querySelectorAll(".task-work-details-item")]
        .map((item) => {
          const header = item.querySelector(":scope > header");
          if (!header) {
            return null;
          }
          const body = header.nextElementSibling;
          const line = (node, side) =>
            Boolean(node) && node.checkVisibility() &&
            parseFloat(getComputedStyle(node)[side]) > 0;
          return {
            body: Boolean(body) && body.checkVisibility(),
            lines: [
              line(header, "borderBottomWidth"),
              line(body, "borderTopWidth"),
            ].filter(Boolean).length,
          };
        })
        .filter(Boolean),
    );

  await expect(owner).toHaveCount(1);
  await expect(disclosure).not.toHaveAttribute("open", "");
  await expect(count).toHaveText("6 updates");
  await expect(collapsedChevron).toBeVisible();
  await expect(expandedChevron).not.toBeVisible();
  await expect
    .poll(() => chevronCenterDelta(".task-work-details-chevron-collapsed"))
    .toBeLessThanOrEqual(1);
  // The label stays at the owner's edge while the summary's box reaches past
  // the label and count on both sides.
  const reach = await textReach(summary);
  const ownerLeft = (await owner.boundingBox()).x;
  expect(reach.shownLeft).toBeCloseTo(ownerLeft, 1);
  expect(reach.left).toBeCloseTo(reach.reach, 1);
  expect(reach.right).toBeCloseTo(reach.reach, 1);
  await summary.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  ));

  let hintDialog = await enterActionHints(page);
  await expect(
    hintDialog.getByLabel(/Expand (?:Worked for|Work details)/),
  ).toBeVisible();
  await expect(hintDialog.getByLabel(/View output/)).toHaveCount(0);
  await page.keyboard.press("Escape");

  await summary.evaluate((element) => {
    window.__workDetailsOwner = element.getRootNode().host;
  });
  await activateActionHint(page, /Expand (?:Worked for|Work details)/);

  await expect(disclosure).toHaveAttribute("open", "");
  await expect(items).toHaveCount(6);
  await expect
    .poll(() => summary.evaluate((element) => element.getRootNode().activeElement === element))
    .toBe(true);
  await expect(collapsedChevron).not.toBeVisible();
  await expect(expandedChevron).toBeVisible();
  await expect
    .poll(() => chevronCenterDelta(".task-work-details-chevron-expanded"))
    .toBeLessThanOrEqual(1);

  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  ));
  hintDialog = await enterActionHints(page);
  await expect(
    hintDialog.getByLabel(/Collapse (?:Worked for|Work details)/),
  ).toBeVisible();
  await captureReviewScreenshot(
    page,
    testInfo,
    "task-work-details-action-hints",
  );
  await page.keyboard.press("Escape");

  // The turn's two commands ran one after another, so the retained child that
  // offers an action is their folded group.
  const childGroup = owner.locator("caffold-run-group");
  await childGroup.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  ));
  hintDialog = await enterActionHints(page);
  await expect(hintDialog.getByLabel("Expand Ran 2 commands")).toBeVisible();
  await page.keyboard.press("Escape");
  await captureReviewScreenshot(page, testInfo, "task-work-details-expanded");

  const latePlan = scenario.eventRecord(
    "late-plan",
    "plan",
    "Plan updated",
    { turnId: "turn_1", text: "Recheck the planner fixtures." },
    7,
  );
  // Thinking with nothing in it is a card of only its header.
  const emptyThinking = scenario.eventRecord(
    "late-empty-thinking",
    "reasoning",
    "Reasoning summary",
    { turnId: "turn_1", summary: [] },
    6,
  );
  await expect
    .poll(() => page.evaluate(
      (taskId) => window.__caffoldTaskSse.source(taskId)?.readyState,
      scenario.taskId,
    ))
    .toBe(1);
  await page.evaluate(
    (detail) => {
      window.__caffoldTaskSse.source(detail.taskId).emit("task-sync", {
        taskId: detail.taskId,
        revision: detail.revision,
        reason: "canonical-sync",
        detail,
      });
    },
    scenario.detailResponse({
      revision: 2,
      events: [...scenario.events, emptyThinking, latePlan],
    }),
  );

  await expect(count).toHaveText("8 updates");
  await expect(items).toHaveCount(8);
  await expect
    .poll(() => owner.evaluate((element) => element === window.__workDetailsOwner))
    .toBe(true);
  await expect(disclosure).toHaveAttribute("open", "");
  await expect(expandedChevron).toBeVisible();

  const seams = await itemSeams();
  expect(seams.filter((seam) => !seam.body).length).toBeGreaterThan(0);
  expect(seams.map((seam) => seam.lines)).toEqual(
    seams.map((seam) => (seam.body ? 1 : 0)),
  );

  await summary.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  ));
  await activateActionHint(page, /Collapse (?:Worked for|Work details)/);
  await expect(disclosure).not.toHaveAttribute("open", "");
  expect(scenario.pageErrors).toEqual([]);
});
