import { expect, test } from "@playwright/test";
import { activateActionHint, enterActionHints } from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { setPageDisplayLocale } from "../support/display-locale.js";
import { importPageModule } from "../support/page-modules.js";
import { elementHandles } from "../support/element-handles.js";
import { openCompletedTaskForReview } from "../support/task-review-test.js";
import { captureReviewScreenshot } from "../support/task-fixtures.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

test("keeps the repository menu above active Review controls", { tag: "@all-viewports" }, async ({ page }) => {
  const { tasksPage } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();

  const summary = tasksPage.locator(".detail-layout-summary");
  await summary.getByRole("button", { name: "Open Git and GitHub" }).click();
  const popover = summary.getByRole("group", { name: "Git and GitHub actions" });
  for (const name of ["Compare", "Log", "Pull Requests", "Issues"]) {
    await popover.getByRole("button", { name, exact: true }).click({ trial: true });
  }
  const box = await popover.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(7);
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize().width - 7);
  expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize().height);
  await page.keyboard.press("Escape");
  await expect(popover).toBeHidden();
});

test("mirrors the Arabic Review navigator and keeps the code and selected file readable", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await setPageDisplayLocale(page, "ar");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  const split = taskReview.locator("caffold-split-view");
  const list = split.locator(".split-view-list");
  const detail = split.locator(".split-view-detail");

  if (testInfo.project.name !== "phone") {
    const title = tasksPage.locator(".task-detail-heading h2");
    const navigation = page.locator(".task-workspace-side-pane-toggle svg");
    await expect(title).toBeVisible();
    await expect(navigation).toBeVisible();
    const titleBox = await title.boundingBox();
    expect(titleBox.x + titleBox.width).toBeLessThan((await navigation.boundingBox()).x);
  }

  if (testInfo.project.name === "desktop") {
    await expect(list).toBeVisible();
    expect((await list.boundingBox()).x).toBeGreaterThan((await detail.boundingBox()).x);
    const separator = split.getByRole("separator");
    const initialWidth = Number(await separator.getAttribute("aria-valuenow"));
    await separator.press("ArrowLeft");
    await expect(separator).toHaveAttribute("aria-valuenow", String(initialWidth + 24));
    const start = await separator.boundingBox();
    const y = start.y + start.height / 2;
    await page.mouse.move(start.x + start.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(start.x + start.width / 2 + 28, y);
    await page.mouse.up();
    await expect.poll(async () => Number(await separator.getAttribute("aria-valuenow")))
      .toBeLessThan(initialWidth + 24);
    const minimum = await separator.getAttribute("aria-valuemin");
    await separator.press("Home");
    await expect(separator).toHaveAttribute("aria-valuenow", minimum);
    await separator.press("ArrowLeft");
    await expect(separator).toHaveAttribute("aria-valuenow", String(Number(minimum) + 24));
    await separator.press("ArrowRight");
    await expect(separator).toHaveAttribute("aria-valuenow", minimum);
    const maximum = await separator.getAttribute("aria-valuemax");
    await separator.press("End");
    await expect(separator).toHaveAttribute("aria-valuenow", maximum);
  }

  await taskReview.locator('button[data-file-tree-relative-path="planner.rs"]').click();
  const code = taskReview.locator(".diff-lines");
  await expect(code).toBeVisible();
  await expect(code).toHaveCSS("direction", "ltr");
  await expect(taskReview.locator(".viewer-line-stats .is-addition")).toHaveCSS("direction", "ltr");
  await expect(taskReview.locator('.viewer-adjacent-files[slot="end"]')).toHaveCSS("direction", "rtl");
  const selected = page.url();

  if (testInfo.project.name === "foldable") {
    const strip = split.locator(".split-view-strip");
    await expect(strip).toBeVisible();
    expect((await strip.boundingBox()).x).toBeGreaterThan((await detail.boundingBox()).x);
    await strip.click();
    await expect(split).toHaveAttribute("drawer-open", "");
    await expect(list).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(strip).toBeVisible();
  } else if (testInfo.project.name === "phone") {
    await expect(list).toBeHidden();
    await expect(detail).toBeVisible();
  }

  await captureReviewScreenshot(page, testInfo, "rtl-task-review");
  await setPageDisplayLocale(page, "en");
  await expect(page.locator("html")).toHaveAttribute("dir", "ltr");
  await expect(page).toHaveURL(selected);
  await expect(code).toHaveCSS("direction", "ltr");
});

