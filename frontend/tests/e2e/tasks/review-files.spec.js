import { expect, test } from "@playwright/test";
import { appendFile, copyFile, mkdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { repositoryPath } from "../../repository-paths.mjs";
import {
  actionHintDialog,
  activateActionHint,
  activateActionHintIntoPopover,
  enterActionHints,
  popoverActionHintDialog,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { setPageDisplayLocale } from "../support/display-locale.js";
import { importPageModule } from "../support/page-modules.js";
import { installTaskLoopFixture } from "../support/task-loop-fixture.js";
import { installTaskReviewFixture } from "../support/task-review-fixture.js";
import {
  openCompletedTaskForReview,
  selectTaskReviewScope,
  showReviewNavigator,
} from "../support/task-review-test.js";
import {
  activeWatchSubscriptionId,
  captureReviewScreenshot,
  isWatchSubscriptionClosed,
  mockAgentModels,
  stabilizeDynamicText,
} from "../support/task-fixtures.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

test("browses source through the shared Files navigator and one root watch", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  let releasePlannerDirectory;
  let markPlannerDirectoryRequested;
  const plannerDirectoryRelease = new Promise((resolve) => {
    releasePlannerDirectory = resolve;
  });
  const plannerDirectoryRequested = new Promise((resolve) => {
    markPlannerDirectoryRequested = resolve;
  });
  await page.route((url) =>
    url.pathname === "/api/list" &&
    (url.searchParams.get("path") ?? "").endsWith("/planner"), async (route) => {
    markPlannerDirectoryRequested();
    await plannerDirectoryRelease;
    await route.continue();
  });
  let listRequests = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/list") {
      listRequests += 1;
    }
  });

  const { taskScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await activateActionHint(page, /Open Working Tree$/);
  await expect(page).toHaveURL(`/tasks/${taskScenario.taskId}/review`);
  await activateActionHint(page, /Show Files$/);
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?nav=files`,
  );
  await expect(
    taskReview.getByRole("button", { name: "Files", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  if (testInfo.project.name === "phone") {
    await taskReview.evaluate((review) => review.updateRoute({ viewer: "source" }));
  } else {
    await activateActionHint(page, /Show Source$/);
  }
  await expect(taskReview.getByRole("button", { name: "Refresh review" })).toHaveCount(0);
  await expect(taskReview.getByRole("button", { name: "Refresh files" })).toHaveCount(0);
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?nav=files&view=source`,
  );

  const navigator = taskReview.locator("caffold-file-navigator");
  await expect(navigator.locator('button[data-file-tree-path="src/alpha.rs"]')).toBeVisible();
  const rootFolder = navigator.locator(
    'button[data-file-tree-path="src/planner"]',
  );
  const rootFile = navigator.locator(
    'button[data-file-tree-path="src/alpha.rs"]',
  );
  await expect(rootFolder).toBeVisible();
  await expect(rootFolder).toHaveAttribute("aria-expanded", "false");

  await activateActionHint(page, /Expand planner$/);
  await plannerDirectoryRequested;
  await expect(rootFolder).toHaveAttribute("aria-expanded", "true");
  const loadingSnapshot = await enterActionHints(page);
  await expect(loadingSnapshot.getByLabel(/Collapse planner$/)).toBeVisible();
  await captureReviewScreenshot(
    page,
    testInfo,
    "tasks-file-tree-disclosure-hints",
  );
  releasePlannerDirectory();
  const plannerFile = navigator.locator(
    'button[data-file-tree-path="src/planner/mod.rs"]',
  );
  await expect(plannerFile).toBeVisible();
  await expect(loadingSnapshot).toBeVisible();
  await expect(
    loadingSnapshot.getByLabel(/Open mod\.rs$/),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(loadingSnapshot).toBeHidden();

  await rootFolder.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  ));
  await activateActionHint(page, /Collapse planner$/);
  await expect(rootFolder).toHaveAttribute("aria-expanded", "false");
  await expect(plannerFile).toHaveCount(0);
  await rootFolder.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  ));
  await activateActionHint(page, /Expand planner$/);
  await expect(rootFolder).toHaveAttribute("aria-expanded", "true");
  await expect(plannerFile).toBeVisible();

  await enterActionHints(page);
  await navigator.locator(".file-tree-scroll").evaluate((scroller) => {
    scroller.dispatchEvent(new Event("scroll"));
  });
  await expect(actionHintDialog(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(actionHintDialog(page)).toBeHidden();

  expect((await rootFolder.boundingBox()).y).toBeLessThan(
    (await rootFile.boundingBox()).y,
  );
  const listRequestsBeforeOrderChange = listRequests;
  const settingsModule = await importPageModule(page, "/assets/settings.js");
  await settingsModule.evaluate((settings) => {
    settings.setFileSortMode("name");
  });
  expect((await rootFile.boundingBox()).y).toBeLessThan(
    (await rootFolder.boundingBox()).y,
  );
  await rootFolder.focus();
  await expect(rootFolder).toBeFocused();
  await settingsModule.evaluate((settings) => {
    settings.setFileTreeDirection("rtl");
  });
  await expect(navigator.locator(".file-tree-scroll")).toHaveCSS("direction", "rtl");
  await expect(rootFolder).toHaveAttribute("aria-expanded", "true");
  await expect(rootFolder).toBeFocused();
  await expect(navigator).toHaveCSS("direction", "ltr");
  expect(listRequests).toBe(listRequestsBeforeOrderChange);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.__caffoldMockEventSources.filter(
            (source) => source.url.startsWith("/api/watch?") && source.readyState !== 2,
          ).length,
      ),
    )
    .toBe(1);

  const liveName = `task-live-${testInfo.project.name}.txt`;
  const livePath = repositoryPath("frontend/tests/e2e/fixtures/home/src", liveName);
  try {
    await writeFile(livePath, "Caffold Review live update\n");
    await page.evaluate((logicalPath) => {
      const source = window.__caffoldMockEventSources.find(
        (candidate) => candidate.url.startsWith("/api/watch?") && candidate.readyState !== 2,
      );
      source?.emit("change", {
        revision: 2,
        paths: [logicalPath],
        gitStatusChanged: false,
        gitRefsChanged: false,
        overflow: false,
      });
    }, `src/${liveName}`);
    await expect(
      navigator.locator(`button[data-file-tree-path="src/${liveName}"]`),
    ).toBeVisible();
  } finally {
    await rm(livePath, { force: true });
  }

  await activateActionHint(page, /alpha\.rs file$/);
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?nav=files&view=source&file=alpha.rs`,
  );
  await expect(taskReview.locator("caffold-review-file-viewer")).toContainText(
    "pub const ALPHA",
  );

  await activateActionHintIntoPopover(page, "Show details for alpha.rs");
  const detailsPopover = taskReview.locator(
    "caffold-review-file-viewer:not([hidden]) .file-details-popover",
  );
  await expect(detailsPopover).toBeVisible();
  await expect(detailsPopover.locator('[data-file-details-fact="size"] dd')).toHaveText("34 B");
  await expect.poll(() => detailsPopover.evaluate(
    (popover) => popover.scrollHeight <= popover.clientHeight + 1,
  )).toBe(true);
  const detailsHints = popoverActionHintDialog(page);
  await expect(detailsHints.getByRole("button", { name: / — Download$/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(detailsHints).toBeHidden();
  await expect(detailsPopover).toBeHidden();

  const detailsButton = taskReview.locator(
    "caffold-review-file-viewer:not([hidden]) .file-details-button",
  );
  await detailsButton.click();
  await expect(detailsPopover).toBeVisible();
  await page.keyboard.press("s");
  await expect(
    detailsPopover.locator("caffold-scroll-mode-hud .scroll-mode-status"),
  ).toBeHidden();
  await expect(detailsPopover).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(detailsPopover).toBeHidden();

  if (testInfo.project.name === "desktop") {
    await detailsButton.click();
    await expect(detailsPopover).toBeVisible();
    await page.setViewportSize({ width: 1280, height: 160 });
    await expect.poll(() => detailsPopover.evaluate(
      (popover) => popover.scrollHeight > popover.clientHeight + 1,
    )).toBe(true);
    const before = await detailsPopover.evaluate((popover) => popover.scrollTop);
    await page.keyboard.press("s");
    const localHud = detailsPopover.locator(
      "caffold-scroll-mode-hud .scroll-mode-status",
    );
    await expect(localHud).toContainText("Scroll: File details");
    await page.keyboard.press("j");
    await expect.poll(() => detailsPopover.evaluate((popover) => popover.scrollTop))
      .toBeGreaterThan(before);
    await page.keyboard.press("Escape");
    await expect(localHud).toBeHidden();
    // Details with an action close with the keyboard session, as Task and
    // Note details do.
    await expect(detailsPopover).toBeHidden();
    await page.setViewportSize({ width: 1280, height: 800 });
  }

  await stabilizeDynamicText(page);
  await captureReviewScreenshot(page, testInfo, "tasks-file-browser");

  if (testInfo.project.name === "phone") {
    await enterActionHints(page);
    await navigator.locator(".file-tree-scroll").evaluate((scroller) => {
      scroller.dispatchEvent(new Event("scroll"));
    });
    await expect(actionHintDialog(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await activateActionHint(page, /Back to navigator$/);
    await expect(page).toHaveURL(
      `/tasks/${taskScenario.taskId}/review?nav=files&view=source`,
    );
  }

  const reviewWatchSubscriptionId = await activeWatchSubscriptionId(page);
  expect(reviewWatchSubscriptionId).not.toBeNull();
  await tasksPage.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(page).toHaveURL(`/tasks/${taskScenario.taskId}`);
  await expect
    .poll(() =>
      isWatchSubscriptionClosed(page, reviewWatchSubscriptionId),
    )
    .toBe(true);
});

test("opens a folder and its parent from Action Hints outside Git", { tag: "@server-changes" }, async ({
  page,
}) => {
  await page.route(/\/api\/list(?:\?|$)/, async (route) => {
    const response = await route.fetch();
    const directory = await response.json();
    await route.fulfill({
      response,
      json: {
        ...directory,
        git: null,
        entries: directory.entries.map((entry) => ({ ...entry, gitIgnored: false })),
      },
    });
  });
  const { taskScenario, tasksPage, taskReview } = await openCompletedTaskForReview(page);
  taskScenario.updateTask({ worktree: null });
  await page.reload();
  await tasksPage.getByRole("button", { name: "Review", exact: true }).click();
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?nav=files&view=source`,
  );

  const navigator = taskReview.locator("caffold-file-navigator");
  const planner = navigator.locator('button[data-file-tree-path="src/planner"]');
  const plannerFile = navigator.locator('button[data-file-tree-path="src/planner/mod.rs"]');
  await expect(planner).toBeVisible();
  await expect(navigator.locator("caffold-file-tree")).toHaveAttribute("data-status-column", "false");
  await expect(planner).not.toHaveAttribute("aria-expanded");
  await activateActionHint(page, /planner dir$/);
  await expect(plannerFile).toBeVisible();
  await expect(planner).toHaveCount(0);
  await activateActionHint(page, /Parent directory$/);
  await expect(planner).toBeVisible();
  await expect(plannerFile).toHaveCount(0);
});

test("marks Files rows with the changes of the scope Review shows", { tag: "@server-steady" }, async ({
  page,
}) => {
  const change = (path, status, untracked = false) => ({
    path,
    repoRelativePath: path.replace(/^src\//, ""),
    status,
    category: untracked ? "untracked" : "unstaged",
    staged: false,
    unstaged: !untracked,
    untracked,
  });
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page, {
    configureReview: () => page.route(/\/api\/git\/status(?:\?|$)/, (route) =>
      route.fulfill({
        json: {
          repository: { rootPath: "src", branch: "main", dirty: true },
          additions: 3,
          deletions: 1,
          files: [
            change("src/planner.rs", "M"),
            change("src/planner/mod.rs", "A", true),
            change("src/planner/removed.rs", "D"),
          ],
        },
      })
    ),
  });
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await taskReview.getByRole("button", { name: "Files", exact: true }).click();

  const tree = taskReview.locator("caffold-file-navigator caffold-file-tree");
  const row = (path) => tree.locator(`button[data-file-tree-path="${path}"]`);
  await expect(tree).toHaveAttribute("data-status-column", "true");
  await expect(row("src/planner.rs")).toHaveAttribute("data-file-tree-status", "M");
  await expect(row("src/planner.rs")).toHaveAttribute("aria-label", /^Modified\. planner\.rs /);
  // The folder gained one file and lost another, so it reads as modified.
  await expect(row("src/planner")).toHaveAttribute("data-file-tree-status", "M");
  await expect(row("src/alpha.rs")).not.toHaveAttribute("data-file-tree-status");
  await expect(tree.locator('button[data-variant="parent"]')).not.toHaveAttribute("data-file-tree-status");

  await row("src/planner").click();
  await expect(row("src/planner/mod.rs")).toHaveAttribute("data-file-tree-status", "A");
  await expect(row("src/planner")).not.toHaveAttribute("data-file-tree-status");
  await expect(row("src/planner/removed.rs")).toHaveCount(0);

  await selectTaskReviewScope(tasksPage, "branch");
  await expect(row("src/planner/mod.rs")).not.toHaveAttribute("data-file-tree-status");
  await expect(row("src/planner.rs")).toHaveAttribute("data-file-tree-status", "M");

  // Working Tree's changes are still current, so coming back reads nothing.
  await selectTaskReviewScope(tasksPage, "working");
  await expect(row("src/planner/mod.rs")).toHaveAttribute("data-file-tree-status", "A");
});

test("keeps Files' status column, empty, in a repository with nothing changed", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { reviewScenario, tasksPage, taskReview } = await openCompletedTaskForReview(page, {
    configureReview(review) {
      review.cleanWorkingTree = true;
    },
  });
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await taskReview.getByRole("button", { name: "Files", exact: true }).click();

  const tree = taskReview.locator("caffold-file-navigator caffold-file-tree");
  await expect(tree.locator('button[data-file-tree-path="src/planner.rs"]')).toBeVisible();
  await expect.poll(() => reviewScenario.gitStatusRequests).toBeGreaterThan(0);
  await expect(tree).toHaveAttribute("data-status-column", "true");
  await expect(tree.locator("button[data-file-tree-status]")).toHaveCount(0);
});

test("downloads a file Source cannot show from inside File details", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const name = `download-${testInfo.project.name}.bin`;
  const path = repositoryPath("frontend/tests/e2e/fixtures/home/src/ignored-output", name);
  const bytes = Buffer.from([0, 159, 146, 150, 0, 1, 2, 3]);
  await writeFile(path, bytes);
  try {
    const { taskScenario, taskReview } = await openCompletedTaskForReview(page);
    await page.goto(
      `/tasks/${taskScenario.taskId}/review?nav=files&view=source&file=ignored-output/${name}`,
    );
    const viewer = taskReview.locator("caffold-review-file-viewer:not([hidden])");
    await expect(viewer.locator(".notice-panel")).toContainText(
      "This file cannot be previewed.",
    );

    await activateActionHintIntoPopover(page, `Show details for ${name}`);
    await expect(viewer.locator('[data-file-details-fact="size"] dd')).toHaveText("8 B");
    const code = await popoverActionHintDialog(page)
      .getByRole("button", { name: / — Download$/ })
      .getAttribute("data-action-hint-code");
    expect(code).toMatch(/^[A-Z]+$/);
    const download = page.waitForEvent("download");
    await page.keyboard.type(code.toLowerCase());
    const saved = await download;

    expect(saved.suggestedFilename()).toBe(name);
    expect(await readFile(await saved.path())).toEqual(bytes);
  } finally {
    await rm(path, { force: true });
  }
});

