import { installAgentCatalog } from "./support/agent-catalog-fixture.js";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { expect, test } from "@playwright/test";
import {
  waitForActionHintTarget,
  workspaceTargets,
} from "./support/action-hints.js";
import {
  installBrowserDefaults,
  mockCaffoldUpdate,
} from "./support/browser-defaults.js";
import { waitForInitialRoute } from "./support/initial-route.js";
import { captureReviewScreenshot } from "./support/task-fixtures.js";
import { formDialog, formDialogWindow } from "./support/form-dialog.js";

const serviceWorkerSource = readFileSync(
  new URL("../../service-worker.ts", import.meta.url),
  "utf8",
);
const appShellAssets = JSON.parse(
  serviceWorkerSource
    .match(/const APP_SHELL_ASSETS = (\[[\s\S]*?\]);/)[1]
    .replace(/,\s*\]$/, "]"),
);

const TEST_ACTIVATION_GATE_MESSAGE = "caffold:test-activation-gate";
const TEST_ACTIVATION_REQUEST_OBSERVED_MESSAGE =
  "caffold:test-activation-request-observed";
const TEST_ACTIVATION_GATE_TIMEOUT_MS = 7_500;

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

const ROLLED_BACK_UPDATE = mockCaffoldUpdate({
  latestRelease: {
    version: "0.18.3",
    url: "https://github.com/panarch/caffold/releases/tag/v0.18.3",
  },
  updateAvailable: true,
  lastAttempt: {
    id: "20261004T121000.000Z",
    startedAt: "2026-10-04T12:08:00Z",
    finishedAt: "2026-10-04T12:10:00Z",
    fromVersion: "0.18.2",
    toVersion: "0.18.3",
    startedFromMenuBar: false,
    outcome: "rolledBack",
    reason: "0.18.3 could not start",
  },
});

test("tells each browser once that an update of Caffold was rolled back", { tag: ["@desktop", "@phone"] }, async ({
  browser,
  page,
}, testInfo) => {
  await page.route(/\/api\/caffold\/update(?:\?|$)/, (route) =>
    route.fulfill({ json: ROLLED_BACK_UPDATE }),
  );
  await page.goto("/");

  const alert = formDialog(page, { name: "Caffold update was rolled back" });
  await expect(alert).toBeVisible();
  await expect(alert).toContainText(
    "0.18.3 could not start, so Caffold 0.18.2 was restored. See Settings → About Caffold for details.",
  );
  await expect(alert.getByRole("button")).toHaveText(["OK"]);

  // As wide as two controls are tall, so it does not shrink to its label.
  const ok = await alert.getByRole("button", { name: "OK" }).boundingBox();
  const controlHeight = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.height = "var(--interface-control-visual-size)";
    document.body.append(probe);
    const height = probe.getBoundingClientRect().height;
    probe.remove();
    return height;
  });
  expect(ok.width).toBeGreaterThanOrEqual(2 * controlHeight - 0.5);
  await captureReviewScreenshot(page, testInfo, "update-result-dialog");

  await page.keyboard.press("f");
  const resultHint = page.locator("caffold-action-hint-dialog > dialog:modal");
  await expect(resultHint.getByRole("button", { name: / — OK$/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(resultHint).toBeHidden();
  await alert.getByRole("button", { name: "OK" }).click();
  await expect(alert).toBeHidden();

  // The same browser has seen it: the answer arrives, marks Settings, and
  // nothing opens.
  await page.reload();
  await expect(
    page.locator('caffold-task-workspace-navigation button[data-workspace-mode="settings"]'),
  ).toHaveAttribute("data-update-available", "");
  await expect(alert).toBeHidden();

  const other = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    storageState: testInfo.project.use.storageState,
    viewport: testInfo.project.use.viewport,
  });
  try {
    const otherPage = await other.newPage();
    await installBrowserDefaults(otherPage);
    await otherPage.route(/\/api\/caffold\/update(?:\?|$)/, (route) =>
      route.fulfill({ json: ROLLED_BACK_UPDATE }),
    );
    await otherPage.goto("/");
    await expect(
      otherPage.getByRole("dialog", { name: "Caffold update was rolled back" }),
    ).toBeVisible();
  } finally {
    await other.close();
  }
});

test("asks again once Caffold answers after a reconnection", { tag: "@server-changes" }, async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.__caffoldVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => window.__caffoldVisibilityState,
    });
  });
  const answer = { status: { ...ROLLED_BACK_UPDATE, lastAttempt: undefined } };
  let reads = 0;
  await page.route(/\/api\/caffold\/update(?:\?|$)/, (route) => {
    reads += 1;
    return route.fulfill({ json: answer.status });
  });
  await page.goto("/");
  const settings = page.locator(
    'caffold-task-workspace-navigation button[data-workspace-mode="settings"]',
  );
  const shell = page.locator("caffold-app-shell");
  await expect(settings).toHaveAttribute("data-update-available", "");
  // Bootstrap asks before it listens for the window coming back.
  await expect(shell).toHaveAttribute(
    "data-foreground-recovery-trigger",
    "bootstrap",
  );
  expect(reads).toBe(1);

  // The window stays open while an update runs and rolls back.
  answer.status = ROLLED_BACK_UPDATE;
  await page.evaluate(() => {
    window.__caffoldVisibilityState = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    window.__caffoldVisibilityState = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
  });

  await expect(shell).toHaveAttribute(
    "data-foreground-recovery-trigger",
    "visibility",
  );
  await expect(
    formDialog(page, { name: "Caffold update was rolled back" }),
  ).toBeVisible();
  expect(reads).toBe(2);
});

test("tells a failed restore and leaves a successful update to the reload dialog", { tag: "@server-changes" }, async ({
  page,
}) => {
  const answer = {
    status: {
      ...ROLLED_BACK_UPDATE,
      lastAttempt: {
        ...ROLLED_BACK_UPDATE.lastAttempt,
        id: "20261004T130000.000Z",
        outcome: "restoreFailed",
        reason: "0.18.3 could not start, and 0.18.2 could not be restored",
      },
    },
  };
  await page.route(/\/api\/caffold\/update(?:\?|$)/, (route) =>
    route.fulfill({ json: answer.status }),
  );
  await page.goto("/");
  const failed = formDialog(page, { name: "Caffold update failed" });
  await expect(failed).toContainText(
    "0.18.3 could not start, and 0.18.2 could not be restored. See Settings → About Caffold for details.",
  );
  await failed.getByRole("button", { name: "OK" }).click();

  answer.status = mockCaffoldUpdate({
    version: "0.18.3",
    latestRelease: {
      version: "0.18.3",
      url: "https://github.com/panarch/caffold/releases/tag/v0.18.3",
    },
    lastAttempt: {
      ...ROLLED_BACK_UPDATE.lastAttempt,
      id: "20261004T140000.000Z",
      outcome: "succeeded",
      reason: undefined,
    },
  });
  await page.goto("/settings/about");
  await expect(
    page.locator("caffold-settings-about-page [data-key='last-update'] dd"),
  ).toContainText("Updated to 0.18.3");
  await expect(page.locator("caffold-update-result-dialog caffold-form-dialog")).toBeHidden();
});

test("suppresses the first install but presents a later replacement", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installServiceWorkerFixture(page, { controlled: false });
  await page.goto("/");
  await waitForServiceWorkerRegistration(page);

  await triggerServiceWorkerActivation(page, "first-build");

  await expect(formDialog(page, { name: "Caffold update ready" })).toBeHidden();
  await expect(page.locator("caffold-settings-about-page")).not.toContainText(
    "Prepared update",
  );

  await triggerServiceWorkerActivation(page, "replacement-build");
  await expect(formDialog(page, { name: "Caffold update ready" })).toBeVisible();
});

test("discovers a replacement while the current UI remains open", { tag: "@server-changes" }, async ({ page }) => {
  await installServiceWorkerFixture(page, { controlled: true });
  await page.goto("/");
  await waitForServiceWorkerRegistration(page);
  await expect.poll(() => serviceWorkerUpdateState(page)).toBe("settled");
  const previousUpdateCalls = await serviceWorkerUpdateCalls(page);

  await publishServiceWorkerReplacement(page, "replacement-build");
  await expect(formDialog(page, { name: "Caffold update ready" })).toBeHidden();

  await triggerVisibleServiceWorkerUpdateCheck(page);

  await expect.poll(() => serviceWorkerUpdateCalls(page)).toBeGreaterThan(
    previousUpdateCalls,
  );
  await expect(formDialog(page, { name: "Caffold update ready" })).toBeVisible();
});

test("rechecks the worker and server diagnostics when About opens", { tag: "@server-changes" }, async ({
  page,
}) => {
  let healthBuildId = "server-build-a";
  let healthRequests = 0;
  await page.route(/\/api\/server\/bootstrap(?:\?|$)/, (route) => {
    healthRequests += 1;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        status: "ok",
        buildId: healthBuildId,
        buildLabel: healthBuildId,
        buildNumber: "1",
        serverName: "Caffold test server",
        root: "/",
        initialPath: "",
        homePath: "",
        maxFileBytes: 1_048_576,
      }),
    });
  });
  await installServiceWorkerFixture(page, { controlled: true });
  await page.goto("/");
  await waitForServiceWorkerRegistration(page);
  await expect.poll(() => healthRequests).toBe(1);
  const previousUpdateCalls = await serviceWorkerUpdateCalls(page);

  healthBuildId = "server-build-b";
  await publishServiceWorkerReplacement(page, "server-build-b");
  await openAboutWithoutReload(page);

  await expect.poll(() => healthRequests).toBe(2);
  await expect.poll(() => serviceWorkerUpdateCalls(page)).toBeGreaterThan(
    previousUpdateCalls,
  );
  const about = page.locator("caffold-settings-about-page");
  await expect(about).toContainText("server-build-b");
  await expect(about).toContainText("Prepared update");
  await expect(about).toContainText("Update ready");
  await expect(
    about.getByRole("button", { name: "Reload to update" }),
  ).toBeVisible();
  const diagnostics = await about.evaluate((page) => page.diagnosticsText());
  expect(diagnostics).toContain("Status: Update ready");
  expect(diagnostics).toContain("Update handoff: idle");
  expect(diagnostics).toContain("Update target: none");
  expect(diagnostics).toContain("Service Worker controller: none");
  expect(diagnostics).toContain("Service Worker active: server-build-b");
  expect(diagnostics).toContain("Update navigation attempts: 0");
  await expect(formDialog(page, { name: "Caffold update ready" })).toBeVisible();
  await expect(page.locator("caffold-build-mismatch-alert")).toBeHidden();
});

test("ignores presses outside the ready dialog but accepts Escape as Later", { tag: ["@desktop", "@foldable", "@webkit"] }, async ({
  page,
  hasTouch,
}) => {
  await installServiceWorkerFixture(page, { controlled: true });
  await page.goto("/");
  await waitForServiceWorkerRegistration(page);
  await openAboutWithoutReload(page);
  const opener = page.getByRole("button", { name: "Copy diagnostics" });
  await opener.focus();
  await expect(opener).toBeFocused();

  await prepareWaitingServiceWorker(page, "replacement-build");
  const dialog = formDialog(page, { name: "Caffold update ready" });
  await expect(formDialogWindow(dialog)).toBeFocused();
  const decisions = await page.locator("caffold-update-dialog").evaluateHandle((host) => {
    const events = [];
    for (const type of ["caffold:update-later", "caffold:update-reload"]) {
      host.addEventListener(type, () => events.push(type));
    }
    return events;
  });

  if (hasTouch) await page.touchscreen.tap(4, 4);
  else await page.mouse.click(4, 4);
  await expect(dialog).toBeVisible();
  expect(await decisions.jsonValue()).toEqual([]);

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
  await expect.poll(() => decisions.jsonValue()).toEqual(["caffold:update-later"]);
});

