import { expect, test } from "@playwright/test";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { setPageDisplayLocale } from "../support/display-locale.js";
import {
  installEventSourceMock,
  mockAgentModels,
} from "../support/task-fixtures.js";

test("groups removed worktrees under their recorded repository in Archived", { tag: "@server-steady" }, async ({ page }) => {
  await installBrowserDefaults(page);
  await installEventSourceMock(page);
  await mockAgentModels(page);

  const archivedTask = (taskId, title, repositoryPath) => ({
    taskId,
    title,
    conversationAvailable: true,
    cwd: `/caffold/worktrees/${taskId}`,
    cwdPath: null,
    relativeCwd: `/caffold/worktrees/${taskId}`,
    worktree: null,
    repositoryPath,
    createdMs: 1,
    updatedMs: 2,
    recencyMs: 2,
    lastCompletedMs: null,
  });

  await page.route(/\/api\/tasks(?:\?|$)/, (route) => route.fulfill({
    json: { sections: [], unsectioned: [] },
  }));
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) => route.fulfill({
    json: {
      tasks: [
        archivedTask("alpha-one", "Alpha first archived task", "projects/alpha"),
        archivedTask("alpha-two", "Alpha second archived task", "projects/alpha"),
        archivedTask("beta-one", "Beta archived task", "projects/beta"),
        archivedTask("folder", "Archived task in a folder", null),
      ],
      nextCursor: null,
    },
  }));

  await page.goto("/tasks");
  const archived = page.locator("caffold-archived-task-list");
  await expect(archived.locator(".task-repository-group")).toHaveCount(3);
  const alpha = archived.locator('[data-task-repository-key="repository:projects/alpha"]');
  await expect(alpha.locator(".task-repository-label")).toHaveText("alpha");
  await expect(alpha.locator(".task-repository-header")).toHaveAttribute("title", "projects/alpha");
  await expect(alpha.locator(".task-archived-row")).toHaveCount(2);
  await expect(alpha).toContainText("Alpha first archived task");
  await expect(alpha).toContainText("Alpha second archived task");
  const beta = archived.locator('[data-task-repository-key="repository:projects/beta"]');
  await expect(beta.locator(".task-repository-label")).toHaveText("beta");
  await expect(beta.locator(".task-archived-row")).toHaveCount(1);
  await expect(beta).toContainText("Beta archived task");
  const folder = archived.locator(".task-repository-header").filter({ hasText: "folder" });
  await expect(folder.locator(".task-repository-icon")).toBeVisible();

  await setPageDisplayLocale(page, "ko");
  await expect(folder.locator("button")).toHaveAccessibleName(/보관.*작업 삭제/);
  await expect(folder.locator("svg.task-repository-icon")).toBeVisible();

  const expected = await alpha.locator(".task-repository-header button").boundingBox();
  const remove = folder.locator("button");
  expect(await remove.boundingBox()).toMatchObject({ x: expected.x, width: expected.width, height: expected.height });
  // The SVG arrives asynchronously. Its absence must not move the other columns.
  await folder.locator("svg.task-repository-icon").evaluate((icon) => icon.remove());
  expect(await remove.boundingBox()).toMatchObject({ x: expected.x, width: expected.width, height: expected.height });
  await expect(folder.locator(".task-repository-label")).toBeVisible();
});
