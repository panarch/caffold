import { expect, test } from "@playwright/test";
import {
  actionHintDialog,
  activateActionHint,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { dialogFrame, waitForDialogMotion } from "../support/dialog-frame.js";
import { installTaskLoopFixture } from "../support/task-loop-fixture.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

test("previews only standalone Markdown pictures and follows links around the others", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  const scenario = await installTaskLoopFixture(page, {
    completedAssistantResponse: [
      "![Sketch](../preview-image.svg)",
      "[![Source](../preview-image.svg)](planner.rs)",
      "[![Site](../preview-image.svg)](https://example.invalid/site)",
    ].join("\n\n"),
    fileLinks: [{
      eventId: "item-10", linkId: 0, target: "planner.rs", path: "src/planner.rs",
      taskRelativePath: "planner.rs", status: "resolved",
    }],
  });
  await scenario.seedCompletedTask();
  scenario.events = scenario.events.filter((event) => event.id !== "event_11_duplicate");
  await page.goto(`/tasks/${scenario.taskId}`);
  const markdown = page.locator(".task-assistant-message caffold-markdown");
  const button = markdown.getByRole("button", { name: "Preview Sketch" });
  const host = page.locator("caffold-tasks-page > caffold-image-preview-dialog");
  const dialog = host.locator(":scope > caffold-content-dialog > dialog");
  await expect(button).toBeVisible();
  await expect(markdown.locator("a button, button a")).toHaveCount(0);

  const drawn = await button.elementHandle();
  scenario.events = [...scenario.events, scenario.eventRecord("synced", "status", "Synced", { status: "working" }, 20)];
  await emitTaskSync(page, scenario, 2);
  await expect(page.locator('.task-event[data-event-id="synced"]')).toBeVisible();
  expect(await button.evaluate((current, previous) => current === previous, drawn)).toBe(true);

  await activateActionHint(page, /Preview Sketch$/);
  await expect(dialog).toBeVisible();
  await expect(host.locator("[data-task-image-preview-image]")).toHaveJSProperty("naturalWidth", 80);
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
  await button.press("Enter");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Close image preview" }).click();
  await expect(button).toBeFocused();
  if (testInfo.project.use.hasTouch) await button.tap();
  else await button.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(button).toBeFocused();

  const site = markdown.getByRole("link", { name: "Site" });
  await expect(site).toHaveAttribute("target", "_blank");
  await page.context().route("https://example.invalid/site", (route) => route.fulfill({ body: "Site" }));
  const opened = page.waitForEvent("popup");
  await site.click();
  const tab = await opened;
  await expect(tab).toHaveURL("https://example.invalid/site");
  await tab.close();
  await expect(dialog).toBeHidden();

  const source = markdown.getByRole("link", { name: "Source" });
  await expect(source).toHaveAttribute("href", /review\?.*file=planner\.rs$/);
  await expect(source).not.toHaveAttribute("target");
  const start = await page.evaluate(() => performance.timeOrigin);
  await activateActionHint(page, /Open Source$/);
  await expect(page).toHaveURL(`/tasks/${scenario.taskId}/review?nav=files&view=source&file=planner.rs`);
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(start);
  await expect(dialog).toBeHidden();
});

