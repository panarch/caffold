import { expect, test } from "@playwright/test";
import {
  actionHintDialog,
  activateActionHint,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { dialogFrame, waitForDialogMotion } from "../support/dialog-frame.js";
import { installTaskLoopFixture } from "../support/task-loop-fixture.js";
import { installTaskReviewFixture } from "../support/task-review-fixture.js";
import { captureReviewScreenshot, emitTaskDetailBootstrap } from "../support/task-fixtures.js";

const PREVIEW_SOURCE = [
  "## Release notes",
  "",
  "Ship **Markdown previews** with `Eye` controls. Read [Caffold](https://example.com/caffold).",
  "",
  "![Example](../preview-image.svg)",
  "",
  "- Wrap and Copy keep their places",
  "- Preview opens a dialog",
  "",
  "| Surface | Control |",
  "| --- | --- |",
  "| Code block | Preview |",
  "",
].join("\n");

const LONG_PREVIEW_SOURCE = [
  "## Long notes",
  "",
  "Read [Caffold](https://example.com/caffold) first.",
  "",
  ...Array.from({ length: 60 }, (_, index) => `- Scroll line ${index + 1}`),
  "",
].join("\n");

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

test("previews a Markdown fence in a modal and returns focus to its Preview button", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const scenario = await seedPreviewTask(
    page,
    "thread_markdown_preview_" + testInfo.project.name,
    [PREVIEW_SOURCE, LONG_PREVIEW_SOURCE],
  );
  const blocks = finalMarkdown(page).locator("caffold-code-block");
  const previewButton = blocks.nth(0).getByRole("button", { name: "Preview Markdown" });
  const dialog = page.locator("caffold-markdown-preview-dialog > caffold-content-dialog > dialog");
  const preview = page.locator("caffold-markdown-preview-dialog caffold-markdown-preview");

  await expect(blocks.nth(1).getByRole("button", { name: "Preview Markdown" })).toHaveCount(0);
  await previewButton.click();
  await expect(dialog).toHaveAttribute("open", "");
  await expect(dialog.getByRole("heading", { name: "Markdown preview" })).toBeVisible();
  await expect(preview).toHaveAttribute("data-render-state", "markdown");
  await expect(preview.getByRole("heading", { name: "Release notes" })).toBeVisible();
  await expect(preview.locator("strong")).toHaveText("Markdown previews");
  await expect(preview.locator(".markdown-preview-image-placeholder")).toHaveText("[Image: Example]");
  await expect(preview.locator("img")).toHaveCount(0);
  await expect(preview.locator("code")).toHaveText("Eye");
  await expect(preview.locator("li")).toHaveText([
    "Wrap and Copy keep their places",
    "Preview opens a dialog",
  ]);
  await expect(preview.locator("td")).toHaveText(["Code block", "Preview"]);
  await expect(preview.getByRole("link", { name: "Caffold" })).toHaveAttribute(
    "target",
    "_blank",
  );

  const viewport = page.viewportSize();
  await waitForDialogMotion(dialog);
  const geometry = await dialog.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const title = element.querySelector("h2").getBoundingClientRect();
    const close = element.querySelector(".content-dialog-close").getBoundingClientRect();
    const body = element.getRootNode().host.querySelector("caffold-markdown-preview").getBoundingClientRect();
    return {
      box: {
        bottom: box.bottom,
        left: box.left,
        right: box.right,
        top: box.top,
      },
      bodyInside:
        body.left >= box.left - 0.5 &&
        body.right <= box.right + 0.5 &&
        body.bottom <= box.bottom + 0.5,
      closeInside: close.right <= box.right + 0.5 && close.top >= box.top - 0.5,
      titleBeforeClose: title.right <= close.left + 0.5,
    };
  });
  expect(geometry.box.left).toBeGreaterThanOrEqual(0);
  expect(geometry.box.top).toBeGreaterThanOrEqual(0);
  expect(geometry.box.right).toBeLessThanOrEqual(viewport.width);
  expect(geometry.box.bottom).toBeLessThanOrEqual(viewport.height);
  expect(geometry.bodyInside).toBe(true);
  expect(geometry.closeInside).toBe(true);
  expect(geometry.titleBeforeClose).toBe(true);
  await captureReviewScreenshot(page, testInfo, "task-markdown-preview-dialog");

  await dialog.getByRole("button", { name: "Close Markdown preview" }).click();
  await expect(dialog).not.toHaveAttribute("open", "");
  await expect(previewButton).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(dialog).toHaveAttribute("open", "");
  await page.keyboard.press("Escape");
  await expect(dialog).not.toHaveAttribute("open", "");
  await expect(previewButton).toBeFocused();

  await previewButton.click();
  await expect(dialog).toHaveAttribute("open", "");
  await page.mouse.click(1, 1);
  await expect(dialog).not.toHaveAttribute("open", "");
  await expect(previewButton).toBeFocused();

  const longPreviewButton = blocks.nth(2).getByRole("button", { name: "Preview Markdown" });
  await longPreviewButton.click();
  await expect(dialog).toHaveAttribute("open", "");
  await expect(preview.getByRole("heading", { name: "Long notes" })).toBeVisible();
  await expect(preview.getByRole("heading", { name: "Release notes" })).toHaveCount(0);
  await expect.poll(() => preview.evaluate(
    (element) => element.scrollHeight > element.clientHeight,
  )).toBe(true);
  await captureReviewScreenshot(page, testInfo, "task-markdown-preview-dialog-long");
  await page.keyboard.press("Escape");
  await expect(dialog).not.toHaveAttribute("open", "");
  await expect(longPreviewButton).toBeFocused();
  expect(scenario.pageErrors).toEqual([]);
});

