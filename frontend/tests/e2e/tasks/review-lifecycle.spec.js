import { expect, test } from "@playwright/test";
import { copyFile, rm } from "node:fs/promises";
import { repositoryPath } from "../../repository-paths.mjs";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { installTaskApiFixture, taskDetailFixture } from "../support/task-api-fixture.js";
import { installTaskLoopFixture } from "../support/task-loop-fixture.js";
import { installTaskReviewFixture } from "../support/task-review-fixture.js";
import {
  openCompletedTaskForReview,
  selectTaskReviewScope,
} from "../support/task-review-test.js";
import {
  activeTaskProjection,
  activeWatchSubscriptionId,
  emitTaskDetailBootstrap,
  isWatchSubscriptionClosed,
  scrollTop,
} from "../support/task-fixtures.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

test("preserves conversation and thread-local Review state while lifecycles deactivate", { tag: "@all-viewports" }, async ({
  page,
}) => {
  const { taskScenario, tasksPage } = await openCompletedTaskForReview(page);
  const conversation = tasksPage.locator(".task-conversation-pane");
  const conversationScroller = tasksPage.locator(".task-conversation-scroll");
  await conversation.evaluate((element) => element.setAttribute("data-persist-probe", "kept"));
  const conversationScroll = await conversationScroller.evaluate(async (element) => {
    const max = Math.max(0, element.scrollHeight - element.clientHeight);
    element.scrollTop = -Math.floor(max / 2);
    element.dispatchEvent(new Event("scroll", { bubbles: true }));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    return element.scrollTop;
  });
  expect(conversationScroll).toBeLessThan(0);

  const textarea = tasksPage.locator('.task-follow-up-form textarea[name="prompt"]');
  await textarea.fill("Keep this draft while reviewing");
  const detailReadsBeforeReview = taskScenario.taskDetailReadRequests;

  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const review = tasksPage.locator("caffold-task-review");
  await expect(review).toBeVisible();
  await review.evaluate((element) => {
    element.setAttribute("data-persist-probe", "kept");
  });
  await expect(conversation).toBeHidden();
  await expect
    .poll(() => activeWatchSubscriptionId(page))
    .not.toBeNull();
  const reviewWatchSubscriptionId = await activeWatchSubscriptionId(page);

  await tasksPage.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(page).toHaveURL(`/tasks/${taskScenario.taskId}`);
  await expect(conversation).toBeVisible();
  await expect(conversation).toHaveAttribute("data-persist-probe", "kept");
  await expect(textarea).toHaveValue("Keep this draft while reviewing");
  await expect
    .poll(async () =>
      Math.abs(
        (await conversationScroller.evaluate((element) => element.scrollTop)) -
          conversationScroll,
      ),
    )
    .toBeLessThanOrEqual(2);
  expect(taskScenario.taskDetailReadRequests).toBe(detailReadsBeforeReview);
  await expect
    .poll(() =>
      isWatchSubscriptionClosed(page, reviewWatchSubscriptionId),
    )
    .toBe(true);

  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await expect(review).toHaveAttribute("data-persist-probe", "kept");
});

