import { expect, test } from "@playwright/test";
import {
  activateActionHint,
  workspaceTargets,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { elementHandles } from "../support/element-handles.js";
import { installTaskLoopFixture } from "../support/task-loop-fixture.js";
import {
  activeTaskProjection,
  canonicalTaskState,
  captureReviewScreenshot,
  createdTaskResponse,
  emitTaskDetailBootstrap,
  installEventSourceMock,
  mockAgentModels,
  pasteImage,
  stabilizeDynamicText,
  taskPresentation,
} from "../support/task-fixtures.js";

const LOADER_CIRCLE_ICON = 'svg path[d="M21 12a9 9 0 1 1-6.2-8.6"]';

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

test("starts an empty New Task prompt at the app edge and follows the draft's language", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  await installTaskLoopFixture(page);
  await page.route("**/api/server/settings", (route) => route.fulfill({
    json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ar" },
  }));
  await page.goto("/tasks/new");
  const form = page.locator("caffold-task-new .task-new-form");
  const prompt = form.locator('textarea[name="prompt"]');

  await expect(form).toHaveCSS("direction", "rtl");
  await expect(prompt).toHaveValue("");
  await expect(prompt).toHaveCSS("direction", "rtl");
  const emptyBox = await prompt.boundingBox();
  await prompt.focus();
  await captureReviewScreenshot(page, testInfo, "new-task-empty-rtl-prompt");

  await page.keyboard.insertText("Review src/main.rs");
  await expect(prompt).toHaveCSS("direction", "ltr");
  await expect(form).toHaveCSS("direction", "rtl");
  await expect(prompt).toBeFocused();

  const excerpt = "راجع الملف src/main.rs ثم اشرح التغييرات في هذا الملف.";
  await prompt.fill(Array(12).fill(excerpt).join(" "));
  await expect(prompt).toHaveCSS("direction", "rtl");
  await expect.poll(async () => (await prompt.boundingBox()).height).toBeGreaterThan(emptyBox.height);
  const wrappedBox = await prompt.boundingBox();
  expect(wrappedBox.x).toBeCloseTo(emptyBox.x, 1);
  expect(wrappedBox.width).toBeCloseTo(emptyBox.width, 1);

  await prompt.fill("코드를 봐 줘");
  await expect(prompt).toHaveCSS("direction", "ltr");
  await prompt.press("ControlOrMeta+a");
  await prompt.press("Backspace");
  await expect(prompt).toHaveValue("");
  await expect(prompt).toHaveCSS("direction", "rtl");
  await expect(prompt).toBeFocused();
});

test("opens home and New Task without focusing the prompt", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const scenario = await installTaskLoopFixture(page);
  await page.goto("/");

  const tasksPage = page.locator("caffold-tasks-page");
  await expect(tasksPage).toHaveAttribute("data-tasks-view", "home");
  await expect(tasksPage).toHaveAttribute("data-task-list-state", "empty");
  const homePrompt = page.locator(
    'caffold-tasks-page .task-new-form textarea[name="prompt"]',
  );
  await expect(homePrompt).toBeVisible();
  const worktreeGuide = tasksPage.locator(".task-new-worktree-guide");
  await expect(worktreeGuide).toBeVisible();
  await expect(
    worktreeGuide.getByRole("heading", {
      name: "Work in an isolated worktree",
    }),
  ).toBeVisible();
  await expect(worktreeGuide.locator("code")).toHaveText([
    "Move this task into its own worktree.",
    "Now review PR #123.",
  ]);
  await expect(worktreeGuide).toContainText(
    "By default, Caffold prepares a clean worktree and leaves staged, unstaged, and untracked changes in your current checkout.",
  );
  await expect(worktreeGuide).toContainText(
    "The same setup request also works in an existing task.",
  );
  await expect(worktreeGuide).toContainText(
    "Need the current changes too? Say “Move this task and my current changes into an isolated worktree.”",
  );
  await expect(worktreeGuide.locator("strong")).toHaveCount(0);
  expect(
    await worktreeGuide
      .locator("h2, .task-new-worktree-label")
      .evaluateAll((elements) =>
        elements.map((element) => getComputedStyle(element).fontWeight),
      ),
  ).toEqual(["400", "400", "400"]);
  const guideAlignment = await page.evaluate(([composerElement, textareaElement, guideElement]) => {
    const guideHeadingElement = guideElement.querySelector("h2");
    const composer = composerElement.getBoundingClientRect();
    const textarea = textareaElement.getBoundingClientRect();
    const guide = guideElement.getBoundingClientRect();
    const guideHeading = guideHeadingElement.getBoundingClientRect();
    const composerStyle = getComputedStyle(composerElement);
    const textareaStyle = getComputedStyle(textareaElement);
    return {
      composerLeft: composer.left,
      composerRight: composer.right,
      composerBorderLeft: Number.parseFloat(composerStyle.borderLeftWidth),
      composerBorderRight: Number.parseFloat(composerStyle.borderRightWidth),
      guideLeft: guide.left,
      guideRight: guide.right,
      guideContentLeft: guideHeading.left,
      guideContentRight: guideHeading.right,
      textareaContentLeft:
        textarea.left + Number.parseFloat(textareaStyle.paddingLeft),
      textareaContentRight:
        textarea.right - Number.parseFloat(textareaStyle.paddingRight),
    };
  }, await elementHandles(tasksPage, [
    ".task-new-form .task-composer-panel",
    '.task-new-form textarea[name="prompt"]',
    ".task-new-worktree-guide",
  ]));
  expect(guideAlignment.guideLeft).toBeCloseTo(guideAlignment.composerLeft, 1);
  expect(guideAlignment.guideRight).toBeCloseTo(guideAlignment.composerRight, 1);
  if (testInfo.project.name === "phone") {
    // A phone stands the guide's text on the workspace's edge line, where the
    // Composer's card stands.
    expect(guideAlignment.guideContentLeft).toBeCloseTo(guideAlignment.composerLeft, 1);
    expect(guideAlignment.guideContentRight).toBeCloseTo(guideAlignment.composerRight, 1);
  } else {
    expect(
      Math.abs(
        guideAlignment.guideContentLeft -
          guideAlignment.textareaContentLeft -
          guideAlignment.composerBorderLeft,
      ),
    ).toBeLessThanOrEqual(0.25);
    expect(
      Math.abs(
        guideAlignment.guideContentRight -
          guideAlignment.textareaContentRight +
          guideAlignment.composerBorderRight,
      ),
    ).toBeLessThanOrEqual(0.25);
  }
  await expect(homePrompt).not.toBeFocused();

  await expect(tasksPage.locator(".tasks-header")).toHaveCount(0);
  await expect(tasksPage.locator(".tasks-empty")).toHaveCount(0);
  await expect(
    page.locator('caffold-app-menu button[data-action="new-task"]'),
  ).toHaveCount(0);

  const newTaskScroll = tasksPage.locator(
    "caffold-task-new:not([hidden]) > .task-new-workspace",
  );
  await newTaskScroll.evaluate((element) => {
    element.style.height = "120px";
    element.style.maxHeight = "120px";
  });
  await expect.poll(() => newTaskScroll.evaluate(
    (element) => element.scrollHeight > element.clientHeight + 1,
  )).toBe(true);
  await page.keyboard.press("s");
  const scrollHud = page.locator(
    "caffold-app-shell > caffold-keyboard-navigation-presentation > caffold-scroll-mode-hud .scroll-mode-status",
  );
  await expect(scrollHud).toContainText("Scroll: New Task");
  await page.keyboard.press("j");
  await expect.poll(() => newTaskScroll.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await expect(scrollHud).toBeHidden();
  await newTaskScroll.evaluate((element) => {
    element.style.removeProperty("height");
    element.style.removeProperty("max-height");
  });

  await page.goto(`/tasks/new?cwd=${encodeURIComponent(scenario.contextPath)}`);
  await expect(tasksPage).toHaveAttribute("data-tasks-view", "new");

  const prompt = page.locator(
    'caffold-tasks-page .task-new-form textarea[name="prompt"]',
  );
  await expect(prompt).toBeVisible();
  await expect(prompt).not.toBeFocused();
  await prompt.click();
  await expect(prompt).toBeFocused();
});

