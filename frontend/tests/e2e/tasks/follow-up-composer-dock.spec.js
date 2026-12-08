import { expect, test } from "@playwright/test";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { installTaskApiFixture, taskDetailFixture } from "../support/task-api-fixture.js";
import { activeTaskProjection, emitTaskDetailBootstrap, openTaskWithBootstrap, pasteImage } from "../support/task-fixtures.js";

test("keeps one Composer and its image draft per thread with a bounded clean inactive cache", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installBrowserDefaults(page);
  await installTaskApiFixture(page);
  await page.unroute("**/api/tasks");

  const now = Date.now();
  const threadIds = Array.from(
    { length: 9 },
    (_, index) => `thread-composer-cache-${index}`,
  );
  const details = new Map(
    threadIds.map((threadId, index) => {
      const detail = taskDetailFixture({
        model: "gpt-test",
        reasoningEffort: "medium",
      });
      detail.threadId = threadId;
      detail.task = {
        ...detail.task,
        id: threadId,
        threadId,
        title: `Composer cache task ${index}`,
        preview: `Composer cache preview ${index}`,
        createdMs: now + index,
        updatedMs: now + index,
        recencyMs: now + index,
      };
      return [threadId, detail];
    }),
  );

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        tasks: threadIds.map((threadId) => details.get(threadId).task),
        nextCursor: null,
      },
    }),
  );
  await page.route(
    /\/api\/tasks\/thread-composer-cache-\d+(?:\?|$)/,
    (route) => {
      const threadId = new URL(route.request().url()).pathname.split("/").at(-1);
      return route.fulfill({ json: details.get(threadId) });
    },
  );
  await page.goto(`/tasks/${threadIds[0]}?cwd=src`);
  const tasksPage = page.locator("caffold-tasks-page");
  await emitTaskDetailBootstrap(page, details.get(threadIds[0]));
  const prompt = tasksPage.getByRole("textbox", { name: "Follow-up prompt" });
  await prompt.fill("Keep this thread-specific draft");
  await pasteImage(prompt, "thread-a-draft.png");
  const attachment = tasksPage.locator(
    '.task-follow-up-form .task-composer-attachment[title="thread-a-draft.png"]',
  );
  const previewImage = attachment.getByRole("button", {
    name: "Preview thread-a-draft.png",
  });
  const removeImage = attachment.getByRole("button", {
    name: "Remove thread-a-draft.png",
  });
  await expect(attachment).toHaveCount(1);
  // The thumbnail is drawn once its picture has been read.
  await expect(attachment.locator("img")).toHaveAttribute("src", /^data:/);
  const imageDraft = await attachment.evaluate((element) => {
    const preview = element.querySelector('[data-attachment-action="preview-image"]');
    return {
      id: preview?.dataset.attachmentId ?? "",
      src: preview?.querySelector("img")?.getAttribute("src") ?? "",
    };
  });
  expect(imageDraft.id).not.toBe("");
  expect(imageDraft.src).toMatch(/^data:image\/png;base64,/);
  const mounted = tasksPage.locator("caffold-task-follow-up-composer-dock caffold-task-composer");
  const originalComposer = await mounted.elementHandle();
  const originalInput = await prompt.elementHandle();
  const originalAttachment = await attachment.elementHandle();

  const workspaceNavigation = page.locator("caffold-task-workspace-navigation");
  await workspaceNavigation
    .locator('button[data-workspace-mode="settings"]')
    .click();
  await expect(page).toHaveURL("/settings");
  await expect(tasksPage).toBeHidden();
  expect(await mounted.evaluate((element, original) => element === original, originalComposer)).toBe(true);
  expect(await originalInput.evaluate((element) => element.isConnected)).toBe(true);
  expect(await originalAttachment.evaluate((element) => element.isConnected)).toBe(true);
  await workspaceNavigation
    .locator('button[data-workspace-mode="tasks"]')
    .click();
  await expect(tasksPage).toBeVisible();
  await expect(prompt).toHaveValue("Keep this thread-specific draft");
  await expect(attachment).toHaveCount(1);

  await openTaskWithBootstrap(tasksPage, details.get(threadIds[1]));
  const oldestClean = await mounted.elementHandle();
  await openTaskWithBootstrap(tasksPage, details.get(threadIds[2]));
  const nextClean = await mounted.elementHandle();
  for (const threadId of threadIds.slice(3)) {
    await openTaskWithBootstrap(tasksPage, details.get(threadId));
  }
  await expect(mounted).toHaveCount(1);
  await expect(mounted).toHaveAttribute("data-thread-id", threadIds.at(-1));
  expect(await originalComposer.evaluate((element) => element.isConnected)).toBe(false);
  await expect(attachment).toHaveCount(0);
  await prompt.fill("Keep this isolated Task B draft");

  // The oldest clean input was evicted. Its six successors were still reusable.
  await openTaskWithBootstrap(tasksPage, details.get(threadIds[2]));
  expect(await mounted.evaluate((element, previous) => element === previous, nextClean)).toBe(true);
  await openTaskWithBootstrap(tasksPage, details.get(threadIds[1]));
  expect(await mounted.evaluate((element, previous) => element === previous, oldestClean)).toBe(false);

  await openTaskWithBootstrap(tasksPage, details.get(threadIds[0]));
  expect(await mounted.evaluate((element, original) => element === original, originalComposer)).toBe(true);
  expect(await prompt.evaluate((element, original) => element === original, originalInput)).toBe(true);
  expect(await attachment.evaluate((element, original) => element === original, originalAttachment)).toBe(true);
  await expect(prompt).toHaveValue("Keep this thread-specific draft");
  await expect(attachment).toHaveCount(1);
  await expect(previewImage).toHaveAttribute("data-attachment-id", imageDraft.id);
  await expect(attachment.locator("img")).toHaveAttribute("src", imageDraft.src);
  await expect(removeImage).toBeVisible();
  const previewHost = tasksPage.locator(":scope > caffold-task-image-preview-dialog");
  const previewDialog = previewHost.locator(":scope > caffold-task-content-dialog > dialog");
  await previewImage.click();
  await expect(previewDialog).toBeVisible();
  await expect(
    previewDialog.locator("header p"),
  ).toHaveText("thread-a-draft.png");
  await expect(
    previewHost.locator("[data-task-image-preview-image]"),
  ).toHaveAttribute("src", imageDraft.src);
  await previewDialog
    .getByRole("button", { name: "Close image preview" })
    .click();
  await expect(previewDialog).not.toBeVisible();

  await removeImage.click();
  await expect(attachment).toHaveCount(0);

  await openTaskWithBootstrap(tasksPage, details.get(threadIds.at(-1)));
  await expect(prompt).toHaveValue("Keep this isolated Task B draft");
  await expect(attachment).toHaveCount(0);
});

