import { expect, test } from "@playwright/test";
import { activateActionHint } from "./support/action-hints.js";
import { installBrowserDefaults } from "./support/browser-defaults.js";
import { setPageDisplayLocale } from "./support/display-locale.js";
import { importPageModule } from "./support/page-modules.js";
import { showSideStrip, SIDE_STRIP_SCREENS } from "./support/side-strip.js";
import {
  activeListTask,
  activeTaskProjection,
  canonicalTaskState,
  captureReviewScreenshot,
  installEventSourceMock,
  mockAgentModels,
} from "./support/task-fixtures.js";
import { openCompletedTaskForReview } from "./support/task-review-test.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
  await mockAgentModels(page);
});

test("navigates Settings as responsive master-detail pages with browser history", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await page.goto("/settings");

  const taskWorkspace = page.locator("caffold-task-workspace");
  const workspace = page.locator("caffold-settings-workspace");
  const listPane = taskWorkspace.locator(".task-workspace-master-pane");
  const detailPane = taskWorkspace.locator(".task-workspace-detail-pane");
  const navigation = taskWorkspace.locator(".task-workspace-navigation");
  const appearance = taskWorkspace.locator(
    'button[data-settings-section="appearance"]',
  );

  await expect(listPane).toBeVisible();
  await expect(navigation).toBeVisible();
  const paneTitle = taskWorkspace.locator(
    "caffold-settings-navigator .settings-navigator-title",
  );
  await expect(paneTitle).toHaveText("Settings");
  await expect(taskWorkspace.getByText("Local to this browser")).toHaveCount(0);

  // The list's title and the page's sit in the shadow roots of their owners.
  // They share a size; the list's is in the header icons' color, quieter than
  // the page's.
  const settingsHeaderTypography = await taskWorkspace.evaluate((element, [
    listTitle,
    detailTitle,
    toggle,
  ]) => {
    const rootFontSize = Number.parseFloat(
      getComputedStyle(document.documentElement).fontSize,
    );
    return {
      rootFontSize,
      listTitleSize: Number.parseFloat(getComputedStyle(listTitle).fontSize),
      listTitleColor: getComputedStyle(listTitle).color,
      detailTitleSize: Number.parseFloat(getComputedStyle(detailTitle).fontSize),
      detailTitleColor: getComputedStyle(detailTitle).color,
      toggleColor: getComputedStyle(toggle).color,
    };
  }, [
    await paneTitle.elementHandle(),
    await taskWorkspace.locator(".settings-workspace-detail-header h1").elementHandle(),
    await taskWorkspace.locator(".task-workspace-side-pane-toggle").elementHandle(),
  ]);
  expect(settingsHeaderTypography.listTitleSize).toBeCloseTo(
    settingsHeaderTypography.rootFontSize * 0.8125,
    2,
  );
  expect(settingsHeaderTypography.detailTitleSize).toBeCloseTo(
    settingsHeaderTypography.listTitleSize,
    2,
  );
  expect(settingsHeaderTypography.listTitleColor).toBe(
    settingsHeaderTypography.toggleColor,
  );
  expect(settingsHeaderTypography.listTitleColor).not.toBe(
    settingsHeaderTypography.detailTitleColor,
  );

  const rootGeometry = await taskWorkspace.evaluate((element, [
    navigatorHeader,
    detailHeader,
  ]) => {
    const list = element.shadowRoot.querySelector(".task-workspace-master-pane");
    const navigator = element.shadowRoot.querySelector("caffold-settings-navigator");
    const navigationHost = element.shadowRoot.querySelector(
      "caffold-task-workspace-navigation",
    );
    const navigation = navigationHost.shadowRoot.querySelector(".task-workspace-navigation");
    const detail = element.shadowRoot.querySelector(".task-workspace-detail-pane");
    const masterDetail = element.shadowRoot.querySelector(".task-workspace-master-detail");
    const listRect = list.getBoundingClientRect();
    const navigatorRect = navigator.getBoundingClientRect();
    const navigationRect = navigation.getBoundingClientRect();
    const detailRect = detail.getBoundingClientRect();
    const navigatorHeaderRect = navigatorHeader.getBoundingClientRect();
    const detailHeaderRect = detailHeader.getBoundingClientRect();
    const masterDetailRect = masterDetail.getBoundingClientRect();
    return {
      besideThePanes: navigationHost.parentElement === masterDetail,
      position: getComputedStyle(navigationHost).position,
      contentEndsAboveNavigation:
        navigatorRect.bottom <= navigationRect.top + 1,
      navigationEndsWithWorkspace:
        Math.abs(navigationRect.bottom - masterDetailRect.bottom) <= 1,
      listEndsAtNavigation:
        Math.abs(listRect.bottom - navigationRect.top) <= 1,
      detailFillsWorkspace:
        getComputedStyle(detail).display === "none" ||
        Math.abs(detailRect.height - masterDetailRect.height) <= 1,
      settingsHeadersAlign:
        detailHeader.hidden ||
        Math.abs(navigatorHeaderRect.height - detailHeaderRect.height) <= 1,
    };
  }, [
    await taskWorkspace.locator(".settings-navigator-header").elementHandle(),
    await taskWorkspace.locator(".settings-workspace-detail-header").elementHandle(),
  ]);
  expect(rootGeometry).toEqual({
    besideThePanes: true,
    position: "absolute",
    contentEndsAboveNavigation: false,
    navigationEndsWithWorkspace: false,
    listEndsAtNavigation: false,
    detailFillsWorkspace: true,
    settingsHeadersAlign: true,
  });
  await captureReviewScreenshot(
    page,
    testInfo,
    "settings-workspace-header-chrome",
  );

  if (testInfo.project.name === "phone") {
    await expect(workspace).toHaveAttribute("data-settings-view", "list");
    await expect(detailPane).toBeHidden();
    await expect(
      workspace.locator("caffold-settings-appearance-page"),
    ).toBeHidden();
  } else {
    await expect(workspace).toHaveAttribute("data-settings-view", "detail");
    await expect(detailPane).toBeVisible();
    await expect(
      workspace.locator("caffold-settings-appearance-page"),
    ).toBeVisible();
    await expect(appearance).toHaveAttribute("aria-current", "");
  }

  const navigationHost = taskWorkspace.locator("caffold-task-workspace-navigation");
  const listNavigationBox = await navigationHost.boundingBox();
  await appearance.click();
  await expect(page).toHaveURL("/settings/appearance");
  await expect(workspace).toHaveAttribute("data-settings-view", "detail");
  await expect(workspace.locator("caffold-settings-appearance-page")).toBeVisible();
  if (testInfo.project.name === "phone") {
    await expect(listPane).toBeHidden();
    // The phone tabs stay where the list had them, over the page.
    await expect(navigation).toBeVisible();
    const pageNavigationBox = await navigationHost.boundingBox();
    expect(pageNavigationBox).toEqual(listNavigationBox);
    const detailBox = await detailPane.boundingBox();
    expect(detailBox.y + detailBox.height)
      .toBeGreaterThan(pageNavigationBox.y + pageNavigationBox.height);
    const backToSettings = workspace.getByRole("button", {
      name: "Back to settings",
    });
    await expect(backToSettings).toBeVisible();
    const backChrome = await backToSettings.evaluate((button) => {
      const chrome = getComputedStyle(button, "::before");
      return {
        borderRadius: Number.parseFloat(chrome.borderRadius),
        borderStyle: chrome.borderStyle,
        borderWidth: chrome.borderWidth,
        columnGap: Number.parseFloat(
          getComputedStyle(button.parentElement).columnGap,
        ),
        rootFontSize: Number.parseFloat(
          getComputedStyle(document.documentElement).fontSize,
        ),
      };
    });
    expect(backChrome).toMatchObject({
      borderStyle: "solid",
      borderWidth: "1px",
    });
    expect(backChrome.borderRadius).toBeCloseTo(backChrome.rootFontSize / 4);
    expect(backChrome.columnGap).toBeCloseTo(backChrome.rootFontSize * 0.375);
  } else {
    await expect(listPane).toBeVisible();
    await expect(navigation).toBeVisible();
  }

  await page.goBack();
  await expect(page).toHaveURL("/settings");
  if (testInfo.project.name === "phone") {
    await expect(workspace).toHaveAttribute("data-settings-view", "list");
    await expect(listPane).toBeVisible();
    await expect(navigation).toBeVisible();
  } else {
    await expect(workspace).toHaveAttribute("data-settings-view", "detail");
    await expect(
      workspace.locator("caffold-settings-appearance-page"),
    ).toBeVisible();
  }
  await page.goForward();
  await expect(page).toHaveURL("/settings/appearance");
  await expect(workspace.locator("caffold-settings-appearance-page")).toBeVisible();
  await expect(navigation).toBeVisible();

  await page.goto("/settings/codex");
  await expect(workspace.locator("caffold-settings-codex-page")).toBeVisible();
  await page.goto("/settings/about");
  await expect(workspace.locator("caffold-settings-about-page")).toBeVisible();

  if (testInfo.project.name === "phone") {
    await workspace.getByRole("button", { name: "Back to settings" }).click();
  } else {
    // Desktop keeps the Settings list beside the page, so the Settings root is
    // only a destination on its own when it is entered directly.
    await page.goto("/settings");
  }
  await expect(page).toHaveURL("/settings");
  if (testInfo.project.name === "phone") {
    await expect(listPane).toBeVisible();
    await expect(detailPane).toBeHidden();
    await expect(navigation).toBeVisible();
  } else {
    await expect(
      workspace.locator("caffold-settings-appearance-page"),
    ).toBeVisible();
  }
});