test("uses two panes off phone and a semantic navigator/viewer split on phone", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();

  const before = await taskReview.evaluate((review, [
    modeSwitch,
    summary,
    summaryActions,
    summaryInfo,
    summaryTitle,
  ]) => {
    const summaryRect = summary.getBoundingClientRect();
    const actionsRect = summaryActions.getBoundingClientRect();
    // The last button's drawn end: its square's, or its icon's where a phone
    // draws no square.
    const infoSquare = getComputedStyle(summaryInfo, "::before");
    const infoRight = infoSquare.backgroundColor === "rgba(0, 0, 0, 0)"
      ? summaryInfo.querySelector("svg").getBoundingClientRect().right
      : summaryInfo.getBoundingClientRect().right - Number.parseFloat(infoSquare.right);
    const navigator = review.shadowRoot.querySelector(".task-review-navigator-pane");
    const viewer = review.shadowRoot.querySelector(".task-review-viewer-pane");
    // The shown list's Changes and Files, and the file's representations.
    const visiblePaneControls = [
      ...review.shadowRoot.querySelectorAll('caffold-segmented-control[data-review-axis="navigator"]'),
      ...review.shadowRoot
        .querySelector("caffold-review-selected-file")
        .shadowRoot.querySelector("caffold-review-file-viewer")
        .shadowRoot.querySelectorAll(".viewer-change-control"),
    ].filter((control) => control.getClientRects().length > 0);

    const rightmostPaneControl = visiblePaneControls.reduce((rightmost, control) =>
      !rightmost || control.getBoundingClientRect().right > rightmost.getBoundingClientRect().right
        ? control
        : rightmost,
    null);
    return {
      overflow: review.scrollWidth > review.clientWidth,
      modeSwitchOverflow: modeSwitch.scrollWidth > modeSwitch.clientWidth,
      summaryActionsContained:
        actionsRect.left >= summaryRect.left - 1 &&
        actionsRect.right <= summaryRect.right + 1,
      navigatorVisible: navigator.getClientRects().length > 0,
      viewerVisible: viewer.getClientRects().length > 0,
      actionEdgeDelta: Math.abs(
        infoRight - rightmostPaneControl.getBoundingClientRect().right,
      ),
      // Each visible pane control ends its heading, standing from the
      // heading's end as the Detail header's last button stands from the
      // header's.
      paneEndDeltas: visiblePaneControls.map((control) => {
        let slot = control.assignedSlot;
        while (slot?.assignedSlot) slot = slot.assignedSlot;
        const heading = (slot ?? control).closest("header").getBoundingClientRect();
        return Math.abs(
          heading.right - control.getBoundingClientRect().right -
            (summaryRect.right - infoRight),
        );
      }),
      rootFontSize: Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      ),
      taskTitleFontSize: Number.parseFloat(getComputedStyle(summaryTitle).fontSize),
    };
  }, await elementHandles(page.locator("caffold-detail-layout"), [
    "caffold-segmented-control[data-detail-view-switch]",
    ".detail-layout-summary",
    ".detail-layout-actions",
    ".task-detail-info-button",
    ".task-detail-heading h2",
  ]));
  expect(before.overflow).toBe(false);
  expect(before.modeSwitchOverflow).toBe(false);
  expect(before.summaryActionsContained).toBe(true);
  expect(before.navigatorVisible).toBe(true);
  expect(before.viewerVisible).toBe(testInfo.project.name !== "phone");
  expect(before.actionEdgeDelta).toBeLessThan(0.1);

  // The Detail header's last button stands as far from its end as the
  // workspace's first corner control stands from its start.
  const headerEnds = await page.evaluate(([workspace, summary, summaryInfo]) => {
    // A button's square, or its icon where a phone draws no square.
    const drawn = (element) => {
      const rect = element.getBoundingClientRect();
      const before = getComputedStyle(element, "::before");
      if (before.backgroundColor === "rgba(0, 0, 0, 0)") {
        return element.querySelector("svg").getBoundingClientRect();
      }
      return {
        left: rect.left + Number.parseFloat(before.left),
        right: rect.right - Number.parseFloat(before.right),
      };
    };
    const corner = [
      ...workspace.shadowRoot.querySelectorAll(".task-workspace-route-control"),
    ]
      .filter((control) => control.checkVisibility())
      .map(drawn)
      .sort((a, b) => a.left - b.left)[0];
    const header = summary.getBoundingClientRect();
    return {
      start: corner.left - header.left,
      end: header.right - drawn(summaryInfo).right,
    };
  }, [
    await page.locator("caffold-task-workspace").elementHandle(),
    await page.locator("caffold-detail-layout .detail-layout-summary").elementHandle(),
    await page.locator("caffold-detail-layout .task-detail-info-button").elementHandle(),
  ]);
  expect(Math.abs(headerEnds.start - headerEnds.end)).toBeLessThan(0.1);
  expect(before.paneEndDeltas.length).toBe(testInfo.project.name === "phone" ? 1 : 2);
  for (const delta of before.paneEndDeltas) {
    expect(delta).toBeLessThan(0.1);
  }
  expect(before.taskTitleFontSize).toBeLessThan(before.rootFontSize);
  expect(before.taskTitleFontSize).toBeGreaterThanOrEqual(before.rootFontSize * 0.8);

  const reviewSeparator = taskReview.getByRole("separator", {
    name: "Resize review navigator",
  });
  if (testInfo.project.name === "phone") {
    await expect(reviewSeparator).toBeHidden();
    await expect(taskReview.evaluate((review) =>
      review.actionHintScope().targets.map((target) => target.label)
    )).resolves.not.toContain("Resize review navigator");
  } else {
    await expect(reviewSeparator).toBeVisible();
  }

  const summaryClearance = await page.evaluate(([headingElement, closeButton]) => {
    const close = closeButton.getBoundingClientRect();
    const heading = headingElement.getBoundingClientRect();
    return {
      closeLabel: closeButton.getAttribute("aria-label"),
      closeIconLabel: closeButton.querySelector(".sr-only")?.textContent,
      closeRight: close.right,
      closeTitleCenterDelta: Math.abs(
        close.top + close.height / 2 -
          (heading.top + heading.height / 2),
      ),
      closeVisible:
        getComputedStyle(closeButton).display !== "none" && close.width > 0,
      headingLeft: heading.left,
      headingWidth: heading.width,
      usesCollapsedWorkspace: window.matchMedia("(max-width: 899px)").matches,
    };
  }, [
    await page.locator("caffold-task-detail-summary .task-detail-heading h2").elementHandle(),
    await page.locator(".task-workspace-back").elementHandle(),
  ]);
  expect(summaryClearance.closeVisible).toBe(
    summaryClearance.usesCollapsedWorkspace,
  );
  expect(summaryClearance.closeLabel).toBe("Back to tasks");
  expect(summaryClearance.closeIconLabel).toBe("Back to tasks");
  if (summaryClearance.closeVisible) {
    expect(summaryClearance.closeTitleCenterDelta).toBeLessThanOrEqual(2);
    expect(summaryClearance.headingLeft).toBeGreaterThanOrEqual(
      summaryClearance.closeRight,
    );
  }
  expect(summaryClearance.headingWidth).toBeGreaterThanOrEqual(100);

  await taskReview.locator('button[data-file-tree-relative-path="planner.rs"]').click();
  await expect(taskReview.getByRole("button", { name: "Wrap code lines" })).toBeVisible();
  if (testInfo.project.name !== "desktop") {
    await expect(taskReview.locator(".task-review-navigator-pane")).toBeHidden();
  }
  const after = await taskReview.evaluate((review, [terminal, summary, summaryInfo]) => {
    const navigator = review.shadowRoot.querySelector(".task-review-navigator-pane");
    const viewer = review.shadowRoot.querySelector(".task-review-viewer-pane");
    const viewerHeader = review
      .shadowRoot.querySelector("caffold-review-selected-file")
      .shadowRoot.querySelector("caffold-review-file-viewer")
      .shadowRoot.querySelector(".viewer-header");
    const viewerTitle = viewerHeader.querySelector("h2");
    const viewerInfo = viewerHeader
      .querySelector("caffold-file-details")
      .shadowRoot.querySelector(".file-details-button");
    const viewerWrap = viewerHeader.querySelector(".viewer-wrap-button");
    const viewerMinimap = viewerHeader.querySelector(".viewer-minimap-button");
    const viewerAxis = viewerHeader.querySelector(".viewer-change-control");
    const visualBounds = (element, pseudo) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element, pseudo);
      return {
        left: rect.left + Number.parseFloat(style.left),
        right: rect.right - Number.parseFloat(style.right),
      };
    };
    const viewerInfoBounds = visualBounds(viewerInfo, "::before");
    const viewerWrapBounds = visualBounds(viewerWrap, "::before");
    const viewerMinimapBounds = visualBounds(viewerMinimap, "::before");
    return {
      // The file's details end its header as the Task's end the Detail
      // header.
      viewerEndDelta: Math.abs(
        viewer.getBoundingClientRect().right -
          viewerInfoBounds.right -
          (summary.getBoundingClientRect().right -
            visualBounds(summaryInfo, "::before").right),
      ),
      overflow: review.scrollWidth > review.clientWidth,
      navigatorVisible: navigator.getClientRects().length > 0,
      viewerVisible: viewer.getClientRects().length > 0,
      titleClear:
        viewerTitle.getBoundingClientRect().right <=
          viewerInfo.getBoundingClientRect().left,
      wrapWidth: viewerWrapBounds.right - viewerWrapBounds.left,
      infoWidth: viewerInfoBounds.right - viewerInfoBounds.left,
      // The file's representations, Wrap, Minimap, and its details stand as
      // far apart as the Detail header's terminal and Task details buttons.
      viewerWrapGap: viewerMinimapBounds.left - viewerWrapBounds.right,
      viewerMinimapGap: viewerInfoBounds.left - viewerMinimapBounds.right,
      viewerAxisGap:
        viewerWrapBounds.left - viewerAxis.getBoundingClientRect().right,
      headerButtonGap:
        visualBounds(summaryInfo, "::before").left -
          visualBounds(terminal, "::before").right,
    };
  }, await elementHandles(page.locator("caffold-detail-layout"), [
    ".task-terminal-button",
    ".detail-layout-summary",
    ".task-detail-info-button",
  ]));
  expect(after.overflow).toBe(false);
  expect(after.viewerVisible).toBe(true);
  // An open file takes the width below a wide window: the phone shows it
  // alone and the foldable folds the navigator into its drawer.
  expect(after.navigatorVisible).toBe(testInfo.project.name === "desktop");
  // A phone's open file leads the screen without the Detail header, in the
  // two-row heading its own test measures.
  if (testInfo.project.name === "phone") {
    return;
  }
  expect(after.viewerEndDelta).toBeLessThan(0.1);
  expect(after.titleClear).toBe(true);
  expect(after.wrapWidth).toBeCloseTo(after.infoWidth, 1);
  expect(after.headerButtonGap).toBeGreaterThan(0);
  expect(Math.abs(after.viewerWrapGap - after.headerButtonGap)).toBeLessThanOrEqual(1);
  expect(Math.abs(after.viewerMinimapGap - after.headerButtonGap)).toBeLessThanOrEqual(1);
  expect(Math.abs(after.viewerAxisGap - after.headerButtonGap)).toBeLessThanOrEqual(1);
});

test("puts a picture's Zoom between its details and the file view as the header's buttons stand, and opens it within the screen", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const { taskScenario, tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  // How far apart the Detail header's buttons stand, read before a phone's
  // open file takes the header's place.
  const headerButtonGap = await page.evaluate(([terminal, info]) => {
    const square = (element) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element, "::before");
      return {
        left: rect.left + Number.parseFloat(style.left),
        right: rect.right - Number.parseFloat(style.right),
      };
    };
    return square(info).left - square(terminal).right;
  }, await elementHandles(page.locator("caffold-detail-layout"), [
    ".task-terminal-button",
    ".task-detail-info-button",
  ]));

  await page.goto(`/tasks/${taskScenario.taskId}/review?nav=files&view=preview&file=review-image.svg`);
  const fileViewer = taskReview.locator("caffold-review-file-viewer");
  const zoomButton = fileViewer.getByRole("button", { name: "Zoom", exact: true });
  await expect(zoomButton).toBeVisible();

  const header = await taskReview.evaluate((review) => {
    const viewerHeader = review
      .shadowRoot.querySelector("caffold-review-selected-file")
      .shadowRoot.querySelector("caffold-review-file-viewer")
      .shadowRoot.querySelector(".viewer-header");
    const title = viewerHeader.querySelector("h2");
    const info = viewerHeader
      .querySelector("caffold-file-details")
      .shadowRoot.querySelector(".file-details-button");
    const zoom = viewerHeader.querySelector(".viewer-zoom-button");
    const axis = viewerHeader.querySelector(".viewer-change-control");
    const visualBounds = (element, pseudo) => {
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element, pseudo);
      return {
        left: rect.left + Number.parseFloat(style.left),
        right: rect.right - Number.parseFloat(style.right),
      };
    };
    const infoBounds = visualBounds(info, "::before");
    const zoomBounds = visualBounds(zoom, "::before");
    const titleRect = title.getBoundingClientRect();
    const infoRect = info.getBoundingClientRect();
    return {
      // Beside the buttons, or above them on a phone.
      titleClear: titleRect.right <= infoRect.left || titleRect.bottom <= infoRect.top,
      infoWidth: infoBounds.right - infoBounds.left,
      zoomWidth: zoomBounds.right - zoomBounds.left,
      // The file's view, then Zoom, then its details.
      buttonGap: infoBounds.left - zoomBounds.right,
      axisGap: zoomBounds.left - axis.getBoundingClientRect().right,
      axisBeforeDetails: axis.getBoundingClientRect().right < infoBounds.left,
    };
  });
  expect(header.titleClear).toBe(true);
  expect(header.zoomWidth).toBeCloseTo(header.infoWidth, 1);
  expect(Math.abs(header.buttonGap - headerButtonGap)).toBeLessThanOrEqual(1);
  if (testInfo.project.name === "phone") {
    // A phone starts the second row with the file view.
    expect(header.axisBeforeDetails).toBe(true);
  } else {
    expect(Math.abs(header.axisGap - headerButtonGap)).toBeLessThanOrEqual(1);
  }

  await zoomButton.click();
  const zoom = fileViewer.locator("caffold-zoom-control");
  await expect(zoom).toBeVisible();
  const placement = await zoom.evaluate((popover) => {
    const box = popover.getBoundingClientRect();
    return {
      inside:
        box.left >= 0 &&
        box.right <= window.innerWidth &&
        box.bottom <= window.innerHeight,
      clearOfFit: popover.shadowRoot.querySelector(".zoom-steps").getBoundingClientRect().top >=
        popover.shadowRoot.querySelector(".zoom-fit").getBoundingClientRect().bottom,
    };
  });
  expect(placement).toEqual({ inside: true, clearOfFit: true });
});

