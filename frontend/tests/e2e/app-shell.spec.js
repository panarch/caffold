import { expect, test } from "@playwright/test";
import { activateActionHint, waitForActionHintTarget } from "./support/action-hints.js";
import { installBrowserDefaults } from "./support/browser-defaults.js";
import { buttonLook, sharedButtonLook } from "./support/button-look.js";
import { waitForInitialRoute } from "./support/initial-route.js";
import { seedNoteLinkTask } from "./support/task-note-link-fixture.js";
import { openCompletedTaskForReview } from "./support/task-review-test.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

test("serves one Task workspace shell and only active static assets", { tag: "@server-steady" }, async ({
  page,
  request,
}) => {
  await page.goto("/");
  const shell = page.locator("caffold-app-shell");
  await expect(
    shell.locator(":scope > .app-main > caffold-task-workspace"),
  ).toHaveCount(1);
  await expect(shell.locator(":scope > caffold-update-dialog")).toHaveCount(1);
  await expect(
    shell.locator(":scope > caffold-build-mismatch-alert"),
  ).toHaveCount(1);
  await expect(
    shell.locator(":scope > caffold-keyboard-navigation-presentation"),
  ).toHaveCount(1);
  await expect(shell.locator("caffold-files-page")).toHaveCount(0);
  await expect(shell.locator("caffold-review-workspace")).toHaveCount(0);
  await expect(shell.locator("caffold-header-actions")).toHaveCount(0);
  await expect(shell.locator("caffold-pathbar")).toHaveCount(0);

  const buildInfo = await (await request.get("/assets/build-info.js")).text();
  const buildId = buildInfo.match(/id: "([^"]+)"/)?.[1];
  expect(buildId).toBeTruthy();
  const health = await (await request.get("/api/health")).json();
  expect(health.buildId).toBe(buildId);

  const serviceWorkerResponse = await request.get("/service-worker.js");
  expect(serviceWorkerResponse.headers()["cache-control"]).toContain("no-cache");
  const serviceWorker = await serviceWorkerResponse.text();
  expect(serviceWorker).toContain(
    `const CACHE_NAME = ${JSON.stringify(`caffold-shell-${health.buildId}`)};`,
  );
  for (const asset of [
    "/assets/pages/layout.js",
    "/assets/pages/navigation-history/machine.js",
    "/assets/pages/navigation-history/policy.js",
    "/assets/pages/pwa-update-lifecycle.js",
    "/assets/pages/pwa-update-lifecycle/machine.js",
    "/assets/pages/pwa-update-lifecycle/runtime.js",
    "/assets/pages/components/build-mismatch-alert.css.js",
    "/assets/pages/components/build-mismatch-alert.js",
    "/assets/pages/components/update-dialog.css.js",
    "/assets/pages/components/update-dialog.js",
    "/assets/action-hints.js",
    "/assets/action-hints/components/dialog.js",
    "/assets/keyboard-navigation.js",
    "/assets/keyboard-navigation/context.js",
    "/assets/keyboard-navigation/components/presentation.js",
    "/assets/keyboard-navigation/components/selector.js",
    "/assets/pages/(task-workspace)/layout.js",
    "/assets/pages/(task-workspace)/tasks/(detail)/(review)/components/working-tree-changes/components/changes-tree.js",
    "/assets/pages/(task-workspace)/tasks/(detail)/(git)/layout.js",
    "/assets/pages/(task-workspace)/tasks/(detail)/(github)/layout.js",
    "/assets/pages/(task-workspace)/codex-status.js",
    "/assets/pages/(task-workspace)/codex-status/model.js",
    "/assets/pages/(task-workspace)/codex-status/runtime-restart-lifecycle.js",
    "/assets/pages/(task-workspace)/codex-status/runtime-update-lifecycle.js",
    "/assets/pages/(task-workspace)/codex-status/components/runtime-restart-dialog.js",
    "/assets/pages/(task-workspace)/codex-status/components/runtime-update-dialog.js",
    "/assets/pages/(task-workspace)/settings/components/detail-list.css.js",
    "/assets/pages/(task-workspace)/settings/components/detail-list.js",
    "/assets/components/file-list.js",
  ]) {
    expect(serviceWorker).toContain(asset);
    expect((await request.get(asset)).ok(), asset).toBe(true);
  }
  for (const removed of [
    "/assets/pages/files/page.js",
    "/assets/pages/(review-workspace)/layout.js",
    "/assets/components/file-browser.js",
    "/assets/components/git-diff-browser.js",
    "/assets/pages/components/app-menu.js",
    "/assets/pages/components/pathbar.js",
    "/assets/pages/components/header-actions.js",
    "/assets/pages/(task-workspace)/action-hints.js",
    "/assets/pages/(task-workspace)/keyboard-navigation.js",
    "/assets/pages/(task-workspace)/keyboard-navigation-context.js",
  ]) {
    expect(serviceWorker).not.toContain(removed);
    expect((await request.get(removed)).status(), removed).toBe(404);
  }
  expect(serviceWorker).toContain("caffold:claim-prepared-build");
  expect(serviceWorker).toContain('activeShellFirst(request, "/")');
  expect(serviceWorker).toContain("APP_SHELL_ASSET_PATHS.has(url.pathname)");
  expect(serviceWorker).not.toContain("networkFirst");
});