test("selects Conversation from Review over the Tasks list", { tag: "@server-steady" }, async ({ page }) => {
  const { taskScenario, tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await expect(taskReview).toBeVisible();
  await tasksPage.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(page).toHaveURL(`/tasks/${taskScenario.taskId}`);
  await page.goBack();
  await expect(page).toHaveURL("/");
  await page.goForward();
  await expect(page).toHaveURL(`/tasks/${taskScenario.taskId}`);
});

test("returns from a linked PNG to the same passage in the conversation", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  const name = `conversation-return-${testInfo.project.name}.png`;
  const path = repositoryPath("frontend/tests/e2e/fixtures/home/src", name);
  await copyFile(repositoryPath("frontend/assets/icons/favicon-32.png"), path);
  try {
    await installTaskReviewFixture(page);
    const paragraphs = "A paragraph of the completed answer.\n\n".repeat(40);
    const task = await installTaskLoopFixture(page, {
      completedAssistantResponse: `${paragraphs}[View drawing](${name})\n\n${paragraphs}`,
      fileLinks: [{
        eventId: "item-10", linkId: 0, status: "resolved",
        target: name, path: `src/${name}`, taskRelativePath: name,
      }],
    });
    await task.seedCompletedTask();
    await page.goto(`/tasks/${task.taskId}`);
    const link = page.getByRole("link", { name: "View drawing" });
    await link.evaluate((element) => element.scrollIntoView({ block: "center" }));
    const scroller = page.locator(".task-conversation-scroll");
    expect(await scrollTop(scroller)).toBeLessThan(-100);
    const offset = () => link.evaluate((element) => element.getBoundingClientRect().top);
    const before = await offset();

    await link.click();
    const image = page.locator("caffold-review-file-viewer img.image-preview");
    await expect.poll(() => image.evaluate((element) => element.naturalWidth)).toBe(32);
    await page.goBack();
    await expect(page).toHaveURL(`/tasks/${task.taskId}`);
    await expect(link).toBeInViewport();
    await expect.poll(async () => Math.abs((await offset()) - before)).toBeLessThanOrEqual(2);
  } finally {
    await rm(path, { force: true });
  }
});

test("restores separate file selections for a Task and Section with the same ID and directory", { tag: "@server-steady" }, async ({ page }) => {
  await installTaskReviewFixture(page);
  const id = "fixture-section-1";
  const task = await installTaskLoopFixture(page, { taskId: id });
  await task.seedCompletedTask();
  await page.goto(`/tasks/${id}`);
  const detail = page.locator("caffold-detail-layout");
  const review = detail.locator("caffold-task-review");
  const working = detail.getByRole("button", { name: "Working Tree", exact: true });
  const section = page.locator(`.section-open[data-section-id="${id}"]`);

  await working.click();
  await review.getByRole("button", { name: "Modified. Show diff for planner.rs", exact: true }).click();
  await expect(review.locator("caffold-diff-viewer")).toContainText("new planner behavior");

  await detail.getByRole("button", { name: "Conversation", exact: true }).click();
  await section.click();
  await expect(page).toHaveURL(`/?section=${id}`);
  await working.click();
  await expect(page).toHaveURL(`/?section=${id}&surface=review`);
  await review.getByRole("button", { name: "Files", exact: true }).click();
  const alpha = review.locator('caffold-file-navigator button[data-file-tree-path="src/alpha.rs"]');
  await alpha.click();
  await review.getByRole("button", { name: "Source", exact: true }).click();
  const sectionFileUrl = `/?section=${id}&surface=review&nav=files&view=source&file=alpha.rs`;
  const source = review.locator("caffold-code-viewer");
  await expect(page).toHaveURL(sectionFileUrl);
  await expect(alpha).toHaveAttribute("aria-current", "true");
  await expect(source).toContainText("pub const ALPHA");

  await detail.getByRole("group", { name: "Section view" }).getByRole("button", { name: "New Task" }).click();
  await page.locator(`.task-row[data-task-id="${id}"]`).click();
  await expect(page).toHaveURL(`/tasks/${id}`);
  await working.click();
  await expect(page).toHaveURL(`/tasks/${id}/review?file=planner.rs`);
  await expect(review.locator("caffold-diff-viewer")).toContainText("new planner behavior");

  await detail.getByRole("button", { name: "Conversation", exact: true }).click();
  await section.click();
  await expect(page).toHaveURL(`/?section=${id}`);
  await working.click();
  await expect(page).toHaveURL(sectionFileUrl);
  await expect(alpha).toHaveAttribute("aria-current", "true");
  await expect(source).toContainText("pub const ALPHA");
});

