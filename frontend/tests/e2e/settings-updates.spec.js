import { expect, test } from "@playwright/test";
import { enterActionHints, workspaceTargets } from "./support/action-hints.js";
import { focusLook, pointerHovers } from "./support/focus-look.js";
import {
  installBrowserDefaults,
  mockCaffoldUpdate,
} from "./support/browser-defaults.js";
import { setPageDisplayLocale } from "./support/display-locale.js";
import {
  AGENT_MODELS_FIXTURE,
  activeTaskProjection,
  captureReviewScreenshot,
  createdTaskResponse,
  installEventSourceMock,
  mockAgentModels,
} from "./support/task-fixtures.js";
import { taskDetailFixture } from "./support/task-api-fixture.js";
import { formDialog, formDialogWindow } from "./support/form-dialog.js";
import {
  AGENT_MODELS_ROUTE,
  fulfillAgentModels,
} from "./support/agent-catalog-fixture.js";

const UPDATE_DIRECTORY =
  "Users/me/Library/Application Support/Caffold/data/caffold-updates";
const COMMAND =
  '"/Applications/Caffold Server.app/Contents/Resources/caffold" update --app "/Applications/Caffold Server.app" --data-dir "/Users/me/Library/Application Support/Caffold/data" --port 5178';
const RELEASE_URL = "https://github.com/caffold/caffold/releases/tag/v0.18.3";

const AVAILABLE = mockCaffoldUpdate({
  latestRelease: { version: "0.18.3", url: RELEASE_URL },
  updateAvailable: true,
  updateTask: { cwd: UPDATE_DIRECTORY, command: COMMAND },
});

const ROLLED_BACK = {
  id: "20261004T121000.000Z",
  startedAt: "2026-10-04T12:08:00Z",
  finishedAt: "2026-10-04T12:10:00Z",
  fromVersion: "0.18.2",
  toVersion: "0.18.3",
  startedFromMenuBar: false,
  outcome: "rolledBack",
  reason: "0.18.3 could not start",
};

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
  await mockAgentModels(page);
  await installEventSourceMock(page, { autoOpen: true });
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([]) }),
  );
});

/** Answers the update status with whatever `answer.status` holds when asked. */
async function answerUpdates(page, status) {
  const answer = { status };
  await page.route(/\/api\/caffold\/update(?:\?|$)/, (route) =>
    route.fulfill({ json: answer.status }),
  );
  return answer;
}

function updatesSection(page) {
  return page.locator("caffold-settings-about-page caffold-settings-action-card");
}

function updatesValue(page, key) {
  return updatesSection(page).locator(`[data-key="${key}"] dd`);
}