test("offers a file no viewer shows as a Download and keeps the error for a file that cannot be read", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const folder = `ignored-output/unshown-${testInfo.testId}`;
  const root = repositoryPath("frontend/tests/e2e/fixtures/home/src", folder);
  const overLimit = 1024 * 1024 + 1;
  const app = Buffer.alloc(overLimit, "a");
  app.write("PK\x03\x04\x14\x00", "latin1");
  await mkdir(root, { recursive: true });
  await writeFile(`${root}/app.apk`, app);
  await writeFile(`${root}/server.log`, "a".repeat(overLimit));
  try {
    const { taskScenario, taskReview } = await openCompletedTaskForReview(page);
    const viewer = taskReview.locator("caffold-review-file-viewer:not([hidden])");
    const open = (name) =>
      page.goto(`/tasks/${taskScenario.taskId}/review?nav=files&view=source&file=${folder}/${name}`);

    await open("app.apk");
    await expect(viewer.locator(".viewer-notice-content p")).toHaveText("This file cannot be previewed.");
    await expect(viewer.locator(".file-details-button")).toBeVisible();
    const download = page.waitForEvent("download");
    await activateActionHint(page, "Download");
    const saved = await download;
    expect(saved.suggestedFilename()).toBe("app.apk");
    expect(await readFile(await saved.path())).toEqual(app);

    await open("server.log");
    await expect(viewer.locator(".viewer-notice-content p")).toHaveText(
      "Text files larger than 1 MB cannot be previewed.",
    );
    await expect(viewer.getByRole("link", { name: "Download" })).toBeVisible();

    await open("missing.log");
    await expect(viewer.locator(".error-panel .surface-message")).toHaveText("This file could not be found.");
    await expect(viewer.getByRole("link", { name: "Download" })).toHaveCount(0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("File details reads when a previewed or unreadable file changed from the server, without the file list", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  // Each file changed at the same whole second, which Last-Modified carries.
  const changed = new Date("2025-11-14T09:30:05Z");
  const suffix = testInfo.project.name;
  const files = [
    { name: `modified-${suffix}.png`, query: "view=preview", ready: (viewer) => viewer.locator("img.image-preview") },
    { name: `modified-${suffix}.pdf`, query: "view=preview", ready: (viewer) => viewer.locator("caffold-pdf-viewer") },
    { name: `ignored-output/modified-${suffix}.bin`, query: "view=source", ready: (viewer) => viewer.locator(".notice-panel") },
  ];
  const paths = files.map(({ name }) => repositoryPath("frontend/tests/e2e/fixtures/home/src", name));
  await copyFile(repositoryPath("frontend/assets/icons/favicon-32.png"), paths[0]);
  await writeFile(paths[1], "%PDF-1.4\n%modified\n");
  await writeFile(paths[2], Buffer.from([0, 159, 146, 150, 0, 1, 2, 3]));
  try {
    await Promise.all(paths.map((path) => utimes(path, changed, changed)));
    const { taskScenario, taskReview } = await openCompletedTaskForReview(page);
    const viewer = taskReview.locator("caffold-review-file-viewer:not([hidden])");
    const expected = await page.evaluate(async (ms) => {
      const { formatModified } = await import("/assets/components/dom.js");
      return formatModified(ms);
    }, changed.getTime());
    expect(expected).not.toBe("");
    let displayLocale = "en";
    await page.route("**/api/server/settings", (route) => route.fulfill({
      json: { name: "Caffold", icon: "default", icons: [], displayLocale },
    }));

    for (const { name, query, ready } of files) {
      // Without `nav=files`, Review shows its changes, and the file list has
      // not read the file's folder.
      await page.goto(`/tasks/${taskScenario.taskId}/review?${query}&file=${name}`);
      await expect(ready(viewer)).toBeAttached();
      await viewer.locator(".file-details-button").click();
      const popover = viewer.locator(".file-details-popover");
      await expect(popover.locator('[data-file-details-fact="modified"] dd'), name).toHaveText(expected);
      await expect(popover.locator('[data-file-details-fact="size"] dd'), name).not.toHaveText(/Unknown|Loading/);
      if (name.endsWith(".png")) {
        await expect(popover.locator(".file-details-kind")).toHaveText("PNG image");
        displayLocale = "ko";
        await page.evaluate(() => {
          const gateway = window.__caffoldMockLiveEventSources.find((source) => source.readyState === 1);
          gateway.emit("display-locale-changed", {});
        });
        const koreanTime = await page.evaluate((ms) =>
          new Intl.DateTimeFormat("ko", { dateStyle: "medium", timeStyle: "short" }).format(ms), changed.getTime());
        await expect(popover.locator('[data-file-details-fact="modified"] dt')).toHaveText("수정됨");
        await expect(popover.locator('[data-file-details-fact="modified"] dd')).toHaveText(koreanTime);
        await expect(popover.locator(".file-details-kind")).toHaveText("PNG 이미지");
        displayLocale = "en";
      }
      await page.keyboard.press("Escape");
    }
  } finally {
    await Promise.all(paths.map((path) => rm(path, { force: true })));
  }
});

test("colors Source with the syntax the server names in File details", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const folder = "frontend/tests/e2e/fixtures/home/src/ignored-output";
  const script = `syntax-${testInfo.project.name}.js`;
  const unknown = `syntax-${testInfo.project.name}.unknownext`;
  const scriptPath = repositoryPath(folder, script);
  const unknownPath = repositoryPath(folder, unknown);
  await writeFile(scriptPath, "/* first\n   middle\n   last */\nconst answer = 1;\n");
  await writeFile(unknownPath, "/* first */\nconst answer = 1;\n");
  try {
    const { taskScenario, taskReview } = await openCompletedTaskForReview(page);
    const viewer = taskReview.locator("caffold-review-file-viewer:not([hidden])");
    const language = viewer.locator(".file-details-popover .file-details-kind");
    const lineColors = () => viewer.locator(".code-row .line-code").evaluateAll((lines) =>
      lines.map((line) => [...line.querySelectorAll("span")].map((span) => [
        span.className,
        span.textContent,
      ])),
    );

    await page.goto(
      `/tasks/${taskScenario.taskId}/review?nav=files&view=source&file=ignored-output/${script}`,
    );
    await expect(viewer.locator(".code-row")).toHaveCount(5);
    const colors = await lineColors();
    expect(colors.slice(0, 3)).toEqual([
      [["syntax-comment", "/* first"]],
      [["syntax-comment", "   middle"]],
      [["syntax-comment", "   last */"]],
    ]);
    expect(colors[3]).toContainEqual(["syntax-keyword", "const"]);
    await expect(language).toHaveText("JavaScript (Babel)");

    await page.goto(
      `/tasks/${taskScenario.taskId}/review?nav=files&view=source&file=ignored-output/${unknown}`,
    );
    await expect(viewer).toContainText("const answer = 1;");
    await expect(viewer.locator(".code-row .line-code span")).toHaveCount(0);
    await expect(language).toHaveText("Plain Text");
  } finally {
    await rm(scriptPath, { force: true });
    await rm(unknownPath, { force: true });
  }
});

test("File details draws its popover, head, folder line, paths, and Download as Task details draws its own", { tag: "@all-viewports" }, async ({
  page,
}) => {
  // The geometry and type of each part, measured from the part's own box.
  const measure = (popover, parts) => popover.evaluate((element, selectors) => {
    const style = (node, ...names) => {
      const computed = getComputedStyle(node);
      return names.map((name) => computed.getPropertyValue(name));
    };

    const offset = (node, from) => {
      const box = node.getBoundingClientRect();
      const origin = from.getBoundingClientRect();
      return [box.left - origin.left, box.top - origin.top, box.width, box.height].map(Math.round);
    };

    const find = (selector) => element.querySelector(selector) ??
      [...element.querySelectorAll("*")]
        .map((node) => node.shadowRoot?.querySelector(selector))
        .find(Boolean);

    const title = find(selectors.title);
    const status = find(selectors.status);
    const location = find(selectors.location);
    const locationIcon = location.querySelector(selectors.locationIcon);
    const path = find(selectors.path);
    const row = find(selectors.row);
    const rowParts = ["icon", "label", "description"].map((part) =>
      row.querySelector(selectors[part]));
    return {
      popover: [
        Math.round(element.getBoundingClientRect().width),
        ...style(element, "padding", "border-radius", "border-top-width", "box-shadow", "max-height"),
      ],
      title: style(title, "font-size", "font-weight", "line-height"),
      status: style(status, "font-size", "line-height", "color"),
      location: [
        offset(location, element),
        ...style(location, "padding", "border-radius", "font-size"),
        offset(locationIcon, location),
      ],
      path: [
        style(path.firstElementChild, "color"),
        offset(path.lastElementChild, path).slice(2),
      ],
      row: [
        Math.round(row.getBoundingClientRect().width - element.clientWidth),
        ...style(row, "padding", "border-radius", "font-size", "line-height"),
        ...rowParts.map((node) => offset(node, row).slice(0, 2)),
        offset(rowParts[0], row).slice(2),
        style(rowParts[2], "color"),
      ],
    };
  }, parts);

  await mockAgentModels(page);
  const { taskScenario, taskReview } = await openCompletedTaskForReview(page);
  await page.locator("caffold-task-detail-info .task-detail-info-button").click();
  const taskPopover = page.locator("caffold-task-detail-info .task-detail-popover");
  await taskPopover.locator(".task-detail-location").click();
  const task = await measure(taskPopover, {
    title: ".task-detail-popover-title",
    status: ".task-detail-popover-status",
    location: ".task-detail-location",
    locationIcon: ".task-detail-location-icon",
    path: ".task-detail-path",
    row: '[data-task-info-action="archive"]',
    icon: ".task-detail-action-icon",
    label: ".task-detail-action-label",
    description: ".task-detail-action-description",
  });
  await page.keyboard.press("Escape");

  await page.goto(`/tasks/${taskScenario.taskId}/review?nav=files&view=source&file=alpha.rs`);
  const viewer = taskReview.locator("caffold-review-file-viewer:not([hidden])");
  await expect(viewer).toContainText("pub const ALPHA");
  await viewer.locator(".file-details-button").click();
  const filePopover = viewer.locator(".file-details-popover");
  await filePopover.locator(".file-details-location").click();
  await expect(filePopover.locator(".file-details-paths")).toBeVisible();
  const download = filePopover.locator(".file-details-action");
  await expect(download).toHaveAttribute("download", "alpha.rs");
  await expect(download.locator(".file-details-action-svg")).toBeVisible();
  const file = await measure(filePopover, {
    title: ".file-details-name",
    status: ".file-details-kind",
    location: ".file-details-location",
    locationIcon: ".file-details-location-icon",
    path: ".file-details-path",
    row: ".file-details-action",
    icon: ".file-details-action-icon",
    label: ".file-details-action-label",
    description: ".file-details-action-description",
  });

  expect(file).toEqual(task);
});

test("File details names the file's folder and unfolds its full path with Copy without widening", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { taskScenario, taskReview } = await openCompletedTaskForReview(page);
  await page.goto(`/tasks/${taskScenario.taskId}/review?nav=files&view=source&file=planner/mod.rs`);
  const viewer = taskReview.locator("caffold-review-file-viewer:not([hidden])");
  // The file arriving is a new state, which closes File details.
  await expect(viewer.locator(".code-row").first()).toBeVisible();
  await viewer.locator(".file-details-button").click();
  const popover = viewer.locator(".file-details-popover");
  await expect(popover.locator(".file-details-name")).toHaveText("mod.rs");
  await expect(popover.locator(".file-details-kind")).toHaveText("Rust");
  await expect(popover.locator(".file-details-folder")).toHaveText("planner");
  const width = await popover.evaluate((element) => element.getBoundingClientRect().width);

  const location = popover.locator(".file-details-location");
  await expect(location).toHaveAttribute("aria-expanded", "false");
  await expect(popover.locator(".file-details-paths")).toBeHidden();
  await location.click();
  await expect(location).toHaveAttribute("aria-expanded", "true");
  const path = popover.locator('[data-file-details-path="path"] .file-details-path-value');
  // The server's root is the fixture home, so the path reads below it.
  await expect(path).toHaveText(/(^|\/)planner\/mod\.rs$/);
  await expect(popover.locator('[data-file-details-path="path"] caffold-copy-value')).toBeVisible();
  expect(await popover.evaluate((element) => element.getBoundingClientRect().width)).toBe(width);
  await expect(popover.locator('[data-file-details-fact="modified"] dt')).toHaveText("Modified");

  await page.keyboard.press("Escape");
  await viewer.locator(".file-details-button").click();
  await expect(location).toHaveAttribute("aria-expanded", "false", { message: "closing folds the paths" });
});

test("copies the original file path from the Arabic details popover", { tag: "@server-steady" }, async ({ context, page }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.route("**/api/server/settings", (route) =>
    route.fulfill({ json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ar" } })
  );
  const { taskScenario, taskReview } = await openCompletedTaskForReview(page);
  await page.goto(`/tasks/${taskScenario.taskId}/review?nav=files&view=source&file=planner/mod.rs`);
  const viewer = taskReview.locator("caffold-review-file-viewer:not([hidden])");
  await expect(viewer.locator(".code-row").first()).toBeVisible();
  await viewer.locator(".file-details-button").click();
  const popover = viewer.locator(".file-details-popover");
  await expect(popover).toHaveCSS("direction", "rtl");
  await popover.locator(".file-details-location").click();
  const filePath = popover.locator('[data-file-details-path="path"]');
  const value = filePath.locator(".file-details-path-value");
  await expect(value).toHaveCSS("direction", "ltr");
  await expect(value).toHaveText(/(^|\/)planner\/mod\.rs$/);
  const copy = filePath.getByRole("button", { name: "انسخ المسار" });
  await expect(copy.locator("svg")).toBeVisible();
  await copy.click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await value.textContent());
});

test("an open File details popover and Review controls follow the host language", { tag: ["@server-changes", "@webkit"] }, async ({ page }) => {
  let displayLocale = "en";
  await page.route("**/api/server/settings", (route) =>
    route.fulfill({ json: { name: "Caffold", icon: "default", icons: [], displayLocale } })
  );
  const { taskScenario, taskReview } = await openCompletedTaskForReview(page);
  await page.goto(`/tasks/${taskScenario.taskId}/review?nav=files&view=source&file=planner/mod.rs`);
  const viewer = taskReview.locator("caffold-review-file-viewer:not([hidden])");
  await expect(viewer.locator(".code-row").first()).toBeVisible();
  await viewer.locator(".file-details-button").click();
  const popover = viewer.locator(".file-details-popover");
  await popover.locator(".file-details-location").click();
  const filePath = popover.locator('[data-file-details-path="path"]');
  await expect(filePath.getByRole("button")).toHaveAccessibleName("Copy path");
  await expect(popover.locator('[data-file-details-fact="modified"] dt')).toHaveText("Modified");

  displayLocale = "ko";
  await page.evaluate(() => {
    const gateway = window.__caffoldMockLiveEventSources.find((source) => source.readyState === 1);
    gateway.emit("display-locale-changed", {});
  });
  await expect(popover).toBeVisible();
  await expect(popover).toHaveAccessibleName("파일 상세 정보");
  await expect(filePath.getByRole("button")).toHaveAccessibleName("경로 복사");
  await expect(popover.locator('[data-file-details-fact="modified"] dt')).toHaveText("수정됨");
  await expect(filePath.locator(".file-details-path-value")).toHaveText(/planner\/mod\.rs$/);
  await expect(taskReview.getByRole("separator", { name: "리뷰 탐색기 크기 조절" })).toBeVisible();
  await expect(taskReview.locator('caffold-review-file-viewer .viewer-change-control button[data-segmented-value="source"]')).toHaveAccessibleName("원본");
});

test("File details keeps a wrapped folder's icon, its chevron, and each path's Copy on the first line", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/settings/files");
  const layout = await page.evaluate(async () => {
    await import("/assets/components/file-viewer.js");
    const viewer = document.createElement("caffold-review-file-viewer");
    viewer.style.cssText = "display: block; width: 720px; height: 400px;";
    document.body.append(viewer);
    const folder =
      "docs/decisions that outgrew a short directory name/and another directory name as long as that one";
    viewer.setDiff({ diff: "" }, {
      presentation: {
        title: `${folder}/storage.md`,
        details: {
          name: "storage.md",
          kind: "Modified",
          folder,
          paths: [
            { name: "repository", label: "Repository", path: `~/Workspace/${"long-repository-name-".repeat(4)}` },
            { name: "path", label: "Path", path: `~/Workspace/repository/${folder}/storage.md` },
          ],
          facts: [{ field: "diff", label: "Diff", value: "vs HEAD" }],
          downloadPath: "",
        },
      },
    });
    await viewer.updateComplete;
    const details = viewer.shadowRoot.querySelector("caffold-file-details");
    await details.updateComplete;
    const root = details.shadowRoot;
    root.querySelector(".file-details-button").click();
    root.querySelector(".file-details-location").click();
    await details.updateComplete;
    await new Promise(requestAnimationFrame);

    // The lines a node's words take, and the middle of the first.
    const textLines = (node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return [...range.getClientRects()].filter(({ width, height }) => width > 0 && height > 0);
    };

    const offFirstLine = (node, words) => {
      const [first] = textLines(words);
      const rect = node.getBoundingClientRect();
      return Math.abs(rect.top + rect.height / 2 - (first.top + first.height / 2));
    };

    const lineCount = (node) => new Set(textLines(node).map(({ top }) => Math.round(top))).size;

    const words = root.querySelector(".file-details-folder > span:not(.sr-only)");
    const paths = [...root.querySelectorAll(".file-details-path")];
    return {
      folderLines: lineCount(words),
      pathLines: paths.map((path) => lineCount(path.querySelector(".file-details-path-value"))),
      offFirstLine: [
        offFirstLine(root.querySelector(".file-details-folder > svg"), words),
        offFirstLine(root.querySelector(".file-details-chevron"), words),
        ...paths.map((path) =>
          offFirstLine(path.querySelector("caffold-copy-value"), path.querySelector(".file-details-path-value"))),
      ],
    };
  });

  expect(layout.folderLines).toBeGreaterThan(1);
  expect(Math.min(...layout.pathLines)).toBeGreaterThan(1);
  for (const offset of layout.offFirstLine) {
    expect(offset).toBeLessThanOrEqual(1);
  }
});