test("reopening a Review keeps it when the seventh subject displaces the least recently visited one", { tag: "@server-changes" }, async ({ page }) => {
  await installTaskApiFixture(page);
  const details = Array.from({ length: 7 }, (_, index) => {
    const detail = taskDetailFixture();
    const id = `review-cache-${index + 1}`;
    detail.taskId = id;
    detail.task = { ...detail.task, id, taskId: id, title: id };
    return detail;
  });
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection(details.map((detail) => detail.task)) }),
  );
  await page.route(/\/api\/tasks\/review-cache-\d+$/, (route) => {
    const id = new URL(route.request().url()).pathname.split("/").at(-1);
    return route.fulfill({ json: details.find((detail) => detail.taskId === id) });
  });

  await page.goto(`/tasks/${details[0].taskId}`);
  await emitTaskDetailBootstrap(page, details[0]);
  const detail = page.locator("caffold-detail-layout");
  const reviewButton = detail.getByRole("button", { name: "Review", exact: true });
  const review = detail.locator("caffold-task-review");
  await reviewButton.click();
  const first = await review.elementHandle();

  async function openReview(taskDetail) {
    await detail.getByRole("button", { name: "Conversation", exact: true }).click();
    await page.locator(`.task-row[data-task-id="${taskDetail.taskId}"]`).click();
    await emitTaskDetailBootstrap(page, taskDetail);
    await reviewButton.click();
  }

  await openReview(details[1]);
  const second = await review.elementHandle();
  for (const taskDetail of details.slice(2, 6)) {
    await openReview(taskDetail);
  }

  await openReview(details[0]);
  expect(await review.evaluate((current, previous) => current === previous, first)).toBe(true);
  await openReview(details[6]);
  await openReview(details[0]);
  expect(await review.evaluate((current, previous) => current === previous, first)).toBe(true);
  await openReview(details[1]);
  expect(await review.evaluate((current, previous) => current === previous, second)).toBe(false);
});

test("reopens the selected Review scope at its last semantic route", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const { taskScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);

  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await taskReview
    .locator('caffold-git-diff-changes-tree button[data-file-tree-relative-path="planner.rs"]')
    .click();
  await expect(taskReview.locator("caffold-review-file-viewer")).toContainText(
    "new planner behavior",
  );
  await selectTaskReviewScope(tasksPage, "branch");
  await taskReview.getByRole("button", { name: "Source", exact: true }).click();
  if (testInfo.project.name !== "desktop") {
    await taskReview.evaluate((review) => review.updateRoute({ navigator: "files" }));
  } else {
    await taskReview.getByRole("button", { name: "Files", exact: true }).click();
  }
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?scope=branch&nav=files&view=source&file=planner.rs&base=origin%2Fmain`,
  );

  // A phone's open file leads the screen; its Back returns to the files and
  // the Detail header with them.
  if (testInfo.project.name === "phone") {
    await taskReview.getByRole("button", { name: "Back to navigator" }).click();
  }
  await tasksPage.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(page).toHaveURL(`/tasks/${taskScenario.taskId}`);

  await tasksPage.locator(
    'caffold-segmented-control[data-detail-view-switch] button[data-segmented-value="branch"]',
  ).click();
  // A phone left the file through its Back, so Branch returns to its files.
  if (testInfo.project.name === "phone") {
    await expect(page).toHaveURL(
      `/tasks/${taskScenario.taskId}/review?scope=branch&nav=files&view=source&base=origin%2Fmain`,
    );
    return;
  }
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?scope=branch&nav=files&view=source&file=planner.rs&base=origin%2Fmain`,
  );
  await expect(
    taskReview.locator('caffold-file-navigator button[data-file-tree-path="src/planner.rs"]'),
  ).toHaveAttribute("aria-current", "true");
});

test("reads Branch again when it is chosen after Review reopens on Working Tree", { tag: "@server-changes" }, async ({
  page,
}) => {
  const { reviewScenario, taskScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page, {
      configureReview(review) {
        review.cleanBranch = true;
      },
    });
  await selectTaskReviewScope(tasksPage, "branch");
  const compareTree = taskReview.locator("caffold-git-compare-tree");
  await expect(compareTree).toContainText("No changes compared with origin/main.");
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await tasksPage.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(page).toHaveURL(`/tasks/${taskScenario.taskId}`);

  reviewScenario.cleanBranch = false;
  const statusBefore = reviewScenario.gitStatusRequests;
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await expect.poll(() => reviewScenario.gitStatusRequests).toBe(statusBefore + 1);

  const comparesBefore = reviewScenario.gitCompareRequests;
  await selectTaskReviewScope(tasksPage, "branch");
  await expect(
    compareTree.locator('button[data-file-tree-path="src/planner.rs"]'),
  ).toBeVisible();
  expect(reviewScenario.gitCompareRequests).toBe(comparesBefore + 1);
});