test("reflows the Settings root without changing its route", { tag: "@desktop" }, async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/settings");

  const workspace = page.locator("caffold-settings-workspace");
  const taskWorkspace = page.locator("caffold-task-workspace");
  const listPane = taskWorkspace.locator(".task-workspace-master-pane");
  const detailPane = taskWorkspace.locator(".task-workspace-detail-pane");
  const appearancePage = workspace.locator(
    "caffold-settings-appearance-page",
  );

  await expect(workspace).toHaveAttribute("data-settings-view", "list");
  await expect(listPane).toBeVisible();
  await expect(detailPane).toBeHidden();
  await expect(page).toHaveURL("/settings");

  await page.setViewportSize({ width: 933, height: 704 });
  await expect(workspace).toHaveAttribute("data-settings-view", "detail");
  await expect(listPane).toBeVisible();
  await expect(detailPane).toBeVisible();
  await expect(appearancePage).toBeVisible();
  await expect(page).toHaveURL("/settings");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(workspace).toHaveAttribute("data-settings-view", "list");
  await expect(listPane).toBeVisible();
  await expect(detailPane).toBeHidden();
  await expect(appearancePage).toBeHidden();
  await expect(page).toHaveURL("/settings");
});

test("shares navigation pane resizing across Tasks and Settings", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installEventSourceMock(page);
  await installTaskRoutes(page, workspaceTask());
  await page.goto("/");

  const taskWorkspace = page.locator("caffold-task-workspace");
  const navigationPane = taskWorkspace.locator(".task-workspace-master-pane");
  const detailPane = taskWorkspace.locator(".task-workspace-detail-pane");
  const separator = taskWorkspace.locator(".task-workspace-master-detail > caffold-pane-resizer");
  const navigation = taskWorkspace.locator(".task-workspace-navigation");

  await expect(separator).toHaveCount(1);
  await expect(separator).toHaveAttribute("role", "separator");
  await expect(separator).toHaveAttribute(
    "aria-label",
    "Resize navigation pane",
  );
  await expect(separator).toHaveAttribute("aria-orientation", "vertical");
  await expect(separator).toHaveAttribute("aria-valuemin", "280");

  if (testInfo.project.name === "phone") {
    await expect(separator).toBeHidden();
    await expect(taskWorkspace.evaluate((element) =>
      element.actionHintScope().targets.map((target) => target.label)
    )).resolves.not.toContain("Resize navigation pane");
    await navigation.locator('[data-workspace-mode="settings"]').click();
    await expect(page).toHaveURL("/settings");
    await expect(separator).toBeHidden();
    await taskWorkspace
      .locator('button[data-settings-section="about"]')
      .click();
    await expect(page).toHaveURL("/settings/about");
    await expect(separator).toBeHidden();
    return;
  }

  await expect(
    taskWorkspace.getByRole("separator", { name: "Resize navigation pane" }),
  ).toBeVisible();
  await separator.evaluate((element) => {
    element.dataset.identityMarker = "shared-navigation-resizer";
  });
  const maximumWidth = Number(await separator.getAttribute("aria-valuemax"));
  const viewportWidth = page.viewportSize().width;
  expect(maximumWidth).toBe(
    Math.min(Math.round(viewportWidth / 2), viewportWidth - 520),
  );

  await activateActionHint(page, "Resize navigation pane");
  await expect(separator).toBeFocused();
  await separator.press("ArrowRight");
  await expect(separator).toHaveAttribute("aria-valuenow", "404");
  await separator.press("ArrowLeft");
  await expect(separator).toHaveAttribute("aria-valuenow", "380");
  await separator.press("Home");
  await expect(separator).toHaveAttribute("aria-valuenow", "280");
  await separator.press("End");
  await expect(separator).toHaveAttribute(
    "aria-valuenow",
    `${maximumWidth}`,
  );
  await separator.press("Home");
  // Escape leaves the separator, moving the focus nowhere else.
  await separator.press("Escape");
  await expect(separator).not.toBeFocused();
  await expect(separator).toHaveAttribute("aria-valuenow", "280");

  const tasksSeparatorBox = await separator.boundingBox();
  expect(tasksSeparatorBox).not.toBeNull();
  await page.mouse.move(
    tasksSeparatorBox.x + tasksSeparatorBox.width / 2,
    tasksSeparatorBox.y + tasksSeparatorBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    344,
    tasksSeparatorBox.y + tasksSeparatorBox.height / 2,
    { steps: 4 },
  );
  await page.mouse.up();
  await expect(separator).toHaveAttribute("aria-valuenow", "344");

  await navigation.locator('[data-workspace-mode="settings"]').click();
  await expect(page).toHaveURL("/settings");
  await expect(
    taskWorkspace.getByRole("separator", { name: "Resize navigation pane" }),
  ).toBeVisible();
  await expect(separator).toHaveAttribute(
    "data-identity-marker",
    "shared-navigation-resizer",
  );
  await expect(separator).toHaveAttribute("aria-orientation", "vertical");
  await expect(separator).toHaveAttribute("aria-valuemin", "280");
  await expect(separator).toHaveAttribute(
    "aria-valuemax",
    `${maximumWidth}`,
  );
  await expect(separator).toHaveAttribute("aria-valuenow", "344");
  await expect
    .poll(() =>
      navigationPane.evaluate((element) =>
        Math.round(element.getBoundingClientRect().width),
      ),
    )
    .toBe(344);

  const settingsSeparatorBox = await separator.boundingBox();
  expect(settingsSeparatorBox).not.toBeNull();
  await page.mouse.move(
    settingsSeparatorBox.x + settingsSeparatorBox.width / 2,
    settingsSeparatorBox.y + settingsSeparatorBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    376,
    settingsSeparatorBox.y + settingsSeparatorBox.height / 2,
    { steps: 4 },
  );
  await page.mouse.up();
  await expect(separator).toHaveAttribute("aria-valuenow", "376");

  await separator.focus();
  await separator.press("ArrowRight");
  await expect(separator).toHaveAttribute("aria-valuenow", "400");
  await separator.press("ArrowLeft");
  await expect(separator).toHaveAttribute("aria-valuenow", "376");
  await separator.press("Home");
  await expect(separator).toHaveAttribute("aria-valuenow", "280");
  await separator.press("End");
  await expect(separator).toHaveAttribute(
    "aria-valuenow",
    `${maximumWidth}`,
  );
  await separator.press("ArrowLeft");
  const sharedWidth = maximumWidth - 24;
  await expect(separator).toHaveAttribute(
    "aria-valuenow",
    `${sharedWidth}`,
  );

  await taskWorkspace
    .locator('button[data-settings-section="about"]')
    .click();
  await expect(page).toHaveURL("/settings/about");
  await expect(separator).toBeVisible();
  await expect(separator).toHaveAttribute("aria-valuenow", `${sharedWidth}`);

  const settingsModule = await importPageModule(page, "/assets/settings.js");
  for (const interfaceScalePercent of [90, 120]) {
    await settingsModule.evaluate((settings, value) => {
      settings.setAppearanceRangeSetting("interfaceScalePercent", value);
    }, interfaceScalePercent);
    const geometry = await taskWorkspace.evaluate((element) => {
      const navigationPane = element.shadowRoot.querySelector(
        ".task-workspace-master-pane",
      );
      const detailPane = element.shadowRoot.querySelector(".task-workspace-detail-pane");
      const separator = element.shadowRoot.querySelector(
        ".task-workspace-master-detail > caffold-pane-resizer",
      );
      const navigationBounds = navigationPane.getBoundingClientRect();
      const separatorBounds = separator.getBoundingClientRect();
      return {
        detailWidth: detailPane.getBoundingClientRect().width,
        hasHorizontalOverflow: element.scrollWidth > element.clientWidth,
        navigationWidth: Math.round(navigationBounds.width),
        separatorCenterOffset:
          separatorBounds.left + separatorBounds.width / 2 -
          navigationBounds.right,
      };
    });
    expect(geometry.hasHorizontalOverflow).toBe(false);
    expect(geometry.navigationWidth).toBe(sharedWidth);
    expect(geometry.detailWidth).toBeGreaterThanOrEqual(520);
    // Just past the list's edge, clear of the touch target that ends its header.
    expect(geometry.separatorCenterOffset).toBeGreaterThan(0);
    expect(geometry.separatorCenterOffset).toBeLessThan(1.5);
  }
  await captureReviewScreenshot(
    page,
    testInfo,
    "settings-shared-navigation-resizer",
  );

  await navigation.locator('[data-workspace-mode="tasks"]').click();
  await expect(page).toHaveURL("/");
  await expect(separator).toBeVisible();
  await expect(separator).toHaveAttribute("aria-valuenow", `${sharedWidth}`);
  await expect
    .poll(() =>
      navigationPane.evaluate((element) =>
        Math.round(element.getBoundingClientRect().width),
      ),
    )
    .toBe(sharedWidth);
  await expect(detailPane).toBeVisible();
});