test("keeps a dismissed update available and only reports a settled mismatch", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installServiceWorkerFixture(page, { controlled: true });
  await page.goto("/");
  await waitForServiceWorkerRegistration(page);

  await triggerServiceWorkerActivation(page, "replacement-build");
  await page.locator("caffold-app-shell").evaluate((shell) => {
    shell.updateBuildStatus({
      buildId: "replacement-build",
      buildLabel: "replacement-build",
    });
  });

  const updateDialog = formDialog(page, { name: "Caffold update ready" });
  await expect(updateDialog).toBeVisible();
  await expect(updateDialog).toContainText("keep using the current build");
  await expect(
    updateDialog.locator('[slot="description"] br'),
  ).toHaveCount(1);
  const dialogButtonStyles = await updateDialog.locator("button").evaluateAll((buttons) =>
    buttons.map((button) => {
      const style = getComputedStyle(button);
      return {
        backgroundColor: style.backgroundColor,
        borderColor: style.borderColor,
        color: style.color,
      };
    }),
  );
  const primaryColors = await primaryActionColors(page);
  expect(dialogButtonStyles[0]).not.toEqual(primaryColors);
  expect(dialogButtonStyles[1]).toEqual(primaryColors);
  const dialogBox = await formDialogWindow(updateDialog).boundingBox();
  expect(dialogBox).not.toBeNull();
  expect(dialogBox.x).toBeGreaterThanOrEqual(0);
  expect(dialogBox.x + dialogBox.width).toBeLessThanOrEqual(
    page.viewportSize().width,
  );
  await expect(page.locator("caffold-build-mismatch-alert")).toBeHidden();
  await captureReviewScreenshot(page, testInfo, "pwa-update-ready");

  await updateDialog.getByRole("button", { name: "Later" }).click();
  await expect(updateDialog).toBeHidden();
  await repeatServiceWorkerStateChange(page);
  await expect(updateDialog).toBeHidden();

  // The window keeps its build, so Settings and About say a reload waits.
  const settings = page.locator(
    'caffold-task-workspace-navigation button[data-workspace-mode="settings"]',
  );
  const aboutEntry = page.locator(
    'caffold-settings-navigator-item button[data-settings-section="about"]',
  );
  await expect(settings).toHaveAttribute("data-update-available", "");
  await expect(settings).toHaveAttribute("aria-label", "Settings — reload to update");
  // A phone shows New Task alone here, without the workspace navigation.
  if (await settings.isVisible()) {
    await expect.poll(() => workspaceTargets(page, "workspace:mode:"))
      .toContainEqual(["settings", "Settings — reload to update"]);
  }

  // The Settings list names the waiting reload first and opens About from it.
  await page.locator("caffold-app-shell").evaluate((shell) => {
    shell.navigateToRoute({ kind: "settings", section: "" });
  });
  const updateEntry = page.locator(
    "caffold-settings-navigator-item button[data-settings-update]",
  );
  await expect(updateEntry).toHaveText("Caffold update ready");
  await expect(updateEntry).toHaveAttribute("data-update-available", "");
  await updateEntry.click();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/settings/about");
  await expect(aboutEntry).toHaveAttribute("data-update-available", "");
  await expect(aboutEntry).toHaveAttribute(
    "aria-label",
    "About Caffold — reload to update",
  );
  const about = page.locator("caffold-settings-about-page");
  await expect(about).toBeVisible();
  await expect(about).toContainText("Prepared update");
  await expect(about).toContainText("Ready");

  // Updates offers the reload; This window keeps only its facts.
  const updates = about.locator("caffold-settings-action-card");
  await expect(updates.locator("[data-updates-summary]")).toHaveText(
    "A new build of Caffold is ready. Reload to use it.",
  );
  await expect(
    updates.getByRole("button", { name: "Reload to update" }),
  ).toBeVisible();
  await expect(about.locator(".settings-about-actions button")).toHaveText([
    "Copy diagnostics",
  ]);
  const aboutReloadColors = await about
    .getByRole("button", { name: "Reload to update" })
    .evaluate((button) => {
      const style = getComputedStyle(button);
      return {
        backgroundColor: style.backgroundColor,
        borderColor: style.borderColor,
        color: style.color,
      };
    });
  expect(aboutReloadColors).toEqual(primaryColors);
  await captureReviewScreenshot(page, testInfo, "pwa-update-about");

  await retireLatestServiceWorker(page);
  await expect(about).not.toContainText("Prepared update");
  await expect(settings).not.toHaveAttribute("data-update-available", "");
  await expect(aboutEntry).not.toHaveAttribute("data-update-available", "");
  await expect(updateEntry).toHaveCount(0);
  await expect(updates.getByRole("button")).toHaveText("Check for Updates");

  await page.locator("caffold-app-shell").evaluate((shell) => {
    shell.updateBuildStatus({
      buildId: "different-server-build",
      buildLabel: "different-server-build",
    });
  });
  await expect.poll(() => serviceWorkerUpdateState(page)).toBe("settled");
  await expect(page.locator("caffold-build-mismatch-alert")).toBeVisible();
  await expect(page.locator("caffold-build-mismatch-alert")).toContainText(
    "different-server-build",
  );
  // The banner tells this one; About has no reload to offer.
  await expect(settings).not.toHaveAttribute("data-update-available", "");
  await captureReviewScreenshot(page, testInfo, "pwa-exceptional-mismatch");
});

test("keeps consecutive server builds inside the update lifecycle", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installServiceWorkerFixture(page, { controlled: true });
  await page.goto("/");
  await waitForServiceWorkerRegistration(page);

  await triggerServiceWorkerActivation(page, "replacement-build-b");
  await page.locator("caffold-app-shell").evaluate((shell) => {
    shell.updateBuildStatus({
      buildId: "replacement-build-b",
      buildLabel: "replacement-build-b",
    });
  });
  const updateDialog = formDialog(page, {
    name: "Caffold update ready",
  });
  await expect(updateDialog).toBeVisible();
  await updateDialog.getByRole("button", { name: "Later" }).click();

  await holdServiceWorkerUpdates(page);
  await publishServiceWorkerReplacement(page, "replacement-build-c");
  await page.locator("caffold-app-shell").evaluate((shell) => {
    shell.updateBuildStatus({
      buildId: "replacement-build-c",
      buildLabel: "replacement-build-c",
    });
  });

  const buildMismatchAlert = page.locator("caffold-build-mismatch-alert");
  await expect
    .poll(() => serviceWorkerUpdateSnapshot(page))
    .toMatchObject({
      state: "ready",
      preparedUpdate: { ready: true, buildId: "replacement-build-b" },
    });
  await expect(buildMismatchAlert).toBeHidden();

  await releaseServiceWorkerUpdates(page);
  await expect
    .poll(() => serviceWorkerUpdateSnapshot(page))
    .toMatchObject({
      state: "ready",
      preparedUpdate: { ready: true, buildId: "replacement-build-c" },
    });
  await expect(buildMismatchAlert).toBeHidden();
  await expect(updateDialog).toBeVisible();
  await openAboutWithoutReload(page);
  await expect(page.locator("caffold-settings-about-page")).toContainText(
    "Update ready",
  );
});

test("defers exceptional mismatch while an update check or install is pending", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installServiceWorkerFixture(page, { controlled: true });
  await page.goto("/");
  await waitForServiceWorkerRegistration(page);

  await holdServiceWorkerUpdates(page);
  await page.locator("caffold-app-shell").evaluate((shell) => {
    shell.updateBuildStatus({
      buildId: "unprepared-server-build",
      buildLabel: "unprepared-server-build",
    });
  });

  const buildMismatchAlert = page.locator("caffold-build-mismatch-alert");
  await expect.poll(() => serviceWorkerUpdateState(page)).toBe("checking");
  await expect(buildMismatchAlert).toBeHidden();

  await releaseServiceWorkerUpdates(page);
  await expect.poll(() => serviceWorkerUpdateState(page)).toBe("settled");
  await expect(buildMismatchAlert).toBeVisible();

  await beginServiceWorkerInstall(page, "unprepared-server-build");
  await expect.poll(() => serviceWorkerUpdateState(page)).toBe("checking");
  await expect(buildMismatchAlert).toBeHidden();

  await failServiceWorkerInstall(page);
  await expect.poll(() => serviceWorkerUpdateState(page)).toBe("settled");
  await expect(buildMismatchAlert).toBeVisible();
});

test("releases update observers while disconnected and restores them once", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installServiceWorkerFixture(page, { controlled: true });
  await page.goto("/");
  await waitForServiceWorkerRegistration(page);
  await holdServiceWorkerUpdates(page);
  await publishServiceWorkerReplacement(page, "replacement-while-disconnected");
  await page.locator("caffold-app-shell").evaluate((shell) => {
    void shell.pwaUpdateLifecycle.checkForUpdate();
  });
  await expect.poll(() => serviceWorkerUpdateState(page)).toBe("checking");
  const updateCallsBeforeDisconnect = await serviceWorkerUpdateCalls(page);

  await page.locator("caffold-app-shell").evaluate((shell) => {
    window.__caffoldDetachedAppShell = shell;
    shell.remove();
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("online"));
  });
  await releaseServiceWorkerUpdates(page);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          Boolean(
            window.__caffoldDetachedAppShell.pwaUpdateLifecycle.runtime
              .updateRequest,
          ),
      ),
    )
    .toBe(false);
  const disconnected = await page.evaluate(() => ({
    observedWorkers:
      window.__caffoldDetachedAppShell.pwaUpdateLifecycle.runtime
        .observedServiceWorkers.size,
    updateIntervalActive:
      window.__caffoldDetachedAppShell.pwaUpdateLifecycle.runtime
        .updateIntervalId !== null,
  }));
  expect(disconnected).toEqual({
    observedWorkers: 0,
    updateIntervalActive: false,
  });
  await page.waitForTimeout(50);
  expect(await serviceWorkerUpdateCalls(page)).toBe(updateCallsBeforeDisconnect);

  await page.evaluate(() => {
    document.body.append(window.__caffoldDetachedAppShell);
  });
  await expect.poll(() => serviceWorkerUpdateCalls(page)).toBeGreaterThan(
    updateCallsBeforeDisconnect,
  );
  await expect
    .poll(() =>
      page.locator("caffold-app-shell").evaluate(
        (shell) => shell.pwaUpdateLifecycle.runtime.updateIntervalId !== null,
      ),
    )
    .toBe(true);
});

test("keeps a prepared cache safe from the current worker's pruning", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installServiceWorkerFixture(page, {
    controlled: true,
    waitingBuildId: "prepared-build",
  });
  await page.goto("/");
  await waitForServiceWorkerRegistration(page);

  const pruneRequests = await page.evaluate(() =>
    window.__caffoldServiceWorkerMessages.filter(
      ({ message }) => message.type === "caffold:prune-shell-caches",
    ),
  );
  expect(pruneRequests).toEqual([]);
});

test("removes a prepared update when its worker becomes unavailable", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installServiceWorkerFixture(page, { controlled: true });
  await page.goto("/");
  await waitForServiceWorkerRegistration(page);

  await triggerServiceWorkerActivation(page, "discarded-build");
  const updateDialog = formDialog(page, {
    name: "Caffold update ready",
  });
  await expect(updateDialog).toBeVisible();

  await retireLatestServiceWorker(page);
  await expect(updateDialog).toBeHidden();
  await expect
    .poll(() =>
      page.locator("caffold-app-shell").evaluate(
        (shell) => shell.pwaUpdateLifecycle.snapshot().preparedUpdate,
      ),
    )
    .toEqual({ ready: false, buildId: null });
  await openAboutWithoutReload(page);
  await expect(page.locator("caffold-settings-about-page")).not.toContainText(
    "Prepared update",
  );
});