test("About tells whether a newer Caffold exists and how the last update ended", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  await answerUpdates(page, { ...AVAILABLE, lastAttempt: ROLLED_BACK });
  await page.goto("/settings/about");
  // This browser has not seen the rollback yet, so it is told first.
  await formDialog(page, { name: "Caffold update was rolled back" })
    .getByRole("button", { name: "OK" })
    .click();

  const updates = updatesSection(page);
  await expect(updates.getByRole("heading", { name: "Updates" })).toBeVisible();
  await expect(updates.locator("[data-updates-summary]")).toHaveText(
    "Caffold 0.18.3 is available. The menu-bar app can also update it.",
  );
  await expect(updatesValue(page, "version")).toHaveText("0.18.2");
  const latest = updatesValue(page, "latest-release").locator("a");
  await expect(latest).toHaveText("0.18.3");
  await expect(latest).toHaveAttribute("href", RELEASE_URL);

  await page.mouse.move(0, 0);
  await latest.evaluate((element) => element.blur());
  const resting = await focusLook(latest);
  await latest.hover();
  const hovered = await focusLook(latest);
  await page.mouse.move(0, 0);
  await page.keyboard.press("Shift");
  await latest.evaluate((element) => element.focus());
  expect(await latest.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
  const focused = await focusLook(latest);
  expect(focused).not.toEqual(resting);
  expect(hovered).toEqual(await pointerHovers(page) ? focused : resting);

  const last = updatesValue(page, "last-update");
  await expect(last).toContainText(
    "Rolled back to 0.18.2 — 0.18.3 could not start · ",
  );
  await expect(last).toHaveAttribute("data-state", "negative");
  const danger = await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.color = "var(--danger)";
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
  expect(await last.evaluate((element) => getComputedStyle(element).color))
    .toBe(danger);
  await expect(updates.getByRole("button", { name: "Update Caffold" })).toBeEnabled();

  const about = page.locator("caffold-settings-about-page");
  await expect(about.getByRole("heading", { name: "This window" })).toBeVisible();
  const thisWindow = about.getByRole("region", { name: "This window" });
  await expect(thisWindow).not.toContainText("Version");
  await expect(thisWindow).toContainText("UI build");

  await captureReviewScreenshot(page, testInfo, "about-updates-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await captureReviewScreenshot(page, testInfo, "about-updates-dark");
});

test("About says each update state and offers the action that fits it", { tag: "@server-changes" }, async ({ page }) => {
  const answer = await answerUpdates(page, mockCaffoldUpdate());
  await page.goto("/settings/about");
  const updates = updatesSection(page);
  const summary = updates.locator("[data-updates-summary]");
  const button = updates.getByRole("button");
  const check = ["Check for Updates", true];

  for (const [status, expected, [action, enabled]] of [
    [mockCaffoldUpdate(), "Caffold is up to date.", check],
    [
      { ...AVAILABLE, updateTask: undefined },
      "Caffold 0.18.3 is available. Install it from the release page.",
      check,
    ],
    [
      {
        version: "0.18.2",
        releaseError: "GitHub answered HTTP 403 Forbidden.",
        updateAvailable: false,
      },
      "Caffold could not check for updates.\nGitHub answered HTTP 403 Forbidden.",
      check,
    ],
    [
      {
        ...AVAILABLE,
        runningAttempt: {
          id: "20261004T121000.000Z",
          startedAt: "2026-10-04T12:10:00Z",
          fromVersion: "0.18.2",
          startedFromMenuBar: true,
          outcome: "running",
        },
      },
      "Updating to Caffold 0.18.3…",
      ["Update Caffold", false],
    ],
    [
      AVAILABLE,
      "Caffold 0.18.3 is available. The menu-bar app can also update it.",
      ["Update Caffold", true],
    ],
  ]) {
    answer.status = status;
    await page.reload();
    await expect(summary).toHaveText(expected);
    await expect(button).toHaveText(action);
    if (enabled) {
      await expect(button).toBeEnabled();
    } else {
      await expect(button).toBeDisabled();
    }
  }
  await expect(updatesValue(page, "last-update")).toHaveCount(0);
});

test("the latest version waits as a loading phrase until the first answer", { tag: "@server-changes" }, async ({ page }) => {
  const answered = Promise.withResolvers();
  await page.route(/\/api\/caffold\/update(?:\?|$)/, async (route) => {
    await answered.promise;
    await route.fulfill({ json: AVAILABLE });
  });
  await page.goto("/settings/about");
  const latest = updatesValue(page, "latest-release");
  const list = updatesSection(page).locator("dl");

  await expect(latest.locator("caffold-loading-text")).toHaveText("Checking…");
  await expect(list).toHaveAttribute("aria-busy", "true");

  answered.resolve();
  await expect(latest.locator("a")).toHaveText("0.18.3");
  await expect(latest.locator("caffold-loading-text")).toHaveCount(0);
  await expect(list).not.toHaveAttribute("aria-busy");
});

test("an Action Hint opens the latest release, and only while About links to one", { tag: "@server-changes" }, async ({
  context,
  page,
}) => {
  await context.route(RELEASE_URL, (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Caffold 0.18.3</title>" }),
  );
  const answer = await answerUpdates(page, AVAILABLE);
  await page.goto("/settings/about");
  const about = page.locator("caffold-settings-about-page");
  const latest = updatesValue(page, "latest-release");
  await expect(latest.locator("a")).toHaveText("0.18.3");

  const dialog = await enterActionHints(page);
  const badge = dialog.getByLabel(/Open the 0\.18\.3 release in a new tab$/);
  await expect(badge).toBeVisible();
  // About draws itself again for every status answer; the same release keeps
  // its link, so the code on show still opens it.
  await about.evaluate((element) => {
    element.health = { ...element.health };
  });
  await expect(badge).toBeVisible();
  const code = await badge.getAttribute("data-action-hint-code");
  const opened = context.waitForEvent("page");
  await page.keyboard.type(code.toLowerCase());
  await expect(dialog).toBeHidden();
  await expect(await opened).toHaveURL(RELEASE_URL);

  answer.status = {
    version: "0.18.2",
    releaseError: "GitHub answered HTTP 403 Forbidden.",
    updateAvailable: false,
  };
  await page.bringToFront();
  await page.reload();
  await expect(latest).toHaveText("Unavailable");
  const withoutRelease = await enterActionHints(page);
  await expect(withoutRelease.getByLabel(/Copy diagnostics$/)).toBeVisible();
  await expect(withoutRelease.getByLabel(/release in a new tab$/)).toHaveCount(0);
});

test("About offers its update action and the Settings list names the entry with its notice", { tag: "@server-steady" }, async ({
  page,
}) => {
  await answerUpdates(page, AVAILABLE);
  await page.goto("/settings/about");
  await expect(updatesValue(page, "latest-release").locator("a")).toHaveText("0.18.3");

  await expect.poll(() => workspaceTargets(page, "settings:about:")).toEqual([
    ["latest-release", "Open the 0.18.3 release in a new tab"],
    ["update-caffold", "Update Caffold"],
    ["copy-diagnostics", "Copy diagnostics"],
  ]);
  await expect.poll(() => workspaceTargets(page, "settings:section:")).toEqual([
    ["appearance", "Open Appearance settings"],
    ["display-language", "Open Display language settings"],
    ["fonts", "Open Fonts settings"],
    ["keyboard", "Open Keyboard settings"],
    ["voice", "Open Voice Input settings"],
    ["voice-chat", "Open Voice Chat settings"],
    ["files", "Open Files settings"],
    ["language-servers", "Open Language Servers settings"],
    ["name-and-icon", "Open Name & Icon settings"],
    ["remote-access", "Open Remote Access settings"],
    ["devices", "Open Devices settings"],
    ["notifications", "Open Notifications settings"],
    ["decision-model", "Open Approval Model settings"],
    ["browser-use", "Open Browser Use settings"],
    ["previews", "Open Web Previews settings"],
    ["codex", "Open Codex settings"],
    ["claude", "Open Claude settings"],
    ["grok", "Open Grok settings"],
    ["antigravity", "Open Antigravity settings"],
    ["copilot", "Open GitHub Copilot settings"],
    ["muse", "Open Muse Code settings"],
    ["goose", "Open Goose settings"],
  ]);
  await expect.poll(async () =>
    (await workspaceTargets(page, "settings:")).find(([id]) => id === "update"),
  ).toEqual(["update", "Caffold 0.18.3 available"]);

  await page.goto("/settings/keyboard");
  await expect.poll(async () =>
    (await workspaceTargets(page, "settings:section:")).find(([id]) => id === "about"),
  ).toEqual(["about", "About Caffold — update available"]);
});

test("names a newer release first in the Settings list and opens About from it", { tag: "@server-changes" }, async ({ page }) => {
  const answer = await answerUpdates(page, AVAILABLE);
  await page.goto("/settings/keyboard");

  const update = page.locator(
    "caffold-settings-navigator-item button[data-settings-update]",
  );
  const about = page.locator(
    'caffold-settings-navigator-item button[data-settings-section="about"]',
  );
  await expect(update).toHaveText("Caffold 0.18.3 available");
  await expect(update).toHaveAttribute("data-update-available", "");
  // It stands above the first group, a group of its own.
  const firstHeading = page
    .locator("caffold-settings-navigator .settings-navigator-group-label")
    .first();
  await expect(firstHeading).toHaveText("Interface");
  const updateBox = await update.boundingBox();
  const headingBox = await firstHeading.boundingBox();
  expect(updateBox.y + updateBox.height).toBeLessThanOrEqual(headingBox.y);
  const appearanceBox = await page
    .locator('caffold-settings-navigator-item button[data-settings-section="appearance"]')
    .boundingBox();
  expect(updateBox.height).toBe(appearanceBox.height);
  expect(updateBox.x).toBe(appearanceBox.x);

  await update.click();
  await expect(page).toHaveURL(/\/settings\/about$/);
  await expect(updatesSection(page).getByRole("button")).toHaveText("Update Caffold");
  // About's own entry is the current one.
  await expect(about).toHaveAttribute("aria-current", "");
  await expect(update).not.toHaveAttribute("aria-current");

  answer.status = mockCaffoldUpdate();
  await page.reload();
  await expect(updatesSection(page).locator("[data-updates-summary]"))
    .toHaveText("Caffold is up to date.");
  await expect(update).toHaveCount(0);
});

test("About offers the release page while GitHub limits checks and restores the action at expiry", {
  tag: ["@all-viewports", "@webkit"]
}, async ({ page }, testInfo) => {
  const now = new Date("2026-12-31T07:22:09Z");
  // Retry-After deadlines can include the server clock's subsecond precision.
  const retryAt = "2026-12-31T07:40:49.123456789Z";
  await page.clock.install({ time: new Date(now.getTime() - 60_000) });
  await page.clock.pauseAt(now);
  await answerUpdates(page, {
    version: "0.39.0",
    releaseError: "GitHub answered HTTP 403 Forbidden.",
    releaseRetryAt: retryAt,
  });
  let checks = 0;
  await page.route("**/api/caffold/update/check", route => {
    checks += 1;
    return route.fulfill({ json: mockCaffoldUpdate({
      version: "0.39.0",
      latestRelease: { version: "0.39.0", url: "https://github.com/caffold/caffold/releases/tag/v0.39.0" },
    }) });
  });
  await page.goto("/settings/about");
  const updates = updatesSection(page);
  const summary = updates.locator("[data-updates-summary]");
  const button = updates.getByRole("button");
  const link = updatesValue(page, "latest-release").getByRole("link");
  await expect(summary).toContainText("GitHub’s request limit has been reached.");
  await expect(button).toBeDisabled();
  await expect(link).toHaveAttribute("href", "https://github.com/caffold/caffold/releases/latest");
  await expect(link).toHaveAttribute("target", "_blank");
  await expect.poll(() => workspaceTargets(page, "settings:about:")).toEqual([
    ["latest-release", "Check on GitHub"],
    ["copy-diagnostics", "Copy diagnostics"],
  ]);

  await setPageDisplayLocale(page, "ko");
  await expect(link).toHaveAccessibleName("GitHub에서 확인");
  const time = await page.evaluate(() => new Intl.DateTimeFormat("ko", {
    hour: "numeric", minute: "2-digit",
  }).format(new Date("2026-12-31T07:41:00Z")));
  await expect(summary).toContainText(time);
  await expect(button).toHaveAccessibleName("업데이트 확인");
  for (const item of [summary, button, updates]) {
    expect(await item.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  }
  await captureReviewScreenshot(page, testInfo, "about-rate-limit");

  await link.focus();
  await page.clock.fastForward(Date.parse(retryAt) - now.getTime() - 1);
  await expect(button).toBeDisabled();
  await page.clock.fastForward(1);
  await expect(button).toBeEnabled();
  await expect(link).toBeFocused();
  await expect.poll(() => workspaceTargets(page, "settings:about:")).toContainEqual(
    ["check-for-updates", "업데이트 확인"],
  );
  await expect(summary).toHaveText("이제 업데이트를 다시 확인할 수 있습니다.");
  expect(checks).toBe(0);
  await button.press("Enter");
  await expect(summary).toHaveText("Caffold가 최신 버전입니다.");
  expect(checks).toBe(1);
});

test("Check for Updates asks GitHub now and offers the update it finds", { tag: "@server-changes" }, async ({ page }) => {
  const updated = mockCaffoldUpdate({
    lastAttempt: {
      id: "20261004T121000.000Z",
      startedAt: "2026-10-04T12:08:00Z",
      finishedAt: "2026-10-04T12:10:00Z",
      fromVersion: "0.18.1",
      toVersion: "0.18.2",
      startedFromMenuBar: false,
      outcome: "succeeded",
    },
  });
  await answerUpdates(page, updated);
  const checkStarted = Promise.withResolvers();
  const githubAnswered = Promise.withResolvers();
  let checks = 0;
  await page.route(/\/api\/caffold\/update\/check(?:\?|$)/, async (route) => {
    checks += 1;
    expect(route.request().method()).toBe("POST");
    checkStarted.resolve();
    await githubAnswered.promise;
    await route.fulfill({ json: { ...AVAILABLE, lastAttempt: updated.lastAttempt } });
  });
  await page.goto("/settings/about");

  const updates = updatesSection(page);
  const summary = updates.locator("[data-updates-summary]");
  const button = updates.getByRole("button");
  const settings = page.locator(
    'caffold-task-workspace-navigation button[data-workspace-mode="settings"]',
  );
  const unclipped = () => button.evaluate((element) => element.scrollWidth <= element.clientWidth);
  await expect(summary).toHaveText("Caffold is up to date.");
  await expect(button).toHaveText("Check for Updates");
  expect(await unclipped()).toBe(true);
  await expect(settings).not.toHaveAttribute("data-update-available", "");

  await button.click();
  await checkStarted.promise;
  // The last answer stays on show while GitHub is asked.
  await expect(summary).toHaveText("Checking for updates…");
  await expect(button).toHaveText("Check for Updates");
  await expect(button).toBeDisabled();
  await expect(updatesValue(page, "latest-release")).toHaveText("0.18.2");
  await expect(updatesValue(page, "last-update")).toContainText("Updated to 0.18.2");

  githubAnswered.resolve();
  await expect(summary).toHaveText(
    "Caffold 0.18.3 is available. The menu-bar app can also update it.",
  );
  await expect(button).toHaveText("Update Caffold");
  await expect(button).toBeEnabled();
  expect(await unclipped()).toBe(true);
  await expect(updatesValue(page, "latest-release")).toHaveText("0.18.3");
  await expect(settings).toHaveAttribute("data-update-available", "");
  expect(checks).toBe(1);
});

test("marks Settings, About, and the update entry with the green dot while a newer Caffold exists", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  const answer = await answerUpdates(page, AVAILABLE);
  await page.goto("/settings");

  const settings = page.locator(
    'caffold-task-workspace-navigation button[data-workspace-mode="settings"]',
  );
  await expect(settings).toHaveAttribute("data-update-available", "");
  await expect(settings).toHaveAttribute(
    "aria-label",
    "Settings — Caffold update available",
  );
  const about = page.locator(
    'caffold-settings-navigator-item button[data-settings-section="about"]',
  );
  await expect(about).toHaveAttribute("data-update-available", "");
  await expect(about).toHaveAttribute(
    "aria-label",
    "About Caffold — update available",
  );
  // Of the sections only About carries it; the update entry names it.
  await expect(
    page.locator(
      "caffold-settings-navigator-item button[data-settings-section][data-update-available]",
    ),
  ).toHaveCount(1);
  const update = page.locator(
    "caffold-settings-navigator-item button[data-settings-update]",
  );
  await expect(update).toHaveAttribute("data-update-available", "");

  const expected = await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.width = "var(--interface-space-3)";
    probe.style.background = "var(--success)";
    document.body.append(probe);
    const style = getComputedStyle(probe);
    const value = { width: style.width, background: style.backgroundColor };
    probe.remove();
    return value;
  });
  for (const icon of [
    settings.locator("[data-workspace-navigation-icon]"),
    about.locator(".settings-navigator-item-icon-slot"),
    update.locator(".settings-navigator-item-icon-slot"),
  ]) {
    const dot = await icon.evaluate((element) => {
      const style = getComputedStyle(element, "::after");
      return {
        width: style.width,
        height: style.height,
        background: style.backgroundColor,
        radius: style.borderTopLeftRadius,
        position: style.position,
        animation: style.animationName,
      };
    });
    expect(dot).toEqual({
      width: expected.width,
      height: expected.width,
      background: expected.background,
      radius: "50%",
      position: "absolute",
      animation: "none",
    });
  }

  await captureReviewScreenshot(page, testInfo, "update-dot-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await captureReviewScreenshot(page, testInfo, "update-dot-dark");
  await page.emulateMedia({ colorScheme: "light" });

  // The dot sits on the icon's top corner, inside the icon's width, so it
  // never crowds a label beside the icon or the Settings tab's label under
  // it. Arabic moves it to the other corner.
  const tabIcon = settings.locator("[data-workspace-navigation-icon]");
  const marks = [
    [
      about.locator(".settings-navigator-item-icon-slot"),
      about.locator(".settings-navigator-item-label"),
    ],
    [
      update.locator(".settings-navigator-item-icon-slot"),
      update.locator(".settings-navigator-item-label"),
    ],
  ];
  const dotEdges = (icon) =>
    icon.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element, "::after");
      return {
        left: box.left + parseFloat(style.left),
        right: box.right - parseFloat(style.right),
      };
    });
  for (const icon of [tabIcon, ...marks.map(([icon]) => icon)]) {
    const iconBox = await icon.boundingBox();
    expect((await dotEdges(icon)).right).toBeCloseTo(iconBox.x + iconBox.width, 0);
  }
  for (const [icon, label] of marks) {
    const labelBox = await label.boundingBox();
    const dot = await dotEdges(icon);
    expect(labelBox.x - dot.right).toBeGreaterThan(0);
  }

  await setPageDisplayLocale(page, "ar");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await captureReviewScreenshot(page, testInfo, "update-dot-ar");
  for (const icon of [tabIcon, ...marks.map(([icon]) => icon)]) {
    const iconBox = await icon.boundingBox();
    expect((await dotEdges(icon)).left).toBeCloseTo(iconBox.x, 0);
  }
  for (const [icon, label] of marks) {
    const labelBox = await label.boundingBox();
    const dot = await dotEdges(icon);
    expect(dot.left - (labelBox.x + labelBox.width)).toBeGreaterThan(0);
  }

  answer.status = mockCaffoldUpdate();
  await page.reload();
  await expect(page.locator("caffold-settings-about-page [data-updates-summary]"))
    .toHaveText("Caffold is up to date.");
  await expect(settings).not.toHaveAttribute("data-update-available", "");
  await expect(about).not.toHaveAttribute("data-update-available", "");
});

