import { expect, test } from "@playwright/test";
import {
  actionHintBadgePresentation,
  actionHintDialog,
  enterActionHints,
  waitForActionHintTarget,
  workspaceTargets,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { setPageDisplayLocale } from "../support/display-locale.js";
import { importPageModule } from "../support/page-modules.js";
import { elementHandles } from "../support/element-handles.js";
import {
  floatingConversationRoom,
  openCompletedTaskForReview,
  selectTaskReviewScope,
} from "../support/task-review-test.js";
import {
  captureReviewScreenshot,
  stabilizeDynamicText,
} from "../support/task-fixtures.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

test("keeps the selected Review file identity stable while content loads", { tag: "@server-changes" }, async ({
  page,
}) => {
  const { reviewScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();

  const changes = taskReview.locator("caffold-git-diff-changes-tree");
  const viewer = taskReview.locator("caffold-review-file-viewer");
  const releaseDiff = reviewScenario.holdDiff();
  try {
    await changes.locator('button[data-file-tree-relative-path="planner.rs"]').click();
    await expect(viewer.locator("caffold-loading-text")).toHaveText("Loading file...");
    await expect(viewer.locator(".viewer-title-block h2")).toHaveText("planner.rs");
    await expect(viewer.locator(".viewer-subtitle")).toHaveText(
      "Modified · vs HEAD",
    );
    await expect(viewer.locator(".viewer-line-stats")).toHaveCount(0);
  } finally {
    releaseDiff();
  }
  await expect(viewer.locator("caffold-diff-viewer")).toContainText(
    "new planner behavior",
  );
  await expect(viewer.locator(".viewer-title-block h2")).toHaveText("planner.rs");
  await expect(viewer.locator(".viewer-subtitle")).toHaveText(
    "Modified · vs HEAD",
  );
  await expect(viewer.locator(".viewer-line-stats")).toHaveAttribute(
    "aria-label",
    "2 additions and 1 deletions",
  );

  const releaseFile = Promise.withResolvers();
  await page.route(/\/api\/file(?:\?|$)/, async (route) => {
    await releaseFile.promise;
    await route.continue();
  });
  try {
    await taskReview.getByRole("button", { name: "Source", exact: true }).click();
    await expect(viewer.locator("caffold-loading-text")).toHaveText("Loading file...");
    await expect(viewer.locator(".viewer-title-block h2")).toHaveText("planner.rs");
    await expect(viewer.locator(".viewer-subtitle")).toHaveCount(0);
  } finally {
    releaseFile.resolve();
  }
  await expect(viewer.locator("caffold-code-viewer")).toContainText("planner");
  await expect(viewer.locator(".viewer-title-block h2")).toHaveText("planner.rs");
  await expect(viewer.locator(".viewer-subtitle")).toHaveCount(0);
});

test("names what each scope's diff compares with", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  const viewer = taskReview.locator("caffold-review-file-viewer");
  const subtitle = viewer.locator(".viewer-subtitle");
  const comparedWith = viewer.locator('.file-details-popover [data-file-details-fact="diff"] dd');

  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await taskReview
    .locator('caffold-git-diff-changes-tree button[data-file-tree-relative-path="planner.rs"]')
    .click();
  await expect(viewer.locator("caffold-diff-viewer")).toContainText("new planner behavior");
  await expect(subtitle).toHaveText("Modified · vs HEAD");
  await viewer.locator(".file-details-button").click();
  await expect(comparedWith).toHaveText("vs HEAD");
  const details = viewer.locator(".file-details-popover");
  const facts = details.locator("dd");
  await expect(facts).toHaveText(["Rust", /\d+ (B|KB)/, /\d{4}/, "vs HEAD"]);
  await expect(details.locator("a[download]")).toHaveAttribute("download", "planner.rs");
  const current = (await facts.allTextContents()).slice(0, 3);
  await page.keyboard.press("Escape");

  // origin/main is named in full, as the comparison base list names it.
  await selectTaskReviewScope(tasksPage, "branch");
  await expect(viewer.locator("caffold-diff-viewer")).toContainText("new branch behavior");
  await expect(subtitle).toHaveText("Modified · vs origin/main");
  await viewer.locator(".file-details-button").click();
  await expect(comparedWith).toHaveText("vs origin/main");
  await expect(facts).toHaveText([...current, "vs origin/main"]);
  await page.keyboard.press("Escape");
  await viewer.getByRole("button", { name: "Source", exact: true }).click();
  await expect(viewer.locator("caffold-code-viewer")).toContainText("planner source");
  await viewer.locator(".file-details-button").click();
  await expect(facts).toHaveText([...current, "vs origin/main"]);
});

test("normalizes and compacts shared file-tree statuses", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const { reviewScenario, tasksPage, taskReview } = await openCompletedTaskForReview(page, {
    configureReview(review) {
      review.edgeCaseFiles = true;
    },
  });
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();

  const changes = taskReview.locator("caffold-git-diff-changes-tree");
  const expected = [
    ["planner.rs", "M", "modified", "Modified"],
    ["deleted.rs", "D", "deleted", "Deleted"],
    ["untracked.rs", "A", "added", "Added"],
    ["staged.rs", "M", "modified", "Modified"],
    ["mixed-modified.rs", "M", "modified", "Modified"],
    ["added-modified.rs", "A", "added", "Added"],
    ["renamed.rs", "R", "renamed", "Renamed"],
    ["conflicted.rs", "U", "unmerged", "Unmerged"],
    ["unknown.rs", "?", "unknown", "Unknown"],
  ];
  for (const [path, code, tone, label] of expected) {
    const entry = changes.locator(
      `button[data-file-tree-relative-path="${path}"]`,
    );
    await expect(entry).toHaveCount(1);
    await expect(entry).toHaveAttribute("data-file-tree-status", code);
    await expect(entry).toHaveAttribute("data-file-tree-status-tone", tone);
    await expect(entry.locator(".file-tree-status-code")).toHaveText(code);
    await expect(entry).toHaveAttribute("aria-label", new RegExp(`^${label}\\.`));
  }

  for (const path of ["mixed-modified.rs", "added-modified.rs"]) {
    await expect(
      changes.locator(`button[data-file-tree-relative-path="${path}"]`),
    ).toHaveAttribute("data-file-tree-key", /^unstaged:file:/);
  }
  const renderedCodes = await changes
    .locator(".file-tree-status-code")
    .allTextContents();
  expect(
    renderedCodes.filter(Boolean).every((code) => Array.from(code).length === 1),
  ).toBe(true);
  expect(renderedCodes).not.toEqual(
    expect.arrayContaining([" M", "M ", "MM", "AM", "??"]),
  );

  const geometry = await changes.evaluate((changesTree) => {
    const tree = changesTree.shadowRoot.querySelector("caffold-file-tree");
    const entry = tree.shadowRoot.querySelector(
      'button[data-file-tree-relative-path="planner.rs"]',
    );
    const directory = tree.shadowRoot.querySelector(
      'button[data-file-tree-path="tests"]',
    );
    const nested = tree.shadowRoot.querySelector(
      'button[data-file-tree-relative-path="tests/planner.rs"]',
    );
    const status = entry.querySelector(".file-tree-status-code");
    const label = entry.querySelector(".file-tree-node-label");
    const icon = entry.querySelector(".file-tree-icon");
    const name = entry.querySelector(".file-tree-name");
    const statusRect = status.getBoundingClientRect();
    const labelRect = label.getBoundingClientRect();
    const iconRect = icon.getBoundingClientRect();
    const nameRect = name.getBoundingClientRect();

    const statusColors = {};
    for (const [tone, token] of [
      ["added", "--file-status-added-fg"],
      ["modified", "--file-status-modified-fg"],
      ["deleted", "--file-status-deleted-fg"],
      ["renamed", "--file-status-renamed-fg"],
      ["unmerged", "--file-status-unmerged-fg"],
      ["unknown", "--file-status-unknown-fg"],
    ]) {
      const statusElement = tree.shadowRoot.querySelector(
        `.file-tree-entry[data-file-tree-status-tone="${tone}"] .file-tree-status-code`,
      );
      const probe = document.createElement("span");
      probe.style.color = `var(${token})`;
      tree.shadowRoot.append(probe);
      statusColors[tone] = {
        actual: getComputedStyle(statusElement).color,
        expected: getComputedStyle(probe).color,
      };
      probe.remove();
    }

    return {
      statusColumn: tree.dataset.statusColumn,
      statusWidth: statusRect.width,
      statusGap: labelRect.left - statusRect.right,
      iconSlotWidth: iconRect.width,
      iconNameGap: nameRect.left - iconRect.right,
      recoveredWidth:
        iconRect.width + (nameRect.left - iconRect.right) -
        statusRect.width - (labelRect.left - statusRect.right),
      rootIconAlignment: Math.abs(
        iconRect.left -
          directory.querySelector(".file-tree-icon").getBoundingClientRect().left,
      ),
      nestedIndent:
        nested.querySelector(".file-tree-icon").getBoundingClientRect().left -
        directory.querySelector(".file-tree-icon").getBoundingClientRect().left,
      statusColors,
    };
  });
  expect(geometry.statusColumn).toBe("true");
  expect(geometry.statusWidth).toBeLessThan(geometry.iconSlotWidth);
  expect(geometry.statusGap).toBeLessThanOrEqual(geometry.iconNameGap);
  expect(geometry.recoveredWidth).toBeGreaterThanOrEqual(12);
  expect(geometry.recoveredWidth).toBeLessThanOrEqual(15);
  expect(geometry.rootIconAlignment).toBeLessThanOrEqual(1);
  expect(geometry.nestedIndent).toBeGreaterThanOrEqual(10);
  for (const colors of Object.values(geometry.statusColors)) {
    expect(colors.actual).toBe(colors.expected);
  }

  const directory = changes.locator('button[data-file-tree-path="tests"]');
  const file = changes.locator(
    'button[data-file-tree-relative-path="planner.rs"]',
  );
  expect((await directory.boundingBox()).y).toBeLessThan(
    (await file.boundingBox()).y,
  );
  const statusRequestsBeforeOrderChange = reviewScenario.gitStatusRequests;
  const settingsModule = await importPageModule(page, "/assets/settings.js");
  await settingsModule.evaluate((settings) => {
    settings.setFileSortMode("name");
  });
  expect((await file.boundingBox()).y).toBeLessThan(
    (await directory.boundingBox()).y,
  );
  expect(reviewScenario.gitStatusRequests).toBe(
    statusRequestsBeforeOrderChange,
  );

  await stabilizeDynamicText(page);
  await captureReviewScreenshot(page, testInfo, "tasks-file-status-column");

  await taskReview.getByRole("button", { name: "Files", exact: true }).click();
  const filesTree = taskReview.locator("caffold-file-navigator caffold-file-tree");
  await expect(
    filesTree.locator('button[data-file-tree-path="src/planner.rs"]'),
  ).toHaveAttribute("data-file-tree-status", "M");
  const filesGeometry = await filesTree.evaluate((tree) => {
    const entry = tree.shadowRoot.querySelector('button[data-file-tree-path="src/planner.rs"]');
    const status = entry.querySelector(".file-tree-status-code");
    const statusRect = status.getBoundingClientRect();
    const label = entry.querySelector(".file-tree-node-label").getBoundingClientRect();
    const icon = entry.querySelector(".file-tree-icon").getBoundingClientRect();
    const name = entry.querySelector(".file-tree-name").getBoundingClientRect();
    return {
      statusColumn: tree.dataset.statusColumn,
      statusCode: status.textContent,
      statusWidth: statusRect.width,
      statusGap: label.left - statusRect.right,
      iconSlotWidth: icon.width,
      iconNameGap: name.left - icon.right,
    };
  });
  expect(filesGeometry).toEqual({
    statusColumn: "true",
    statusCode: "M",
    statusWidth: geometry.statusWidth,
    statusGap: geometry.statusGap,
    iconSlotWidth: geometry.iconSlotWidth,
    iconNameGap: geometry.iconNameGap,
  });
});

