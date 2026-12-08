import { expect, test } from "@playwright/test";
import {
  copyFileSync,
  mkdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { repositoryPath } from "../../repository-paths.mjs";
import {
  actionHintDialog,
  activateActionHintIntoPopover,
  popoverActionHintDialog,
} from "../support/action-hints.js";
import { dialogFrame, waitForDialogMotion } from "../support/dialog-frame.js";
import { focusLook, pointerHovers } from "../support/focus-look.js";
import {
  installTaskApiFixture,
  taskDetailFixture,
} from "../support/task-api-fixture.js";
import {
  activeTaskProjection,
  captureReviewScreenshot,
  openTaskWithBootstrap,
} from "../support/task-fixtures.js";

const fixtureHome = fileURLToPath(new URL("../fixtures/home/", import.meta.url));

test.afterEach(async ({}, testInfo) => {
  rmSync(workspacePath(testInfo), { recursive: true, force: true });
});

test("floats ignored current documents above the stable composer and updates the open checklist", { tag: "@all-viewports" }, async ({
  context,
  page,
}, testInfo) => {
  await context.route("https://example.com/current-plan", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Current plan reference</title>",
    }),
  );
  const workspace = prepareWorkspace(testInfo);
  await installTaskApiFixture(page);
  const detail = detailFor("thread-1", workspace.logicalPath);
  await installTaskDetails(page, [detail]);

  await page.goto(`/tasks/thread-1?cwd=${encodeURIComponent(workspace.logicalPath)}`);
  const absentResponse = currentPlanResponse(page, workspace.logicalPath);
  await openTaskWithBootstrap(page.locator("caffold-tasks-page"), detail);
  expect((await (await absentResponse).json()).status).toBe("absent");

  const currentPlan = page.locator("caffold-task-current-plan");
  const strip = currentPlan.locator(".task-current-plan-strip");
  await expect(strip).toBeHidden();
  await expect
    .poll(() =>
      currentPlan.evaluate((element) => element.getBoundingClientRect().height),
    )
    .toBe(0);

  const composer = page.locator(
    'caffold-task-detail:not([hidden]) caffold-task-composer:not([hidden])',
  );
  const prompt = composer.getByRole("textbox", { name: "Follow-up prompt" });
  await expect(prompt).toBeVisible();
  await prompt.fill("Keep this draft while plan files change.");
  await prompt.focus();
  await composer.evaluate((element) => {
    element.stableCurrentPlanProbe = true;
  });
  const conversationScroll = page.locator(
    "caffold-task-detail:not([hidden]) .task-conversation-scroll",
  );
  const layoutWithoutPlan = await composer.evaluate((element, scroller) => {
    const composer = element.getBoundingClientRect();
    return {
      composerTop: composer.top,
      composerBottom: composer.bottom,
      conversationPaddingBottom: Number.parseFloat(
        getComputedStyle(scroller).paddingBottom,
      ),
    };
  }, await conversationScroll.elementHandle());

  const planTitle =
    "Coordinate current plan documents without exposing native agent Plan mode";
  const planMarkdown = `# ${planTitle}\n\nThe agent keeps this document in Markdown.\n\n[Plan reference](https://example.com/current-plan)\n`;
  writeCurrentDocuments(workspace.absolutePath, {
    plan: planMarkdown,
    checklist: checklistMarkdown(64, 2),
  });
  const readyResponse = currentPlanResponse(page, workspace.logicalPath);
  await emitWatchChange(page, workspace.logicalPath, {
    paths: [`${workspace.logicalPath}/.caffold/plans/current`],
  });
  expect((await (await readyResponse).json()).status).toBe("ready");

  await expect(strip).toBeVisible();
  await expect(currentPlan.locator("[data-current-plan-title]")).toHaveText(
    planTitle,
  );
  await expect(currentPlan.locator("[data-current-plan-progress]")).toHaveText(
    "2 / 64",
  );
  const planButton = currentPlan.getByRole("button", { name: /^Open plan:/ });
  const checklistButton = currentPlan.getByRole("button", {
    name: /^Open checklist:/,
  });
  await expect(planButton).toHaveAttribute("aria-label", `Open plan: ${planTitle}`);
  await expect(checklistButton).toHaveAttribute(
    "aria-label",
    "Open checklist: 2 of 64 complete",
  );
  await expect(
    planButton.locator(".task-current-plan-segment-icon-svg"),
  ).toBeVisible();
  await expect(strip.getByText("Current plan", { exact: true })).toHaveCount(0);
  await expect(prompt).toHaveValue("Keep this draft while plan files change.");
  await expect(prompt).toBeFocused();
  expect(
    await composer.evaluate((element) => element.stableCurrentPlanProbe),
  ).toBe(true);

  const compactLayout = await currentPlan.evaluate((element, [composer, conversationScroll]) => {
    const strip = element.shadowRoot.querySelector(".task-current-plan-strip");
    const plan = element.shadowRoot.querySelector('[data-current-plan-action="plan"]');
    const checklist = element.shadowRoot.querySelector(
      '[data-current-plan-action="checklist"]',
    );
    const icon = element.shadowRoot.querySelector("[data-current-plan-document-icon]");
    const title = element.shadowRoot.querySelector("[data-current-plan-title]");
    const progress = element.shadowRoot.querySelector("[data-current-plan-progress]");
    const composerPanel = composer.shadowRoot.querySelector(".task-composer-panel");
    const composerDock = element.closest("caffold-task-follow-up-composer-dock");
    const stripBox = strip.getBoundingClientRect();
    const planBox = plan.getBoundingClientRect();
    const checklistBox = checklist.getBoundingClientRect();
    const iconBox = icon.getBoundingClientRect();
    const titleBox = title.getBoundingClientRect();
    const progressBox = progress.getBoundingClientRect();
    const composerBox = composer.getBoundingClientRect();
    const composerDockBox = composerDock.getBoundingClientRect();
    const stripStyle = getComputedStyle(strip);
    return {
      stripHeight: stripBox.height,
      planHeight: planBox.height,
      checklistHeight: checklistBox.height,
      stripWidth: stripBox.width,
      composerWidth: composerBox.width,
      composerTop: composerBox.top,
      composerBottom: composerBox.bottom,
      composerDockHeight: composerDockBox.height,
      composerHeight: composerBox.height,
      planComposerGap: composerBox.top - stripBox.bottom,
      currentPlanPosition: getComputedStyle(element).position,
      conversationPaddingBottom: Number.parseFloat(
        getComputedStyle(conversationScroll).paddingBottom,
      ),
      stripBorderRadius: stripStyle.borderRadius,
      composerBorderRadius: getComputedStyle(composerPanel).borderRadius,
      stripBoxShadow: stripStyle.boxShadow,
      planLeadingSpace: iconBox.left - planBox.left,
      planTrailingSpace: planBox.right - titleBox.right,
      checklistLeadingSpace: progressBox.left - checklistBox.left,
      checklistTrailingSpace: checklistBox.right - progressBox.right,
    };
  }, [await composer.elementHandle(), await conversationScroll.elementHandle()]);
  expect(
    Math.abs(compactLayout.stripHeight - compactLayout.planHeight),
  ).toBeLessThanOrEqual(2.1);
  expect(
    Math.abs(compactLayout.stripHeight - compactLayout.checklistHeight),
  ).toBeLessThanOrEqual(2.1);
  expect(compactLayout.planLeadingSpace).toBeGreaterThanOrEqual(8);
  expect(compactLayout.planTrailingSpace).toBeGreaterThanOrEqual(8);
  expect(compactLayout.checklistLeadingSpace).toBeGreaterThanOrEqual(8);
  expect(compactLayout.checklistTrailingSpace).toBeGreaterThanOrEqual(8);
  expect(compactLayout.currentPlanPosition).toBe("absolute");
  expect(compactLayout.planComposerGap).toBeGreaterThanOrEqual(0);
  expect(compactLayout.planComposerGap).toBeLessThanOrEqual(12);
  expect(compactLayout.conversationPaddingBottom).toBeGreaterThan(
    compactLayout.stripHeight,
  );
  expect(compactLayout.conversationPaddingBottom).toBeCloseTo(
    layoutWithoutPlan.conversationPaddingBottom,
    1,
  );
  expect(compactLayout.composerDockHeight).toBeCloseTo(
    compactLayout.composerHeight,
    1,
  );
  expect(compactLayout.composerTop).toBeCloseTo(
    layoutWithoutPlan.composerTop,
    1,
  );
  expect(compactLayout.composerBottom).toBeCloseTo(
    layoutWithoutPlan.composerBottom,
    1,
  );
  if (testInfo.project.name === "phone") {
    // A phone's Composer is a bar along the bottom edge; the strip stays a card.
    expect(compactLayout.composerBorderRadius).toBe("0px");
    expect(compactLayout.stripBorderRadius).toBe("14px");
  } else {
    expect(compactLayout.stripBorderRadius).toBe(
      compactLayout.composerBorderRadius,
    );
  }
  expect(compactLayout.stripBoxShadow).not.toBe("none");
  if (testInfo.project.name === "desktop") {
    expect(compactLayout.stripWidth).toBeLessThan(compactLayout.composerWidth);
  }
  await captureReviewScreenshot(page, testInfo, "tasks-current-plan-floating");

  const title = currentPlan.locator("[data-current-plan-title]");
  await title.evaluate((element) => {
    element.equivalentProjectionProbe = true;
  });
  const equivalentResponse = currentPlanResponse(page, workspace.logicalPath);
  await emitWatchChange(
    page,
    `${workspace.logicalPath}/.caffold/plans/current`,
    { paths: [`${workspace.logicalPath}/.caffold/plans/current/PLAN.md`] },
  );
  await equivalentResponse;
  expect(
    await title.evaluate((element) => element.equivalentProjectionProbe),
  ).toBe(true);

  const planFileResponse = fileResponse(
    page,
    `${workspace.logicalPath}/.caffold/plans/current/PLAN.md`,
  );
  await planButton.click();
  await planFileResponse;
  const documentDialog = currentPlan.locator("caffold-current-plan-document-dialog");
  const dialog = documentDialog.locator("caffold-task-content-dialog > dialog");
  await expect(dialog).toHaveAttribute("open", "");
  await waitForDialogMotion(dialog);
  const dialogPath = dialog.locator("header p");
  await expect(dialogPath).toHaveText(".caffold/plans/current/PLAN.md");
  await expect(dialogPath).toHaveAttribute(
    "title",
    `${workspace.logicalPath}/.caffold/plans/current/PLAN.md`,
  );
  const closeButton = dialog.getByRole("button", {
    name: "Close document",
    exact: true,
  });
  await expect(
    closeButton.locator(".content-dialog-close-icon"),
  ).toBeVisible();
  await expect
    .poll(() =>
      closeButton.evaluate((button) => {
        const { width, height } = button.getBoundingClientRect();
        return Math.abs(width - height);
      }),
    )
    .toBeLessThan(1);
  await expect(documentDialog.locator(".markdown-preview-body h1")).toHaveText(planTitle);
  const planReference = documentDialog.getByRole("link", {
    name: "Plan reference",
    exact: true,
  });
  await expect(planReference).toHaveAttribute("target", "_blank");
  await page.keyboard.press("f");
  const documentHint = actionHintDialog(page);
  await expect(
    documentHint.getByRole("button", { name: / — Close document$/ }),
  ).toBeVisible();
  const planReferenceHint = documentHint.getByRole("button", {
    name: / — Open Plan reference in a new tab$/,
  });
  await expect(planReferenceHint).toBeVisible();
  await captureReviewScreenshot(
    page,
    testInfo,
    "tasks-current-plan-link-hints",
  );
  const planReferenceCode = await planReferenceHint.getAttribute(
    "data-action-hint-code",
  );
  expect(planReferenceCode).toBeTruthy();
  const popupPromise = page.waitForEvent("popup");
  await page.keyboard.type(planReferenceCode.toLowerCase());
  const popup = await popupPromise;
  await expect(popup).toHaveURL("https://example.com/current-plan");
  await popup.close();
  await expect(documentHint).toBeHidden();
  await expect(dialog).toHaveAttribute("open", "");
  await page.keyboard.press("Escape");
  await expect(dialog).not.toHaveAttribute("open", "");
  await expect(planButton).toBeFocused();

  const backdropFileResponse = fileResponse(
    page,
    `${workspace.logicalPath}/.caffold/plans/current/PLAN.md`,
  );
  await planButton.click();
  await backdropFileResponse;
  await expect(dialog).toHaveAttribute("open", "");
  await page.mouse.click(1, 1);
  await expect(dialog).not.toHaveAttribute("open", "");
  await expect(planButton).toBeFocused();

  const checklistPath = `${workspace.logicalPath}/.caffold/plans/current/CHECKLIST.md`;
  const checklistFileResponse = fileResponse(page, checklistPath);
  await checklistButton.click();
  await checklistFileResponse;
  await waitForDialogMotion(dialog);
  const preview = documentDialog.locator("caffold-markdown-preview");
  await expect(preview).toHaveAttribute("data-render-state", "markdown");
  await expect(preview.locator('input[type="checkbox"]')).toHaveCount(64);
  await expect
    .poll(() =>
      preview
        .locator('input[type="checkbox"]')
        .evaluateAll((checkboxes) => checkboxes.every((checkbox) => checkbox.disabled)),
    )
    .toBe(true);
  const previewScroll = await preview.evaluate((element) => {
    element.stableCurrentPlanPreviewProbe = true;
    element.scrollTop = Math.min(180, element.scrollHeight - element.clientHeight);
    return element.scrollTop;
  });
  expect(previewScroll).toBeGreaterThan(0);

  writeCurrentDocuments(workspace.absolutePath, {
    plan: planMarkdown,
    checklist: checklistMarkdown(64, 3, "Live checkpoint"),
  });
  const refreshedProjection = currentPlanResponse(page, workspace.logicalPath);
  const refreshedChecklist = fileResponse(page, checklistPath);
  await emitWatchChange(
    page,
    `${workspace.logicalPath}/.caffold/plans/current`,
    { paths: [checklistPath] },
  );
  await Promise.all([refreshedProjection, refreshedChecklist]);
  await expect(currentPlan.locator("[data-current-plan-progress]")).toHaveText(
    "3 / 64",
  );
  await expect(preview.getByText("Live checkpoint", { exact: true })).toBeVisible();
  expect(
    await preview.evaluate(
      (element) => element.stableCurrentPlanPreviewProbe === true,
    ),
  ).toBe(true);
  expect(await preview.evaluate((element) => element.scrollTop)).toBe(
    previewScroll,
  );

  const layout = await currentPlan.evaluate((element, dialogElement) => {
    const strip = element.shadowRoot.querySelector(".task-current-plan-strip");
    const title = element.shadowRoot.querySelector("[data-current-plan-title]");
    const box = strip.getBoundingClientRect();
    const dialog = dialogElement.getBoundingClientRect();
    return {
      stripLeft: box.left,
      stripRight: box.right,
      titleClipped: title.scrollWidth > title.clientWidth,
      viewportWidth: window.innerWidth,
      horizontalOverflow:
        document.documentElement.scrollWidth > document.documentElement.clientWidth,
      dialogLeft: dialog.left,
      dialogRight: dialog.right,
    };
  }, await dialog.elementHandle());
  expect(layout.stripLeft).toBeGreaterThanOrEqual(0);
  expect(layout.stripRight).toBeLessThanOrEqual(layout.viewportWidth + 1);
  expect(layout.horizontalOverflow).toBe(false);
  expect(layout.dialogLeft).toBeGreaterThanOrEqual(0);
  expect(layout.dialogRight).toBeLessThanOrEqual(layout.viewportWidth + 1);
  if (testInfo.project.name === "phone") {
    expect(layout.titleClipped).toBe(true);
  }
  await captureReviewScreenshot(page, testInfo, "tasks-current-plan-checklist");

  unlinkSync(join(workspace.absolutePath, ".caffold/plans/current/CHECKLIST.md"));
  const unreadableProjection = currentPlanResponse(page, workspace.logicalPath);
  const unreadableChecklist = fileResponse(page, checklistPath);
  await emitWatchChange(
    page,
    `${workspace.logicalPath}/.caffold/plans/current`,
    { paths: [checklistPath] },
  );
  expect((await (await unreadableProjection).json()).status).toBe("problem");
  expect((await unreadableChecklist).status()).toBe(404);
  await expect(documentDialog.locator("[data-current-plan-dialog-error]")).toBeVisible();
  // Beside the long missing path, Retry keeps its label on one line.
  const documentRetry = documentDialog.locator('[data-current-plan-dialog-action="retry"]');
  expect((await documentRetry.boundingBox()).height).toBeCloseTo(
    await documentRetry.evaluate((button) => Number.parseFloat(getComputedStyle(button).minHeight)),
    0,
  );
  await page.keyboard.press("f");
  const errorHint = actionHintDialog(page);
  await expect(
    errorHint.getByRole("button", { name: / — Close document$/ }),
  ).toBeVisible();
  const retryHint = errorHint.getByRole("button", {
    name: / — Retry$/,
  });
  await expect(retryHint).toBeVisible();
  const retryCode = await retryHint.getAttribute("data-action-hint-code");
  expect(retryCode).toBeTruthy();
  const retriedChecklist = fileResponse(page, checklistPath);
  await page.keyboard.type(retryCode.toLowerCase());
  expect((await retriedChecklist).status()).toBe(404);
  await expect(errorHint).toBeHidden();
  await expect(dialog).toHaveAttribute("open", "");
  await expect(documentDialog.locator("[data-current-plan-dialog-error]")).toBeVisible();

  writeFileSync(
    join(workspace.absolutePath, ".caffold/plans/current/CHECKLIST.md"),
    checklistMarkdown(64, 3, "Recovered checkpoint"),
  );
  const restoredProjection = currentPlanResponse(page, workspace.logicalPath);
  const restoredChecklist = fileResponse(page, checklistPath);
  await emitWatchChange(
    page,
    `${workspace.logicalPath}/.caffold/plans/current`,
    { paths: [checklistPath] },
  );
  expect((await (await restoredProjection).json()).status).toBe("ready");
  await restoredChecklist;
  await expect(documentDialog.locator("[data-current-plan-dialog-error]")).toBeHidden();
  await expect(
    preview.getByText("Recovered checkpoint", { exact: true }),
  ).toBeVisible();

  await dialog.getByRole("button", {
    name: "Close document",
    exact: true,
  }).click();
  await expect(checklistButton).toBeFocused();

  writeFileSync(
    join(workspace.absolutePath, ".caffold/plans/current/CHECKLIST.md"),
    "# Empty checklist\n\nNo task-list items yet.\n",
  );
  const emptyProjection = currentPlanResponse(page, workspace.logicalPath);
  await emitWatchChange(
    page,
    `${workspace.logicalPath}/.caffold/plans/current`,
    { overflow: true, paths: [] },
  );
  expect((await (await emptyProjection).json()).status).toBe("ready");
  await expect(currentPlan.locator("[data-current-plan-progress]")).toHaveText(
    "No checklist items",
  );
  await expect(strip).toHaveAttribute("data-complete", "false");

  writeFileSync(
    join(workspace.absolutePath, ".caffold/plans/current/CHECKLIST.md"),
    checklistMarkdown(3, 3),
  );
  const completeProjection = currentPlanResponse(page, workspace.logicalPath);
  await emitWatchChange(
    page,
    `${workspace.logicalPath}/.caffold/plans/current`,
    { paths: [`${workspace.logicalPath}/.caffold/plans/current`] },
  );
  expect((await (await completeProjection).json()).status).toBe("ready");
  await expect(currentPlan.locator("[data-current-plan-progress]")).toHaveText(
    "3 / 3",
  );
  await expect(strip).toHaveAttribute("data-complete", "true");
  await expect(strip).toBeVisible();

  unlinkSync(join(workspace.absolutePath, ".caffold/plans/current/PLAN.md"));
  unlinkSync(join(workspace.absolutePath, ".caffold/plans/current/CHECKLIST.md"));
  const removedProjection = currentPlanResponse(page, workspace.logicalPath);
  await emitWatchChange(
    page,
    `${workspace.logicalPath}/.caffold/plans/current`,
    { paths: [`${workspace.logicalPath}/.caffold/plans/current`] },
  );
  expect((await (await removedProjection).json()).status).toBe("absent");
  await expect(strip).toBeHidden();
  await expect
    .poll(() =>
      currentPlan.evaluate((element) => element.getBoundingClientRect().height),
    )
    .toBe(0);
  await expect(prompt).toHaveValue("Keep this draft while plan files change.");
  expect(
    await composer.evaluate((element) => element.stableCurrentPlanProbe),
  ).toBe(true);
});