test("keeps bootstrap Retry keyboard-accessible outside the hidden workspace", { tag: "@server-changes" }, async ({
  page,
}) => {
  await page.goto("/");
  await waitForAppShellBootstrap(page);
  const shell = page.locator("caffold-app-shell");
  const workspace = shell.locator("caffold-task-workspace");
  await shell.evaluate((element) => {
    element.setBootstrapError(new Error("Temporary bootstrap failure"));
  });
  await expect(workspace).toBeHidden();

  await waitForActionHintTarget(page, "Retry");
  await page.keyboard.press("f");
  const hint = page.locator("caffold-action-hint-dialog > dialog:modal");
  await expect(hint).toBeVisible();
  const retry = hint.getByRole("button", { name: / — Retry$/ });
  const code = await retry.getAttribute("data-action-hint-code");
  expect(code).toBeTruthy();
  await page.keyboard.type(code.toLowerCase());

  await expect(hint).toBeHidden();
  await expect(workspace).toBeVisible();
});

test("draws bootstrap Retry as the shared button", { tag: "@server-steady" }, async ({ page }) => {
  await page.goto("/");
  await waitForAppShellBootstrap(page);
  const shell = page.locator("caffold-app-shell");
  await shell.evaluate((element) => {
    element.setBootstrapError(new Error("Temporary bootstrap failure"));
  });
  const retry = shell.getByRole("button", { name: "Retry" });
  await expect(retry).toBeVisible();

  expect(await buttonLook(retry)).toEqual(await sharedButtonLook(page));
});

test("merges foreground Retry with normal workspace targets", { tag: "@server-changes" }, async ({
  page,
}) => {
  await page.goto("/");
  const shell = page.locator("caffold-app-shell");
  await waitForAppShellBootstrap(page);
  await shell.evaluate((element) => {
    element.foregroundRecoveryLifecycle.disconnect();
    window.__foregroundKeyboardRetries = 0;
    element.foregroundRecoveryLifecycle.requestManualRetry = () => {
      window.__foregroundKeyboardRetries += 1;
    };
    element.applyForegroundRecoverySnapshot({
      lastTrigger: "test",
      presentation: "unavailable",
    });
  });

  await waitForActionHintTarget(page, "Retry");
  await page.locator(".task-workspace-surface").focus();
  await page.keyboard.press("f");
  const hint = page.locator("caffold-action-hint-dialog > dialog:modal");
  await expect(hint).toBeVisible();
  await expect(hint.getByRole("button", { name: / — Retry$/ })).toBeVisible();
  await expect(hint.locator('[data-action-hint-code="M"]')).toBeVisible();
  const retryCode = await hint.getByRole("button", {
    name: / — Retry$/,
  }).getAttribute("data-action-hint-code");
  expect(retryCode).toBeTruthy();
  await page.keyboard.type(retryCode.toLowerCase());
  await expect.poll(() => page.evaluate(
    () => window.__foregroundKeyboardRetries,
  )).toBe(1);
});

test("returns a workspace tab to the screen it last showed", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/");
  const workspace = page.locator("caffold-task-workspace");
  const tab = (mode) =>
    workspace.locator(`.task-workspace-navigation button[data-workspace-mode="${mode}"]`);

  await tab("settings").click();
  await expect(page).toHaveURL("/settings");
  await workspace.locator('button[data-settings-section="appearance"]').click();
  await expect(page).toHaveURL("/settings/appearance");

  await tab("tasks").click();
  await expect(page).toHaveURL("/");

  await tab("settings").click();
  await expect(page).toHaveURL("/settings/appearance");

  // Back from the reopened Settings page returns to Tasks.
  await page.goBack();
  await expect(page).toHaveURL("/");
  await page.goForward();
  await expect(page).toHaveURL("/settings/appearance");
});

test("resumes a Conversation above the Tasks list and remembers the Settings page", { tag: ["@desktop", "@foldable"] }, async ({ page }) => {
  const source = await seedNoteLinkTask(page, "thread_conversation_reentry");
  const conversation = `/tasks/${source.taskId}`;
  await page.goto(conversation);
  const tabs = page.getByRole("navigation", { name: "Workspace" });
  await tabs.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL("/settings");
  await page.locator('button[data-settings-section="appearance"]').click();
  await expect(page).toHaveURL("/settings/appearance");

  await tabs.getByRole("button", { name: "Tasks", exact: true }).click();
  await expect(page).toHaveURL(conversation);
  await page.goBack();
  await expect(page).toHaveURL("/");
  await page.goForward();
  await expect(page).toHaveURL(conversation);

  await page.goBack();
  await expect(page).toHaveURL("/");
  await tabs.getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page).toHaveURL("/settings/appearance");
});