test("reviews working tree changes through the canonical Review route", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const { reviewScenario, taskScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await expect(page).toHaveURL(`/tasks/${taskScenario.taskId}/review`);
  await expect(page.locator("caffold-review-workspace")).toHaveCount(0);

  const changes = taskReview.locator("caffold-git-diff-changes-tree");
  const viewer = taskReview.locator("caffold-review-file-viewer");
  await expect(taskReview).toBeVisible();
  await expect(changes.locator('button[data-file-tree-kind="file"]')).toHaveCount(4);
  const plannerChange = changes.locator(
    'button[data-file-tree-relative-path="planner.rs"]',
  );
  await expect(plannerChange).toHaveAttribute("title", "planner.rs");
  await expect(plannerChange).toHaveAttribute(
    "aria-label",
    "Modified. Show diff for planner.rs",
  );

  await plannerChange.click();
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?file=planner.rs`,
  );
  await expect(
    changes.locator('button[data-file-tree-relative-path="planner.rs"]'),
  ).toHaveAttribute("aria-current", "true");
  await expect(viewer).toContainText("new planner behavior");
  const visibleDiff = viewer.locator("caffold-diff-viewer");
  await visibleDiff.evaluate((element) => {
    element.dataset.unrelatedWatchProbe = "kept";
  });

  const beforeWatch = reviewScenario.gitStatusRequests;
  const beforeUnrelatedDiff = reviewScenario.gitDiffRequests;
  reviewScenario.includeLiveFile = true;
  await page.evaluate(() => {
    const source = window.__caffoldMockEventSources.find(
      (candidate) =>
        candidate.url.startsWith("/api/watch?") && candidate.readyState !== 2,
    );
    source?.emit("change", {
      revision: 4,
      paths: ["src/live-update.rs"],
      gitStatusChanged: true,
      gitRefsChanged: false,
      overflow: false,
    });
  });
  await expect.poll(() => reviewScenario.gitStatusRequests).toBeGreaterThan(beforeWatch);
  await expect(
    changes.locator('button[data-file-tree-relative-path="live-update.rs"]'),
  ).toHaveCount(1);
  expect(reviewScenario.gitDiffRequests).toBe(beforeUnrelatedDiff);
  await expect(visibleDiff).toHaveAttribute("data-unrelated-watch-probe", "kept");
  await expect(viewer).toContainText("new planner behavior");

  reviewScenario.workingDiffText = "refreshed planner behavior";
  const beforeRelatedDiff = reviewScenario.gitDiffRequests;
  const releaseDiff = reviewScenario.holdDiff();
  try {
    await page.evaluate(() => {
      const source = window.__caffoldMockEventSources.find(
        (candidate) =>
          candidate.url.startsWith("/api/watch?") && candidate.readyState !== 2,
      );
      source?.emit("change", {
        revision: 5,
        paths: ["src/planner.rs"],
        gitStatusChanged: true,
        gitRefsChanged: false,
        overflow: false,
      });
    });
    await expect
      .poll(() => reviewScenario.gitDiffRequests)
      .toBeGreaterThan(beforeRelatedDiff);
    await expect(viewer).toContainText("new planner behavior");
    await expect(viewer.locator(".surface-message")).toHaveCount(0);
  } finally {
    releaseDiff();
  }
  await expect(viewer).toContainText("refreshed planner behavior");

  await stabilizeDynamicText(page);
  await captureReviewScreenshot(page, testInfo, "tasks-working-tree-diff");
});

test("keeps selectedPath while scope, navigator, and viewer switch independently", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const { reviewScenario, taskScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();

  const workingTree = taskReview.locator("caffold-git-diff-changes-tree");
  await workingTree.locator('button[data-file-tree-relative-path="planner.rs"]').click();
  await expect(taskReview.locator("caffold-review-file-viewer")).toContainText(
    "new planner behavior",
  );

  const refsBefore = reviewScenario.gitRefsRequests;
  const compareBefore = reviewScenario.gitCompareRequests;
  const branchMode = tasksPage.locator(
    'caffold-segmented-control[data-detail-view-switch] button[data-segmented-value="branch"]',
  );
  await expect(branchMode).toHaveText("Branch");
  await branchMode.evaluate((button) => {
    button.dataset.stableLabelProbe = "kept";
    button.branchLabelHistory = [button.textContent.trim()];
    button.branchLabelObserver = new MutationObserver(() => {
      button.branchLabelHistory.push(button.textContent.trim());
    });
    button.branchLabelObserver.observe(button, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  });
  await selectTaskReviewScope(tasksPage, "branch");
  await expect.poll(() => reviewScenario.gitRefsRequests).toBeGreaterThan(refsBefore);
  await expect.poll(() => reviewScenario.gitCompareRequests).toBeGreaterThan(compareBefore);
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?scope=branch&file=planner.rs&base=origin%2Fmain`,
  );
  await expect(branchMode).toHaveAttribute("aria-pressed", "true");
  await expect(branchMode).toHaveText("Branch");
  await expect(branchMode).toHaveAttribute("title", "Compare with origin/main");
  await expect(branchMode).toHaveAttribute("data-stable-label-probe", "kept");
  expect(
    await branchMode.evaluate((button) => [...new Set(button.branchLabelHistory)]),
  ).toEqual(["Branch"]);

  const compareTree = taskReview.locator("caffold-git-compare-tree");
  await expect(compareTree.locator(".compare-base-label")).toHaveText("vs origin/main");
  await expect(compareTree.locator(".compare-base")).toHaveAttribute(
    "title",
    "Compare with origin/main",
  );
  await expect(compareTree.getByLabel("Branch comparison base")).toHaveValue(
    "origin/main",
  );
  await expect(
    compareTree.locator('button[data-file-tree-path="src/planner.rs"]'),
  ).toHaveAttribute("aria-current", "true");
  await expect(taskReview.locator("caffold-review-file-viewer")).toContainText(
    "new branch behavior",
  );
  await expect(
    taskReview.locator("caffold-review-file-viewer .viewer-line-stats"),
  ).toHaveAttribute("aria-label", "4 additions and 2 deletions");

  await taskReview.getByRole("button", { name: "Source", exact: true }).click();
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?scope=branch&view=source&file=planner.rs&base=origin%2Fmain`,
  );
  await expect(taskReview.locator("caffold-review-file-viewer")).toContainText(
    "planner.rs",
  );

  // An open file has the width below a wide window, with the navigator off
  // screen.
  if (testInfo.project.name !== "desktop") {
    await expect(taskReview.locator('caffold-segmented-control[data-review-axis="navigator"]:visible')).toHaveCount(0);
    await taskReview.evaluate((review) => review.updateRoute({ navigator: "files" }));
  } else {
    await taskReview.getByRole("button", { name: "Files", exact: true }).click();
  }
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?scope=branch&nav=files&view=source&file=planner.rs&base=origin%2Fmain`,
  );
  await expect(
    taskReview.locator('caffold-file-navigator button[data-file-tree-path="src/planner.rs"]'),
  ).toHaveAttribute("aria-current", "true");

  await stabilizeDynamicText(page);
  await captureReviewScreenshot(page, testInfo, "tasks-branch-compare");
});

test("offers the file's representations in its header before a file is chosen", { tag: "@desktop" }, async ({
  page,
}) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const viewer = taskReview.locator("caffold-review-file-viewer");
  const header = viewer.locator(".viewer-header");
  const choices = header.locator(".viewer-change-control");
  await expect(choices.getByRole("button")).toHaveText(["Diff", "Source"]);
  await expect(choices.getByRole("button", { name: "Diff" })).toHaveAttribute("aria-pressed", "true");
  // The header holds the choices alone, as tall as the list's heading beside
  // it, with the message under it.
  await expect(header.locator("h2")).toHaveText("");
  await expect(header.locator(".viewer-wrap-button, caffold-file-details")).toHaveCount(0);
  const message = viewer.locator(".viewer-empty-message");
  await expect(message).toBeVisible();
  const [headerBox, headingBox, messageBox] = await Promise.all([
    header.boundingBox(),
    taskReview.locator("caffold-git-diff-changes-tree .changes-tree-panel > header").boundingBox(),
    message.boundingBox(),
  ]);
  expect(Math.abs(headerBox.y - headingBox.y)).toBeLessThan(0.5);
  expect(Math.abs(headerBox.height - headingBox.height)).toBeLessThan(0.5);
  expect(messageBox.y).toBeGreaterThan(headerBox.y + headerBox.height);
  // Each label has the Detail header's padding beside it.
  const insets = await choices.getByRole("button").evaluateAll((buttons) =>
    buttons.map((button) => {
      const bounds = button.getBoundingClientRect();
      const icon = button.querySelector(".segmented-choice-icon").getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(button.querySelector(".segmented-choice-label"));
      const padding = 0.5 * Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
      return Math.abs(icon.left - bounds.left - padding) < 0.5 &&
        Math.abs(bounds.right - range.getBoundingClientRect().right - padding) < 0.5;
    }),
  );
  expect(insets).toEqual([true, true]);

  await choices.getByRole("button", { name: "Source" }).click();
  await expect(page).toHaveURL(/view=source/);
  await expect(choices.getByRole("button", { name: "Source" })).toHaveAttribute("aria-pressed", "true");
});

test("supports every scope navigator and viewer combination", { tag: "@all-viewports" }, async ({ page }) => {
  const { taskScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();

  const workingTree = taskReview.locator("caffold-git-diff-changes-tree");
  const branchTree = taskReview.locator("caffold-git-compare-tree");
  const fileNavigator = taskReview.locator("caffold-file-navigator");
  const viewer = taskReview.locator("caffold-review-file-viewer");
  await workingTree.locator('button[data-file-tree-relative-path="planner.rs"]').click();
  await expect(viewer).toContainText("new planner behavior");

  const combinations = [
    ["working", "changes", "diff"],
    ["working", "changes", "source"],
    ["working", "files", "diff"],
    ["working", "files", "source"],
    ["branch", "changes", "diff"],
    ["branch", "changes", "source"],
    ["branch", "files", "diff"],
    ["branch", "files", "source"],
  ];

  for (const [scope, navigator, representation] of combinations) {
    await test.step(`${scope} / ${navigator} / ${representation}`, async () => {
      await selectTaskReviewScope(tasksPage, scope);
      if (test.info().project.name !== "desktop") {
        await taskReview.evaluate(
          (review, nextNavigator) =>
            review.updateRoute({ navigator: nextNavigator }),
          navigator,
        );
      } else {
        await taskReview
          .getByRole("button", {
            name: navigator === "files" ? "Files" : "Changes",
            exact: true,
          })
          .click();
      }
      await taskReview
        .getByRole("button", {
          name: representation === "source" ? "Source" : "Diff",
          exact: true,
        })
        .click();

      if (scope === "branch") {
        await expect(
          tasksPage.locator(
            'caffold-segmented-control[data-detail-view-switch] '
              + 'button[data-segmented-value="branch"]',
          ),
        ).toHaveAttribute("aria-pressed", "true");
      }
      await expect.poll(() => {
        const url = new URL(page.url());
        return {
          scope: url.searchParams.get("scope") ?? "working",
          navigator: url.searchParams.get("nav") ?? "changes",
          viewer: url.searchParams.get("view") ?? "diff",
          file: url.searchParams.get("file") ?? "",
        };
      }).toEqual({
        scope,
        navigator,
        viewer: representation,
        file: "planner.rs",
      });
      await expect(page).toHaveURL(new RegExp(`/tasks/${taskScenario.taskId}/review\\?`));

      const selectedEntry =
        navigator === "files"
          ? fileNavigator.locator('button[data-file-tree-path="src/planner.rs"]')
          : scope === "branch"
            ? branchTree.locator('button[data-file-tree-path="src/planner.rs"]')
            : workingTree.locator('button[data-file-tree-relative-path="planner.rs"]');
      await expect(selectedEntry).toHaveAttribute("aria-current", "true");

      if (representation === "source") {
        await expect(viewer).toContainText("planner source");
      } else if (scope === "branch") {
        await expect(viewer).toContainText("new branch behavior");
      } else {
        await expect(viewer).toContainText("new planner behavior");
      }
    });
  }
});

test("preserves valid Task Review base routes and falls back for missing refs", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { taskScenario, taskReview } = await openCompletedTaskForReview(page);
  await page.goto(
    `/tasks/${taskScenario.taskId}/review?scope=branch&base=origin%2Frelease`,
  );

  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?scope=branch&base=origin%2Frelease`,
  );
  const compareTree = taskReview.locator("caffold-git-compare-tree");
  const baseSelect = compareTree.getByLabel("Branch comparison base");
  await expect(baseSelect).toHaveValue("origin/release");
  await expect(baseSelect.locator("option")).toHaveText([
    "main",
    "origin/main",
    "origin/release",
    "origin/feature/this-is-a-very-long-branch-name-used-for-responsive-review-testing",
  ]);
  await expect(
    compareTree.locator('button[data-file-tree-path="src/release.rs"]'),
  ).toBeAttached();
  await expect(
    compareTree.locator('button[data-file-tree-path="src/planner.rs"]'),
  ).toHaveCount(0);

  await page.goto(
    `/tasks/${taskScenario.taskId}/review?scope=branch&base=origin%2Fmissing`,
  );
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?scope=branch&base=origin%2Fmain`,
  );
  await expect(baseSelect).toHaveValue("origin/main");
  await expect(
    compareTree.locator('button[data-file-tree-path="src/planner.rs"]'),
  ).toBeAttached();
});