test("shows a partial active-turn plan on one strip line with its detail in the status popover", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const workspace = prepareWorkspace(testInfo);
  const currentDirectory = join(
    workspace.absolutePath,
    ".caffold/plans/current",
  );
  const checklistPath = `${workspace.logicalPath}/.caffold/plans/current/CHECKLIST.md`;
  mkdirSync(currentDirectory, { recursive: true });
  writeFileSync(join(currentDirectory, "PLAN.md"), "# Active turn plan\n");
  await installTaskApiFixture(page);
  const detail = detailFor("thread-1", workspace.logicalPath, { running: true });
  await installTaskDetails(page, [detail]);

  await page.goto(`/tasks/thread-1?cwd=${encodeURIComponent(workspace.logicalPath)}`);
  const problemResponse = currentPlanResponse(page, workspace.logicalPath);
  await openTaskWithBootstrap(page.locator("caffold-tasks-page"), detail);
  expect((await (await problemResponse).json()).status).toBe("problem");

  const currentPlan = page.locator("caffold-task-current-plan");
  const strip = currentPlan.locator(".task-current-plan-strip");
  const status = currentPlan.locator('[data-current-plan-action="status"]');
  await expect(strip).toHaveAttribute("data-presentation", "problem");
  await expect(status).toHaveText("CHECKLIST.md missing");
  await expect(status).toHaveAttribute(
    "aria-label",
    "Plan status: CHECKLIST.md missing",
  );
  await expect(
    currentPlan.getByRole("button", { name: /^Open (plan|checklist):/ }),
  ).toHaveCount(0);
  const problemLayout = await strip.evaluate((element) => {
    const status = element.querySelector('[data-current-plan-action="status"]');
    const label = status.querySelector("[data-current-plan-status-label]");
    const stripBox = element.getBoundingClientRect();
    return {
      stripHeight: stripBox.height,
      statusHeight: status.getBoundingClientRect().height,
      stripRight: stripBox.right,
      labelClipped: label.scrollWidth > label.clientWidth,
      viewportWidth: window.innerWidth,
    };
  });
  expect(
    Math.abs(problemLayout.stripHeight - problemLayout.statusHeight),
  ).toBeLessThanOrEqual(2.1);
  expect(problemLayout.labelClipped).toBe(false);
  expect(problemLayout.stripRight).toBeLessThanOrEqual(
    problemLayout.viewportWidth + 1,
  );

  await status.click();
  const popover = currentPlan.locator(".task-current-plan-popover");
  await expect(popover).toBeVisible();
  await expect(popover.locator("dt")).toHaveText(["CHECKLIST.md missing"]);
  await expect(popover.locator("dd")).toHaveText([
    `path was not found: ${checklistPath}`,
  ]);
  await expect(popover.getByRole("button", { name: "Refresh" })).toHaveCount(0);
  const popoverLayout = await currentPlan.evaluate((element) => {
    const strip = element.shadowRoot
      .querySelector(".task-current-plan-strip")
      .getBoundingClientRect();
    const popover = element.shadowRoot
      .querySelector(".task-current-plan-popover")
      .getBoundingClientRect();
    return {
      stripLeft: strip.left,
      stripTop: strip.top,
      popoverLeft: popover.left,
      popoverRight: popover.right,
      popoverTop: popover.top,
      popoverBottom: popover.bottom,
      popoverMarginRight: Number.parseFloat(
        getComputedStyle(element.shadowRoot.querySelector(".task-current-plan-popover"))
          .marginRight,
      ),
      viewportWidth: window.innerWidth,
    };
  });
  expect(popoverLayout.popoverBottom).toBeLessThanOrEqual(popoverLayout.stripTop);
  expect(popoverLayout.popoverTop).toBeGreaterThanOrEqual(0);
  expect(popoverLayout.popoverLeft).toBeGreaterThanOrEqual(0);
  expect(popoverLayout.popoverRight).toBeLessThanOrEqual(
    popoverLayout.viewportWidth - popoverLayout.popoverMarginRight + 1,
  );
  const popoverWidth = popoverLayout.popoverRight - popoverLayout.popoverLeft;
  if (
    testInfo.project.name !== "phone" &&
    popoverLayout.stripLeft + popoverWidth + popoverLayout.popoverMarginRight <=
      popoverLayout.viewportWidth
  ) {
    expect(
      Math.abs(popoverLayout.popoverLeft - popoverLayout.stripLeft),
    ).toBeLessThanOrEqual(1);
  }
  await captureReviewScreenshot(page, testInfo, "tasks-current-plan-problem-status");
  await page.keyboard.press("Escape");
  await expect(popover).toBeHidden();
  await expect(status).toBeFocused();

  writeFileSync(join(currentDirectory, "CHECKLIST.md"), "- [ ] Observe active work\n");
  const readyResponse = currentPlanResponse(page, workspace.logicalPath);
  await emitWatchChange(
    page,
    `${workspace.logicalPath}/.caffold/plans/current`,
    { paths: [checklistPath] },
  );
  expect((await (await readyResponse).json()).status).toBe("ready");
  await expect(strip).toHaveAttribute("data-presentation", "ready");
  await expect(currentPlan.locator("[data-current-plan-title]")).toHaveText(
    "Active turn plan",
  );
  await expect(currentPlan.locator("[data-current-plan-progress]")).toHaveText(
    "0 / 1",
  );
  await expect(status).toBeHidden();
});