test("Back leaves an explicit New Task for the empty Tasks home, then leaves Caffold", { tag: "@phone" }, async ({ page }) => {
  await installTaskLoopFixture(page);
  await page.goto("data:text/html,<title>Before Caffold</title>");
  await page.goto("/tasks/new");
  const tasks = page.locator("caffold-tasks-page");
  await expect(tasks).toHaveAttribute("data-tasks-view", "new");
  await page.goBack();
  await expect(page).toHaveURL("/");
  await expect(tasks).toHaveAttribute("data-tasks-view", "home");
  await expect(tasks).toHaveAttribute("data-task-list-state", "empty");
  await expect(tasks.locator('.task-new-form textarea[name="prompt"]')).toBeVisible();
  await page.goBack();
  await expect(page).toHaveTitle("Before Caffold");
});

test("puts the compact Back to Tasks in the New Task header", { tag: "@phone" }, async ({ page }, testInfo) => {
  await installTaskLoopFixture(page);
  const tasksPage = page.locator("caffold-tasks-page");
  const back = page.locator("caffold-task-workspace .task-workspace-back");
  const newTaskLayout = async () => page.evaluate(([paneElement, headerElement, titleElement, scrollerElement]) => {
    // The workspace draws in its own root inside the App Shell's.
    const workspace = document
      .querySelector("caffold-app-shell")
      .shadowRoot.querySelector("caffold-task-workspace");
    const probe = document.createElement("div");
    probe.style.position = "absolute";
    probe.style.height = "var(--task-workspace-header-size)";
    workspace.shadowRoot.append(probe);
    const headerSize = probe.getBoundingClientRect().height;
    probe.remove();
    const pane = paneElement.getBoundingClientRect();
    const header = headerElement.getBoundingClientRect();
    const title = titleElement.getBoundingClientRect();
    const scroller = scrollerElement.getBoundingClientRect();
    const control = (selector) => {
      const element = workspace.shadowRoot.querySelector(selector);
      return element.getClientRects().length ? element.getBoundingClientRect() : null;
    };
    const back = control(".task-workspace-back");
    const switcher = control(".task-workspace-switcher");
    return {
      headerSize,
      headerTop: header.top - pane.top,
      headerHeight: header.height,
      scrollerGap: scroller.top - header.bottom,
      titleLeft: title.left,
      titleRight: title.right,
      titleMiddle: title.top + title.height / 2,
      backRight: back?.right,
      switcherLeft: switcher?.left,
      controlMiddles: [back, switcher]
        .filter(Boolean)
        .map(({ top, height }) => top + height / 2),
    };
  }, await elementHandles(page, [
    "caffold-tasks-page .tasks-detail-pane",
    "caffold-task-new > .task-new-header",
    "caffold-task-new > .task-new-header > h2",
    "caffold-task-new > .task-new-workspace",
  ]));
  const expectHeaderOnTop = (layout) => {
    expect(Math.abs(layout.headerTop)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(layout.headerHeight - layout.headerSize)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(layout.scrollerGap)).toBeLessThanOrEqual(0.5);
  };

  await page.goto("/");
  await expect(tasksPage).toHaveAttribute("data-tasks-view", "home");
  await expect(tasksPage).toHaveAttribute("data-task-list-state", "empty");
  await expect(tasksPage.locator(".task-new-form")).toBeVisible();
  await expect(back).toBeHidden();
  expectHeaderOnTop(await newTaskLayout());

  await page.goto("/tasks/new");
  await expect(tasksPage).toHaveAttribute("data-tasks-view", "new");
  await expect(back).toBeVisible();
  await expect(back).toHaveAttribute("aria-label", "Back to tasks");
  await expect.poll(() => workspaceTargets(page, "workspace:"))
    .toContainEqual(["parent:tasks", "Back to tasks"]);
  const layout = await newTaskLayout();
  expectHeaderOnTop(layout);
  expect(layout.controlMiddles).toHaveLength(2);
  // Back before the title, Switch task after it.
  expect(layout.titleLeft).toBeGreaterThanOrEqual(layout.backRight);
  expect(layout.titleRight).toBeLessThanOrEqual(layout.switcherLeft);
  for (const middle of layout.controlMiddles) {
    expect(Math.abs(middle - layout.titleMiddle)).toBeLessThanOrEqual(2);
  }
  await captureReviewScreenshot(page, testInfo, "tasks-new-task-compact-back");

  const historyLength = await page.evaluate(() => window.history.length);
  await back.click();
  await expect(page).toHaveURL("/");
  await expect(tasksPage).toHaveAttribute("data-tasks-view", "home");
  await expect(back).toBeHidden();
  expectHeaderOnTop(await newTaskLayout());
  await expect
    .poll(() => page.evaluate(() => window.history.length))
    .toBe(historyLength);
});