test("renders a route-owned Markdown Preview without changing file selection", { tag: "@all-viewports" }, async ({
  context,
  page,
}, testInfo) => {
  await context.route("https://example.com/docs", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>External documentation</title>",
    }),
  );
  const embeddedResourceRequests = [];
  page.on("request", (request) => {
    if (request.url() === "https://example.com/preview.png") {
      embeddedResourceRequests.push(request.url());
    }
  });
  const { taskScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await taskReview.getByRole("button", { name: "Files", exact: true }).click();

  const viewerChoice = (value) => taskReview.locator(
    'caffold-review-file-viewer .viewer-change-control '
      + `button[data-segmented-value="${value}"]`,
  );
  for (const value of ["diff", "source"]) {
    await viewerChoice(value).evaluate((button) => {
      button.stableChoiceProbe = true;
    });
  }

  const navigator = taskReview.locator("caffold-file-navigator");
  await navigator.locator('button[data-file-tree-path="src/README.md"]').click();
  for (const value of ["diff", "source"]) {
    expect(await viewerChoice(value).evaluate(
      (button) => button.stableChoiceProbe === true,
    )).toBe(true);
  }
  const previewControl = taskReview.getByRole("button", {
    name: "Preview",
    exact: true,
  });
  await expect(previewControl).toBeVisible();
  await expect(previewControl).toBeEnabled();

  expect(await previewControl.evaluate((button) => {
    // The choices sit in the control's shadow root.
    const root = button.getRootNode();
    const control = root.host;
    const selected = root.querySelector('button[aria-pressed="true"]')
      ?.dataset.segmentedValue ?? "";
    // The icons Integrated Review names for these choices.
    const icons = { diff: "FileDiff", source: "CodeXml", preview: "Eye" };
    const snapshot = {
      label: control.getAttribute("aria-label"),
      choices: [...root.querySelectorAll("button")].map((choice) => ({
        value: choice.dataset.segmentedValue,
        label: choice.textContent.trim(),
        icon: icons[choice.dataset.segmentedValue],
        title: choice.title,
      })),
    };
    button.focus();
    control.setSnapshot({
      ...snapshot,
      selected: button.dataset.segmentedValue,
    });
    const retained =
      root.activeElement === button &&
      root.querySelector(
        `button[data-segmented-value="${button.dataset.segmentedValue}"]`,
      ) === button;
    control.setSnapshot({ ...snapshot, selected });
    return retained && root.activeElement === button;
  })).toBe(true);

  await previewControl.click();
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?nav=files&view=preview&file=README.md`,
  );
  await expect(previewControl).toHaveAttribute("aria-pressed", "true");

  const viewer = taskReview.locator("caffold-review-file-viewer");
  const markdownPreview = viewer.locator("caffold-markdown-preview");
  const preview = markdownPreview.locator(".markdown-preview-body");
  await expect(markdownPreview).toHaveAttribute("data-render-state", "markdown");
  const previewScroll = await markdownPreview.evaluate((element) => {
    window.__caffoldMarkdownPreviewElement = element;
    element.scrollTop = Math.min(120, element.scrollHeight - element.clientHeight);
    return element.scrollTop;
  });
  expect(previewScroll).toBeGreaterThan(0);
  const refreshedFile = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/file" &&
      url.searchParams.get("path") === "src/README.md";
  });
  await navigator.evaluate((element) => {
    element.dispatchEvent(new CustomEvent(
      "caffold:file-navigator-refresh-selected",
      { bubbles: true },
    ));
  });
  await refreshedFile;
  await expect(markdownPreview).toHaveAttribute("data-render-state", "markdown");
  expect(await markdownPreview.evaluate((element) =>
    window.__caffoldMarkdownPreviewElement === element
  )).toBe(true);
  expect(await markdownPreview.evaluate((element) => element.scrollTop)).toBe(
    previewScroll,
  );

  await markdownPreview.evaluate((element) => {
    element.scrollTop = 0;
  });
  await page.locator(".task-workspace-surface").focus();
  await page.keyboard.press("s");
  await expect(page.locator("caffold-scroll-surface-selector > dialog:modal")).toBeHidden();
  const workspaceHud = page.locator(
    "caffold-app-shell > caffold-keyboard-navigation-presentation > caffold-scroll-mode-hud .scroll-mode-status",
  );
  await expect(workspaceHud).toContainText("Scroll: README.md preview");
  await page.keyboard.press("j");
  await expect.poll(() => markdownPreview.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await expect(workspaceHud).toBeHidden();

  await markdownPreview.evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(preview.locator("h1")).toHaveText("Markdown file preview");
  await expect(preview.locator("strong")).toHaveText("textual Markdown");
  await expect(preview.locator("table")).toContainText("Renders safe text content");
  await expect(preview.locator("pre code")).toContainText('println!("preview")');
  await expect(preview.locator("img, script")).toHaveCount(0);
  await expect(preview.locator(".markdown-preview-image-placeholder")).toHaveText(
    "[Image: Architecture diagram]",
  );
  const externalDocumentation = preview.getByRole("link", {
    name: "External documentation",
  });
  await expect(externalDocumentation).toHaveAttribute(
    "target",
    "_blank",
  );
  await expect(preview.locator("a", { hasText: "Sibling source" })).toHaveCount(0);
  await expect(preview.getByText("Sibling source", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() => window.__caffoldMarkdownPreviewScriptRan),
  ).toBeUndefined();
  expect(embeddedResourceRequests).toEqual([]);
  await expect(previewControl).toHaveAttribute("aria-pressed", "true");

  await externalDocumentation.scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  ));
  const popupPromise = page.waitForEvent("popup");
  await activateActionHint(
    page,
    /Open External documentation in a new tab$/,
  );
  const popup = await popupPromise;
  await expect(popup).toHaveURL("https://example.com/docs");
  await popup.close();
  await expect(previewControl).toHaveAttribute("aria-pressed", "true");
  await markdownPreview.evaluate((element) => {
    element.scrollTop = 0;
  });

  const layout = await taskReview.evaluate((review, [previewScroll, workspace]) => {
    const axis = review.shadowRoot
      .querySelector("caffold-review-selected-file")
      .shadowRoot.querySelector("caffold-review-file-viewer")
      .shadowRoot.querySelector(".viewer-change-control");
    const labels = [...axis.shadowRoot.querySelectorAll("button > span")];
    return {
      rootFontSize: Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      ),
      axisWidth: axis.getBoundingClientRect().width,
      buttonWidths: [...axis.shadowRoot.querySelectorAll("button")].map(
        (button) => button.getBoundingClientRect().width,
      ),
      workspaceWidth: workspace.getBoundingClientRect().width,
      reviewOverflow: review.scrollWidth > review.clientWidth,
      previewOverflow: previewScroll.scrollWidth > previewScroll.clientWidth,
      clippedLabels: labels
        .filter((label) => label.scrollWidth > label.clientWidth)
        .map((label) => ({
          label: label.textContent.trim(),
          scrollWidth: label.scrollWidth,
          clientWidth: label.clientWidth,
        })),
      visibleLabels: labels.map((label) => label.textContent.trim()),
    };
  }, [
    await markdownPreview.elementHandle(),
    await page.locator(".task-workspace-surface").elementHandle(),
  ]);
  expect(layout.reviewOverflow).toBe(false);
  expect(layout.previewOverflow).toBe(false);
  // Three choices show icons alone, a compact touch target each inside the
  // bar's border, where the Task workspace is narrower than 56.25rem, and are
  // as wide as their labels beyond.
  const compactTarget = Math.max(
    layout.rootFontSize * 1.875,
    testInfo.project.name === "desktop" ? 0 : 40,
  );
  expect(layout.axisWidth).toBeCloseTo(
    layout.workspaceWidth < layout.rootFontSize * 56.25
      ? 3 * compactTarget + 2
      : layout.buttonWidths.reduce((width, button) => width + button, 2),
    0,
  );
  expect(layout.clippedLabels).toEqual([]);
  expect(layout.visibleLabels).toEqual(["Diff", "Source", "Preview"]);
  await stabilizeDynamicText(page);
  await captureReviewScreenshot(page, testInfo, "tasks-markdown-preview");

  const viewerAxis = taskReview.locator('caffold-review-file-viewer .viewer-change-control');
  const measureSegments = () => viewerAxis.getByRole("button").evaluateAll((buttons) =>
    buttons.map((button) => {
      const icon = button.querySelector(".segmented-choice-icon").getBoundingClientRect();
      const label = button.querySelector(".segmented-choice-label");
      const range = document.createRange();
      range.selectNodeContents(label);
      const text = range.getBoundingClientRect();
      const box = button.getBoundingClientRect();
      const space = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) * 0.375;
      return {
        name: button.getAttribute("aria-label"),
        lines: range.getClientRects().length,
        padded: icon.left >= box.left + space - 0.5 && text.right <= box.right - space + 0.5,
      };
    }),
  );
  const showsLabels = testInfo.project.name === "desktop";
  const localizedChoices = [
    { locale: "es", source: "Código", preview: "Vista previa" },
    { locale: "zh-Hans", source: "源代码", preview: "预览" },
    { locale: "zh-Hant", source: "原始碼", preview: "預覽" },
    { locale: "de", source: "Quelltext", preview: "Vorschau" },
    { locale: "ru", source: "Код", preview: "Просмотр" },
  ];
  for (const { locale, source, preview } of localizedChoices) {
    await setPageDisplayLocale(page, locale);
    await expect(viewerAxis.getByRole("button", { name: preview, exact: true })).toHaveAttribute("aria-pressed", "true");
    const segments = await measureSegments();
    expect(segments.map(({ lines }) => lines)).toEqual(Array(3).fill(showsLabels ? 1 : 0));
    if (showsLabels) {
      expect(segments.every(({ padded }) => padded)).toBe(true);
    }
    expect(segments.map(({ name }) => name)).toEqual(["Diff", source, preview]);
    await captureReviewScreenshot(page, testInfo, `tasks-markdown-preview-${locale.toLowerCase()}`);
  }
  await setPageDisplayLocale(page, "en");
  await expect(previewControl).toHaveAttribute("aria-pressed", "true");

  // Without its Markdown renderer the preview shows the file as written.
  const words = "https://cdn.jsdelivr.net/npm/@pierre/words@**";
  await page.route(words, (route) => route.abort());
  await page.reload();
  await expect(markdownPreview).toHaveAttribute("data-render-state", "plain");
  await expect(markdownPreview.locator(".markdown-preview-fallback")).toContainText(
    "# Markdown file preview\n\nCaffold renders **textual Markdown**",
  );
  expect(await page.locator("caffold-task-workspace").evaluate((workspace) =>
    workspace.actionHintScope().targets.some(
      (target) => target.label ===
        "Open External documentation in a new tab",
    )
  )).toBe(false);

  await page.unroute(words);
  await page.reload();
  await expect(markdownPreview).toHaveAttribute("data-render-state", "markdown");
  await expect(preview.locator("h1")).toHaveText("Markdown file preview");
  await expect(previewControl).toHaveAttribute("aria-pressed", "true");

  await showReviewNavigator(taskReview, testInfo.project.name);
  await navigator.locator('button[data-file-tree-path="src/alpha.rs"]').click();
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?nav=files&view=source&file=alpha.rs`,
  );
  await expect(viewer.locator("caffold-code-viewer")).toContainText("pub const ALPHA");
  await expect(previewControl).toBeHidden();
});

test("draws the workspace images a Markdown Preview names and leaves the rest as their descriptions", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  // Concurrent tests keep the rows they already have: the files go into a
  // directory the file tree keeps collapsed.
  const folder = `planner/markdown-images-${testInfo.project.name}-${testInfo.repeatEachIndex}`;
  const folderPath = repositoryPath("frontend/tests/e2e/fixtures/home/src", folder);
  await mkdir(`${folderPath}/docs`, { recursive: true });
  const picture = repositoryPath("frontend/assets/icons/favicon-32.png");
  await copyFile(picture, `${folderPath}/docs/beside.png`);
  await copyFile(picture, `${folderPath}/docs/with space.png`);
  await copyFile(picture, `${folderPath}/parent.png`);
  await writeFile(`${folderPath}/docs/guide.md`, [
    "# Images",
    "",
    "![Beside](beside.png) ![Dotted](./beside.png?raw=true#top) ![Spaced](with%20space.png)",
    "",
    `![Parent](../parent.png) ![Rooted](/${folder}/parent.png)`,
    "",
    "![Workspace](../../../../preview-image.svg)",
    "",
    '<img src="beside.png" alt="Sized" width="20" height="10">',
    "",
    "![Web](https://example.com/web.png) ![Missing](missing.png) ![Above](../../../../../outside.png)",
    "",
  ].join("\n"));
  try {
    const requested = [];
    const webRequests = [];
    page.on("request", (request) => {
      const address = new URL(request.url());
      if (address.pathname === "/api/image" && !address.searchParams.has("version")) {
        requested.push(address.searchParams.get("path"));
      }
      if (address.origin === "https://example.com") {
        webRequests.push(request.url());
      }
    });
    const { taskScenario, tasksPage, taskReview } = await openCompletedTaskForReview(page);
    await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
    await page.goto(
      `/tasks/${taskScenario.taskId}/review?nav=files&view=preview` +
        `&file=${encodeURIComponent(`${folder}/docs/guide.md`)}`,
    );
    const preview = taskReview.locator("caffold-review-file-viewer caffold-markdown-preview");

    for (const name of ["Beside", "Dotted", "Spaced", "Parent", "Rooted", "Workspace", "Sized"]) {
      await expectFetchedPicture(preview.locator(`img[alt="${name}"]`));
    }
    await expect(preview.locator('img[alt="Sized"]')).toHaveAttribute("width", "20");
    await expect(preview.locator('img[alt="Sized"]')).toHaveAttribute("height", "10");
    await expect(preview.locator(".markdown-preview-image-placeholder")).toHaveText([
      "[Image: Web]",
      "[Image: Missing]",
      "[Image: Above]",
    ]);
    await expect(preview.locator("img")).toHaveCount(7);
    expect(new Set(requested)).toEqual(new Set([
      `src/${folder}/docs/beside.png`,
      `src/${folder}/docs/with space.png`,
      `src/${folder}/parent.png`,
      "preview-image.svg",
      `src/${folder}/docs/missing.png`,
    ]));
    expect(webRequests).toEqual([]);
  } finally {
    await rm(folderPath, { recursive: true, force: true });
  }
});

test("shrinks a Markdown Preview image wider than the text to the text width", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const folder = `planner/markdown-wide-image-${testInfo.project.name}-${testInfo.repeatEachIndex}`;
  const folderPath = repositoryPath("frontend/tests/e2e/fixtures/home/src", folder);
  await mkdir(folderPath, { recursive: true });
  await writeFile(
    `${folderPath}/wide.svg`,
    '<svg xmlns="http://www.w3.org/2000/svg" width="2000" height="100">' +
      '<rect width="2000" height="100" fill="#888"/></svg>',
  );
  await writeFile(`${folderPath}/wide.md`, "# Wide\n\n![Wide](wide.svg)\n");
  try {
    const { taskScenario, tasksPage, taskReview } = await openCompletedTaskForReview(page);
    await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
    await page.goto(
      `/tasks/${taskScenario.taskId}/review?nav=files&view=preview` +
        `&file=${encodeURIComponent(`${folder}/wide.md`)}`,
    );
    const preview = taskReview.locator("caffold-review-file-viewer caffold-markdown-preview");
    await expectFetchedPicture(preview.locator('img[alt="Wide"]'));

    const sizes = await preview.evaluate((element) => {
      const text = element.shadowRoot.querySelector(".markdown-preview-body").getBoundingClientRect();
      const image = element.shadowRoot.querySelector('img[alt="Wide"]').getBoundingClientRect();
      return { text: text.width, width: image.width, height: image.height };
    });
    expect(sizes.width).toBeLessThanOrEqual(sizes.text);
    expect(sizes.width).toBeGreaterThan(sizes.text - 1);
    expect(Math.abs(sizes.height - sizes.width / 20)).toBeLessThanOrEqual(1);
  } finally {
    await rm(folderPath, { recursive: true, force: true });
  }
});

test("keeps a Markdown Preview's reading position while it fetches its pictures again", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const folder = `planner/markdown-image-position-${testInfo.project.name}-${testInfo.repeatEachIndex}`;
  const folderPath = repositoryPath("frontend/tests/e2e/fixtures/home/src", folder);
  await mkdir(folderPath, { recursive: true });
  const lines = ["# Position", ""];
  for (let index = 0; index < 4; index += 1) {
    await copyFile(
      repositoryPath("frontend/assets/icons/icon-512.png"),
      `${folderPath}/picture-${index}.png`,
    );
    lines.push(`![Picture ${index}](picture-${index}.png)`, "");
  }
  lines.push("Below the pictures.", "");
  for (let index = 0; index < 60; index += 1) {
    lines.push(`Line ${index} after the pictures.`, "");
  }
  await writeFile(`${folderPath}/guide.md`, lines.join("\n"));
  try {
    const { taskReview, preview } = await openGuidePreview(page, folder);
    const pictures = [0, 1, 2, 3].map((index) => preview.locator(`img[alt="Picture ${index}"]`));
    for (const picture of pictures) {
      await expectFetchedPicture(picture);
    }
    const paragraph = preview.getByText("Below the pictures.", { exact: true });
    const place = () => paragraph.evaluate((element) => Math.round(
      element.getBoundingClientRect().top -
        element.getRootNode().host.getBoundingClientRect().top,
    ));
    await preview.evaluate((element, offset) => {
      element.scrollTop += offset;
    }, (await place()) - 120);
    expect(await place()).toBe(120);

    // Every picture is held from here on, so each place is read before any
    // picture is drawn again.
    const pictureFiles = heldResponse();
    let heldPictures = 0;
    await page.route(/\/api\/image\?/, async (route) => {
      heldPictures += 1;
      await pictureFiles.held;
      await route.fallback().catch(() => {});
    });

    await appendFile(`${folderPath}/guide.md`, "\nOne more line.\n");
    await reportGuideChange(page, folder);
    await expect(preview).toContainText("One more line.");
    await expect.poll(() => heldPictures).toBeGreaterThan(0);
    await expect(pictures[0]).toBeHidden();
    expect(await place()).toBe(120);

    const navigator = taskReview.locator("caffold-file-navigator");
    await navigator.locator('button[data-file-tree-path="src/planner/mod.rs"]').click();
    await expect(taskReview.locator("caffold-review-file-viewer caffold-code-viewer")).toBeVisible();
    const heldBeforeReturn = heldPictures;
    await navigator.locator(`button[data-file-tree-path="src/${folder}/guide.md"]`).click();
    await taskReview.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(preview).toContainText("One more line.");
    await expect.poll(() => heldPictures).toBeGreaterThan(heldBeforeReturn);
    await expect(pictures[0]).toBeHidden();
    expect(await place()).toBe(120);

    pictureFiles.letThrough();
    for (const picture of pictures) {
      await expectFetchedPicture(picture);
    }
    expect(await place()).toBe(120);
  } finally {
    await rm(folderPath, { recursive: true, force: true });
  }
});