test("clamps the shared navigation pane across the desktop boundary and restores the chosen width", { tag: "@desktop" }, async ({
  page,
}, testInfo) => {
  await installEventSourceMock(page);
  await installTaskRoutes(page, workspaceTask());
  await page.goto("/settings/about");

  const taskWorkspace = page.locator("caffold-task-workspace");
  const navigationPane = taskWorkspace.locator(".task-workspace-master-pane");
  const detailPane = taskWorkspace.locator(".task-workspace-detail-pane");
  const separator = taskWorkspace.locator(".task-workspace-master-detail > caffold-pane-resizer");

  await separator.focus();
  await separator.press("End");
  await expect(separator).toHaveAttribute("aria-valuenow", "640");

  await page.setViewportSize({ width: 1000, height: 704 });
  await expect(separator).toHaveAttribute("aria-valuemax", "480");
  await expect(separator).toHaveAttribute("aria-valuenow", "480");
  const constrainedLayout = await taskWorkspace.evaluate((element) => ({
    detailWidth: element
      .shadowRoot.querySelector(".task-workspace-detail-pane")
      .getBoundingClientRect().width,
    hasHorizontalOverflow: element.scrollWidth > element.clientWidth,
    navigationWidth: element
      .shadowRoot.querySelector(".task-workspace-master-pane")
      .getBoundingClientRect().width,
  }));
  expect(constrainedLayout.hasHorizontalOverflow).toBe(false);
  expect(constrainedLayout.navigationWidth).toBeCloseTo(480, 1);
  expect(constrainedLayout.detailWidth).toBeGreaterThanOrEqual(520);

  await page.setViewportSize({ width: 899, height: 704 });
  await expect(separator).toBeHidden();
  await expect(navigationPane).toBeHidden();
  await expect(detailPane).toBeVisible();
  expect(
    await taskWorkspace.evaluate(
      (element) => element.scrollWidth > element.clientWidth,
    ),
  ).toBe(false);

  await page.setViewportSize({ width: 900, height: 704 });
  await expect(separator).toBeVisible();
  await expect(separator).toHaveAttribute("aria-valuemax", "380");
  await expect(separator).toHaveAttribute("aria-valuenow", "380");
  await expect(navigationPane).toBeVisible();
  await expect(detailPane).toBeVisible();
  const boundaryLayout = await taskWorkspace.evaluate((element) => ({
    detailWidth: element
      .shadowRoot.querySelector(".task-workspace-detail-pane")
      .getBoundingClientRect().width,
    hasHorizontalOverflow: element.scrollWidth > element.clientWidth,
    navigationWidth: element
      .shadowRoot.querySelector(".task-workspace-master-pane")
      .getBoundingClientRect().width,
  }));
  expect(boundaryLayout).toEqual({
    detailWidth: 520,
    hasHorizontalOverflow: false,
    navigationWidth: 380,
  });

  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(separator).toHaveAttribute("aria-valuemax", "640");
  await expect(separator).toHaveAttribute("aria-valuenow", "640");
  await expect
    .poll(() =>
      navigationPane.evaluate((element) =>
        Math.round(element.getBoundingClientRect().width),
      ),
    )
    .toBe(640);
});

test("remembers the shared navigation pane width across reloads", { tag: "@desktop" }, async ({
  page,
}) => {
  await installEventSourceMock(page);
  await installTaskRoutes(page, workspaceTask());
  await page.goto("/");

  const taskWorkspace = page.locator("caffold-task-workspace");
  const navigationPane = taskWorkspace.locator(".task-workspace-master-pane");
  const separator = taskWorkspace.locator(".task-workspace-master-detail > caffold-pane-resizer");
  await expect(separator).toHaveAttribute("aria-valuenow", "380");

  const separatorBox = await separator.boundingBox();
  expect(separatorBox).not.toBeNull();
  await page.mouse.move(
    separatorBox.x + separatorBox.width / 2,
    separatorBox.y + separatorBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    444,
    separatorBox.y + separatorBox.height / 2,
    { steps: 4 },
  );
  await page.mouse.up();
  await expect(separator).toHaveAttribute("aria-valuenow", "444");

  await page.reload();
  await expect(separator).toHaveAttribute("aria-valuenow", "444");
  await expect
    .poll(() =>
      navigationPane.evaluate((element) =>
        Math.round(element.getBoundingClientRect().width),
      ),
    )
    .toBe(444);

  await page.goto("/settings/about");
  await expect(separator).toHaveAttribute("aria-valuenow", "444");
});