test("titles New Task in a header shaped like the Section header", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const task = {
    id: "thread_new_task_header",
    threadId: "thread_new_task_header",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "New Task header Task",
    cwd: "frontend/tests/e2e/fixtures/home",
    cwdPath: "frontend/tests/e2e/fixtures/home",
    relativeCwd: "",
    worktree: null,
    createdMs: Date.now(),
    updatedMs: Date.now(),
    lastEventSummary: "New Task header summary",
  };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) })
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: [], nextCursor: null } })
  );
  const measure = async (selectors) => page.evaluate(([paneElement, header, title, directoryElement, listHeader]) => {
    // The workspace draws in its own root inside the App Shell's.
    const workspace = document
      .querySelector("caffold-app-shell")
      .shadowRoot.querySelector("caffold-task-workspace");
    const probe = document.createElement("div");
    probe.style.position = "absolute";
    probe.style.height = "var(--task-workspace-header-size)";
    workspace.shadowRoot.append(probe);
    const headerSize = probe.getBoundingClientRect().height;
    probe.remove();
    const pane = paneElement.getBoundingClientRect();
    const directory = directoryElement.getBoundingClientRect();
    return {
      headerSize,
      headerTop: header.getBoundingClientRect().top - pane.top,
      headerHeight: header.getBoundingClientRect().height,
      headerBorder: getComputedStyle(header).borderBottomWidth,
      listHeaderHeight: listHeader?.getClientRects().length
        ? listHeader.getBoundingClientRect().height
        : null,
      titleLeft: title.getBoundingClientRect().left - pane.left,
      titleFontSize: getComputedStyle(title).fontSize,
      titleClipped: title.scrollWidth > title.clientWidth,
      directoryGap: directory.top - header.getBoundingClientRect().bottom,
    };
  }, await elementHandles(page, [
    "caffold-tasks-page .tasks-detail-pane",
    ...selectors,
    ".task-workspace-master-pane .task-list-primary-header",
  ]));

  await page.goto("/tasks/new");
  const title = page.locator("caffold-task-new > .task-new-header > h2");
  await expect(title).toHaveText("New Task");
  await expect(page.getByRole("heading", { name: "New Task", exact: true })).toBeVisible();
  await expect(page.locator("caffold-task-new caffold-task-directory-field")).toBeVisible();
  const global = await measure([
    "caffold-task-new > .task-new-header",
    "caffold-task-new > .task-new-header > h2",
    "caffold-task-new caffold-task-directory-field",
  ]);
  await captureReviewScreenshot(page, testInfo, "tasks-new-task-header");

  await page.goto("/?section=fixture-section-1");
  await expect(page.locator("caffold-section-detail-summary h2")).toHaveText("home");
  await expect(page.locator("caffold-section-detail .task-create-fixed-directory")).toBeVisible();
  const section = await measure([
    "caffold-detail-layout .detail-layout-summary",
    "caffold-section-detail-summary h2",
    "caffold-section-detail .task-create-fixed-directory",
  ]);

  expect(Math.abs(global.headerTop)).toBeLessThanOrEqual(0.5);
  expect(global.titleClipped).toBe(false);
  expect(global.headerBorder).toBe(section.headerBorder);
  expect(global.titleFontSize).toBe(section.titleFontSize);
  expect(global.titleLeft).toBeCloseTo(section.titleLeft, 0);
  expect(global.directoryGap).toBeCloseTo(section.directoryGap, 0);
  if (testInfo.project.name === "phone") {
    expect(global.headerHeight).toBeCloseTo(global.headerSize, 0);
  } else {
    expect(global.headerHeight).toBeCloseTo(section.headerHeight, 0);
    expect(global.headerHeight).toBeCloseTo(global.listHeaderHeight, 0);
  }
});

test("makes room in the New Task header for the side pane toggle", { tag: ["@desktop", "@foldable"] }, async ({ page }, testInfo) => {
  await installTaskLoopFixture(page);
  await page.goto("/tasks/new");
  const toggle = page.locator("caffold-task-workspace .task-workspace-side-pane-toggle");
  const navigator = page.locator("caffold-task-workspace .task-workspace-master-pane");
  await expect(navigator).toBeVisible();
  await toggle.click();
  await expect(navigator).toBeHidden();
  await expect(toggle).toBeVisible();

  const layout = await page.evaluate((elements) => {
    const [pane, header, title, scroller, control] = elements.map((element) =>
      element.getBoundingClientRect()
    );
    return {
      headerTop: header.top - pane.top,
      scrollerGap: scroller.top - header.bottom,
      titleLeft: title.left,
      titleMiddle: title.top + title.height / 2,
      toggleRight: control.right,
      toggleMiddle: control.top + control.height / 2,
    };
  }, await elementHandles(page, [
    "caffold-tasks-page .tasks-detail-pane",
    "caffold-task-new > .task-new-header",
    "caffold-task-new > .task-new-header > h2",
    "caffold-task-new > .task-new-workspace",
    "caffold-task-workspace .task-workspace-side-pane-toggle",
  ]));
  expect(Math.abs(layout.headerTop)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(layout.scrollerGap)).toBeLessThanOrEqual(0.5);
  expect(layout.titleLeft).toBeGreaterThanOrEqual(layout.toggleRight);
  expect(Math.abs(layout.toggleMiddle - layout.titleMiddle)).toBeLessThanOrEqual(2);
  await captureReviewScreenshot(page, testInfo, "tasks-new-task-header-collapsed-list");
});