test("returns Source to the line it was reading after another surface", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const folder = `planner/source-return-${testInfo.project.name}-${testInfo.repeatEachIndex}`;
  const folderPath = repositoryPath("frontend/tests/e2e/fixtures/home/src", folder);
  await mkdir(folderPath, { recursive: true });
  await writeFile(
    `${folderPath}/guide.md`,
    Array.from({ length: 300 }, (_, index) => `Line ${index + 1}`).join("\n"),
  );
  try {
    const { tasksPage, shown: source } = await openGuide(page, folder, "source");
    const lines = source.locator(".code-lines");
    // The line at the top, or none while the viewer is still drawing its rows.
    const firstLine = () => lines.evaluate((element) => {
      const top = element.getBoundingClientRect().top;
      return [...element.querySelectorAll(".code-row")]
        .find((row) => row.getBoundingClientRect().bottom > top)?.dataset.lineNumber ?? null;
    });
    await lines.evaluate((element) => {
      element.scrollTop = element.scrollHeight / 2;
    });
    await expect.poll(async () => Number(await firstLine())).toBeGreaterThan(1);
    const line = await firstLine();
    const top = await lines.evaluate((element) => element.scrollTop);

    await tasksPage.getByRole("button", { name: "Conversation", exact: true }).click();
    await expect(source).toBeHidden();
    await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();

    await expect(source.locator(".code-row").first()).toBeVisible();
    await expect.poll(firstLine).toBe(line);
    expect(await lines.evaluate((element) => element.scrollTop)).toBe(top);
  } finally {
    await rm(folderPath, { recursive: true, force: true });
  }
});

test("keeps the line Source reads at the top as it wraps, the width changes, and Review returns", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const folder = `planner/source-wrap-${testInfo.project.name}-${testInfo.repeatEachIndex}`;
  const folderPath = repositoryPath("frontend/tests/e2e/fixtures/home/src", folder);
  await mkdir(folderPath, { recursive: true });
  // Lines of many lengths, so wrapping changes the rows by different amounts.
  await writeFile(
    `${folderPath}/guide.md`,
    Array.from(
      { length: 300 },
      (_, index) => `Line ${index + 1} ${"word ".repeat((index % 7) * 15)}`,
    ).join("\n"),
  );
  try {
    const { tasksPage, taskReview, shown: source } = await openGuide(page, folder, "source");
    const viewer = taskReview.locator("caffold-review-file-viewer");
    const lines = source.locator(".code-lines");
    // The line at the top, or none while the viewer is still drawing its rows.
    const firstLine = () => lines.evaluate((element) => {
      const top = element.getBoundingClientRect().top;
      return [...element.querySelectorAll(".code-row")]
        .find((row) => row.getBoundingClientRect().bottom > top)?.dataset.lineNumber ?? null;
    });

    const overflows = () => lines.evaluate((element) => element.scrollWidth > element.clientWidth);

    // The top edge halfway down line 150, so no rounding of the scroll can
    // put it on another line.
    await lines.evaluate((element) => {
      const rows = element.querySelectorAll(".code-row");
      const row = rows[149];
      element.scrollTop = row.offsetTop - rows[0].offsetTop + row.offsetHeight / 2;
    });
    const line = "150";
    await expect.poll(firstLine).toBe(line);
    expect(await overflows()).toBe(true);

    await viewer.getByRole("button", { name: "Wrap code lines" }).click();
    await expect(source).toHaveAttribute("wrap", "");
    await expect(viewer.getByRole("button", { name: "Stop wrapping code lines" }))
      .toHaveAttribute("aria-pressed", "true");
    expect(await overflows()).toBe(false);
    await expect.poll(firstLine).toBe(line);

    await page.setViewportSize({ width: 960, height: 700 });
    await expect.poll(firstLine).toBe(line);

    await tasksPage.getByRole("button", { name: "Conversation", exact: true }).click();
    await expect(source).toBeHidden();
    await page.setViewportSize({ width: 1280, height: 800 });
    await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
    await expect(source.locator(".code-row").first()).toBeVisible();
    await expect.poll(firstLine).toBe(line);

    await viewer.getByRole("button", { name: "Stop wrapping code lines" }).click();
    await expect(source).not.toHaveAttribute("wrap", "");
    expect(await overflows()).toBe(true);
    await expect.poll(firstLine).toBe(line);
  } finally {
    await rm(folderPath, { recursive: true, force: true });
  }
});

test("keeps Wrap as this device's choice across a reload", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const folder = `planner/source-wrap-kept-${testInfo.project.name}-${testInfo.repeatEachIndex}`;
  const folderPath = repositoryPath("frontend/tests/e2e/fixtures/home/src", folder);
  await mkdir(folderPath, { recursive: true });
  await writeFile(`${folderPath}/guide.md`, `${"word ".repeat(200)}\nshort`);
  try {
    const { taskReview, shown: source } = await openGuide(page, folder, "source");
    const viewer = taskReview.locator("caffold-review-file-viewer");
    await expect(viewer.getByRole("button", { name: "Wrap code lines" }))
      .toHaveAttribute("aria-pressed", "false");
    await viewer.getByRole("button", { name: "Wrap code lines" }).click();
    await expect(source).toHaveAttribute("wrap", "");

    await page.reload();
    await expect(source.locator(".code-row").first()).toBeVisible();
    await expect(source).toHaveAttribute("wrap", "");
    await expect(viewer.getByRole("button", { name: "Stop wrapping code lines" }))
      .toHaveAttribute("aria-pressed", "true");
  } finally {
    await rm(folderPath, { recursive: true, force: true });
  }
});

test("returns a Markdown Preview to where it was reading after another surface", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const folder = `planner/markdown-return-${testInfo.project.name}-${testInfo.repeatEachIndex}`;
  const folderPath = repositoryPath("frontend/tests/e2e/fixtures/home/src", folder);
  await mkdir(folderPath, { recursive: true });
  await writeFile(
    `${folderPath}/guide.md`,
    Array.from({ length: 120 }, (_, index) => `Paragraph ${index + 1}.`).join("\n\n"),
  );
  try {
    const { tasksPage, shown: preview } = await openGuide(page, folder, "preview");
    // Where the 60th paragraph sits below the preview's top, once it is drawn.
    const place = () => preview.evaluate((host) => {
      const paragraph = [...host.shadowRoot.querySelectorAll("p")]
        .find((element) => element.textContent === "Paragraph 60.");
      return paragraph
        ? Math.round(paragraph.getBoundingClientRect().top - host.getBoundingClientRect().top)
        : null;
    });
    await preview.evaluate((element, offset) => {
      element.scrollTop += offset;
    }, (await place()) - 120);
    expect(await place()).toBe(120);

    await tasksPage.getByRole("button", { name: "Conversation", exact: true }).click();
    await expect(preview).toBeHidden();
    await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();

    await expect(preview).toHaveAttribute("data-render-state", "markdown");
    await expect.poll(place).toBe(120);
  } finally {
    await rm(folderPath, { recursive: true, force: true });
  }
});