test("keeps the selected Review viewer mounted during canonical task sync", { tag: "@server-changes" }, async ({
  page,
}) => {
  const { taskScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);

  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await taskReview
    .locator('caffold-git-diff-changes-tree button[data-file-tree-relative-path="planner.rs"]')
    .click();
  const visibleDiff = taskReview.locator("caffold-diff-viewer");
  await expect(visibleDiff).toContainText("new planner behavior");
  await visibleDiff.evaluate((element) => {
    element.dataset.canonicalSyncProbe = "kept";
  });

  await emitTaskSync(page, taskScenario, 20, "Command started");

  await expect(visibleDiff).toHaveAttribute("data-canonical-sync-probe", "kept");
  await expect(visibleDiff).toContainText("new planner behavior");
  await expect(taskReview.locator(".surface-message")).toHaveCount(0);
});

test("keeps Task view and pane controls mounted and focused through live updates", { tag: "@server-changes" }, async ({
  page,
}) => {
  const { reviewScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await taskReview
    .locator('caffold-git-diff-changes-tree button[data-file-tree-relative-path="planner.rs"]')
    .click();

  const scopeControl = tasksPage.locator(
    'caffold-segmented-control[data-detail-view-switch] '
      + 'button[data-segmented-value="working"]',
  );
  const navigatorControl = taskReview.locator(
    'caffold-review-working-tree-changes caffold-segmented-control[data-review-axis="navigator"] '
      + 'button[data-segmented-value="files"]',
  );
  const viewerControl = taskReview.locator(
    'caffold-review-file-viewer .viewer-change-control button[data-segmented-value="diff"]',
  );
  for (const control of [scopeControl, navigatorControl, viewerControl]) {
    await control.evaluate((button) => {
      button.stableControlProbe = true;
    });
  }
  await viewerControl.focus();

  const requestsBefore = reviewScenario.gitStatusRequests;
  reviewScenario.includeLiveFile = true;
  await emitWatchChange(page, {
    revision: 7,
    paths: ["src/live-update.rs"],
    gitStatusChanged: true,
    gitRefsChanged: false,
    overflow: false,
  });
  await expect.poll(() => reviewScenario.gitStatusRequests).toBeGreaterThan(requestsBefore);

  const kept = (control) =>
    control.evaluate((button) => button.stableControlProbe === true);
  expect({
    scope: await kept(scopeControl),
    navigator: await kept(navigatorControl),
    viewer: await kept(viewerControl),
  }).toEqual({ scope: true, navigator: true, viewer: true });
  await expect(viewerControl).toBeFocused();
});

test("keeps the keyboard on Changes and Files as the list they show changes", { tag: ["@desktop", "@webkit"] }, async ({
  page,
}) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  // Each list ends its heading with its own Changes and Files.
  const changesChoices = taskReview.locator(
    'caffold-review-working-tree-changes caffold-segmented-control[data-review-axis="navigator"]',
  );
  const filesChoices = taskReview.locator(
    'caffold-file-navigator caffold-segmented-control[data-review-axis="navigator"]',
  );
  await expect(changesChoices).toBeVisible();

  await changesChoices.locator('button[data-segmented-value="files"]').focus();
  await page.keyboard.press("Enter");
  await expect(filesChoices).toBeVisible();
  await expect(changesChoices).toBeHidden();
  await expect(filesChoices.locator('button[data-segmented-value="files"]')).toBeFocused();

  // WebKit, as Safari by default, does not Tab between buttons.
  await filesChoices.locator('button[data-segmented-value="changes"]').focus();
  await page.keyboard.press("Space");
  await expect(changesChoices).toBeVisible();
  await expect(changesChoices.locator('button[data-segmented-value="changes"]')).toBeFocused();
});