test("Tasks and Notes resume their own documents and Back destinations", { tag: ["@all-viewports", "@webkit"] }, async ({ page }) => {
  const source = await seedNoteLinkTask(page, "thread_note_reentry");
  await page.goto("data:text/html,<title>Before Caffold</title>");
  await page.goto("/notes");
  const tabs = page.getByRole("navigation", { name: "Workspace" });
  const tasks = tabs.getByRole("button", { name: "Tasks", exact: true });
  const notes = tabs.getByRole("button", { name: "Notes", exact: true });
  const tree = page.locator("caffold-notes-navigator");
  const heading = page.locator('caffold-note-document[data-note-side="primary"] caffold-markdown-preview h1');
  await tree.getByRole("button", { name: "Inbox", exact: true }).click();
  await expect(heading).toHaveText("Inbox");
  await tasks.click();
  await page.locator(`.task-row[data-task-id="${source.taskId}"]`).click();
  const link = page.locator("caffold-conversation").getByRole("link", { name: "Storage beside Inbox" });
  await link.click();
  await expect(page).toHaveURL("/notes/storage?beside=inbox");
  await expect(heading).toHaveText("Storage");
  await expect(tasks).toHaveAttribute("aria-current", "");
  await page.goBack();
  await expect(page).toHaveURL(`/tasks/${source.taskId}`);
  await expect(link).toBeVisible();
  await page.goForward();
  await expect(heading).toHaveText("Storage");
  await expect(tasks).toHaveAttribute("aria-current", "");

  await notes.click();
  await expect(page).toHaveURL("/notes/inbox");
  await expect(heading).toHaveText("Inbox");
  await expect(notes).toHaveAttribute("aria-current", "");
  await page.goBack();
  await expect(page).toHaveURL("/notes");
  await expect(tree.getByRole("button", { name: "Storage decision", exact: true })).toBeVisible();
  await page.goForward();
  await expect(heading).toHaveText("Inbox");
  await page.reload();
  await expect(heading).toHaveText("Inbox");

  await tasks.click();
  await expect(page).toHaveURL("/notes/storage?beside=inbox");
  await expect(heading).toHaveText("Storage");
  await expect(tasks).toHaveAttribute("aria-current", "");
  await page.reload();
  await expect(heading).toHaveText("Storage");
  await expect(tasks).toHaveAttribute("aria-current", "");
  await page.goBack();
  await expect(page).toHaveURL(`/tasks/${source.taskId}`);
  await expect(link).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL("/");
  await page.goForward();
  await expect(page).toHaveURL(`/tasks/${source.taskId}`);
  await page.goForward();
  await expect(heading).toHaveText("Storage");
  await expect(tasks).toHaveAttribute("aria-current", "");

  await notes.click();
  await expect(heading).toHaveText("Inbox");
  await page.goBack();
  await expect(page).toHaveURL("/notes");
  await page.goBack();
  await expect(page).toHaveTitle("Before Caffold");
});

test("the Note Back button retraces Task links and preserves the Notes tab", { tag: "@phone" }, async ({ page }) => {
  const source = await seedNoteLinkTask(page, "thread_note_back_control");
  const tasks = page.locator('.task-workspace-navigation button[data-workspace-mode="tasks"]');
  const notes = page.locator('.task-workspace-navigation button[data-workspace-mode="notes"]');
  const document = page.locator('caffold-note-document[data-note-side="primary"]');
  const link = page.locator("caffold-conversation").getByRole("link", { name: "Storage decision" });

  await page.goto("/notes/inbox");
  await expect(document.getByRole("button", { name: "Back to notes" })).toBeVisible();
  await tasks.click();
  await page.locator(`.task-row[data-task-id="${source.taskId}"]`).click();
  await link.click();
  await expect(page).toHaveURL("/notes/storage");
  await expect(document.getByRole("button", { name: "Back to task" })).toBeVisible();
  await document.getByRole("link", { name: "Inbox" }).click();
  await expect(page).toHaveURL("/notes/inbox");
  await expect(document.getByRole("button", { name: "Back to previous note" })).toHaveAttribute("title", "Back to previous note");

  await page.route("**/api/server/settings", (route) => route.fulfill({
    json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ko" },
  }));
  await page.reload();
  await expect(tasks).toHaveAttribute("aria-current", "");
  const backToNote = document.getByRole("button", { name: "이전 노트로 돌아가기" });
  await expect(backToNote).toHaveAttribute("title", "이전 노트로 돌아가기");
  await activateActionHint(page, "이전 노트로 돌아가기");
  await expect(page).toHaveURL("/notes/storage");
  await expect(tasks).toHaveAttribute("aria-current", "");
  await document.getByRole("button", { name: "작업으로 돌아가기" }).click();
  await expect(page).toHaveURL(`/tasks/${source.taskId}`);
  await expect(link).toBeVisible();

  await page.goForward();
  await expect(page).toHaveURL("/notes/storage");
  await expect(document.getByRole("button", { name: "작업으로 돌아가기" })).toBeVisible();
  await notes.click();
  await expect(page).toHaveURL("/notes/inbox");
  await expect(notes).toHaveAttribute("aria-current", "");
  await document.getByRole("button", { name: "노트로 돌아가기" }).click();
  await expect(page).toHaveURL("/notes");
  await expect(page.locator("caffold-notes-navigator").getByRole("button", { name: "Inbox" })).toBeVisible();
});