test("puts a Markdown Preview picture's loading phrase on the text line, or in the middle of the place it holds", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const folder = `planner/markdown-image-loading-${testInfo.project.name}-${testInfo.repeatEachIndex}`;
  const folderPath = repositoryPath("frontend/tests/e2e/fixtures/home/src", folder);
  await mkdir(folderPath, { recursive: true });
  await copyFile(repositoryPath("frontend/assets/icons/icon-512.png"), `${folderPath}/picture.png`);
  await writeFile(`${folderPath}/guide.md`, "# Loading\n\nBefore ![Picture](picture.png) after.\n");
  try {
    let pictureFile = heldResponse();
    await page.route(/\/api\/image\?/, async (route) => {
      await pictureFile.held;
      await route.fallback().catch(() => {});
    });
    const { taskReview, preview } = await openGuidePreview(page, folder);
    const place = preview.locator(".markdown-preview-image");
    const loading = place.locator("caffold-loading-text");

    // Nothing says how large the picture is yet: the phrase reads on the line.
    await expect(loading).toHaveText("Loading image...");
    await expect(place).not.toHaveAttribute("data-reserved");
    const baselines = await place.evaluate((element) => {
      const baselineAt = (insert) => {
        const probe = document.createElement("span");
        probe.style.cssText = "display: inline-block; width: 0; height: 0;";
        insert(probe);
        const bottom = probe.getBoundingClientRect().bottom;
        probe.remove();
        return bottom;
      };
      return {
        line: baselineAt((probe) => element.closest("p").prepend(probe)),
        phrase: baselineAt((probe) => element.querySelector("caffold-loading-text").append(probe)),
      };
    });
    expect(Math.abs(baselines.phrase - baselines.line)).toBeLessThanOrEqual(1);

    pictureFile.letThrough();
    await expectFetchedPicture(preview.locator('img[alt="Picture"]'));

    // Drawn once, the picture's size is known when the Markdown is drawn
    // again: the phrase waits in the middle of the place held for it.
    pictureFile = heldResponse();
    await appendFile(`${folderPath}/guide.md`, "\nOne more line.\n");
    await reportGuideChange(page, folder);
    await expect(preview).toContainText("One more line.");
    await expect(place).toHaveAttribute("data-reserved", "");
    await expect(loading).toHaveText("Loading image...");
    const middles = await place.evaluate((element) => {
      const middle = (box) => ({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
      return {
        place: middle(element.getBoundingClientRect()),
        phrase: middle(element.querySelector("caffold-loading-text").getBoundingClientRect()),
      };
    });
    expect(Math.abs(middles.phrase.x - middles.place.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(middles.phrase.y - middles.place.y)).toBeLessThanOrEqual(1);
    pictureFile.letThrough();
    await expectFetchedPicture(preview.locator('img[alt="Picture"]'));
  } finally {
    await rm(folderPath, { recursive: true, force: true });
  }
});

test("selects supported source and preview representations for images", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const rasterName = `review-image-${testInfo.project.name}.png`;
  const rasterPath = repositoryPath("frontend/tests/e2e/fixtures/home/src", rasterName);
  await copyFile(
    repositoryPath("frontend/assets/icons/favicon-32.png"),
    rasterPath,
  );
  try {
    const rasterRequests = imageRequests(page, rasterName);
    const svgRequests = imageRequests(page, "review-image.svg");
    const { taskScenario, tasksPage, taskReview } =
      await openCompletedTaskForReview(page);
    await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
    await taskReview.getByRole("button", { name: "Files", exact: true }).click();
    if (testInfo.project.name === "phone") {
      await taskReview.evaluate((review) => review.updateRoute({ viewer: "source" }));
    } else {
      await taskReview.getByRole("button", { name: "Source", exact: true }).click();
    }

    const navigator = taskReview.locator("caffold-file-navigator");
    await navigator.locator(`button[data-file-tree-path="src/${rasterName}"]`).click();
    await expect(page).toHaveURL(
      `/tasks/${taskScenario.taskId}/review?nav=files&view=preview&file=${rasterName}`,
    );
    const viewer = taskReview.locator("caffold-review-file-viewer");
    const sourceControl = taskReview.getByRole("button", {
      name: "Source",
      exact: true,
    });
    const previewControl = taskReview.getByRole("button", {
      name: "Preview",
      exact: true,
    });
    await expect(sourceControl).toBeHidden();
    await expect(previewControl).toHaveAttribute("aria-pressed", "true");
    await expect(viewer).toContainText("PNG image");
    await expect.poll(() => rasterRequests.length).toBe(1);
    await expectFetchedPicture(viewer.locator("img.image-preview"));

    const imageStage = viewer.locator(".image-stage");
    await viewer.locator("img.image-preview").evaluate((image) => {
      image.style.height = "1200px";
      image.style.width = "1200px";
      image.style.maxHeight = "none";
      image.style.maxWidth = "none";
    });
    await expect.poll(() => imageStage.evaluate(
      (element) => element.scrollHeight > element.clientHeight + 1,
    )).toBe(true);
    await expect.poll(() => imageStage.evaluate(
      (element) => element.scrollWidth > element.clientWidth + 1,
    )).toBe(true);
    await page.locator(".task-workspace-surface").focus();
    await page.keyboard.press("s");
    const surfaceSelector = page.locator(
      "caffold-scroll-surface-selector > dialog:modal",
    );
    const workspaceHud = page.locator(
      "caffold-app-shell > caffold-keyboard-navigation-presentation > caffold-scroll-mode-hud .scroll-mode-status",
    );
    if (await surfaceSelector.isVisible()) {
      await surfaceSelector.getByLabel(
        new RegExp(`^[A-Z]+ — ${rasterName.replace(".", "\\.")} image$`),
      ).click();
    }
    await expect(workspaceHud).toContainText(`Scroll: ${rasterName} image`);
    await expect(workspaceHud.locator("[data-scroll-mode-shortcut-help]"))
      .toContainText("?");
    await page.keyboard.press("l");
    await expect.poll(() => imageStage.evaluate((element) => element.scrollLeft))
      .toBeGreaterThan(0);
    await page.keyboard.press("j");
    await expect.poll(() => imageStage.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    await expect(workspaceHud).toBeHidden();

    await showReviewNavigator(taskReview, testInfo.project.name);
    await navigator.locator('button[data-file-tree-path="src/review-image.svg"]').click();
    await expect(page).toHaveURL(
      `/tasks/${taskScenario.taskId}/review?nav=files&view=preview&file=review-image.svg`,
    );
    await expect(sourceControl).toBeVisible();
    await expect(previewControl).toHaveAttribute("aria-pressed", "true");
    await expect(viewer).toContainText("SVG image");
    await expect.poll(() => svgRequests.length).toBe(1);
    await expectFetchedPicture(viewer.locator("img.image-preview"));

    await sourceControl.click();
    await expect(page).toHaveURL(
      `/tasks/${taskScenario.taskId}/review?nav=files&view=source&file=review-image.svg`,
    );
    await expect(viewer.locator("caffold-code-viewer")).toContainText("<svg");
    await expect(viewer.locator("img.image-preview")).toHaveCount(0);

    await page.goto(
      `/tasks/${taskScenario.taskId}/review?nav=files&view=source&file=${rasterName}`,
    );
    await expect(page).toHaveURL(
      `/tasks/${taskScenario.taskId}/review?nav=files&view=preview&file=${rasterName}`,
    );
    await expect(viewer.locator("img.image-preview")).toBeVisible();
  } finally {
    await rm(rasterPath, { force: true });
  }
});

// The pictures below go into a directory other tests keep collapsed, so only
// the Files navigator's reveal of the selected file opens it.
test("reveals in Files the file of an opened route whose representation Review corrects", { tag: "@server-steady" }, async ({
  page,
}) => {
  const imageName = "planner/review-image-corrected-address.png";
  const imagePath = repositoryPath("frontend/tests/e2e/fixtures/home/src", imageName);
  await copyFile(repositoryPath("frontend/assets/icons/favicon-32.png"), imagePath);
  try {
    await installTaskReviewFixture(page);
    const taskScenario = await installTaskLoopFixture(page, {
      taskId: "thread_corrected_address",
    });
    await taskScenario.seedCompletedTask();
    await page.goto(
      `/tasks/${taskScenario.taskId}/review?nav=files&view=source&file=${imageName}`,
    );
    const taskReview = page.locator("caffold-tasks-page caffold-task-review");
    const navigator = taskReview.locator("caffold-file-navigator");
    await expect(navigator.locator('button[data-file-tree-path="src/planner"]'))
      .toHaveAttribute("aria-expanded", "true");
    await expect(navigator.locator(`button[data-file-tree-path="src/${imageName}"]`))
      .toHaveAttribute("aria-current", "true");
    await expect(
      taskReview.locator("caffold-review-file-viewer img.image-preview"),
    ).toBeVisible();
    await expect(page).toHaveURL(
      `/tasks/${taskScenario.taskId}/review?nav=files&view=preview&file=planner%2Freview-image-corrected-address.png`,
    );
  } finally {
    await rm(imagePath, { force: true });
  }
});

test("reveals a conversation link's corrected file in Files after Review showed another", { tag: "@server-steady" }, async ({
  page,
}) => {
  const imageName = "planner/review-image-corrected-link.png";
  const imagePath = repositoryPath("frontend/tests/e2e/fixtures/home/src", imageName);
  await copyFile(repositoryPath("frontend/assets/icons/favicon-32.png"), imagePath);
  try {
    const links = [
      { label: "Planner source", taskRelativePath: "planner.rs" },
      { label: "Planner picture", taskRelativePath: imageName },
    ];
    await installTaskReviewFixture(page);
    const taskScenario = await installTaskLoopFixture(page, {
      completedAssistantResponse: links
        .map(({ label, taskRelativePath }) => `[${label}](${taskRelativePath})`)
        .join("\n\n"),
      fileLinks: links.map(({ taskRelativePath }, linkId) => ({
        eventId: "item-10",
        linkId,
        target: taskRelativePath,
        status: "resolved",
        path: `src/${taskRelativePath}`,
        taskRelativePath,
      })),
      taskId: "thread_corrected_file_link",
    });
    await taskScenario.seedCompletedTask();
    await page.goto(`/tasks/${taskScenario.taskId}`);
    const tasksPage = page.locator("caffold-tasks-page");
    const answer = tasksPage.locator(".task-assistant-message caffold-markdown");
    const navigator = tasksPage.locator("caffold-task-review caffold-file-navigator");

    await answer.getByRole("link", { name: "Planner source", exact: true }).click();
    await expect(page).toHaveURL(
      `/tasks/${taskScenario.taskId}/review?nav=files&view=source&file=planner.rs`,
    );
    await expect(navigator.locator('button[data-file-tree-path="src/planner.rs"]'))
      .toHaveAttribute("aria-current", "true");

    const pictureRoute =
      `/tasks/${taskScenario.taskId}/review?nav=files&view=preview&file=planner%2Freview-image-corrected-link.png`;
    await tasksPage.getByRole("button", { name: "Conversation", exact: true }).click();
    await answer.getByRole("link", { name: "Planner picture", exact: true }).click();
    await expect(navigator.locator('button[data-file-tree-path="src/planner"]'))
      .toHaveAttribute("aria-expanded", "true");
    await expect(navigator.locator(`button[data-file-tree-path="src/${imageName}"]`))
      .toHaveAttribute("aria-current", "true");
    await expect(page).toHaveURL(pictureRoute);

    // The same link while Review already shows the picture still ends at the
    // address of what Review shows.
    await tasksPage.getByRole("button", { name: "Conversation", exact: true }).click();
    await answer.getByRole("link", { name: "Planner picture", exact: true }).click();
    await expect(page).toHaveURL(pictureRoute);

    await page.goBack();
    await expect(page).toHaveURL(`/tasks/${taskScenario.taskId}`);
  } finally {
    await rm(imagePath, { force: true });
  }
});

test("brings a linked file into view after the repository tree loads", { tag: ["@all-viewports", "@webkit"] }, async ({
  page,
}, testInfo) => {
  await installTaskReviewFixture(page);
  const taskScenario = await installTaskLoopFixture(page, {
    completedAssistantResponse: "[Open the planner source](planner/mod.rs#L1)",
    fileLinks: [{
      eventId: "item-10",
      linkId: 0,
      target: "planner/mod.rs#L1",
      status: "resolved",
      path: "src/planner/mod.rs",
      taskRelativePath: "planner/mod.rs",
      line: 1,
    }],
    taskId: "thread_linked_file_scroll",
  });
  await taskScenario.seedCompletedTask();
  await page.goto(`/tasks/${taskScenario.taskId}`);
  const tasksPage = page.locator("caffold-tasks-page");
  const taskReview = tasksPage.locator("caffold-task-review");
  const link = tasksPage.getByRole("link", { name: "Open the planner source", exact: true });
  await expect(link).toBeVisible();

  const plannerListing = await page.request.get("/api/list", { params: { path: "src/planner" } });
  await expect(plannerListing).toBeOK();
  const directory = await plannerListing.json();
  const entries = Array.from({ length: 72 }, (_, index) => {
    const name = `entry-${String(index).padStart(2, "0")}.rs`;
    return { name, path: `src/planner/${name}`, kind: "file", supported: true };
  });
  await page.route((url) => url.pathname === "/api/list" &&
    url.searchParams.get("path") === "src/planner", (route) =>
    route.fulfill({ json: { ...directory, entries: [...entries, ...directory.entries] } }));
  const rootRequested = Promise.withResolvers();
  const rootReply = Promise.withResolvers();
  await page.route((url) => url.pathname === "/api/list" &&
    url.searchParams.get("path") === "src", async (route) => {
    rootRequested.resolve();
    await rootReply.promise;
    await route.continue();
  });
  try {
    await link.click();
    await rootRequested.promise;
    const source = taskReview.locator("caffold-code-viewer");
    await expect(source.locator('[data-line-number="1"]')).toContainText("plan_review");
    const navigator = taskReview.locator("caffold-file-navigator");
    const target = navigator.locator('button[data-file-tree-path="src/planner/mod.rs"]');
    await expect(target).toHaveCount(0);
    rootReply.resolve();
    await expect(target).toHaveAttribute("aria-current", "true");
    const narrow = testInfo.project.name;
    if (narrow === "phone") {
      await expect(navigator).toBeHidden();
      await captureReviewScreenshot(page, testInfo, "file-link-phone");
      await page.setViewportSize({ width: 1280, height: 844 });
    } else if (narrow === "foldable") {
      await expect(navigator).toBeHidden();
      await showReviewNavigator(taskReview, narrow);
    }
    await expect(target).toBeInViewport();
    await expect.poll(() => target.evaluate((row) => {
      const rowBox = row.getBoundingClientRect();
      const scrollBox = row.closest(".file-tree-scroll").getBoundingClientRect();
      return rowBox.top >= scrollBox.top - 1 && rowBox.bottom <= scrollBox.bottom + 1;
    })).toBe(true);
    await captureReviewScreenshot(page, testInfo, "file-link-visible-row");

    const scrollport = navigator.locator(".file-tree-scroll");
    await scrollport.evaluate((element) => { element.scrollTop = 96; });
    await expect(target).not.toBeInViewport();
    await page.goBack();
    await expect(link).toBeVisible();
    await page.goForward();
    await expect(source.locator('[data-line-number="1"]')).toContainText("plan_review");
    if (narrow === "foldable" && !(await navigator.isVisible())) {
      await showReviewNavigator(taskReview, narrow);
    }
    await expect.poll(() => scrollport.evaluate((element) => element.scrollTop)).toBe(96);
    await expect(target).not.toBeInViewport();
  } finally {
    rootReply.resolve();
  }
});

test("fetches an image again only when the file may have changed", { tag: "@server-changes" }, async ({
  page,
}) => {
  const imageName = "review-image-address.png";
  const imagePath = repositoryPath("frontend/tests/e2e/fixtures/home/src", imageName);
  const firstModified = new Date(1_700_000_000_000);
  const laterModified = new Date(1_700_000_005_000);
  await copyFile(repositoryPath("frontend/assets/icons/favicon-32.png"), imagePath);
  await utimes(imagePath, firstModified, firstModified);
  try {
    const requests = imageRequests(page, imageName);
    const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
    await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
    await taskReview.getByRole("button", { name: "Files", exact: true }).click();
    const navigator = taskReview.locator("caffold-file-navigator");
    const image = taskReview.locator("caffold-review-file-viewer img.image-preview");

    await navigator.locator(`button[data-file-tree-path="src/${imageName}"]`).click();
    await taskReview.getByRole("button", { name: "Preview", exact: true }).click();
    await expect.poll(() => requests.length).toBe(1);
    await expectFetchedPicture(image);
    const drawnFirst = await image.getAttribute("src");
    await navigator.locator('button[data-file-tree-path="src/alpha.rs"]').click();
    await expect(image).toHaveCount(0);
    await navigator.locator(`button[data-file-tree-path="src/${imageName}"]`).click();
    await expect.poll(() => requests.length).toBe(2);
    await expectFetchedPicture(image);

    await utimes(imagePath, laterModified, laterModified);
    const drawnBefore = await image.getAttribute("src");
    await page.evaluate((logicalPath) => {
      const source = window.__caffoldMockEventSources.find(
        (candidate) => candidate.url.startsWith("/api/watch?") && candidate.readyState !== 2,
      );
      source?.emit("change", {
        revision: 2,
        paths: [logicalPath],
        gitStatusChanged: false,
        gitRefsChanged: false,
        overflow: false,
      });
    }, `src/${imageName}`);
    await expect.poll(() => requests.length).toBe(3);
    // The file on disk changed, so the server names another version and the
    // picture is drawn from the new copy.
    await expect.poll(() => image.getAttribute("src")).not.toBe(drawnBefore);
    await expectFetchedPicture(image);
    expect(new Set(requests).size, "the image keeps one address").toBe(1);
    expect(drawnFirst).toMatch(/^blob:/);
  } finally {
    await rm(imagePath, { force: true });
  }
});

test("fetches an image once when the file list arrives after it", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  // Concurrent tests keep the rows they already have: the picture goes into a
  // directory the file tree keeps collapsed.
  const imageName = `planner/review-image-late-list-${testInfo.project.name}.png`;
  const imagePath = repositoryPath("frontend/tests/e2e/fixtures/home/src", imageName);
  await copyFile(repositoryPath("frontend/assets/icons/favicon-32.png"), imagePath);
  try {
    const requests = imageRequests(page, imageName);
    const { taskScenario, tasksPage, taskReview } = await openCompletedTaskForReview(page);
    await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
    const listing = heldResponse();
    const status = heldResponse();
    const listingPattern = /\/api\/list\?path=src%2Fplanner(?:&|$)/;
    const statusPattern = /\/api\/git\/status(?:\?|$)/;
    await page.route(listingPattern, async (route) => {
      await listing.held;
      await route.continue();
    });
    await page.route(statusPattern, async (route) => {
      await status.held;
      await route.continue();
    });
    await page.goto(
      `/tasks/${taskScenario.taskId}/review?nav=files&view=preview` +
        `&file=${encodeURIComponent(imageName)}`,
    );
    await expect.poll(() => requests.length).toBe(1);

    // The viewer fetched the file before the list knew it; the list arrives
    // next, and then the status, whose arrival loads the viewer again.
    const viewer = taskReview.locator("caffold-review-file-viewer");
    await expectFetchedPicture(viewer.locator("img.image-preview"));
    await viewer.getByRole("button", { name: "Show details for " + imageName.split("/").at(-1) }).click();
    await expect(viewer.locator('[data-file-details-fact="size"] dd')).toHaveText("1.7 KB");
    const listed = page.waitForResponse(listingPattern);
    listing.letThrough();
    await listed;
    await expect(
      taskReview
        .locator("caffold-file-navigator")
        .locator(`button[data-file-tree-path="src/${imageName}"]`),
    ).toHaveAttribute("aria-current", "true");
    await markShownAgain(viewer, "setImage");
    const statusArrived = page.waitForResponse(statusPattern);
    status.letThrough();
    await statusArrived;
    await expect(viewer).toHaveAttribute("data-shown-again", "");

    await expectFetchedPicture(taskReview.locator("caffold-review-file-viewer img.image-preview"));
    expect(requests).toHaveLength(1);
  } finally {
    await rm(imagePath, { force: true });
  }
});

test("fetches a large image in 64 KB cells, the later ones under its version", { tag: "@server-steady" }, async ({
  page,
}) => {
  const imageName = "review-image-cells.png";
  const imagePath = repositoryPath("frontend/tests/e2e/fixtures/home/src", imageName);
  await copyFile(repositoryPath("frontend/assets/icons/icon-512.png"), imagePath);
  try {
    const cells = [];
    page.on("response", (response) => {
      const address = new URL(response.url());
      if (
        address.pathname === "/api/image" &&
        address.searchParams.get("path") === `src/${imageName}`
      ) {
        cells.push({
          version: address.searchParams.get("version"),
          range: response.request().headers().range,
          status: response.status(),
          contentRange: response.headers()["content-range"],
        });
      }
    });
    const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
    await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
    await taskReview.getByRole("button", { name: "Files", exact: true }).click();
    const image = taskReview.locator("caffold-review-file-viewer img.image-preview");

    await taskReview
      .locator(`caffold-file-navigator button[data-file-tree-path="src/${imageName}"]`)
      .click();
    await taskReview.getByRole("button", { name: "Preview", exact: true }).click();

    await expectFetchedPicture(image);
    expect(await image.evaluate((element) => element.naturalWidth)).toBe(512);
    await expect.poll(() => cells.length).toBe(2);
    expect(cells).toEqual([
      {
        version: null,
        range: "bytes=0-65535",
        status: 206,
        contentRange: "bytes 0-65535/106327",
      },
      {
        version: expect.stringMatching(/^[0-9a-f]+-[0-9a-f]+$/),
        range: "bytes=65536-106326",
        status: 206,
        contentRange: "bytes 65536-106326/106327",
      },
    ]);
  } finally {
    await rm(imagePath, { force: true });
  }
});

test("says an image is loading until it is drawn", { tag: "@server-changes" }, async ({
  page,
}) => {
  const imageName = "review-image-loading.png";
  const imagePath = repositoryPath("frontend/tests/e2e/fixtures/home/src", imageName);
  await copyFile(repositoryPath("frontend/assets/icons/icon-512.png"), imagePath);
  try {
    let releaseImage;
    const imageGate = new Promise((resolve) => {
      releaseImage = resolve;
    });
    await page.route(/\/api\/image\?/, async (route) => {
      if (new URL(route.request().url()).searchParams.get("path") === `src/${imageName}`) {
        await imageGate;
      }
      return route.fallback();
    });
    const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
    await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
    await taskReview.getByRole("button", { name: "Files", exact: true }).click();
    const viewer = taskReview.locator("caffold-review-file-viewer");
    const image = viewer.locator("img.image-preview");
    const loading = viewer.locator(".image-stage > caffold-loading-text");

    await taskReview
      .locator(`caffold-file-navigator button[data-file-tree-path="src/${imageName}"]`)
      .click();
    await taskReview.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(loading).toHaveText("Loading image...");
    await expect(loading).toBeVisible();
    await expect(image).toBeHidden();

    releaseImage();
    await expectFetchedPicture(image);
    await expect(image).toBeVisible();
    await expect(loading).toHaveCount(0);
  } finally {
    await rm(imagePath, { force: true });
  }
});

test("says an image already seen is loading again after coming back to it", { tag: "@server-changes" }, async ({
  page,
}) => {
  const imageName = "review-image-return.png";
  const imagePath = repositoryPath("frontend/tests/e2e/fixtures/home/src", imageName);
  await copyFile(repositoryPath("frontend/assets/icons/icon-512.png"), imagePath);
  try {
    let imageFile = null;
    await page.route(/\/api\/image\?/, async (route) => {
      await imageFile?.held;
      await route.fallback().catch(() => {});
    });
    const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
    const workingTree = tasksPage.getByRole("button", { name: "Working Tree", exact: true });
    await workingTree.click();
    await taskReview.getByRole("button", { name: "Files", exact: true }).click();
    const viewer = taskReview.locator("caffold-review-file-viewer");
    const image = viewer.locator("img.image-preview");
    const loading = viewer.locator(".image-stage > caffold-loading-text");

    await taskReview
      .locator(`caffold-file-navigator button[data-file-tree-path="src/${imageName}"]`)
      .click();
    await taskReview.getByRole("button", { name: "Preview", exact: true }).click();
    await expectFetchedPicture(image);

    await tasksPage.getByRole("button", { name: "Conversation", exact: true }).click();
    await expect(viewer).toHaveCount(0);
    imageFile = heldResponse();
    await workingTree.click();
    await expect(loading).toHaveText("Loading image...");
    await expect(loading).toBeVisible();
    await expect(image).toBeHidden();

    imageFile.letThrough();
    await expectFetchedPicture(image);
    await expect(image).toBeVisible();
    await expect(loading).toHaveCount(0);
  } finally {
    await rm(imagePath, { force: true });
  }
});

// Each request for an image's first cell, the address the viewer asks for;
// later cells add the file's version to that address.
function imageRequests(page, name) {
  const requests = [];
  page.on("request", (request) => {
    const address = new URL(request.url());
    if (
      address.pathname === "/api/image" &&
      address.searchParams.get("path") === `src/${name}` &&
      !address.searchParams.has("version")
    ) {
      requests.push(request.url());
    }
  });
  return requests;
}

// Opens a test's guide.md in Preview. The Working Tree status draws the open
// file again when it arrives, so it is held until the file is drawn and its
// redraw is over before the test goes on.
async function openGuidePreview(page, folder) {
  const { taskReview, shown } = await openGuide(page, folder, "preview");
  return { taskReview, preview: shown };
}

// Opens a test's guide.md in `view` and waits until the working-tree status
// that arrives after it has shown the file again, so nothing reads it anew
// later on.
async function openGuide(page, folder, view) {
  const { taskScenario, tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const status = heldResponse();
  const statusPattern = /\/api\/git\/status(?:\?|$)/;
  await page.route(statusPattern, async (route) => {
    await status.held;
    await route.continue();
  });
  await page.goto(
    `/tasks/${taskScenario.taskId}/review?nav=files&view=${view}` +
      `&file=${encodeURIComponent(`${folder}/guide.md`)}`,
  );

  const viewer = taskReview.locator("caffold-review-file-viewer");
  const source = view === "source";
  const shown = viewer.locator(source ? "caffold-code-viewer" : "caffold-markdown-preview");
  const drawn = () => source
    ? expect(shown.locator(".code-row").first()).toBeVisible()
    : expect(shown).toHaveAttribute("data-render-state", "markdown");
  await drawn();

  await markShownAgain(viewer, source ? "setFile" : "setMarkdown");
  const statusArrived = page.waitForResponse(statusPattern);
  status.letThrough();
  await statusArrived;
  await expect(viewer).toHaveAttribute("data-shown-again", "");
  await drawn();
  return { tasksPage, taskReview, shown };
}

// Marks the viewer once the Review hands it its file again through `method`.
async function markShownAgain(viewer, method) {
  await viewer.evaluate((element, name) => {
    const show = element[name];
    element[name] = function (...args) {
      this.dataset.shownAgain = "";
      return show.apply(this, args);
    };
  }, method);
}

// Tells the Review's open watch on the Task root that a test's guide.md
// changed, and waits for the Review to read the file again.
async function reportGuideChange(page, folder) {
  const logicalPath = `src/${folder}/guide.md`;
  const watchesRoot = () => page.evaluate(() => window.__caffoldMockEventSources.filter(
    (candidate) => candidate.channel === "watch" && candidate.context === "src" && candidate.readyState === 1,
  ).length);
  await expect.poll(watchesRoot).toBeGreaterThan(0);
  const reread = page.waitForResponse((response) => {
    const address = new URL(response.url());
    return address.pathname === "/api/file" && address.searchParams.get("path") === logicalPath;
  });
  await page.evaluate((logicalPath) => {
    window.__caffoldMockEventSources.filter(
      (candidate) => candidate.channel === "watch" && candidate.context === "src" && candidate.readyState === 1,
    ).at(-1).emit("change", {
      revision: 2,
      paths: [logicalPath],
      gitStatusChanged: false,
      gitRefsChanged: false,
      overflow: false,
    });
  }, logicalPath);
  await reread;
}

// A response held back until the test lets it through.
function heldResponse() {
  let letThrough;
  const held = new Promise((resolve) => {
    letThrough = resolve;
  });
  return { held, letThrough };
}

// A picture is drawn from the copy fetched for it, not from its address.
async function expectFetchedPicture(image) {
  await expect(image).toHaveAttribute("src", /^blob:/);
  await expect.poll(() => image.evaluate((element) => element.naturalWidth)).toBeGreaterThan(0);
}

test("keeps the shared Review panes inside the task workspace", { tag: "@all-viewports" }, async ({ page }) => {
  const { tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();

  const layout = await taskReview.evaluate((review, [codex, appMain]) => {
    const reviewRect = review.getBoundingClientRect();
    const codexRect = codex.getBoundingClientRect();
    return {
      viewportWidth: window.innerWidth,
      appMainTop: appMain.getBoundingClientRect().top,
      codexTop: codexRect.top,
      left: reviewRect.left,
      right: reviewRect.right,
      bottom: reviewRect.bottom,
      codexLeft: codexRect.left,
      codexRight: codexRect.right,
      codexBottom: codexRect.bottom,
      navigatorWidth: review.shadowRoot.querySelector(".task-review-navigator-pane").getBoundingClientRect().width,
      overflow: review.scrollWidth > review.clientWidth,
    };
  }, [
    await page.locator("caffold-task-workspace").elementHandle(),
    await page.locator("caffold-app-shell .app-main").elementHandle(),
  ]);

  expect(Math.abs(layout.codexTop - layout.appMainTop)).toBeLessThanOrEqual(1);
  expect(Math.abs(layout.left - layout.codexLeft)).toBeLessThanOrEqual(1);
  expect(Math.abs(layout.right - layout.codexRight)).toBeLessThanOrEqual(1);
  expect(layout.bottom).toBeGreaterThanOrEqual(layout.codexBottom - 1);
  expect(layout.overflow).toBe(false);
  if (layout.viewportWidth >= 561) {
    expect(layout.navigatorWidth).toBeGreaterThanOrEqual(220);
  }
});

test("returns browser Back through the Review files opened in turn", { tag: ["@desktop", "@foldable"] }, async ({
  page,
}, testInfo) => {
  const { taskScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await taskReview.getByRole("button", { name: "Files", exact: true }).click();
  await taskReview.getByRole("button", { name: "Source", exact: true }).click();

  const navigator = taskReview.locator("caffold-file-navigator");
  await navigator.locator('button[data-file-tree-path="src/alpha.rs"]').click();
  await showReviewNavigator(taskReview, testInfo.project.name);
  await navigator.locator('button[data-file-tree-path="src/planner.rs"]').click();
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?nav=files&view=source&file=planner.rs`,
  );

  // Each file is another screen, and Files and Source showed the same Review
  // another way, so Back walks the files and then leaves for the conversation.
  await page.goBack();
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?nav=files&view=source&file=alpha.rs`,
  );
  await page.goBack();
  await expect(page).toHaveURL(
    `/tasks/${taskScenario.taskId}/review?nav=files&view=source`,
  );
  await page.goBack();
  await expect(page).toHaveURL(`/tasks/${taskScenario.taskId}`);
});

test("keeps the open file shown while the next one loads and fades it under the next name for a longer wait", { tag: "@server-changes" }, async ({
  page,
}) => {
  const { reviewScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const changes = taskReview.locator("caffold-git-diff-changes-tree");
  const viewer = taskReview.locator("caffold-review-file-viewer");
  const panel = viewer.locator("section.viewer-panel");
  const content = viewer.locator("caffold-diff-viewer");
  const title = viewer.locator(".viewer-title-block h2");
  const phrase = viewer.locator(".viewer-waiting-text");
  const adjacentTargets = () =>
    page.locator("caffold-app-shell").evaluate((shell) =>
      shell
        .actionHintScope()
        .targets.map((target) => target.label)
        .filter((label) => /^(Previous|Next) file /.test(label)));
  await changes.locator('button[data-file-tree-relative-path="planner.rs"]').click();
  await expect(content).toContainText("new planner behavior");

  // Timers stay still until the test moves them, so the wait cannot end
  // before an answer that the test lets through.
  await page.clock.install();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 60_000));
  await viewer.evaluate((element) => {
    window.viewerShowedLoading = false;
    new MutationObserver(() => {
      if (element.querySelector("caffold-loading-text")) {
        window.viewerShowedLoading = true;
      }
    }).observe(element, { childList: true, subtree: true });
  });
  await changes.locator('button[data-file-tree-relative-path="lib.rs"]').click();
  await expect(title).toHaveText("lib.rs");
  expect(
    await page.evaluate(() => window.viewerShowedLoading),
    "a file that arrives within the wait replaces the open one directly",
  ).toBe(false);
  expect(await adjacentTargets()).not.toEqual([]);

  const releaseDiff = reviewScenario.holdDiff();
  try {
    await changes.locator('button[data-file-tree-relative-path="planner.rs"]').click();
    await page.clock.runFor(179);
    await expect(title).toHaveText("lib.rs");
    await expect(panel).not.toHaveAttribute("data-waiting");
    await expect(viewer.locator("caffold-loading-text")).toHaveCount(0);

    await page.clock.runFor(200);
    // The header names the file asked for and keeps its buttons; the line
    // counts leave with the file they count.
    await expect(title).toHaveText("planner.rs");
    await expect(viewer.locator(".viewer-line-stats")).toHaveCount(0);
    await expect(viewer.locator(".viewer-wrap-button")).toHaveCount(1);
    await expect(viewer.locator(".file-details-name")).toHaveText("planner.rs");
    await expect(viewer.locator(".file-details-popover a[download]")).toHaveCount(0);
    await expect(viewer.locator('[data-file-details-fact="size"]')).toHaveCount(0);
    // The file shown stays, takes no input, and fades deep, slowly at first;
    // the phrase appears over it as the fade ends.
    await expect(panel).toHaveAttribute("data-waiting", "");
    await expect(panel).toHaveAttribute("aria-busy", "true");
    await expect(content).toContainText("a/lib.rs");
    await expect(content).toHaveAttribute("inert", "");
    expect(await adjacentTargets()).toEqual([]);
    expect(await content.evaluate((element) => {
      const style = getComputedStyle(element);
      const fade = element
        .getAnimations()
        .find((animation) => animation.transitionProperty === "opacity");
      return {
        transition: `${style.transitionProperty} ${style.transitionDuration} ${style.transitionTimingFunction}`,
        to: fade?.effect.getKeyframes().at(-1).opacity,
      };
    })).toEqual({ transition: "opacity 0.8s ease-in", to: "0.15" });
    await expect(phrase).toHaveText("Loading file...");
    await expect(phrase).not.toHaveAttribute("immediate");
    expect(await phrase.evaluate((element) => getComputedStyle(element).animationDelay))
      .toBe("0.8s");
  } finally {
    releaseDiff();
  }
  await page.clock.resume();
  await expect(content).toContainText("a/planner.rs");
  await expect(panel).not.toHaveAttribute("data-waiting");
  await expect(content).not.toHaveAttribute("inert");
  await expect(phrase).toHaveCount(0);
  await expect(viewer.locator(".viewer-line-stats")).toHaveCount(1);
  expect(await adjacentTargets()).not.toEqual([]);
});

test("gives a waiting file its faded look without motion as the phrase appears for less motion", { tag: "@server-changes" }, async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { reviewScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  const changes = taskReview.locator("caffold-git-diff-changes-tree");
  const viewer = taskReview.locator("caffold-review-file-viewer");
  const content = viewer.locator("caffold-diff-viewer");
  const phrase = viewer.locator(".viewer-waiting-text");
  await changes.locator('button[data-file-tree-relative-path="lib.rs"]').click();
  await expect(content).toContainText("a/lib.rs");

  await page.clock.install();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 60_000));
  const releaseDiff = reviewScenario.holdDiff();
  try {
    await changes.locator('button[data-file-tree-relative-path="planner.rs"]').click();
    await page.clock.runFor(379);
    await expect(viewer.locator("section.viewer-panel")).toHaveAttribute("data-waiting", "");
    await expect(content).toHaveAttribute("inert", "");
    // The file stays as it is until the phrase appears, then takes the faded
    // look at once.
    expect(await content.evaluate((element) => {
      const style = getComputedStyle(element);
      const fade = element
        .getAnimations()
        .find((animation) => animation.transitionProperty === "opacity");
      return {
        duration: style.transitionDuration,
        delay: style.transitionDelay,
        to: fade?.effect.getKeyframes().at(-1).opacity,
      };
    })).toEqual({ duration: "0s", delay: "0.8s", to: "0.15" });
    expect(await phrase.evaluate((element) => {
      const style = getComputedStyle(element);
      return `${style.animationDuration} ${style.animationTimingFunction} ${style.animationDelay}`;
    })).toBe("0.001s steps(1) 0.8s");
  } finally {
    releaseDiff();
  }
  await page.clock.resume();
  await expect(content).toContainText("a/planner.rs");
  await expect(phrase).toHaveCount(0);
});