test("keeps the file's header and the keyboard on its representations as they change", { tag: ["@desktop", "@webkit"] }, async ({
  page,
}) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await taskReview.locator('button[data-file-tree-relative-path="planner.rs"]').click();
  const viewer = taskReview.locator("caffold-review-file-viewer");
  const choices = viewer.locator(".viewer-change-control");
  await expect(viewer.locator("caffold-diff-viewer")).toBeVisible();
  await viewer.locator(".viewer-header").evaluate((header) => {
    header.keptHeaderProbe = true;
  });

  await choices.locator('button[data-segmented-value="source"]').focus();
  await page.keyboard.press("Enter");
  await expect(viewer.locator("caffold-code-viewer")).toBeVisible();
  await expect(choices.locator('button[data-segmented-value="source"]')).toBeFocused();

  await choices.locator('button[data-segmented-value="diff"]').focus();
  await page.keyboard.press("Space");
  await expect(viewer.locator("caffold-diff-viewer")).toBeVisible();
  await expect(choices.locator('button[data-segmented-value="diff"]')).toBeFocused();
  expect(
    await viewer.locator(".viewer-header").evaluate((header) => header.keptHeaderProbe === true),
  ).toBe(true);
});

test("does not reveal the selected Files entry again during canonical task sync", { tag: "@desktop" }, async ({
  page,
}) => {
  const { taskScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await constrainReviewNavigator(taskReview);
  await taskReview.getByRole("button", { name: "Files", exact: true }).click();
  const fileList = taskReview.locator("caffold-file-navigator .file-tree-scroll");
  const selected = fileList.locator('button[data-file-tree-path="src/alpha.rs"]');
  await selected.click();
  await expect(selected).toHaveAttribute("aria-current", "true");

  const { fileScroll, rowBottom } = await selected.evaluate(async (button) => {
    const scroller = button.closest(".file-tree-scroll");
    // Let the selection's pending scroll restoration run before scrolling by hand.
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    // Other fixtures can add directories above alpha.rs. Scroll past the row itself.
    const top = scroller.getBoundingClientRect().top;
    scroller.scrollTop += Math.ceil(button.getBoundingClientRect().bottom - top);
    await new Promise((resolve) => requestAnimationFrame(resolve));
    return {
      fileScroll: scroller.scrollTop,
      rowBottom: button.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top,
    };
  });
  expect(fileScroll).toBeGreaterThan(0);
  expect(rowBottom).toBeLessThanOrEqual(0);

  await emitTaskSyncAndAwaitSnapshot(page, taskScenario, 20, "Unrelated command progress");
  await expectScrollUnchanged(fileList, fileScroll);
  await expect(selected).toHaveAttribute("aria-current", "true");
});

test("keeps both Review navigator scroll positions during unrelated live updates", { tag: "@all-viewports" }, async ({
  page,
}) => {
  const { reviewScenario, taskScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page, {
      configureReview(review) {
        review.largeChangeSet = true;
      },
    });
  let directoryRequests = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/list") {
      directoryRequests += 1;
    }
  });

  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await constrainReviewNavigator(taskReview);
  const changesList = taskReview.locator("caffold-git-diff-changes-tree .file-tree-scroll");
  await expect(
    taskReview.locator('caffold-git-diff-changes-tree button[data-file-tree-kind="file"]'),
  ).toHaveCount(184);

  // Populate both route-state slots at their initial position before the user scrolls.
  await taskReview.getByRole("button", { name: "Files", exact: true }).click();
  await expect(
    taskReview.locator('caffold-file-navigator button[data-file-tree-path="src/alpha.rs"]'),
  ).toBeVisible();
  await taskReview.getByRole("button", { name: "Changes", exact: true }).click();

  const changesScroll = await scrollAwayFromTop(changesList);
  expect(changesScroll).toBeGreaterThan(0);
  await emitTaskSync(page, taskScenario, 20, "Unrelated command progress");
  await expectScrollUnchanged(changesList, changesScroll);

  const statusRequests = reviewScenario.gitStatusRequests;
  reviewScenario.includeLiveFile = true;
  await emitWatchChange(page, {
    revision: 4,
    paths: ["src/live-update.rs"],
    gitStatusChanged: true,
    gitRefsChanged: false,
    overflow: false,
  });
  await expect.poll(() => reviewScenario.gitStatusRequests).toBeGreaterThan(statusRequests);
  await expectScrollUnchanged(changesList, changesScroll);

  await taskReview.getByRole("button", { name: "Files", exact: true }).click();
  const fileList = taskReview.locator("caffold-file-navigator .file-tree-scroll");
  let injectVisibleDirectoryChange = false;
  await page.route(/\/api\/list(?:\?|$)/, async (route) => {
    if (!injectVisibleDirectoryChange) {
      return route.continue();
    }
    const url = new URL(route.request().url());
    if (url.searchParams.get("path") !== "src") {
      return route.continue();
    }
    const response = await route.fetch();
    const directory = await response.json();
    directory.entries = [
      {
        name: "00-live.rs",
        path: "src/00-live.rs",
        kind: "file",
        isSymlink: false,
        supported: true,
        gitIgnored: false,
        size: 12,
        modifiedMs: 1_767_000_123_000,
        git: null,
      },
      ...directory.entries,
    ];
    return route.fulfill({
      response,
      contentType: "application/json",
      body: JSON.stringify(directory),
    });
  });

  const fileScroll = await scrollAwayFromTop(fileList);
  expect(fileScroll).toBeGreaterThan(0);
  await fileList.evaluate((element) => {
    element.dataset.stableRefreshProbe = "kept";
  });
  await emitTaskSync(page, taskScenario, 21, "Another unrelated command update");
  await expectScrollUnchanged(fileList, fileScroll);

  const previousDirectoryRequests = directoryRequests;
  await emitWatchChange(page, {
    revision: 5,
    paths: ["src/alpha.rs"],
    gitStatusChanged: false,
    gitRefsChanged: false,
    overflow: false,
  });
  await expect.poll(() => directoryRequests).toBeGreaterThan(previousDirectoryRequests);
  await expect(fileList).toHaveAttribute("data-stable-refresh-probe", "kept");
  await expectScrollUnchanged(fileList, fileScroll);

  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent("caffold:icons-ready"));
  });
  await expectScrollUnchanged(fileList, fileScroll);

  const visibleAnchor = await captureVisibleAnchor(fileList);
  await fileList
    .locator(`button[data-file-tree-path="${visibleAnchor.path}"]`)
    .evaluate((button) => {
      button.closest("li").stableRefreshProbe = true;
    });
  injectVisibleDirectoryChange = true;
  const requestsBeforeVisibleChange = directoryRequests;
  await emitWatchChange(page, {
    revision: 6,
    paths: ["src/00-live.rs"],
    gitStatusChanged: false,
    gitRefsChanged: false,
    overflow: false,
  });
  await expect
    .poll(() => directoryRequests)
    .toBeGreaterThan(requestsBeforeVisibleChange);
  await expect(fileList.locator('button[data-file-tree-path="src/00-live.rs"]')).toBeVisible();
  await expect(fileList).toHaveAttribute("data-stable-refresh-probe", "kept");
  expect(
    await fileList
      .locator(`button[data-file-tree-path="${visibleAnchor.path}"]`)
      .evaluate((button) => button.closest("li").stableRefreshProbe === true),
  ).toBe(true);
  const visibleAnchorAfterChange = await captureVisibleAnchor(fileList);
  expect(visibleAnchorAfterChange.path).toBe(visibleAnchor.path);
  expect(Math.abs(visibleAnchorAfterChange.offset - visibleAnchor.offset)).toBeLessThanOrEqual(2);

  const fileScrollAfterChange = await scrollTop(fileList);
  await taskReview.getByRole("button", { name: "Changes", exact: true }).click();
  await expectScrollUnchanged(changesList, changesScroll);
  await taskReview.getByRole("button", { name: "Files", exact: true }).click();
  await expectScrollUnchanged(fileList, fileScrollAfterChange);
});