test("labels the navigator's choices by its own width and the file's by the Task workspace's, before and after a file opens", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const navigatorAxis = taskReview.locator('caffold-segmented-control[data-review-axis="navigator"]:visible');
  const viewerAxis = taskReview.locator("caffold-review-file-viewer .viewer-change-control");
  const labelsShown = (axis) =>
    axis
      .locator(".segmented-choice-label")
      .evaluateAll((labels) => labels.map((label) => getComputedStyle(label).display !== "none"));

  // What the Lucide stub draws for FileDiff, FolderTree, and CodeXml.
  await expect(navigatorAxis.locator('button[data-segmented-value="changes"] svg path[d="M9 10h6"]')).toHaveCount(1);
  await expect(navigatorAxis.locator('button[data-segmented-value="files"] svg path[d^="M20 10a1 1"]')).toHaveCount(1);

  // The choices end the list's heading, and its text takes what they leave,
  // in either look.
  const navigatorLayout = () =>
    taskReview.evaluate((review) => {
      const axis = [
        ...review.shadowRoot.querySelectorAll('caffold-segmented-control[data-review-axis="navigator"]'),
      ].find((control) => control.getClientRects().length > 0);
      let slot = axis.assignedSlot;
      while (slot.assignedSlot) slot = slot.assignedSlot;
      const text = slot.closest("header").querySelector(".changes-tree-title-row").getBoundingClientRect();
      const rootFontSize = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      return {
        gap: axis.getBoundingClientRect().left - text.right,
        expectedGap: rootFontSize * 0.625,
        overflow: axis.scrollWidth > axis.clientWidth,
      };
    });

  if (testInfo.project.name === "desktop") {
    // At its 320px default and 392px the navigator leaves its title room with
    // icons alone; from 26.5rem, 424px, with the labels.
    expect(await labelsShown(navigatorAxis)).toEqual([false, false]);
    const iconsAlone = await navigatorLayout();
    expect(iconsAlone.overflow).toBe(false);
    expect(Math.abs(iconsAlone.gap - iconsAlone.expectedGap)).toBeLessThan(0.5);
    const separator = taskReview.getByRole("separator", { name: "Resize review navigator" });
    await separator.focus();
    await separator.press("Shift+ArrowRight");
    await expect(separator).toHaveAttribute("aria-valuenow", "392");
    expect(await labelsShown(navigatorAxis)).toEqual([false, false]);
    await separator.press("Shift+ArrowRight");
    await expect(separator).toHaveAttribute("aria-valuenow", "464");
    await expect.poll(() => labelsShown(navigatorAxis)).toEqual([true, true]);
    const labelled = await navigatorLayout();
    expect(labelled.overflow).toBe(false);
    expect(Math.abs(labelled.gap - labelled.expectedGap)).toBeLessThan(0.5);

    // Each label has the Detail header's padding beside it in every language.
    const labelInsets = () => navigatorAxis.getByRole("button").evaluateAll((buttons) =>
      buttons.map((button) => {
        const bounds = button.getBoundingClientRect();
        const icon = button.querySelector(".segmented-choice-icon").getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(button.querySelector(".segmented-choice-label"));
        const text = range.getBoundingClientRect();
        const padding = 0.5 * Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
        return {
          name: button.getAttribute("aria-label"),
          lines: range.getClientRects().length,
          padded: Math.abs(icon.left - bounds.left - padding) < 0.5
            && Math.abs(bounds.right - text.right - padding) < 0.5,
        };
      }),
    );

    const setLanguage = async (locale) => {
      await setPageDisplayLocale(page, locale);
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
    };

    await setLanguage("ko");
    await expect(navigatorAxis.getByRole("button", { name: "변경 사항", exact: true })).toBeVisible();
    expect(await labelInsets()).toEqual([
      { name: "변경 사항", lines: 1, padded: true },
      { name: "파일", lines: 1, padded: true },
    ]);

    await setLanguage("fr");
    await expect(navigatorAxis.getByRole("button", { name: "Modifications", exact: true })).toBeVisible();
    expect(await labelInsets()).toEqual([
      { name: "Modifications", lines: 1, padded: true },
      { name: "Fichiers", lines: 1, padded: true },
    ]);
    expect((await navigatorLayout()).overflow).toBe(false);
    await captureReviewScreenshot(page, testInfo, "tasks-review-navigator-fr");
    await setLanguage("en");
  }

  // From a 50.25rem Task workspace the file's two representations show their
  // labels, room for them with the navigator beside the file. Opening a file
  // folds the foldable's navigator into a strip and widens the file, and the
  // choices keep their look.
  const workspaceWidth = await page.locator(".task-workspace-surface").evaluate((surface) =>
    surface.getBoundingClientRect().width / Number.parseFloat(getComputedStyle(document.documentElement).fontSize));
  const viewerLabels = Array(2).fill(workspaceWidth >= 50.25);
  if (testInfo.project.name !== "phone") {
    expect(await labelsShown(viewerAxis)).toEqual(viewerLabels);
  }

  await taskReview.locator('button[data-file-tree-relative-path="planner.rs"]').click();
  await expect(viewerAxis.locator('button[data-segmented-value="diff"] svg path[d="M9 10h6"]')).toHaveCount(1);
  await expect(viewerAxis.locator('button[data-segmented-value="source"] svg path[d="m14.5 4-5 16"]')).toHaveCount(1);
  expect(await labelsShown(viewerAxis)).toEqual(viewerLabels);
  expect(await viewerAxis.evaluate((axis) => axis.scrollWidth <= axis.clientWidth)).toBe(true);
  await expect(viewerAxis.getByRole("button", { name: "Source", exact: true })).toBeVisible();
});

test("keeps the view switch's look as Working Tree and Branch take the Task list's place", { tag: ["@desktop", "@foldable"] }, async ({
  page,
}, testInfo) => {
  const { tasksPage } = await openCompletedTaskForReview(page);
  const viewSwitch = tasksPage.locator("caffold-segmented-control[data-detail-view-switch]");
  const labelsShown = () =>
    viewSwitch
      .locator(".segmented-choice-label")
      .evaluateAll((labels) => labels.map((label) => getComputedStyle(label).display !== "none"));
  // The desktop workspace is 66.5rem wide, room for the labels beside the
  // Task list; the foldable's is not, on any view.
  const look = Array(3).fill(testInfo.project.name === "desktop");
  await expect(viewSwitch).toBeVisible();
  expect(await labelsShown()).toEqual(look);
  for (const name of ["Working Tree", "Branch", "Conversation"]) {
    await tasksPage.getByRole("button", { name, exact: true }).click();
    await expect(tasksPage.getByRole("button", { name, exact: true })).toHaveAttribute("aria-pressed", "true");
    expect(await labelsShown()).toEqual(look);
  }
});