test("starts an update Task from About in the update directory", { tag: ["@desktop", "@phone"] }, async ({ page }, testInfo) => {
  await answerUpdates(page, AVAILABLE);
  const earlier = {
    ...taskDetailFixture().task,
    id: "thread-earlier-update",
    taskId: "thread-earlier-update",
    title: "Update Caffold to 0.18.2",
    cwd: UPDATE_DIRECTORY,
    cwdPath: UPDATE_DIRECTORY,
  };
  const projection = activeTaskProjection([earlier]);
  projection.sections[0].composerSettings = {
    model: "gpt-5.6-sol",
    effort: "low",
    speed: "default",
    permissionMode: "fullAccess",
  };
  const created = {
    ...taskDetailFixture(),
    taskId: "thread-update",
    task: {
      ...taskDetailFixture().task,
      id: "thread-update",
      taskId: "thread-update",
      title: "Update Caffold to 0.18.3",
      cwd: UPDATE_DIRECTORY,
      cwdPath: UPDATE_DIRECTORY,
    },
  };

  const creates = [];
  const prompts = [];
  await page.route(/\/api\/tasks(?:\?|$)/, (route) => {
    if (route.request().method() === "POST") {
      creates.push(route.request().postDataJSON());
      return route.fulfill({
        json: createdTaskResponse(created, {
          section: { id: "fixture-section-1", name: UPDATE_DIRECTORY, repository: false },
        }),
      });
    }
    return route.fulfill({ json: projection });
  });
  await page.route(/\/api\/tasks\/thread-update(?:\?|$)/, (route) =>
    route.fulfill({ json: created }),
  );
  await page.route(/\/api\/tasks\/thread-update\/prompts(?:\?|$)/, (route) => {
    prompts.push(route.request().postDataJSON());
    return route.fulfill({
      json: {
        taskId: "thread-update",
        turnId: "turn-update",
        userMessageId: "message-update",
        steered: false,
      },
    });
  });

  // The Section's settings come from the Task list, which loads with Tasks.
  await page.goto("/tasks");
  await expect(page.getByText("Update Caffold to 0.18.2")).toBeVisible();
  await page
    .locator('caffold-task-workspace-navigation button[data-workspace-mode="settings"]')
    .click();
  await page.getByRole("button", { name: /^About Caffold/ }).click();

  const opener = updatesSection(page).getByRole("button", { name: "Update Caffold" });
  await opener.click();
  const dialog = page.locator("caffold-update-task-dialog caffold-form-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading", { name: "Update Caffold to 0.18.3" }))
    .toBeVisible();
  await expect(dialog).toContainText(
    "An agent runs the update in a new Task. If 0.18.3 does not start, the previous version is restored.",
  );
  await expect(dialog).toContainText(
    "Running Tasks keep going while Caffold restarts. Claude sessions stop if it takes more than 10 minutes. Open terminals close.",
  );
  await expect(dialog).toContainText(
    "To let the agent recover Caffold even if the restore fails, choose the mode that allows everything (Full access or Allow all).",
  );
  // The update Section's last turn chose Full access, so this one starts there.
  await expect(dialog.locator(".task-permission-button")).toContainText("Full access");

  // The same geometry as Start Task: 34rem wide, or the phone's width.
  const viewport = page.viewportSize();
  const rem = await page.evaluate(() =>
    parseFloat(getComputedStyle(document.documentElement).fontSize),
  );
  const width = (await formDialogWindow(dialog).boundingBox()).width;
  const expectedWidth = testInfo.project.name === "phone"
    ? viewport.width - rem
    : Math.min(34 * rem, viewport.width - 2 * rem);
  expect(Math.abs(width - expectedWidth)).toBeLessThan(1);
  await captureReviewScreenshot(page, testInfo, "update-task-dialog-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await captureReviewScreenshot(page, testInfo, "update-task-dialog-dark");
  await page.emulateMedia({ colorScheme: "light" });

  const start = dialog.getByRole("button", { name: "Start Update" });
  await expect(start).toBeEnabled();
  await start.click();

  await expect.poll(() => creates.length).toBe(1);
  expect(creates[0].cwd).toBe(UPDATE_DIRECTORY);
  expect(creates[0].permissionMode).toBe("fullAccess");
  expect(creates[0].titleSource).toContain(
    'Name this Task exactly "Update Caffold to 0.18.3".',
  );
  expect(creates[0].titleSource).toContain(COMMAND);
  await expect.poll(() => prompts.length).toBe(1);
  expect(prompts[0].prompt).toBe(creates[0].titleSource);
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/tasks\/thread-update$/);
});

test("opening an agent's Settings from the update Task's model menu closes the dialog", { tag: "@server-steady" }, async ({ page }) => {
  await answerUpdates(page, AVAILABLE);
  await page.route(AGENT_MODELS_ROUTE, (route) =>
    fulfillAgentModels(route, {
      json: {
        ...AGENT_MODELS_FIXTURE,
        unavailable: [
          { provider: "copilot", message: "GitHub Copilot CLI is signed out.", installed: true },
        ],
      },
    }),
  );
  await page.goto("/settings/about");
  await updatesSection(page).getByRole("button", { name: "Update Caffold" }).click();
  const dialog = page.locator("caffold-update-task-dialog caffold-form-dialog");
  await expect(dialog).toBeVisible();

  await dialog.getByRole("button", { name: /^Choose model/ }).click();
  await dialog.getByRole("button", { name: "GitHub Copilot", exact: true }).click();
  await dialog.getByRole("button", { name: "Open GitHub Copilot settings", exact: true }).click();

  await expect(page).toHaveURL(/\/settings\/copilot$/);
  await expect(dialog).toBeHidden();
});