test("the History API restores the same Note URL in either tab", { tag: ["@all-viewports", "@webkit"] }, async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "navigation", { configurable: true, value: undefined });
  });
  const source = await seedNoteLinkTask(page, "thread_note_same_address");
  await page.goto("/notes/storage");
  const tabs = page.getByRole("navigation", { name: "Workspace" });
  const tasks = tabs.getByRole("button", { name: "Tasks", exact: true });
  const notes = tabs.getByRole("button", { name: "Notes", exact: true });
  const heading = page.locator('caffold-note-document[data-note-side="primary"] caffold-markdown-preview h1');
  await expect(heading).toHaveText("Storage");

  await tasks.click();
  await page.locator(`.task-row[data-task-id="${source.taskId}"]`).click();
  const link = page.locator("caffold-conversation").getByRole("link", { name: "Storage decision" });
  await link.click();
  await expect(page).toHaveURL("/notes/storage");
  await expect(heading).toHaveText("Storage");
  await expect(tasks).toHaveAttribute("aria-current", "");

  await notes.click();
  await expect(page).toHaveURL("/notes/storage");
  await expect(notes).toHaveAttribute("aria-current", "");
  await page.goBack();
  await expect(page).toHaveURL("/notes");
  await page.goForward();
  await expect(page).toHaveURL("/notes/storage");

  await tasks.click();
  await expect(tasks).toHaveAttribute("aria-current", "");
  await page.reload();
  await expect(heading).toHaveText("Storage");
  await expect(tasks).toHaveAttribute("aria-current", "");
  await page.goBack();
  await expect(page).toHaveURL(`/tasks/${source.taskId}`);
  await expect(link).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL("/notes/storage");
  await expect(tasks).toHaveAttribute("aria-current", "");
});

test("opens another tab's page from a request as one move", { tag: "@server-changes" }, async ({
  page,
}) => {
  const healthRequested = Promise.withResolvers();
  const releaseHealth = Promise.withResolvers();
  await page.route(/\/api\/server\/bootstrap(?:\?|$)/, async (route) => {
    healthRequested.resolve();
    await releaseHealth.promise;
    await route.continue();
  });
  // Opening Voice Input setup from a Task names a Settings page directly, and
  // Back returns to where it was opened from.
  try {
    await page.goto("/");
    await healthRequested.promise;
    // Component definition precedes bootstrap: health still owns the initial route.
    await Promise.all([
      waitForAppShellBootstrap(page),
      (async () => {
        expect(await page.locator("caffold-app-shell").evaluate(
          (shell) => shell.foregroundRecoverySnapshot.generation,
        )).toBe(0);
        releaseHealth.resolve();
      })(),
    ]);
    await page.evaluate(() => {
      document.querySelector("caffold-app-shell").dispatchEvent(
        new CustomEvent("caffold:open-settings", {
          bubbles: true,
          detail: { section: "voice" },
        }),
      );
    });
  } finally {
    releaseHealth.resolve();
  }
  await expect(page).toHaveURL("/settings/voice");

  await page.goBack();
  await expect(page).toHaveURL("/");
});

// Exercise the History fallback even when the browser has a Navigation API.
test("keeps tab depth and Back on the History fallback path", { tag: ["@server-changes", "@webkit"] }, async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "navigation", {
      configurable: true,
      value: undefined,
    });
  });
  await page.goto("data:text/html,<title>Before Caffold</title>");
  await page.goto("/");
  const workspace = page.locator("caffold-task-workspace");
  expect(await page.evaluate(() => Boolean(window.navigation))).toBe(false);

  const tab = (mode) =>
    workspace.locator(`.task-workspace-navigation button[data-workspace-mode="${mode}"]`);
  await tab("settings").click();
  await expect(page).toHaveURL("/settings");
  await workspace.locator('button[data-settings-section="appearance"]').click();
  await expect(page).toHaveURL("/settings/appearance");

  await followLink(page, "/notes/linked");
  await expect(page).toHaveURL("/notes/linked");
  await page.goBack();
  await expect(page).toHaveURL("/settings/appearance");

  await tab("tasks").click();
  await expect(page).toHaveURL("/");
  await tab("settings").click();
  await expect(page).toHaveURL("/settings/appearance");

  await page.goBack();
  await expect(page).toHaveURL("/");
  await page.goBack();
  await expect(page).toHaveTitle("Before Caffold");
  await page.goForward();
  await expect(page).toHaveURL("/");
  await tab("notes").click();
  await expect(page).toHaveURL("/notes/linked");

  await page.reload();
  await waitForAppShellBootstrap(page);
  await page.goBack();
  await expect(page).toHaveURL("/notes");
  await page.goForward();
  await expect(page).toHaveURL("/notes/linked");
  await page.goBack();
  await expect(page).toHaveURL("/notes");
  await page.goBack();
  await expect(page).toHaveTitle("Before Caffold");
});

