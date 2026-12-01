import { expect, test } from "@playwright/test";
import { installTaskLoopFixture } from "./task-loop-fixture.js";
import { installTaskReviewFixture } from "./task-review-fixture.js";

export async function openCompletedTaskForReview(page, options = {}) {
  const reviewScenario = await installTaskReviewFixture(page);
  options.configureReview?.(reviewScenario);
  const taskScenario = await installTaskLoopFixture(page);
  await taskScenario.seedCompletedTask();
  await page.goto(`/tasks/${taskScenario.threadId}`);
  return {
    reviewScenario,
    taskScenario,
    tasksPage: page.locator("caffold-tasks-page"),
    taskReview: page.locator("caffold-tasks-page caffold-task-review"),
  };
}

// A phone's open file leads the screen without the Detail header, so there
// the scope changes through Review's route, the file kept. Open the file and
// wait for it before switching.
export async function selectTaskReviewScope(tasksPage, scope) {
  const fileLeads = test.info().project.name === "phone" &&
    await tasksPage.locator("caffold-detail-layout").evaluate((layout) =>
      layout.hasAttribute("data-file-open"));
  if (fileLeads) {
    await tasksPage.locator("caffold-task-review").evaluate(
      (review, nextScope) => review.updateRoute({ scope: nextScope }),
      scope,
    );
    return;
  }
  const option = tasksPage.locator(
    `caffold-segmented-control[data-detail-view-switch] button[data-segmented-value="${scope}"]`,
  );
  await option.click();
}

// The room, in pixels, Review leaves at the end of what scrolls for the Task's
// floating conversation.
export function floatingConversationRoom(taskReview) {
  return taskReview.evaluate((review) =>
    Number.parseFloat(
      getComputedStyle(review).getPropertyValue("--task-detail-floating-clearance"),
    ),
  );
}

// While a file is open, the phone shows it alone and the drawer widths fold
// the navigator into a strip. A person returns to the navigator through Back
// on a phone and through the strip in the drawer widths.
export async function showReviewNavigator(taskReview, projectName) {
  if (projectName === "phone") {
    await taskReview.getByRole("button", { name: "Back to navigator" }).click();
  } else if (projectName === "foldable") {
    await taskReview.locator("caffold-split-view .split-view-strip").click();
  }
  await expect(taskReview.locator(".task-review-navigator-pane")).toBeVisible();
}