test("selects local and remote Branch bases without replacing the picker", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const { reviewScenario, taskScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await selectTaskReviewScope(tasksPage, "branch");

  const compareTree = taskReview.locator("caffold-git-compare-tree");
  const baseSelect = compareTree.getByLabel("Branch comparison base");
  await expect(baseSelect).toHaveValue("origin/main");
  await baseSelect.evaluate((select) => {
    select.stableBaseSelectorProbe = true;
  });
  // Below a wide window an open file folds the list, base picker included.
  const selectedFile = testInfo.project.name === "desktop" ? "file=planner.rs&" : "";
  if (selectedFile) {
    await compareTree.locator('button[data-file-tree-path="src/planner.rs"]').click();
  }

  await baseSelect.selectOption("main");
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?scope=branch&${selectedFile}base=main`,
  );
  await expect(baseSelect).toHaveValue("main");
  await expect.poll(() => reviewScenario.lastCompareDiffBaseRef).toBe("main");
  expect(await baseSelect.evaluate((select) => select.stableBaseSelectorProbe)).toBe(true);

  await baseSelect.selectOption("origin/release");
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?scope=branch&${selectedFile}base=origin%2Frelease`,
  );
  await expect(baseSelect).toHaveValue("origin/release");
  await expect(
    compareTree.locator('button[data-file-tree-path="src/release.rs"]'),
  ).toBeAttached();
  if (selectedFile) {
    await expect(taskReview.locator("caffold-review-file-viewer")).toContainText(
      "No changes in this scope.",
    );
  }
  expect(await baseSelect.evaluate((select) => select.stableBaseSelectorProbe)).toBe(true);

  await selectTaskReviewScope(tasksPage, "working");
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?${selectedFile}base=origin%2Frelease`,
  );
  await selectTaskReviewScope(tasksPage, "branch");
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?scope=branch&${selectedFile}base=origin%2Frelease`,
  );
  await expect(baseSelect).toHaveValue("origin/release");
  expect(await baseSelect.evaluate((select) => select.stableBaseSelectorProbe)).toBe(true);

  await page.reload();
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?scope=branch&${selectedFile}base=origin%2Frelease`,
  );
  await expect(taskReview.getByLabel("Branch comparison base")).toHaveValue(
    "origin/release",
  );
});

test("hands the Branch comparison base Hint to its retained native select", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const { reviewScenario, taskScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await selectTaskReviewScope(tasksPage, "branch");

  const compareTree = taskReview.locator("caffold-git-compare-tree");
  const baseSelect = compareTree.getByLabel("Branch comparison base");
  await expect(baseSelect).toHaveValue("origin/main");
  const hint = await enterActionHints(page);
  const badge = hint.getByLabel(
    / — Choose comparison base \(current origin\/main\)$/,
  );
  await expect(badge).toBeVisible();
  await expect(compareTree.locator(".compare-file-count")).toBeVisible();
  expect(await actionHintBadgePresentation(badge)).toEqual({
    backgroundMatches: true,
    borderVisible: true,
    colorMatches: true,
    hasBlockPadding: true,
    position: "absolute",
  });
  const anchorHandle = await compareTree.locator(".compare-base").elementHandle();
  const geometry = await badge.evaluate((element, anchor) => {
    const primary = anchor.closest(".compare-tree-primary");
    const control = primary.querySelector(":scope > select[data-compare-base-ref]");
    const badgeRect = element.getBoundingClientRect();
    const anchorRect = anchor.getBoundingClientRect();
    const primaryRect = primary.getBoundingClientRect();
    const controlRect = control.getBoundingClientRect();
    return {
      alignedLeft: Math.abs(badgeRect.left - anchorRect.left) <= 1,
      alignedTop: Math.abs(badgeRect.top - anchorRect.top) <= 1,
      controlCoversPrimary:
        Math.abs(controlRect.left - primaryRect.left) <= 1 &&
        controlRect.top <= primaryRect.top + 1 &&
        Math.abs(controlRect.right - primaryRect.right) <= 1 &&
        controlRect.bottom >= primaryRect.bottom - 1,
      insideViewport:
        badgeRect.left >= 0 &&
        badgeRect.right <= window.innerWidth &&
        badgeRect.top >= 0 &&
        badgeRect.bottom <= window.innerHeight,
    };
  }, anchorHandle);
  expect(geometry).toEqual({
    alignedLeft: true,
    alignedTop: true,
    controlCoversPrimary: true,
    insideViewport: true,
  });
  await captureReviewScreenshot(
    page,
    testInfo,
    "tasks-branch-base-action-hints",
  );

  const code = await badge.getAttribute("data-action-hint-code");
  expect(code).toMatch(/^[A-Z]+$/);
  await compareTree.evaluate((tree) => {
    tree.setBaseSelection({
      refs: tree.baseSelection.refs,
      value: "origin/release",
    });
  });
  const updatedBadge = hint.locator(`[data-action-hint-code="${code}"]`);
  await expect(updatedBadge).toHaveAttribute(
    "aria-label",
    `${code} — Choose comparison base (current origin/release)`,
  );
  await compareTree.evaluate((tree) => {
    tree.setBaseSelection({
      refs: tree.baseSelection.refs,
      value: "origin/main",
    });
  });
  await expect(updatedBadge).toHaveAttribute(
    "aria-label",
    `${code} — Choose comparison base (current origin/main)`,
  );

  await page.keyboard.type(code.toLowerCase());
  await expect(actionHintDialog(page)).toBeHidden();
  await expect(baseSelect).toBeFocused();

  const requestsBefore = reviewScenario.gitCompareRequests;
  await baseSelect.selectOption("origin/release");
  await expect.poll(() => reviewScenario.gitCompareRequests)
    .toBeGreaterThan(requestsBefore);
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?scope=branch&base=origin%2Frelease`,
  );
  await expect(baseSelect).toHaveValue("origin/release");
  await expect(compareTree.locator(".compare-base-label")).toHaveText(
    "vs origin/release",
  );
  await expect(
    compareTree.locator('button[data-file-tree-path="src/release.rs"]'),
  ).toBeAttached();
});

test("retires the Branch base owner when its select binding is replaced", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await selectTaskReviewScope(tasksPage, "branch");

  const compareTree = taskReview.locator("caffold-git-compare-tree");
  await expect(compareTree.getByLabel("Branch comparison base")).toHaveValue(
    "origin/main",
  );
  await waitForActionHintTarget(
    page,
    "Choose comparison base (current origin/main)",
  );
  const hint = await enterActionHints(page);
  const baseBadge = hint.getByLabel(
    / — Choose comparison base \(current origin\/main\)$/,
  );
  await expect(baseBadge).toBeVisible();
  const baseCode = await baseBadge.getAttribute("data-action-hint-code");
  expect(baseCode).toBeTruthy();
  await compareTree.evaluate((tree) => {
    const select = tree.shadowRoot.querySelector("select[data-compare-base-ref]");
    select.replaceWith(select.cloneNode(true));
  });

  await expect(hint).toBeVisible();
  await expect(hint.locator(
    `[data-action-hint-code="${baseCode}"]`,
  )).toHaveCount(0);
  await expect(compareTree.getByLabel("Branch comparison base")).not.toBeFocused();
  await page.keyboard.press("Escape");
});