test("leaves from the Tasks list after reading a Note and reloading", { tag: ["@all-viewports", "@webkit"] }, async ({ page }) => {
  await page.goto("data:text/html,<title>Before Caffold</title>");
  await page.goto("/notes/first");
  await expect(page.locator("caffold-notes-workspace")).toBeVisible();
  await followLink(page, "/notes/second");
  await expect(page).toHaveURL("/notes/second");
  await page.locator('.task-workspace-navigation button[data-workspace-mode="tasks"]').click();
  await expect(page).toHaveURL("/");
  await page.reload();
  await waitForAppShellBootstrap(page);
  await page.goBack();
  await expect(page).toHaveTitle("Before Caffold");
});

test("settles on the first retained entry of a long History-only visit", { tag: "@server-steady" }, async ({ page }) => {
  await page.addInitScript(() => {
    window.browserNavigation = window.navigation;
    Object.defineProperty(window, "navigation", { configurable: true, value: undefined });
  });
  await page.goto("/settings/appearance");
  const workspace = page.locator("caffold-task-workspace");
  const appearance = workspace.locator('button[data-settings-section="appearance"]');
  const keyboard = workspace.locator('button[data-settings-section="keyboard"]');
  for (let i = 0; i < 27; i++) {
    await keyboard.click();
    await appearance.click();
  }

  // Back from the tip leaves Forward entries in history.length. Reload also
  // drops the shell's in-memory knowledge of the entries the browser evicted.
  await page.goBack();
  await expect(page).toHaveURL("/settings/keyboard");
  await page.reload();
  await expect(workspace.locator("caffold-settings-keyboard-page")).toBeVisible();

  await followLink(page, "/notes");
  await expect(workspace.locator("caffold-notes-navigator")).toBeVisible();
  expect(await page.evaluate(() => window.browserNavigation.canGoBack)).toBe(false);
  await page.goForward();
  await expect(workspace.locator("caffold-settings-workspace")).toBeVisible();
});

test("restores a list saved above older details before handing Back to the browser", { tag: ["@server-steady", "@webkit"] }, async ({ page }) => {
  await page.addInitScript(() => {
    if (location.pathname === "/notes" && !history.state?.caffoldNavigation) {
      history.replaceState({ caffoldNavigation: { beneath: null } }, "", "/");
      history.pushState({ caffoldNavigation: { beneath: "/" } }, "", "/settings/keyboard");
      history.pushState({ caffoldNavigation: { beneath: "/settings/keyboard" } }, "", "/notes");
    }
  });
  await page.goto("data:text/html,<title>Before Caffold</title>");
  await page.goto("/notes");
  await expect(page.locator("caffold-notes-navigator")).toBeVisible();
  await expect.poll(() => page.evaluate(() => history.state?.caffoldNavigation?.beneath)).toBe(null);
  await expect(page).toHaveURL("/notes");
  await page.reload();
  await expect(page.locator("caffold-notes-navigator")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveTitle("Before Caffold");
});

// A link, a notification, or a typed address opens its screen with nothing
// under it, and the system Back would leave the application from a screen that
// plainly has a parent.
for (const [label, prepare] of [
  ["", async () => {}],
  [" on the History fallback path", async (page) => {
    await page.addInitScript(() => {
      Object.defineProperty(window, "navigation", {
        configurable: true,
        value: undefined,
      });
    });
  }],
]) {
  test(`puts the screens under an address-entered route into history${label}`, { tag: "@server-steady" }, async ({
    page,
  }) => {
    await prepare(page);
    await page.goto("/settings/appearance");
    const workspace = page.locator("caffold-task-workspace");
    await expect(
      workspace.locator("caffold-settings-appearance-page"),
    ).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL("/settings");
    await page.goForward();
    await expect(page).toHaveURL("/settings/appearance");
  });
}

// A native link is one move wherever it leads, so Back returns to the screen
// it was followed from.
test("returns from a link to the screen it was followed from", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/settings/keyboard");
  const workspace = page.locator("caffold-task-workspace");
  await expect(workspace.locator("caffold-settings-keyboard-page")).toBeVisible();

  await followLink(page, "/settings/appearance");
  await expect(page).toHaveURL("/settings/appearance");
  await page.goBack();
  await expect(page).toHaveURL("/settings/keyboard");
  await page.goForward();

  await followLink(page, "/notes/link-target");
  await expect(page).toHaveURL("/notes/link-target");
  await page.goBack();
  await expect(page).toHaveURL("/settings/appearance");
});