test("keeps paused plan updates visible after Refresh until the Watch recovers", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const workspace = prepareWorkspace(testInfo);
  const watchPath = `${workspace.logicalPath}/.caffold/plans/current`;
  writeCurrentDocuments(workspace.absolutePath, {
    plan: "# Paused plan\n",
    checklist: "- [x] Read the plan\n- [ ] Watch the plan\n",
  });
  await installTaskApiFixture(page);
  const detail = detailFor("thread-1", workspace.logicalPath);
  await installTaskDetails(page, [detail]);

  await page.goto(`/tasks/thread-1?cwd=${encodeURIComponent(workspace.logicalPath)}`);
  const readyResponse = currentPlanResponse(page, workspace.logicalPath);
  await openTaskWithBootstrap(page.locator("caffold-tasks-page"), detail);
  expect((await (await readyResponse).json()).status).toBe("ready");

  const currentPlan = page.locator("caffold-task-current-plan");
  const strip = currentPlan.locator(".task-current-plan-strip");
  const status = currentPlan.locator('[data-current-plan-action="status"]');
  await expect(currentPlan.locator("[data-current-plan-progress]")).toHaveText(
    "1 / 2",
  );
  await expect(status).toBeHidden();

  await emitWatchError(page, watchPath);
  await expect(status).toBeVisible();
  await expect(status).toHaveAttribute(
    "aria-label",
    "Plan status: Plan updates paused",
  );
  await expect(status.locator("[data-current-plan-status-label]")).toBeHidden();
  const pausedLayout = await strip.evaluate((element) => ({
    stripHeight: element.getBoundingClientRect().height,
    statusHeight: element
      .querySelector('[data-current-plan-action="status"]')
      .getBoundingClientRect().height,
  }));
  expect(
    Math.abs(pausedLayout.stripHeight - pausedLayout.statusHeight),
  ).toBeLessThanOrEqual(2.1);

  await activateActionHintIntoPopover(page, "Plan status: Plan updates paused");
  const popover = currentPlan.locator(".task-current-plan-popover");
  await expect(popover).toBeVisible();
  await expect(popover.locator("dt")).toHaveText(["Plan updates paused"]);
  await expect(popover.locator("dd")).toHaveText(["Fixture Watch interruption."]);
  await captureReviewScreenshot(page, testInfo, "tasks-current-plan-updates-paused");

  const popoverHint = popoverActionHintDialog(page);
  const refreshBadge = popoverHint.getByLabel(/ — Refresh$/);
  await expect(refreshBadge).toBeVisible();
  const refreshCode = await refreshBadge.getAttribute("data-action-hint-code");
  expect(refreshCode).toMatch(/^[A-Z]+$/);
  const refreshedResponse = currentPlanResponse(page, workspace.logicalPath);
  await page.keyboard.type(refreshCode.toLowerCase());
  await expect(popoverHint).toBeHidden();
  expect((await (await refreshedResponse).json()).status).toBe("ready");
  await expect(
    popover.locator('[data-current-plan-action="refresh"]'),
  ).toHaveText("Refresh");
  await expect(popover).toBeVisible();
  await expect(status).toBeVisible();
  await expect(popover.locator("dt")).toHaveText(["Plan updates paused"]);

  const recoveredResponse = currentPlanResponse(page, workspace.logicalPath);
  await emitWatchReady(page, watchPath);
  expect((await (await recoveredResponse).json()).status).toBe("ready");
  await expect(status).toBeHidden();
  await expect(popover).toBeHidden();
  await expect(
    currentPlan.getByRole("button", { name: /^Open plan:/ }),
  ).toBeFocused();
});