test("offers the Branch base Hint without ready compared files, and none without base refs", { tag: "@server-changes" }, async ({
  page,
}) => {
  const { reviewScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const releaseCompare = reviewScenario.holdCompare("origin/main");

  const compareTree = taskReview.locator("caffold-git-compare-tree");
  const assertSelectOnly = async () => {
    const hint = await enterActionHints(page);
    await expect(
      hint.getByLabel(/ — Choose comparison base \(current origin\/main\)$/),
    ).toBeVisible();
    await expect(hint.getByLabel(/Show compare diff for /)).toHaveCount(0);
    await page.keyboard.press("Escape");
  };

  try {
    await selectTaskReviewScope(tasksPage, "branch");
    await expect(compareTree.locator(".surface-message")).toHaveText(
      "Loading compare...",
    );
    await assertSelectOnly();
  } finally {
    releaseCompare();
  }
  await expect(
    compareTree.locator('button[data-file-tree-path="src/planner.rs"]'),
  ).toBeAttached();

  await compareTree.evaluate((tree) => {
    tree.setError(new Error("fixture compare unavailable"));
  });
  await expect(compareTree.locator(".surface-message")).toHaveText(
    "fixture compare unavailable",
  );
  await assertSelectOnly();

  await compareTree.evaluate((tree) => {
    tree.setCompare({
      repository: { rootPath: "src", branch: "main", dirty: true },
      baseRef: "origin/main",
      headRef: "main",
      additions: 0,
      deletions: 0,
      files: [],
    });
  });
  await expect(compareTree.locator(".surface-message")).toHaveText(
    "No changes compared with origin/main.",
  );
  await assertSelectOnly();

  await compareTree.evaluate((tree) => {
    tree.setBaseSelection({ refs: [] });
  });
  const hint = await enterActionHints(page);
  await expect(hint.locator("button[data-action-hint-code]").first())
    .toBeVisible();
  await expect(hint.getByLabel(/ — Choose comparison base/)).toHaveCount(0);
});

test("keeps equivalent Branch header refreshes mutation-free", { tag: "@server-changes" }, async ({ page }) => {
  const { reviewScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await selectTaskReviewScope(tasksPage, "branch");

  const compareTree = taskReview.locator("caffold-git-compare-tree");
  const baseSelect = compareTree.getByLabel("Branch comparison base");
  await expect(baseSelect).toHaveValue("origin/main");
  await baseSelect.evaluate((select) => {
    const header = select.closest("header");
    const records = [];
    const observer = new MutationObserver((mutations) => records.push(...mutations));
    observer.observe(header, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });
    window.__branchHeaderMutationProbe = { select, observer, records };
  });

  const before = reviewScenario.gitCompareRequests;
  await emitGitRefsChanged(page);
  await expect.poll(() => reviewScenario.gitCompareRequests).toBeGreaterThan(before);
  expect(
    await page.evaluate(() => {
      const probe = window.__branchHeaderMutationProbe;
      probe.records.push(...probe.observer.takeRecords());
      probe.observer.disconnect();
      return {
        sameSelect:
          probe.select.isConnected &&
          probe.select
            .getRootNode()
            .querySelector("select[data-compare-base-ref]") === probe.select,
        mutations: probe.records.length,
      };
    }),
  ).toEqual({ sameSelect: true, mutations: 0 });
});

test("refreshes Branch after returning from the background", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    window.__caffoldVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => window.__caffoldVisibilityState,
    });
  });

  const { reviewScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await selectTaskReviewScope(tasksPage, "branch");

  const compareTree = taskReview.locator("caffold-git-compare-tree");
  await expect(
    compareTree.locator(".compare-line-stats .is-addition"),
  ).toHaveText("+3");
  await expect(
    compareTree.locator(".compare-line-stats .is-deletion"),
  ).toHaveText("-1");
  await page.evaluate(() => {
    const source = window.__caffoldMockEventSources.find(
      (candidate) =>
        candidate.url.startsWith("/api/watch?") && candidate.readyState !== 2,
    );
    if (!source) {
      throw new Error("Missing Task Review watch source");
    }
    source.emit("ready", {
      revision: 1,
      scopePath: "src",
      repositoryRootPath: "src",
    });
  });

  await page.evaluate(() => {
    window.__caffoldVisibilityState = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__caffoldMockEventSources
          .filter((source) => source.url.startsWith("/api/watch?"))
          .every((source) => source.readyState === 2),
      ),
    )
    .toBe(true);

  const compareBeforeRecovery = reviewScenario.gitCompareRequests;
  reviewScenario.cleanBranch = true;
  expect(reviewScenario.gitCompareRequests).toBe(compareBeforeRecovery);

  await page.evaluate(() => {
    window.__caffoldVisibilityState = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect
    .poll(() => reviewScenario.gitCompareRequests)
    .toBeGreaterThan(compareBeforeRecovery);
  await expect(compareTree.getByText("No changes compared with origin/main.")).toBeVisible();
  await expect(
    compareTree.locator(".compare-line-stats .is-addition"),
  ).toHaveText("+0");
  await expect(
    compareTree.locator(".compare-line-stats .is-deletion"),
  ).toHaveText("-0");
});

test("shows Branch loading where it said nothing changed until it is read again after returning", { tag: "@server-changes" }, async ({
  page,
}) => {
  await controlPageVisibility(page);
  const { reviewScenario, tasksPage, taskReview } = await openCompletedTaskForReview(page, {
    configureReview(review) {
      review.cleanBranch = true;
    },
  });
  await selectTaskReviewScope(tasksPage, "branch");
  const compareTree = taskReview.locator("caffold-git-compare-tree");
  const viewer = taskReview.locator("caffold-review-file-viewer");
  await expect(compareTree).toContainText("No changes compared with origin/main.");
  await taskReview.getByRole("button", { name: "Files", exact: true }).click();
  await taskReview
    .locator('caffold-file-navigator button[data-file-tree-path="src/planner.rs"]')
    .click();
  await taskReview.getByRole("button", { name: "Changes", exact: true }).click();
  await expect(viewer).toContainText("No changes in this scope.");

  await leavePage(page);
  reviewScenario.cleanBranch = false;
  const comparesBefore = reviewScenario.gitCompareRequests;
  const releaseCompare = reviewScenario.holdCompare("origin/main");
  try {
    await returnToPage(page);
    await expect.poll(() => reviewScenario.gitCompareRequests).toBe(comparesBefore + 1);
    await expect(compareTree).toContainText("Loading compare...");
    await expect(compareTree.locator(".compare-file-count")).toHaveText("");
    await expect(viewer.locator(".loading-panel")).toHaveCount(1);
    await expect(viewer).not.toContainText("No changes in this scope.");
  } finally {
    releaseCompare();
  }
  await expect(
    compareTree.locator('button[data-file-tree-path="src/planner.rs"]'),
  ).toBeVisible();
  await expect(viewer).toContainText("new branch behavior");
});

test("reads Branch again when it is chosen after returning on Working Tree", { tag: "@server-changes" }, async ({
  page,
}) => {
  await controlPageVisibility(page);
  const { reviewScenario, tasksPage, taskReview } = await openCompletedTaskForReview(page, {
    configureReview(review) {
      review.cleanBranch = true;
    },
  });
  await selectTaskReviewScope(tasksPage, "branch");
  const compareTree = taskReview.locator("caffold-git-compare-tree");
  await expect(compareTree).toContainText("No changes compared with origin/main.");
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await expect(
    taskReview.locator('caffold-git-diff-changes-tree button[data-file-tree-kind="file"]'),
  ).toHaveCount(4);

  await leavePage(page);
  reviewScenario.cleanBranch = false;
  const statusBefore = reviewScenario.gitStatusRequests;
  await returnToPage(page);
  await expect.poll(() => reviewScenario.gitStatusRequests).toBe(statusBefore + 1);

  const refsBefore = reviewScenario.gitRefsRequests;
  const comparesBefore = reviewScenario.gitCompareRequests;
  const releaseCompare = reviewScenario.holdCompare("origin/main");
  try {
    await selectTaskReviewScope(tasksPage, "branch");
    await expect.poll(() => reviewScenario.gitCompareRequests).toBe(comparesBefore + 1);
    expect(reviewScenario.gitRefsRequests).toBe(refsBefore + 1);
    await expect(compareTree).toContainText("Loading compare...");
  } finally {
    releaseCompare();
  }
  await expect(
    compareTree.locator('button[data-file-tree-path="src/planner.rs"]'),
  ).toBeVisible();
});

test("reads Working Tree again when it is chosen after returning on Branch", { tag: "@server-changes" }, async ({
  page,
}) => {
  await controlPageVisibility(page);
  const { reviewScenario, tasksPage, taskReview } = await openCompletedTaskForReview(page, {
    configureReview(review) {
      review.cleanWorkingTree = true;
    },
  });
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const changes = taskReview.locator("caffold-git-diff-changes-tree");
  const reviewBranch = taskReview.getByRole("button", { name: "Review branch changes" });
  await expect(changes).toContainText("No changes.");
  await expect(reviewBranch).toBeVisible();
  await expect.poll(async () =>
    (await workspaceTargets(page, "review:"))
      .filter(([id]) => id.endsWith(":working:branch"))
      .map(([, label]) => label),
  ).toEqual(["Review branch changes"]);
  await selectTaskReviewScope(tasksPage, "branch");
  await expect(
    taskReview.locator('caffold-git-compare-tree button[data-file-tree-path="src/planner.rs"]'),
  ).toBeVisible();

  await leavePage(page);
  reviewScenario.cleanWorkingTree = false;
  const comparesBefore = reviewScenario.gitCompareRequests;
  await returnToPage(page);
  await expect.poll(() => reviewScenario.gitCompareRequests).toBe(comparesBefore + 1);

  const statusBefore = reviewScenario.gitStatusRequests;
  const releaseStatus = reviewScenario.holdStatus();
  try {
    await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
    await expect.poll(() => reviewScenario.gitStatusRequests).toBe(statusBefore + 1);
    await expect(changes).toContainText("Loading changes...");
    await expect(reviewBranch).toBeHidden();
  } finally {
    releaseStatus();
  }
  await expect(changes.locator('button[data-file-tree-kind="file"]')).toHaveCount(4);
  await expect(reviewBranch).toBeHidden();
});

test("updates the loading viewer when a watch change replaces the Working Tree read after returning", { tag: "@server-changes" }, async ({
  page,
}) => {
  await controlPageVisibility(page);
  const { reviewScenario, tasksPage, taskReview } = await openCompletedTaskForReview(page, {
    configureReview(review) {
      review.cleanWorkingTree = true;
    },
  });
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const viewer = taskReview.locator("caffold-review-file-viewer");
  await expect(taskReview.locator("caffold-git-diff-changes-tree")).toContainText("No changes.");
  await taskReview.getByRole("button", { name: "Files", exact: true }).click();
  await taskReview
    .locator('caffold-file-navigator button[data-file-tree-path="src/planner.rs"]')
    .click();
  await taskReview.getByRole("button", { name: "Changes", exact: true }).click();
  await expect(viewer).toContainText("No changes in this scope.");

  await leavePage(page);
  reviewScenario.cleanWorkingTree = false;
  const statusBefore = reviewScenario.gitStatusRequests;
  const releaseStatus = reviewScenario.holdStatus();
  try {
    await returnToPage(page);
    await expect.poll(() => reviewScenario.gitStatusRequests).toBe(statusBefore + 1);
    await expect(viewer.locator(".loading-panel")).toHaveCount(1);
    await emitGitStatusChanged(page, ["src/other.rs"]);
    await expect.poll(() => reviewScenario.gitStatusRequests).toBe(statusBefore + 2);
  } finally {
    releaseStatus();
  }
  await expect(viewer).toContainText("new planner behavior");
  await expect(viewer.locator(".loading-panel")).toHaveCount(0);
});

test("shows Branch loading, not the last error, while a failed reread is read again", { tag: "@server-changes" }, async ({
  page,
}) => {
  await controlPageVisibility(page);
  const { reviewScenario, tasksPage, taskReview } = await openCompletedTaskForReview(page, {
    configureReview(review) {
      review.cleanBranch = true;
    },
  });
  await selectTaskReviewScope(tasksPage, "branch");
  const compareTree = taskReview.locator("caffold-git-compare-tree");
  const viewer = taskReview.locator("caffold-review-file-viewer");
  await expect(compareTree).toContainText("No changes compared with origin/main.");
  await taskReview.getByRole("button", { name: "Files", exact: true }).click();
  await taskReview
    .locator('caffold-file-navigator button[data-file-tree-path="src/planner.rs"]')
    .click();
  await taskReview.getByRole("button", { name: "Changes", exact: true }).click();
  await expect(viewer).toContainText("No changes in this scope.");

  await leavePage(page);
  reviewScenario.failNextCompare = true;
  await returnToPage(page);
  await expect(viewer.locator(".error-panel")).toContainText("fixture compare unavailable");

  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await expect(viewer).toContainText("new planner behavior");
  const comparesBefore = reviewScenario.gitCompareRequests;
  const releaseCompare = reviewScenario.holdCompare("origin/main");
  try {
    await selectTaskReviewScope(tasksPage, "branch");
    await expect.poll(() => reviewScenario.gitCompareRequests).toBe(comparesBefore + 1);
    // The Working Tree diff on screen waits, faded, for Branch's answer.
    await expect(viewer.locator("section.viewer-panel")).toHaveAttribute("data-waiting", "");
    await expect(viewer.locator(".error-panel")).toHaveCount(0);
  } finally {
    releaseCompare();
  }
  await expect(viewer).toContainText("No changes in this scope.");
});

test("keeps the Working Tree loading text while another reread starts", { tag: "@server-changes" }, async ({
  page,
}) => {
  await controlPageVisibility(page);
  const { reviewScenario, tasksPage, taskReview } = await openCompletedTaskForReview(page, {
    configureReview(review) {
      review.cleanWorkingTree = true;
    },
  });
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const changes = taskReview.locator("caffold-git-diff-changes-tree");
  await expect(changes).toContainText("No changes.");

  await leavePage(page);
  const statusBefore = reviewScenario.gitStatusRequests;
  const releaseStatus = reviewScenario.holdStatus();
  try {
    await returnToPage(page);
    await expect.poll(() => reviewScenario.gitStatusRequests).toBe(statusBefore + 1);
    const loadingText = changes.locator("caffold-loading-text");
    await expect(loadingText).toHaveText("Loading changes...");
    await loadingText.evaluate((element) => {
      window.__workingTreeLoadingText = element;
    });
    await emitGitStatusChanged(page, ["src/other.rs"]);
    await expect.poll(() => reviewScenario.gitStatusRequests).toBe(statusBefore + 2);
    expect(
      await changes.evaluate(
        (tree) => tree.shadowRoot.querySelector("caffold-loading-text") === window.__workingTreeLoadingText,
      ),
    ).toBe(true);
  } finally {
    releaseStatus();
  }
  await expect(changes).toContainText("No changes.");
});

test("shows the error where Branch was loading when reading it again fails", { tag: "@server-changes" }, async ({
  page,
}) => {
  await controlPageVisibility(page);
  const { reviewScenario, tasksPage, taskReview } = await openCompletedTaskForReview(page, {
    configureReview(review) {
      review.cleanBranch = true;
    },
  });
  await selectTaskReviewScope(tasksPage, "branch");
  const compareTree = taskReview.locator("caffold-git-compare-tree");
  const viewer = taskReview.locator("caffold-review-file-viewer");
  await expect(compareTree).toContainText("No changes compared with origin/main.");
  await taskReview.getByRole("button", { name: "Files", exact: true }).click();
  await taskReview
    .locator('caffold-file-navigator button[data-file-tree-path="src/planner.rs"]')
    .click();
  await taskReview.getByRole("button", { name: "Changes", exact: true }).click();
  await expect(viewer).toContainText("No changes in this scope.");

  await leavePage(page);
  reviewScenario.failNextCompare = true;
  await returnToPage(page);
  await expect(taskReview.locator(".task-review-error")).toHaveText(
    "Branch comparison update failed: fixture compare unavailable",
  );
  await expect(compareTree).toContainText("fixture compare unavailable");
  await expect(compareTree).not.toContainText("No changes compared with origin/main.");
  await expect(viewer.locator(".error-panel")).toContainText("fixture compare unavailable");
  await expect(viewer).not.toContainText("No changes in this scope.");
});

test("shows the error where Working Tree was loading when reading it again fails", { tag: "@server-changes" }, async ({
  page,
}) => {
  await controlPageVisibility(page);
  const { reviewScenario, tasksPage, taskReview } = await openCompletedTaskForReview(page, {
    configureReview(review) {
      review.cleanWorkingTree = true;
    },
  });
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const changes = taskReview.locator("caffold-git-diff-changes-tree");
  const viewer = taskReview.locator("caffold-review-file-viewer");
  await expect(changes).toContainText("No changes.");
  await taskReview.getByRole("button", { name: "Files", exact: true }).click();
  await taskReview
    .locator('caffold-file-navigator button[data-file-tree-path="src/planner.rs"]')
    .click();
  await taskReview.getByRole("button", { name: "Changes", exact: true }).click();
  await expect(viewer).toContainText("No changes in this scope.");

  await leavePage(page);
  reviewScenario.failNextGitStatus = true;
  await returnToPage(page);
  await expect(taskReview.locator(".task-review-error")).toHaveText(
    "Working tree update failed: fixture status unavailable",
  );
  await expect(changes).toContainText("fixture status unavailable");
  await expect(changes).not.toContainText("No changes.");
  await expect(taskReview.getByRole("button", { name: "Review branch changes" })).toBeHidden();
  await expect(viewer.locator(".error-panel")).toContainText("fixture status unavailable");
  await expect(viewer).not.toContainText("No changes in this scope.");
});

test("keeps the open Branch diff where it was when Branch is read again", { tag: "@server-changes" }, async ({
  page,
}) => {
  const { reviewScenario, tasksPage, taskReview } = await openCompletedTaskForReview(page, {
    configureReview(review) {
      review.branchDiffText = longDiffText("branch line");
    },
  });
  await selectTaskReviewScope(tasksPage, "branch");
  await taskReview
    .locator('caffold-git-compare-tree button[data-file-tree-path="src/planner.rs"]')
    .click();
  const viewer = taskReview.locator("caffold-review-file-viewer");
  await expect(viewer).toContainText("branch line 200");
  const top = await scrollViewerAndWatchReload(viewer, "caffold-diff-viewer", ".diff-lines");

  const diffsBefore = reviewScenario.gitCompareDiffRequests;
  await emitGitRefsChanged(page);
  await expect.poll(() => reviewScenario.gitCompareDiffRequests).toBe(diffsBefore + 1);
  await expect
    .poll(() => readViewerReload(viewer, "caffold-diff-viewer", ".diff-lines"))
    .toEqual({ handedAgain: true, sameContent: true, loadingSeen: false, top });
});

test("keeps the open Working Tree diff where it was after returning", { tag: "@server-changes" }, async ({
  page,
}) => {
  await controlPageVisibility(page);
  const { reviewScenario, tasksPage, taskReview } = await openCompletedTaskForReview(page, {
    configureReview(review) {
      review.workingDiffText = longDiffText("working line");
    },
  });
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await taskReview
    .locator('caffold-git-diff-changes-tree button[data-file-tree-relative-path="planner.rs"]')
    .click();
  const viewer = taskReview.locator("caffold-review-file-viewer");
  await expect(viewer).toContainText("working line 200");
  const top = await scrollViewerAndWatchReload(viewer, "caffold-diff-viewer", ".diff-lines");

  const diffsBefore = reviewScenario.gitDiffRequests;
  await leavePage(page);
  await returnToPage(page);
  await expect.poll(() => reviewScenario.gitDiffRequests).toBe(diffsBefore + 1);
  await expect
    .poll(() => readViewerReload(viewer, "caffold-diff-viewer", ".diff-lines"))
    .toEqual({ handedAgain: true, sameContent: true, loadingSeen: false, top });
});

test("keeps the open Branch Source where it was when Branch is read again", { tag: "@server-changes" }, async ({
  page,
}) => {
  let fileReads = 0;
  await page.route(/\/api\/file(?:\?|$)/, (route) => {
    fileReads += 1;
    return route.fallback();
  });
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await selectTaskReviewScope(tasksPage, "branch");
  const plannerChange = taskReview.locator(
    'caffold-git-compare-tree button[data-file-tree-path="src/planner.rs"]',
  );
  await expect(plannerChange).toBeVisible();
  // Choosing Source before the file opens it once, with no line carried over
  // from the diff to scroll to afterwards.
  await taskReview.getByRole("button", { name: "Source", exact: true }).click();
  const openReads = fileReads;
  await plannerChange.click();
  const viewer = taskReview.locator("caffold-review-file-viewer");
  await expect(viewer).toContainText("planner source");
  expect(fileReads).toBe(openReads + 1);
  const top = await scrollViewerAndWatchReload(viewer, "caffold-code-viewer", ".code-lines");

  const readsBefore = fileReads;
  await emitGitRefsChanged(page);
  await expect.poll(() => fileReads).toBe(readsBefore + 1);
  await expect
    .poll(() => readViewerReload(viewer, "caffold-code-viewer", ".code-lines"))
    .toEqual({ handedAgain: true, sameContent: true, loadingSeen: false, top });
});

test("falls back when the selected Branch base disappears", { tag: "@server-changes" }, async ({ page }) => {
  const { reviewScenario, taskScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await selectTaskReviewScope(tasksPage, "branch");

  const compareTree = taskReview.locator("caffold-git-compare-tree");
  const baseSelect = compareTree.getByLabel("Branch comparison base");
  await baseSelect.selectOption("origin/release");
  await expect(baseSelect).toHaveValue("origin/release");
  await baseSelect.evaluate((select) => {
    select.stableBaseSelectorProbe = true;
  });

  reviewScenario.removeRef("origin/release");
  await emitGitRefsChanged(page);
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?scope=branch&base=origin%2Fmain`,
  );
  await expect(baseSelect).toHaveValue("origin/main");
  await expect(baseSelect.locator('option[value="origin/release"]')).toHaveCount(0);
  await expect(
    compareTree.locator('button[data-file-tree-path="src/planner.rs"]'),
  ).toBeAttached();
  expect(await baseSelect.evaluate((select) => select.stableBaseSelectorProbe)).toBe(true);
});

test("keeps compact review controls and available panes inside the workspace", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  const branchMode = tasksPage.locator(
    'caffold-segmented-control[data-detail-view-switch] button[data-segmented-value="branch"]',
  );
  const workingMode = tasksPage.locator(
    'caffold-segmented-control[data-detail-view-switch] button[data-segmented-value="working"]',
  );
  const inactiveDivider = await branchMode.evaluate((button) => {
    const style = getComputedStyle(button, "::before");
    return {
      height: Number.parseFloat(style.height),
      opacity: Number.parseFloat(style.opacity),
    };
  });
  expect(inactiveDivider.height).toBeGreaterThanOrEqual(12);
  expect(inactiveDivider.height).toBeLessThanOrEqual(16);
  expect(inactiveDivider.opacity).toBeGreaterThan(0);
  await expect
    .poll(() =>
      workingMode.evaluate((button) =>
        Number.parseFloat(getComputedStyle(button, "::before").opacity),
      ),
    )
    .toBe(0);

  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await expect
    .poll(() =>
      branchMode.evaluate((button) =>
        Number.parseFloat(getComputedStyle(button, "::before").opacity),
      ),
    )
    .toBe(0);
  await branchMode.click();
  await expect
    .poll(() =>
      workingMode.evaluate((button) =>
        Number.parseFloat(getComputedStyle(button, "::before").opacity),
      ),
    )
    .toBeGreaterThan(0);
  await expect
    .poll(() =>
      branchMode.evaluate((button) =>
        Number.parseFloat(getComputedStyle(button, "::before").opacity),
      ),
    )
    .toBe(0);

  const longBaseRef =
    "origin/feature/this-is-a-very-long-branch-name-used-for-responsive-review-testing";
  const compareTree = taskReview.locator("caffold-git-compare-tree");
  const compareHeader = compareTree.locator(".compare-tree-panel > header");
  const baseSelect = compareTree.getByLabel("Branch comparison base");
  await baseSelect.selectOption(longBaseRef);
  await expect(baseSelect).toHaveValue(longBaseRef);
  await expect(compareHeader.locator(".compare-line-stats")).toBeVisible();
  const compareHeaderMetrics = await compareHeader.evaluate((header) => {
    const primary = header.querySelector(".compare-tree-primary");
    const secondary = header.querySelector(".compare-tree-secondary");
    const title = header.querySelector("h2");
    const base = header.querySelector(".compare-base");
    const label = header.querySelector(".compare-base-label");
    const chevron = header.querySelector(".compare-base-icon");
    const select = header.querySelector("select[data-compare-base-ref]");
    const baseStyle = getComputedStyle(base);
    return {
      height: header.getBoundingClientRect().height,
      titleFontSize: Number.parseFloat(getComputedStyle(title).fontSize),
      selectHeight: select.getBoundingClientRect().height,
      labelOverflows: label.scrollWidth > label.clientWidth,
      labelClipsVertically: label.scrollHeight > label.clientHeight + 1,
      primaryBeforeSecondary:
        primary.getBoundingClientRect().right <=
        secondary.getBoundingClientRect().left + 1,
      labelBelowTitle:
        label.getBoundingClientRect().top >=
        title.getBoundingClientRect().bottom - 1,
      chevronVisible: chevron.getClientRects().length > 0,
      baseBorderWidth:
        Number.parseFloat(baseStyle.borderTopWidth) +
        Number.parseFloat(baseStyle.borderRightWidth) +
        Number.parseFloat(baseStyle.borderBottomWidth) +
        Number.parseFloat(baseStyle.borderLeftWidth),
    };
  });
  expect(compareHeaderMetrics.labelOverflows).toBe(true);
  expect(compareHeaderMetrics.labelClipsVertically).toBe(false);
  expect(compareHeaderMetrics.primaryBeforeSecondary).toBe(true);
  expect(compareHeaderMetrics.labelBelowTitle).toBe(true);
  expect(compareHeaderMetrics.chevronVisible).toBe(true);
  expect(compareHeaderMetrics.baseBorderWidth).toBe(0);
  expect(compareHeaderMetrics.selectHeight).toBeGreaterThan(0);
  if (testInfo.project.name !== "desktop") {
    expect(compareHeaderMetrics.selectHeight).toBeGreaterThanOrEqual(40);
  }
  await stabilizeDynamicText(page);
  await captureReviewScreenshot(page, testInfo, "tasks-branch-base-selector");

  await workingMode.click();
  const changesHeader = taskReview.locator(
    "caffold-git-diff-changes-tree .changes-tree-panel > header",
  );
  await expect(changesHeader).toBeVisible();
  await expect(changesHeader.locator(".changes-branch")).toBeVisible();
  const changesHeaderMetrics = await changesHeader.evaluate((header) => {
    const branch = header.querySelector(".changes-branch");
    return {
      height: header.getBoundingClientRect().height,
      titleFontSize: Number.parseFloat(
        getComputedStyle(header.querySelector("h2")).fontSize,
      ),
      branchClipsVertically: branch.scrollHeight > branch.clientHeight + 1,
    };
  });
  expect(changesHeaderMetrics.branchClipsVertically).toBe(false);
  expect(
    Math.abs(compareHeaderMetrics.height - changesHeaderMetrics.height),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(
      compareHeaderMetrics.titleFontSize - changesHeaderMetrics.titleFontSize,
    ),
  ).toBeLessThanOrEqual(0.1);
  const changesAlignment = await taskReview.evaluate((review, [summary, summaryInfo]) => {
    const changesTree = review.shadowRoot
      .querySelector("caffold-review-working-tree-changes")
      .shadowRoot.querySelector("caffold-git-diff-changes-tree");
    const header = changesTree.shadowRoot.querySelector(
      ".changes-tree-panel > header",
    );
    const count = header.querySelector(".change-count");
    const controls = [...review.shadowRoot.querySelectorAll(
      'caffold-segmented-control[data-review-axis="navigator"]',
    )].find((control) => control.getClientRects().length > 0);
    const controlsRect = controls.getBoundingClientRect();
    const rootStyle = getComputedStyle(document.documentElement);
    const info = summaryInfo.getBoundingClientRect();
    const square = getComputedStyle(summaryInfo, "::before");
    return {
      // The Detail header's last button stands this far from its end: its
      // square, or its icon where a phone draws no square.
      detailRightInset:
        summary.getBoundingClientRect().right -
        (square.backgroundColor === "rgba(0, 0, 0, 0)"
          ? summaryInfo.querySelector("svg").getBoundingClientRect().right
          : info.right - Number.parseFloat(square.right)),
      controlRightInset: header.getBoundingClientRect().right - controlsRect.right,
      labelGap: controlsRect.left - count.getBoundingClientRect().right,
      expectedLabelGap:
        Number.parseFloat(rootStyle.getPropertyValue("--interface-space-5")) *
        Number.parseFloat(rootStyle.fontSize),
    };
  }, await elementHandles(page.locator("caffold-detail-layout"), [
    ".detail-layout-summary",
    ".task-detail-info-button",
  ]));
  expect(
    Math.abs(
      changesAlignment.controlRightInset - changesAlignment.detailRightInset,
    ),
  ).toBeLessThan(0.1);
  expect(changesAlignment.labelGap).toBeGreaterThanOrEqual(
    changesAlignment.expectedLabelGap - 1,
  );

  await taskReview
    .locator(
      'caffold-segmented-control[data-review-axis="navigator"]:visible '
        + 'button[data-segmented-value="files"]',
    )
    .click();
  const filesHeader = taskReview.locator(
    "caffold-file-list .file-list-panel > header",
  );
  await expect(filesHeader).toBeVisible();
  await expect(filesHeader.locator(".entry-count")).toBeVisible();
  await expect(filesHeader.locator(".git-summary")).toBeVisible();
  const filesHeaderMetrics = await filesHeader.evaluate((header) => {
    const branch = header.querySelector(".git-summary");
    return {
      height: header.getBoundingClientRect().height,
      titleFontSize: Number.parseFloat(
        getComputedStyle(header.querySelector("h2")).fontSize,
      ),
      branchClipsVertically: branch.scrollHeight > branch.clientHeight + 1,
    };
  });
  expect(filesHeaderMetrics.branchClipsVertically).toBe(false);
  expect(
    Math.abs(filesHeaderMetrics.height - changesHeaderMetrics.height),
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(filesHeaderMetrics.titleFontSize - changesHeaderMetrics.titleFontSize),
  ).toBeLessThanOrEqual(0.1);
  const filesAlignment = await taskReview.evaluate((review, header) => {
    const count = header.querySelector(".entry-count");
    const controls = [...review.shadowRoot.querySelectorAll(
      'caffold-segmented-control[data-review-axis="navigator"]',
    )].find((control) => control.getClientRects().length > 0);
    const rootStyle = getComputedStyle(document.documentElement);
    return {
      labelGap:
        controls.getBoundingClientRect().left -
        count.getBoundingClientRect().right,
      expectedLabelGap:
        Number.parseFloat(rootStyle.getPropertyValue("--interface-space-5")) *
        Number.parseFloat(rootStyle.fontSize),
    };
  }, await filesHeader.elementHandle());
  expect(filesAlignment.labelGap).toBeGreaterThanOrEqual(
    filesAlignment.expectedLabelGap - 1,
  );

  await taskReview
    .locator(
      'caffold-segmented-control[data-review-axis="navigator"]:visible '
        + 'button[data-segmented-value="changes"]',
    )
    .click();
  await expect(
    tasksPage.locator(
      "caffold-segmented-control[data-detail-view-switch] button",
    ),
  ).toHaveCount(3);
  await expect(taskReview.locator(".task-review-toolbar")).toHaveCount(0);

  const layout = await taskReview.evaluate((element, [detailSwitch, tasksPage, appSurface]) => {
    const workspace = element.shadowRoot.querySelector(".task-review-workspace");
    const pageRect = tasksPage.getBoundingClientRect();
    const workspaceRect = workspace.getBoundingClientRect();
    const navigator = element.shadowRoot.querySelector(".task-review-navigator-pane");
    const viewer = element.shadowRoot.querySelector(".task-review-viewer-pane");
    const detailSwitchRect = detailSwitch.getBoundingClientRect();
    const detailSwitchStyle = getComputedStyle(detailSwitch);
    const rootFontSize = Number.parseFloat(
      getComputedStyle(document.documentElement).fontSize,
    );
    return {
      leftGap: Math.abs(workspaceRect.left - pageRect.left),
      rightGap: Math.abs(workspaceRect.right - pageRect.right),
      horizontalOverflow: workspace.scrollWidth > workspace.clientWidth,
      navigatorWidth: navigator.getBoundingClientRect().width,
      viewerWidth: viewer.getBoundingClientRect().width,
      reviewWidth: element.getBoundingClientRect().width,
      rootFontSize,
      detailSwitch: {
        width: detailSwitchRect.width,
        height: detailSwitchRect.height,
        borderInlineWidth:
          Number.parseFloat(detailSwitchStyle.borderLeftWidth) +
          Number.parseFloat(detailSwitchStyle.borderRightWidth),
        gridAutoColumns: detailSwitchStyle.gridAutoColumns,
        // The Task workspace, which the view switch's look follows.
        appWidth: appSurface.getBoundingClientRect().width,
        insidePage:
          detailSwitchRect.left >= pageRect.left - 1 &&
          detailSwitchRect.right <= pageRect.right + 1,
        buttonFontSizes: [...detailSwitch.shadowRoot.querySelectorAll("button")].map(
          (button) => getComputedStyle(button).fontSize,
        ),
        segments: [...detailSwitch.shadowRoot.querySelectorAll("button")].map((button) => {
          const label = button.querySelector(":scope > span");
          const labelStyle = getComputedStyle(label);
          const textRange = document.createRange();
          textRange.selectNodeContents(label);
          return {
            buttonWidth: button.getBoundingClientRect().width,
            labelShown:
              getComputedStyle(button.querySelector(".segmented-choice-label")).display !== "none",
            paddingInline:
              Number.parseFloat(labelStyle.paddingLeft) +
              Number.parseFloat(labelStyle.paddingRight),
            textWidth: textRange.getBoundingClientRect().width,
          };
        }),
      },
      layoutStartsAtWorkspaceTop:
        Math.abs(
          element.shadowRoot.querySelector(".task-review-layout").getBoundingClientRect().top -
            workspaceRect.top,
        ) <= 1,
      // Review's choice bars: the shown list's Changes and Files at its
      // heading's end, and the file's representations in its header, which
      // stands even before a file is chosen.
      paneControls: [
        ...element.shadowRoot.querySelectorAll('caffold-segmented-control[data-review-axis="navigator"]'),
        ...element.shadowRoot
          .querySelector("caffold-review-selected-file")
          .shadowRoot.querySelector("caffold-review-file-viewer")
          .shadowRoot.querySelectorAll(".viewer-change-control"),
      ]
        .filter((control) => control.getClientRects().length > 0)
        .map((control) => {
          let slot = control.assignedSlot;
          while (slot?.assignedSlot) slot = slot.assignedSlot;
          const header = (slot ?? control).closest("header").getBoundingClientRect();
          const bounds = control.getBoundingClientRect();
          const style = getComputedStyle(control);
          const buttons = [...control.shadowRoot.querySelectorAll("button")];
          return {
            name: control.getAttribute("aria-label"),
            width: bounds.width,
            height: bounds.height,
            borderInlineWidth:
              Number.parseFloat(style.borderLeftWidth) +
              Number.parseFloat(style.borderRightWidth),
            buttonWidths: buttons.map((button) => button.getBoundingClientRect().width),
            buttonHeights: buttons.map((button) => button.getBoundingClientRect().height),
            labelsShown: buttons.map((button) =>
              getComputedStyle(button.querySelector(".segmented-choice-label")).display !== "none"),
            top: bounds.top - header.top,
            bottom: header.bottom - bounds.bottom,
          };
        }),
    };
  }, [
    await page.locator("caffold-segmented-control[data-detail-view-switch]").elementHandle(),
    await page.locator("caffold-tasks-page").elementHandle(),
    await page.locator(".task-workspace-surface").elementHandle(),
  ]);

  expect(layout.leftGap).toBeLessThanOrEqual(1);
  expect(layout.rightGap).toBeLessThanOrEqual(1);
  expect(layout.horizontalOverflow).toBe(false);
  expect(layout.navigatorWidth).toBeGreaterThanOrEqual(220);
  if (testInfo.project.name === "phone") {
    expect(layout.viewerWidth).toBe(0);
  } else {
    expect(layout.viewerWidth).toBeGreaterThanOrEqual(360);
  }
  expect(layout.layoutStartsAtWorkspaceTop).toBe(true);
  expect(layout.detailSwitch.gridAutoColumns).toBe("max-content");
  expect(layout.detailSwitch.insidePage).toBe(true);

  const expectedLabelPaddingInline =
    layout.rootFontSize * (testInfo.project.name === "phone" ? 0.75 : 1);
  // A choice is at least a compact touch target wide: 1.875rem, or the 40px
  // floor on a touch screen.
  const compactTarget = Math.max(
    layout.rootFontSize * 1.875,
    testInfo.project.name === "desktop" ? 0 : 40,
  );
  for (const segment of layout.detailSwitch.segments) {
    // The labels stand beside the title where the workspace is at least 66.5rem.
    expect(segment.labelShown).toBe(
      layout.detailSwitch.appWidth >= layout.rootFontSize * 66.5,
    );
    expect(segment.paddingInline).toBeCloseTo(expectedLabelPaddingInline, 1);
    expect(segment.buttonWidth).toBeCloseTo(
      Math.max(compactTarget, segment.textWidth + segment.paddingInline),
      0,
    );
  }
  expect(layout.detailSwitch.width).toBeCloseTo(
    layout.detailSwitch.borderInlineWidth +
      layout.detailSwitch.segments.reduce(
        (width, segment) => width + segment.buttonWidth,
        0,
      ),
    0,
  );
  expect(layout.detailSwitch.height).toBeCloseTo(
    layout.rootFontSize * 1.875,
    0,
  );
  for (const fontSize of layout.detailSwitch.buttonFontSizes) {
    expect(Number.parseFloat(fontSize)).toBeCloseTo(
      layout.rootFontSize * 0.75,
      1,
    );
  }

  // Each bar is as wide as its choices, each at least a touch target, and
  // shows its labels where its container leaves the title 12rem beside them:
  // the navigator pane from 26.5rem, the Task workspace from 50.25rem for the
  // file's two representations.
  expect(layout.paneControls.map(({ name }) => name)).toEqual(
    testInfo.project.name === "phone"
      ? ["Review navigator"]
      : ["Review navigator", "Change view"],
  );
  for (const control of layout.paneControls) {
    const container = control.name === "Review navigator"
      ? [layout.navigatorWidth, 26.5]
      : [layout.detailSwitch.appWidth, 50.25];
    const labels = container[0] >= layout.rootFontSize * container[1];
    expect(control.labelsShown, control.name).toEqual(control.buttonWidths.map(() => labels));
    expect(control.width, control.name).toBeCloseTo(
      control.borderInlineWidth +
        control.buttonWidths.reduce((width, button) => width + button, 0),
      0,
    );
    for (const width of control.buttonWidths) {
      expect(width, control.name).toBeGreaterThanOrEqual(compactTarget - 0.5);
    }
    // Centred above the heading's bottom line, with room on both sides.
    expect(Math.abs(control.top - (control.bottom - 1)), control.name).toBeLessThan(0.5);
    expect(control.top, control.name).toBeGreaterThanOrEqual(
      testInfo.project.name === "desktop" ? 7 : 3,
    );
  }
  const heights = layout.paneControls.map(({ height }) => height);
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThanOrEqual(1);
  if (testInfo.project.name !== "desktop") {
    expect(Math.max(...heights)).toBeLessThanOrEqual(34);
    expect(
      Math.min(...layout.paneControls.flatMap(({ buttonHeights }) => buttonHeights)),
    ).toBeGreaterThanOrEqual(40);
  }

  await expect(
    taskReview.locator('caffold-segmented-control[data-review-axis="navigator"]:visible button'),
  ).toHaveCount(2);
  await expect(
    taskReview.locator("caffold-review-file-viewer .viewer-change-control button"),
  ).toHaveCount(2);
});

test("keeps a 180-file change set inspectable without clipping its identity", { tag: "@server-changes" }, async ({
  page,
}) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page, {
    configureReview(review) {
      review.largeChangeSet = true;
    },
  });
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const changes = taskReview.locator("caffold-git-diff-changes-tree");
  await expect(changes.locator('button[data-file-tree-kind="file"]')).toHaveCount(184);
  const longPath = changes.locator(
    'button[data-file-tree-relative-path="generated/deep/review/file-180-with-a-long-review-name.rs"]',
  );
  await expect(longPath).toHaveAttribute(
    "title",
    "generated/deep/review/file-180-with-a-long-review-name.rs",
  );
});

test("scrolls the exact visible Review tree and diff through the workspace root", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const viewport = page.viewportSize();
  await page.setViewportSize({ ...viewport, height: 360 });
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page, {
    configureReview(review) {
      review.largeChangeSet = true;
      review.wideTreeEntry = true;
      review.workingDiffText = Array.from(
        { length: 80 },
        (_, index) => `new planner behavior ${index + 1} ${
          "intrinsically-wide-diff-segment-".repeat(10)
        }`,
      ).join("\n+");
    },
  });
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();

  const treeScroll = taskReview.locator(
    "caffold-git-diff-changes-tree .file-tree-scroll",
  );
  const workspace = page.locator(".task-workspace-surface");
  const selector = page.locator("caffold-scroll-surface-selector > dialog:modal");
  const hud = page.locator(
    "caffold-app-shell > caffold-keyboard-navigation-presentation > caffold-scroll-mode-hud .scroll-mode-status",
  );
  await expect.poll(() => treeScroll.evaluate(
    (element) => element.scrollHeight > element.clientHeight + 1,
  )).toBe(true);
  await expect.poll(() => treeScroll.evaluate(
    (element) => element.scrollWidth > element.clientWidth + 1,
  )).toBe(true);

  if (testInfo.project.name === "phone") {
    await workspace.focus();
    await page.keyboard.press("s");
    await expect(selector).toBeHidden();
    await expect(hud).toContainText("Scroll: Working tree changes");
    await expect(hud.locator("[data-scroll-mode-shortcut-help]"))
      .toContainText("?");
    await page.keyboard.press("l");
    await expect.poll(() => treeScroll.evaluate((element) => element.scrollLeft))
      .toBeGreaterThan(0);
    await page.keyboard.press("j");
    await expect.poll(() => treeScroll.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    await treeScroll.evaluate((element) => {
      element.scrollTop = 0;
      element.scrollLeft = 0;
    });
  }

  await taskReview
    .locator('caffold-git-diff-changes-tree button[data-file-tree-relative-path="planner.rs"]')
    .click();
  const diffScroll = taskReview.locator(
    "caffold-review-file-viewer:not([hidden]) caffold-diff-viewer .diff-lines",
  );
  await expect(diffScroll).toContainText("new planner behavior 80");
  await expect.poll(() => diffScroll.evaluate(
    (element) => element.scrollHeight > element.clientHeight + 1,
  )).toBe(true);
  await expect.poll(() => diffScroll.evaluate(
    (element) => element.scrollWidth > element.clientWidth + 1,
  )).toBe(true);

  await workspace.focus();
  await page.keyboard.press("s");
  // Below a wide window an open file takes the width: the phone shows it
  // alone and the drawer folds the list away.
  if (testInfo.project.name !== "desktop") {
    await expect(selector).toBeHidden();
    await expect(hud).toContainText("Scroll: planner.rs diff");
  } else {
    await expect(selector).toBeVisible();
    const badges = selector.locator("button[data-scroll-surface-code]");
    await expect(badges).toHaveCount(2);
    expect(new Set(await badges.evaluateAll((elements) =>
      elements.map((element) => element.getAttribute("aria-label")
        .replace(/^[A-Z]+ — /, ""))
    ))).toEqual(new Set(["Working tree changes", "planner.rs diff"]));

    const treeBadge = selector.getByLabel(
      /^[A-Z]+ — Working tree changes$/,
    );
    await treeBadge.click();
    const diffBeforeTreeScroll = await diffScroll.evaluate(
      (element) => element.scrollTop,
    );
    await page.keyboard.press("j");
    await expect.poll(() => treeScroll.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    expect(await diffScroll.evaluate((element) => element.scrollTop)).toBe(
      diffBeforeTreeScroll,
    );
    await page.keyboard.press("Escape");

    await workspace.focus();
    await page.keyboard.press("s");
    await selector.getByLabel(/^[A-Z]+ — planner\.rs diff$/).click();
    await expect(hud).toContainText("Scroll: planner.rs diff");
  }

  const treeBeforeDiffScroll = await treeScroll.evaluate(
    (element) => element.scrollTop,
  );
  const treeHorizontalBeforeDiffScroll = await treeScroll.evaluate(
    (element) => element.scrollLeft,
  );
  await expect(hud.locator("[data-scroll-mode-shortcut-help]"))
    .toContainText("?");
  await page.keyboard.press("l");
  await expect.poll(() => diffScroll.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(0);
  expect(await treeScroll.evaluate((element) => element.scrollLeft)).toBe(
    treeHorizontalBeforeDiffScroll,
  );
  await page.keyboard.press("j");
  await expect.poll(() => diffScroll.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  expect(await treeScroll.evaluate((element) => element.scrollTop)).toBe(
    treeBeforeDiffScroll,
  );
  await page.keyboard.press("Escape");
  await expect(hud).toBeHidden();
});

test("maps the visible source line when Diff and Source representations switch", { tag: "@all-viewports" }, async ({
  page,
}) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await taskReview.getByRole("button", { name: "Files", exact: true }).click();
  await taskReview
    .locator('caffold-file-navigator button[data-file-tree-path="src/planner.rs"]')
    .click();
  await taskReview.getByRole("button", { name: "Source", exact: true }).click();

  const viewer = taskReview.locator("caffold-review-file-viewer");
  const viewerAxis = taskReview.locator(
    'caffold-review-file-viewer .viewer-change-control',
  );
  const controlMetrics = () => viewerAxis.evaluate((group) => {
    const selected = group.shadowRoot.querySelector(
      'button[aria-pressed="true"] > span',
    );
    const groupRect = group.getBoundingClientRect();
    const selectedRect = selected.getBoundingClientRect();
    return {
      groupLeft: groupRect.left,
      groupRight: groupRect.right,
      groupWidth: groupRect.width,
      selectedLeft: selectedRect.left,
      selectedRight: selectedRect.right,
      selectedOverflow: selected.scrollWidth > selected.clientWidth,
      selectedShadow: getComputedStyle(selected).boxShadow,
    };
  });
  const sourceControl = await controlMetrics();
  expect(sourceControl.selectedLeft).toBeGreaterThanOrEqual(sourceControl.groupLeft - 1);
  expect(sourceControl.selectedRight).toBeLessThanOrEqual(sourceControl.groupRight + 1);
  expect(sourceControl.selectedOverflow).toBe(false);
  expect(sourceControl.selectedShadow).toContain("0px 0px 0px 1px");

  await expect(viewer.locator("caffold-code-viewer")).toBeVisible();
  await expect(viewer.locator("caffold-code-viewer header")).toHaveCount(0);
  const codeScroll = viewer.locator("caffold-code-viewer .code-lines");
  await expect.poll(() => codeScroll.evaluate(
    (element) => element.scrollHeight > element.clientHeight + 1,
  )).toBe(true);
  await codeScroll.locator(".line-code").first().evaluate((element) => {
    element.textContent = "intrinsically-wide-source-segment-".repeat(20);
  });
  await expect.poll(() => codeScroll.evaluate(
    (element) => element.scrollWidth > element.clientWidth + 1,
  )).toBe(true);
  const scrollSelector = page.locator(
    "caffold-scroll-surface-selector > dialog:modal",
  );
  const workspaceHud = page.locator(
    "caffold-app-shell > caffold-keyboard-navigation-presentation > caffold-scroll-mode-hud .scroll-mode-status",
  );
  await page.locator(".task-workspace-surface").focus();
  await page.keyboard.press("s");
  await expect.poll(async () =>
    await scrollSelector.isVisible() || await workspaceHud.isVisible()
  ).toBe(true);
  if (await scrollSelector.isVisible()) {
    await scrollSelector.getByLabel(/^[A-Z]+ — planner\.rs source$/).click();
  }
  await expect(workspaceHud).toContainText("Scroll: planner.rs source");
  await expect(workspaceHud.locator("[data-scroll-mode-shortcut-help]"))
    .toContainText("?");
  await page.keyboard.press("l");
  await expect.poll(() => codeScroll.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(0);
  await page.keyboard.press("j");
  await expect.poll(() => codeScroll.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await expect(workspaceHud).toBeHidden();

  expect(await viewer.evaluate((element) => element.scrollToLine(60))).toBe(true);
  await expect
    .poll(() => viewer.evaluate((element) => element.visibleLine()))
    .toBeGreaterThan(1);
  const sourceLine = await viewer.evaluate((element) => element.visibleLine());
  expect(sourceLine).toBeLessThanOrEqual(60);

  await taskReview.getByRole("button", { name: "Diff", exact: true }).click();
  const diffControl = await controlMetrics();
  expect(Math.abs(diffControl.groupWidth - sourceControl.groupWidth)).toBeLessThanOrEqual(1);
  expect(Math.abs(diffControl.groupRight - sourceControl.groupRight)).toBeLessThanOrEqual(1);
  expect(diffControl.selectedLeft).toBeGreaterThanOrEqual(diffControl.groupLeft - 1);
  expect(diffControl.selectedRight).toBeLessThanOrEqual(diffControl.groupRight + 1);
  expect(diffControl.selectedOverflow).toBe(false);
  expect(diffControl.selectedShadow).toContain("0px 0px 0px 1px");
  await expect(viewer.locator("caffold-diff-viewer")).toBeVisible();
  await expect.poll(() => viewer.evaluate((element) => element.visibleLine())).toBe(60);

  await taskReview.getByRole("button", { name: "Source", exact: true }).click();
  const restoredSourceControl = await controlMetrics();
  expect(
    Math.abs(restoredSourceControl.groupRight - sourceControl.groupRight),
  ).toBeLessThanOrEqual(1);
  expect(restoredSourceControl.selectedRight).toBeLessThanOrEqual(
    restoredSourceControl.groupRight + 1,
  );
  await expect(viewer.locator("caffold-code-viewer")).toBeVisible();
  await expect
    .poll(() => viewer.evaluate((element) => element.visibleLine()))
    .toBe(sourceLine);

  await viewer.evaluate((element) => {
    element.setFile({
      path: "src/planner.rs",
      content: "horizontal-only-source-segment-".repeat(30),
    });
  });
  await expect(codeScroll).toContainText("horizontal-only-source-segment");
  await expect.poll(() => codeScroll.evaluate(
    (element) => element.scrollHeight <= element.clientHeight + 1,
  )).toBe(true);
  await expect.poll(() => codeScroll.evaluate(
    (element) => element.scrollWidth > element.clientWidth + 1,
  )).toBe(true);
  await page.locator(".task-workspace-surface").focus();
  await page.keyboard.press("s");
  await expect.poll(async () =>
    await scrollSelector.isVisible() || await workspaceHud.isVisible()
  ).toBe(true);
  if (await scrollSelector.isVisible()) {
    await scrollSelector.getByLabel(/^[A-Z]+ — planner\.rs source$/).click();
  }
  await expect(workspaceHud).toContainText("Scroll: planner.rs source");
  await expect(workspaceHud.locator("[data-scroll-mode-shortcut-help]"))
    .toContainText("?");
  await page.keyboard.press("l");
  await expect.poll(() => codeScroll.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(0);
  await page.keyboard.press("Escape");

  await taskReview.getByRole("button", { name: "Diff", exact: true }).click();
  const horizontalDiff = viewer.locator("caffold-diff-viewer .diff-lines");
  await viewer.locator("caffold-diff-viewer").evaluate((element) => {
    element.diff = {
      diff: [
        "@@ -1 +1 @@",
        "-short",
        `+${"horizontal-only-diff-segment-".repeat(30)}`,
      ].join("\n"),
    };
  });
  await expect(horizontalDiff).toContainText("horizontal-only-diff-segment");
  await expect.poll(() => horizontalDiff.evaluate(
    (element) => element.scrollHeight <= element.clientHeight + 1,
  )).toBe(true);
  await expect.poll(() => horizontalDiff.evaluate(
    (element) => element.scrollWidth > element.clientWidth + 1,
  )).toBe(true);
  await page.locator(".task-workspace-surface").focus();
  await page.keyboard.press("s");
  await expect.poll(async () =>
    await scrollSelector.isVisible() || await workspaceHud.isVisible()
  ).toBe(true);
  if (await scrollSelector.isVisible()) {
    await scrollSelector.getByLabel(/^[A-Z]+ — planner\.rs diff$/).click();
  }
  await expect(workspaceHud).toContainText("Scroll: planner.rs diff");
  await expect(workspaceHud.locator("[data-scroll-mode-shortcut-help]"))
    .toContainText("?");
  await page.keyboard.press("l");
  await expect.poll(() => horizontalDiff.evaluate(
    (element) => element.scrollLeft,
  )).toBeGreaterThan(0);
  await page.keyboard.press("Escape");
});

test("rejects a late compare response after the Branch base changes again", { tag: "@server-changes" }, async ({
  page,
}) => {
  const { reviewScenario, taskScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await selectTaskReviewScope(tasksPage, "branch");

  const compareTree = taskReview.locator("caffold-git-compare-tree");
  const baseSelect = compareTree.getByLabel("Branch comparison base");
  await expect(baseSelect).toHaveValue("origin/main");
  await baseSelect.evaluate((select) => {
    select.stableBaseSelectorProbe = true;
  });

  reviewScenario.setCompareDelay("origin/release", 250);
  const before = reviewScenario.gitCompareRequests;
  await baseSelect.selectOption("origin/release");
  await expect.poll(() => reviewScenario.gitCompareRequests).toBeGreaterThan(before);
  await baseSelect.selectOption("main");
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?scope=branch&base=main`,
  );
  await page.waitForTimeout(300);

  await expect(baseSelect).toHaveValue("main");
  await expect(
    compareTree.locator('button[data-file-tree-path="src/planner.rs"]'),
  ).toBeAttached();
  await expect(
    compareTree.locator('button[data-file-tree-path="src/release.rs"]'),
  ).toHaveCount(0);
  expect(await baseSelect.evaluate((select) => select.stableBaseSelectorProbe)).toBe(true);
});

async function emitGitRefsChanged(page) {
  await page.evaluate(() => {
    const source = window.__caffoldMockEventSources.find(
      (candidate) =>
        candidate.url.startsWith("/api/watch?") && candidate.readyState !== 2,
    );
    if (!source) {
      throw new Error("Missing Task Review watch source");
    }
    source.emit("change", {
      revision: Date.now(),
      paths: [],
      gitStatusChanged: false,
      gitRefsChanged: true,
      overflow: false,
    });
  });
}

async function emitGitStatusChanged(page, paths) {
  await page.evaluate((changedPaths) => {
    const source = window.__caffoldMockEventSources.find(
      (candidate) =>
        candidate.url.startsWith("/api/watch?") && candidate.readyState !== 2,
    );
    if (!source) {
      throw new Error("Missing Task Review watch source");
    }
    source.emit("change", {
      revision: Date.now(),
      paths: changedPaths,
      gitStatusChanged: true,
      gitRefsChanged: false,
      overflow: false,
    });
  }, paths);
}

async function controlPageVisibility(page) {
  await page.addInitScript(() => {
    window.__caffoldVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => window.__caffoldVisibilityState,
    });
  });
}