test("a late rejection restores the original Task's input while another Task is being edited", { tag: ["@server-changes", "@webkit"] }, async ({ page }) => {
  await installBrowserDefaults(page);
  await installTaskApiFixture(page);
  const a = taskDetailFixture();
  const b = taskDetailFixture();
  b.threadId = "thread-b";
  b.task = { ...b.task, id: "thread-b", threadId: "thread-b", title: "Second Task" };
  b.events = [{
    id: "reply-b", threadId: "thread-b", type: "assistant_message",
    position: { anchorMs: 1, index: 0 }, payload: { text: "Second Task reply" },
  }];
  await page.unroute("**/api/tasks");
  await page.route("**/api/tasks", (route) => route.fulfill({ json: activeTaskProjection([a.task, b.task]) }));
  await page.route("**/api/tasks/thread-1", (route) => route.fulfill({ json: a }));
  await page.route("**/api/tasks/thread-b", (route) => route.fulfill({ json: b }));
  const requested = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route("**/api/tasks/thread-1/prompts", async (route) => {
    requested.resolve(route.request().postDataJSON().prompt);
    await release.promise;
    await route.fulfill({ status: 422, json: { error: { code: "prompt_rejected", message: "Request A was rejected." } } });
  });

  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, a);
  const dock = page.locator("caffold-task-follow-up-composer-dock");
  const prompt = dock.getByRole("textbox", { name: "Follow-up prompt" });
  const originalComposer = await dock.locator("caffold-task-composer").elementHandle();
  await prompt.fill("First Task draft");
  await prompt.press("Enter");
  expect(await requested.promise).toBe("First Task draft");
  const transcript = page.locator("caffold-task-conversation");
  const pending = transcript.locator('.task-message[data-message-role="user"]').filter({ hasText: "First Task draft" });
  await expect(pending).toBeVisible();

  const navigator = page.locator("caffold-task-navigator");
  await navigator.locator('.task-row[data-thread-id="thread-b"]').click();
  await emitTaskDetailBootstrap(page, b);
  const otherReply = transcript.locator('.task-assistant-message[data-event-id="reply-b"]');
  await expect(otherReply).toContainText("Second Task reply");
  await expect(pending).toHaveCount(0);
  await prompt.fill("Second Task draft");
  release.resolve();
  await expect.poll(() => originalComposer.evaluate((element) =>
    element.shadowRoot.querySelector(".task-composer-request-error")?.textContent,
  )).toBe("Request A was rejected.");
  await expect(prompt).toBeFocused();
  await expect(prompt).toHaveValue("Second Task draft");
  await expect(dock.getByRole("alert")).toHaveCount(0);
  await expect(otherReply).toBeVisible();

  await navigator.locator('.task-row[data-thread-id="thread-1"]').click();
  await emitTaskDetailBootstrap(page, a);
  expect(await dock.locator("caffold-task-composer").evaluate((element, original) => element === original, originalComposer)).toBe(true);
  await expect(prompt).toHaveValue("First Task draft");
  await expect(dock.getByRole("alert")).toHaveText("Request A was rejected.");
  await expect(pending).toHaveCount(0);
  await expect(otherReply).toHaveCount(0);
});