test("the file viewer offers a notice's representation button, details only for metadata, and Wrap for a diff", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/settings/files");

  const result = await page.evaluate(async () => {
    await import("/assets/components/file-viewer.js");
    const viewer = document.createElement("caffold-review-file-viewer");
    document.body.append(viewer);
    const drawn = () => new Promise(requestAnimationFrame);

    const targets = async () => {
      await drawn();
      return viewer.actionHintScope({
        scopeId: "review:viewer",
        actions: {
          parent: "navigation.parent",
          notice: "navigation.review.axis",
          details: "navigation.file-details.open",
        },
      }).targets.map((target) => [target.id, target.actionId, target.label]);
    };

    const openDetails = async () => {
      viewer.shadowRoot
        .querySelector("caffold-file-details")
        ?.shadowRoot.querySelector(".file-details-button")
        .click();
      await drawn();
      return viewer.keyboardNavigationContexts({ scopeId: "review:viewer" })
        .map((context) => [context.id, context.actionHints.targets.length]);
    };

    viewer.setNotice("This file is large.", {
      title: "big.md",
      actionLabel: "View rendered preview",
      action: "view-preview",
    });
    const notice = await targets();
    viewer.setNotice("This file could not be read.", {
      title: "big.md",
      actionLabel: "Try again",
      action: "retry",
    });
    const otherNotice = await targets();

    viewer.setDiff({ diff: "" }, {
      presentation: { title: "a.rs", subtitle: "src/a.rs", details: null },
    });
    const bare = await targets();
    const bareDetails = await openDetails();

    viewer.setDiff({ diff: "" }, {
      presentation: {
        title: "a.rs",
        details: {
          name: "a.rs",
          kind: "",
          folder: "src",
          paths: [{ name: "path", label: "Path", path: "src/a.rs" }],
          facts: [{ field: "size", label: "Size", value: "1 KB" }],
          downloadPath: "",
        },
      },
    });
    const described = await targets();
    const describedDetails = await openDetails();
    return { notice, otherNotice, bare, bareDetails, described, describedDetails };
  });

  // Beside a file list the viewer has no Back or close button to offer.
  expect(result).toEqual({
    notice: [
      ["review:viewer:notice:view-preview", "navigation.review.axis", "View rendered preview"],
    ],
    otherNotice: [],
    bare: [["review:viewer:wrap", "button.activate", "Wrap code lines"]],
    bareDetails: [],
    described: [
      ["review:viewer:wrap", "button.activate", "Wrap code lines"],
      ["review:viewer:details:open", "navigation.file-details.open", "Show details for a.rs"],
    ],
    // Inside, the folder's line; Copy shows once it unfolds the path.
    describedDetails: [["review:viewer:details", 1]],
  });
});

test("each document preview scrolls as one surface named after its file, down and across a page zoomed wider", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/settings/files");

  const surfaces = await page.evaluate(async () => {
    await import("/assets/components/file-viewer.js");
    const described = [];
    for (const kind of ["pdf", "docx", "pptx"]) {
      const element = document.createElement(`caffold-${kind}-viewer`);
      element.style.cssText = "height: 100px; overflow: auto;";
      document.body.append(element);
      await new Promise(requestAnimationFrame);
      described.push(element.scrollSurfaceScope({
        scopeId: `review:viewer:${kind}`,
        label: `report.${kind} preview`,
      }).surfaces.map((surface) => ({
        id: surface.id,
        label: surface.label,
        axes: surface.axes,
        scrollport: surface.scrollport === element,
      })));
      element.hidden = true;
      await new Promise(requestAnimationFrame);
      described.push(element.scrollSurfaceScope({
        scopeId: `review:viewer:${kind}`,
      }).surfaces);
    }
    return described;
  });

  expect(surfaces).toEqual(["pdf", "docx", "pptx"].flatMap((kind) => [
    [{
      id: `review:viewer:${kind}:scroll`,
      label: `report.${kind} preview`,
      axes: ["vertical", "horizontal"],
      scrollport: true,
    }],
    [],
  ]));
});

test("the file viewer scrolls a source file and a notice under the names it shows", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/settings/files");

  const surfaces = await page.evaluate(async () => {
    await import("/assets/components/file-viewer.js");
    const viewer = document.createElement("caffold-review-file-viewer");
    viewer.style.cssText = "display: block; height: 300px;";
    document.body.append(viewer);
    const described = async () => {
      await new Promise(requestAnimationFrame);
      return viewer.scrollSurfaceScope({ scopeId: "review:viewer" })
        .surfaces.map((surface) => ({
          id: surface.id,
          label: surface.label,
          axes: surface.axes ?? ["vertical"],
          scrollport: surface.scrollport.className,
        }));
    };
    viewer.setFile({ path: "src/PLAN.md", content: "# Plan\nNext" });
    const source = await described();
    viewer.setNotice("This file is large.", { title: "big.bin" });
    const notice = await described();
    return { source, notice };
  });

  expect(surfaces).toEqual({
    source: [{
      id: "review:viewer:source:scroll",
      label: "PLAN.md source",
      axes: ["vertical", "horizontal"],
      scrollport: "code-lines",
    }],
    notice: [{
      id: "review:viewer:notice:scroll",
      label: "big.bin notice",
      axes: ["vertical"],
      scrollport: "viewer-notice-content",
    }],
  });
});

