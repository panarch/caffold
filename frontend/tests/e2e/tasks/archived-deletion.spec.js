import { expect, test } from "@playwright/test";
import {
  actionHintDialog,
  activateActionHint,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import {
  activeListTask,
  activeTaskProjection,
  captureReviewScreenshot,
  installEventSourceMock,
  mockAgentModels,
} from "../support/task-fixtures.js";
import { formDialog } from "../support/form-dialog.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
  await installEventSourceMock(page);
  await mockAgentModels(page);
});

function archivedTask(threadId, title, conversationAvailable = true) {
  return {
    threadId,
    conversationAvailable,
    title,
    cwd: conversationAvailable ? "frontend/tests/e2e/fixtures/home/project" : "",
    cwdPath: conversationAvailable ? "frontend/tests/e2e/fixtures/home/project" : null,
    relativeCwd: "",
    worktree: null,
    createdMs: 10,
    updatedMs: 20,
    recencyMs: 20,
    lastCompletedMs: null,
    repositoryPath: null,
  };
}

async function mockArchivedList(page, tasks, nextCursor = null) {
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection()),
    }),
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ tasks, nextCursor }),
    }),
  );
}

test("shows archived time without execution status", { tag: "@server-steady" }, async ({ page }) => {
  const task = archivedTask("thread_archived", "Archived task");
  task.lastCompletedMs = Date.UTC(2026, 0, 1);
  await mockArchivedList(page, [task]);
  await page.goto("/tasks");
  const row = page.locator('.task-archived-row[data-thread-id="thread_archived"]');
  await expect(row.locator("time")).toHaveAttribute("datetime", "2026-01-01T00:00:00.000Z");
  await expect(row.locator("caffold-conversation-status-chip")).toHaveCount(0);
  await expect(row.getByRole("button", { name: "Restore Archived task", exact: true })).toBeEnabled();
});

test("confirms permanent deletion and removes the archived row only after success, and the emptied section with it", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const task = archivedTask("thread_delete", "Delete archived task");
  await mockArchivedList(page, [task]);
  let releaseDelete;
  const deleteGate = new Promise((resolve) => {
    releaseDelete = resolve;
  });
  let deleteRequests = 0;
  await page.route(/\/api\/tasks\/thread_delete$/, async (route) => {
    expect(route.request().method()).toBe("DELETE");
    deleteRequests += 1;
    await deleteGate;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ threadId: task.threadId }),
    });
  });

  await page.goto("/tasks");
  const row = page.locator(
    'caffold-task-navigator .task-archived-row[data-thread-id="thread_delete"]',
  );
  await expect(row).toBeVisible();
  expect(
    await row.locator(".task-archived-action-button").evaluateAll((buttons) =>
      buttons.map((button) => button.getAttribute("aria-label")),
    ),
  ).toEqual(["Restore Delete archived task", "Delete Delete archived task"]);

  await activateActionHint(page, /Delete Delete archived task$/);
  const dialog = formDialog(page, {
    name: "Permanently delete archived task?",
  });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Delete archived task");
  await expect(
    dialog.locator('[slot="description"] br'),
  ).toHaveCount(1);
  await expect(dialog).toContainText("It cannot be restored.");
  await expect(dialog.locator(".task-delete-dialog-preserved")).toHaveText(
    "Your local Git branch will be kept.",
  );
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  await expect(cancel).toBeFocused();
  // Deleting is the shared button's danger emphasis.
  const confirm = dialog.getByRole("button", { name: "Delete permanently" });
  await expect(confirm).toHaveAttribute("data-emphasis", "danger");
  const emphasis = await confirm.evaluate((button) => {
    const colors = (style) => [style.borderTopColor, style.backgroundColor, style.color];
    const probe = document.createElement("span");
    probe.style.cssText = "border: 1px solid var(--danger-border); background: var(--danger-subtle); color: var(--danger-strong)";
    button.getRootNode().append(probe);
    const result = { drawn: colors(getComputedStyle(button)), tokens: colors(getComputedStyle(probe)) };
    probe.remove();
    return result;
  });
  expect(emphasis.drawn).toEqual(emphasis.tokens);
  await captureReviewScreenshot(page, testInfo, "tasks-delete-confirmation");

  await page.keyboard.press("f");
  const hint = actionHintDialog(page);
  await expect(hint).toBeVisible();
  await expect(hint.getByRole("button", { name: / — Cancel$/ })).toBeVisible();
  await expect(
    hint.getByRole("button", { name: / — Delete permanently$/ }),
  ).toBeVisible();
  const cancelCode = await hint.getByRole("button", {
    name: / — Cancel$/,
  }).getAttribute("data-action-hint-code");
  expect(cancelCode).toBeTruthy();
  await page.keyboard.type(cancelCode.toLowerCase());
  await expect(hint).toBeHidden();
  await expect(dialog).not.toBeVisible();
  await expect(row).toBeVisible();
  expect(deleteRequests).toBe(0);

  await activateActionHint(page, /Delete Delete archived task$/);
  await dialog.getByRole("button", { name: "Cancel" }).focus();
  await page.keyboard.press("f");
  const deleteHint = actionHintDialog(page).getByRole("button", {
    name: / — Delete permanently$/,
  });
  const deleteCode = await deleteHint.getAttribute("data-action-hint-code");
  expect(deleteCode).toBeTruthy();
  await page.keyboard.type(deleteCode.toLowerCase());
  const deleting = row.getByRole("button", {
    name: "Deleting Delete archived task",
  });
  await expect(deleting).toBeDisabled();
  await expect(deleting.locator(".task-archived-action-icon")).toHaveCSS(
    "animation-name",
    "caffold-busy-spin",
  );
  await expect(
    row.getByRole("button", { name: "Restore Delete archived task" }),
  ).toBeDisabled();
  await expect.poll(() => deleteRequests).toBe(1);
  await expect(row).toBeVisible();

  releaseDelete();
  await expect(row).toHaveCount(0);
  await expect(
    page.locator(
      'caffold-task-navigator .task-list-section[data-task-section="archived"]',
    ),
  ).toHaveCount(0);
});