// The watch must have been ready once for the return to count as a recovery.
async function leavePage(page) {
  await page.evaluate(() => {
    const source = window.__caffoldMockEventSources.find(
      (candidate) =>
        candidate.url.startsWith("/api/watch?") && candidate.readyState !== 2,
    );
    if (!source) {
      throw new Error("Missing Task Review watch source");
    }
    source.emit("ready", {
      revision: 1,
      scopePath: "src",
      repositoryRootPath: "src",
    });
    window.__caffoldVisibilityState = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__caffoldMockEventSources
          .filter((source) => source.url.startsWith("/api/watch?"))
          .every((source) => source.readyState === 2),
      ),
    )
    .toBe(true);
}

async function returnToPage(page) {
  await page.evaluate(() => {
    window.__caffoldVisibilityState = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

test("ends a changed file with the files before and after it in the list's order", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { reviewScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const files = taskReview.locator(
    'caffold-git-diff-changes-tree button[data-file-tree-kind="file"]',
  );
  await expect(files.first()).toBeVisible();
  const listed = () =>
    files.evaluateAll((buttons) =>
      buttons.map((button) => button.dataset.fileTreeRelativePath)
    );
  const order = await listed();
  expect(order.length).toBeGreaterThanOrEqual(3);
  const name = (path) => path.split("/").at(-1);
  const cards = taskReview.getByRole("navigation", { name: "Changed files" });
  const previous = cards.locator(".viewer-adjacent-previous");
  const next = cards.locator(".viewer-adjacent-next");

  await files.nth(1).click();
  await expect(previous).toContainText(`Previous ${name(order[0])}`);
  await expect(next).toContainText(`Next ${name(order[2])}`);
  // A diff shorter than the viewer ends with the cards, whose band keeps the
  // room left for the conversation's button under them and so reaches the
  // viewer's bottom.
  const [cardsBox, viewerBox] = await Promise.all([
    cards.boundingBox(),
    taskReview.locator("caffold-diff-viewer").boundingBox(),
  ]);
  expect(Math.abs(cardsBox.y + cardsBox.height - (viewerBox.y + viewerBox.height)))
    .toBeLessThanOrEqual(1);

  await next.click();
  await expect(files.nth(2)).toHaveAttribute("aria-current", "true");
  await expect(previous).toContainText(name(order[1]));

  await files.first().click();
  await expect(next).toContainText(name(order[1]));
  await expect(previous).toHaveCount(0);
  await files.last().click();
  await expect(previous).toContainText(name(order.at(-2)));
  await expect(next).toHaveCount(0);

  // A file the list gains while another is open joins the cards.
  const lib = order.indexOf("lib.rs");
  await files.nth(lib).click();
  await expect(next).toContainText(`Next ${name(order[lib + 1])}`);
  reviewScenario.includeLiveFile = true;
  await page.evaluate(() => {
    const source = window.__caffoldMockEventSources.find(
      (candidate) =>
        candidate.url.startsWith("/api/watch?") && candidate.readyState !== 2,
    );
    source?.emit("change", {
      revision: 4,
      paths: ["src/live-update.rs"],
      gitStatusChanged: true,
      gitRefsChanged: false,
      overflow: false,
    });
  });
  await expect(files).toHaveCount(order.length + 1);
  const updated = await listed();
  expect(updated[updated.indexOf("lib.rs") + 1]).toBe("live-update.rs");
  await expect(next).toContainText("Next live-update.rs");

  // Source reads the file from disk, which the fixture keeps for planner.rs.
  const planner = updated.indexOf("planner.rs");
  await files.nth(planner).click();
  await taskReview.getByRole("button", { name: "Source", exact: true }).click();
  await expect(taskReview.locator("caffold-code-viewer")).toBeVisible();
  await expect(previous).toContainText(name(updated[planner - 1]));

  await taskReview.getByRole("button", { name: "Files", exact: true }).click();
  await expect(cards).toHaveCount(0);
});

test("keeps a card for a file at the repository root as tall as one with a folder", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await taskReview
    .locator('caffold-git-diff-changes-tree button[data-file-tree-relative-path="lib.rs"]')
    .click();
  const cards = taskReview.getByRole("navigation", { name: "Changed files" });
  const previous = cards.locator(".viewer-adjacent-previous");
  const next = cards.locator(".viewer-adjacent-next");

  await expect(previous).toContainText("Previous planner.rs");
  await expect(previous.locator(".viewer-adjacent-folder")).toHaveText("tests");
  await expect(next).toContainText("Next planner.rs");
  await expect(next.locator(".viewer-adjacent-folder")).toHaveText("");
  const [previousBox, nextBox] = await Promise.all([
    previous.boundingBox(),
    next.boundingBox(),
  ]);
  expect(nextBox.height).toBe(previousBox.height);
});

test("lines the previous card's folder up with its file name in either reading direction", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await taskReview
    .locator('caffold-git-diff-changes-tree button[data-file-tree-relative-path="lib.rs"]')
    .click();
  // Found by class: the cards' accessible name follows the display language.
  const previous = taskReview.locator(
    "nav.viewer-adjacent-files .viewer-adjacent-previous",
  );
  // The folder is short, so its line shows where it is set, not an ellipsis.
  await expect(previous.locator(".viewer-adjacent-folder")).toHaveText("tests");
  const name = previous.locator(".viewer-adjacent-name bdi");
  const folder = previous.locator(".viewer-adjacent-folder > span");
  const edges = async () => {
    const [nameBox, folderBox] = await Promise.all([
      name.boundingBox(),
      folder.boundingBox(),
    ]);
    return {
      left: folderBox.x - nameBox.x,
      right: folderBox.x + folderBox.width - (nameBox.x + nameBox.width),
    };
  };

  await expect.poll(async () => (await edges()).left).toBeCloseTo(0, 0);
  await setPageDisplayLocale(page, "ar");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect.poll(async () => (await edges()).right).toBeCloseTo(0, 0);
});

test("stops the adjacent files higher above a phone's bottom edge", { tag: ["@desktop", "@phone"] }, async ({
  page,
}, testInfo) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await taskReview
    .locator('caffold-git-diff-changes-tree button[data-file-tree-relative-path="lib.rs"]')
    .click();
  const previous = taskReview
    .getByRole("navigation", { name: "Changed files" })
    .locator(".viewer-adjacent-previous");
  await expect(previous).toContainText("Previous planner.rs");

  // The short diff ends at the viewer's bottom with the cards, above the room
  // left for the conversation's button.
  const [previousBox, viewerBox, room, rootFontSize] = await Promise.all([
    previous.boundingBox(),
    taskReview.locator("caffold-diff-viewer").boundingBox(),
    floatingConversationRoom(taskReview),
    page.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).fontSize)),
  ]);
  const space = viewerBox.y + viewerBox.height - room - (previousBox.y + previousBox.height);
  expect(space).toBeCloseTo((testInfo.project.name === "phone" ? 1.25 : 0.75) * rootFontSize, 0);
});