test("previews a composer image without coupling preview and removal", { tag: "@all-viewports" }, async ({
  page,
}) => {
  const scenario = await installTaskLoopFixture(page);
  await page.goto(`/tasks/new?cwd=${encodeURIComponent(scenario.contextPath)}`);

  const tasksPage = page.locator("caffold-tasks-page");
  const prompt = tasksPage.locator('.task-new-form textarea[name="prompt"]');
  await pastePortraitImage(prompt, "composer-preview.png");

  const attachment = tasksPage.locator(
    ".task-new-form .task-composer-attachment",
  );
  const previewTrigger = attachment.getByRole("button", {
    name: "Preview composer-preview.png",
  });
  const remove = attachment.getByRole("button", {
    name: "Remove composer-preview.png",
  });
  const dialogHost = tasksPage.locator(
    ":scope > caffold-image-preview-dialog",
  );
  const dialog = dialogHost.locator(":scope > caffold-content-dialog > dialog");

  await expect(previewTrigger).toBeVisible();
  await activateActionHint(page, /Preview composer-preview\.png$/);
  await expect(dialog).toHaveAttribute("open", "");
  await expect(dialog).toHaveAttribute("closedby", "any");
  await expect(dialog.locator("header p")).toHaveText(
    "composer-preview.png",
  );
  await expect(dialogHost.locator("[data-task-image-preview-image]")).toHaveAttribute(
    "src",
    /^data:image\/png;base64,/,
  );
  await expect(
    dialog.getByRole("button", { name: "Close image preview" }),
  ).toBeFocused();
  await waitForDialogMotion(dialog);
  await expectPreviewContained(dialogHost, { portrait: true });

  await page.keyboard.press("f");
  const hint = actionHintDialog(page);
  const closeHint = hint.getByRole("button", {
    name: / — Close image preview$/,
  });
  await expect(closeHint).toBeVisible();
  const closeCode = await closeHint.getAttribute("data-action-hint-code");
  expect(closeCode).toBeTruthy();
  await page.keyboard.type(closeCode.toLowerCase());
  await expect(hint).toBeHidden();
  await expect(dialog).toBeHidden();
  await expect(previewTrigger).toBeFocused();

  await clickComposerPreview(previewTrigger);
  await expect(dialog).toBeVisible();
  await page.mouse.click(1, 1);
  await expect(dialog).toBeHidden();
  await expect(previewTrigger).toBeFocused();

  await activateActionHint(page, /Remove composer-preview\.png$/);
  await expect(attachment).toHaveCount(0);
  await expect(dialog).toBeHidden();
});

test("keeps one sent-image dialog stable through live conversation updates", { tag: "@server-changes" }, async ({
  page,
}) => {
  const scenario = await installTaskLoopFixture(page);
  await scenario.seedCompletedTask();
  await page.goto(`/tasks/${scenario.taskId}`);

  const tasksPage = page.locator("caffold-tasks-page");
  const dialogHost = tasksPage.locator(
    ":scope > caffold-image-preview-dialog",
  );
  const dialog = dialogHost.locator(":scope > caffold-content-dialog > dialog");
  const sentPreview = tasksPage.getByRole("button", {
    name: "Preview planner-layout.png",
  });
  await expect(sentPreview).toBeVisible();
  await sentPreview.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  ));
  await dialog.evaluate((element) => {
    window.__taskImagePreviewDialog = element;
  });

  await activateActionHint(page, /Preview planner-layout\.png$/);
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("header p")).toHaveText(
    "planner-layout.png",
  );
  await dialog.getByRole("button", { name: "Close image preview" }).click();
  await expect(dialog).toBeHidden();
  await expect(sentPreview).toBeFocused();

  await sentPreview.click();
  await expect(dialog).toBeVisible();
  const previewImage = dialogHost.locator("[data-task-image-preview-image]");
  const previewSource = await previewImage.getAttribute("src");
  expect(previewSource).toBeTruthy();

  scenario.events = [
    ...scenario.events,
    scenario.eventRecord(
      "event_image_preview_live",
      "status",
      "Live update while previewing",
      { status: "working" },
      20,
    ),
  ];
  scenario.updateTask({ lastEventSummary: "Live update while previewing" });
  await emitTaskSync(page, scenario, 2);

  const liveUpdate = tasksPage.locator(
    '.task-event[data-event-id="event_image_preview_live"]',
  );
  await expect(liveUpdate).toContainText("Live update while previewing");
  await expect(dialogHost).toHaveCount(1);
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("header p")).toHaveText(
    "planner-layout.png",
  );
  await expect(previewImage).toHaveAttribute("src", previewSource);
  await expect
    .poll(() =>
      dialog.evaluate(
        (element) => element === window.__taskImagePreviewDialog,
      ),
    )
    .toBe(true);

  await dialog.getByRole("button", { name: "Close image preview" }).click();
  await expect(dialog).toBeHidden();
  await expect(liveUpdate).toBeVisible();

  await tasksPage.evaluate((element) => {
    element.prepareRoute({ kind: "tasks", new: true });
  });
  await expect(dialog).toBeHidden();
});