test("collapses the navigation pane from the corner toggle only while a Task is open", { tag: ["@desktop", "@foldable"] }, async ({
  page,
}) => {
  const task = workspaceTask();
  await installEventSourceMock(page);
  await installTaskRoutes(page, task);
  await page.goto("/");

  const taskWorkspace = page.locator("caffold-task-workspace");
  const navigationPane = taskWorkspace.locator(".task-workspace-master-pane");
  const detailPane = taskWorkspace.locator(".task-workspace-detail-pane");
  const separator = taskWorkspace.locator(".task-workspace-master-detail > caffold-pane-resizer");
  const toggle = taskWorkspace.locator(".task-workspace-side-pane-toggle");
  const listTitle = taskWorkspace.locator("caffold-task-navigator .task-list-title");
  const title = page.locator("caffold-task-detail-summary .task-detail-heading h2");

  const left = (locator) =>
    locator.evaluate((element) => Math.round(element.getBoundingClientRect().left));

  const collapsedStored = () =>
    page.evaluate(() => window.localStorage.getItem("caffold:pane-collapsed:task-workspace"));

  // The header leaves room for the toggle's visible box, not its touch target,
  // so the gap after the toggle is the same with a mouse and on touch.
  const gapAfterToggle = async (content) =>
    content.evaluate((element, toggle) => {
      const visibleRight = toggle.getBoundingClientRect().right -
        Number.parseFloat(getComputedStyle(toggle, "::before").right);
      return element.getBoundingClientRect().left - visibleRight;
    }, await page.locator(".task-workspace-side-pane-toggle").elementHandle());

  const lengths = (content, names) =>
    content.evaluate((element, properties) => {
      const rem = Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      );
      return Object.fromEntries(properties.map((name) => [
        name,
        Number.parseFloat(getComputedStyle(element).getPropertyValue(name)) * rem,
      ]));
    }, names);

  await expect(navigationPane).toBeVisible();
  await expect(toggle).toBeVisible();
  await expect(toggle).toBeDisabled();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(toggle).toHaveAccessibleName("Hide navigation pane");
  const toggleBox = await toggle.boundingBox();
  const homeListTitleLeft = await left(listTitle);
  expect(homeListTitleLeft).toBeGreaterThanOrEqual(toggleBox.x + toggleBox.width);
  const listSpacing = await lengths(listTitle, [
    "--task-workspace-route-control-clearance",
  ]);
  expect(await gapAfterToggle(listTitle)).toBeCloseTo(
    listSpacing["--task-workspace-route-control-clearance"],
    0,
  );

  await page.goto(`/tasks/${task.taskId}`);
  await expect(title).toHaveText("Workspace state");
  await expect(toggle).toBeEnabled();
  expect(await toggle.boundingBox()).toEqual(toggleBox);
  expect(await left(listTitle)).toBe(homeListTitleLeft);
  const chosenWidth = await separator.getAttribute("aria-valuenow");

  await toggle.click();
  await expect(navigationPane).toBeHidden();
  await expect(separator).toBeHidden();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toHaveAccessibleName("Show navigation pane");
  expect(await toggle.boundingBox()).toEqual(toggleBox);
  const layout = await taskWorkspace.evaluate((element) => {
    const workspace = element.getBoundingClientRect();
    const detail = element
      .shadowRoot.querySelector(".task-workspace-detail-pane")
      .getBoundingClientRect();
    return {
      detailStartsAtEdge: Math.abs(detail.left - workspace.left) <= 1,
      detailFillsWidth: Math.abs(detail.width - workspace.width) <= 1,
    };
  });
  expect(layout).toEqual({ detailStartsAtEdge: true, detailFillsWidth: true });
  expect(await left(title)).toBeGreaterThanOrEqual(toggleBox.x + toggleBox.width);
  const detailSpacing = await lengths(title, [
    "--task-detail-header-padding-inline",
    "--interface-space-6",
    "--task-workspace-route-control-clearance",
  ]);
  expect(await gapAfterToggle(title)).toBeCloseTo(
    detailSpacing["--task-detail-header-padding-inline"] -
      detailSpacing["--interface-space-6"] +
      detailSpacing["--task-workspace-route-control-clearance"],
    0,
  );
  expect(await collapsedStored()).toBe("true");

  await page.reload();
  await expect(title).toHaveText("Workspace state");
  await expect(navigationPane).toBeHidden();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");

  await page.goto("/");
  await expect(navigationPane).toBeVisible();
  await expect(detailPane).toBeVisible();
  await expect(toggle).toBeDisabled();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(await left(listTitle)).toBe(homeListTitleLeft);

  await page.goto(`/tasks/${task.taskId}`);
  await expect(title).toHaveText("Workspace state");
  await expect(navigationPane).toBeHidden();
  await toggle.click();
  await expect(navigationPane).toBeVisible();
  await expect(separator).toHaveAttribute("aria-valuenow", chosenWidth);
  expect(await collapsedStored()).toBe("false");
});

test("offers the corner toggle as an Action Hint only while it can act", { tag: ["@desktop", "@foldable"] }, async ({
  page,
}) => {
  await openCompletedTaskForReview(page);

  const taskWorkspace = page.locator("caffold-task-workspace");
  const navigationPane = taskWorkspace.locator(".task-workspace-master-pane");
  const toggle = taskWorkspace.locator(".task-workspace-side-pane-toggle");
  const toggleTargets = () =>
    page.locator("caffold-app-shell").evaluate((shell) =>
      shell.actionHintScope().targets
        .filter((target) => target.id === "workspace:side-pane:toggle")
        .map((target) => target.label),
    );

  await expect(page.locator("caffold-task-detail")).toBeVisible();
  await activateActionHint(page, "Hide navigation pane");
  await expect(navigationPane).toBeHidden();
  await expect(toggle).toBeFocused();
  await activateActionHint(page, "Show navigation pane");
  await expect(navigationPane).toBeVisible();

  await page.goto("/");
  await expect(toggle).toBeDisabled();
  expect(await toggleTargets()).toEqual([]);
});

test("keeps the corner toggle out of single-pane Task layouts", { tag: "@phone" }, async ({
  page,
}) => {
  const task = workspaceTask();
  await installEventSourceMock(page);
  await installTaskRoutes(page, task);
  await page.addInitScript(() => {
    window.localStorage.setItem("caffold:pane-collapsed:task-workspace", "true");
  });
  await page.goto("/");

  const taskWorkspace = page.locator("caffold-task-workspace");
  const toggle = taskWorkspace.locator(".task-workspace-side-pane-toggle");
  await expect(taskWorkspace.locator("caffold-task-navigator")).toBeVisible();
  await expect(toggle).toBeHidden();

  await page.goto(`/tasks/${task.taskId}`);
  await expect(taskWorkspace.locator(".task-workspace-back")).toBeVisible();
  await expect(taskWorkspace.locator(".task-workspace-switcher")).toBeVisible();
  await expect(toggle).toBeHidden();
});

test("places the corner toggle exactly where the compact Back sits", { tag: "@desktop" }, async ({
  page,
}) => {
  const task = workspaceTask();
  await installEventSourceMock(page);
  await installTaskRoutes(page, task);
  await page.addInitScript(() => {
    window.localStorage.setItem("caffold:pane-collapsed:task-workspace", "true");
  });
  await page.goto(`/tasks/${task.taskId}`);

  const taskWorkspace = page.locator("caffold-task-workspace");
  const toggle = taskWorkspace.locator(".task-workspace-side-pane-toggle");
  const back = taskWorkspace.locator(".task-workspace-back");
  const switcher = taskWorkspace.locator(".task-workspace-switcher");
  const title = page.locator("caffold-task-detail-summary .task-detail-heading h2");
  const geometry = async (lastControl) => {
    const control = await lastControl.boundingBox();
    const heading = await title.boundingBox();
    return {
      control,
      contentGap: Math.round(heading.x - (control.x + control.width)),
      centerOffset: Math.round(
        heading.y + heading.height / 2 - (control.y + control.height / 2),
      ),
    };
  };

  await expect(toggle).toBeVisible();
  await expect(back).toBeHidden();
  const wide = await geometry(toggle);

  await page.setViewportSize({ width: 860, height: 800 });
  await expect(toggle).toBeHidden();
  await expect(back).toBeVisible();
  await expect(switcher).toBeVisible();
  const compactBack = await back.boundingBox();
  const compact = await geometry(switcher);

  expect(wide.control).toEqual(compactBack);
  expect(wide.contentGap).toBe(compact.contentGap);
  expect(wide.centerOffset).toBe(compact.centerOffset);
});