test("clears a failed plan read after Refresh succeeds", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const workspace = prepareWorkspace(testInfo);
  const checklistPath = `${workspace.logicalPath}/.caffold/plans/current/CHECKLIST.md`;
  writeCurrentDocuments(workspace.absolutePath, {
    plan: "# Read failure plan\n",
    checklist: "- [ ] Refresh after a failed read\n",
  });
  await installTaskApiFixture(page);
  const detail = detailFor("thread-1", workspace.logicalPath);
  await installTaskDetails(page, [detail]);
  let failReads = false;
  await page.route(/\/api\/current-plan(?:\?|$)/, (route) =>
    failReads
      ? route.fulfill({
          status: 500,
          json: {
            error: { code: "io_error", message: "Fixture plan read failure." },
          },
        })
      : route.continue()
  );

  await page.goto(`/tasks/thread-1?cwd=${encodeURIComponent(workspace.logicalPath)}`);
  const readyResponse = currentPlanResponse(page, workspace.logicalPath);
  await openTaskWithBootstrap(page.locator("caffold-tasks-page"), detail);
  expect((await (await readyResponse).json()).status).toBe("ready");

  const currentPlan = page.locator("caffold-task-current-plan");
  const status = currentPlan.locator('[data-current-plan-action="status"]');
  failReads = true;
  const failedResponse = currentPlanResponse(page, workspace.logicalPath);
  await emitWatchChange(
    page,
    `${workspace.logicalPath}/.caffold/plans/current`,
    { paths: [checklistPath] },
  );
  expect((await failedResponse).status()).toBe(500);
  await expect(status).toHaveAttribute(
    "aria-label",
    "Plan status: Couldn't load plan",
  );
  await expect(currentPlan.locator("[data-current-plan-title]")).toHaveText(
    "Read failure plan",
  );

  await status.click();
  const popover = currentPlan.locator(".task-current-plan-popover");
  await expect(popover.locator("dt")).toHaveText(["Couldn't load plan"]);
  await expect(popover.locator("dd")).toHaveText(["Fixture plan read failure."]);

  failReads = false;
  const refreshedResponse = currentPlanResponse(page, workspace.logicalPath);
  await popover.getByRole("button", { name: "Refresh" }).click();
  expect((await (await refreshedResponse).json()).status).toBe("ready");
  await expect(status).toBeHidden();
  await expect(popover).toBeHidden();
  await expect(
    currentPlan.getByRole("button", { name: /^Open plan:/ }),
  ).toBeFocused();
});