test("aligns archived group and row actions while long names yield space to the buttons", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  const task = archivedTask("layout", "Long archived task title ".repeat(20));
  task.repositoryPath = `projects/${"long-repository-name-".repeat(12)}`;
  await mockArchivedList(page, [task]);
  await page.goto("/tasks");

  const group = page.locator(".task-repository-group").filter({ has: page.getByRole("button", { name: /Delete loaded archived tasks/ }) });
  const groupDelete = group.getByRole("button", { name: /Delete loaded archived tasks/ });
  await expect(groupDelete.locator("svg")).toBeVisible();
  const groupButton = await groupDelete.boundingBox();
  const rowButton = await group.getByRole("button", { name: /Delete Long archived task/ }).boundingBox();
  expect(groupButton.x).toBeCloseTo(rowButton.x, 1);
  expect(groupButton.width).toEqual(rowButton.width);
  expect(groupButton.height).toEqual(rowButton.height);
  const groupLabel = group.locator(".task-repository-label");
  const title = group.locator(".task-row-title");
  expect(await title.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await groupLabel.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await group.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await captureReviewScreenshot(page, testInfo, "archived-group-actions");
});

test("confirms the loaded group once and deletes its snapshot sequentially across a row failure", { tag: "@server-changes" }, async ({ page }) => {
  const first = archivedTask("first", "First task");
  const second = archivedTask("second", "Second task");
  const later = archivedTask("later", "Loaded after confirmation opened");
  const other = { ...archivedTask("other", "Other group"), repositoryPath: "repos/other" };
  await mockArchivedList(page, [first, second, other], "more");
  const nextPage = Promise.withResolvers();
  await page.route("**/api/tasks/archived?cursor=more", async (route) => {
    await nextPage.promise;
    await route.fulfill({ json: { tasks: [later], nextCursor: null } });
  });
  const firstResponse = Promise.withResolvers();
  const deletes = [];
  await page.route(/\/api\/tasks\/(first|second|later|other)$/, async (route) => {
    expect(route.request().method()).toBe("DELETE");
    const id = new URL(route.request().url()).pathname.split("/").at(-1);
    deletes.push(id);
    if (deletes.length === 1) {
      await firstResponse.promise;
      return route.fulfill({ status: 503, json: { error: { message: "Could not delete the first task." } } });
    }
    return route.fulfill({ json: { threadId: id } });
  });

  await page.goto("/tasks");
  const groupButton = page.getByRole("button", { name: /Delete loaded archived tasks in .*project$/ });
  await groupButton.click();
  const dialog = formDialog(page, { name: "Permanently delete 2 loaded archived tasks?" });
  await expect(dialog).toContainText("project");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(deletes).toEqual([]);

  await page.getByRole("button", { name: "Load more archived tasks" }).click();
  await activateActionHint(page, /Delete loaded archived tasks in .*project$/);
  await expect(dialog).toBeVisible();
  nextPage.resolve();
  const laterRow = page.locator('.task-archived-row[data-thread-id="later"]');
  await expect(laterRow).toHaveCount(1);
  await dialog.getByRole("button", { name: "Delete permanently" }).click();
  await expect.poll(() => deletes.slice()).toEqual(["first"]);
  await expect(groupButton).toBeDisabled();
  await expect(page.getByRole("button", { name: "Restore Second task" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Delete Second task" })).toBeDisabled();
  expect(deletes).toEqual(["first"]);

  firstResponse.resolve();
  await expect(page.locator('.task-archived-row[data-thread-id="second"]')).toHaveCount(0);
  await expect(page.getByRole("alert")).toContainText("Could not delete the first task.");
  expect(deletes).toEqual(["first", "second"]);
  await page.getByRole("button", { name: "Retry deleting First task" }).click();
  await formDialog(page, { name: "Permanently delete archived task?" })
    .getByRole("button", { name: "Delete permanently" }).click();
  await expect(page.locator('.task-archived-row[data-thread-id="first"]')).toHaveCount(0);
  await expect(laterRow).toBeVisible();
  await expect(page.locator('.task-archived-row[data-thread-id="other"]')).toBeVisible();
  expect(deletes).toEqual(["first", "second", "first"]);
});

test("keeps a deleted group out of an archived page already in flight", { tag: "@server-changes" }, async ({ page }) => {
  const first = archivedTask("first", "First task");
  const later = archivedTask("later", "Later task");
  await mockArchivedList(page, [first], "more");
  const pageStarted = Promise.withResolvers();
  const pageResponse = Promise.withResolvers();
  await page.route("**/api/tasks/archived?cursor=more", async (route) => {
    pageStarted.resolve();
    await pageResponse.promise;
    await route.fulfill({ json: { tasks: [first, later], nextCursor: null } });
  });
  await page.route("**/api/tasks/first", (route) => route.fulfill({ json: { threadId: "first" } }));
  await page.goto("/tasks");
  await page.getByRole("button", { name: "Load more archived tasks" }).click();
  await pageStarted.promise;
  await page.getByRole("button", { name: /Delete loaded archived tasks/ }).click();
  await formDialog(page, { name: "Permanently delete 1 loaded archived task?" })
    .getByRole("button", { name: "Delete permanently" }).click();
  const archived = page.locator("caffold-archived-task-list");
  await expect(archived.locator(".task-archived-row")).toHaveCount(0);
  await expect(archived.getByText("No archived Caffold tasks.")).toHaveCount(0);
  await expect(archived.getByRole("button", { name: /Loading more/ })).toBeVisible();
  pageResponse.resolve();
  await expect(archived.locator(".task-row-title")).toHaveText(["Later task"]);
});

test("activates Archived retry, paging, restore, and Task-list scrolling through the workspace", { tag: "@all-viewports" }, async ({
  page,
}) => {
  const firstPage = Array.from({ length: 28 }, (_, index) =>
    archivedTask(
      `thread_archived_page_${index + 1}`,
      `Archived page task ${index + 1}`,
    )
  );
  const pagedTask = archivedTask(
    "thread_archived_page_more",
    "Archived loaded later",
  );
  let archivedReads = 0;
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection() })
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) => {
    archivedReads += 1;
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    if (archivedReads === 1) {
      return route.fulfill({
        status: 503,
        json: { error: "Archived list unavailable" },
      });
    }
    return route.fulfill({
      json: cursor === "archived-next"
        ? { tasks: [pagedTask], nextCursor: null }
        : { tasks: firstPage, nextCursor: "archived-next" },
    });
  });
  let restoreRequests = 0;
  await page.route(
    `/api/tasks/${firstPage[0].threadId}/restore`,
    (route) => {
      restoreRequests += 1;
      return route.fulfill({
        json: {
          task: activeListTask(firstPage[0]),
          activeTopPlacement: {
            section: {
              id: "fixture-restored-section",
              name: "frontend/tests/e2e/fixtures/home/project",
              repository: false,
            },
          },
        },
      });
    },
  );

  await page.goto("/tasks");
  await expect(page.getByRole("alert")).toContainText(
    "Archived list unavailable",
  );
  await activateActionHint(page, /Retry$/);
  await expect.poll(() => archivedReads).toBe(2);

  const taskList = page.locator(".task-list-scroll");
  await expect.poll(() => taskList.evaluate(
    (element) => element.scrollHeight > element.clientHeight + 1,
  )).toBe(true);
  await page.locator(".task-workspace-surface").focus();
  await page.keyboard.press("s");
  const selector = page.locator("caffold-scroll-surface-selector > dialog:modal");
  const scrollHud = page.locator(
    "caffold-app-shell > caffold-keyboard-navigation-presentation > caffold-scroll-mode-hud .scroll-mode-status",
  );
  await expect.poll(async () =>
    await selector.isVisible() || await scrollHud.isVisible()
  ).toBe(true);
  if (await selector.isVisible()) {
    await selector.getByLabel(/^[A-Z]+ — Task list$/).click();
  }
  await expect(scrollHud).toContainText("Scroll: Task list");
  await page.keyboard.press("j");
  await expect.poll(() => taskList.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await page.keyboard.press("Escape");

  const loadMore = page.getByRole("button", {
    name: "Load more archived tasks",
  });
  await revealActionTarget(page, loadMore);
  await activateActionHint(page, /Load more archived tasks$/);
  await expect.poll(() => archivedReads).toBe(3);
  await expect(page.locator(".task-row-title").filter({
    hasText: "Archived loaded later",
  })).toHaveText("Archived loaded later");

  const restore = page.getByRole("button", {
    name: "Restore Archived page task 1",
    exact: true,
  });
  await revealActionTarget(page, restore);
  await activateActionHint(page, /Restore Archived page task 1$/);
  await expect.poll(() => restoreRequests).toBe(1);
  await expect(restore).toHaveCount(0);
});