test("shares the collapsed navigation pane with Notes and Settings while they show a page", { tag: "@desktop" }, async ({
  page,
}) => {
  await page.goto("/notes");

  const taskWorkspace = page.locator("caffold-task-workspace");
  const notesNavigator = taskWorkspace.locator("caffold-notes-navigator");
  const settingsNavigator = taskWorkspace.locator("caffold-settings-navigator");
  const toggle = taskWorkspace.locator(".task-workspace-side-pane-toggle");
  const heading = page.locator("caffold-settings-workspace .settings-workspace-detail-header h1");

  await expect(notesNavigator).toBeVisible();
  await expect(toggle).toBeDisabled();
  const toggleBox = await toggle.boundingBox();
  expect(
    await notesNavigator
      .locator(".notes-navigator-title")
      .evaluate((element) => element.getBoundingClientRect().left),
  ).toBeGreaterThanOrEqual(toggleBox.x + toggleBox.width);

  await page.goto("/settings/about");
  await expect(heading).toHaveText("About Caffold");
  await expect(toggle).toBeEnabled();
  expect(
    await settingsNavigator
      .locator(".settings-navigator-title")
      .evaluate((element) => element.getBoundingClientRect().left),
  ).toBeGreaterThanOrEqual(toggleBox.x + toggleBox.width);

  await toggle.click();
  await expect(settingsNavigator).toBeHidden();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(await toggle.boundingBox()).toEqual(toggleBox);
  const headingBox = await heading.boundingBox();
  expect(headingBox.x).toBeGreaterThanOrEqual(toggleBox.x + toggleBox.width);
  expect(
    Math.abs(
      headingBox.y + headingBox.height / 2 - (toggleBox.y + toggleBox.height / 2),
    ),
  ).toBeLessThanOrEqual(1);

  // Wide Settings always presents a page, so the collapsed pane stays
  // collapsed at its root.
  await page.goto("/settings");
  await expect(heading).toHaveText("Appearance");
  await expect(settingsNavigator).toBeHidden();

  await page.goto("/notes");
  await expect(notesNavigator).toBeVisible();
  await expect(toggle).toBeDisabled();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
});

test("preserves Tasks and Settings DOM while hidden task updates arrive", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installEventSourceMock(page, {
    sourceKey: "__taskWorkspaceEventSource",
    autoOpen: true,
  });
  const task = workspaceTask();
  await installTaskRoutes(page, task);

  await page.goto("/tasks/new?cwd=src");
  const taskWorkspace = page.locator("caffold-task-workspace");
  const tasksPage = taskWorkspace.locator("caffold-tasks-page");
  const prompt = tasksPage.locator('.task-new-form textarea[name="prompt"]');
  const navigation = taskWorkspace.locator(".task-workspace-navigation");
  await expect(prompt).toBeVisible();
  await prompt.fill("조합 중인 입력과 화면 상태를 그대로 유지한다");
  await tasksPage.evaluate((element) => {
    element.dataset.identityMarker = "tasks-stable";
  });
  await prompt.evaluate((textarea) => {
    textarea.dataset.identityMarker = "prompt-stable";
  });
  await expect
    .poll(() =>
      page.evaluate(() => Boolean(window.__taskWorkspaceEventSource)),
    )
    .toBe(true);

  const settingsButton = navigation.locator(
    'button[data-workspace-mode="settings"]',
  );
  if (testInfo.project.name === "phone") {
    await expect(navigation).toBeHidden();
    await settingsButton.evaluate((button) => button.click());
  } else {
    await settingsButton.focus();
    await settingsButton.press("Enter");
  }
  await expect(page).toHaveURL("/settings");
  if (testInfo.project.name === "phone") {
    await expect(
      taskWorkspace.locator("caffold-settings-appearance-page"),
    ).toBeHidden();
  } else {
    await expect(
      taskWorkspace.locator("caffold-settings-appearance-page"),
    ).toBeVisible();
  }

  await taskWorkspace
    .locator('button[data-settings-section="appearance"]')
    .click();
  await expect(page).toHaveURL("/settings/appearance");

  const appearancePage = taskWorkspace.locator(
    "caffold-settings-appearance-page",
  );
  const interfaceRange = appearancePage.locator(
    'input[data-setting="interfaceScalePercent"]',
  );
  await appearancePage.evaluate((element) => {
    element.dataset.identityMarker = "settings-stable";
    element.shadowRoot.querySelector(".settings-scroll").scrollTop = 96;
  });
  await interfaceRange.evaluate((element) => {
    element.dataset.identityMarker = "range-stable";
  });
  const settingsScrollTop = await appearancePage
    .locator(".settings-scroll")
    .evaluate((element) => element.scrollTop);

  await page.evaluate((updatedTask) => {
    window.__taskWorkspaceEventSource.emit("task-updated", updatedTask);
  }, activeListTask({
    ...task,
    title: "Updated while Settings is visible",
    updatedMs: task.updatedMs + 1_000,
    recencyMs: task.recencyMs + 1_000,
  }));

  await expect(appearancePage).toHaveAttribute(
    "data-identity-marker",
    "settings-stable",
  );
  await expect(interfaceRange).toHaveAttribute(
    "data-identity-marker",
    "range-stable",
  );
  await expect
    .poll(() =>
      appearancePage
        .locator(".settings-scroll")
        .evaluate((element) => element.scrollTop),
    )
    .toBe(settingsScrollTop);

  const tasksButton = navigation.locator('button[data-workspace-mode="tasks"]');
  if (testInfo.project.name === "phone") {
    await expect(navigation).toBeVisible();
    await tasksButton.click();
  } else {
    await tasksButton.focus();
    await tasksButton.press("Enter");
  }
  await expect(page).toHaveURL("/tasks/new?cwd=src");
  await expect(tasksPage).toHaveAttribute("data-identity-marker", "tasks-stable");
  await expect(prompt).toHaveAttribute("data-identity-marker", "prompt-stable");
  await expect(prompt).toHaveValue("조합 중인 입력과 화면 상태를 그대로 유지한다");
  await expect(taskWorkspace.locator("caffold-task-navigator")).toContainText(
    "Updated while Settings is visible",
  );

  // Choosing the Tasks tab was one move, so Back returns to the Settings page.
  await page.goBack();
  await expect(page).toHaveURL("/settings/appearance");
  await expect(appearancePage).toHaveAttribute(
    "data-identity-marker",
    "settings-stable",
  );
  await page.goForward();
  await expect(page).toHaveURL("/tasks/new?cwd=src");
  await expect(prompt).toHaveValue("조합 중인 입력과 화면 상태를 그대로 유지한다");
});