test("creates a task with responsive composer controls and canonical approval state", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const scenario = await installTaskLoopFixture(page);
  const { contextPath, threadId } = scenario;
  const touchInterface = testInfo.project.name !== "desktop";
  await page.goto(`/tasks/new?cwd=${encodeURIComponent(contextPath)}`);
  const taskWorkspace = page.locator("caffold-task-workspace");
  await expect(taskWorkspace).toBeVisible();
  await expect
    .poll(() =>
      taskWorkspace.evaluate((element) => element.parentElement?.tagName.toLowerCase()),
    )
    .toBe("main");
  const appMainBox = await page.locator("caffold-app-shell .app-main").boundingBox();
  const appShellBox = await page.locator("caffold-app-shell").boundingBox();
  const taskWorkspaceBox = await taskWorkspace.boundingBox();
  expect(Math.round(taskWorkspaceBox?.y ?? -1)).toBe(Math.round(appMainBox?.y ?? -2));
  expect(
    Math.round((taskWorkspaceBox?.y ?? -1) + (taskWorkspaceBox?.height ?? 0)),
  ).toBe(Math.round((appMainBox?.y ?? -2) + (appMainBox?.height ?? 0)));
  expect(
    Math.round((appMainBox?.y ?? -2) + (appMainBox?.height ?? 0)),
  ).toBe(Math.round((appShellBox?.y ?? -1) + (appShellBox?.height ?? 0)));
  await expect(
    taskWorkspace.getByRole("button", { name: "Back to tasks" }),
  ).toHaveCount(testInfo.project.name === "phone" ? 1 : 0);
  await expect(page.locator("caffold-tasks-page")).toHaveAttribute(
    "data-tasks-view",
    "new",
  );
  await expect(page.locator("caffold-tasks-page")).toHaveAttribute(
    "data-task-list-state",
    "empty",
  );
  await expect(page.locator("caffold-task-navigator")).toContainText(
    "No active Tasks",
  );
  const newTaskComposer = page.locator("caffold-tasks-page .task-new-form");
  await expect(newTaskComposer).toBeVisible();
  await expect(
    page.locator("caffold-task-new caffold-task-directory-field .task-directory-field-path"),
  ).toHaveText(contextPath);
  await expect(newTaskComposer.getByRole("button", { name: "Cancel" })).toHaveCount(0);

  await test.step("keeps shared task controls stable", async () => {
    const settingsNavigation = taskWorkspace.locator(
      '.task-workspace-navigation [data-workspace-mode="settings"]',
    );
    if (testInfo.project.name === "phone") {
      await expect(
        taskWorkspace.locator(".task-workspace-navigation"),
      ).toBeHidden();
      return;
    }
    await expect(settingsNavigation).toHaveAccessibleName("Settings");
    await expect(settingsNavigation.locator("svg")).toBeVisible();
    const rootFontSize = await page.evaluate(() =>
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
    );
    expect(await taskPresentation(settingsNavigation)).toEqual(
      expect.objectContaining({
        borderWidth: "0px",
        display: "grid",
        minHeight: touchInterface ? "40px" : "30px",
        padding: `${rootFontSize * 0.25}px 0px`,
      }),
    );
  });
  await expect(newTaskComposer.locator(".task-model-button")).toContainText("5.6 Sol");
  await expect(newTaskComposer.locator(".task-model-button")).toContainText("low");
  await newTaskComposer.locator(".task-model-button").click();
  const modelPopover = newTaskComposer.locator(".task-model-popover");
  await expect(modelPopover).toBeVisible();
  const modelPopoverMetrics = await newTaskComposer.evaluate((form) => {
    // Both measurements come from the model picker's own root.
    const picker = form.querySelector("caffold-turn-options").shadowRoot
      .querySelector("caffold-model-picker").shadowRoot;
    let paneElement = form;
    while (!paneElement.matches?.(".tasks-detail-pane")) {
      paneElement = paneElement.parentNode ?? paneElement.host;
    }
    const button = picker.querySelector(".task-model-button").getBoundingClientRect();
    const panel = form.querySelector(".task-composer-panel").getBoundingClientRect();
    const pane = paneElement.getBoundingClientRect();
    const popover = picker.querySelector(".task-model-popover").getBoundingClientRect();
    return {
      buttonBottom: button.bottom,
      buttonLeft: button.left,
      panelBottom: panel.bottom,
      panelLeft: panel.left,
      panelRight: panel.right,
      paneLeft: pane.left,
      paneRight: pane.right,
      backdropVisible: Boolean(
        picker.querySelector(".task-model-backdrop") &&
          window.getComputedStyle(picker.querySelector(".task-model-backdrop")).display !==
            "none",
      ),
      popoverBottom: popover.bottom,
      popoverLeft: popover.left,
      popoverRight: popover.right,
      popoverTop: popover.top,
      viewportHeight: window.innerHeight,
      viewportWidth: window.innerWidth,
    };
  });
  expect(modelPopoverMetrics.popoverTop).toBeGreaterThanOrEqual(9);
  await expect(modelPopover.locator("small")).toHaveCount(0);
  if (testInfo.project.name !== "phone") {
    expect(modelPopoverMetrics.popoverLeft).toBeGreaterThanOrEqual(9);
    expect(modelPopoverMetrics.popoverRight).toBeLessThanOrEqual(
      modelPopoverMetrics.viewportWidth - 9,
    );
    expect(modelPopoverMetrics.popoverBottom).toBeLessThanOrEqual(
      modelPopoverMetrics.viewportHeight - 9,
    );
    expect(modelPopoverMetrics.backdropVisible).toBe(false);
    expect(modelPopoverMetrics.popoverLeft).toBeGreaterThanOrEqual(
      modelPopoverMetrics.paneLeft,
    );
    expect(modelPopoverMetrics.popoverRight).toBeLessThanOrEqual(
      modelPopoverMetrics.paneRight,
    );
    if (testInfo.project.name === "desktop") {
      expect(
        Math.abs(modelPopoverMetrics.popoverLeft - modelPopoverMetrics.buttonLeft),
      ).toBeLessThanOrEqual(11);
    }
    expect(modelPopoverMetrics.popoverTop).toBeGreaterThanOrEqual(
      modelPopoverMetrics.buttonBottom + 6,
    );
    expect(
      modelPopoverMetrics.popoverTop - modelPopoverMetrics.buttonBottom,
    ).toBeLessThanOrEqual(14);
  } else {
    // A portrait phone opens the menu as a sheet along the bottom edge.
    expect(modelPopoverMetrics.backdropVisible).toBe(false);
    expect(modelPopoverMetrics.popoverLeft).toBe(0);
    expect(modelPopoverMetrics.popoverRight).toBe(modelPopoverMetrics.viewportWidth);
    expect(modelPopoverMetrics.popoverBottom).toBe(modelPopoverMetrics.viewportHeight);
    await page.mouse.click(2, 2);
    await expect(modelPopover).toBeHidden();
    await newTaskComposer.locator(".task-model-button").click();
    await expect(modelPopover).toBeVisible();
  }
  await captureReviewScreenshot(page, testInfo, "tasks-model-popover");
  await expect(modelPopover.locator('[data-effort="low"] strong')).toHaveText(
    "low",
  );
  await expect(modelPopover.locator('[data-effort="xhigh"] strong')).toHaveText(
    "xhigh",
  );
  await expect(modelPopover.locator('[data-effort="xhigh"]')).toBeVisible();
  await expect(modelPopover.locator('[data-effort="max"]')).toBeVisible();
  await expect(modelPopover.locator('[data-effort="ultra"]')).toBeVisible();
  await modelPopover.locator('[data-effort="xhigh"]').click();
  await expect(newTaskComposer.locator(".task-model-button")).toContainText("xhigh");
  const newPromptTextarea = newTaskComposer.locator('textarea[name="prompt"]');
  const initialTextareaMetrics = await newPromptTextarea.evaluate((textarea) => {
    const styles = getComputedStyle(textarea);
    const lineHeight = Number.parseFloat(styles.lineHeight);
    const padding =
      Number.parseFloat(styles.paddingTop) + Number.parseFloat(styles.paddingBottom);
    return {
      height: textarea.getBoundingClientRect().height,
      maxHeight: lineHeight * 10.5 + padding,
      rows: textarea.getAttribute("rows"),
    };
  });
  expect(initialTextareaMetrics.rows).toBe("1");

  await newPromptTextarea.fill(
    Array.from({ length: 12 }, (_, index) => `line ${index + 1}`).join("\n"),
  );
  const expandedTextareaMetrics = await newPromptTextarea.evaluate((textarea) => {
    const styles = getComputedStyle(textarea);
    const lineHeight = Number.parseFloat(styles.lineHeight);
    const padding =
      Number.parseFloat(styles.paddingTop) + Number.parseFloat(styles.paddingBottom);
    return {
      clientHeight: textarea.clientHeight,
      height: textarea.getBoundingClientRect().height,
      maxHeight: lineHeight * 10.5 + padding,
      overflowY: styles.overflowY,
      scrollHeight: textarea.scrollHeight,
    };
  });
  expect(expandedTextareaMetrics.height).toBeGreaterThan(
    initialTextareaMetrics.height + 20,
  );
  expect(expandedTextareaMetrics.height).toBeLessThanOrEqual(
    expandedTextareaMetrics.maxHeight + 2,
  );
  expect(expandedTextareaMetrics.scrollHeight).toBeGreaterThan(
    expandedTextareaMetrics.clientHeight,
  );
  expect(expandedTextareaMetrics.overflowY).toBe("auto");

  await newPromptTextarea.fill("Inspect the planner changes");
  await pasteImage(newPromptTextarea, "planner-layout.png");
  const newTaskAttachment = page.locator(
    'form[data-task-form="create"] .task-composer-attachment',
  );
  await expect(newTaskAttachment).toHaveCount(1);
  await expect(newTaskAttachment.locator("img")).toHaveAttribute(
    "src",
    /^data:image\/png;base64,/,
  );
  await newTaskAttachment.getByRole("button", { name: "Remove planner-layout.png" }).click();
  await expect(newTaskAttachment).toHaveCount(0);
  await pasteImage(newPromptTextarea, "planner-layout.png");
  await expect(newTaskAttachment).toHaveCount(1);
  const newTaskFormState = await page.locator('caffold-tasks-page form[data-task-form="create"]').evaluate((form) => {
    return {
      data: Object.fromEntries(new FormData(form).entries()),
      valid: form.checkValidity(),
    };
  });
  expect(newTaskFormState).toEqual({
    data: {
      effort: "xhigh",
      model: "gpt-5.6-sol",
      speed: "default",
      permissionMode: "approveForMe",
      prompt: "Inspect the planner changes",
    },
    valid: true,
  });
  await page.locator('caffold-tasks-page textarea[name="prompt"]').press("Enter");

  await expect.poll(() => scenario.createTaskRequests).toBe(1);
  await expect(page).toHaveURL(`/tasks/${threadId}`);
  const tasksPage = page.locator("caffold-tasks-page");
  await expect(tasksPage).toHaveCount(1);
  await expect(tasksPage).toHaveAttribute("data-tasks-view", "detail");
  await expect(tasksPage).toContainText("Inspect the planner changes");
  await expect(
    page.locator(
      `caffold-task-navigator .task-row[data-thread-id="${threadId}"]`,
    ),
  ).toContainText("Inspect the planner changes");
  await expect(
    tasksPage.locator('[data-task-info-field="thread"]'),
  ).toHaveText(threadId);
  await expect(
    tasksPage.locator('[data-task-info-field="location"] .task-detail-location-branch'),
  ).toHaveText("main");
  await expect(
    tasksPage.locator('[data-task-info-path="path"] .task-detail-path-value'),
  ).toHaveText(contextPath);
  await expect(tasksPage.locator(".task-conversation")).toBeVisible();
  await expect(tasksPage.locator("caffold-task-detail-summary .task-detail-heading > h2")).toHaveCSS(
    "font-size",
    touchInterface ? "13.8125px" : "13px",
  );
  await expect(tasksPage.locator('.task-message[data-message-role="user"]')).toContainText(
    "Inspect the planner changes",
  );
  const userAttachments = tasksPage.locator(".task-message-attachment");
  await expect(userAttachments).toHaveCount(2);
  await expect(userAttachments.nth(0).locator("img")).toHaveAttribute(
    "src",
    /^data:image\/png;base64,/,
  );
  await expect(userAttachments.nth(0).locator("figcaption")).toContainText(
    "planner-layout.png",
  );
  await expect(userAttachments.nth(1).locator("img")).toBeVisible();
  // A picture the server holds is fetched from its address and drawn from
  // the fetched copy.
  await expect(userAttachments.nth(1).locator("img")).toHaveAttribute(
    "data-attachment-source",
    /\/api\/task-image\?path=%2Ftmp%2Fplanner-layout\.png$/,
  );
  await expect(userAttachments.nth(1).locator("img")).toHaveAttribute("src", /^blob:/);
  await expect(userAttachments.nth(1).locator("figcaption")).toContainText(
    "server-reference.png",
  );
  await expect(tasksPage.locator('.task-message[data-message-role="user"]')).not.toContainText(
    "Files mentioned by the user",
  );
  await expect(tasksPage.locator('.task-message[data-message-role="user"]')).not.toContainText(
    "/tmp/planner-layout.png",
  );
  await expect(
    tasksPage.locator('.task-message[data-message-role="user"] .task-user-message-content'),
  ).toHaveCSS("font-size", "14px");
  await expect(tasksPage).toContainText("Command approval requested");
  await expect(tasksPage).toContainText("cargo test");
  await expect(tasksPage).toContainText("Run the test suite");
  await expect(tasksPage.locator(".task-conversation .task-approval-flow")).toHaveCount(1);
  await expect(tasksPage.locator(".task-turn-active-state")).toHaveText(
    "Waiting for approval",
  );
  await test.step("keeps detail, conversation, and composer presentation stable", async () => {
    const phone = testInfo.project.name === "phone";
    const rootFontSize = await page.evaluate(() =>
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
    const detailSummary = await taskPresentation(
      tasksPage.locator(".task-detail-summary"),
    );
    expect(detailSummary).toEqual(
      expect.objectContaining({
        alignItems: "center",
        borderWidth: "0px 0px 1px",
        display: "grid",
      }),
    );
    const summaryPadding = await tasksPage
      .locator(".task-detail-summary")
      .evaluate((element) => {
        const style = getComputedStyle(element);
        return [
          style.paddingTop,
          style.paddingRight,
          style.paddingBottom,
          style.paddingLeft,
        ].map((value) => Number.parseFloat(value));
      });
    const [blockPadding, inlinePadding, edgeInset] = (phone
      ? [0.4375, 0.5, 0.5]
      : [0.5, 0.875, 0.75]
    ).map((value) => value * rootFontSize);
    expect(summaryPadding).toHaveLength(4);
    expect(summaryPadding[0]).toBeCloseTo(blockPadding, 2);
    expect(summaryPadding[2]).toBeCloseTo(blockPadding, 2);
    // Task details' drawn square ends at the workspace's edge inset; its
    // touch target reaches past it.
    const detailsEnd = await tasksPage
      .locator(".task-detail-summary .task-detail-info-button")
      .evaluate((info, summary) => {
        const button = info.getBoundingClientRect();
        const drawnRight =
          button.right - Number.parseFloat(getComputedStyle(info, "::before").right);
        return summary.getBoundingClientRect().right - drawnRight;
      }, await tasksPage.locator(".task-detail-summary").elementHandle());
    expect(detailsEnd).toBeCloseTo(edgeInset, 2);
    if (testInfo.project.name !== "phone") {
      expect(summaryPadding[3]).toBeCloseTo(inlinePadding, 2);
    } else {
      expect(summaryPadding[3]).toBeGreaterThan(inlinePadding);
    }
    const statusPresentation = await taskPresentation(
      tasksPage.locator(
        '.task-detail-summary .task-status-chip[data-status="waiting_for_approval"]',
      ),
    );
    expect(statusPresentation).toEqual(
      expect.objectContaining({
        backgroundColor: "rgb(255, 248, 231)",
        borderRadius: "999px",
        borderWidth: "0px",
        color: "rgb(127, 86, 0)",
        display: "grid",
        height: Math.round(rootFontSize * 1.25),
        padding: "0px",
        width: Math.round(rootFontSize * 1.25),
      }),
    );
    const approvalButton = await taskPresentation(
      tasksPage.locator(
        '.task-approval-card button[data-task-action="approval"][data-decision="allow"]',
      ),
    );
    expect(approvalButton).toEqual(
      expect.objectContaining({
        alignItems: "center",
        backgroundColor: "rgb(255, 255, 255)",
        borderRadius: "5px",
        borderWidth: "1px",
        color: "rgb(74, 74, 74)",
        display: "grid",
        minHeight: `${rootFontSize * 1.875}px`,
      }),
    );
    expectCssSpacing(
      approvalButton.padding,
      [0, 0.625].map((value) => value * rootFontSize),
    );
    const userMessage = await taskPresentation(
      tasksPage.locator(
        '.task-message[data-message-role="user"] .task-user-message-content',
      ),
    );
    expect(userMessage).toEqual(
      expect.objectContaining({
        backgroundColor: "rgb(241, 241, 241)",
        borderRadius: "18px",
        fontSize: "14px",
        lineHeight: "20.58px",
        overflowWrap: "anywhere",
      }),
    );
    expectCssSpacing(
      userMessage.padding,
      [0.625, 0.875].map((value) => value * rootFontSize),
    );
    expect(
      await taskPresentation(
        tasksPage.locator(".task-follow-up-form .task-composer-panel"),
      ),
    ).toEqual(
      expect.objectContaining({
        backgroundColor: "rgb(255, 255, 255)",
        borderRadius: phone ? "0px" : "14px",
        borderWidth: phone ? "1px 0px 0px" : "1px",
        display: "grid",
        overflow: "visible",
      }),
    );
    if (phone) {
      const approvalLayout = await tasksPage
        .locator(".task-approval-actions")
        .evaluate((actions) => {
          const parent = actions.getBoundingClientRect();
          const columns = getComputedStyle(actions).gridTemplateColumns
            .split(" ")
            .filter(Boolean).length;
          const buttons = [...actions.querySelectorAll("button")].map((button) => {
            const box = button.getBoundingClientRect();
            return {
              left: box.left,
              right: box.right,
            };
          });
          return {
            columns,
            contained: buttons.every(
              ({ left, right }) => left >= parent.left - 0.5 && right <= parent.right + 0.5,
            ),
          };
        });
      expect(approvalLayout).toEqual({ columns: 1, contained: true });
    }
  });
  await stabilizeDynamicText(page);
  await captureReviewScreenshot(
    page,
    testInfo,
    "tasks-presentation-contract-active",
  );
  await expect
    .poll(() => tasksPage.evaluate((element) => element.selectedThreadId))
    .toBe(threadId);
  await expect
    .poll(() =>
      tasksPage
        .locator('.task-approval-card button[data-task-action="approval"][data-decision="allow"]')
        .evaluate((button) => ({
          action: button.dataset.taskAction,
          approvalId: button.dataset.approvalId,
          decision: button.dataset.decision,
        })),
    )
    .toEqual({ action: "approval", approvalId: "approval_1", decision: "allow" });

});