test("owns one collapsed Back across Conversation and Review modes", { tag: "@phone" }, async ({
  page,
}, testInfo) => {
  const { taskScenario, tasksPage } = await openCompletedTaskForReview(page);
  const workspace = page.locator("caffold-task-workspace");
  const masterPane = workspace.locator(".task-workspace-master-pane");
  const detailPane = workspace.locator(".task-workspace-detail-pane");
  const backToTasks = workspace.locator(".task-workspace-back");
  // A full navigation may finish before async components apply the initial
  // route. Let that owner initialize history before loading another address.
  await expect.poll(() => page.evaluate(() => {
    const snapshot = document.querySelector("caffold-app-shell")?.foregroundRecoverySnapshot;
    return snapshot?.lastTrigger === "bootstrap" ? snapshot.generation : 0;
  })).toBeGreaterThan(0);
  const routes = [
    {
      name: "Conversation",
      url: `/tasks/${taskScenario.taskId}`,
      detailView: "conversation",
    },
    {
      name: "Working Tree",
      url: `/tasks/${taskScenario.taskId}/review`,
      detailView: "review",
    },
    {
      name: "Branch",
      url: `/tasks/${taskScenario.taskId}/review?scope=branch&base=origin%2Fmain`,
      detailView: "review",
    },
  ];

  for (const mode of routes) {
    await page.goto(mode.url);
    await expect.poll(() => page.evaluate(() => {
      const snapshot = document.querySelector("caffold-app-shell")?.foregroundRecoverySnapshot;
      return snapshot?.lastTrigger === "bootstrap" ? snapshot.generation : 0;
    })).toBeGreaterThan(0);
    await expect(page).toHaveURL(mode.url);
    await expect(tasksPage).toHaveAttribute("data-tasks-view", "detail");
    await expect(tasksPage).toHaveAttribute(
      "data-task-detail-view",
      mode.detailView,
    );
    await expect(backToTasks, mode.name).toBeVisible();
    await expect(backToTasks).toHaveAttribute("aria-label", "Back to tasks");
    await expect(backToTasks.locator(".sr-only")).toHaveText("Back to tasks");

    const historyLength = await page.evaluate(() => window.history.length);
    await backToTasks.click();
    await expect(page).toHaveURL("/");
    await expect(tasksPage).toHaveAttribute("data-tasks-view", "home");
    await expect(tasksPage).toHaveAttribute(
      "data-task-detail-view",
      "conversation",
    );
    await expect(workspace).not.toHaveAttribute(
      "data-workspace-route-control-visible",
      "",
    );
    await expect(masterPane).toBeVisible();
    await expect(detailPane).toBeHidden();
    await expect
      .poll(() => page.evaluate(() => window.history.length))
      .toBe(historyLength);
  }
});

test("leads a phone screen with an open file's heading, Back and the path over the file's choices", { tag: "@phone" }, async ({
  page,
}, testInfo) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await taskReview.locator('button[data-file-tree-relative-path="planner.rs"]').click();

  const backButtons = taskReview.getByRole("button", { name: "Back to navigator" });
  await expect(backButtons).toHaveCount(1);
  await expect(backButtons).toHaveAttribute("data-close-mode", "back");
  await expect(taskReview.locator(".task-review-mobile-back")).toHaveCount(0);
  await expect(
    taskReview.locator("caffold-review-file-viewer .file-details-button"),
  ).toHaveCount(1);
  // The file's heading takes the Detail header's place, and its Back is the
  // screen's only one.
  const detailHeader = page.locator("caffold-detail-layout .detail-layout-summary");
  const workspaceBack = page.locator(".task-workspace-back");
  const switcher = page.locator(".task-workspace-switcher");
  await expect(detailHeader).toBeHidden();
  await expect(workspaceBack).toBeHidden();
  await expect(switcher).toBeHidden();

  const geometry = await taskReview.evaluate((review) => {
    const viewerHeader = review
      .shadowRoot.querySelector("caffold-review-selected-file")
      .shadowRoot.querySelector("caffold-review-file-viewer")
      .shadowRoot.querySelector(".viewer-header");

    const glyph = (button) => button.querySelector("svg").getBoundingClientRect();
    const middle = (rect) => rect.top + rect.height / 2;

    const close = viewerHeader.querySelector(".viewer-close-button");
    const info = viewerHeader
      .querySelector("caffold-file-details")
      .shadowRoot.querySelector(".file-details-button");
    const wrap = viewerHeader.querySelector(".viewer-wrap-button");
    const title = viewerHeader.querySelector(".viewer-title-block").getBoundingClientRect();
    const axis = viewerHeader.querySelector(".viewer-change-control").getBoundingClientRect();
    const header = viewerHeader.getBoundingClientRect();
    return {
      overflow: review.scrollWidth > review.clientWidth,
      width: window.innerWidth,
      headerHeight: header.height,
      hitHeight: close.getBoundingClientRect().height,
      wrapHitHeight: wrap.getBoundingClientRect().height,
      firstRow: [middle(glyph(close)), middle(title)],
      secondRow: [middle(axis), middle(glyph(info)), middle(glyph(wrap))],
      backLeft: glyph(close).left,
      axisLeft: axis.left,
      infoLeft: glyph(info).left,
      lastRight: Math.max(glyph(info).right, glyph(wrap).right),
      titleRight: title.right,
      axisRight: axis.right,
    };
  });

  expect(geometry.overflow).toBe(false);
  expect(geometry.hitHeight).toBeGreaterThanOrEqual(40);
  expect(geometry.wrapHitHeight).toBe(geometry.hitHeight);
  // Two rows, each a touch target tall: Back and the path, then Review's
  // choice at the start and the file's buttons at the end.
  expect(geometry.headerHeight).toBeCloseTo(2 * geometry.hitHeight + 1, 0);
  expect(Math.abs(geometry.firstRow[0] - geometry.firstRow[1])).toBeLessThan(1);
  for (const middle of geometry.secondRow) {
    expect(middle).toBeGreaterThan(geometry.firstRow[0] + geometry.hitHeight / 2);
    expect(Math.abs(middle - geometry.secondRow[0])).toBeLessThan(1);
  }
  expect(geometry.axisRight).toBeLessThan(geometry.infoLeft);
  // Both rows start and end on the workspace's edge line, as far in from each
  // side.
  expect(geometry.axisLeft).toBeCloseTo(geometry.backLeft, 0);
  expect(geometry.width - geometry.lastRight).toBeCloseTo(geometry.backLeft, 0);

  await captureReviewScreenshot(page, testInfo, "tasks-review-phone-file");

  // Up to 560px the file's heading still leads the screen, in one row there.
  await page.setViewportSize({ width: 540, height: 844 });
  await expect(detailHeader).toBeHidden();
  await expect(workspaceBack).toBeHidden();
  await expect(backButtons).toBeVisible();
  const oneRow = await backButtons.evaluate((button) =>
    button.closest("header").getBoundingClientRect().height);
  expect(oneRow).toBeLessThanOrEqual(42);

  // Wider, the list folds into a strip and the Detail header returns.
  await page.setViewportSize({ width: 600, height: 844 });
  await expect(detailHeader).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await backButtons.click();
  await expect(taskReview).not.toHaveAttribute("data-file-selected", "");
  await expect(detailHeader).toBeVisible();
  await expect(workspaceBack).toBeVisible();
});

test("stands Review's lists on a phone's edge line: headings, group names, and change letters", { tag: "@phone" }, async ({
  page,
}) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const changes = taskReview.locator("caffold-git-diff-changes-tree");
  await expect(changes.locator('button[data-file-tree-relative-path="planner.rs"]')).toBeVisible();
  // The edge line, where the workspace's Back draws its icon.
  const line = await page
    .locator(".task-workspace-back svg")
    .evaluate((icon) => icon.getBoundingClientRect().left);

  const textLeft = (locator) =>
    locator.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect().left;
    });

  const expectOnLine = async (locator) =>
    expect(Math.abs((await textLeft(locator)) - line)).toBeLessThanOrEqual(0.5);

  await expectOnLine(changes.locator(".changes-tree-panel > header h2"));
  await expectOnLine(changes.locator(".file-tree-group").first());
  await expectOnLine(changes.locator("[data-file-tree-status] .file-tree-status-code").first());

  await taskReview.getByRole("button", { name: "Files", exact: true }).click();
  await expectOnLine(taskReview.locator("caffold-file-list .file-list-panel h2"));
});

test("clamps the navigator so the shared viewer keeps its minimum width", { tag: ["@desktop", "@foldable"] }, async ({
  page,
}, testInfo) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const separator = taskReview.getByRole("separator", {
    name: "Resize review navigator",
  });
  const before = Number(await separator.getAttribute("aria-valuenow"));
  await activateActionHint(page, "Resize review navigator");
  await expect(separator).toBeFocused();
  await separator.press("ArrowRight");
  await expect.poll(async () =>
    Number(await separator.getAttribute("aria-valuenow"))
  ).toBeGreaterThan(before);
  await separator.press("End");
  const widths = await taskReview.evaluate((review) => ({
    navigator: review.shadowRoot.querySelector(".task-review-navigator-pane").getBoundingClientRect().width,
    viewer: review.shadowRoot.querySelector(".task-review-viewer-pane").getBoundingClientRect().width,
  }));
  expect(widths.navigator).toBeGreaterThanOrEqual(220);
  expect(widths.viewer).toBeGreaterThanOrEqual(360);
});

test("remembers the review navigator width across reloads", { tag: "@desktop" }, async ({
  page,
}) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const separator = taskReview.getByRole("separator", {
    name: "Resize review navigator",
  });
  await expect(separator).toHaveAttribute("aria-valuenow", "320");
  await separator.focus();
  await separator.press("ArrowRight");
  await separator.press("ArrowRight");
  await expect(separator).toHaveAttribute("aria-valuenow", "368");

  await page.reload();
  await expect(separator).toHaveAttribute("aria-valuenow", "368");
  await expect
    .poll(() =>
      taskReview.evaluate((review) =>
        Math.round(
          review.shadowRoot.querySelector(".task-review-navigator-pane").getBoundingClientRect().width,
        ),
      ),
    )
    .toBe(368);
});