test("retains activation through an unowned transition and reloads on controllerchange", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installServiceWorkerFixture(page, { controlled: true });
  await page.goto("/");
  await waitForServiceWorkerRegistration(page);
  await prepareWaitingServiceWorker(page, "replacement-build");
  await expect(formDialog(page, { name: "Caffold update ready" })).toBeVisible();
  await interceptPreparedReloads(page);

  await formDialog(page, { name: "Caffold update ready" })
    .getByRole("button", { name: "Reload" })
    .click();
  await expect.poll(() => serviceWorkerMessageCount(
    page,
    "caffold:activate-prepared-build",
    "replacement-build",
  )).toBe(1);

  await startPreparedServiceWorkerActivation(page, {
    temporarilyUnowned: true,
  });
  const transition = await page.locator("caffold-app-shell").evaluate((shell) => {
    const runtime = shell.pwaUpdateLifecycle.runtime;
    return {
      active: runtime.registration.active,
      handoffNode: runtime.handoffState.node,
      preparedBuildId: runtime.snapshot().preparedUpdate.buildId,
      targetBuildId: runtime.handoffState.targetBuildId,
      waiting: runtime.registration.waiting,
    };
  });
  expect(transition).toEqual({
    active: null,
    handoffNode: "activating",
    preparedBuildId: "replacement-build",
    targetBuildId: "replacement-build",
    waiting: null,
  });

  const pruneRequests = await serviceWorkerMessageCount(
    page,
    "caffold:prune-shell-caches",
  );
  await page.locator("caffold-app-shell").evaluate(async (shell) => {
    await caches.open("caffold-shell-transition-probe");
    await shell.pwaUpdateLifecycle.runtime.pruneShellCachesIfSafe();
  });
  expect(await serviceWorkerMessageCount(
    page,
    "caffold:prune-shell-caches",
  )).toBe(pruneRequests);

  await completePreparedServiceWorkerActivation(page);
  await expect.poll(() => serviceWorkerMessageCount(
    page,
    "caffold:claim-prepared-build",
    "replacement-build",
  )).toBe(1);
  await controlLatestServiceWorker(page);
  await expect.poll(() => preparedReloadCount(page)).toBe(1);

  await controlLatestServiceWorker(page);
  await announceLatestControlled(page);
  expect(await preparedReloadCount(page)).toBe(1);
});

test("uses a differing controlled-message wrapper as a safe fallback hint", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installServiceWorkerFixture(page, { controlled: true });
  await page.goto("/");
  await waitForServiceWorkerRegistration(page);
  await triggerServiceWorkerActivation(page, "replacement-build");
  await interceptPreparedReloads(page);

  await page.locator("caffold-app-shell").evaluate((shell) => {
    shell.pwaUpdateLifecycle.activatePreparedUpdate();
  });
  await expect.poll(() => serviceWorkerMessageCount(
    page,
    "caffold:claim-prepared-build",
    "replacement-build",
  )).toBe(1);

  await controlLatestServiceWorker(page, { dispatch: false });
  await announceLatestControlled(page, { differentSource: true });
  await expect.poll(() => preparedReloadCount(page)).toBe(1);
});

test("reconnect and repeated update requests safely resume one handoff", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installServiceWorkerFixture(page, { controlled: true });
  await page.goto("/");
  await waitForServiceWorkerRegistration(page);
  await triggerServiceWorkerActivation(page, "replacement-build");
  await interceptPreparedReloads(page);

  await page.locator("caffold-app-shell").evaluate((shell) => {
    shell.pwaUpdateLifecycle.activatePreparedUpdate();
    shell.pwaUpdateLifecycle.activatePreparedUpdate();
  });
  await expect.poll(() => serviceWorkerMessageCount(
    page,
    "caffold:claim-prepared-build",
    "replacement-build",
  )).toBe(2);

  await page.locator("caffold-app-shell").evaluate((shell) => {
    window.__caffoldDetachedAppShell = shell;
    shell.remove();
    document.body.append(shell);
  });
  await expect.poll(() => serviceWorkerMessageCount(
    page,
    "caffold:claim-prepared-build",
    "replacement-build",
  )).toBeGreaterThan(2);

  await controlLatestServiceWorker(page);
  await announceLatestControlled(page, { differentSource: true });
  await expect.poll(() => preparedReloadCount(page)).toBe(1);
});

test("retargets an in-flight handoff to the latest prepared build", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installServiceWorkerFixture(page, { controlled: true });
  await page.goto("/");
  await waitForServiceWorkerRegistration(page);
  await prepareWaitingServiceWorker(page, "replacement-build-b");
  await interceptPreparedReloads(page);

  await page.locator("caffold-app-shell").evaluate((shell) => {
    shell.pwaUpdateLifecycle.activatePreparedUpdate();
  });
  await startPreparedServiceWorkerActivation(page);
  await completePreparedServiceWorkerActivation(page);
  await expect.poll(() => serviceWorkerMessageCount(
    page,
    "caffold:claim-prepared-build",
    "replacement-build-b",
  )).toBe(1);

  await prepareWaitingServiceWorker(page, "replacement-build-c");
  await expect.poll(() => serviceWorkerMessageCount(
    page,
    "caffold:activate-prepared-build",
    "replacement-build-c",
  )).toBe(1);
  await expect.poll(() => page.locator("caffold-app-shell").evaluate(
    (shell) => shell.pwaUpdateLifecycle.runtime.handoffState.targetBuildId,
  )).toBe("replacement-build-c");

  await startPreparedServiceWorkerActivation(page, {
    preservePreviousActive: true,
  });
  await expect.poll(() => page.locator("caffold-app-shell").evaluate(
    (shell) => shell.pwaUpdateLifecycle.runtime.handoffState.targetBuildId,
  )).toBe("replacement-build-c");

  await controlServiceWorker(page, "replacement-build-b");
  expect(await preparedReloadCount(page)).toBe(0);

  await completePreparedServiceWorkerActivation(page);
  await expect.poll(() => serviceWorkerMessageCount(
    page,
    "caffold:claim-prepared-build",
    "replacement-build-c",
  )).toBe(1);
  await controlServiceWorker(page, "replacement-build-c");
  await expect.poll(() => preparedReloadCount(page)).toBe(1);
});

test("routes dialog and About reload intents through the app shell", { tag: "@server-changes" }, async ({ page }) => {
  await installServiceWorkerFixture(page, { controlled: true });
  await page.goto("/");
  await waitForServiceWorkerRegistration(page);
  await page.locator("caffold-app-shell").evaluate((shell) => {
    window.__caffoldReloadRequests = 0;
    shell.pwaUpdateLifecycle.activatePreparedUpdate = () => {
      window.__caffoldReloadRequests += 1;
    };
  });

  await waitForInitialRoute(page);
  await waitForActionHintTarget(page, "Show folders");
  await page.locator(".task-workspace-surface").focus();
  await page.keyboard.press("f");
  const backgroundHint = page.locator(
    "caffold-action-hint-dialog > dialog:modal",
  );
  await expect(backgroundHint).toBeVisible();

  await triggerServiceWorkerActivation(page, "replacement-build");
  const updateDialog = formDialog(page, { name: "Caffold update ready" });
  await expect(backgroundHint).toBeHidden();
  await expect(page.locator("caffold-app-shell")).toHaveAttribute(
    "data-action-hint-last-exit",
    "interaction-owner",
  );
  await expect(updateDialog.getByRole("button", { name: "Reload" }))
    .toBeVisible();
  await expect(updateDialog.getByRole("button", { name: "Later" }))
    .toBeVisible();

  await page.keyboard.press("f");
  const updateHint = page.locator("caffold-action-hint-dialog > dialog:modal");
  await expect(updateHint).toBeVisible();
  await expect(updateHint.locator("button[data-action-hint-code]")).toHaveCount(2);
  await expect(updateHint.getByRole("button", { name: / — Later$/ })).toBeVisible();
  const reloadCode = await updateHint.getByRole("button", {
    name: / — Reload to update$/,
  }).getAttribute("data-action-hint-code");
  expect(reloadCode).toBeTruthy();
  await page.keyboard.type(reloadCode.toLowerCase());
  await expect.poll(() => reloadRequests(page)).toBe(1);
  await expect(updateDialog).toBeVisible();

  await triggerServiceWorkerActivation(page, "next-replacement-build");
  await expect(updateDialog.getByRole("button", { name: "Later" }))
    .toBeVisible();
  await page.keyboard.press("f");
  const laterCode = await updateHint.getByRole("button", {
    name: / — Later$/,
  }).getAttribute("data-action-hint-code");
  expect(laterCode).toBeTruthy();
  await page.keyboard.type(laterCode.toLowerCase());
  await expect(updateDialog).toBeHidden();

  await openAboutWithoutReload(page);
  await page
    .locator("caffold-settings-about-page")
    .getByRole("button", { name: "Reload to update" })
    .click();
  await expect.poll(() => reloadRequests(page)).toBe(2);
});