test("does not carry an older-history cursor into a newly created task", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page, { autoOpen: true });
  await mockAgentModels(page);
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    window.__caffoldFetchRequests = [];
    window.fetch = (input, init = {}) => {
      const request = input instanceof Request ? input : null;
      window.__caffoldFetchRequests.push({
        method: `${init.method ?? request?.method ?? "GET"}`.toUpperCase(),
        url: `${request?.url ?? input}`,
      });
      return fetch(input, init);
    };
  });

  const previousThreadId = "thread_history_cursor_owner";
  const createdThreadId = "thread_created_without_history";
  const previousCursor = "cursor-from-previous-task";
  const now = 1_767_320_000_000;
  const previousTask = {
    id: previousThreadId,
    threadId: previousThreadId,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Task with older history",
    preview: "Previous response 12",
    cwd: "src",
    relativeCwd: "",
    createdMs: now,
    updatedMs: now,
    recencyMs: now,
    lastEventSummary: "Previous response 12",
  };
  const previousEvents = Array.from({ length: 12 }, (_, index) => ({
    id: `previous-event-${index}`,
    threadId: previousThreadId,
    type: index % 2 === 0 ? "user_message" : "assistant_message",
    summary: index % 2 === 0 ? "User prompt" : "Assistant response",
    payload: {
      text: `${
        index % 2 === 0 ? "Previous prompt" : "Previous response"
      } ${index + 1}. ${"This makes the existing conversation scroll. ".repeat(20)}`,
    },
    position: { anchorMs: now + index, index: 0 },
  }));
  const previousDetail = {
    threadId: previousThreadId,
    syncState: "ready",
    revision: 1,
    eventRevision: 1,
    task: previousTask,
    events: previousEvents,
    eventsPage: { nextCursor: previousCursor },
    pendingApprovals: [],
    eventsRange: { from: null, to: null },
    historyLoading: false,
  };
  const createdTask = {
    id: createdThreadId,
    threadId: createdThreadId,
    ...canonicalTaskState("idle"),
    title: "Fresh task",
    preview: "",
    cwd: "src",
    relativeCwd: "",
    createdMs: now + 100,
    updatedMs: now + 100,
    recencyMs: now + 100,
    lastEventSummary: null,
  };
  const createdDetail = {
    threadId: createdThreadId,
    syncState: "ready",
    revision: 1,
    eventRevision: 1,
    task: createdTask,
    events: [],
    eventsPage: { nextCursor: null },
    pendingApprovals: [],
    eventsRange: null,
    historyLoading: true,
  };
  let taskCreated = false;
  let resolvePromptRequest;
  const promptRequested = new Promise((resolve) => {
    resolvePromptRequest = resolve;
  });

  await page.route("**/api/tasks**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const segments = url.pathname.split("/").filter(Boolean);
    const method = request.method();

    if (segments.length === 2 && method === "GET") {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(
          activeTaskProjection(
            taskCreated ? [createdTask, previousTask] : [previousTask],
          ),
        ),
      });
    }

    if (segments.length === 2 && method === "POST") {
      expect(request.postDataJSON()).toEqual(
        expect.objectContaining({ titleSource: "Start with clean history" }),
      );
      taskCreated = true;
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(createdTaskResponse(createdDetail, {
          section: { id: "fixture-section-src", name: "src", repository: false },
        })),
      });
    }

    if (
      segments.length === 3 &&
      segments[2] === previousThreadId &&
      method === "GET"
    ) {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(previousDetail),
      });
    }

    if (
      segments.length === 3 &&
      segments[2] === createdThreadId &&
      method === "GET"
    ) {
      return route.fulfill({
        status: url.searchParams.has("cursor") ? 502 : 200,
        contentType: "application/json",
        body: JSON.stringify(
          url.searchParams.has("cursor")
            ? {
                error: {
                  code: "agent_error",
                  message: "The cursor belongs to another Task.",
                },
              }
            : createdDetail,
        ),
      });
    }

    if (
      segments.length === 4 &&
      segments[2] === createdThreadId &&
      segments[3] === "prompts" &&
      method === "POST"
    ) {
      resolvePromptRequest();
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          threadId: createdThreadId,
          turnId: "turn-created-without-history",
          userMessageId: "message-created-without-history",
          steered: false,
        }),
      });
    }

    return route.fallback();
  });

  await page.goto(`/tasks/${previousThreadId}`);
  await emitTaskDetailBootstrap(page, previousDetail);
  const tasksPage = page.locator("caffold-tasks-page");
  const conversation = tasksPage.locator(".task-conversation-scroll");
  await expect(tasksPage).toContainText("Previous response 12.");
  await expect
    .poll(() =>
      tasksPage.locator("caffold-task-detail").evaluate(
        (detail) => detail.conversation.eventsPage?.nextCursor,
      ),
    )
    .toBe(previousCursor);
  await expect
    .poll(() =>
      conversation.evaluate(
        (element) =>
          element.scrollHeight - element.clientHeight + element.scrollTop > 32,
      ),
    )
    .toBe(true);

  const navigator = page.locator("caffold-task-navigator");
  await navigator.getByRole("button", { name: "Task list actions" }).click();
  await navigator.getByRole("button", { name: "New Task", exact: true }).click();
  const newTaskForm = tasksPage.locator(".task-new-form");
  const prompt = newTaskForm.locator('textarea[name="prompt"]');
  await expect(prompt).toBeVisible();
  await prompt.fill("Start with clean history");
  await activateActionHint(page, /Start task$/);

  await promptRequested;
  await expect(page).toHaveURL(`/tasks/${createdThreadId}`);
  const paginationState = await tasksPage.locator("caffold-task-detail").evaluate((detail, scroller) => {
    scroller.scrollTop = -scroller.scrollHeight;
    scroller.dispatchEvent(new Event("scroll"));
    return {
      cursor: detail.conversation.eventsPage?.nextCursor ?? null,
      historyError: detail.conversation.historyLoadError?.message ?? null,
      loadingOlder: detail.conversation.loadingOlderEvents,
      selectedThreadId: detail.selectedThreadId,
    };
  }, await tasksPage.locator(".task-conversation-scroll").elementHandle());
  expect(paginationState).toEqual({
    cursor: null,
    historyError: null,
    loadingOlder: false,
    selectedThreadId: createdThreadId,
  });
  expect(
    await page.evaluate((threadId) =>
      window.__caffoldFetchRequests
        .filter(({ method }) => method === "GET")
        .map(({ url }) => new URL(url, location.href))
        .filter(({ pathname }) => pathname === `/api/tasks/${threadId}`)
        .map(({ searchParams }) => searchParams.get("cursor")),
      createdThreadId,
    ),
  ).toEqual([]);
  await expect(tasksPage.locator(".task-history-error")).toHaveCount(0);
});