test("keeps bottom navigation responsive in Conversation and hides it throughout Review", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const { taskScenario, tasksPage } = await openCompletedTaskForReview(page);

  const navigation = page.locator(
    "caffold-task-workspace .task-workspace-navigation",
  );
  const navigationPane = page.locator(
    "caffold-task-workspace .task-workspace-master-pane",
  );
  const separator = page.locator(
    "caffold-task-workspace .task-workspace-master-detail > caffold-pane-resizer",
  );
  const detail = page.locator("caffold-task-detail");
  expect(
    await navigation.evaluate(
      (element, masterDetail) => {
        // The navigation draws in its own root, under its host beside the panes.
        const host = element.getRootNode().host;
        return host?.matches("caffold-task-workspace-navigation") &&
          host.parentElement === masterDetail;
      },
      await page.locator("caffold-task-workspace .task-workspace-master-detail").elementHandle(),
    ),
  ).toBe(true);
  await expect(detail).toBeVisible();
  if (testInfo.project.name === "phone") {
    await expect(navigation).toBeHidden();
    await expect(separator).toBeHidden();
  } else {
    await expect(navigation).toBeVisible();
    await expect(navigationPane).toBeVisible();
    await expect(separator).toBeVisible();
    const geometry = await page.locator("caffold-task-workspace").evaluate((element) => {
      const root = element.shadowRoot;
      const list = root.querySelector(".task-workspace-master-pane");
      const navigator = root.querySelector("caffold-task-navigator");
      const navigation = root
        .querySelector("caffold-task-workspace-navigation")
        .shadowRoot.querySelector(".task-workspace-navigation");
      const detail = root.querySelector(".task-workspace-detail-pane");
      const masterDetail = root.querySelector(".task-workspace-master-detail");
      const listRect = list.getBoundingClientRect();
      const navigatorRect = navigator.getBoundingClientRect();
      const navigationRect = navigation.getBoundingClientRect();
      return {
        contentFillsPane:
          Math.abs(navigatorRect.bottom - listRect.bottom) <= 1,
        navigationFloatsInsidePane:
          navigationRect.bottom < listRect.bottom && navigationRect.left > listRect.left,
        navigationFitsPane:
          navigationRect.right < listRect.right,
        detailFillsWorkspace:
          Math.abs(
            detail.getBoundingClientRect().height -
              masterDetail.getBoundingClientRect().height,
          ) <= 1,
      };
    });
    expect(geometry).toEqual({
      contentFillsPane: true,
      navigationFloatsInsidePane: true,
      navigationFitsPane: true,
      detailFillsWorkspace: true,
    });
    // The floating tabs end on the same line as the Composer beside them.
    const tabsBox = await page.locator("caffold-task-workspace-navigation").boundingBox();
    const composerBox = await page
      .locator(".task-follow-up-form .task-composer-panel")
      .boundingBox();
    expect(tabsBox.y + tabsBox.height).toBeCloseTo(composerBox.y + composerBox.height, 1);
  }

  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await expect(page).toHaveURL(`/tasks/${taskScenario.taskId}/review`);
  await expect(navigation).toBeHidden();
  await expect(navigationPane).toBeHidden();
  await expect(separator).toBeHidden();

  await tasksPage
    .getByRole("button", { name: "Conversation", exact: true })
    .click();
  await expect(page).toHaveURL(`/tasks/${taskScenario.taskId}`);
  if (testInfo.project.name === "phone") {
    await expect(navigation).toBeHidden();
    await expect(separator).toBeHidden();
  } else {
    await expect(navigation).toBeVisible();
    await expect(navigationPane).toBeVisible();
    await expect(separator).toBeVisible();
  }
});

test("Tab follows workspace order and Enter keeps focus", { tag: ["@server-steady", "@webkit"] }, async ({
  page,
  browserName,
}) => {
  await page.goto("/");
  // macOS WebKit includes buttons in keyboard navigation with Option+Tab.
  const tab = browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
  const navigation = page.locator("caffold-task-workspace-navigation");
  const tasks = navigation.getByRole("button", { name: "Tasks", exact: true });
  await expect(tasks).toHaveAttribute("aria-current", "");
  await tasks.focus();

  const bots = navigation.getByRole("button", { name: "Bots", exact: true });
  await page.keyboard.press(`Shift+${tab}`);
  await expect(bots).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/bots");
  await expect(bots).toBeFocused();
  await expect(bots).toHaveAttribute("aria-current", "");

  await page.keyboard.press(tab);
  await expect(tasks).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/");
  await expect(tasks).toBeFocused();
  await expect(tasks).toHaveAttribute("aria-current", "");

  const notes = navigation.getByRole("button", { name: "Notes", exact: true });
  await page.keyboard.press(tab);
  await expect(notes).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/notes");
  await expect(notes).toBeFocused();
  await expect(notes).toHaveAttribute("aria-current", "");

  const settings = navigation.getByRole("button", { name: "Settings", exact: true });
  await page.keyboard.press(tab);
  await expect(settings).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/settings");
  await expect(settings).toBeFocused();
  await expect(settings).toHaveAttribute("aria-current", "");
});

test("floats the same workspace tabs at the bottom left while resizing the pane", { tag: ["@desktop", "@foldable"] }, async ({ page }, testInfo) => {
  await page.goto("/");
  const workspace = page.locator("caffold-task-workspace");
  const footer = workspace.locator("caffold-task-workspace-navigation");
  const tabs = footer.locator("button[data-workspace-mode]");
  const resizer = workspace.getByRole("separator", { name: "Resize navigation pane" });
  await expect(tabs).toHaveText(["Bots", "Tasks", "Notes", "Settings"]);
  await page.evaluate(() => document.fonts.ready);

  let naturalWidth;
  for (const key of ["End", "Home", "End"]) {
    await resizer.press(key);
    const geometry = await workspaceNavigationGeometry(footer);
    naturalWidth ??= geometry.footerWidth;
    expect(geometry.position).toBe("absolute");
    expect(geometry.footerWidth).toBeCloseTo(Math.min(naturalWidth, geometry.paneWidth - 2 * geometry.inset), 1);
    expect(geometry.footerLeft - geometry.paneLeft).toBeCloseTo(geometry.inset, 1);
    expect(geometry.paneBottom - geometry.footerBottom).toBeCloseTo(geometry.inset, 1);
    expect(geometry.contentBottom).toBeCloseTo(geometry.paneBottom, 1);
    expect(geometry.labelsFit).toBe(true);
    expect(geometry.labelsUnderIcons).toBe(true);
    expect(geometry.iconSizesRem).toEqual([1.25, 1.25, 1.25, 1.25]);
    expect(Math.max(...geometry.buttonWidths) - Math.min(...geometry.buttonWidths)).toBeLessThan(0.02);
    expect(geometry.trailingDivider).toBe("none");
    expect(geometry.roundedSelection).toBe(true);
  }
  await captureReviewScreenshot(page, testInfo, "workspace-floating-tasks");

  // Names shorter than the tab's minimum leave it a little wider than tall.
  await setPageDisplayLocale(page, "ko");
  await expect(tabs).toHaveText(["봇", "작업", "노트", "설정"]);
  const korean = await workspaceNavigationGeometry(footer);
  for (const width of korean.buttonWidthsRem) expect(width).toBeCloseTo(3.5, 2);
  expect(Math.min(...korean.buttonWidths)).toBeGreaterThan(Math.max(...korean.buttonHeights));

  await setPageDisplayLocale(page, "en");
  const notes = footer.getByRole("button", { name: "Notes" });
  await notes.click();
  await expect(page).toHaveURL("/notes");
  await expect(notes).toHaveAttribute("aria-current", "");
  expect((await footer.boundingBox()).width).toBeCloseTo(naturalWidth, 1);

  const settings = footer.getByRole("button", { name: "Settings" });
  await settings.click();
  await expect(page).toHaveURL("/settings");
  await expect(settings).toHaveAttribute("aria-current", "");
  expect((await footer.boundingBox()).width).toBeCloseTo(naturalWidth, 1);
  await captureReviewScreenshot(page, testInfo, "workspace-floating-settings");
});

test("centers the tabs under the one pane shown, no wider than a thumb crosses", { tag: "@phone" }, async ({ page }, testInfo) => {
  await page.goto("/notes");
  const footer = page.locator("caffold-task-workspace-navigation");
  await page.evaluate(() => document.fonts.ready);
  for (const width of [390, 430, 640, 736, 899]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(footer).toBeVisible();
    const geometry = await workspaceNavigationGeometry(footer);
    expect(geometry.labelsFit).toBe(true);
    expect(geometry.labelsUnderIcons).toBe(true);
    expect(geometry.iconSizesRem).toEqual([1.25, 1.25, 1.25, 1.25]);
    expect(Math.max(...geometry.buttonWidths) - Math.min(...geometry.buttonWidths)).toBeLessThan(0.02);
    expect(geometry.position).toBe("absolute");
    expect(geometry.roundedSelection).toBe(true);
    expect(geometry.contentBottom).toBeCloseTo(geometry.paneBottom, 1);
    expect(geometry.paneBottom - geometry.footerBottom).toBeCloseTo(geometry.inset, 1);
    expect(geometry.footerWidth).toBeCloseTo(Math.min(25 * geometry.rem, width - 2 * geometry.inset), 1);
    expect(geometry.footerLeft + geometry.footerWidth / 2).toBeCloseTo(width / 2, 1);
    if (width === 430) await captureReviewScreenshot(page, testInfo, "workspace-floating-phone");
    if (width === 736) await captureReviewScreenshot(page, testInfo, "workspace-floating-compact");
  }
});