test("keeps update progress and retry visible across the dialog and About", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  await installServiceWorkerFixture(page, { controlled: true });
  await page.goto("/");
  await waitForServiceWorkerRegistration(page);
  await openAboutWithoutReload(page);
  const about = page.locator("caffold-settings-about-page");
  await waitForInitialRoute(page);
  const opener = about.getByRole("button", { name: "Copy diagnostics" });
  await opener.focus();
  await expect(opener).toBeFocused();

  // Pause at a known instant so a slow browser still sees each button state.
  await page.clock.install();
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 60_000));
  await prepareWaitingServiceWorker(page, "held-update");
  const dialog = page.locator("caffold-update-dialog caffold-form-dialog");
  await expect(formDialogWindow(dialog)).toBeFocused();

  await dialog.getByRole("button", { name: "Reload to update" }).click();
  await expect(dialog.getByRole("button", { name: "Applying update" })).toBeDisabled();
  await expect(formDialogWindow(dialog)).toBeFocused();
  await expect(dialog.getByRole("status")).toContainText("reload automatically");
  const spinner = dialog.locator("button[aria-busy=true] svg");
  await expect(spinner).toHaveCSS("animation-name", "caffold-busy-spin");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(spinner).toHaveCSS("animation-name", "none");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await captureReviewScreenshot(page, testInfo, "pwa-applying-dialog");

  // Language changes must also reach an already open modal.
  await page.evaluate(async () => {
    const { applyDisplayLocale } = await import("/assets/localization.js");
    applyDisplayLocale("ko");
  });
  await expect(dialog.getByRole("button", { name: "업데이트 적용 중" })).toBeDisabled();

  const retry = dialog.getByRole("button", { name: "다시 시도" });
  await page.clock.runFor(4_999);
  await expect(dialog.getByRole("button", { name: "업데이트 적용 중" })).toBeDisabled();
  await page.clock.runFor(1);
  await expect(retry).toBeEnabled();
  await expect(dialog.getByRole("status")).toContainText("평소보다 오래");
  await expect(formDialogWindow(dialog)).toBeFocused();
  await captureReviewScreenshot(page, testInfo, "pwa-delayed-dialog");

  await page.keyboard.press("f");
  const hints = page.locator("caffold-action-hint-dialog > dialog:modal");
  await expect(hints.getByRole("button", { name: / — 다시 시도$/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(hints).toBeHidden();

  await retry.click();
  await expect(dialog.getByRole("button", { name: "업데이트 적용 중" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(about.locator('[data-action="copy-diagnostics"]')).toBeFocused();
  await expect(about.getByRole("button", { name: "업데이트 적용 중" })).toBeDisabled();
  await expect(about.locator("[data-updates-summary]")).toContainText("자동으로 새로고침");
  await expect(about.locator("button[aria-busy=true] svg")).toHaveCSS("animation-name", "caffold-busy-spin");
  await expect(about.locator('[data-key="status"] dd')).toHaveText("업데이트 적용 중");
  await captureReviewScreenshot(page, testInfo, "pwa-applying-about");

  const scroll = about.locator(".settings-content-scroll");
  const before = await scroll.evaluate(el => el.scrollTop);
  await page.clock.runFor(5_000);
  await expect(about.getByRole("button", { name: "다시 시도" })).toBeEnabled();
  expect(await scroll.evaluate(el => el.scrollTop)).toBe(before);
  await expect(about.locator("[data-updates-summary]")).toContainText("평소보다 오래");
  await expect(about).toContainText("업데이트 지연 중");
  await captureReviewScreenshot(page, testInfo, "pwa-delayed-about");
  expect(await serviceWorkerMessageCount(page, "caffold:activate-prepared-build")).toBe(2);
  expect(await serviceWorkerMessageCount(page, "caffold:get-update-work")).toBe(1);

  await retireLatestServiceWorker(page);
  await expect(about).not.toContainText("업데이트 지연 중");
  await prepareWaitingServiceWorker(page, "next-update");
  await expect(dialog.getByRole("button", { name: "새로고침하여 업데이트" })).toBeEnabled();

  await page.evaluate(async () => {
    const { applyDisplayLocale } = await import("/assets/localization.js");
    applyDisplayLocale("ar");
  });
  await expect(dialog.getByRole("button", { name: "إعادة تحميل للتحديث" })).toBeEnabled();
  await expect(dialog).toHaveCSS("direction", "rtl");
  for (const controls of [dialog.locator("button"), about.locator("caffold-settings-action-card button")]) {
    expect(await controls.evaluateAll(buttons => buttons.every(button => {
      const bounds = button.getBoundingClientRect();
      // The touch target extends beyond the visual box. Measure its text.
      const range = document.createRange();
      const text = Array.from(button.childNodes).find(node =>
        node.nodeType === Node.TEXT_NODE && node.textContent.trim(),
      );
      range.selectNodeContents(text);
      const label = range.getBoundingClientRect();
      return bounds.left >= 0 && bounds.right <= innerWidth &&
        label.left >= bounds.left && label.right <= bounds.right &&
        label.top >= bounds.top && label.bottom <= bounds.bottom;
    }))).toBe(true);
  }
});

test("copies a delayed worker handoff after the replacement document opens", { tag: "@server-changes" }, async ({
  page, context,
}, testInfo) => {
  test.setTimeout(60_000);
  const fixture = await startBuildLifecycleServer(testInfo.project.use.baseURL, { gateActivation: false });
  try {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: fixture.origin });
    await page.goto(fixture.origin);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await waitForInitialRoute(page);
    await expect.poll(() => serviceWorkerDiagnostics(page)).toMatchObject({ controllerBuildId: "browser-build-a" });
    await openAboutWithoutReload(page);
    fixture.setBuild("browser-build-b", 2);
    await page.locator("caffold-app-shell").evaluate(shell => shell.pwaUpdateLifecycle.checkForUpdate());
    const dialog = formDialog(page, { name: "Caffold update ready" });
    await expect(dialog).toBeVisible();

    // Hold a real fetch event at its cache lookup. Chromium owns activation
    // throughout this case, including after the read is released.
    const outgoing = await serviceWorkerTargetForBuild(page, "browser-build-a");
    await outgoing.evaluate(() => {
      const original = Cache.prototype.match;
      Cache.prototype.match = async function(path, options) {
        if (path === "/assets/styles.css") {
          Cache.prototype.match = original;
          await new Promise(resolve => { self.releaseCacheRead = resolve; });
        }
        return original.call(this, path, options);
      };
    });
    await page.evaluate(() => { void fetch("/assets/styles.css?handoff-test"); });
    await expect.poll(() => outgoing.evaluate(() => typeof self.releaseCacheRead)).toBe("function");

    await dialog.getByRole("button", { name: "Reload" }).click();
    const about = page.locator("caffold-settings-about-page");
    await expect.poll(() => about.evaluate(el => el.diagnosticsText()), { timeout: 12_000 }).toMatch(
      /outgoing browser-build-a: .*cache\.match \/assets\/styles\.css \(\d+ ms\)/,
    );
    await expect.poll(() => about.evaluate(el => el.diagnosticsText())).toContain("skipWaiting #1 called");
    const delayed = formDialog(page, { name: "Update delayed" });
    await expect(delayed.getByRole("button", { name: "Try again" })).toBeEnabled();
    await delayed.getByRole("button", { name: "Close" }).click();
    await expect(about.getByRole("button", { name: "Try again" })).toBeEnabled();

    const navigation = page.waitForNavigation({ waitUntil: "domcontentloaded" });
    await outgoing.evaluate(() => self.releaseCacheRead());
    await navigation;
    await waitForInitialRoute(page);
    await expect(about).toContainText("browser-build-b");

    await about.getByRole("button", { name: "Copy diagnostics" }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("target controls document");
    const report = await page.evaluate(() => navigator.clipboard.readText());
    expect(report).toContain("handoff browser-build-a -> browser-build-b (reload)");
    expect(report).toContain("activate #1 (reload)");
    expect(report).toContain("skipWaiting #1 called");
    const elapsed = report.match(/cache\.match \/assets\/styles\.css \((\d+) ms\)/);
    expect(Number(elapsed?.[1])).toBeGreaterThanOrEqual(5_000);
    expect(report).not.toContain("handoff-test");
  } finally {
    await fixture.close();
  }
});

test("startup of the notification destination releases the update while openWindow is pending", { tag: "@server-changes" }, async ({
  page, context,
}, testInfo) => {
  test.setTimeout(60_000);
  const fixture = await startBuildLifecycleServer(testInfo.project.use.baseURL, { gateActivation: false });
  try {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: fixture.origin });
    await page.goto(fixture.origin);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await waitForInitialRoute(page);
    await expect.poll(() => serviceWorkerDiagnostics(page)).toMatchObject({ controllerBuildId: "browser-build-a" });
    await openAboutWithoutReload(page);

    // A real message extends the worker lifetime for the synthetic click.
    // Supply only the missing window and the never-settling API result.
    const outgoing = await serviceWorkerTargetForBuild(page, "browser-build-a");
    await outgoing.evaluate(() => {
      self.addEventListener("message", function inject(event) {
        if (event.data !== "test-notification") return;
        self.removeEventListener("message", inject);
        const original = self.clients.matchAll;
        self.clients.matchAll = async () => {
          self.clients.matchAll = original;
          return [];
        };
        self.clients.openWindow = route => {
          event.ports[0].postMessage(route);
          return new Promise(() => {});
        };
        const click = new Event("notificationclick");
        self.dispatchEvent(Object.assign(click, {
          notification: { data: { route: "/tasks/test-destination" }, close() {} },
          waitUntil: work => event.waitUntil(work),
        }));
      });
    });
    const route = await page.evaluate(() => new Promise(resolve => {
      const channel = new MessageChannel();
      channel.port1.onmessage = ({ data }) => resolve(data);
      navigator.serviceWorker.controller.postMessage("test-notification", [channel.port2]);
    }));
    expect(route).toBe("/tasks/test-destination");

    // Start the destination under A. Gate just its confirmation so that
    // unrelated resource fetches cannot determine when A becomes idle.
    const destination = await context.newPage();
    await installBrowserDefaults(destination);
    await installAgentCatalog(destination);
    await destination.addInitScript(() => {
      const send = ServiceWorker.prototype.postMessage;
      ServiceWorker.prototype.postMessage = function (message, ...args) {
        if (message?.type !== "caffold:startup-ready") return send.call(this, message, ...args);
        ServiceWorker.prototype.postMessage = send;
        window.startupState = document.readyState;
        window.sendStartup = () => send.call(this, message, ...args);
      };
    });

    await destination.goto(fixture.origin + route);
    await expect.poll(() => destination.evaluate(() => ({
      ready: document.readyState,
      state: window.startupState,
      phase: document.querySelector("#app-startup")?.dataset.phase,
    }))).toEqual({ ready: "complete", state: "complete", phase: "ready" });

    await page.bringToFront();
    fixture.setBuild("browser-build-b", 2);
    await page.locator("caffold-app-shell").evaluate(shell => shell.pwaUpdateLifecycle.checkForUpdate());
    await formDialog(page, { name: "Caffold update ready" }).getByRole("button", { name: "Reload" }).click();
    const delayed = formDialog(page, { name: "Update delayed" });
    await expect(delayed.getByRole("button", { name: "Try again" })).toBeEnabled();
    const about = page.locator("caffold-settings-about-page");
    await expect.poll(() => about.evaluate(el => el.diagnosticsText())).toContain("skipWaiting #1 called");
    await expect.poll(() => about.evaluate(el => el.diagnosticsText())).toContain("openWindow pending");
    expect(await serviceWorkerDiagnostics(page)).toMatchObject({
      controllerBuildId: "browser-build-a",
      readyBuildId: "browser-build-b",
      readyIsWaiting: true,
      waitingState: "installed",
      navigationAttemptCount: 0,
    });

    // Keep the original document alive to check takeover before reload
    // resets its handoff state and navigation count.
    const documentBuild = page.locator('meta[name="caffold-test-build"]');
    await expect(documentBuild).toHaveAttribute("content", "browser-build-a");
    await deferUpdateNavigation(page);

    await test.step("destination startup releases the notification wait", async () => {
      await destination.evaluate(() => window.sendStartup());
      await expect.poll(() => page.evaluate(async () => {
        const cache = await caches.open("caffold-notification-diagnostics");
        return (await cache.match("/.caffold/notification-open"))?.text();
      })).toContain("wait: document startup");
    });

    await test.step("build B controls the original document and requests one reload", async () => {
      await expect.poll(() => serviceWorkerDiagnostics(page)).toMatchObject({
        controllerBuildId: "browser-build-b",
        activeState: "activated",
        activeIsController: true,
        handoffNode: "applying",
        navigationAttemptCount: 1,
      });
    });

    await test.step("the original window reloads About on build B", async () => {
      await releaseDeferredUpdateNavigation(page);
      await expect(documentBuild).toHaveAttribute("content", "browser-build-b");
      await waitForInitialRoute(page);
      await expect(page).toHaveURL(fixture.origin + "/settings/about");
      await expect(about.locator('[data-key="ui-build"] dd')).toHaveText("browser-build-b");
      await expect.poll(() => serviceWorkerDiagnostics(page)).toMatchObject({
        controllerBuildId: "browser-build-b",
        activeState: "activated",
        activeIsController: true,
      });
    });

    await about.getByRole("button", { name: "Copy diagnostics" }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("wait: document startup");
    const report = await page.evaluate(() => navigator.clipboard.readText());
    expect(report).toMatch(/candidates=0, openWindow \+\d+ms, navigation \+\d+ms, delayed handoff \+\d+ms, wait: document startup \+\d+ms, API: unobserved/);
    expect(report).not.toContain("test-destination");
    expect(report.match(/reload document/g)).toHaveLength(1);
    expect(report).toContain("target controls document");
    expect(await page.evaluate(async () => {
      const cache = await caches.open("caffold-notification-diagnostics");
      return (await cache.keys()).length;
    })).toBe(1);
    await destination.close();
  } finally {
    await fixture.close();
  }
});

test("records a silent older controller once and distinguishes resume and online activation requests", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installServiceWorkerFixture(page, { controlled: true });
  await page.goto("/");
  await waitForServiceWorkerRegistration(page);
  await openAboutWithoutReload(page);
  await prepareWaitingServiceWorker(page, "older-worker");

  await formDialog(page, { name: "Caffold update ready" }).getByRole("button", { name: "Reload" }).click();
  await expect.poll(() => serviceWorkerMessageCount(page, "caffold:activate-prepared-build")).toBe(1);
  await page.evaluate(() => document.dispatchEvent(new Event("resume")));
  await expect.poll(() => serviceWorkerMessageCount(page, "caffold:activate-prepared-build")).toBe(2);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  const about = page.locator("caffold-settings-about-page");
  await expect.poll(() => about.evaluate(el => el.diagnosticsText()), { timeout: 12_000 }).toContain("outgoing worker: no reply");

  const delayed = formDialog(page, { name: "Update delayed" });
  await delayed.getByRole("button", { name: "Close" }).click();
  await about.getByRole("button", { name: "Try again" }).click();
  await expect(about.getByRole("button", { name: "Applying update" })).toBeDisabled();
  await expect.poll(() => serviceWorkerMessageCount(page, "caffold:activate-prepared-build")).toBe(4);

  const report = await about.evaluate(el => el.diagnosticsText());
  expect(report).toContain("activate #1 (reload)");
  expect(report).toContain("recheck (resume)");
  expect(report).toContain("activate #2 (resume)");
  expect(report).toContain("recheck (online)");
  expect(report).toContain("activate #3 (online)");
  expect(report).toContain("request (reload)");
  expect(report).toContain("activate #4 (reload)");
  expect(report).toContain("confirmation not observed");
  expect(report).not.toContain("skipWaiting #");
  expect(await serviceWorkerMessageCount(page, "caffold:get-update-work")).toBe(1);
});

test("prepares and reloads the latest consecutive replacement through the real browser lifecycle", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  const fixture = await startBuildLifecycleServer(testInfo.project.use.baseURL);
  try {
    await page.goto(fixture.origin);
    await page.evaluate(() => navigator.serviceWorker.ready);

    const fallback = await page.evaluate(async () => {
      const cache = await caches.open("caffold-shell-browser-build-a");
      return (await cache.match("/")).text();
    });
    expect(fallback).toContain('id="key"');
    expect(fallback).not.toContain("/assets/app.js");
    expect(fallback).not.toContain("caffold-server-icon");

    await expect(formDialog(page, { name: "Caffold update ready" })).toBeHidden();
    await page.reload();
    await waitForInitialRoute(page);
    await expect.poll(() => activeControllerState(page)).toBe("activated");
    await expect(page.locator('meta[name="caffold-test-build"]')).toHaveAttribute(
      "content",
      "browser-build-a",
    );

    await openAboutWithoutReload(page);
    const about = page.locator("caffold-settings-about-page");
    await expect(about).toContainText("browser-build-a");

    fixture.setBuild("browser-build-b", 2);
    // Re-enter About: asking for the already-active route is not a new read.
    await page.locator("caffold-app-shell").evaluate((shell) => {
      shell.navigateToRoute({ kind: "settings", section: "appearance" });
    });
    await openAboutWithoutReload(page);

    const updateDialog = formDialog(page, {
      name: "Caffold update ready",
    });
    await expect(about).toContainText("browser-build-b");
    await expect.poll(() => shellCacheKeys(page), { timeout: 20_000 }).toEqual(
      expect.arrayContaining([
        "caffold-shell-browser-build-a",
        "caffold-shell-browser-build-b",
      ]),
    );
    await expect.poll(() => cachedShellBuild(page, "browser-build-b")).toBe(
      "browser-build-b",
    );
    await expect.poll(() => fetchedShellBuild(page)).toBe("browser-build-a");
    await expect.poll(() => serviceWorkerDiagnostics(page)).toMatchObject({
      activeState: "activated",
      controllerState: "activated",
      activeIsController: true,
      activeIsFirstInstallation: false,
      waitingState: "installed",
      readyIsWaiting: true,
      ready: true,
    });
    await expect(updateDialog).toBeVisible();
    await expect(about).toContainText("Prepared update");
    await expect(about).toContainText("Update ready");
    await expect(page.locator("caffold-build-mismatch-alert")).toBeHidden();

    const readyLayout = await appShellLayout(page);
    expect(readyLayout).toEqual({
      mainBottom: readyLayout.viewportHeight,
      position: "fixed",
      shellBottom: readyLayout.viewportHeight,
      shellTop: 0,
      viewportHeight: readyLayout.viewportHeight,
    });

    await updateDialog.getByRole("button", { name: "Later" }).click();
    await expect(updateDialog).toBeHidden();

    fixture.setBuild("browser-build-c", 3);
    await page.locator("caffold-app-shell").evaluate((shell) => {
      shell.navigateToRoute({ kind: "settings", section: "appearance" });
    });
    await openAboutWithoutReload(page);
    await expect(about).toContainText("browser-build-c");
    await expect(page.locator("caffold-build-mismatch-alert")).toBeHidden();
    await expect.poll(() => shellCacheKeys(page), { timeout: 20_000 }).toEqual(
      expect.arrayContaining(["caffold-shell-browser-build-c"]),
    );
    await expect.poll(() => cachedShellBuild(page, "browser-build-c")).toBe(
      "browser-build-c",
    );
    await expect.poll(() => serviceWorkerDiagnostics(page)).toMatchObject({
      lifecycleState: "ready",
      readyBuildId: "browser-build-c",
      readyIsWaiting: true,
    });
    await expect(updateDialog).toBeVisible();
    await expect(about).toContainText("Update ready");
    await expect(page.locator("caffold-build-mismatch-alert")).toBeHidden();

    await updateDialog.getByRole("button", { name: "Later" }).click();
    await expect(updateDialog).toBeHidden();
    // Settings and About Caffold also name a waiting reload; only one control
    // performs it.
    await expect(
      page.getByRole("button", { name: "Reload to update", exact: true }),
    ).toHaveCount(1);
    await captureReviewScreenshot(page, testInfo, "pwa-update-about-latest-ready");

    await deferUpdateNavigation(page);
    await armWaitingServiceWorkerActivation(page, "browser-build-c");
    await about.getByRole("button", { name: "Reload to update" }).click();
    await expectWaitingServiceWorkerActivationRequest(
      page,
      "browser-build-c",
    );
    await expect.poll(() => serviceWorkerDiagnostics(page)).toMatchObject({
      targetBuildId: "browser-build-c",
    });
    await releaseWaitingServiceWorkerActivation(page, "browser-build-c");
    await expect.poll(() => reconcileServiceWorkerDiagnostics(page)).toMatchObject({
      controllerBuildId: "browser-build-c",
      handoffNode: "applying",
      navigationAttemptCount: 1,
      targetBuildId: "browser-build-c",
    });

    const navigation = page.waitForNavigation({ waitUntil: "domcontentloaded" });
    await releaseDeferredUpdateNavigation(page);
    const navigationResponse = await navigation;
    expect(navigationResponse.headers()["x-caffold-test-build"]).toBe(
      "browser-build-c",
    );

    await expect(page.locator('meta[name="caffold-test-build"]')).toHaveAttribute(
      "content",
      "browser-build-c",
    );
    const startup = page.locator("#app-startup");
    await expect(startup).toBeHidden();
    const cachedScripts = await page.evaluate(() => {
      const assets = `${location.origin}/assets/`;
      return new Set(performance.getEntriesByType("resource")
        .filter(({ name, workerStart }) => workerStart && name.startsWith(assets) && /\.m?js$/.test(name))
        .map(({ name }) => name)).size;
    });
    expect(cachedScripts).toBeGreaterThan(1);
    await expect(startup.locator("progress")).toHaveAttribute("max", String(cachedScripts));
    await expect(page.locator("caffold-settings-about-page")).toContainText(
      "browser-build-c",
    );
    await expect(page.locator("caffold-settings-about-page")).toContainText("Current");
    await expect(page.locator("caffold-settings-about-page")).not.toContainText(
      "Prepared update",
    );
    await expect(page.locator("caffold-build-mismatch-alert")).toBeHidden();
    await expect(updateDialog).toBeHidden();
    const updatedLayout = await appShellLayout(page);
    expect(updatedLayout).toEqual({
      mainBottom: updatedLayout.viewportHeight,
      position: "fixed",
      shellBottom: updatedLayout.viewportHeight,
      shellTop: 0,
      viewportHeight: updatedLayout.viewportHeight,
    });
    await expect.poll(() => shellCacheKeys(page)).not.toContain(
      "caffold-shell-browser-build-a",
    );

    await page.reload();
    await expect(page.locator('meta[name="caffold-test-build"]')).toHaveAttribute(
      "content",
      "browser-build-c",
    );
    await expect(page.locator("caffold-build-mismatch-alert")).toBeHidden();
    await expect(updateDialog).toBeHidden();
  } finally {
    await fixture.close();
  }
});