test("follows a link to a Conversation over the Tasks list", { tag: "@server-steady" }, async ({ page }) => {
  const task = await seedNoteLinkTask(page, "thread_conversation_link");
  await page.goto("/notes/inbox");
  await expect(page.locator('caffold-note-document[data-note-side="primary"]')).toContainText("Inbox");
  const conversation = `/tasks/${task.taskId}`;
  await followLink(page, conversation);
  await expect(page).toHaveURL(conversation);
  await page.goBack();
  await expect(page).toHaveURL("/");
  await page.goForward();
  await expect(page).toHaveURL(conversation);
});

test("restores a Conversation above the visit's list from older History API entries", { tag: ["@server-changes", "@webkit"] }, async ({ page }) => {
  const task = await seedNoteLinkTask(page, "thread_conversation_legacy");
  const conversation = `/tasks/${task.taskId}`;
  await page.addInitScript((destination) => {
    Object.defineProperty(window, "navigation", { configurable: true, value: undefined });
    if (location.pathname === "/settings" && !history.state?.caffoldNavigation) {
      history.replaceState({ caffoldNavigation: { beneath: null } }, "", "/settings");
      history.pushState({ caffoldNavigation: { beneath: "/settings" } }, "", "/settings/appearance");
      history.pushState({ caffoldNavigation: { beneath: "/settings/appearance" } }, "", "/");
      history.pushState({ caffoldNavigation: { beneath: "/" } }, "", destination);
    }
  }, conversation);

  await page.goto("/settings");
  const link = page.locator("caffold-conversation").getByRole("link", { name: "Storage decision" });
  await expect(link).toBeVisible();
  await expect(page).toHaveURL(conversation);
  await page.reload();
  await expect(link).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL("/");
  await page.goForward();
  await expect(page).toHaveURL(conversation);
  await expect(link).toBeVisible();
});

// Browser Back returns to the screen just left, whatever its place: another
// page beside the list, or another surface of the same Task.
test("adds an entry for each Settings page chosen beside the list", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.goto("/settings/appearance");
  const workspace = page.locator("caffold-task-workspace");
  await expect(workspace.locator("caffold-settings-appearance-page")).toBeVisible();
  const entries = await historyLength(page);

  await workspace.locator('button[data-settings-section="keyboard"]').click();
  await expect(page).toHaveURL("/settings/keyboard");
  await workspace.locator('button[data-settings-section="voice"]').click();
  await expect(page).toHaveURL("/settings/voice");
  expect(await historyLength(page)).toBe(entries + 2);

  await page.goBack();
  await expect(page).toHaveURL("/settings/keyboard");
  await page.goBack();
  await expect(page).toHaveURL("/settings/appearance");
});

test("returns from Review to the conversation it was opened from", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { taskScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await expect(page).toHaveURL(`/tasks/${taskScenario.taskId}/review`);
  const entries = await historyLength(page);

  // Showing the same Review another way keeps its entry.
  await taskReview.getByRole("button", { name: "Files", exact: true }).click();
  await expect(page).toHaveURL(`/tasks/${taskScenario.taskId}/review?nav=files`);
  expect(await historyLength(page)).toBe(entries);

  await page.goBack();
  await expect(page).toHaveURL(`/tasks/${taskScenario.taskId}`);
  await page.goForward();
  await expect(page).toHaveURL(`/tasks/${taskScenario.taskId}/review?nav=files`);
});

// The phone's own Back goes up a level without adding an entry. It rewinds
// when the screen above is the one under, and otherwise the screen above takes
// the page's place, so Back from the list skips the page that was left.
test("rewinds a phone's Back to the list the page was opened from", { tag: "@phone" }, async ({
  page,
}) => {
  await page.goto("/settings");
  const workspace = page.locator("caffold-task-workspace");
  await workspace.locator('button[data-settings-section="appearance"]').click();
  await expect(page).toHaveURL("/settings/appearance");
  const entries = await historyLength(page);

  await workspace.getByRole("button", { name: "Back to settings" }).click();
  await expect(page).toHaveURL("/settings");
  expect(await historyLength(page)).toBe(entries);
  await page.goForward();
  await expect(page).toHaveURL("/settings/appearance");
});

test("leaves Caffold from the Settings list after following a link on a phone", { tag: "@phone" }, async ({
  page,
}) => {
  await page.goto("data:text/html,<title>Before Caffold</title>");
  await page.goto("/notes");
  await expect(page.locator("caffold-notes-navigator")).toBeVisible();
  await followLink(page, "/settings/appearance");
  await expect(page).toHaveURL("/settings/appearance");
  const workspace = page.locator("caffold-task-workspace");
  const entries = await historyLength(page);

  await workspace.getByRole("button", { name: "Back to settings" }).click();
  await expect(page).toHaveURL("/settings");
  expect(await historyLength(page)).toBe(entries);
  await page.goBack();
  await expect(page).toHaveTitle("Before Caffold");
});