test("says a sent picture is loading until it is drawn, in the list and in the preview", { tag: "@server-changes" }, async ({
  page,
}) => {
  const scenario = await installTaskLoopFixture(page);
  await scenario.seedCompletedTask();
  let releasePicture;
  const pictureGate = new Promise((resolve) => {
    releasePicture = resolve;
  });
  await page.route(/\/api\/task-image(?:\?|$)/, async (route) => {
    await pictureGate;
    return route.fallback();
  });
  await page.goto(`/tasks/${scenario.taskId}`);

  const tasksPage = page.locator("caffold-tasks-page");
  // The prompt's second picture is a file the server holds; the first is
  // carried in the message itself.
  const sentPreview = tasksPage.getByRole("button", {
    name: "Preview server-reference.png",
  });
  const thumbnail = sentPreview.locator("img");
  const thumbnailLoading = sentPreview.locator("caffold-loading-text");
  await expect(sentPreview).toBeVisible();
  await expect(thumbnailLoading).toHaveText("Loading image...");
  await expect(thumbnail).toBeHidden();

  await sentPreview.click();
  const dialogHost = tasksPage.locator(
    ":scope > caffold-image-preview-dialog",
  );
  const dialog = dialogHost.locator(":scope > caffold-content-dialog > dialog");
  const previewImage = dialogHost.locator("[data-task-image-preview-image]");
  const previewLoading = dialogHost.locator("[data-task-image-preview-loading]");
  await expect(dialog).toBeVisible();
  await expect(previewLoading).toBeVisible();
  await expect(previewLoading).toHaveText("Loading image...");
  await expect(previewImage).toBeHidden();

  releasePicture();
  await expect(previewImage).toBeVisible();
  await expect(previewLoading).toBeHidden();
  await expect
    .poll(() => previewImage.evaluate((image) => image.naturalWidth))
    .toBeGreaterThan(0);
  await dialog.getByRole("button", { name: "Close image preview" }).click();
  await expect(thumbnail).toBeVisible();
  await expect(thumbnailLoading).toBeHidden();
});

test("renders and previews assistant-generated images after history reload", { tag: "@server-changes" }, async ({
  page,
}) => {
  const scenario = await installTaskLoopFixture(page);
  await scenario.seedCompletedTask();
  scenario.events = [
    ...scenario.events.filter((event) => event.id !== "event_generated_image"),
    scenario.eventRecord(
      "thread_12345678:turn_1:image_1",
      "generated_image",
      "Image generated",
      {
        taskId: scenario.taskId,
        turnId: "turn_1",
        itemId: "image_1",
        status: "completed",
        available: true,
        revisedPrompt: "A compact green architecture diagram",
        name: "Generated image.png",
      },
      10.5,
    ),
  ];
  let generatedImageRequests = 0;
  await page.route(
    `/api/tasks/${scenario.taskId}/generated-images/image_1`,
    (route) => {
      generatedImageRequests += 1;
      return route.fulfill({
        contentType: "image/png",
        body: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          "base64",
        ),
      });
    },
  );

  await page.goto(`/tasks/${scenario.taskId}`);
  const tasksPage = page.locator("caffold-tasks-page");
  const preview = tasksPage.getByRole("button", {
    name: "Preview Generated image.png",
  });
  const dialogHost = tasksPage.locator(
    ":scope > caffold-image-preview-dialog",
  );
  const dialog = dialogHost.locator(":scope > caffold-content-dialog > dialog");

  await expect(preview).toBeVisible();
  // The picture is fetched from its address and drawn from the fetched copy.
  await expect(preview.locator("img")).toHaveAttribute("src", /^blob:/);
  await expect
    .poll(() => preview.locator("img").evaluate((image) => image.naturalWidth))
    .toBeGreaterThan(0);
  expect(generatedImageRequests).toBeGreaterThan(0);
  await expect(
    tasksPage.locator(".task-work-details", {
      has: preview,
    }),
  ).toHaveCount(0);

  await preview.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("header p")).toHaveText(
    "Generated image.png",
  );
  await expect
    .poll(() =>
      dialogHost.locator("[data-task-image-preview-image]").evaluate((image) => image.naturalWidth)
    )
    .toBeGreaterThan(0);
  await dialog.getByRole("button", { name: "Close image preview" }).click();

  await page.reload();
  const restoredPreview = tasksPage.getByRole("button", {
    name: "Preview Generated image.png",
  });
  await expect(restoredPreview).toBeVisible();
  await restoredPreview.click();
  await expect(dialog).toBeVisible();
});