test("shows keyboard focus on a strip segment the way it shows hover", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  const workspace = prepareWorkspace(testInfo);
  writeCurrentDocuments(workspace.absolutePath, {
    plan: "# Focus fixture\n",
    checklist: checklistMarkdown(4, 1),
  });
  await installTaskApiFixture(page);
  const detail = detailFor("thread-1", workspace.logicalPath);
  await installTaskDetails(page, [detail]);
  await page.goto(`/tasks/thread-1?cwd=${encodeURIComponent(workspace.logicalPath)}`);
  const projection = currentPlanResponse(page, workspace.logicalPath);
  await openTaskWithBootstrap(page.locator("caffold-tasks-page"), detail);
  expect((await (await projection).json()).status).toBe("ready");

  const currentPlan = page.locator("caffold-task-current-plan");
  for (const name of [/^Open plan:/, /^Open checklist:/]) {
    const segment = currentPlan.getByRole("button", { name });
    await page.mouse.move(0, 0);
    await segment.evaluate((element) => element.blur());
    const resting = await focusLook(segment);
    await segment.hover();
    const hovered = await focusLook(segment);
    await page.mouse.move(0, 0);
    await page.keyboard.press("Shift");
    await segment.evaluate((element) => element.focus());
    expect(await segment.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
    const focused = await focusLook(segment);
    expect(focused).not.toEqual(resting);
    expect(hovered).toEqual(await pointerHovers(page) ? focused : resting);
  }
});