test("opens a preview above the floating conversation and returns focus to its code block", { tag: ["@desktop", "@webkit"] }, async ({
  page,
}) => {
  await installTaskReviewFixture(page);
  await seedPreviewTask(page, "thread_floating_markdown_preview", [PREVIEW_SOURCE]);
  await page.getByRole("button", { name: "Working Tree", exact: true }).click();
  await page.locator('caffold-git-diff-changes-tree button[data-file-tree-relative-path="planner.rs"]').click();
  const floating = page.locator("caffold-floating-conversation");
  await floating.getByRole("button", { name: "Show the conversation" }).click();
  const card = floating.locator(".floating-conversation-card");
  const opener = finalMarkdown(page).getByRole("button", { name: "Preview Markdown" });
  await opener.click();

  const markdownDialog = page.locator("caffold-conversation caffold-markdown-preview-dialog");
  const modal = markdownDialog.locator("caffold-content-dialog > dialog:modal");
  await expect(markdownDialog.getByRole("heading", { name: "Release notes" })).toBeVisible();
  const frame = await modal.boundingBox();
  const cardFrame = await card.boundingBox();
  expect(frame.x).toBeLessThan(cardFrame.x);
  // The card stays underneath the modal, including its focusable header.
  await floating.locator(".floating-conversation-header").focus();
  await expect(modal.getByRole("button", { name: "Close Markdown preview" })).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(modal).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test("keeps the same preview through a refresh error and closes it on leaving Task Detail", { tag: ["@server-changes", "@webkit"] }, async ({
  page,
}) => {
  const scenario = await seedPreviewTask(
    page,
    "thread_markdown_preview_lifecycle",
    [PREVIEW_SOURCE],
  );
  const previewButton = finalMarkdown(page).getByRole("button", { name: "Preview Markdown" });
  const dialog = page.locator("caffold-markdown-preview-dialog > caffold-content-dialog > dialog");

  await previewButton.click();
  await expect(dialog).toHaveAttribute("open", "");
  await dialog.evaluate((element) => {
    window.__markdownPreviewDialog = element;
  });

  await page.evaluate((taskId) => {
    for (const source of window.__caffoldMockEventSources) {
      if (source.url === `/api/tasks/${taskId}/stream` && source.readyState !== 2) {
        source.emitError();
      }
    }
  }, scenario.taskId);
  await expect(
    page.locator('.app-foreground-recovery[data-recovery-state="reconnecting"]'),
  ).toBeVisible();
  await expect(page.locator("caffold-markdown-preview-dialog > caffold-content-dialog > dialog:modal")).toHaveCount(1);
  expect(
    await dialog.evaluate((element) => element === window.__markdownPreviewDialog),
  ).toBe(true);
  await expect(
    page.locator("caffold-markdown-preview-dialog").getByRole("heading", { name: "Release notes" }),
  ).toBeVisible();

  await page.evaluate(() => {
    history.pushState({}, "", "/tasks/new");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(page).toHaveURL("/tasks/new");
  await expect(dialog).not.toHaveAttribute("open", "");
  expect(scenario.pageErrors).toEqual([]);
});

test("dismisses the old preview before the next Task's detail arrives", { tag: ["@server-changes", "@webkit"] }, async ({
  page,
}) => {
  const scenario = await seedPreviewTask(page, "thread_markdown_preview_switch", [PREVIEW_SOURCE]);
  const taskId = "thread_markdown_preview_other";
  const nextTask = { ...scenario.task, id: taskId, taskId, title: "Second conversation" };
  const dialog = page.locator("caffold-markdown-preview-dialog > caffold-content-dialog > dialog");
  await finalMarkdown(page).getByRole("button", { name: "Preview Markdown" }).click();
  await expect(dialog).toHaveAttribute("open", "");

  await page.locator("caffold-app-shell").evaluate((shell, taskId) => {
    shell.navigateToRoute({ kind: "tasks", taskId });
  }, taskId);
  await expect(page).toHaveURL(`/tasks/${taskId}`);
  await expect(dialog).not.toHaveAttribute("open", "");

  await emitTaskDetailBootstrap(page, { ...scenario.detailResponse({ task: nextTask, events: [] }), taskId });
  await expect(page.locator("caffold-task-detail-summary .task-detail-heading > h2")).toHaveText("Second conversation");
  await expect(dialog).not.toHaveAttribute("open", "");
  expect(scenario.pageErrors).toEqual([]);
});

test("closes the preview when a Note link in it opens the Note", { tag: "@server-steady" }, async ({
  page,
}) => {
  const scenario = await seedPreviewTask(
    page,
    "thread_markdown_preview_note_link",
    ["Record it in [Storage decision](/notes/storage).\n"],
  );
  const dialog = page.locator("caffold-markdown-preview-dialog > caffold-content-dialog > dialog");
  await finalMarkdown(page).getByRole("button", { name: "Preview Markdown" }).click();
  await expect(dialog).toHaveAttribute("open", "");
  const note = page.locator("caffold-markdown-preview-dialog").getByRole("link", { name: "Storage decision" });
  await expect(note).toHaveAttribute("href", "/notes/storage");
  await expect(note).not.toHaveAttribute("target", /.+/);

  await note.click();
  await expect(page).toHaveURL("/notes/storage");
  await expect(dialog).not.toHaveAttribute("open", "");
  await expect(page.locator('caffold-note-document[data-note-side="primary"]')).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL("/tasks/" + scenario.taskId);
  await expect(dialog).not.toHaveAttribute("open", "");
  expect(scenario.pageErrors).toEqual([]);
});

test("closes the preview when a link opens Review in the same Task", { tag: ["@server-steady", "@webkit"] }, async ({
  page,
}) => {
  const taskId = "thread_markdown_preview_review";
  const path = `/tasks/${taskId}/review?nav=files`;
  await installTaskReviewFixture(page);
  const scenario = await seedPreviewTask(page, taskId, [`See [**Files**](${path}).\n`]);
  const preview = page.locator("caffold-markdown-preview-dialog");
  await finalMarkdown(page).getByRole("button", { name: "Preview Markdown" }).click();
  await preview.getByRole("link", { name: "Files" }).locator("strong").click();
  await expect(page).toHaveURL(path);
  await expect(preview.locator("caffold-content-dialog > dialog")).not.toHaveAttribute("open", "");
  await expect(page.getByRole("button", { name: "Files", exact: true })).toHaveAttribute("aria-pressed", "true");
  expect(scenario.pageErrors).toEqual([]);
});

test("drives the preview with Action Hints and Scroll mode", { tag: "@server-steady" }, async ({
  page,
}) => {
  const scenario = await seedPreviewTask(
    page,
    "thread_markdown_preview_keyboard",
    [LONG_PREVIEW_SOURCE],
  );
  const previewButton = finalMarkdown(page).getByRole("button", { name: "Preview Markdown" });
  const dialog = page.locator("caffold-markdown-preview-dialog > caffold-content-dialog > dialog");
  const preview = page.locator("caffold-markdown-preview-dialog caffold-markdown-preview");
  const modalHud = dialog.locator(
    ":scope > caffold-keyboard-navigation-presentation caffold-scroll-mode-hud .scroll-mode-status",
  );

  await previewButton.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  ));
  await activateActionHint(page, /Preview Markdown$/);
  await expect(dialog).toHaveAttribute("open", "");
  await waitForDialogMotion(dialog);
  await expect(preview).toHaveAttribute("data-render-state", "markdown");
  await expect.poll(() => preview.evaluate(
    (element) => element.scrollHeight > element.clientHeight,
  )).toBe(true);

  await page.keyboard.press("f");
  const modalHint = actionHintDialog(page);
  await expect(modalHint).toBeVisible();
  await expect(
    modalHint.getByRole("button", { name: / — Close Markdown preview$/ }),
  ).toBeVisible();
  await expect(
    modalHint.getByRole("button", { name: / — Open Caffold in a new tab$/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(modalHint).toBeHidden();
  await expect(dialog).toHaveAttribute("open", "");

  await page.keyboard.press("s");
  await expect(modalHud).toContainText("Scroll: Markdown preview");
  const step = await preview.evaluate((element) =>
    Math.max(1, Math.round(element.clientHeight * 0.1))
  );
  await page.keyboard.press("j");
  await expect.poll(() => preview.evaluate((element) => element.scrollTop))
    .toBe(step);
  await page.keyboard.press("Escape");
  await expect(modalHud).toBeHidden();
  await expect(dialog).toHaveAttribute("open", "");

  await page.keyboard.press("Escape");
  await expect(dialog).not.toHaveAttribute("open", "");
  await expect(previewButton).toBeFocused();
  expect(scenario.pageErrors).toEqual([]);
});

test("opens as a sheet along a phone's bottom edge and as tall as a desktop window", { tag: ["@desktop", "@phone"] }, async ({
  page,
}, testInfo) => {
  const phone = testInfo.project.name === "phone";
  if (!phone) {
    await page.setViewportSize({ width: 1728, height: 1000 });
  }
  await seedPreviewTask(page, "thread_markdown_preview_frame_" + testInfo.project.name, [PREVIEW_SOURCE]);
  const dialog = page.locator("caffold-markdown-preview-dialog > caffold-content-dialog > dialog");
  await finalMarkdown(page)
    .locator("caffold-code-block")
    .getByRole("button", { name: "Preview Markdown" })
    .click();
  await expect(dialog).toHaveAttribute("open", "");

  const frame = await dialog.evaluate(dialogFrame, { end: "caffold-markdown-preview" });
  if (phone) {
    expect(frame).toMatchObject({
      gaps: [0, 0, 0.625 * frame.rem, 0],
      corners: ["16px", "16px", "0px", "0px"],
      bottomBorder: "0px",
      endRoom: 2 * frame.rem,
    });
  } else {
    expect(frame).toMatchObject({ width: 56 * frame.rem, height: frame.viewportHeight - 2 * frame.rem });
  }
});

function finalMarkdown(page) {
  return page.locator(
    'caffold-assistant-message[data-message-phase="final"] caffold-markdown',
  );
}

async function seedPreviewTask(page, taskId, [firstMarkdown, ...laterMarkdown]) {
  const markdownFence = (markdown) => [
    "",
    "```markdown",
    ...markdown.slice(0, -1).split("\n"),
    "```",
  ];
  const scenario = await installTaskLoopFixture(page, {
    taskId,
    completedAssistantResponse: [
      "Here is the draft.",
      ...markdownFence(firstMarkdown),
      "",
      "```rust",
      "fn main() {}",
      "```",
      ...laterMarkdown.flatMap(markdownFence),
    ].join("\n"),
  });
  await scenario.seedCompletedTask();
  await page.goto("/tasks/" + scenario.taskId);
  await expect(finalMarkdown(page)).toHaveAttribute("data-render-state", "markdown");
  return scenario;
}