test("opens as a sheet along a phone's bottom edge and as tall as a desktop window", { tag: ["@desktop", "@phone"] }, async ({
  page,
}, testInfo) => {
  const phone = testInfo.project.name === "phone";
  if (!phone) {
    await page.setViewportSize({ width: 1728, height: 1000 });
  }
  const scenario = await installTaskLoopFixture(page);
  await page.goto(`/tasks/new?cwd=${encodeURIComponent(scenario.contextPath)}`);
  const tasksPage = page.locator("caffold-tasks-page");
  await pastePortraitImage(tasksPage.locator('.task-new-form textarea[name="prompt"]'), "sheet.png");
  await clickComposerPreview(
    tasksPage.locator(".task-new-form .task-composer-attachment").getByRole("button", { name: "Preview sheet.png" }),
  );
  const dialog = tasksPage.locator(
    ":scope > caffold-image-preview-dialog > caffold-content-dialog > dialog",
  );
  await expect(dialog).toHaveAttribute("open", "");

  const frame = await dialog.evaluate(dialogFrame, { end: ".task-image-preview-body" });
  if (phone) {
    expect(frame).toMatchObject({
      gaps: [0, 0, 0.625 * frame.rem, 0],
      corners: ["16px", "16px", "0px", "0px"],
      bottomBorder: "0px",
      endRoom: 2 * frame.rem,
    });
  } else {
    expect(frame).toMatchObject({ width: 72 * frame.rem, height: frame.viewportHeight - 2 * frame.rem });
  }
});

async function clickComposerPreview(previewTrigger) {
  const box = await previewTrigger.boundingBox();
  if (!box) {
    throw new Error("Composer preview trigger has no layout box");
  }
  await previewTrigger.click({
    position: {
      x: Math.min(12, box.width / 4),
      y: box.height / 2,
    },
  });
}

async function pastePortraitImage(locator, name) {
  const image = await locator.page().evaluateHandle(async (fileName) => {
    const canvas = document.createElement("canvas");
    canvas.width = 120;
    canvas.height = 1200;
    const context = canvas.getContext("2d");
    context.fillStyle = "#e33";
    context.fillRect(0, 0, 120, 400);
    context.fillStyle = "#3a3";
    context.fillRect(0, 400, 120, 400);
    context.fillStyle = "#36c";
    context.fillRect(0, 800, 120, 400);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    return new File([blob], fileName, { type: "image/png" });
  }, name);

  await locator.evaluate((textarea, file) => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(file);
    textarea.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData,
      }),
    );
  }, image);
}

async function expectPreviewContained(dialogHost, { portrait = false } = {}) {
  await dialogHost
    .locator("[data-task-image-preview-image]")
    .evaluate((image) => image.decode());
  const metrics = await dialogHost.evaluate((element) => {
    const shown = element.shadowRoot;
    const image = shown.querySelector("[data-task-image-preview-image]");
    const dialogRect = shown
      .querySelector("caffold-content-dialog")
      .shadowRoot.querySelector("dialog")
      .getBoundingClientRect();
    const imageRect = image.getBoundingClientRect();
    const body = shown.querySelector(".task-image-preview-body");
    const bodyRect = body.getBoundingClientRect();
    const viewportRect = shown
      .querySelector(".task-image-preview-viewport")
      .getBoundingClientRect();
    return {
      body: {
        height: bodyRect.height,
        width: bodyRect.width,
      },
      viewport: {
        height: viewportRect.height,
        width: viewportRect.width,
      },
      dialogContained:
        dialogRect.left >= 0 &&
        dialogRect.top >= 0 &&
        dialogRect.right <= window.innerWidth &&
        dialogRect.bottom <= window.innerHeight,
      imageContained:
        imageRect.left >= bodyRect.left &&
        imageRect.top >= bodyRect.top &&
        imageRect.right <= bodyRect.right &&
        imageRect.bottom <= bodyRect.bottom,
      fillsContainBox:
        Math.abs(imageRect.width - viewportRect.width) <= 1 &&
        Math.abs(imageRect.height - viewportRect.height) <= 1,
      image: {
        bottom: imageRect.bottom,
        height: imageRect.height,
        right: imageRect.right,
        width: imageRect.width,
      },
      objectFit: getComputedStyle(image).objectFit,
      portrait: image.naturalHeight > image.naturalWidth * 5,
    };
  });
  expect(metrics, JSON.stringify(metrics)).toMatchObject({
    dialogContained: true,
    imageContained: true,
    fillsContainBox: true,
    objectFit: "contain",
    portrait,
  });
}

async function emitTaskSync(page, scenario, revision) {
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
        reason: "image-preview-stability",
        detail,
      });
    },
    {
      taskId: scenario.taskId,
      revision,
      detail: scenario.detailResponse({ revision }),
    },
  );
}