test("keeps the plan control above the notice over the Composer", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const workspace = prepareWorkspace(testInfo);
  writeCurrentDocuments(workspace.absolutePath, {
    plan: "# Notice fixture\n",
    checklist: checklistMarkdown(4, 1),
  });
  await installTaskApiFixture(page);
  const detail = detailFor("thread-1", workspace.logicalPath);
  await installTaskDetails(page, [detail]);
  let observeArchive;
  const archiveObserved = new Promise((resolve) => {
    observeArchive = resolve;
  });
  let refuseArchive;
  const archiveGate = new Promise((resolve) => {
    refuseArchive = resolve;
  });
  await page.route("**/api/tasks/thread-1/archive", async (route) => {
    observeArchive();
    await archiveGate;
    await route.fulfill({
      status: 409,
      json: {
        error: {
          code: "managed_worktree_dirty",
          message: "managed worktree has uncommitted changes: /tmp/worktree",
          allowedActions: ["forceArchive"],
          worktreeId: "worktree-archiving",
        },
      },
    });
  });
  await page.goto(`/tasks/thread-1?cwd=${encodeURIComponent(workspace.logicalPath)}`);
  const projection = currentPlanResponse(page, workspace.logicalPath);
  await openTaskWithBootstrap(page.locator("caffold-tasks-page"), detail);
  expect((await (await projection).json()).status).toBe("ready");
  const strip = page.locator("caffold-task-current-plan .task-current-plan-strip");
  await expect(strip).toBeVisible();

  await page
    .locator("caffold-task-detail-summary")
    .getByRole("button", { name: /Task details/ })
    .click();
  await page
    .locator('.task-detail-popover [data-task-info-action="archive"]')
    .click();
  await archiveObserved;
  const notice = page
    .getByRole("status")
    .filter({ hasText: "Unavailable while the Task is archiving." });
  await expect(notice).toBeVisible();
  // The plan control rides up with the notice, which sits above the
  // Composer's panel.
  const panel = page.locator(
    "caffold-task-detail:not([hidden]) caffold-task-composer:not([hidden]) .task-composer-panel",
  );
  const [stripBox, noticeBox, panelBox] = await Promise.all([
    strip.boundingBox(),
    notice.boundingBox(),
    panel.boundingBox(),
  ]);
  expect(stripBox.y + stripBox.height).toBeLessThanOrEqual(noticeBox.y + 0.5);
  expect(noticeBox.y + noticeBox.height).toBeLessThanOrEqual(panelBox.y + 0.5);

  refuseArchive();
  await expect(notice).toHaveCount(0);
});

test("keeps a Task without a plan free of the strip while its updates pause", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const workspace = prepareWorkspace(testInfo);
  await installTaskApiFixture(page);
  const detail = detailFor("thread-1", workspace.logicalPath);
  await installTaskDetails(page, [detail]);

  await page.goto(`/tasks/thread-1?cwd=${encodeURIComponent(workspace.logicalPath)}`);
  const absentResponse = currentPlanResponse(page, workspace.logicalPath);
  await openTaskWithBootstrap(page.locator("caffold-tasks-page"), detail);
  expect((await (await absentResponse).json()).status).toBe("absent");

  const currentPlan = page.locator("caffold-task-current-plan");
  const strip = currentPlan.locator(".task-current-plan-strip");
  await expect(strip).toBeHidden();
  await emitWatchError(page, workspace.logicalPath);
  await expect
    .poll(() => currentPlan.evaluate((element) => element.watchError?.message))
    .toBe("Fixture Watch interruption.");
  await expect(strip).toBeHidden();

  writeCurrentDocuments(workspace.absolutePath, {
    plan: "# Created while updates paused\n",
    checklist: "- [ ] Show the plan after recovery\n",
  });
  const readyResponse = currentPlanResponse(page, workspace.logicalPath);
  await emitWatchReady(page, workspace.logicalPath);
  expect((await (await readyResponse).json()).status).toBe("ready");
  await expect(currentPlan.locator("[data-current-plan-title]")).toHaveText(
    "Created while updates paused",
  );
  await expect(currentPlan.locator('[data-current-plan-action="status"]')).toBeHidden();
});

test("rereads a plan whose first read failed once the Task cwd Watch is ready", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const workspace = prepareWorkspace(testInfo);
  writeCurrentDocuments(workspace.absolutePath, {
    plan: "# Recovered first read\n",
    checklist: "- [x] Fail the first read\n- [ ] Read again\n",
  });
  await installTaskApiFixture(page);
  const detail = detailFor("thread-1", workspace.logicalPath);
  await installTaskDetails(page, [detail]);
  let reads = 0;
  await page.route(/\/api\/current-plan(?:\?|$)/, (route) => {
    reads += 1;
    return reads === 1
      ? route.fulfill({
          status: 503,
          json: {
            error: { code: "unavailable", message: "Fixture first read failure." },
          },
        })
      : route.continue();
  });

  await page.goto(`/tasks/thread-1?cwd=${encodeURIComponent(workspace.logicalPath)}`);
  const failedResponse = currentPlanResponse(page, workspace.logicalPath);
  await openTaskWithBootstrap(page.locator("caffold-tasks-page"), detail);
  expect((await failedResponse).status()).toBe(503);

  const currentPlan = page.locator("caffold-task-current-plan");
  await expect.poll(() => watchSourceState(page, workspace.logicalPath)).not.toBe(null);
  await expect(currentPlan.locator(".task-current-plan-strip")).toBeHidden();

  const readyResponse = currentPlanResponse(page, workspace.logicalPath);
  await emitWatchReady(page, workspace.logicalPath);
  expect((await (await readyResponse).json()).status).toBe("ready");
  await expect(currentPlan.locator("[data-current-plan-title]")).toHaveText(
    "Recovered first read",
  );
  await expect(currentPlan.locator("[data-current-plan-progress]")).toHaveText(
    "1 / 2",
  );
  await expect(currentPlan.locator('[data-current-plan-action="status"]')).toBeHidden();
});

test("uses the Task cwd instead of its managed worktree root", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  const workspace = prepareWorkspace(testInfo);
  const nestedAbsolutePath = join(workspace.absolutePath, "packages/app");
  const nestedLogicalPath = `${workspace.logicalPath}/packages/app`;
  mkdirSync(nestedAbsolutePath, { recursive: true });
  writeCurrentDocuments(nestedAbsolutePath, {
    plan: "# Nested Task plan\n",
    checklist: "- [x] Use the agent cwd\n",
  });

  await installTaskApiFixture(page);
  const detail = detailFor("thread-1", nestedLogicalPath);
  detail.task.worktree = {
    rootPath: workspace.logicalPath,
    repositoryRootPath: workspace.logicalPath,
    branch: "issue-255-plan-documents-ui",
    headSha: "fixture-head",
    relativeCwd: "packages/app",
    linked: true,
  };
  await installTaskDetails(page, [detail]);

  await page.goto(`/tasks/thread-1?cwd=${encodeURIComponent(workspace.logicalPath)}`);
  const cwdProjection = currentPlanResponse(page, nestedLogicalPath);
  await openTaskWithBootstrap(page.locator("caffold-tasks-page"), detail);
  expect((await (await cwdProjection).json()).status).toBe("ready");

  const currentPlan = page.locator("caffold-task-current-plan");
  await expect(currentPlan.locator("[data-current-plan-title]")).toHaveText(
    "Nested Task plan",
  );
  await expect(currentPlan.locator("[data-current-plan-progress]")).toHaveText(
    "1 / 1",
  );
  const planPath = `${nestedLogicalPath}/.caffold/plans/current/PLAN.md`;
  const planResponse = fileResponse(page, planPath);
  await currentPlan.getByRole("button", { name: /^Open plan:/ }).click();
  await planResponse;
  const dialog = currentPlan.locator(
    "caffold-current-plan-document-dialog > caffold-task-content-dialog > dialog",
  );
  await expect(dialog.locator("header p")).toHaveText(
    "packages/app/.caffold/plans/current/PLAN.md",
  );
  await expect(dialog.locator("header p")).toHaveAttribute(
    "title",
    planPath,
  );
});