test("collapses the review navigator from the corner toggle only while a file is open", { tag: "@desktop" }, async ({
  page,
}) => {
  const { tasksPage, taskReview, taskScenario } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();

  const toggle = page.locator("caffold-task-workspace .task-workspace-side-pane-toggle");
  const navigator = taskReview.locator(".task-review-navigator-pane");
  const viewer = taskReview.locator(".task-review-viewer-pane");
  const separator = taskReview.getByRole("separator", {
    name: "Resize review navigator",
  });
  const title = page.locator("caffold-task-detail-summary .task-detail-heading h2");
  const stored = (kind) =>
    page.evaluate(
      (key) => window.localStorage.getItem(key),
      `caffold:pane-collapsed:${kind}`,
    );

  await expect(navigator).toBeVisible();
  await expect(toggle).toBeVisible();
  await expect(toggle).toBeDisabled();
  await expect(toggle).toHaveAccessibleName("Hide review navigator");
  const toggleBox = await toggle.boundingBox();
  const titleLeft = (await title.boundingBox()).x;
  expect(titleLeft).toBeGreaterThanOrEqual(toggleBox.x + toggleBox.width);

  await taskReview.locator('button[data-file-tree-relative-path="planner.rs"]').click();
  await expect(taskReview).toHaveAttribute("data-file-selected", "");
  await expect(toggle).toBeEnabled();
  expect((await title.boundingBox()).x).toBe(titleLeft);
  const chosenWidth = await separator.getAttribute("aria-valuenow");
  const fileUrl = page.url();

  await toggle.click();
  await expect(navigator).toBeHidden();
  await expect(separator).toBeHidden();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toHaveAccessibleName("Show review navigator");
  const [reviewBox, viewerBox] = await Promise.all([
    taskReview.locator(".task-review-layout").boundingBox(),
    viewer.boundingBox(),
  ]);
  expect(Math.abs(viewerBox.x - reviewBox.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(viewerBox.width - reviewBox.width)).toBeLessThanOrEqual(1);
  expect((await title.boundingBox()).x).toBe(titleLeft);
  expect(await stored("task-review")).toBe("true");
  expect(await stored("task-workspace")).toBeNull();
  await expect(taskReview.evaluate((review) =>
    review.actionHintScope().targets.map((target) => target.label)
  )).resolves.not.toContain("Resize review navigator");

  await page.reload();
  await expect(taskReview).toHaveAttribute("data-file-selected", "");
  await expect(navigator).toBeHidden();

  await page.goto(`/tasks/${taskScenario.taskId}/review`);
  await expect(navigator).toBeVisible();
  await expect(toggle).toBeDisabled();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");

  await page.goto(fileUrl);
  await expect(taskReview).toHaveAttribute("data-file-selected", "");
  await expect(navigator).toBeHidden();
  await toggle.click();
  await expect(navigator).toBeVisible();
  await expect(separator).toHaveAttribute("aria-valuenow", chosenWidth);
  expect(await stored("task-review")).toBe("false");
});

test("shows one pane on a phone, the drawer up to 1,060px, and both panes wider", { tag: "@desktop" }, async ({
  page,
}) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();

  const workspace = page.locator("caffold-task-workspace");
  const toggle = workspace.locator(".task-workspace-side-pane-toggle");
  const back = workspace.locator(".task-workspace-back");
  const navigator = taskReview.locator(".task-review-navigator-pane");
  const viewer = taskReview.locator(".task-review-viewer-pane");
  const strip = taskReview.locator("caffold-split-view .split-view-strip");

  await page.setViewportSize({ width: 700, height: 800 });
  await expect(navigator).toBeVisible();
  await expect(viewer).toBeVisible();
  await expect(strip).toBeHidden();
  await expect(back).toBeVisible();
  await expect(toggle).toBeHidden();

  await taskReview.locator('button[data-file-tree-relative-path="planner.rs"]').click();
  await expect(taskReview).toHaveAttribute("data-file-selected", "");
  await expect(back).toBeHidden();
  await expect(navigator).toBeHidden();
  await expect(strip).toBeVisible();
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await toggle.click();
  await expect(navigator).toBeVisible();
  await expect(viewer).toBeVisible();

  await page.setViewportSize({ width: 560, height: 800 });
  await expect(toggle).toBeHidden();
  await expect(strip).toBeHidden();
  await expect(navigator).toBeHidden();
  await expect(viewer).toBeVisible();

  await page.setViewportSize({ width: 561, height: 800 });
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(navigator).toBeHidden();
  await expect(strip).toBeVisible();

  await page.setViewportSize({ width: 1060, height: 800 });
  await expect(strip).toBeVisible();
  await expect(navigator).toBeHidden();

  await page.setViewportSize({ width: 1061, height: 800 });
  await expect(strip).toBeHidden();
  await expect(navigator).toBeVisible();
  await expect(toggle).toHaveAccessibleName("Hide review navigator");
});

test("folds the review navigator into a strip under the corner toggle while a file is open", { tag: "@foldable" }, async ({
  page,
}, testInfo) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const toggle = page.locator("caffold-task-workspace .task-workspace-side-pane-toggle");
  const navigator = taskReview.locator(".task-review-navigator-pane");
  const strip = taskReview.locator("caffold-split-view .split-view-strip");

  await expect(navigator).toBeVisible();
  await expect(strip).toBeHidden();
  await expect(toggle).toBeDisabled();
  await expect(taskReview.locator(".change-count")).toHaveText(/^\d+ changes$/);
  const changes = Number.parseInt(
    await taskReview.locator(".change-count").textContent(),
    10,
  );

  await taskReview.locator('button[data-file-tree-relative-path="planner.rs"]').click();
  await expect(taskReview).toHaveAttribute("data-file-selected", "");
  await expect(navigator).toBeHidden();
  await expect(strip).toBeVisible();
  await expect(strip).toHaveText(`Changes ${changes}`);
  await expect(strip).toHaveAccessibleName(
    `Show review navigator, Changes ${changes}`,
  );
  await expect(toggle).toBeEnabled();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toHaveAccessibleName("Show review navigator");
  await expect(taskReview.getByRole("button", { name: "Back to navigator" })).toBeHidden();

  const box = (locator) => locator.boundingBox();
  const [stripBox, chevronBox, toggleBox, titleBox, viewerBox, layoutBox, drawerBox] =
    await Promise.all([
      box(strip),
      box(taskReview.locator("caffold-split-view .split-view-strip-icon")),
      box(toggle),
      box(page.locator("caffold-task-detail-summary .task-detail-heading h2")),
      box(taskReview.locator(".task-review-viewer-pane")),
      box(taskReview.locator("caffold-split-view")),
      box(taskReview.locator("caffold-split-view .split-view-list")),
    ]);
  // The strip is the column the corner toggle stands in: its edge meets the
  // Task title above, and its chevron sits under the toggle. It is the edge
  // of the folded drawer.
  expect(Math.abs(stripBox.x + stripBox.width - titleBox.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(
    drawerBox.x + drawerBox.width - (stripBox.x + stripBox.width),
  )).toBeLessThanOrEqual(1);
  expect(Math.abs(
    chevronBox.x + chevronBox.width / 2 - (toggleBox.x + toggleBox.width / 2),
  )).toBeLessThanOrEqual(1);
  expect(Math.abs(viewerBox.x - (stripBox.x + stripBox.width))).toBeLessThanOrEqual(1);
  expect(Math.abs(
    viewerBox.x + viewerBox.width - (layoutBox.x + layoutBox.width),
  )).toBeLessThanOrEqual(1);

  await strip.click();
  await taskReview.getByRole("button", { name: "Files", exact: true }).click();
  await expect(taskReview.locator(".task-review-navigator-pane")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(strip).toHaveText("Files");
  await expect(strip).toHaveAccessibleName("Show review navigator, Files");
  const label = strip.locator(".split-view-strip-label");
  const lastLetterOffset = () => label.evaluate((element) => {
    const text = document.createTreeWalker(element, NodeFilter.SHOW_TEXT).nextNode();
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 1);
    const firstTop = range.getBoundingClientRect().top;
    range.setStart(text, text.length - 1);
    range.setEnd(text, text.length);
    return range.getBoundingClientRect().top - firstTop;
  });
  expect(await lastLetterOffset()).toBeLessThan(0);

  await setPageDisplayLocale(page, "ko");
  await expect(label).toHaveText("파일");
  await expect(strip).toHaveAccessibleName("리뷰 탐색기 표시, 파일");
  expect(await lastLetterOffset()).toBeGreaterThan(0);

  await setPageDisplayLocale(page, "ja");
  await expect(label).toHaveText("ファイル");
  await expect(strip).toHaveAccessibleName("レビューナビゲーターを表示, ファイル");
  await expect(taskReview.locator(".viewer-subtitle")).toHaveText("変更 · HEAD と比較");
  expect(await lastLetterOffset()).toBeGreaterThan(0);
  await captureReviewScreenshot(page, testInfo, "review-strip-ja");

  await setPageDisplayLocale(page, "es");
  await expect(label).toHaveText("Archivos");
  await expect(strip).toHaveAccessibleName("Mostrar panel de revisión, Archivos");
  await expect(taskReview.locator(".viewer-subtitle")).toHaveText("Modificado · respecto a HEAD");
  expect(await lastLetterOffset()).toBeLessThan(0);
  await captureReviewScreenshot(page, testInfo, "review-strip-es");

  await setPageDisplayLocale(page, "zh-Hans");
  await expect(label).toHaveText("文件");
  await expect(lastLetterOffset()).resolves.toBeGreaterThan(0);
  await captureReviewScreenshot(page, testInfo, "review-strip-zh-hans");

  await setPageDisplayLocale(page, "zh-Hant");
  await expect(label).toHaveText("檔案");
  await expect(lastLetterOffset()).resolves.toBeGreaterThan(0);
  await captureReviewScreenshot(page, testInfo, "review-strip-zh-hant");
});