test("ends a notice about a changed file with the files around it", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page, {
    configureReview(review) {
      review.edgeCaseFiles = true;
    },
  });
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await taskReview
    .locator('caffold-git-diff-changes-tree button[data-file-tree-relative-path="deleted.rs"]')
    .click();
  await taskReview.getByRole("button", { name: "Source", exact: true }).click();
  await expect(taskReview.locator("caffold-review-file-viewer"))
    .toContainText("This file was deleted in the selected scope.");
  await expect(taskReview.getByRole("navigation", { name: "Changed files" })).toBeVisible();
});

test("raises the adjacent files with a long diff's end and keeps them still sideways", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { cards, diffViewer, scrollTo } = await openLongDiff(page);
  const placement = () => cardsPlacement(diffViewer);

  // At the top the cards wait below the viewer.
  await expect.poll(async () => {
    const { band, viewer } = await placement();
    return band.top >= viewer.bottom - 1;
  }).toBe(true);

  // Halfway into the room after the last line, they come up with it.
  const { room } = await placement();
  await scrollTo({ fromEnd: room.height / 2 });
  await expect.poll(async () => {
    const { band, room } = await placement();
    return Math.abs(band.top - room.top) <= 1;
  }).toBe(true);

  // At the end they sit right after the last line, at the viewer's bottom,
  // and a sideways scroll leaves them as wide as the viewer.
  await scrollTo({ fromEnd: 0, sideways: true });
  await expect.poll(async () => {
    const { band, room, table, viewer } = await placement();
    return [
      Math.abs(band.top - room.top) <= 1,
      Math.abs(room.top - table.bottom) <= 1,
      Math.abs(band.bottom - viewer.bottom) <= 1,
      Math.abs(band.left - viewer.left) <= 1,
      Math.abs(band.width - viewer.width) <= 1,
    ];
  }).toEqual([true, true, true, true, true]);
});