test("closes the plan document when a Note link in it opens the Note", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  const workspace = prepareWorkspace(testInfo);
  writeCurrentDocuments(workspace.absolutePath, {
    plan: "# Linked plan\n\nRecord the outcome in [Storage decision](/notes/storage).\n",
    checklist: "- [ ] Record the outcome\n",
  });
  await installTaskApiFixture(page);
  const detail = detailFor("thread-1", workspace.logicalPath);
  await installTaskDetails(page, [detail]);

  await page.goto(`/tasks/thread-1?cwd=${encodeURIComponent(workspace.logicalPath)}`);
  const projection = currentPlanResponse(page, workspace.logicalPath);
  await openTaskWithBootstrap(page.locator("caffold-tasks-page"), detail);
  expect((await (await projection).json()).status).toBe("ready");

  const currentPlan = page.locator("caffold-task-current-plan");
  const planResponse = fileResponse(
    page,
    `${workspace.logicalPath}/.caffold/plans/current/PLAN.md`,
  );
  await currentPlan.getByRole("button", { name: /^Open plan:/ }).click();
  await planResponse;
  const dialog = currentPlan.locator(
    "caffold-current-plan-document-dialog > caffold-task-content-dialog > dialog",
  );
  await expect(dialog).toHaveAttribute("open", "");
  const note = currentPlan
    .locator("caffold-current-plan-document-dialog")
    .getByRole("link", { name: "Storage decision" });
  await expect(note).toHaveAttribute("href", "/notes/storage");
  await expect(note).not.toHaveAttribute("target", /.+/);

  await note.click();
  await expect(page).toHaveURL("/notes/storage");
  await expect(dialog).not.toHaveAttribute("open", "");
  await expect(page.locator('caffold-note-document[data-note-side="primary"]')).toBeVisible();
});

test("draws the images the plan names beside it and from the Task root", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  const workspace = prepareWorkspace(testInfo);
  writeCurrentDocuments(workspace.absolutePath, {
    plan: "# Pictured plan\n\n![Beside](diagram.png)\n\n![Rooted](/shot.png)\n",
    checklist: "- [ ] Look at the pictures\n",
  });
  const picture = repositoryPath("frontend/assets/icons/favicon-32.png");
  copyFileSync(picture, join(workspace.absolutePath, ".caffold/plans/current/diagram.png"));
  copyFileSync(picture, join(workspace.absolutePath, "shot.png"));
  const requested = [];
  page.on("request", (request) => {
    const address = new URL(request.url());
    if (address.pathname === "/api/image" && !address.searchParams.has("version")) {
      requested.push(address.searchParams.get("path"));
    }
  });
  await openPlanDocument(page, workspace);

  for (const name of ["Beside", "Rooted"]) {
    const image = page.locator(
      `caffold-current-plan-document-dialog caffold-markdown-preview img[alt="${name}"]`,
    );
    await expect(image).toHaveAttribute("src", /^blob:/);
    await expect.poll(() => image.evaluate((element) => element.naturalWidth)).toBeGreaterThan(0);
  }
  expect(new Set(requested)).toEqual(new Set([
    `${workspace.logicalPath}/.caffold/plans/current/diagram.png`,
    `${workspace.logicalPath}/shot.png`,
  ]));
});

test("lets go of a plan image it is still fetching when the plan closes", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const workspace = prepareWorkspace(testInfo);
  writeCurrentDocuments(workspace.absolutePath, {
    plan: "# Pictured plan\n\n![Held](held.png)\n",
    checklist: "- [ ] Look at the picture\n",
  });
  copyFileSync(
    repositoryPath("frontend/assets/icons/favicon-32.png"),
    join(workspace.absolutePath, ".caffold/plans/current/held.png"),
  );
  let markRequested;
  const requested = new Promise((resolve) => {
    markRequested = resolve;
  });
  let letThrough;
  const held = new Promise((resolve) => {
    letThrough = resolve;
  });
  await page.route((url) => url.pathname === "/api/image", async (route) => {
    markRequested();
    await held;
    await route.fallback().catch(() => {});
  });
  const aborted = page.waitForEvent(
    "requestfailed",
    (request) => new URL(request.url()).pathname === "/api/image",
  );
  const dialog = await openPlanDocument(page, workspace);
  const image = page.locator(
    'caffold-current-plan-document-dialog caffold-markdown-preview img[alt="Held"]',
  );
  await requested;
  await expect(image).toBeHidden();

  await page.keyboard.press("Escape");
  await expect(dialog).not.toHaveAttribute("open", "");
  await aborted;
  letThrough();
  await expect(image).not.toHaveAttribute("src", /.+/);
});

test("rejects a stale plan refresh when Task context changes", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const workspace = prepareWorkspace(testInfo);
  const firstCwd = `${workspace.logicalPath}/first`;
  const secondCwd = `${workspace.logicalPath}/second`;
  mkdirSync(join(workspace.absolutePath, "first"), { recursive: true });
  mkdirSync(join(workspace.absolutePath, "second"), { recursive: true });
  await installTaskApiFixture(page);
  const firstDetail = detailFor("thread-1", firstCwd);
  const secondDetail = detailFor("thread-2", secondCwd, { running: true });
  await installTaskDetails(page, [firstDetail, secondDetail]);

  let firstReads = 0;
  let markRefreshStarted;
  const refreshStarted = new Promise((resolve) => {
    markRefreshStarted = resolve;
  });
  let releaseRefresh;
  const refreshGate = new Promise((resolve) => {
    releaseRefresh = resolve;
  });
  let markRefreshSettled;
  const refreshSettled = new Promise((resolve) => {
    markRefreshSettled = resolve;
  });
  await page.route(/\/api\/current-plan(?:\?|$)/, async (route) => {
    const cwd = new URL(route.request().url()).searchParams.get("path");
    if (cwd !== firstCwd) {
      return route.fulfill({ json: projectionFor(secondCwd, "Second plan", 2, 4) });
    }
    firstReads += 1;
    if (firstReads === 1) {
      return route.fulfill({ json: projectionFor(firstCwd, "First plan", 1, 4) });
    }
    markRefreshStarted();
    await refreshGate;
    try {
      await route.fulfill({
        json: projectionFor(firstCwd, "Stale first plan", 4, 4),
      });
    } catch {
      // The production request is expected to abort when Task context changes.
    } finally {
      markRefreshSettled();
    }
  });

  await page.goto(`/tasks/thread-1?cwd=${encodeURIComponent(firstCwd)}`);
  await openTaskWithBootstrap(page.locator("caffold-tasks-page"), firstDetail);
  const currentPlan = page.locator("caffold-task-current-plan");
  await expect(currentPlan.locator("[data-current-plan-title]")).toHaveText(
    "First plan",
  );
  await currentPlan.evaluate((element) => {
    element.stableTaskSwitchProbe = true;
  });

  await emitWatchChange(page, firstCwd, {
    paths: [`${firstCwd}/.caffold/plans/current/CHECKLIST.md`],
  });
  await refreshStarted;

  await openTaskWithBootstrap(page.locator("caffold-tasks-page"), secondDetail);
  await expect(currentPlan.locator("[data-current-plan-title]")).toHaveText(
    "Second plan",
  );
  await expect(currentPlan.locator("[data-current-plan-progress]")).toHaveText(
    "2 / 4",
  );
  expect(
    await currentPlan.evaluate((element) => element.stableTaskSwitchProbe),
  ).toBe(true);
  await expect.poll(() => watchSourceState(page, firstCwd)).toBe(2);
  await expect
    .poll(() => watchSourceState(page, secondCwd))
    .not.toBe(2);

  releaseRefresh();
  await refreshSettled;
  await expect(currentPlan.locator("[data-current-plan-title]")).toHaveText(
    "Second plan",
  );
  await expect(currentPlan.locator("[data-current-plan-progress]")).toHaveText(
    "2 / 4",
  );
});