test("opens the folded review navigator over the file and closes it after a choice", { tag: "@foldable" }, async ({
  page,
}) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const toggle = page.locator("caffold-task-workspace .task-workspace-side-pane-toggle");
  const navigator = taskReview.locator(".task-review-navigator-pane");
  const viewer = taskReview.locator(".task-review-viewer-pane");
  const strip = taskReview.locator("caffold-split-view .split-view-strip");
  const drawer = taskReview.locator("caffold-split-view .split-view-list");
  const dim = taskReview.locator("caffold-split-view .split-view-dim");
  const separator = taskReview.getByRole("separator", {
    name: "Resize review navigator",
  });

  await taskReview.locator('button[data-file-tree-relative-path="planner.rs"]').click();
  await expect(strip).toBeVisible();
  const closedViewer = await viewer.boundingBox();

  await strip.click();
  await expect(navigator).toBeVisible();
  await expect(dim).toBeVisible();
  await expect(separator).toBeVisible();
  await expect(drawer).toBeFocused();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(toggle).toHaveAccessibleName("Hide review navigator");
  // The drawer covers the file; the file keeps its place and its lines.
  expect(await viewer.boundingBox()).toEqual(closedViewer);

  await page.keyboard.press("Escape");
  await expect(navigator).toBeHidden();
  await expect(strip).toBeFocused();

  await toggle.click();
  await expect(navigator).toBeVisible();
  const dimBox = await dim.boundingBox();
  await dim.click({ position: { x: dimBox.width - 24, y: dimBox.height / 2 } });
  await expect(navigator).toBeHidden();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");

  await toggle.click();
  await expect(navigator).toBeVisible();
  await taskReview.locator('button[data-file-tree-relative-path="lib.rs"]').click();
  await expect(navigator).toBeHidden();
  await expect(taskReview.locator('button[data-file-tree-relative-path="lib.rs"]'))
    .toHaveAttribute("aria-current", "true");
  await expect(page).toHaveURL(/lib\.rs/);

  await strip.click();
  await expect(navigator).toBeVisible();
  await page.reload();
  await expect(taskReview).toHaveAttribute("data-file-selected", "");
  await expect(strip).toBeVisible();
  await expect(navigator).toBeHidden();

  await toggle.click();
  await expect(navigator).toBeVisible();
  await page.setViewportSize({ width: 1100, height: page.viewportSize().height });
  await expect(strip).toBeHidden();
  await expect(navigator).toBeVisible();
  await expect(dim).toBeHidden();
  await expect(toggle).toHaveAccessibleName("Hide review navigator");
});

test("keeps the drawer between 320px and 70% of Review and the chosen width for side by side", { tag: "@foldable" }, async ({
  page,
}) => {
  const { tasksPage, taskReview, taskScenario } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const navigator = taskReview.locator(".task-review-navigator-pane");
  const strip = taskReview.locator("caffold-split-view .split-view-strip");
  const separator = taskReview.getByRole("separator", {
    name: "Resize review navigator",
  });
  const openDrawer = async () => {
    await strip.click();
    await expect(navigator).toBeVisible();
  };

  await separator.focus();
  await separator.press("Home");
  await expect(separator).toHaveAttribute("aria-valuenow", "220");

  await taskReview.locator('button[data-file-tree-relative-path="planner.rs"]').click();
  await expect(page).toHaveURL(/planner\.rs/);
  const fileUrl = page.url();
  await openDrawer();
  await expect(separator).toHaveAttribute("aria-valuemin", "320");
  await expect(separator).toHaveAttribute("aria-valuenow", "320");

  await page.goto(`/tasks/${taskScenario.taskId}/review`);
  await expect(navigator).toBeVisible();
  await expect(separator).toHaveAttribute("aria-valuemin", "220");
  await expect(separator).toHaveAttribute("aria-valuenow", "220");

  await page.goto(fileUrl);
  await openDrawer();
  const reviewWidth = (await taskReview.locator("caffold-split-view").boundingBox()).width;
  await separator.focus();
  await separator.press("End");
  await expect(separator).toHaveAttribute(
    "aria-valuenow",
    `${Math.round(reviewWidth * 0.7)}`,
  );
  await expect.poll(async () => Math.round((await navigator.boundingBox()).width))
    .toBe(Math.round(reviewWidth * 0.7));
  await separator.press("Home");
  await expect(separator).toHaveAttribute("aria-valuenow", "320");
  await expect(navigator).toBeVisible();
});

test("offers the folded strip as an Action Hint on its chevron and only the drawer while it is open", { tag: "@foldable" }, async ({
  page,
}) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const navigator = taskReview.locator(".task-review-navigator-pane");
  await expect(taskReview.locator(".change-count")).toHaveText(/^\d+ changes$/);
  const changes = Number.parseInt(
    await taskReview.locator(".change-count").textContent(),
    10,
  );
  const stripName = `Show review navigator, Changes ${changes}`;
  const labels = () =>
    taskReview.evaluate((review) =>
      review.actionHintScope().targets.map((target) => target.label)
    );

  await taskReview.locator('button[data-file-tree-relative-path="planner.rs"]').click();
  await expect(taskReview.getByRole("button", { name: "Wrap code lines" })).toBeVisible();
  await expect.poll(labels).toContain(stripName);
  expect(await labels()).toContain("Wrap code lines");
  expect(await labels()).not.toContain("Resize review navigator");

  const dialog = await enterActionHints(page);
  const badge = dialog.getByLabel(stripName);
  await expect(badge).toBeVisible();
  const [badgeBox, chevronBox] = await Promise.all([
    badge.boundingBox(),
    taskReview.locator("caffold-split-view .split-view-strip-icon").boundingBox(),
  ]);
  expect(Math.abs(badgeBox.y - chevronBox.y)).toBeLessThanOrEqual(1);
  await page.keyboard.type(
    (await badge.getAttribute("data-action-hint-code")).toLowerCase(),
  );
  await expect(navigator).toBeVisible();

  await expect.poll(labels).toContain("Resize review navigator");
  const open = await labels();
  expect(open).not.toContain(stripName);
  expect(open).not.toContain("Wrap code lines");
});

test("slides the drawer out from the strip unless the person asked for less motion", { tag: "@foldable" }, async ({
  page,
}) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const navigator = taskReview.locator(".task-review-navigator-pane");
  const toggle = page.locator("caffold-task-workspace .task-workspace-side-pane-toggle");
  const strip = taskReview.locator("caffold-split-view .split-view-strip");
  // The press sets the motion at once, so it is read in the same task.
  const open = (point = null) =>
    taskReview.locator("caffold-split-view").evaluate((split, point) => {
      const root = split.shadowRoot;
      root.querySelector(".split-view-strip").click();
      const drawer = getComputedStyle(root.querySelector(".split-view-list"));
      const strip = getComputedStyle(root.querySelector(".split-view-strip"));
      return {
        drawer: drawer.transitionDuration,
        strip: strip.transitionDuration,
        stripDelay: strip.transitionDelay,
        ...(point && {
          stripOnTop: Boolean(
            root.elementFromPoint(point.x, point.y)?.closest(".split-view-strip"),
          ),
        }),
      };
    }, point);

  // The drawer keeps its own layer folded and open, so no slide ends by
  // changing layers.
  const drawerLayer = () =>
    taskReview.locator("caffold-split-view").evaluate((split) =>
      getComputedStyle(split.shadowRoot.querySelector(".split-view-list")).willChange);

  await taskReview.locator('button[data-file-tree-relative-path="planner.rs"]').click();
  await expect(strip).toBeVisible();
  expect(await drawerLayer()).toBe("transform");
  const stripBox = await strip.boundingBox();
  // The drawer moves for 0.15s; the strip fades in its first half, still
  // covering the list's header controls as the drawer starts out.
  expect(await open({ x: stripBox.x + stripBox.width / 2, y: stripBox.y + 16 }))
    .toEqual({
      drawer: "0.15s",
      strip: "0.075s, 0s",
      stripDelay: "0s, 0.075s",
      stripOnTop: true,
    });
  await expect(navigator).toBeVisible();
  expect(await drawerLayer()).toBe("transform");
  await toggle.click();
  await expect(navigator).toBeHidden();

  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await open()).toEqual({
    drawer: "0s",
    strip: "0s, 0s",
    stripDelay: "0s, 0s",
  });
});