test("phone tabs fit every language's names under their icons", { tag: "@phone" }, async ({ page }, testInfo) => {
  await page.goto("/notes");
  const footer = page.locator("caffold-task-workspace-navigation");
  await expect(footer).toBeVisible();
  const locales = await page.evaluate(async () =>
    Object.keys((await import("/assets/localization.js")).displayLanguages));
  expect(locales).toHaveLength(12);
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const locale of locales) {
      await setPageDisplayLocale(page, locale);
      await footer.evaluate(async (element) => {
        await element.updateComplete;
        await document.fonts.ready;
      });
      const geometry = await workspaceNavigationGeometry(footer);
      expect({ locale, width, fit: geometry.labelsFit, under: geometry.labelsUnderIcons })
        .toEqual({ locale, width, fit: true, under: true });
      if (width === 360 && ["de", "ar"].includes(locale)) {
        await captureReviewScreenshot(page, testInfo, `workspace-tabs-phone-${locale}`);
      }
    }
  }
});

test("a phone's list, page header, and startup screen share the status bar's color", { tag: "@phone" }, async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/settings/appearance");
  await expect(page.locator("caffold-settings-appearance-page")).toBeVisible();

  await page.setViewportSize({ width: 640, height: 844 });
  await expect.poll(() => topColors(page)).toEqual({
    statusBar: "rgb(36, 36, 36)",
    startup: "rgb(36, 36, 36)",
    list: "rgb(36, 36, 36)",
    header: "rgb(36, 36, 36)",
  });

  await page.setViewportSize({ width: 641, height: 844 });
  await expect.poll(() => topColors(page)).toEqual({
    statusBar: "rgb(27, 27, 27)",
    startup: "rgb(27, 27, 27)",
    list: "rgb(36, 36, 36)",
    header: "rgb(30, 30, 30)",
  });
});

test("the tabs leave with a collapsed list, and one pane keeps them on its pages and not over a Task", { tag: "@desktop" }, async ({ page }) => {
  const task = workspaceTask();
  await installEventSourceMock(page);
  await installTaskRoutes(page, task);
  await page.goto("/settings/appearance");
  const settingsPage = page.locator("caffold-settings-appearance-page");
  const navigation = page.locator("caffold-task-workspace-navigation");
  await expect(settingsPage).toBeVisible();
  await expect(navigation).toBeVisible();

  await page.getByRole("button", { name: "Hide navigation pane" }).click();
  await expect(page.locator("caffold-task-workspace .task-workspace-master-pane")).toBeHidden();
  await expect(navigation).toBeHidden();

  for (const width of [390, 736, 899]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(settingsPage).toBeVisible();
    await expect(navigation).toBeVisible();
  }

  await page.goto(`/tasks/${task.taskId}`);
  await expect(page.locator("caffold-task-detail")).toBeVisible();
  for (const width of [390, 736, 899]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(navigation).toBeHidden();
  }
});

for (const screen of ["folded", "opened"]) {
  test(`the tabs stand in the strip beside a Duo's ${screen} screen, over an open Task too`, { tag: "@phone" }, async ({ page }, testInfo) => {
    const task = workspaceTask();
    await installEventSourceMock(page);
    await installTaskRoutes(page, task);
    const contentRight = await showSideStrip(page, screen);
    await page.goto(`/tasks/${task.taskId}`);
    await expect(page.locator("caffold-task-detail")).toBeVisible();

    const workspace = page.locator("caffold-task-workspace");
    const navigation = workspace.locator("caffold-task-workspace-navigation");
    await expect(navigation).toBeVisible();
    const box = await navigation.boundingBox();
    expect(box.x).toBeGreaterThan(contentRight);
    expect(box.x + box.width).toBeLessThan(SIDE_STRIP_SCREENS[screen].width);
    const surface = await workspace.locator(".task-workspace-surface").boundingBox();
    expect(surface.x + surface.width).toBe(contentRight);
    await captureReviewScreenshot(page, testInfo, `workspace-strip-${screen}-task`);

    // Their names are not drawn there but still name them.
    const tabs = navigation.getByRole("button");
    expect(await tabs.evaluateAll((buttons) => buttons.map((button) => {
      const label = button.querySelector(".task-workspace-navigation-label");
      return getComputedStyle(label).clipPath;
    }))).toEqual(Array(4).fill("inset(50%)"));
    await navigation.getByRole("button", { name: "Notes", exact: true }).click();
    await expect(page).toHaveURL("/notes");
    await expect(navigation).toBeVisible();
    expect(await navigation.boundingBox()).toEqual(box);

    await activateActionHint(page, "Open Settings");
    await expect(page).toHaveURL("/settings");
    expect(await navigation.boundingBox()).toEqual(box);
  });

  test(`the tabs leave the strip beside a Duo's ${screen} screen while a keyboard is on it`, { tag: "@phone" }, async ({ page }) => {
    await showSideStrip(page, screen);
    await page.goto("/settings");
    const navigation = page.locator("caffold-task-workspace-navigation");
    await expect(navigation).toBeVisible();

    const { height } = SIDE_STRIP_SCREENS[screen];
    await showWindowHeight(page, height / 2);
    await expect(navigation).toBeHidden();
    // A hardware keyboard leaves only a bar on screen.
    await showWindowHeight(page, height - 90);
    await expect(navigation).toBeVisible();
  });
}

// iOS shortens the window over a keyboard and leaves the page as it is.
async function showWindowHeight(page, height) {
  await page.evaluate((innerHeight) => {
    Object.defineProperty(window, "innerHeight", { configurable: true, value: innerHeight });
    window.visualViewport.dispatchEvent(new Event("resize"));
  }, height);
}

test("the last Task stays above the floating tabs and can be opened", { tag: "@all-viewports" }, async ({ page }) => {
  await installEventSourceMock(page);
  const tasks = Array.from({ length: 40 }, (_, index) => ({
    ...workspaceTask(), id: `floating_task_${index}`, taskId: `floating_task_${index}`,
    title: `Floating task ${index}`, preview: `Floating task ${index}`,
    updatedMs: 100_000 - index * 1_000, recencyMs: 100_000 - index * 1_000,
  }));
  await installTaskRoutes(page, tasks[0], tasks);
  await page.goto("/");
  const list = page.locator("caffold-task-navigator > .task-list-scroll");
  const last = list.locator(".task-row").filter({ hasText: "Floating task 39" });
  await expect(last).toBeVisible();
  await list.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  const lastBox = await last.boundingBox();
  const panel = await page.locator("caffold-task-workspace-navigation").boundingBox();
  expect(lastBox.y + lastBox.height).toBeLessThan(panel.y);
  await last.click();
  await expect(page).toHaveURL(`/tasks/${tasks[39].taskId}`);
});

test("the last Settings entry stays above the floating tabs at short heights", { tag: ["@desktop", "@foldable"] }, async ({ page }) => {
  await page.setViewportSize({ width: 736, height: 360 });
  await page.goto("/settings");
  const list = page.locator("caffold-settings-navigator > .settings-navigator-list");
  const last = list.locator("button").last();
  await expect(last).toBeAttached();
  await list.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  const lastBox = await last.boundingBox();
  const panel = await page.locator("caffold-task-workspace-navigation").boundingBox();
  expect(lastBox.y + lastBox.height).toBeLessThan(panel.y);
  const section = await last.getAttribute("data-settings-section");
  await last.click();
  await expect(page).toHaveURL(`/settings/${section}`);
});