test("fills a replacement from the current build's cache after the browser dropped its copies", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  const fixture = await startBuildLifecycleServer(testInfo.project.use.baseURL);
  try {
    await page.goto(fixture.origin);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await waitForInitialRoute(page);
    await expect.poll(() => activeControllerState(page)).toBe("activated");

    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.clearBrowserCache");
    fixture.takeFileRequests();
    fixture.setBuild("browser-build-b", 2);
    await openAboutWithoutReload(page);
    await expect.poll(() => serviceWorkerDiagnostics(page), { timeout: 20_000 }).toMatchObject({
      waitingState: "installed",
    });
    await expect.poll(() => cachedShellBuild(page, "browser-build-b")).toBe(
      "browser-build-b",
    );

    const shellPaths = new Set(appShellAssets);
    const filled = fixture.takeFileRequests().filter(({ path }) => shellPaths.has(path));
    expect(filled.map(({ path }) => path).sort()).toEqual([...shellPaths].sort());
    // Only the files that carry no tag are downloaded again.
    expect(
      filled.filter(({ status }) => status !== 304).map(({ path }) => path).sort(),
    ).toEqual(["/", "/assets/build-info.js"]);
    expect(
      filled.filter(({ status }) => status === 304).every(({ ifNoneMatch }) => ifNoneMatch),
    ).toBe(true);

    const font = "/assets/fonts/GeistSans-Variable.woff2";
    const copiedBytes = await page.evaluate(async (path) => {
      const cache = await caches.open("caffold-shell-browser-build-b");
      return (await (await cache.match(path)).arrayBuffer()).byteLength;
    }, font);
    const served = await page.request.get(new URL(font, testInfo.project.use.baseURL).href);
    expect(copiedBytes).toBe((await served.body()).byteLength);
  } finally {
    await fixture.close();
  }
});

test("reloads through controllerchange without a custom acknowledgement or loop", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  const fixture = await startBuildLifecycleServer(testInfo.project.use.baseURL);
  try {
    await page.goto(fixture.origin);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await waitForInitialRoute(page);
    await expect.poll(() => activeControllerState(page)).toBe("activated");
    await expect(page.locator('meta[name="caffold-test-build"]')).toHaveAttribute(
      "content",
      "browser-build-a",
    );

    await page.evaluate(() => {
      sessionStorage.setItem("caffold-controlled-message-count", "0");
      navigator.serviceWorker.addEventListener("message", (event) => {
        if (event.data?.type === "caffold:update-controlled") {
          const count = Number(
            sessionStorage.getItem("caffold-controlled-message-count") ?? "0",
          );
          sessionStorage.setItem(
            "caffold-controlled-message-count",
            String(count + 1),
          );
        }
      });
    });

    fixture.setBuild("browser-build-b", 2, { omitControlledAck: true });
    await page.locator("caffold-app-shell").evaluate(async (shell) => {
      await shell.pwaUpdateLifecycle.checkForUpdate();
    });

    const updateDialog = formDialog(page, {
      name: "Caffold update ready",
    });
    await expect(updateDialog).toBeVisible();
    await deferUpdateNavigation(page);
    await armWaitingServiceWorkerActivation(page, "browser-build-b");
    await updateDialog.getByRole("button", { name: "Reload" }).click();
    await expectWaitingServiceWorkerActivationRequest(
      page,
      "browser-build-b",
    );
    await expect.poll(() => serviceWorkerDiagnostics(page)).toMatchObject({
      targetBuildId: "browser-build-b",
    });
    await releaseWaitingServiceWorkerActivation(page, "browser-build-b");
    await expect.poll(() => reconcileServiceWorkerDiagnostics(page)).toMatchObject({
      controllerBuildId: "browser-build-b",
      handoffNode: "applying",
      navigationAttemptCount: 1,
      targetBuildId: "browser-build-b",
    });

    const navigation = page.waitForNavigation({ waitUntil: "domcontentloaded" });
    await releaseDeferredUpdateNavigation(page);
    const navigationResponse = await navigation;
    expect(navigationResponse.headers()["x-caffold-test-build"]).toBe(
      "browser-build-b",
    );
    await expect(page.locator('meta[name="caffold-test-build"]')).toHaveAttribute(
      "content",
      "browser-build-b",
    );
    expect(await page.evaluate(() =>
      sessionStorage.getItem("caffold-controlled-message-count")
    )).toBe("0");
    await expect(page.locator("caffold-build-mismatch-alert")).toBeHidden();
    await expect(updateDialog).toBeHidden();

    await page.reload();
    await expect(page.locator('meta[name="caffold-test-build"]')).toHaveAttribute(
      "content",
      "browser-build-b",
    );
    await expect(page.locator("caffold-build-mismatch-alert")).toBeHidden();
    await expect(updateDialog).toBeHidden();
  } finally {
    await fixture.close();
  }
});