test("keeps what was sent in place and turns Send until creation is answered", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const scenario = await installTaskLoopFixture(page, { holdCreateResponse: true });
  await page.goto(`/tasks/new?cwd=${encodeURIComponent(scenario.contextPath)}`);

  const tasksPage = page.locator("caffold-tasks-page");
  const composer = tasksPage.locator(".task-new-form");
  await expect(composer).toBeVisible();
  await composer.locator(".task-model-button").click();
  await composer.locator('.task-model-popover [data-effort="xhigh"]').click();
  const prompt = composer.locator('textarea[name="prompt"]');
  await prompt.fill("Inspect the planner changes");
  await pasteImage(prompt, "planner-layout.png");
  const attachment = composer.locator(".task-composer-attachment");
  await expect(attachment).toHaveCount(1);
  const panelBox = () =>
    composer.locator(".task-composer-panel").evaluate((element) => {
      const { top, height } = element.getBoundingClientRect();
      return { top: Math.round(top), height: Math.round(height) };
    });
  const boxBeforeSubmit = await panelBox();
  const send = composer.locator(".task-primary-action-button");
  await expect(send).toBeEnabled();
  await prompt.press("Enter");

  await scenario.createRequested;
  await expect(tasksPage).toHaveAttribute("data-tasks-view", "new");
  await expect(prompt).toBeDisabled();
  await expect(prompt).toHaveValue("Inspect the planner changes");
  await expect(attachment).toHaveCount(1);
  await expect(attachment.locator(".task-composer-attachment-remove")).toHaveCount(0);
  await expect(send).toBeDisabled();
  await expect(send).toHaveAttribute("data-primary-action-icon", "LoaderCircle");
  await expect(send.locator(LOADER_CIRCLE_ICON)).toHaveCount(1);
  await expect(send.locator(".task-primary-action-icon")).toHaveCSS(
    "animation-name",
    "caffold-busy-spin",
  );
  // The notice is read out but not drawn, so nothing in the surface moves.
  const status = composer.locator(".task-composer-create-status");
  await expect(status).toHaveAttribute("role", "status");
  await expect(status).toHaveText("Starting the task...");
  expect(
    await status.evaluate((element) => {
      const { width, height } = element.getBoundingClientRect();
      return { width, height };
    }),
  ).toEqual({ width: 1, height: 1 });
  expect(await panelBox()).toEqual(boxBeforeSubmit);
  await captureReviewScreenshot(page, testInfo, "tasks-new-task-starting");

  scenario.releaseCreateResponse();

  await expect(page).toHaveURL(`/tasks/${scenario.threadId}`);
  await expect(status).toHaveCount(0);
  expect(scenario.pageErrors).toEqual([]);
});