test("offers Wrap for source and a diff beside the choice of representation, and every file viewer follows it", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/settings/files");

  const result = await page.evaluate(async () => {
    await import("/assets/components/file-viewer.js");
    const drawn = () => new Promise(requestAnimationFrame);
    const [first, second] = [0, 1].map(() => {
      const viewer = document.createElement("caffold-review-file-viewer");
      viewer.style.cssText = "display: block; width: 520px; height: 300px;";
      document.body.append(viewer);
      return viewer;
    });
    const long = `    const line = "${"wrap ".repeat(60)}";`;

    const actions = (viewer) =>
      [...(viewer.shadowRoot.querySelector(".viewer-actions")?.children ?? [])]
        .map((element) => element.classList[0] ?? element.localName);

    const wrapButton = (viewer) => viewer.shadowRoot.querySelector(".viewer-wrap-button");

    const leaf = (viewer) =>
      viewer.shadowRoot.querySelector("caffold-code-viewer, caffold-diff-viewer");

    const overflows = (viewer) => {
      const scroller = leaf(viewer).shadowRoot.querySelector(".code-lines, .diff-lines");
      return scroller.scrollWidth > scroller.clientWidth;
    };

    // Where each row of the wide line starts, beside where its code column's
    // text starts.
    const rowStarts = (viewer, selector) => {
      const code = leaf(viewer).shadowRoot.querySelector(selector);
      const range = document.createRange();
      range.selectNodeContents(code);
      const starts = new Map();
      for (const rect of range.getClientRects()) {
        const top = Math.round(rect.top);
        starts.set(top, Math.min(starts.get(top) ?? Infinity, rect.left));
      }
      return {
        rows: starts.size,
        offsets: [...starts.values()].map((left) =>
          Math.round(
            left - code.getBoundingClientRect().left -
              Number.parseFloat(getComputedStyle(code).paddingLeft),
          ),
        ),
      };
    };

    const button = (viewer) => ({
      pressed: wrapButton(viewer).getAttribute("aria-pressed"),
      label: wrapButton(viewer).getAttribute("aria-label"),
    });

    // Pressed, Wrap draws as the Task code block's Wrap does.
    const surface = (viewer) => {
      const look = getComputedStyle(wrapButton(viewer), "::before");
      return [look.backgroundColor, look.borderTopColor];
    };

    const tokens = (viewer) => {
      const probe = document.createElement("span");
      probe.style.backgroundColor = "var(--selection-bg)";
      probe.style.borderTopColor = "var(--border-strong)";
      viewer.shadowRoot.append(probe);
      const look = getComputedStyle(probe);
      const colors = [look.backgroundColor, look.borderTopColor];
      probe.remove();
      return colors;
    };

    const file = { path: "src/a.js", content: `short\n${long}` };
    first.setFile(file);
    second.setFile(file);
    await drawn();
    const source = {
      actions: actions(first),
      button: button(first),
      overflows: overflows(first),
      pressedLook: surface(first)[0] === tokens(first)[0],
    };

    wrapButton(first).click();
    await drawn();
    const wrapped = {
      button: button(first),
      pressedLook: surface(first).join() === tokens(first).join(),
      overflows: overflows(first),
      starts: rowStarts(first, '.code-row[data-line-number="2"] .line-code'),
      followed: leaf(second).hasAttribute("wrap"),
      stored: window.localStorage.getItem("caffold:file-viewer-wrap"),
    };

    first.setChangeChoices({
      choices: [
        { value: "diff", label: "Diff", icon: "FileDiff" },
        { value: "visual", label: "Visual", icon: "Images" },
      ],
      selected: "diff",
    });
    first.setDiff({ path: "src/a.js", diff: `@@ -1,1 +1,2 @@\n short\n+${long}` });
    await drawn();
    const diffRow = leaf(first).shadowRoot.querySelector(".diff-row-added");
    const diff = {
      actions: actions(first),
      wraps: leaf(first).hasAttribute("wrap"),
      overflows: overflows(first),
      starts: rowStarts(first, ".diff-row-added .diff-code"),
      rowHeight: diffRow.getBoundingClientRect().height,
      gutterHeight: diffRow.querySelector(".diff-gutter").getBoundingClientRect().height,
    };

    first.setChangeChoices({ choices: [], selected: "" });
    first.setMarkdown({ path: "README.md", content: "# Read me" });
    await drawn();
    const markdown = actions(first);
    first.setNotice("This file is large.", { title: "big.bin" });
    await drawn();
    const notice = actions(first);

    wrapButton(second).click();
    await drawn();
    const unwrapped = {
      button: button(second),
      stored: window.localStorage.getItem("caffold:file-viewer-wrap"),
    };
    return { source, wrapped, diff, markdown, notice, unwrapped };
  });

  expect(result).toEqual({
    source: {
      actions: ["viewer-wrap-button", "viewer-minimap-button", "caffold-file-details"],
      button: { pressed: "false", label: "Wrap code lines" },
      overflows: true,
      pressedLook: false,
    },
    wrapped: {
      button: { pressed: "true", label: "Stop wrapping code lines" },
      pressedLook: true,
      overflows: false,
      starts: { rows: expect.any(Number), offsets: expect.any(Array) },
      followed: true,
      stored: "true",
    },
    diff: {
      actions: ["viewer-change-control", "viewer-wrap-button", "caffold-file-details"],
      wraps: true,
      overflows: false,
      starts: { rows: expect.any(Number), offsets: expect.any(Array) },
      rowHeight: expect.any(Number),
      gutterHeight: result.diff.rowHeight,
    },
    markdown: ["caffold-file-details"],
    notice: [],
    unwrapped: {
      button: { pressed: "false", label: "Wrap code lines" },
      stored: "false",
    },
  });
  // A wrapped line goes on from the start of its code column.
  for (const { rows, offsets } of [result.wrapped.starts, result.diff.starts]) {
    expect(rows).toBeGreaterThan(1);
    expect(new Set(offsets)).toEqual(new Set([0]));
  }
});

test("scrolls a narrow viewer's line numbers away with the code and gives a narrow diff one number for each line", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/settings/files");

  const result = await page.evaluate(async () => {
    await import("/assets/components/file-viewer.js");
    const drawn = () => new Promise(requestAnimationFrame);
    const viewer = document.createElement("caffold-review-file-viewer");
    document.body.append(viewer);
    const long = `const line = "${"wide ".repeat(60)}";`;

    const root = () =>
      viewer.shadowRoot.querySelector("caffold-code-viewer, caffold-diff-viewer").shadowRoot;

    // With the lines 200px sideways, how far a row's numbers and the column
    // behind them sit from the viewer's left edge.
    const read = async (width, numbers, backdrop) => {
      viewer.style.cssText = `display: block; width: ${width}px; height: 300px;`;
      await drawn();
      const scroller = root().querySelector(".code-lines, .diff-lines");
      scroller.scrollLeft = 200;
      const left = scroller.getBoundingClientRect().left;
      const offset = (selector) =>
        Math.round(root().querySelector(selector).getBoundingClientRect().left - left);
      const place = {
        width: scroller.clientWidth,
        numbers: offset(numbers),
        backdrop: offset(backdrop),
      };
      scroller.scrollLeft = 0;
      return place;
    };

    // The numbers each kind of diff row shows, and how wide a row's numbers
    // and sign are together.
    const diffNumbers = () => {
      const shown = (type) =>
        [...root().querySelectorAll(`.diff-row-${type} :is(.diff-old-line, .diff-new-line)`)]
          .filter((number) => getComputedStyle(number).display !== "none")
          .map((number) => number.textContent);
      return {
        removed: shown("removed"),
        added: shown("added"),
        context: shown("context"),
        width: root().querySelector(".diff-row-context .diff-gutter").getBoundingClientRect().width,
      };
    };

    viewer.setFile({ path: "src/a.js", content: `short\n${long}` });
    const source = {
      narrow: await read(520, ".line-number", ".code-gutter-backdrop"),
      wide: await read(521, ".line-number", ".code-gutter-backdrop"),
    };

    viewer.setDiff({
      path: "src/a.js",
      diff: `@@ -10,2 +20,2 @@\n-removed\n+${long}\n context`,
    });
    const narrow = await read(520, ".diff-row-context .diff-gutter", ".diff-gutter-backdrop");
    const narrowNumbers = diffNumbers();
    const wide = await read(521, ".diff-row-context .diff-gutter", ".diff-gutter-backdrop");
    const wideNumbers = diffNumbers();

    viewer.style.width = "520px";
    viewer.shadowRoot.querySelector(".viewer-wrap-button").click();
    await drawn();
    const wrapped = diffNumbers();
    return {
      source,
      diff: { narrow, narrowNumbers, wide, wideNumbers, wrapped },
    };
  });

  expect(result).toEqual({
    source: {
      narrow: { width: 520, numbers: -200, backdrop: -200 },
      wide: { width: 521, numbers: 0, backdrop: 0 },
    },
    diff: {
      narrow: { width: 520, numbers: -200, backdrop: -200 },
      narrowNumbers: {
        removed: ["10"],
        added: ["20"],
        context: ["21"],
        width: expect.any(Number),
      },
      wide: { width: 521, numbers: 0, backdrop: 0 },
      wideNumbers: {
        removed: ["10", ""],
        added: ["", "20"],
        context: ["11", "21"],
        width: expect.any(Number),
      },
      wrapped: {
        removed: ["10"],
        added: ["20"],
        context: ["21"],
        width: result.diff.narrowNumbers.width,
      },
    },
  });
  expect(result.diff.narrowNumbers.width).toBeLessThan(result.diff.wideNumbers.width);
});

test("runs the line numbers through the room a floating control leaves after the last line", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/settings/files");

  const result = await page.evaluate(async () => {
    await import("/assets/components/file-viewer.js");
    const drawn = () => new Promise(requestAnimationFrame);
    const viewer = document.createElement("caffold-review-file-viewer");
    viewer.style.cssText =
      "position: fixed; inset: 0 auto auto 0; z-index: 1000; width: 600px; height: 400px;" +
      " --file-viewer-scroll-end-clearance: 72px;";
    document.body.append(viewer);
    // At the end of what scrolls, where the column behind the numbers and the
    // room end against the viewer's bottom, how tall the room is, how far it
    // starts from the last line, and whether a touch on it lands in what
    // scrolls.
    const place = async () => {
      await drawn();
      const leaf = viewer.shadowRoot.querySelector("caffold-code-viewer, caffold-diff-viewer");
      const root = leaf.shadowRoot;
      const scroller = root.querySelector(".code-lines, .diff-lines");
      scroller.scrollTop = scroller.scrollHeight;
      await drawn();
      await drawn();

      const box = (selector) => root.querySelector(selector).getBoundingClientRect();

      // Whole pixels, with a hair below zero read as 0 rather than -0.
      const px = (value) => Math.round(value) || 0;

      const bottom = leaf.getBoundingClientRect().bottom;
      const room = box("slot[name=end-room]");
      const touched = root.elementFromPoint(
        room.left + room.width / 2,
        room.top + room.height / 2,
      );
      return {
        column: px(box(".code-gutter-backdrop, .diff-gutter-backdrop").bottom - bottom),
        room: px(room.height),
        roomEnd: px(room.bottom - bottom),
        afterLastLine: px(room.top - box(".code-row:last-child, .diff-row:last-child").bottom),
        touchScrolls: scroller.contains(touched),
      };
    };
    const lines = Array.from({ length: 120 }, (_, index) => `line ${index + 1}`);

    viewer.setFile({ path: "src/short.rs", content: "fn main() {}" });
    const shortSource = await place();
    viewer.setFile({ path: "src/long.rs", content: lines.join("\n") });
    const longSource = await place();
    viewer.setDiff({ path: "src/short.rs", diff: "@@ -1 +1 @@\n-old\n+new" });
    const shortDiff = await place();
    viewer.setDiff({ path: "src/long.rs", diff: `@@ -0,0 +1,120 @@\n+${lines.join("\n+")}` });
    const longDiff = await place();
    return { shortSource, longSource, shortDiff, longDiff };
  });

  // A short file's room sits at the viewer's bottom, below empty space; a long
  // one's starts right after the last line. Either way the column reaches the
  // bottom.
  const atBottom = { column: 0, room: 72, roomEnd: 0, touchScrolls: true };
  expect(result).toEqual({
    shortSource: { ...atBottom, afterLastLine: expect.any(Number) },
    longSource: { ...atBottom, afterLastLine: 0 },
    shortDiff: { ...atBottom, afterLastLine: expect.any(Number) },
    longDiff: { ...atBottom, afterLastLine: 0 },
  });
  expect(result.shortSource.afterLastLine).toBeGreaterThan(0);
  expect(result.shortDiff.afterLastLine).toBeGreaterThan(0);
});

test("keeps the room a floating control leaves under a file's adjacent files", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/settings/files");

  const result = await page.evaluate(async () => {
    await import("/assets/components/file-viewer.js");
    const drawn = () => new Promise(requestAnimationFrame);
    const viewer = document.createElement("caffold-review-file-viewer");
    viewer.style.cssText =
      "display: block; width: 600px; height: 400px; --file-viewer-scroll-end-clearance: 72px;";
    document.body.append(viewer);
    viewer.setAdjacentFiles({
      previous: { path: "src/a.rs", name: "a.rs", folder: "src" },
      next: { path: "src/c.rs", name: "c.rs", folder: "src" },
    });
    // Where the band of cards and the cards in it end against the viewer's
    // bottom, and how tall the room after the last line is against the band.
    const place = async () => {
      await drawn();
      await drawn();
      const leaf = viewer.shadowRoot.querySelector("caffold-code-viewer, caffold-diff-viewer");
      const band = viewer.shadowRoot.querySelector("nav.viewer-adjacent-files").getBoundingClientRect();
      const card = viewer.shadowRoot.querySelector("nav .viewer-adjacent-file").getBoundingClientRect();
      const room = leaf.shadowRoot.querySelector("slot[name=end-room]").getBoundingClientRect();
      const bottom = leaf.getBoundingClientRect().bottom;
      const px = (value) => Math.round(value) || 0;
      return {
        band: px(band.bottom - bottom),
        cardAboveRoom: bottom - card.bottom > 72,
        roomHoldsBand: px(room.height - band.height),
      };
    };

    viewer.setFile({ path: "src/b.rs", content: "fn main() {}" });
    const source = await place();
    viewer.setDiff({ path: "src/b.rs", diff: "@@ -1 +1 @@\n-old\n+new" });
    const diff = await place();
    return { source, diff };
  });

  const placed = { band: 0, cardAboveRoom: true, roomHoldsBand: 0 };
  expect(result).toEqual({ source: placed, diff: placed });
});

test("raises a long Source file's adjacent files with its end and keeps them still sideways", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/settings/files");

  const result = await page.evaluate(async () => {
    await import("/assets/components/file-viewer.js");
    const drawn = () => new Promise(requestAnimationFrame);
    const viewer = document.createElement("caffold-review-file-viewer");
    viewer.style.cssText = "display: block; width: 600px; height: 400px;";
    document.body.append(viewer);
    viewer.setAdjacentFiles({
      previous: { path: "src/a.rs", name: "a.rs", folder: "src" },
      next: { path: "src/c.rs", name: "c.rs", folder: "src" },
    });
    const lines = Array.from({ length: 120 }, (_, index) => `line ${index + 1}`);
    lines[0] = `const line = "${"wide ".repeat(60)}";`;
    viewer.setFile({ path: "src/b.rs", content: lines.join("\n") });
    await drawn();
    const code = viewer.shadowRoot.querySelector("caffold-code-viewer");
    const root = code.shadowRoot;
    const scroller = root.querySelector(".code-lines");
    // How far the cards sit from the room their hidden copy holds after the
    // last line, from the last line, and from the viewer's edges.
    const place = async () => {
      await drawn();
      await drawn();
      const box = (element) => element.getBoundingClientRect();
      const band = box(root.querySelector("slot[name=end]"));
      const room = box(root.querySelector("slot[name=end-room]"));
      const table = box(root.querySelector(".code-table"));
      const view = box(code);
      return {
        belowViewer: band.top >= view.bottom - 1,
        withRoom: Math.round(band.top - room.top),
        roomAfterLastLine: Math.round(room.top - table.bottom),
        atViewerBottom: Math.round(band.bottom - view.bottom),
        atViewerLeft: Math.round(band.left - view.left),
        viewerWide: Math.round(band.width - view.width),
      };
    };

    const top = await place();
    const end = scroller.scrollHeight - scroller.clientHeight;
    scroller.scrollTop = end - Math.round(root.querySelector("slot[name=end-room]").offsetHeight / 2);
    const halfway = await place();
    scroller.scrollTop = end;
    scroller.scrollLeft = scroller.scrollWidth;
    const sideways = await place();
    return { top: top.belowViewer, halfway: halfway.withRoom, sideways, scrollLeft: scroller.scrollLeft };
  });

  expect(result.top).toBe(true);
  expect(Math.abs(result.halfway)).toBeLessThanOrEqual(1);
  expect(result.scrollLeft).toBeGreaterThan(0);
  expect(result.sideways).toEqual({
    belowViewer: false,
    withRoom: 0,
    roomAfterLastLine: 0,
    atViewerBottom: 0,
    atViewerLeft: 0,
    viewerWide: 0,
  });
});

test("keeps a long Source file's adjacent files with the scroll while a card has focus", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/settings/files");

  // Mount the viewer after the shell has applied its initial route.
  await page.waitForFunction(() =>
    document.querySelector("caffold-app-shell")?.foregroundRecoverySnapshot?.lastTrigger === "bootstrap",
  );
  await importPageModule(page, "/assets/components/file-viewer.js");
  await page.evaluate(() => {
    const viewer = document.createElement("caffold-review-file-viewer");
    viewer.style.cssText = "display: block; width: 600px; height: 400px;";
    document.body.append(viewer);
    viewer.setAdjacentFiles({
      previous: { path: "src/a.rs", name: "a.rs", folder: "src" },
      next: { path: "src/c.rs", name: "c.rs", folder: "src" },
    });
    const lines = Array.from({ length: 120 }, (_, index) => `line ${index + 1}`);
    viewer.setFile({ path: "src/b.rs", content: lines.join("\n") });
  });
  const viewer = page.locator("caffold-review-file-viewer");
  const code = viewer.locator("caffold-code-viewer");
  const previous = viewer
    .getByRole("navigation", { name: "Changed files" })
    .locator(".viewer-adjacent-previous");

  const scrollTo = (end) => code.locator(".code-lines").evaluate((element, end) => {
    element.scrollTop = end ? element.scrollHeight : 0;
  }, end);

  const cardsBelowViewer = () => code.evaluate((element) => {
    const band = element.shadowRoot.querySelector("slot[name=end]").getBoundingClientRect();
    return band.top >= element.getBoundingClientRect().bottom - 1;
  });

  await scrollTo(true);
  await expect.poll(cardsBelowViewer).toBe(false);
  // The click leaves Chromium's focus on the card.
  await previous.click();
  await expect(previous).toBeFocused();
  await scrollTo(false);
  await expect.poll(cardsBelowViewer).toBe(true);
});