test("rejects a late file navigator response while Review is inactive", { tag: "@server-changes" }, async ({
  page,
}) => {
  const { taskReview, tasksPage } = await openCompletedTaskForReview(page);
  let releaseDirectory;
  let directoryRequested;
  const requested = new Promise((resolve) => {
    directoryRequested = resolve;
  });
  const release = new Promise((resolve) => {
    releaseDirectory = resolve;
  });
  let directoryRequests = 0;
  await page.route(/\/api\/list(?:\?|$)/, async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("path") !== "src") {
      return route.continue();
    }
    directoryRequests += 1;
    directoryRequested();
    await release;
    const response = await route.fetch();
    await route.fulfill({ response });
  });

  try {
    await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
    await requested;
    const navigator = await taskReview.locator("caffold-file-navigator").elementHandle();
    await tasksPage.getByRole("button", { name: "Conversation", exact: true }).click();
    await expect(taskReview).toHaveCount(0);
    const lateResponse = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/list" && url.searchParams.get("path") === "src";
    });
    releaseDirectory();
    const response = await lateResponse;
    expect(response.ok()).toBe(true);
    expect((await response.json()).path).toBe("src");
    expect(await navigator.evaluate((element) => element.hasLoadedDirectory("src"))).toBe(false);

    await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
    await expect
      .poll(() => directoryRequests)
      .toBeGreaterThanOrEqual(2);
    await tasksPage.getByRole("button", { name: "Files", exact: true }).click();
    await expect(
      tasksPage.locator(
        'caffold-task-review caffold-file-navigator button[data-file-tree-path="src/alpha.rs"]',
      ),
    ).toBeVisible();
  } finally {
    releaseDirectory();
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("keeps the first Working Tree loads running through Task updates", { tag: "@server-changes" }, async ({
  page,
}) => {
  const { taskScenario, tasksPage, taskReview } = await openCompletedTaskForReview(page);
  const statusRelease = Promise.withResolvers();
  const rootListingRelease = Promise.withResolvers();
  let statusRequests = 0;
  let rootListings = 0;
  await page.route(/\/api\/git\/status(?:\?|$)/, async (route) => {
    statusRequests += 1;
    await statusRelease.promise;
    await route.fallback();
  });
  await page.route(/\/api\/list(?:\?|$)/, async (route) => {
    if (new URL(route.request().url()).searchParams.get("path") !== "src") {
      return route.continue();
    }
    rootListings += 1;
    await rootListingRelease.promise;
    await route.continue();
  });

  try {
    await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
    await expect.poll(() => statusRequests).toBe(1);
    await expect.poll(() => rootListings).toBe(1);
    const loadingChanges = taskReview.locator(
      "caffold-git-diff-changes-tree caffold-loading-text",
    );
    await expect(loadingChanges).toHaveText("Loading changes...");
    await loadingChanges.evaluate((element) => {
      element.dataset.firstLoadProbe = "kept";
    });

    await emitTaskSyncAndAwaitSnapshot(page, taskScenario, 20, "Command started");
    await emitTaskSyncAndAwaitSnapshot(page, taskScenario, 21, "Command finished");
    await expect(loadingChanges).toHaveAttribute("data-first-load-probe", "kept");

    statusRelease.resolve();
    rootListingRelease.resolve();
    await expect(
      taskReview.locator(
        'caffold-git-diff-changes-tree button[data-file-tree-relative-path="planner.rs"]',
      ),
    ).toBeVisible();
    await expect
      .poll(() =>
        taskReview.evaluate((review) => review.fileNavigator.loadedDirectoryPath),
      )
      .toBe("src");
    // Only the newest request's answer is accepted, so every earlier request
    // has reached its route handler by now.
    expect(statusRequests).toBe(1);
    expect(rootListings).toBe(1);
  } finally {
    statusRelease.resolve();
    rootListingRelease.resolve();
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("keeps the first Branch loads running through Task updates", { tag: "@server-changes" }, async ({
  page,
}) => {
  const { reviewScenario, taskScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await expect(
    taskReview.locator(
      'caffold-git-diff-changes-tree button[data-file-tree-relative-path="planner.rs"]',
    ),
  ).toBeVisible();

  const refsRelease = Promise.withResolvers();
  let refsRequests = 0;
  await page.route(/\/api\/git\/refs(?:\?|$)/, async (route) => {
    refsRequests += 1;
    await refsRelease.promise;
    await route.fallback();
  });
  const compareBefore = reviewScenario.gitCompareRequests;

  try {
    await selectTaskReviewScope(tasksPage, "branch");
    await expect.poll(() => refsRequests).toBe(1);

    await emitTaskSyncAndAwaitSnapshot(page, taskScenario, 20, "Command started");
    await emitTaskSyncAndAwaitSnapshot(page, taskScenario, 21, "Command finished");

    refsRelease.resolve();
    await expect(
      taskReview.locator('caffold-git-compare-tree button[data-file-tree-path="src/planner.rs"]'),
    ).toBeVisible();
    // Only the newest request's answer is accepted, so every earlier request
    // has reached its route handler by now.
    expect(refsRequests).toBe(1);
    expect(reviewScenario.gitCompareRequests - compareBefore).toBe(1);
  } finally {
    refsRelease.resolve();
    await page.unrouteAll({ behavior: "wait" });
  }
});

// The navigator panes sit in the Review's shadow root, which a document style
// does not reach.
async function constrainReviewNavigator(taskReview) {
  await taskReview.evaluate((review) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      .task-review-navigator-pane,
      .task-review-navigator {
        height: 180px !important;
      }
    `);
    review.shadowRoot.adoptedStyleSheets = [
      ...review.shadowRoot.adoptedStyleSheets,
      sheet,
    ];
  });
}

async function scrollAwayFromTop(locator) {
  return locator.evaluate(async (element) => {
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    const max = Math.max(0, element.scrollHeight - element.clientHeight);
    element.scrollTop = Math.max(1, Math.floor(max * 0.6));
    await new Promise((resolve) => requestAnimationFrame(resolve));
    return element.scrollTop;
  });
}

async function expectScrollUnchanged(locator, expected) {
  await locator.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  expect(Math.abs((await scrollTop(locator)) - expected)).toBeLessThanOrEqual(2);
}

async function captureVisibleAnchor(locator) {
  return locator.evaluate((element) => {
    const scrollerTop = element.getBoundingClientRect().top;
    const anchor = Array.from(element.querySelectorAll("button[data-file-tree-path]")).find(
      (button) => button.getBoundingClientRect().bottom > scrollerTop,
    );
    if (!anchor) {
      throw new Error("No visible file tree anchor");
    }
    return {
      path: anchor.dataset.fileTreePath,
      offset: anchor.getBoundingClientRect().top - scrollerTop,
    };
  });
}

async function emitTaskSync(page, taskScenario, revision, summary) {
  taskScenario.updateTask({ lastEventSummary: summary });
  await page.evaluate(
    ({ detail, taskId, revision }) => {
      const source = window.__caffoldMockEventSources.find(
        (candidate) =>
          candidate.url === `/api/tasks/${taskId}/stream` &&
          candidate.readyState !== 2,
      );
      if (!source) {
        throw new Error(`Task detail stream not found for ${taskId}`);
      }
      source.emit("task-sync", {
        taskId,
        revision,
        reason: "canonical-sync",
        detail,
      });
    },
    {
      taskId: taskScenario.taskId,
      revision,
      detail: taskScenario.detailResponse({ revision }),
    },
  );
}

// Resolves once Detail has published the update, which is when it hands the
// Review its context again. The Detail layout stops the event, so this listens
// while it is captured; the layout handles it before the promise settles.
async function emitTaskSyncAndAwaitSnapshot(page, taskScenario, revision, summary) {
  await page.evaluate((expectedSummary) => {
    window.__reviewTaskSnapshot = new Promise((resolve) => {
      window.addEventListener(
        "caffold:task-subject-snapshot",
        function listener(event) {
          if (event.detail?.task?.lastEventSummary === expectedSummary) {
            window.removeEventListener("caffold:task-subject-snapshot", listener, true);
            resolve();
          }
        },
        true,
      );
    });
  }, summary);
  await emitTaskSync(page, taskScenario, revision, summary);
  await page.evaluate(() => window.__reviewTaskSnapshot);
}

async function emitWatchChange(page, change) {
  await page.evaluate((payload) => {
    const source = window.__caffoldMockEventSources.find(
      (candidate) =>
        candidate.url.startsWith("/api/watch?") && candidate.readyState !== 2,
    );
    if (!source) {
      throw new Error("Active filesystem watch stream not found");
    }
    source.emit("change", payload);
  }, change);
}