test("offers delete without restore when the archived conversation is unavailable", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const task = archivedTask(
    "thread_unavailable_delete",
    "Thread unavailable",
    false,
  );
  await mockArchivedList(page, [task]);
  await page.route(/\/api\/tasks\/thread_unavailable_delete$/, (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "codex_unavailable",
          message: "Delete failed by fixture.",
        },
      }),
    }),
  );

  await page.goto("/tasks");
  const row = page.locator(
    'caffold-task-navigator .task-archived-row[data-thread-id="thread_unavailable_delete"]',
  );
  const unavailableLabel =
    "Conversation unavailable; restore is not available";
  const unavailable = row.getByRole("img", { name: unavailableLabel });
  await expect(unavailable).toBeVisible();
  await expect(unavailable).toHaveAttribute("title", unavailableLabel);
  await expect(row.locator(".task-row-time")).toBeVisible();
  await expect(row.getByRole("button", { name: /Restore/ })).toHaveCount(0);
  const deleteButton = row.getByRole("button", {
    name: "Delete Thread unavailable",
  });
  await expect(deleteButton).toBeVisible();
  await captureReviewScreenshot(page, testInfo, "tasks-unavailable-warning-delete");
  await deleteButton.hover();
  await captureReviewScreenshot(page, testInfo, "tasks-unavailable-delete-hover");

  await deleteButton.click();
  await formDialog(page, { name: "Permanently delete archived task?" })
    .getByRole("button", { name: "Delete permanently" })
    .click();

  await expect(row).toBeVisible();
  await expect(row.getByRole("alert")).toHaveText("Delete failed by fixture.");
  await expect(
    row.getByRole("button", { name: "Retry deleting Thread unavailable" }),
  ).toBeVisible();
});

async function revealActionTarget(page, control) {
  await control.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  ));
}