test("a phone's Settings page ends above the tabs that float over it", { tag: "@phone" }, async ({ page }) => {
  await page.goto("/settings/keyboard");
  const scroll = page.locator("caffold-settings-keyboard-page .settings-keyboard-scroll");
  const last = scroll.locator("> :last-child");
  await expect(last).toBeVisible();
  await scroll.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  const lastBox = await last.boundingBox();
  const panel = await page.locator("caffold-task-workspace-navigation").boundingBox();
  expect(lastBox.y + lastBox.height).toBeLessThan(panel.y);
  expect(await scroll.evaluate((element) => Number.parseFloat(getComputedStyle(element).scrollPaddingBottom)))
    .toBeGreaterThan(panel.height);
});

test("choosing the Tasks tab again brings the Task list back to the top", { tag: ["@desktop", "@phone"] }, async ({
  page,
}, testInfo) => {
  await installEventSourceMock(page);
  const tasks = Array.from({ length: 40 }, (_, index) => {
    const task = workspaceTask();
    return {
      ...task,
      id: `thread_workspace_${index}`,
      taskId: `thread_workspace_${index}`,
      title: `Workspace task ${index}`,
      preview: `Workspace task ${index}`,
      updatedMs: task.updatedMs - index * 1_000,
      recencyMs: task.recencyMs - index * 1_000,
    };
  });
  await installTaskRoutes(page, tasks[0], tasks);
  // A phone shows the tabs only over the list. A desktop shows them beside an
  // open Task too, and choosing Tasks again must leave that Task open.
  const route = testInfo.project.name === "phone"
    ? "/"
    : `/tasks/${tasks[0].taskId}`;
  await page.goto(route);

  const taskWorkspace = page.locator("caffold-task-workspace");
  const list = taskWorkspace.locator("caffold-task-navigator > .task-list-scroll");
  await expect(list).toContainText("Workspace task 39");
  if (testInfo.project.name !== "phone") {
    await expect(list.locator('.task-row[aria-current="true"]'))
      .toContainText("Workspace task 0");
  }
  // Settle the frame in which the list reveals the open Task's row, so only
  // the tab can move the list after this.
  const bottom = await list.evaluate(async (element) => {
    await new Promise((resolve) => requestAnimationFrame(() =>
      requestAnimationFrame(resolve)
    ));
    element.scrollTop = element.scrollHeight;
    await new Promise((resolve) => requestAnimationFrame(() =>
      requestAnimationFrame(resolve)
    ));
    return element.scrollTop;
  });
  expect(bottom).toBeGreaterThan(0);
  const entries = await page.evaluate(() => window.history.length);

  await taskWorkspace
    .locator('.task-workspace-navigation button[data-workspace-mode="tasks"]')
    .click();

  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(0);
  await expect(page).toHaveURL(route);
  expect(await page.evaluate(() => window.history.length)).toBe(entries);
});

test("reselects Settings through its Action Hint on a phone", { tag: "@phone" }, async ({ page }) => {
  await page.goto("/settings/appearance");
  const settingsTab = page.locator(
    'caffold-task-workspace-navigation button[data-workspace-mode="settings"]',
  );
  await expect(settingsTab).toHaveAttribute("aria-current", "");

  await activateActionHint(page, "Open Settings");

  await expect(page).toHaveURL("/settings");
  await expect(page.locator("caffold-settings-navigator")).toBeVisible();
});

async function installTaskRoutes(page, task, listed = [task]) {
  await page.route("**/api/tasks**", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() !== "GET") {
      return route.continue();
    }
    if (url.pathname === "/api/tasks") {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(activeTaskProjection(listed)),
      });
    }
    if (url.pathname === "/api/tasks/archived") {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ tasks: [], nextCursor: null }),
      });
    }
    if (url.pathname === `/api/tasks/${task.taskId}`) {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          taskId: task.taskId,
          syncState: "ready",
          revision: 1,
          eventRevision: 1,
          task,
          events: [],
          eventsPage: { nextCursor: null },
          eventsRange: { from: null, to: null },
          pendingApprovals: [],
        }),
      });
    }
    return route.continue();
  });
}

async function topColors(page) {
  const statusBar = await page.evaluate(() => {
    const meta = [...document.querySelectorAll('meta[name="theme-color"]')]
      .find(({ media }) => matchMedia(media).matches);
    const [red, green, blue] = meta.content.match(/[\da-f]{2}/gi).map((part) => Number.parseInt(part, 16));
    return `rgb(${red}, ${green}, ${blue})`;
  });
  const background = (locator) => locator.evaluate((element) => getComputedStyle(element).backgroundColor);
  return {
    statusBar,
    startup: await background(page.locator("#app-startup")),
    list: await background(page.locator("caffold-task-workspace .task-workspace-master-pane")),
    header: await background(page.locator("caffold-settings-workspace .settings-workspace-detail-header")),
  };
}

async function workspaceNavigationGeometry(footer) {
  return footer.evaluate((element) => {
    const group = element.shadowRoot.querySelector(".task-workspace-navigation");
    const buttons = [...group.querySelectorAll("button")];
    const selected = group.querySelector("button[aria-current]");
    const pane = element.parentElement.querySelector(":scope > .task-workspace-master-pane");
    const content = [...pane.children].find((child) => getComputedStyle(child).display !== "none");
    const box = element.getBoundingClientRect();
    const groupBox = group.getBoundingClientRect();
    const paneBox = pane.getBoundingClientRect();
    const style = getComputedStyle(element);
    const rootFontSize = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    const buttonBoxes = buttons.map((button) => button.getBoundingClientRect());
    const labels = buttons.map((button) => button.querySelector(".task-workspace-navigation-label"));
    const icons = buttons.map((button) => button.querySelector("svg").getBoundingClientRect());
    return {
      rem: rootFontSize,
      inset: rootFontSize * 0.625,
      position: style.position,
      footerLeft: box.left, footerTop: box.top, footerBottom: box.bottom, footerWidth: box.width,
      paneLeft: paneBox.left, paneBottom: paneBox.bottom, paneWidth: pane.clientWidth,
      contentBottom: content.getBoundingClientRect().bottom,
      groupWidth: groupBox.width,
      roundedSelection: Number.parseFloat(getComputedStyle(selected).borderRadius) > 0,
      trailingDivider: getComputedStyle(group, "::after").content,
      buttonWidths: buttonBoxes.map((box) => box.width),
      buttonWidthsRem: buttonBoxes.map((box) => box.width / rootFontSize),
      buttonHeights: buttonBoxes.map((box) => box.height),
      iconSizesRem: icons.map((icon) => icon.width / rootFontSize),
      labelsFit: buttons.every((button, index) => {
        const buttonBox = buttonBoxes[index];
        return [...button.children].every((child) => {
          const childBox = child.getBoundingClientRect();
          return childBox.left >= buttonBox.left && childBox.right <= buttonBox.right;
        }) && labels[index].scrollWidth <= labels[index].clientWidth;
      }),
      labelsUnderIcons: labels.every((label, index) => {
        const labelBox = label.getBoundingClientRect();
        const icon = icons[index];
        return labelBox.top >= icon.bottom &&
          Math.abs((labelBox.left + labelBox.right) / 2 - (icon.left + icon.right) / 2) < 0.5;
      }),
    };
  });
}

function workspaceTask() {
  const now = Date.now();
  const taskId = "thread_workspace_state";
  return {
    id: taskId,
    taskId,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Workspace state",
    preview: "Workspace state",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    worktree: null,
    createdMs: now - 2_000,
    updatedMs: now - 1_000,
    recencyMs: now - 1_000,
    lastCompletedMs: now - 1_000,
    lastEventSummary: "Completed",
    unseen: false,
  };
}