test("leaves Caffold from the list of a tab that reopened a detail on a phone", { tag: "@phone" }, async ({
  page,
}) => {
  await page.goto("data:text/html,<title>Before Caffold</title>");
  await page.goto("/settings");
  const workspace = page.locator("caffold-task-workspace");
  const tab = (mode) =>
    workspace.locator(`.task-workspace-navigation button[data-workspace-mode="${mode}"]`);
  await workspace.locator('button[data-settings-section="appearance"]').click();
  await expect(page).toHaveURL("/settings/appearance");
  // A phone shows Tasks home without tabs while it has no Tasks, so the page
  // is left for Notes, which keeps them.
  await tab("notes").click();
  await expect(page).toHaveURL("/notes");
  await tab("settings").click();
  await expect(page).toHaveURL("/settings/appearance");
  const entries = await historyLength(page);

  await workspace.getByRole("button", { name: "Back to settings" }).click();
  await expect(page).toHaveURL("/settings");
  expect(await historyLength(page)).toBe(entries);
  await page.goBack();
  await expect(page).toHaveTitle("Before Caffold");
});

test("keeps the viewer chosen on a file when a phone's Back rewinds to its list", { tag: "@phone" }, async ({
  page,
}) => {
  const { taskScenario, tasksPage, taskReview } =
    await openCompletedTaskForReview(page);
  const review = `/tasks/${taskScenario.taskId}/review`;
  await tasksPage.getByRole("button", { name: "Working Tree", exact: true }).click();
  await taskReview.locator('button[data-file-tree-relative-path="planner.rs"]').click();
  await expect(page).toHaveURL(`${review}?file=planner.rs`);
  const entries = await historyLength(page);

  await taskReview.getByRole("button", { name: "Source", exact: true }).click();
  await expect(page).toHaveURL(`${review}?view=source&file=planner.rs`);

  await taskReview.getByRole("button", { name: "Back to navigator" }).click();
  await expect(page).toHaveURL(`${review}?view=source`);
  expect(await historyLength(page)).toBe(entries);
  await page.goForward();
  await expect(page).toHaveURL(`${review}?view=source&file=planner.rs`);
});

test("reopens each tab where it was left after a reload", { tag: "@server-changes" }, async ({
  page,
}) => {
  await page.goto("/settings");
  const workspace = page.locator("caffold-task-workspace");
  const tab = (mode) =>
    workspace.locator(`.task-workspace-navigation button[data-workspace-mode="${mode}"]`);
  await workspace.locator('button[data-settings-section="keyboard"]').click();
  await expect(page).toHaveURL("/settings/keyboard");
  await tab("tasks").click();
  await expect(page).toHaveURL("/");

  await page.reload();
  await expect(workspace.locator("caffold-task-navigator")).toBeVisible();
  await tab("settings").click();
  await expect(page).toHaveURL("/settings/keyboard");
});

function historyLength(page) {
  return page.evaluate(() => window.history.length);
}

function followLink(page, href) {
  return page.evaluate((target) => {
    const anchor = document.createElement("a");
    anchor.href = target;
    anchor.textContent = target;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
  }, href);
}

test("a page the service worker kept shows the name and icon the server gives now", { tag: "@server-changes" }, async ({
  page,
}) => {
  await page.goto("/");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.state ?? null))
    .toBe("activated");

  // Health answers as a server renamed after this build's page was kept.
  await page.route(/\/api\/server\/bootstrap(?:\?|$)/, async (route) => {
    const response = await route.fetch();
    return route.fulfill({
      response,
      json: { ...(await response.json()), serverName: "Caffold Linux", serverIcon: "teal" },
    });
  });

  await page.reload();

  expect(
    await page.evaluate(async () => {
      const cache = await caches.open((await caches.keys()).find((key) => key.startsWith("caffold-shell-")));
      return {
        page: Boolean(await cache.match("/")),
        manifest: Boolean(await cache.match("/assets/manifest.webmanifest")),
      };
    }),
  ).toEqual({ page: true, manifest: false });
  await expect(page).toHaveTitle("Caffold Linux");
  await expect(page.locator('meta[name="application-name"]')).toHaveAttribute(
    "content",
    "Caffold Linux",
  );
  await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute(
    "content",
    "Caffold Linux",
  );
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute(
    "href",
    "/icons/teal/favicon-32.png",
  );
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute(
    "href",
    "/icons/teal/apple-touch-icon.png",
  );
  await page.unrouteAll({ behavior: "wait" });
});

test("does not serve obsolete standalone application routes", { tag: "@server-steady" }, async ({ request }) => {
  for (const route of [
    "/files",
    "/git/diff",
    "/git/compare",
    "/git/log",
    "/github/issues",
    "/github/pulls",
  ]) {
    expect((await request.get(route, { maxRedirects: 0 })).status(), route).toBe(404);
  }
});

test("Escape closes the open menu, then leaves the button that opened it", { tag: "@server-steady" }, async ({ page }) => {
  await page.goto("/");
  await waitForInitialRoute(page);
  const toggle = page.getByRole("button", { name: "Task list actions" });
  const menu = page.locator(".task-list-actions-popover");
  await toggle.click();
  await expect(menu).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(toggle).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(toggle).not.toBeFocused();
});