test("recovers when the first controlled-update navigation leaves the old document alive", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  const fixture = await startBuildLifecycleServer(testInfo.project.use.baseURL);
  try {
    await page.goto(fixture.origin);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await waitForInitialRoute(page);
    await expect.poll(() => activeControllerState(page)).toBe("activated");
    await expect(page.locator('meta[name="caffold-test-build"]')).toHaveAttribute(
      "content",
      "browser-build-a",
    );

    fixture.setBuild("browser-build-b", 2, { omitControlledAck: true });
    await page.locator("caffold-app-shell").evaluate(async (shell) => {
      await shell.pwaUpdateLifecycle.checkForUpdate();
      window.__caffoldLostUpdateNavigations = 0;
      shell.pwaUpdateLifecycle.runtime.onReloadReady = () => {
        window.__caffoldLostUpdateNavigations += 1;
      };
    });

    const updateDialog = formDialog(page, {
      name: "Caffold update ready",
    });
    await expect(updateDialog).toBeVisible();
    await armWaitingServiceWorkerActivation(page, "browser-build-b");
    await updateDialog.getByRole("button", { name: "Reload" }).click();
    await expectWaitingServiceWorkerActivationRequest(
      page,
      "browser-build-b",
    );
    await expect.poll(() => page.locator("caffold-app-shell").evaluate(
      (shell) => shell.pwaUpdateLifecycle.runtime.handoffState.targetBuildId,
    )).toBe("browser-build-b");
    await releaseWaitingServiceWorkerActivation(page, "browser-build-b");
    await expect.poll(() => page.locator("caffold-app-shell").evaluate(
      (shell) => {
        const runtime = shell.pwaUpdateLifecycle.runtime;
        return {
          activeBuildId: runtime.serviceWorkerBuildIds.get(
            runtime.registration?.active,
          ) ?? null,
          activeState: runtime.registration?.active?.state ?? null,
          controllerBuildId: runtime.controllerBuildId(),
          handoffNode: runtime.handoffState.node,
          targetBuildId: runtime.handoffState.targetBuildId,
          targetPhase: runtime.handoffState.targetPhase,
          waitingState: runtime.registration?.waiting?.state ?? null,
        };
      },
    )).toEqual({
      activeBuildId: "browser-build-b",
      activeState: "activated",
      controllerBuildId: "browser-build-b",
      handoffNode: "applying",
      targetBuildId: "browser-build-b",
      targetPhase: "controlled",
      waitingState: null,
    });
    await expect.poll(() => page.evaluate(
      () => window.__caffoldLostUpdateNavigations,
    )).toBe(1);

    const stalled = await page.locator("caffold-app-shell").evaluate((shell) => {
      const runtime = shell.pwaUpdateLifecycle.runtime;
      return {
        controllerBuildId: runtime.controllerBuildId(),
        documentBuildId: document
          .querySelector('meta[name="caffold-test-build"]')
          ?.getAttribute("content"),
        handoffNode: runtime.handoffState.node,
        navigationAttemptCount:
          runtime.snapshot().diagnostics.navigationAttemptCount,
        targetBuildId: runtime.handoffState.targetBuildId,
      };
    });
    expect(stalled).toMatchObject({
      controllerBuildId: "browser-build-b",
      documentBuildId: "browser-build-a",
      handoffNode: "applying",
      navigationAttemptCount: 1,
      targetBuildId: "browser-build-b",
    });

    await page.locator("caffold-app-shell").evaluate(async (shell) => {
      document.dispatchEvent(new Event("resume"));
      await shell.pwaUpdateLifecycle.checkForUpdate();
    });
    expect(await page.evaluate(
      () => window.__caffoldLostUpdateNavigations,
    )).toBe(1);

    await page.locator("caffold-app-shell").evaluate((shell) => {
      shell.pwaUpdateLifecycle.runtime.onReloadReady = () =>
        window.location.reload();
    });
    await page.keyboard.press("Escape");
    await openAboutWithoutReload(page);
    const reloadButton = page
      .locator("caffold-settings-about-page")
      .getByRole("button", { name: "Try again" });
    await expect(reloadButton).toBeVisible();
    const navigation = page.waitForNavigation({ waitUntil: "domcontentloaded" });
    await reloadButton.click();
    const navigationResponse = await navigation;

    expect(navigationResponse.headers()["x-caffold-test-build"]).toBe(
      "browser-build-b",
    );
    await expect(page.locator('meta[name="caffold-test-build"]')).toHaveAttribute(
      "content",
      "browser-build-b",
    );
    await expect(updateDialog).toBeHidden();
  } finally {
    await fixture.close();
  }
});

async function installServiceWorkerFixture(
  page,
  { controlled, waitingBuildId = null },
) {
  await page.addInitScript(({ controlled: startsControlled, waitingBuildId }) => {
    class MockServiceWorker extends EventTarget {
      constructor(name, state = "activated") {
        super();
        this.name = name;
        this.state = state;
      }

      postMessage(message) {
        window.__caffoldServiceWorkerMessages.push({
          name: this.name,
          message,
        });
      }

      setState(state) {
        this.state = state;
        this.dispatchEvent(new Event("statechange"));
      }
    }

    class MockServiceWorkerRegistration extends EventTarget {
      constructor(active) {
        super();
        this.active = active;
        this.installing = null;
        this.scope = `${window.location.origin}/`;
        this.updateCalls = 0;
        this.waiting = null;
      }

      async update() {
        this.updateCalls += 1;
        const fixture = window.__caffoldServiceWorkerFixture;
        if (fixture.updatesHeld) {
          await new Promise((resolve) => {
            fixture.heldUpdateResolvers.push(resolve);
          });
        }
        window.__caffoldServiceWorkerFixture.activatePending();
        return this;
      }
    }

    const controller = startsControlled
      ? new MockServiceWorker("current-build")
      : null;
    const registration = new MockServiceWorkerRegistration(controller);
    registration.waiting = waitingBuildId
      ? new MockServiceWorker(waitingBuildId, "installed")
      : null;

    class MockServiceWorkerContainer extends EventTarget {
      constructor(activeController) {
        super();
        this.controller = activeController;
        this.registerCalls = 0;
      }

      async register() {
        this.registerCalls += 1;
        return registration;
      }

      announceReady(worker) {
        const event = new Event("message");
        Object.defineProperties(event, {
          data: {
            value: {
              type: "caffold:update-ready",
              buildId: worker.name,
            },
          },
          source: { value: worker },
        });
        this.dispatchEvent(event);
      }

      announceControlled(worker, { differentSource = false } = {}) {
        const event = new Event("message");
        Object.defineProperties(event, {
          data: {
            value: {
              type: "caffold:update-controlled",
              buildId: worker.name,
            },
          },
          source: {
            value: differentSource
              ? new MockServiceWorker(`${worker.name}-message-wrapper`, worker.state)
              : worker,
          },
        });
        this.dispatchEvent(event);
      }

      setController(worker, { dispatch = true } = {}) {
        this.controller = worker;
        if (dispatch) {
          this.dispatchEvent(new Event("controllerchange"));
        }
      }
    }

    const serviceWorker = new MockServiceWorkerContainer(controller);
    window.__caffoldServiceWorkerMessages = [];
    window.__caffoldServiceWorkerFixture = {
      heldUpdateResolvers: [],
      pendingWorkerName: null,
      updatesHeld: false,
      workersByName: new Map(controller ? [[controller.name, controller]] : []),

      activate(name) {
        const worker = new MockServiceWorker(name, "installing");
        this.workersByName.set(name, worker);
        registration.installing = worker;
        registration.dispatchEvent(new Event("updatefound"));
        registration.active = worker;
        worker.setState("activating");
        serviceWorker.announceReady(worker);
        worker.setState("activated");
        registration.installing = null;
        this.latestWorker = worker;
      },

      prepare(name) {
        const worker = new MockServiceWorker(name, "installing");
        this.workersByName.set(name, worker);
        registration.installing = worker;
        this.latestWorker = worker;
        registration.dispatchEvent(new Event("updatefound"));
        worker.setState("installed");
        registration.installing = null;
        registration.waiting = worker;
        serviceWorker.announceReady(worker);
      },

      startPreparedActivation({
        preservePreviousActive = false,
        temporarilyUnowned = true,
      } = {}) {
        const worker = this.latestWorker;
        if (!worker) {
          return;
        }
        const previousActive = registration.active;
        registration.waiting = null;
        registration.active = temporarilyUnowned
          ? (preservePreviousActive ? previousActive : null)
          : worker;
        worker.setState("activating");
      },

      completePreparedActivation() {
        const worker = this.latestWorker;
        if (!worker) {
          return;
        }
        registration.active = worker;
        worker.setState("activated");
      },

      controlLatest({ dispatch = true } = {}) {
        serviceWorker.setController(this.latestWorker, { dispatch });
      },

      control(name, { dispatch = true } = {}) {
        serviceWorker.setController(this.workersByName.get(name), { dispatch });
      },

      announceLatestControlled({ differentSource = false } = {}) {
        serviceWorker.announceControlled(this.latestWorker, { differentSource });
      },

      beginInstall(name) {
        const worker = new MockServiceWorker(name, "installing");
        registration.installing = worker;
        this.latestWorker = worker;
        registration.dispatchEvent(new Event("updatefound"));
      },

      failInstall() {
        registration.installing?.setState("redundant");
        registration.installing = null;
      },

      holdUpdates() {
        this.updatesHeld = true;
      },

      releaseUpdates() {
        this.updatesHeld = false;
        for (const resolve of this.heldUpdateResolvers.splice(0)) {
          resolve();
        }
      },

      activatePending() {
        if (!this.pendingWorkerName) {
          return;
        }
        const name = this.pendingWorkerName;
        this.pendingWorkerName = null;
        this.activate(name);
      },

      publish(name) {
        this.pendingWorkerName = name;
      },

      repeatStateChange() {
        this.latestWorker?.dispatchEvent(new Event("statechange"));
      },

      retireLatest() {
        registration.active = controller;
        this.latestWorker?.setState("redundant");
      },

      registration,
      serviceWorker,
    };

    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: serviceWorker,
    });
  }, { controlled, waitingBuildId });
}

async function waitForServiceWorkerRegistration(page) {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const fixture = window.__caffoldServiceWorkerFixture;
        const shell = document.querySelector("caffold-app-shell");
        const lifecycle = shell?.pwaUpdateLifecycle?.runtime;
        return Boolean(lifecycle && (
          fixture.serviceWorker.registerCalls === 1 &&
          lifecycle.registration === fixture.registration &&
          lifecycle.updateIntervalId !== null &&
          fixture.registration.updateCalls >= 1 &&
          !lifecycle.updateRequest
        ));
      }),
    )
    .toBe(true);
}

async function triggerServiceWorkerActivation(page, name) {
  await page.evaluate((workerName) => {
    window.__caffoldServiceWorkerFixture.activate(workerName);
  }, name);
}

async function prepareWaitingServiceWorker(page, name) {
  await page.evaluate((workerName) => {
    window.__caffoldServiceWorkerFixture.prepare(workerName);
  }, name);
}

async function startPreparedServiceWorkerActivation(
  page,
  {
    preservePreviousActive = false,
    temporarilyUnowned = true,
  } = {},
) {
  await page.evaluate(({ preservePreviousActive, temporarilyUnowned }) => {
    window.__caffoldServiceWorkerFixture.startPreparedActivation({
      preservePreviousActive,
      temporarilyUnowned,
    });
  }, { preservePreviousActive, temporarilyUnowned });
}

async function completePreparedServiceWorkerActivation(page) {
  await page.evaluate(() => {
    window.__caffoldServiceWorkerFixture.completePreparedActivation();
  });
}

async function controlLatestServiceWorker(page, { dispatch = true } = {}) {
  await page.evaluate(({ dispatch }) => {
    window.__caffoldServiceWorkerFixture.controlLatest({ dispatch });
  }, { dispatch });
}