test("shades the whole file beside the folded strip and dims all of it under the open drawer", { tag: "@foldable" }, async ({
  page,
}) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await taskReview.locator('button[data-file-tree-relative-path="planner.rs"]').click();
  const strip = taskReview.locator("caffold-split-view .split-view-strip");
  const lineNumbers = taskReview.locator("caffold-diff-viewer .diff-gutter").first();
  const diff = taskReview.getByRole("button", { name: "Diff", exact: true });
  await expect(lineNumbers).toBeVisible();

  const colors = async (points) => {
    const screenshot = await page.screenshot({
      animations: "disabled",
      caret: "hide",
      scale: "css",
    });
    return page.evaluate(async ({ base64, points }) => {
      const bitmap = await createImageBitmap(
        new Blob([Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))]),
      );
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext("2d");
      context.drawImage(bitmap, 0, 0);
      return points.map(([x, y]) => [
        ...context.getImageData(Math.floor(x), Math.floor(y), 1, 1).data.slice(0, 3),
      ]);
    }, { base64: screenshot.toString("base64"), points });
  };

  const darkening = (shaded, plain) =>
    plain.reduce((sum, channel, index) => sum + channel - shaded[index], 0);

  // The strip's shadow falls on a line's numbers as on the space below them.
  const [stripBox, lineBox, diffBox] = await Promise.all([
    strip.boundingBox(),
    lineNumbers.boundingBox(),
    diff.boundingBox(),
  ]);
  const edge = stripBox.x + stripBox.width;
  const inDiff = [diffBox.x + 6, diffBox.y + diffBox.height / 2];
  const [besideStrip, awayFromStrip, closed] = await colors([
    [edge + 2, lineBox.y + 1],
    [edge + 24, lineBox.y + 1],
    inDiff,
  ]);
  expect(darkening(besideStrip, awayFromStrip)).toBeGreaterThan(9);

  // The open drawer's dim covers the file's own controls as well.
  await strip.click();
  await expect(taskReview.locator(".task-review-navigator-pane")).toBeVisible();
  const [dimmed] = await colors([inDiff]);
  expect(darkening(dimmed, closed)).toBeGreaterThan(20);
});

test("gives a phone's diff one number for each line that scrolls with the code, and keeps both in place on a wider screen", { tag: ["@foldable", "@phone"] }, async ({
  page,
}, testInfo) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await taskReview
    .locator('caffold-git-diff-changes-tree button[data-file-tree-relative-path="planner.rs"]')
    .click();
  const diff = taskReview.locator("caffold-diff-viewer");
  await expect(diff.locator(".diff-row-added").first()).toBeVisible();

  const numbers = await diff.evaluate((viewer) => {
    const root = viewer.shadowRoot;
    const gutter = root.querySelector(".diff-row-added .diff-gutter");
    return {
      viewerWidth: root.querySelector(".diff-lines").clientWidth,
      position: getComputedStyle(gutter).position,
      shown: [...gutter.querySelectorAll(".diff-old-line, .diff-new-line")].filter(
        (number) => getComputedStyle(number).display !== "none",
      ).length,
    };
  });
  if (testInfo.project.name === "phone") {
    expect(numbers.viewerWidth).toBeLessThanOrEqual(520);
    expect(numbers).toMatchObject({ position: "relative", shown: 1 });
  } else {
    expect(numbers.viewerWidth).toBeGreaterThan(520);
    expect(numbers).toMatchObject({ position: "sticky", shown: 2 });
  }
});

test("draws the shared separator as the pane line with a centered handle and a 3px highlight", { tag: "@desktop" }, async ({
  page,
}, testInfo) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const separator = taskReview.getByRole("separator", {
    name: "Resize review navigator",
  });
  await expect(separator).toBeVisible();

  const split = await taskReview.evaluate((review) => {
    const layout = review.shadowRoot.querySelector(".task-review-layout").getBoundingClientRect();
    const navigator = review.shadowRoot.querySelector(".task-review-navigator-pane").getBoundingClientRect();
    const viewer = review.shadowRoot.querySelector(".task-review-viewer-pane").getBoundingClientRect();
    const resizer = review.shadowRoot
      .querySelector("caffold-split-view")
      .shadowRoot.querySelector("caffold-pane-resizer");
    const bounds = resizer.getBoundingClientRect();
    const center = bounds.left + bounds.width / 2;
    const middle = bounds.top + bounds.height / 2;
    const handle = resizer.shadowRoot.querySelector(".pane-resizer-handle");
    const handleBounds = handle.getBoundingClientRect();
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.color = "var(--border-strong)";
    const idleHandleExpected = getComputedStyle(probe).color;
    probe.remove();
    return {
      layoutWidth: layout.width,
      panesWidth: navigator.width + viewer.width,
      navigatorEnd: navigator.right,
      separatorCenter: center,
      separatorMiddle: middle,
      hitsSeparator: resizer.contains(
        resizer.getRootNode().elementFromPoint(center, middle),
      ),
      idleHighlight: getComputedStyle(resizer, "::after").backgroundColor,
      handleCenterX: handleBounds.left + handleBounds.width / 2,
      handleCenterY: handleBounds.top + handleBounds.height / 2,
      handleWidth: handleBounds.width,
      handleHeight: handleBounds.height,
      rootFontSize: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
      idleHandle: getComputedStyle(handle).backgroundColor,
      idleHandleExpected,
    };
  });
  expect(split.panesWidth).toBeCloseTo(split.layoutWidth, 0);
  expect(split.separatorCenter).toBeCloseTo(split.navigatorEnd, 0);
  expect(split.hitsSeparator).toBe(true);
  expect(split.idleHighlight).toBe("rgba(0, 0, 0, 0)");
  expect(split.handleWidth).toBe(5);
  expect(split.handleHeight).toBeCloseTo(split.rootFontSize * 1.5, 1);
  expect(split.handleCenterX).toBeCloseTo(split.navigatorEnd - 0.5, 1);
  expect(split.handleCenterY).toBeCloseTo(split.separatorMiddle, 0);
  expect(split.idleHandle).toBe(split.idleHandleExpected);

  await separator.hover();
  const highlight = await separator.evaluate((resizer) => {
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.color = "var(--resizer-hover-bg)";
    const expected = getComputedStyle(probe).color;
    probe.remove();
    const line = getComputedStyle(resizer, "::after");
    const handle = getComputedStyle(resizer.shadowRoot.querySelector(".pane-resizer-handle"));
    return {
      width: line.width,
      color: line.backgroundColor,
      handleColor: handle.backgroundColor,
      expected,
    };
  });
  expect(highlight.width).toBe("3px");
  expect(highlight.color).toBe(highlight.expected);
  expect(highlight.handleColor).toBe(highlight.expected);
  await captureReviewScreenshot(page, testInfo, "tasks-review-separator-highlight");
});

test("gives the shared separator handle the Interface touch target", { tag: ["@desktop", "@foldable"] }, async ({
  page,
}, testInfo) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await expect(taskReview.getByRole("separator", {
    name: "Resize review navigator",
  })).toBeVisible();

  const touch = await taskReview.evaluate((review) => {
    const resizer = review.shadowRoot
      .querySelector("caffold-split-view")
      .shadowRoot.querySelector("caffold-pane-resizer");
    const handle = resizer.shadowRoot.querySelector(".pane-resizer-handle").getBoundingClientRect();
    const centerX = handle.left + handle.width / 2;
    const centerY = handle.top + handle.height / 2;
    const hits = (dx, dy) =>
      resizer.contains(
        resizer.getRootNode().elementFromPoint(centerX + dx, centerY + dy),
      );
    return {
      targetFloor: Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue("--interface-target-floor"),
      ) || 0,
      withinTouchFloor: [hits(-18, 0), hits(18, 0), hits(-18, -18), hits(18, 18)],
      beyondTouchFloor: [hits(-18, -22), hits(18, 22)],
    };
  });
  expect(touch.targetFloor).toBe(testInfo.project.name === "desktop" ? 0 : 40);
  expect(touch.withinTouchFloor).toEqual(Array(4).fill(touch.targetFloor === 40));
  expect(touch.beyondTouchFloor).toEqual([false, false]);
  await captureReviewScreenshot(page, testInfo, "tasks-review-separator-handle");
});