test("keeps exceptional build mismatch outside application layout", { tag: "@all-viewports" }, async ({
  page,
}) => {
  await page.goto("/");
  await waitForAppShellBootstrap(page);
  const shell = page.locator("caffold-app-shell");
  const alert = shell.locator("caffold-build-mismatch-alert");
  await expect(alert).toBeHidden();
  await shell.evaluate((element) => {
    element.updateBuildStatus({
      buildId: "new-server-build",
      buildLabel: "new-server-build",
    });
  });
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("New Caffold build available");
  await expect(alert.getByRole("button", { name: "Reload" })).toBeVisible();

  await alert.getByRole("button", { name: "Reload" }).focus();
  await waitForActionHintTarget(page, "Reload");
  await page.keyboard.press("f");
  const hint = page.locator("caffold-action-hint-dialog > dialog:modal");
  await expect(hint.getByRole("button", { name: / — Reload$/ })).toBeVisible();
  await page.keyboard.press("Escape");

  const layout = await shell.evaluate((element) => {
    const main = element.shadowRoot.querySelector(".app-main").getBoundingClientRect();
    const shellRect = element.getBoundingClientRect();
    const alertElement = element.shadowRoot.querySelector("caffold-build-mismatch-alert");
    const alertRect = alertElement.getBoundingClientRect();
    const style = getComputedStyle(alertElement);
    return {
      alertBottom: Math.round(alertRect.bottom),
      alertTop: Math.round(alertRect.top),
      mainBottom: Math.round(main.bottom),
      position: style.position,
      shellPosition: getComputedStyle(element).position,
      shellBottom: Math.round(shellRect.bottom),
      shellTop: Math.round(shellRect.top),
      zIndex: Number(style.zIndex),
    };
  });
  expect(layout).toMatchObject({
    alertBottom: page.viewportSize().height,
    mainBottom: page.viewportSize().height,
    position: "fixed",
    shellBottom: page.viewportSize().height,
    shellPosition: "fixed",
    shellTop: 0,
  });
  expect(layout.alertTop).toBeLessThan(layout.mainBottom);
  expect(layout.zIndex).toBeGreaterThan(20);
});

test("keeps a phone's page at its own scale when it is pinched", { tag: "@phone" }, async ({
  page,
}) => {
  await page.goto("/");
  await waitForAppShellBootstrap(page);
  const viewport = page.viewportSize();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.synthesizePinchGesture", {
    x: viewport.width / 2,
    y: viewport.height / 2,
    scaleFactor: 2,
    gestureSourceType: "touch",
  });
  expect(await page.evaluate(() => window.visualViewport.scale)).toBe(1);
});

// What each says of itself to a page opened there.
const SCREENS = {
  "an iPhone Duo folded": { standalone: true, width: 466, height: 678, covers: true },
  "an iPhone Duo opened": { standalone: true, width: 669, height: 951, covers: true },
  "an iPhone Duo's Safari": { standalone: false, width: 466, height: 678, covers: false },
  "an iPhone": { standalone: true, width: 402, height: 874, covers: false },
  "an iPad mini": { standalone: true, width: 744, height: 1133, covers: false },
  "an Android foldable": { standalone: undefined, width: 704, height: 933, covers: false },
};

for (const [name, { covers, ...device }] of Object.entries(SCREENS)) {
  test(`${covers ? "covers" : "does not cover"} the whole screen of ${name}`, { tag: "@server-steady" }, async ({ page }) => {
    await page.addInitScript(({ standalone, width, height }) => {
      Object.defineProperty(navigator, "standalone", { value: standalone });
      Object.defineProperty(screen, "width", { value: width });
      Object.defineProperty(screen, "height", { value: height });
    }, device);
    await page.goto("/");
    await waitForAppShellBootstrap(page);

    const viewport = await page.locator('meta[name="viewport"]').getAttribute("content");
    expect(viewport.includes("viewport-fit=cover")).toBe(covers);
  });
}

test("stays beside a folded iPhone Duo's strip while it is turned on its side", { tag: "@server-steady" }, async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "standalone", { value: true });
    Object.defineProperty(screen, "width", { value: 466 });
    Object.defineProperty(screen, "height", { value: 678 });
  });
  await page.setViewportSize({ width: 678, height: 466 });
  await page.goto("/");
  await waitForAppShellBootstrap(page);

  const viewport = page.locator('meta[name="viewport"]');
  await expect(viewport).not.toHaveAttribute("content", /viewport-fit/);

  await page.setViewportSize({ width: 466, height: 678 });
  await expect(viewport).toHaveAttribute("content", /, viewport-fit=cover$/);

  await page.setViewportSize({ width: 678, height: 466 });
  await expect(viewport).not.toHaveAttribute("content", /viewport-fit/);
});

async function waitForAppShellBootstrap(page) {
  await expect.poll(() => page.locator("caffold-app-shell").evaluate(
    (shell) => shell.foregroundRecoverySnapshot,
  )).toMatchObject({ lastTrigger: "bootstrap", presentation: "none" });
}