async function controlServiceWorker(page, name, { dispatch = true } = {}) {
  await page.evaluate(({ dispatch, workerName }) => {
    window.__caffoldServiceWorkerFixture.control(workerName, { dispatch });
  }, { dispatch, workerName: name });
}

async function announceLatestControlled(
  page,
  { differentSource = false } = {},
) {
  await page.evaluate(({ differentSource }) => {
    window.__caffoldServiceWorkerFixture.announceLatestControlled({
      differentSource,
    });
  }, { differentSource });
}

async function repeatServiceWorkerStateChange(page) {
  await page.evaluate(() => {
    window.__caffoldServiceWorkerFixture.repeatStateChange();
  });
}

async function retireLatestServiceWorker(page) {
  await page.evaluate(() => {
    window.__caffoldServiceWorkerFixture.retireLatest();
  });
}

async function beginServiceWorkerInstall(page, name) {
  await page.evaluate((workerName) => {
    window.__caffoldServiceWorkerFixture.beginInstall(workerName);
  }, name);
}

async function failServiceWorkerInstall(page) {
  await page.evaluate(() => {
    window.__caffoldServiceWorkerFixture.failInstall();
  });
}

async function holdServiceWorkerUpdates(page) {
  await page.evaluate(() => {
    window.__caffoldServiceWorkerFixture.holdUpdates();
  });
}

async function releaseServiceWorkerUpdates(page) {
  await page.evaluate(() => {
    window.__caffoldServiceWorkerFixture.releaseUpdates();
  });
}

async function publishServiceWorkerReplacement(page, name) {
  await page.evaluate((workerName) => {
    window.__caffoldServiceWorkerFixture.publish(workerName);
  }, name);
}

async function triggerVisibleServiceWorkerUpdateCheck(page) {
  await page.evaluate(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

async function serviceWorkerUpdateCalls(page) {
  return await page.evaluate(
    () => window.__caffoldServiceWorkerFixture.registration.updateCalls,
  );
}

async function serviceWorkerUpdateState(page) {
  return (await serviceWorkerUpdateSnapshot(page)).state;
}

async function serviceWorkerUpdateSnapshot(page) {
  return await page.locator("caffold-app-shell").evaluate(
    (shell) => shell.pwaUpdateLifecycle.snapshot(),
  );
}

async function reloadRequests(page) {
  return await page.evaluate(() => window.__caffoldReloadRequests);
}

async function interceptPreparedReloads(page) {
  await page.locator("caffold-app-shell").evaluate((shell) => {
    window.__caffoldPreparedReloads = 0;
    shell.pwaUpdateLifecycle.runtime.onReloadReady = () => {
      window.__caffoldPreparedReloads += 1;
    };
  });
}

async function deferUpdateNavigation(page) {
  await page.locator("caffold-app-shell").evaluate((shell) => {
    let releaseNavigation;
    const navigationReleased = new Promise((resolve) => {
      releaseNavigation = resolve;
    });
    window.__caffoldReleaseDeferredUpdateNavigation = releaseNavigation;
    const runtime = shell.pwaUpdateLifecycle.runtime;
    const reload = runtime.onReloadReady.bind(runtime);
    runtime.onReloadReady = () => {
      void navigationReleased.then(reload);
    };
  });
}

async function releaseDeferredUpdateNavigation(page) {
  await page.evaluate(() => {
    const releaseNavigation = window.__caffoldReleaseDeferredUpdateNavigation;
    window.__caffoldReleaseDeferredUpdateNavigation = null;
    window.setTimeout(releaseNavigation, 0);
  });
}

async function preparedReloadCount(page) {
  return await page.evaluate(() => window.__caffoldPreparedReloads ?? 0);
}

async function serviceWorkerMessageCount(page, type, name = null) {
  return await page.evaluate(({ messageType, workerName }) =>
    window.__caffoldServiceWorkerMessages.filter(
      ({ message, name: sourceName }) =>
        message.type === messageType &&
        (workerName === null || sourceName === workerName),
    ).length,
  { messageType: type, workerName: name });
}

async function openAboutWithoutReload(page) {
  await page.evaluate(() => customElements.whenDefined("caffold-app-shell"));
  await page.locator("caffold-app-shell").evaluate((shell) => {
    shell.navigateToRoute({ kind: "settings", section: "about" });
  });
  await expect.poll(() => new URL(page.url()).pathname).toBe("/settings/about");
}

async function activeControllerState(page) {
  return await page.evaluate(() => navigator.serviceWorker.controller?.state ?? null);
}

async function shellCacheKeys(page) {
  return await page.evaluate(() => caches.keys());
}

async function cachedShellBuild(page, buildId) {
  return await page.evaluate(async (cacheBuildId) => {
    const cache = await caches.open(`caffold-shell-${cacheBuildId}`);
    const response = await cache.match("/", { ignoreSearch: true });
    const html = await response?.text();
    return html?.match(/name="caffold-test-build" content="([^"]+)"/)?.[1] ?? null;
  }, buildId);
}

async function fetchedShellBuild(page) {
  return await page.evaluate(async () => {
    const html = await (await fetch("/")).text();
    return html.match(/name="caffold-test-build" content="([^"]+)"/)?.[1] ?? null;
  });
}

async function serviceWorkerDiagnostics(page) {
  return await page.evaluate(() => {
    const shell = document.querySelector("caffold-app-shell");
    const lifecycle = shell.pwaUpdateLifecycle.runtime;
    return {
      controllerBuildId: lifecycle.controllerBuildId(),
      handoffNode: lifecycle.handoffState.node,
      lifecycleState: lifecycle.snapshot().state,
      navigationAttemptCount:
        lifecycle.snapshot().diagnostics.navigationAttemptCount,
      targetBuildId: lifecycle.handoffState.targetBuildId,
      activeState: lifecycle.registration?.active?.state ?? null,
      waitingState: lifecycle.registration?.waiting?.state ?? null,
      controllerState: navigator.serviceWorker.controller?.state ?? null,
      activeIsController:
        lifecycle.registration?.active === navigator.serviceWorker.controller,
      activeIsFirstInstallation:
        lifecycle.registration?.active === lifecycle.firstInstallationServiceWorker,
      readyIsWaiting:
        lifecycle.readyServiceWorker === lifecycle.registration?.waiting,
      readyBuildId: lifecycle.readyServiceWorkerBuildId,
      ready: Boolean(lifecycle.readyServiceWorker),
      updatePending: Boolean(lifecycle.updateRequest),
    };
  });
}

async function reconcileServiceWorkerDiagnostics(page) {
  await page.locator("caffold-app-shell").evaluate((shell) => {
    shell.pwaUpdateLifecycle.runtime.syncServiceWorkerState();
  });
  return serviceWorkerDiagnostics(page);
}

async function appShellLayout(page) {
  return await page.locator("caffold-app-shell").evaluate((shell) => {
    const main = shell.shadowRoot.querySelector(".app-main").getBoundingClientRect();
    const shellRect = shell.getBoundingClientRect();
    return {
      mainBottom: Math.round(main.bottom),
      position: getComputedStyle(shell).position,
      shellBottom: Math.round(shellRect.bottom),
      shellTop: Math.round(shellRect.top),
      viewportHeight: window.innerHeight,
    };
  });
}

async function primaryActionColors(page) {
  return await page.evaluate(() => {
    const probe = document.createElement("span");
    probe.style.cssText = [
      "position:fixed",
      "left:-10000px",
      "border:1px solid var(--primary-action-border)",
      "background:var(--primary-action-bg)",
      "color:var(--primary-action-fg)",
    ].join(";");
    document.body.append(probe);
    const style = getComputedStyle(probe);
    const colors = {
      backgroundColor: style.backgroundColor,
      borderColor: style.borderColor,
      color: style.color,
    };
    probe.remove();
    return colors;
  });
}

async function armWaitingServiceWorkerActivation(page, expectedBuildId) {
  const result = await page.evaluate(async ({
    expectedBuildId,
    gateMessageType,
    observedMessageType,
    timeoutMs,
  }) => {
    const registration = await navigator.serviceWorker.getRegistration();
    const worker = registration?.waiting;
    if (!registration || !worker) {
      throw new Error("activation gate requires a waiting service worker");
    }
    if (worker.state !== "installed") {
      throw new Error(
        `activation gate expected an installed worker, received ${worker.state}`,
      );
    }

    const channel = new MessageChannel();
    const phaseWaiters = new Map();
    const startedAt = performance.now();
    const gate = {
      deadline: startedAt + timeoutMs,
      activeBuildId: document
        .querySelector("caffold-app-shell")
        ?.pwaUpdateLifecycle.runtime.serviceWorkerBuildIds.get(
          registration.active,
        ) ?? null,
      activeWorker: registration.active,
      expectedBuildId,
      failure: null,
      gateMessageType,
      phaseWaiters,
      port: channel.port1,
      registration,
      transcript: [],
      worker,

      record(entry) {
        const recorded = {
          activeWorkerState: this.activeWorker?.state ?? null,
          buildId: entry.buildId ?? null,
          error: entry.error ?? null,
          phase: entry.phase,
          source: entry.source ?? null,
          sourceMatchesWorker: entry.sourceMatchesWorker ?? null,
          workerState: worker.state,
        };
        this.transcript.push(recorded);
        if (recorded.phase === "skip-waiting-rejected") {
          this.failure = recorded;
          for (const waiters of this.phaseWaiters.values()) {
            for (const waiter of waiters) {
              waiter.reject(new Error(JSON.stringify(recorded)));
            }
          }
          this.phaseWaiters.clear();
          return recorded;
        }
        const waiters = this.phaseWaiters.get(recorded.phase) ?? [];
        for (const waiter of waiters) {
          waiter.resolve(recorded);
        }
        this.phaseWaiters.delete(recorded.phase);
        return recorded;
      },

      snapshot() {
        return {
          activeBuildId: this.activeBuildId,
          activeWorkerState: this.activeWorker?.state ?? null,
          elapsedMs: Math.round(performance.now() - startedAt),
          expectedBuildId: this.expectedBuildId,
          failure: this.failure,
          transcript: this.transcript,
          waitingIsWorker: this.registration.waiting === this.worker,
          waitingState: this.registration.waiting?.state ?? null,
          workerState: this.worker.state,
        };
      },

      waitForPhase(phase) {
        const recorded = this.transcript.find((entry) => entry.phase === phase);
        if (recorded) {
          return Promise.resolve(recorded);
        }
        if (this.failure) {
          return Promise.reject(new Error(JSON.stringify(this.failure)));
        }
        return new Promise((resolve, reject) => {
          const waiters = this.phaseWaiters.get(phase) ?? [];
          waiters.push({ reject, resolve });
          this.phaseWaiters.set(phase, waiters);
        });
      },

      async waitForPhaseWithTimeout(phase) {
        let timeoutId;
        try {
          const remainingMs = Math.max(0, this.deadline - performance.now());
          const entry = await Promise.race([
            this.waitForPhase(phase),
            new Promise((_, reject) => {
              timeoutId = window.setTimeout(() => {
                reject(new Error(
                  `activation gate timed out waiting for ${phase}: ${JSON.stringify(this.snapshot())}`,
                ));
              }, remainingMs);
            }),
          ]);
          return { entry, snapshot: this.snapshot() };
        } finally {
          window.clearTimeout(timeoutId);
        }
      },
    };
    window.__caffoldWaitingActivationGate = gate;

    worker.addEventListener("statechange", () => {
      gate.record({ phase: "statechange", source: "worker" });
    });
    navigator.serviceWorker.addEventListener("message", (event) => {
      if (event.data?.type !== observedMessageType) {
        return;
      }
      gate.record({
        buildId: event.data.buildId,
        phase: "activation-request-observed",
        source: "service-worker",
        sourceMatchesWorker: event.source === worker,
      });
    });
    channel.port1.addEventListener("message", (event) => {
      gate.record({
        buildId: event.data?.buildId,
        error: event.data?.error,
        phase: event.data?.phase ?? "unknown-control-message",
        source: "message-port",
      });
    });
    channel.port1.start();

    worker.postMessage({
      action: "arm",
      type: gateMessageType,
    }, [channel.port2]);
    return await gate.waitForPhaseWithTimeout("armed");
  }, {
    expectedBuildId,
    gateMessageType: TEST_ACTIVATION_GATE_MESSAGE,
    observedMessageType: TEST_ACTIVATION_REQUEST_OBSERVED_MESSAGE,
    timeoutMs: TEST_ACTIVATION_GATE_TIMEOUT_MS,
  });

  const diagnostic = activationGateDiagnostic(result.snapshot);
  expect(result.entry, diagnostic).toMatchObject({
    buildId: expectedBuildId,
    phase: "armed",
    workerState: "installed",
  });
  expect(result.snapshot, diagnostic).toMatchObject({
    expectedBuildId,
    waitingIsWorker: true,
    waitingState: "installed",
    workerState: "installed",
  });
}