test("stops Source and Diff at their sideways ends instead of bouncing, and keeps their bounce up and down", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/settings/files");

  // A touch screen's bounce cannot be driven here; this reads the rule that
  // decides it on each scroll area.
  const overscroll = await page.evaluate(async () => {
    await import("/assets/components/file-viewer.js");
    const viewer = document.createElement("caffold-review-file-viewer");
    viewer.style.cssText = "display: block; width: 520px; height: 300px;";
    document.body.append(viewer);
    const drawn = () => new Promise(requestAnimationFrame);

    const scrollArea = () => {
      const leaf = viewer.shadowRoot.querySelector("caffold-code-viewer, caffold-diff-viewer");
      const style = getComputedStyle(leaf.shadowRoot.querySelector(".code-lines, .diff-lines"));
      return [style.overscrollBehaviorX, style.overscrollBehaviorY];
    };

    viewer.setFile({ path: "src/a.js", content: "const a = 1;\n" });
    await drawn();
    const source = scrollArea();
    viewer.setChangeChoices({
      choices: [
        { value: "diff", label: "Diff", icon: "FileDiff" },
        { value: "visual", label: "Visual", icon: "Images" },
      ],
      selected: "diff",
    });
    viewer.setDiff({ path: "src/a.js", diff: "@@ -1,1 +1,1 @@\n-const a = 1;\n+const a = 2;" });
    await drawn();
    const diff = scrollArea();
    viewer.remove();
    return { source, diff };
  });
  expect(overscroll).toEqual({ source: ["none", "contain"], diff: ["none", "contain"] });
});

test("spaces the file header's choice and buttons as the Detail header spaces its own", { tag: ["@desktop", "@phone"] }, async ({
  page,
}) => {
  await page.goto("/settings/files");

  const looks = await page.evaluate(async () => {
    await import("/assets/components/file-viewer.js");
    const viewer = document.createElement("caffold-review-file-viewer");
    viewer.style.cssText = "display: block; width: 360px; height: 200px;";
    document.body.append(viewer);
    viewer.setChangeChoices({
      choices: [
        { value: "diff", label: "Diff", icon: "FileDiff" },
        { value: "visual", label: "Visual", icon: "Images" },
      ],
      selected: "diff",
    });
    viewer.setDiff({ diff: "" }, {
      presentation: {
        title: "logo.svg",
        details: {
          name: "logo.svg",
          kind: "Modified",
          folder: "assets",
          paths: [{ name: "path", label: "Path", path: "assets/logo.svg" }],
          facts: [],
          downloadPath: "",
        },
      },
    });
    const root = viewer.shadowRoot;

    // Where a control's drawn surface starts and ends, inside its hit area.
    const surface = (element, pseudo) => {
      const rect = element.getBoundingClientRect();
      const inset = pseudo ? Number.parseFloat(getComputedStyle(element, pseudo).left) : 0;
      return { left: rect.left + inset, right: rect.right - inset };
    };

    // The Task workspace decides when the choices show icons alone, so this
    // bare viewer takes that look as the workspace hands it down.
    const look = async (width, { iconsAlone }) => {
      viewer.style.width = width;
      for (const [name, value] of [
        ["--segmented-control-label-display", "none"],
        ["--segmented-control-label-padding-inline", "var(--interface-space-1)"],
        ["--segmented-control-icon-size", "var(--interface-icon-size)"],
      ]) {
        if (iconsAlone) viewer.style.setProperty(name, value);
        else viewer.style.removeProperty(name);
      }
      await new Promise(requestAnimationFrame);
      const control = root.querySelector(".viewer-change-control");
      const change = surface(control);
      const wrap = surface(root.querySelector(".viewer-wrap-button"), "::before");
      const info = surface(
        root.querySelector("caffold-file-details").shadowRoot.querySelector(".file-details-button"),
        "::before",
      );
      return {
        labels: [...control.shadowRoot.querySelectorAll(".segmented-choice-label")].map(
          (label) => getComputedStyle(label).display !== "none",
        ),
        fits: control.scrollWidth <= control.clientWidth,
        changeToWrap: wrap.left - change.right,
        wrapToInfo: info.left - wrap.right,
      };
    };

    // The Detail header's gap between two buttons' surfaces.
    const probe = document.createElement("div");
    probe.style.width = `calc(
      max(0rem, calc(var(--interface-toolbar-gap) - 2 * var(--interface-compact-hit-outset))) +
      2 * var(--interface-compact-hit-outset)
    )`;
    document.body.append(probe);
    const header = probe.getBoundingClientRect().width;
    probe.remove();
    return {
      header,
      narrow: await look("360px", { iconsAlone: true }),
      wide: await look("720px", { iconsAlone: false }),
    };
  });

  expect(looks.header).toBeGreaterThan(0);
  expect(looks.narrow.labels).toEqual([false, false]);
  expect(looks.wide.labels).toEqual([true, true]);
  for (const { fits, changeToWrap, wrapToInfo } of [looks.narrow, looks.wide]) {
    expect(fits).toBe(true);
    expect(Math.abs(changeToWrap - looks.header)).toBeLessThanOrEqual(1);
    expect(Math.abs(wrapToInfo - looks.header)).toBeLessThanOrEqual(1);
  }
});

// The percents Zoom's − and + and its slider's arrow keys move between.
const ZOOM_STEPS = [10, 25, 33, 50, 67, 75, 90, 100, 125, 150, 200, 300, 400];

function stepAbove(percent) {
  return ZOOM_STEPS.find((step) => step > percent + 0.5);
}

// A picture taller than any viewer, 1200 by 2400 pixels, under a name unique
// to the running test.
async function writeTallPicture(testInfo) {
  const name = `zoom-picture-${testInfo.testId}-${testInfo.repeatEachIndex}.svg`;
  const path = repositoryPath("frontend/tests/e2e/fixtures/home/src", name);
  await writeFile(
    path,
    '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="2400" viewBox="0 0 1200 2400">' +
      '<rect width="1200" height="2400" fill="#36c"/><rect width="1200" height="800" fill="#e33"/></svg>',
  );
  return { name, path };
}

async function openPicturePreview(page, name) {
  const { taskScenario, tasksPage, taskReview } = await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await page.goto(`/tasks/${taskScenario.taskId}/review?nav=files&view=preview&file=${name}`);
  const viewer = taskReview.locator("caffold-review-file-viewer");
  await expectFetchedPicture(viewer.locator("img.image-preview"));
  return { taskScenario, taskReview, viewer };
}

// The room the image stage gives the picture, the picture's drawn size, and
// where the stage is scrolled to.
function pictureLayout(viewer) {
  return viewer.locator(".image-stage").evaluate((stage) => {
    const picture = stage.querySelector("img");
    const style = getComputedStyle(stage);
    const box = picture.getBoundingClientRect();
    const stageBox = stage.getBoundingClientRect();
    return {
      room: {
        width: stage.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight),
        height: stage.clientHeight - Number.parseFloat(style.paddingTop) - Number.parseFloat(style.paddingBottom),
      },
      width: box.width,
      height: box.height,
      leftInset: box.left - stageBox.left - Number.parseFloat(style.paddingLeft),
      overflowsDown: stage.scrollHeight > stage.clientHeight + 1,
      overflowsAcross: stage.scrollWidth > stage.clientWidth + 1,
      middle: {
        across: (stage.scrollLeft + stage.clientWidth / 2) / stage.scrollWidth,
        down: (stage.scrollTop + stage.clientHeight / 2) / stage.scrollHeight,
      },
    };
  });
}

test("Zoom fits a picture to the width or the whole page, or draws it at a percent of its own size", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  const { name, path } = await writeTallPicture(testInfo);
  try {
    const { viewer } = await openPicturePreview(page, name);

    // It opens fitted to the width, never past its own size.
    const opened = await pictureLayout(viewer);
    expect(Math.abs(opened.width - Math.min(opened.room.width, 1200))).toBeLessThanOrEqual(1);
    expect(opened.overflowsDown).toBe(true);

    await viewer.getByRole("button", { name: "Zoom", exact: true }).click();
    const zoom = viewer.locator("caffold-zoom-control");
    await expect(zoom).toBeVisible();
    const percent = zoom.getByRole("textbox", { name: "Zoom percent" });
    const fit = (value) => zoom.locator(`caffold-segmented-control button[data-segmented-value="${value}"]`);
    await expect(fit("width")).toHaveAttribute("aria-pressed", "true");
    await expect(percent).toHaveValue(`${Math.round((opened.width / 1200) * 100)}%`);

    // Fit page shows the whole picture.
    await zoom.getByRole("button", { name: "Fit page" }).click();
    await expect(fit("page")).toHaveAttribute("aria-pressed", "true");
    await expect.poll(async () => (await pictureLayout(viewer)).overflowsDown).toBe(false);
    const whole = await pictureLayout(viewer);
    expect(whole.height).toBeLessThanOrEqual(whole.room.height + 1);
    expect(whole.width).toBeCloseTo(whole.height / 2, 0);
    const wholePercent = (whole.width / 1200) * 100;
    await expect(percent).toHaveValue(`${Math.round(wholePercent)}%`);

    // + goes to the next step, and leaves the fit.
    await zoom.getByRole("button", { name: "Zoom in" }).click();
    const stepped = stepAbove(wholePercent);
    await expect(percent).toHaveValue(`${stepped}%`);
    await expect(fit("width")).toHaveAttribute("aria-pressed", "false");
    await expect(fit("page")).toHaveAttribute("aria-pressed", "false");
    await expect.poll(async () => (await pictureLayout(viewer)).width).toBeCloseTo(12 * stepped, 0);

    // A typed percent draws the picture at that share of its own width, and a
    // picture wider than the stage starts at its left edge.
    await percent.fill("150");
    await percent.press("Enter");
    await expect.poll(async () => (await pictureLayout(viewer)).width).toBeCloseTo(1800, 0);
    await expect(percent).toHaveValue("150%");
    expect((await pictureLayout(viewer)).overflowsAcross).toBe(true);
    await viewer.locator(".image-stage").evaluate((stage) => {
      stage.scrollLeft = 0;
    });
    expect(Math.abs((await pictureLayout(viewer)).leftInset)).toBeLessThanOrEqual(1);

    // A change of zoom keeps the point in the middle of what shows in place.
    await viewer.locator(".image-stage").evaluate((stage) => {
      stage.scrollLeft = 400;
      stage.scrollTop = 1500;
    });
    const before = (await pictureLayout(viewer)).middle;
    await zoom.getByRole("button", { name: "Zoom in" }).click();
    await expect.poll(async () => (await pictureLayout(viewer)).width).toBeCloseTo(2400, 0);
    const after = (await pictureLayout(viewer)).middle;
    expect(Math.abs(after.across - before.across)).toBeLessThanOrEqual(0.01);
    expect(Math.abs(after.down - before.down)).toBeLessThanOrEqual(0.01);
  } finally {
    await rm(path, { force: true });
  }
});

test("Zoom's slider sets any size while dragged, and its arrow keys and − and + move by steps", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  const { name, path } = await writeTallPicture(testInfo);
  try {
    const { viewer } = await openPicturePreview(page, name);
    await viewer.getByRole("button", { name: "Zoom", exact: true }).click();
    const zoom = viewer.locator("caffold-zoom-control");
    const percent = zoom.getByRole("textbox", { name: "Zoom percent" });
    const slider = zoom.getByRole("slider", { name: "Zoom" });
    await percent.fill("200");
    await percent.press("Enter");
    await expect(percent).toHaveValue("200%");
    await expect(slider).toHaveAttribute("aria-valuetext", "200%");

    // 200% sits halfway along the slider's right half. Dragged back to
    // about 60% of its track, it stops between the steps.
    const box = await slider.boundingBox();
    const middle = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width * 0.75, middle);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.68, middle, { steps: 4 });
    await page.mouse.move(box.x + box.width * 0.6, middle, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => Number.parseInt(await percent.inputValue(), 10)).toBeLessThan(150);
    const dragged = Number.parseInt(await percent.inputValue(), 10);
    expect(dragged).toBeGreaterThan(125);
    expect(ZOOM_STEPS).not.toContain(dragged);
    await expect.poll(async () => Math.round((await pictureLayout(viewer)).width / 12)).toBe(dragged);

    // An arrow key moves one step from wherever the slider is.
    await slider.focus();
    await page.keyboard.press("ArrowRight");
    await expect(percent).toHaveValue("150%");
    await expect(slider).toHaveAttribute("aria-valuetext", "150%");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect(percent).toHaveValue("100%");
    await page.keyboard.press("End");
    await expect(percent).toHaveValue("400%");
    await expect(zoom.getByRole("button", { name: "Zoom in" })).toBeDisabled();
    await zoom.getByRole("button", { name: "Zoom out" }).click();
    await expect(percent).toHaveValue("300%");

    // Escape leaves a typed percent unentered, and Zoom with it.
    await percent.fill("50");
    await percent.press("Escape");
    await expect(zoom).toBeHidden();
    await viewer.getByRole("button", { name: "Zoom", exact: true }).click();
    await expect(percent).toHaveValue("300%");
    await expect.poll(async () => (await pictureLayout(viewer)).width).toBeCloseTo(3600, 0);
  } finally {
    await rm(path, { force: true });
  }
});

test("Zoom serves a picture's preview from the keyboard, and another file opens fitted to the width", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  const { name, path } = await writeTallPicture(testInfo);
  try {
    const { taskScenario, taskReview, viewer } = await openPicturePreview(page, name);
    const zoom = viewer.locator("caffold-zoom-control");
    const percent = zoom.getByRole("textbox", { name: "Zoom percent" });

    // The picture's own name holds "zoom" too.
    await activateActionHintIntoPopover(page, /^(?:\S+ — )?Zoom$/);
    await expect(zoom).toBeVisible();
    const fitted = Number.parseInt(await percent.inputValue(), 10);
    const hints = popoverActionHintDialog(page);
    const zoomIn = hints.getByLabel(/ — Zoom in$/);
    await expect(zoomIn).toBeVisible();
    await expect(hints.getByLabel(/ — Choose Fit page$/)).toBeVisible();
    const code = await zoomIn.getAttribute("data-action-hint-code");
    await page.keyboard.type(code.toLowerCase());
    await expect(percent).toHaveValue(`${stepAbove(fitted)}%`);
    await page.keyboard.press("Escape");
    await expect(zoom).toBeHidden();

    // Another picture, chosen in the file list, opens fitted to the width.
    const navigator = taskReview.locator("caffold-file-navigator");
    await navigator.locator('button[data-file-tree-path="src/review-image.svg"]').click();
    await expect(page).toHaveURL(
      `/tasks/${taskScenario.taskId}/review?nav=files&view=preview&file=review-image.svg`,
    );
    await expectFetchedPicture(viewer.locator("img.image-preview"));
    await viewer.getByRole("button", { name: "Zoom", exact: true }).click();
    await expect(
      zoom.locator('caffold-segmented-control button[data-segmented-value="width"]'),
    ).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");

    // Source and a Markdown preview have no Zoom.
    await taskReview.getByRole("button", { name: "Source", exact: true }).click();
    await expect(viewer.getByRole("button", { name: "Wrap code lines" })).toBeVisible();
    await expect(viewer.getByRole("button", { name: "Zoom", exact: true })).toHaveCount(0);
    await navigator.locator('button[data-file-tree-path="src/README.md"]').click();
    await taskReview.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(viewer.locator("caffold-markdown-preview")).toBeVisible();
    await expect(viewer.getByRole("button", { name: "Zoom", exact: true })).toHaveCount(0);
  } finally {
    await rm(path, { force: true });
  }
});

// Draws Markdown in a Markdown Preview of its own, outside any file, on a page
// that has loaded the component.
async function drawStandaloneMarkdownPreview(page, markdown) {
  await openCompletedTaskForReview(page);
  await page.waitForFunction(() => customElements.get("caffold-markdown-preview"));
  await page.evaluate((source) => {
    const preview = document.createElement("caffold-markdown-preview");
    preview.id = "standalone-markdown-preview";
    document.body.append(preview);
    preview.setMarkdown(source);
  }, markdown);
  const preview = page.locator("#standalone-markdown-preview");
  await expect(preview).toHaveAttribute("data-render-state", "markdown");
  return preview;
}

test("leaves a Markdown document's frontmatter out of its Preview", { tag: "@server-steady" }, async ({
  page,
}) => {
  const preview = await drawStandaloneMarkdownPreview(page, [
    "---",
    "title: Plan",
    "status: draft",
    "---",
    "",
    "# Plan body",
    "",
    "The text starts here.",
  ].join("\n"));

  await expect(preview.locator("h1")).toHaveText("Plan body");
  await expect(preview.locator("hr, h2")).toHaveCount(0);
  await expect(preview).toContainText("The text starts here.");
  await expect(preview).not.toContainText("title: Plan");
  await expect(preview).not.toContainText("status: draft");
});

test("keeps the raw HTML a Markdown Preview drops out of its text", { tag: "@server-steady" }, async ({
  page,
}) => {
  const preview = await drawStandaloneMarkdownPreview(page, [
    "<script>window.__markdownPreviewScriptRan = true;</script>",
    "",
    "<style>body { display: none; }</style>",
    "",
    '<iframe src="https://example.com/frame"></iframe>',
    "",
    "<details>",
    "<summary>펼치기</summary>",
    "",
    "안쪽 내용",
    "",
    "</details>",
    "",
    '<img src="docs/diagram.png" alt="Diagram">',
    "",
    "**중요.**다음 문장",
  ].join("\n"));

  await expect(preview.locator("script, style, iframe")).toHaveCount(0);
  for (const hidden of ["<script", "__markdownPreviewScriptRan", "<style", "display: none", "<iframe"]) {
    await expect(preview).not.toContainText(hidden);
  }
  expect(await page.evaluate(() => window.__markdownPreviewScriptRan)).toBeUndefined();
  await expect(preview).toContainText("펼치기");
  await expect(preview).toContainText("안쪽 내용");
  // A preview that names no folder reads each image as its description.
  await expect(preview).toContainText("[Image: Diagram]");
  await expect(preview.locator("strong")).toHaveText("중요.");
});