test("keeps the Tasks list under a Conversation created at home", { tag: "@phone" }, async ({ page }) => {
  const scenario = await installTaskLoopFixture(page, { contextPath: "." });
  await page.goto("/");
  const tasksPage = page.locator("caffold-tasks-page");
  const composer = tasksPage.locator(".task-new-form");
  await expect(tasksPage).toHaveAttribute("data-tasks-view", "home");
  await composer.locator(".task-model-button").click();
  await composer.locator('.task-model-popover [data-effort="xhigh"]').click();
  const prompt = composer.locator('textarea[name="prompt"]');
  await prompt.fill("Inspect the planner changes");
  await pasteImage(prompt, "planner-layout.png");
  await expect(composer.locator(".task-composer-attachment")).toHaveCount(1);
  await prompt.press("Enter");
  const conversation = `/tasks/${scenario.threadId}`;
  await expect(page).toHaveURL(conversation);

  await page.getByRole("button", { name: "Back to tasks" }).click();
  await expect(page).toHaveURL("/");
  await expect(page.locator(`.task-row[data-thread-id="${scenario.threadId}"]`)).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(conversation);
  await page.goBack();
  await expect(page).toHaveURL("/");
  expect(scenario.pageErrors).toEqual([]);
});

test("turns New Task into the Task it starts, so Back leaves both", { tag: "@server-steady" }, async ({
  page,
}) => {
  const scenario = await installTaskLoopFixture(page);
  await page.goto(`/tasks/new?cwd=${encodeURIComponent(scenario.contextPath)}`);
  const composer = page.locator("caffold-tasks-page .task-new-form");
  // The fixture answers the create request with an xhigh effort and one image.
  await composer.locator(".task-model-button").click();
  await composer.locator('.task-model-popover [data-effort="xhigh"]').click();
  const prompt = composer.locator('textarea[name="prompt"]');
  await prompt.fill("Inspect the planner changes");
  await pasteImage(prompt, "planner-layout.png");
  await expect(composer.locator(".task-composer-attachment")).toHaveCount(1);
  await prompt.press("Enter");
  await expect(page).toHaveURL(`/tasks/${scenario.threadId}`);

  await page.goBack();
  await expect(page).toHaveURL("/");
  await page.goForward();
  await expect(page).toHaveURL(`/tasks/${scenario.threadId}`);
  expect(scenario.pageErrors).toEqual([]);
});