async function expectWaitingServiceWorkerActivationRequest(
  page,
  expectedBuildId,
) {
  const result = await waitForWaitingServiceWorkerActivationPhase(
    page,
    "activation-request-observed",
  );
  const diagnostic = activationGateDiagnostic(result.snapshot);
  expect(result.entry, diagnostic).toMatchObject({
    buildId: expectedBuildId,
    phase: "activation-request-observed",
    sourceMatchesWorker: true,
    workerState: "installed",
  });
  expect(result.snapshot, diagnostic).toMatchObject({
    expectedBuildId,
    waitingIsWorker: true,
    waitingState: "installed",
    workerState: "installed",
  });
}

async function releaseWaitingServiceWorkerActivation(page, expectedBuildId) {
  await stopActiveServiceWorker(page);
  const waitingTarget = await serviceWorkerTargetForBuild(page, expectedBuildId);

  await page.evaluate(() => {
    const gate = window.__caffoldWaitingActivationGate;
    if (!gate) {
      throw new Error("activation gate is not armed");
    }
    gate.record({ phase: "release-sent", source: "page" });
  });
  const release = await waitingTarget.evaluate(() => {
    const waitingState = self.registration.waiting?.state ?? null;
    const activation = self.skipWaiting();
    activation.catch((error) => {
      console.error("Caffold lifecycle fixture skipWaiting failed", error);
    });
    return { buildId: BUILD_ID, waitingState };
  });
  const releaseSnapshot = await page.evaluate((release) => {
    const gate = window.__caffoldWaitingActivationGate;
    gate.record({
      buildId: release.buildId,
      phase: "skip-waiting-invoked",
      source: "playwright-worker",
    });
    return gate.snapshot();
  }, release);
  const releaseDiagnostic = activationGateDiagnostic(releaseSnapshot);
  expect(release, releaseDiagnostic).toEqual({
    buildId: expectedBuildId,
    waitingState: "installed",
  });

  const stateChange = await waitForWaitingServiceWorkerActivationPhase(
    page,
    "statechange",
  );
  const diagnostic = activationGateDiagnostic(stateChange.snapshot);
  expect(stateChange.entry.workerState, diagnostic).not.toBe("installed");

  const snapshot = stateChange.snapshot;
  const phases = snapshot.transcript.map((entry) => entry.phase);
  const position = (phase) => phases.indexOf(phase);
  expect(position("armed"), diagnostic).toBeLessThan(
    position("activation-request-observed"),
  );
  expect(position("activation-request-observed"), diagnostic).toBeLessThan(
    position("active-stop-requested"),
  );
  expect(position("active-stop-requested"), diagnostic).toBeLessThan(
    position("active-stopped"),
  );
  expect(position("active-stopped"), diagnostic).toBeLessThan(
    position("rearmed"),
  );
  expect(position("rearmed"), diagnostic).toBeLessThan(
    position("release-sent"),
  );
  expect(position("release-sent"), diagnostic).toBeLessThan(
    position("skip-waiting-invoked"),
  );
  expect(position("release-sent"), diagnostic).toBeLessThan(
    position("statechange"),
  );
}

async function stopActiveServiceWorker(page) {
  const requested = await page.evaluate(() => {
    const gate = window.__caffoldWaitingActivationGate;
    if (!gate?.activeWorker) {
      throw new Error("activation gate requires an active service worker");
    }
    gate.record({ phase: "active-stop-requested", source: "page" });
    return gate.snapshot();
  });
  const requestedDiagnostic = activationGateDiagnostic(requested);
  expect(requested.activeBuildId, requestedDiagnostic).toBeTruthy();

  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("ServiceWorker.enable");
    await cdp.send("ServiceWorker.stopAllWorkers");
  } finally {
    await cdp.detach();
  }

  const result = await page.evaluate(async ({ gateMessageType }) => {
    const gate = window.__caffoldWaitingActivationGate;
    gate.record({
      buildId: gate.activeBuildId,
      phase: "active-stopped",
      source: "cdp",
    });
    const channel = new MessageChannel();
    channel.port1.addEventListener("message", (event) => {
      gate.record({
        buildId: event.data?.buildId,
        phase: event.data?.phase ?? "unknown-rearm-message",
        source: "message-port",
      });
    });
    channel.port1.start();
    gate.worker.postMessage({
      action: "rearm",
      type: gateMessageType,
    }, [channel.port2]);
    return await gate.waitForPhaseWithTimeout("rearmed");
  }, { gateMessageType: TEST_ACTIVATION_GATE_MESSAGE });

  const diagnostic = activationGateDiagnostic(result.snapshot);
  expect(result.entry, diagnostic).toMatchObject({
    activeWorkerState: "activated",
    buildId: requested.expectedBuildId,
    phase: "rearmed",
    workerState: "installed",
  });
  expect(result.snapshot, diagnostic).toMatchObject({
    waitingIsWorker: true,
    waitingState: "installed",
    workerState: "installed",
  });
}

async function serviceWorkerTargetForBuild(page, expectedBuildId) {
  const observed = [];
  for (const target of page.context().serviceWorkers()) {
    try {
      observed.push({
        buildId: await target.evaluate(() => BUILD_ID),
        target,
        url: target.url(),
      });
    } catch (error) {
      observed.push({ error: String(error), target, url: target.url() });
    }
  }
  const matches = observed.filter(({ buildId }) => buildId === expectedBuildId);
  expect(
    matches.map(({ buildId, error, url }) => ({ buildId, error, url })),
    `expected one running service worker target for ${expectedBuildId}`,
  ).toHaveLength(1);
  return matches[0].target;
}

async function waitForWaitingServiceWorkerActivationPhase(page, phase) {
  return await page.evaluate(async (phase) => {
    const gate = window.__caffoldWaitingActivationGate;
    if (!gate) {
      throw new Error("activation gate is not armed");
    }
    return await gate.waitForPhaseWithTimeout(phase);
  }, phase);
}

function activationGateDiagnostic(snapshot) {
  return `activation gate transcript: ${JSON.stringify(snapshot)}`;
}

async function startBuildLifecycleServer(upstreamOrigin, { gateActivation = true } = {}) {
  // The worker runtime the server under test serves, as tsc compiled it.
  const servedWorker = await (
    await fetch(new URL("/service-worker.js", upstreamOrigin))
  ).text();
  let currentBuild = {
    id: "browser-build-a",
    number: 1,
    omitControlledAck: false,
  };
  let fileRequests = [];

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://caffold.test");
      if (url.pathname === "/service-worker.js") {
        const servedCacheName = /^const CACHE_NAME = "caffold-shell-[^"\n]*";$/m;
        if (!servedCacheName.test(servedWorker)) {
          throw new Error("PWA lifecycle fixture cache name hook is stale");
        }
        let body = servedWorker.replace(
          servedCacheName,
          `const CACHE_NAME = ${JSON.stringify(`caffold-shell-${currentBuild.id}`)};`,
        );

        if (gateActivation) {
          const activate = "event.waitUntil(worker.skipWaiting());";
          if (!body.includes(activate)) {
            throw new Error("PWA lifecycle fixture activation hook is stale");
          }
          body = body.replace(activate, [
            `event.source?.postMessage({ type: ${JSON.stringify(TEST_ACTIVATION_REQUEST_OBSERVED_MESSAGE)}, buildId: BUILD_ID });`,
            "        return;",
          ].join("\n"));
        }

        body += `\nself.addEventListener("message", (event) => {
  if (event.data?.type !== ${JSON.stringify(TEST_ACTIVATION_GATE_MESSAGE)}) {
    return;
  }
  const port = event.ports[0];
  if (!port) {
    return;
  }
  if (event.data.action === "arm" || event.data.action === "rearm") {
    port.postMessage({
      phase: event.data.action === "arm" ? "armed" : "rearmed",
      buildId: BUILD_ID,
    });
    port.close();
    return;
  }
});\n`;

        if (currentBuild.omitControlledAck) {
          const controlledAck =
            "    client?.postMessage({ type: UPDATE_CONTROLLED_MESSAGE, buildId: BUILD_ID });";
          if (!body.includes(controlledAck)) {
            throw new Error("PWA lifecycle fixture acknowledgement hook is stale");
          }
          body = body.replace(
            controlledAck,
            "    // Lifecycle fixture intentionally omits the custom acknowledgement.",
          );
        }

        response.writeHead(200, {
          "Cache-Control": "no-cache",
          "Content-Type": "text/javascript; charset=utf-8",
          "Service-Worker-Allowed": "/",
        });
        response.end(body);
        return;
      }
      if (url.pathname === "/assets/build-info.js") {
        fileRequests.push({
          path: url.pathname,
          ifNoneMatch: request.headers["if-none-match"] ?? null,
          status: 200,
        });
        response.writeHead(200, {
          "Content-Type": "text/javascript; charset=utf-8",
        });
        response.end(buildInfoSource(currentBuild));
        return;
      }
      if (url.pathname === "/api/health" || url.pathname === "/api/server/bootstrap") {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({
          status: "ok",
          buildId: currentBuild.id,
          buildLabel: currentBuild.id,
          buildNumber: String(currentBuild.number),
          serverName: "Caffold lifecycle fixture",
          root: "/",
          initialPath: "",
          homePath: "",
          maxFileBytes: 1_048_576,
        }));
        return;
      }

      const ifNoneMatch = request.headers["if-none-match"] ?? null;
      const target = new URL(upstreamOrigin);
      target.pathname = url.pathname;
      target.search = url.search;

      const upstream = await fetch(target, {
        method: request.method,
        redirect: "error",
        headers: {
          cookie: request.headers.cookie ?? "",
          ...(ifNoneMatch ? { "If-None-Match": ifNoneMatch } : {}),
          ...(request.method === "POST" ? { origin: upstreamOrigin, "x-caffold": "1" } : {}),
        },
      });
      fileRequests.push({ path: url.pathname, ifNoneMatch, status: upstream.status });

      const headers = Object.fromEntries(upstream.headers);
      delete headers["content-encoding"];
      delete headers["content-length"];
      delete headers["transfer-encoding"];

      let body = Buffer.from(await upstream.arrayBuffer());
      if (headers["content-type"]?.startsWith("text/html")) {
        headers["x-caffold-test-build"] = currentBuild.id;
        body = Buffer.from(
          body.toString("utf8").replace(
            "</head>",
            `<meta name="caffold-test-build" content="${currentBuild.id}" /></head>`,
          ),
        );
      }
      response.writeHead(upstream.status, headers);
      response.end(body);
    } catch (error) {
      response.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
      response.end(String(error));
    }
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  return {
    origin: `http://127.0.0.1:${address.port}`,

    setBuild(id, number, { omitControlledAck = false } = {}) {
      currentBuild = { id, number, omitControlledAck };
    },

    takeFileRequests() {
      const taken = fileRequests;
      fileRequests = [];
      return taken;
    },

    close() {
      return new Promise((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
        server.closeAllConnections();
      });
    },
  };
}

function buildInfoSource(build) {
  return `export const BUILD_INFO = Object.freeze({
    id: ${JSON.stringify(build.id)},
    label: ${JSON.stringify(build.id)},
    version: "0.4.0",
    commit: "browser-fixture",
    number: ${build.number},
  });`;
}