test("keeps the adjacent files with the scroll while one has focus", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { cards, diffViewer, scrollTo } = await openLongDiff(page);
  await expect.poll(async () => {
    const { band, viewer } = await cardsPlacement(diffViewer);
    return band.top >= viewer.bottom - 1;
  }).toBe(true);

  // A click leaves Chromium's focus on a card, and Next keeps it when the file
  // it opens has a next file too.
  const previous = cards.locator(".viewer-adjacent-previous");
  await previous.focus();
  await expect(previous).toBeFocused();
  await expect.poll(async () => {
    const { band, viewer, scrollTop } = await cardsPlacement(diffViewer);
    return [band.top >= viewer.bottom - 1, scrollTop];
  }).toEqual([true, 0]);

  const { room } = await cardsPlacement(diffViewer);
  await scrollTo({ fromEnd: room.height / 2 });
  await expect.poll(async () => {
    const { band, room } = await cardsPlacement(diffViewer);
    return Math.abs(band.top - room.top) <= 1;
  }).toBe(true);
});

async function openLongDiff(page) {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page, {
    configureReview(review) {
      review.workingDiffText = `${"wide ".repeat(60)}\n+${longDiffText("working line")}`;
    },
  });
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await taskReview
    .locator('caffold-git-diff-changes-tree button[data-file-tree-relative-path="planner.rs"]')
    .click();
  await expect(taskReview.locator("caffold-review-file-viewer")).toContainText("working line 200");
  const diffViewer = taskReview.locator("caffold-diff-viewer");
  const lines = diffViewer.locator(".diff-lines");
  return {
    cards: taskReview.getByRole("navigation", { name: "Changed files" }),
    diffViewer,
    async scrollTo({ fromEnd, sideways = false }) {
      await lines.evaluate((element, { fromEnd, sideways }) => {
        element.scrollTop = element.scrollHeight - element.clientHeight - fromEnd;
        if (sideways) {
          element.scrollLeft = element.scrollWidth;
        }
      }, { fromEnd, sideways });
    },
  };
}