test("keeps a held file's name inside its chip once its remove control is gone", { tag: "@server-steady" }, async ({
  page,
}) => {
  const scenario = await installTaskLoopFixture(page, { holdCreateResponse: true });
  await page.goto(`/tasks/new?cwd=${encodeURIComponent(scenario.contextPath)}`);

  const composer = page.locator("caffold-tasks-page .task-new-form");
  await composer.locator(".task-model-button").click();
  await composer.locator('.task-model-popover [data-effort="xhigh"]').click();
  const prompt = composer.locator('textarea[name="prompt"]');
  await prompt.fill("Inspect the planner changes");
  await composer.locator("input[data-composer-file-input]").setInputFiles([
    { name: "server.log", mimeType: "text/plain", buffer: Buffer.from("log") },
  ]);
  const file = composer.locator(".task-composer-file");
  await expect(file).toHaveCount(1);
  await prompt.press("Enter");

  await scenario.createRequested;
  await expect(file).toHaveCount(1);
  await expect(file.locator(".task-composer-file-remove")).toHaveCount(0);
  const insets = await file.evaluate((chip) => {
    const box = chip.getBoundingClientRect();
    const icon = chip.querySelector(".task-composer-file-icon").getBoundingClientRect();
    const name = chip.querySelector(".task-composer-file-name").getBoundingClientRect();
    return { start: icon.left - box.left, end: box.right - name.right };
  });
  expect(insets.end).toBeCloseTo(insets.start, 0);
});

test("restores the exact new task draft when creation is rejected", { tag: "@server-steady" }, async ({
  page,
}) => {
  const scenario = await installTaskLoopFixture(page, {
    rejectCreateResponse: true,
  });
  await page.goto(`/tasks/new?cwd=${encodeURIComponent(scenario.contextPath)}`);

  const composer = page.locator("caffold-tasks-page .task-new-form");
  await composer.locator(".task-model-button").click();
  await composer.locator('.task-model-popover [data-effort="xhigh"]').click();
  const prompt = composer.locator('textarea[name="prompt"]');
  await prompt.fill("Inspect the planner changes");
  await pasteImage(prompt, "rejected-create.png");
  await expect(composer.locator(".task-composer-attachment")).toHaveCount(1);
  await expect(composer.locator(".task-primary-action-button")).toBeEnabled();
  await prompt.press("Enter");
  await scenario.createRequested;

  const error = page.locator("caffold-task-create .task-create-status");
  await expect(error).toContainText("Task creation failed");
  await expect(prompt).toHaveValue("Inspect the planner changes");
  await expect(prompt).toBeEnabled();
  await expect(composer.locator(".task-composer-attachment")).toHaveCount(1);
  await expect(composer.locator(".task-composer-attachment-remove")).toHaveCount(1);
  await expect(composer.locator('input[name="effort"]')).toHaveValue("xhigh");
  await expect(composer.locator(".task-primary-action-button")).toHaveAttribute(
    "data-primary-action-icon",
    "ArrowUp",
  );
  expect(scenario.createTaskRequests).toBe(1);
  expect(scenario.initialPromptRequests).toBe(0);
  expect(scenario.pageErrors).toEqual([]);
});

function expectCssSpacing(cssValue, expected) {
  const actual = cssValue.split(" ").map((value) => Number.parseFloat(value));
  expect(actual).toHaveLength(expected.length);
  actual.forEach((value, index) => {
    expect(value).toBeCloseTo(expected[index], 2);
  });
}