test("opens the plan as a sheet along a phone's bottom edge and as tall as a desktop window", { tag: ["@desktop", "@phone"] }, async ({
  page,
}, testInfo) => {
  const phone = testInfo.project.name === "phone";
  if (!phone) {
    await page.setViewportSize({ width: 1728, height: 1000 });
  }
  const workspace = prepareWorkspace(testInfo);
  writeCurrentDocuments(workspace.absolutePath, {
    plan: "# Sheet plan\n\nRead the plan to its end.\n",
    checklist: "- [ ] Read the plan\n",
  });
  const dialog = await openPlanDocument(page, workspace);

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

async function openPlanDocument(page, workspace) {
  await installTaskApiFixture(page);
  const detail = detailFor("thread-1", workspace.logicalPath);
  await installTaskDetails(page, [detail]);
  await page.goto(`/tasks/thread-1?cwd=${encodeURIComponent(workspace.logicalPath)}`);
  const projection = currentPlanResponse(page, workspace.logicalPath);
  await openTaskWithBootstrap(page.locator("caffold-tasks-page"), detail);
  expect((await (await projection).json()).status).toBe("ready");
  const currentPlan = page.locator("caffold-task-current-plan");
  await currentPlan.getByRole("button", { name: /^Open plan:/ }).click();
  const dialog = currentPlan.locator(
    "caffold-current-plan-document-dialog > caffold-task-content-dialog > dialog",
  );
  await expect(dialog).toHaveAttribute("open", "");
  return dialog;
}

function prepareWorkspace(testInfo) {
  const absolutePath = workspacePath(testInfo);
  mkdirSync(absolutePath, { recursive: true });
  writeFileSync(join(absolutePath, ".gitignore"), ".caffold/\n");
  return {
    absolutePath,
    logicalPath: relative(fixtureHome, absolutePath).split(sep).join("/"),
  };
}

function workspacePath(testInfo) {
  const slug = [
    process.pid,
    testInfo.workerIndex,
    testInfo.project.name,
    testInfo.title,
  ]
    .join("-")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 120);
  return join(fixtureHome, "src", ".caffold-e2e", slug);
}

function detailFor(threadId, cwd, { running = false } = {}) {
  const detail = taskDetailFixture({ running });
  detail.threadId = threadId;
  detail.task = {
    ...detail.task,
    id: threadId,
    threadId,
    title: `Plan fixture ${threadId}`,
    cwd,
    cwdPath: cwd,
  };
  return detail;
}

async function installTaskDetails(page, details) {
  const byThread = new Map(details.map((detail) => [detail.threadId, detail]));
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      json: activeTaskProjection(details.map((detail) => detail.task)),
    }),
  );
  await page.route(/\/api\/tasks\/[^/?]+(?:\?|$)/, (route) => {
    const threadId = decodeURIComponent(
      new URL(route.request().url()).pathname.split("/")[3],
    );
    const detail = byThread.get(threadId);
    return detail
      ? route.fulfill({ json: detail })
      : route.continue();
  });
}

function writeCurrentDocuments(workspace, { plan, checklist }) {
  const current = join(workspace, ".caffold/plans/current");
  mkdirSync(current, { recursive: true });
  writeFileSync(join(current, "PLAN.md"), plan);
  writeFileSync(join(current, "CHECKLIST.md"), checklist);
}

function checklistMarkdown(total, completed, extra = "") {
  const midpoint = Math.ceil(total / 2);
  const items = Array.from({ length: total }, (_, index) => {
    const label = index === total - 1 && extra ? extra : `Checklist item ${index + 1}`;
    return `- [${index < completed ? "x" : " "}] ${label}`;
  });
  return [
    "# Implementation checklist",
    "",
    "## Backend",
    "",
    ...items.slice(0, midpoint),
    "",
    "## Frontend",
    "",
    ...items.slice(midpoint),
    "",
  ].join("\n");
}

function projectionFor(cwd, title, completed, total) {
  const current = `${cwd}/.caffold/plans/current`;
  return {
    status: "ready",
    watchPath: cwd,
    plan: {
      title,
      completed,
      total,
      planDocument: {
        path: `${current}/PLAN.md`,
        name: "PLAN.md",
        size: 10,
        modifiedMs: 1,
      },
      checklistDocument: {
        path: `${current}/CHECKLIST.md`,
        name: "CHECKLIST.md",
        size: 10,
        modifiedMs: 1,
      },
    },
    problems: [],
  };
}

function currentPlanResponse(page, cwd) {
  return page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/current-plan" && url.searchParams.get("path") === cwd;
  });
}

function fileResponse(page, path) {
  return page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/file" && url.searchParams.get("path") === path;
  });
}

async function emitWatchChange(page, path, change) {
  await expect.poll(() => watchSourceState(page, path)).not.toBe(null);
  await page.evaluate(({ path, change }) => {
    const source = window.__caffoldMockEventSources.find(
      (candidate) =>
        candidate.channel === "watch" &&
        candidate.context === path &&
        candidate.readyState !== 2,
    );
    source.emit("change", {
      revision: 1,
      gitStatusChanged: false,
      gitRefsChanged: false,
      overflow: false,
      ...change,
    });
  }, { path, change });
}

async function emitWatchError(page, path) {
  await expect.poll(() => watchSourceState(page, path)).not.toBe(null);
  await page.evaluate((path) => {
    const source = window.__caffoldMockEventSources.find(
      (candidate) =>
        candidate.channel === "watch" &&
        candidate.context === path &&
        candidate.readyState !== 2,
    );
    source.emit("watch-error", { message: "Fixture Watch interruption." });
  }, path);
}

async function emitWatchReady(page, path) {
  await page.evaluate((path) => {
    const source = window.__caffoldMockEventSources.find(
      (candidate) =>
        candidate.channel === "watch" &&
        candidate.context === path &&
        candidate.readyState !== 2,
    );
    source.emit("ready", {
      path,
      repository: true,
      revision: 2,
    });
  }, path);
}

function watchSourceState(page, path) {
  return page.evaluate((path) => {
    const sources = window.__caffoldMockEventSources?.filter(
      (candidate) => candidate.channel === "watch" && candidate.context === path,
    ) ?? [];
    return sources.length === 0 ? null : sources.at(-1).readyState;
  }, path);
}