test("keeps the shared separator unlit on touch unless a drag holds it", { tag: "@foldable" }, async ({
  page,
  context,
}) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const separator = taskReview.getByRole("separator", {
    name: "Resize review navigator",
  });
  await expect(separator).toBeVisible();
  expect(await page.evaluate(() => matchMedia("(hover: hover)").matches)).toBe(false);

  const colors = await separator.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.color = "var(--resizer-hover-bg)";
    const active = getComputedStyle(probe).color;
    probe.style.color = "var(--border-strong)";
    const idle = getComputedStyle(probe).color;
    probe.remove();
    return { active, idle };
  });
  const lit = { line: colors.active, handle: colors.active };
  const unlit = { line: "rgba(0, 0, 0, 0)", handle: colors.idle };
  const highlight = () =>
    separator.evaluate((resizer) => ({
      line: getComputedStyle(resizer, "::after").backgroundColor,
      handle: getComputedStyle(
        resizer.shadowRoot.querySelector(".pane-resizer-handle"),
      ).backgroundColor,
    }));

  const handle = await separator.locator(":scope > .pane-resizer-handle").boundingBox();
  const x = handle.x + handle.width / 2;
  const y = handle.y + handle.height / 2;

  // A touch screen keeps :hover on whatever a tap landed on; the mouse sets that
  // state directly instead of depending on how a browser synthesizes a tap.
  await page.mouse.move(x, y);
  await expect
    .poll(() => separator.evaluate((resizer) => resizer.matches(":hover")))
    .toBe(true);
  expect(await highlight()).toEqual(unlit);

  const devtools = await context.newCDPSession(page);
  const touch = (type, touchPoints) =>
    devtools.send("Input.dispatchTouchEvent", { type, touchPoints });
  await touch("touchStart", [{ x, y }]);
  await touch("touchMove", [{ x: x + 24, y }]);
  await expect.poll(highlight).toEqual(lit);
  await touch("touchEnd", []);
  await expect.poll(highlight).toEqual(unlit);
});

test("keeps Review reflowed at the appearance extremes", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await taskReview.locator('button[data-file-tree-relative-path="planner.rs"]').click();

  const settingsModule = await importPageModule(page, "/assets/settings.js");
  for (const settings of [
    { interfaceScalePercent: 90, conversationTextPx: 11, codeTextPx: 8 },
    { interfaceScalePercent: 120, conversationTextPx: 24, codeTextPx: 24 },
  ]) {
    await settingsModule.evaluate((module, appearance) => {
      for (const [name, value] of Object.entries(appearance)) {
        module.setAppearanceRangeSetting(name, value);
      }
    }, settings);
    const layout = await taskReview.evaluate((review, modeSwitch) => {
      const viewer = review.shadowRoot.querySelector(".task-review-viewer-pane");
      const code = review
        .shadowRoot.querySelector("caffold-review-selected-file")
        .shadowRoot.querySelector("caffold-review-file-viewer")
        ?.shadowRoot.querySelector("caffold-diff-viewer")
        ?.shadowRoot.querySelector(".diff-code");
      // The shown list's Changes and Files, and the file's representations.
      const paneControls = [
        ...review.shadowRoot.querySelectorAll('caffold-segmented-control[data-review-axis="navigator"]'),
        ...(review
          .shadowRoot.querySelector("caffold-review-selected-file")
          .shadowRoot.querySelector("caffold-review-file-viewer")
          ?.shadowRoot.querySelectorAll(".viewer-change-control") ?? []),
      ].filter((control) => control.getClientRects().length > 0);
      return {
        paneControlCount: paneControls.length,
        overflow: review.scrollWidth > review.clientWidth,
        modeSwitchOverflow: modeSwitch.scrollWidth > modeSwitch.clientWidth,
        viewerOverflow: viewer.scrollWidth > viewer.clientWidth,
        codeFontSize: code ? getComputedStyle(code).fontSize : null,
        selectedInsets: paneControls.flatMap((control) => [
          ...control.shadowRoot.querySelectorAll('button[aria-pressed="true"] > span'),
        ].map((selected) => {
          const group = control.getBoundingClientRect();
          const visual = selected.getBoundingClientRect();
          return {
            bottom: group.bottom - visual.bottom,
            top: visual.top - group.top,
          };
        })),
        truncatedAxisLabels: paneControls
          .flatMap((control) => [...control.shadowRoot.querySelectorAll("button > span")])
          .filter((label) => label.scrollWidth > label.clientWidth)
          .map((label) => label.textContent.trim()),
      };
    }, await page.locator("caffold-segmented-control[data-detail-view-switch]").elementHandle());
    expect(layout.paneControlCount).toBeGreaterThan(0);
    expect(layout.overflow).toBe(false);
    expect(layout.modeSwitchOverflow).toBe(false);
    expect(layout.viewerOverflow).toBe(false);
    expect(layout.codeFontSize).toBe(`${settings.codeTextPx}px`);
    expect(layout.truncatedAxisLabels).toEqual([]);
    for (const inset of layout.selectedInsets) {
      expect(inset.top).toBeGreaterThanOrEqual(0);
      expect(inset.bottom).toBeGreaterThanOrEqual(0);
      expect(inset.top).toBeLessThanOrEqual(2);
      expect(inset.bottom).toBeLessThanOrEqual(2);
    }
    if (settings.interfaceScalePercent === 120) {
      await captureReviewScreenshot(page, testInfo, "tasks-review-appearance-max");
    }
  }
});

test("keeps compact Task segments pixel-aligned on Retina displays", { tag: "@all-viewports" }, async ({
  baseURL,
  browser,
}, testInfo) => {
  const viewportByProject = {
    desktop: { width: 1280, height: 800 },
    foldable: { width: 933, height: 704 },
    phone: { width: 390, height: 844 },
  };
  const isMobile = testInfo.project.name !== "desktop";
  const context = await browser.newContext({
    baseURL,
    deviceScaleFactor: 2,
    hasTouch: isMobile,
    isMobile,
    viewport: viewportByProject[testInfo.project.name],
  });
  const page = await context.newPage();
  const misalignedSegments = [];

  try {
    await installBrowserDefaults(page);
    const { tasksPage } = await openCompletedTaskForReview(page);
    await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();

    const settingsModule = await importPageModule(page, "/assets/settings.js");
    for (const interfaceScalePercent of [90, 100, 105, 120]) {
      await settingsModule.evaluate((settings, value) => {
        settings.setAppearanceRangeSetting("interfaceScalePercent", value);
      }, interfaceScalePercent);
      // The switches sit in the roots of the screens that draw them.
      const { devicePixelRatio, segments } = await page.locator("caffold-segmented-control").evaluateAll((groups) => ({
        devicePixelRatio: window.devicePixelRatio,
        segments: groups
          .filter((group) => group.getClientRects().length > 0)
          .map((group) => {
            const button = group.shadowRoot.querySelector('button[aria-pressed="true"]');
            const selected = button.querySelector("span");
            const groupBounds = group.getBoundingClientRect();
            const buttonBounds = button.getBoundingClientRect();
            const selectedBounds = selected.getBoundingClientRect();
            return {
              bottomInsetPx: Math.round(
                (groupBounds.bottom - selectedBounds.bottom) * window.devicePixelRatio,
              ),
              buttonBottomInsetPx: Math.round(
                (groupBounds.bottom - buttonBounds.bottom) * window.devicePixelRatio,
              ),
              buttonTopInsetPx: Math.round(
                (buttonBounds.top - groupBounds.top) * window.devicePixelRatio,
              ),
              group: group.className,
              leftInsetPx: Math.round(
                (selectedBounds.left - buttonBounds.left) * window.devicePixelRatio,
              ),
              rightInsetPx: Math.round(
                (buttonBounds.right - selectedBounds.right) * window.devicePixelRatio,
              ),
              topInsetPx: Math.round(
                (selectedBounds.top - groupBounds.top) * window.devicePixelRatio,
              ),
            };
          }),
      }));
      expect(devicePixelRatio).toBe(2);
      for (const segment of segments) {
        expect(segment.topInsetPx).toBeGreaterThanOrEqual(0);
        expect(segment.bottomInsetPx).toBeGreaterThanOrEqual(0);
        if (
          Math.abs(segment.topInsetPx - segment.bottomInsetPx) > 1 ||
          segment.leftInsetPx > 1 ||
          segment.rightInsetPx > 1
        ) {
          misalignedSegments.push({ interfaceScalePercent, ...segment });
        }
      }
      if (interfaceScalePercent === 100) {
        await captureReviewScreenshot(
          page,
          testInfo,
          "tasks-review-retina",
        );
      }
    }
    expect(misalignedSegments).toEqual([]);
  } finally {
    await context.close();
  }
});

test("reflows Review at a desktop 200 percent effective viewport", { tag: "@desktop" }, async ({
  page,
}, testInfo) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await page.setViewportSize({ width: 640, height: 400 });

  const modeSwitch = await page
    .locator("caffold-segmented-control[data-detail-view-switch]")
    .elementHandle();
  const measure = () => taskReview.evaluate((review, modeSwitch) => ({
    overflow: review.scrollWidth > review.clientWidth,
    modeSwitchOverflow: modeSwitch.scrollWidth > modeSwitch.clientWidth,
    navigatorWidth: review
      .shadowRoot.querySelector(".task-review-navigator-pane")
      .getBoundingClientRect().width,
    viewerWidth: review
      .shadowRoot.querySelector(".task-review-viewer-pane")
      .getBoundingClientRect().width,
  }), modeSwitch);

  // The pane resizer fits the navigator to the new width when its observer
  // sees the resize, a frame after it.
  await expect.poll(async () => (await measure()).viewerWidth).toBeGreaterThanOrEqual(360);
  const layout = await measure();
  expect(layout.overflow).toBe(false);
  expect(layout.modeSwitchOverflow).toBe(false);
  expect(layout.navigatorWidth).toBeGreaterThanOrEqual(220);
  expect(layout.viewerWidth).toBeGreaterThanOrEqual(360);
});