// Where the cards, the room their hidden copy holds after the last line,
// and the viewer are.
function cardsPlacement(diffViewer) {
  return diffViewer.evaluate((element) => {
    const root = element.shadowRoot;
    const box = (selector) => {
      const { top, bottom, left, width, height } = root
        .querySelector(selector)
        .getBoundingClientRect();
      return { top, bottom, left, width, height };
    };
    const { top, bottom, left, width } = element.getBoundingClientRect();
    return {
      band: box("slot[name=end]"),
      room: box("slot[name=end-room]"),
      table: box(".diff-table"),
      viewer: { top, bottom, left, width },
      scrollTop: root.querySelector(".diff-lines").scrollTop,
    };
  });
}

function longDiffText(label) {
  return Array.from({ length: 200 }, (_, index) => `${label} ${index + 1}`).join("\n+");
}

async function scrollViewerAndWatchReload(viewer, contentSelector, scrollSelector) {
  return viewer.evaluate((element, { contentSelector, scrollSelector }) => {
    // The viewer draws its content viewer in its shadow root, and that viewer
    // its scroller in its own.
    const content = element.shadowRoot.querySelector(contentSelector);
    const scroller = content.shadowRoot.querySelector(scrollSelector);
    scroller.scrollTop = scroller.scrollHeight / 2;

    const probe = {
      content,
      handedAgain: false,
      loadingSeen: false,
      record(records) {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (
              node instanceof Element &&
              (node.matches(".loading-panel") || node.querySelector(".loading-panel"))
            ) {
              probe.loadingSeen = true;
            }
          }
        }
      },
    };

    // The diff or source viewer stays and is handed the file read again.
    const updated = probe.content.updated;
    probe.content.updated = function (changed) {
      if (changed.has("diff") || changed.has("file")) {
        probe.handedAgain = true;
      }
      return updated.call(this, changed);
    };

    probe.observer = new MutationObserver((records) => probe.record(records));
    probe.observer.observe(element.shadowRoot, { childList: true, subtree: true });
    window.__reviewViewerReloadProbe = probe;
    return scroller.scrollTop;
  }, { contentSelector, scrollSelector });
}

async function readViewerReload(viewer, contentSelector, scrollSelector) {
  return viewer.evaluate((element, { contentSelector, scrollSelector }) => {
    const probe = window.__reviewViewerReloadProbe;
    probe.record(probe.observer.takeRecords());
    const content = element.shadowRoot.querySelector(contentSelector);
    return {
      handedAgain: probe.handedAgain,
      sameContent: content === probe.content,
      loadingSeen: probe.loadingSeen,
      top: content?.shadowRoot.querySelector(scrollSelector)?.scrollTop ?? null,
    };
  }, { contentSelector, scrollSelector });
}
