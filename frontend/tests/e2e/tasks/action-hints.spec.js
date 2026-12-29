import { expect, test } from "@playwright/test";
import {
  actionHintBadgePresentation,
  badgeAtRowEndMiddle,
  workspaceOcclusionTargets,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { waitForInitialRoute } from "../support/initial-route.js";
import { importPageModule } from "../support/page-modules.js";
import { focusLook, pointerHovers } from "../support/focus-look.js";
import { TASK_PERMISSION_FIXTURE } from "../support/task-api-fixture.js";
import {
  AGENT_MODELS_FIXTURE,
  activeTaskProjection,
  canonicalTaskState,
  captureReviewScreenshot,
  installEventSourceMock,
  isScrolledToBottom,
  mockAgentModels,
  scrollTop,
} from "../support/task-fixtures.js";
import { AGENT_MODELS_ROUTE, fulfillAgentModels } from "../support/agent-catalog-fixture.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

test("reads shortcut chords left to right in Arabic help", { tag: ["@server-steady", "@webkit"] }, async ({ page }, testInfo) => {
  await page.route("**/api/server/settings", (route) => route.fulfill({
    json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ar" },
  }));
  await installActionHintFixture(page, actionHintTasks(2));
  await page.goto("/tasks");
  await waitForInitialRoute(page);
  await page.locator(".task-workspace-surface").focus();
  await page.keyboard.press("?");

  const help = page.locator("caffold-keyboard-shortcut-dialog > dialog:modal");
  await expect(help).toHaveCSS("direction", "rtl");
  const chord = help.locator("kbd").filter({ hasText: /^⌘J$/ });
  await chord.scrollIntoViewIfNeeded();
  await expect(chord).toHaveCSS("direction", "ltr");
  const order = await chord.evaluate((element) => {
    const text = Array.from(element.childNodes).find((node) => node.nodeType === Node.TEXT_NODE);
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 1);
    const modifier = range.getBoundingClientRect().left;
    range.setStart(text, 1);
    range.setEnd(text, 2);
    return { modifier, letter: range.getBoundingClientRect().left };
  });
  expect(order.modifier).toBeLessThan(order.letter);
  const alternative = help.locator("kbd").filter({ hasText: /^Ctrl\+`$/ });
  await expect(alternative).toHaveCSS("direction", "ltr");
  await captureReviewScreenshot(page, testInfo, "rtl-shortcut-chords");
});

test("shows only declared visible targets in frozen visual order", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const pageErrors = [];
  const browserErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") {
      browserErrors.push(message.text());
    }
  });
  page.on("requestfailed", (request) => {
    browserErrors.push(`${request.url()}: ${request.failure()?.errorText}`);
  });
  page.on("response", (response) => {
    if (response.status() >= 400) {
      browserErrors.push(`${response.status()} ${response.url()}`);
    }
  });

  const tasks = actionHintTasks(48);
  await installActionHintFixture(page, tasks);
  await page.goto("/tasks");
  await expect(page.locator("caffold-active-task-row")).toHaveCount(tasks.length);
  expect(pageErrors).toEqual([]);
  expect(browserErrors).toEqual([]);

  const surface = page.locator(".task-workspace-surface");
  const menu = page.locator(".task-list-actions");
  await expect(menu).toBeVisible();
  await menu.focus();
  await page.keyboard.press("f");

  const dialog = actionHintDialog(page);
  await expect(dialog).toBeVisible();
  // The dialog only takes the keys; it is not a control to ring.
  await expect(dialog).toBeFocused();
  expect(await dialog.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
  await expect(dialog).toHaveCSS("outline-style", "none");

  // A badge shows focus on its own face, as it shows hover, so no edge cuts it.
  const badge = dialog.getByRole("button", { name: / — Task list actions$/ });
  await page.mouse.move(0, 0);
  await badge.evaluate((element) => element.blur());
  const resting = await focusLook(badge);
  await badge.hover();
  const hovered = await focusLook(badge);
  await page.mouse.move(0, 0);
  await page.keyboard.press("Shift");
  await badge.evaluate((element) => element.focus());
  expect(await badge.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
  const focused = await focusLook(badge);
  expect(focused).not.toEqual(resting);
  expect(hovered).toEqual(await pointerHovers(page) ? focused : resting);

  await dialog.evaluate((element) => element.focus());
  await expect(dialog.locator(":scope > .action-hint-instructions"))
    .toHaveCount(0);
  await expect(dialog.locator(":scope > .sr-only")).toHaveCount(3);

  const eligible = await visibleTaskTitles(page);
  expect(eligible.length).toBeGreaterThan(0);
  expect(eligible.length).toBeLessThan(tasks.length);
  const taskBadges = dialog.locator(
    'button[data-action-hint-code^="T"]',
  );
  await expect(taskBadges).toHaveCount(eligible.length);
  expect(await taskBadges.evaluateAll((badges) =>
    badges.map((badge) => badge.getAttribute("aria-label")
      .replace(/^[A-Z]+ — Open task(?: recovery)?: /, ""))
  )).toEqual(eligible);
  await expect(dialog.locator('[data-action-hint-code="TA"]')).toBeVisible();
  // New Task waits inside the Task list actions menu while Tasks are listed.
  await expect(dialog.locator('[data-action-hint-code="N"]')).toHaveCount(0);
  await expect(badge).toBeVisible();
  await expect(dialog.getByLabel(/ — New Task in /)).toHaveCount(1);
  await expect(dialog.getByLabel(/ — Collapse /)).toHaveCount(1);

  const createPrompt = page.locator(
    'caffold-task-new textarea[name="prompt"]',
  );
  if (await createPrompt.isVisible()) {
    await expect(dialog.locator('[data-action-hint-code="M"]')).toBeVisible();
    await expect(dialog.locator('[data-action-hint-code="P"]')).toBeVisible();
    await expect(dialog.getByLabel(/Show folders/)).toBeVisible();
  } else {
    await expect(dialog.locator('[data-action-hint-code="M"]')).toHaveCount(0);
    await expect(dialog.locator('[data-action-hint-code="P"]')).toHaveCount(0);
    await expect(dialog.getByLabel(/Show folders/)).toHaveCount(0);
  }

  const anchored = await badge.evaluate((badge, control) => {
    const controlRect = control.getBoundingClientRect();
    const badgeRect = badge.getBoundingClientRect();
    return {
      left: Math.abs(controlRect.left - badgeRect.left),
      top: Math.abs(controlRect.top - badgeRect.top),
    };
  }, await menu.elementHandle());
  expect(anchored.left).toBeLessThanOrEqual(1);
  expect(anchored.top).toBeLessThanOrEqual(1);

  const touchPolicy = await dialog.evaluate((element) => {
    const dispatch = (touchCount) => {
      const event = new Event("touchmove", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(event, "touches", {
        value: Array.from({ length: touchCount }, () => ({})),
      });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    };
    return { panPrevented: dispatch(1), pinchPrevented: dispatch(2) };
  });
  expect(touchPolicy).toEqual({ panPrevented: true, pinchPrevented: false });

  await captureReviewScreenshot(page, testInfo, "action-hints-overlay");
  const routeBeforeOverlayCancel = page.url();
  await page.mouse.click(5, 5);
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(routeBeforeOverlayCancel);
  await expect(menu).toBeFocused();

  await page.keyboard.press("f");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(menu).toBeFocused();
  await expect(surface).toBeVisible();
});

test("separates Arabic task and section hints from trailing controls", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  await page.route("**/api/server/settings", (route) => route.fulfill({
    json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ar" },
  }));
  await installActionHintFixture(page, actionHintTasks(3));
  await page.goto("/tasks");
  const task = page.locator("caffold-active-task-row button.task-row").first();
  await expect(task).toHaveCSS("direction", "rtl");
  await page.locator(".task-list-actions").focus();
  await page.keyboard.press("f");

  const dialog = actionHintDialog(page);
  const taskBadge = dialog.getByRole("button", { name: /المهمة المفتوحة:.*Action Hint Task 01/ });
  await expect(taskBadge).toBeVisible();
  const viewportRight = await page.evaluate(() => {
    const viewport = window.visualViewport;
    return viewport ? viewport.offsetLeft + viewport.width : window.innerWidth;
  });
  const [taskBox, indicators, taskHint] = await Promise.all([
    task.boundingBox(),
    task.locator(".task-row-indicators").boundingBox(),
    taskBadge.boundingBox(),
  ]);
  // Badges stay four pixels inside the viewport even against a full-width row.
  const taskStart = Math.min(taskBox.x + taskBox.width, viewportRight - 4);
  expect(Math.abs(taskStart - taskHint.x - taskHint.width)).toBeLessThanOrEqual(1);
  expect(taskHint.x).toBeGreaterThan(indicators.x + indicators.width);

  const section = page.locator(".task-repository-header").filter({ has: page.locator(".section-open") }).first();
  const collapseBadge = dialog.getByRole("button", { name: / — طي action-hints$/ });
  const createBadge = dialog.getByRole("button", { name: / — مهمة جديدة في action-hints$/ });
  await expect(collapseBadge).toBeVisible();
  await expect(createBadge).toBeVisible();
  const [foldButton, plusButton, foldHint, plusHint] = await Promise.all([
    section.locator(".task-repository-select").boundingBox(),
    section.locator(".section-open").boundingBox(),
    collapseBadge.boundingBox(),
    createBadge.boundingBox(),
  ]);
  const foldStart = Math.min(foldButton.x + foldButton.width, viewportRight - 4);
  expect(Math.abs(foldStart - foldHint.x - foldHint.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(plusButton.x + plusButton.width - plusHint.x - plusHint.width)).toBeLessThanOrEqual(1);
  expect(foldHint.x).toBeGreaterThan(plusHint.x + plusHint.width);
  await captureReviewScreenshot(page, testInfo, "rtl-task-action-hint-positions");
});

test("retires newly covered Task rows on panel resize without reallocating frozen codes", { tag: ["@desktop", "@foldable"] }, async ({ page }, testInfo) => {
  await installActionHintFixture(page, actionHintTasks(48));
  await page.setViewportSize({ width: 933, height: 440 });
  await page.goto("/tasks");
  await expect(page.locator("caffold-active-task-row")).toHaveCount(48);

  const initial = await workspaceOcclusionTargets(page.locator("caffold-task-navigator"));
  expect(initial.covered.length).toBeGreaterThan(0);
  const dialog = await enterActionHints(page);
  for (const label of initial.covered) await expect(dialog.getByLabel(new RegExp(` — ${label}$`))).toHaveCount(0);
  const frozen = await dialog.locator('button[data-action-hint-code^="T"]').evaluateAll((badges) => badges.map((badge) => ({
    label: badge.getAttribute("aria-label").replace(/^[A-Z]+ — /, ""), code: badge.dataset.actionHintCode,
  })));

  const panel = page.locator("caffold-task-workspace-navigation");
  await panel.evaluate((element) => { element.style.height = `${element.getBoundingClientRect().height + 80}px`; });
  const expanded = await workspaceOcclusionTargets(page.locator("caffold-task-navigator"));
  const retired = frozen.filter(({ label }) => expanded.covered.includes(label));
  const surviving = frozen.filter(({ label }) => expanded.clear.includes(label));
  expect(retired.length).toBeGreaterThan(0);
  expect(surviving.length).toBeGreaterThan(0);
  for (const { code } of retired) await expect(dialog.locator(`[data-action-hint-code="${code}"]`)).toHaveCount(0);
  for (const { code, label } of surviving) await expect(dialog.locator(`[data-action-hint-code="${code}"]`)).toHaveAttribute("aria-label", `${code} — ${label}`);
  await expect(dialog.getByLabel(/Open Notes$/)).toBeVisible();
  await captureReviewScreenshot(page, testInfo, "floating-hints-resize");

  await panel.evaluate((element) => { element.style.removeProperty("height"); });
  for (const { code } of retired) await expect(dialog.locator(`[data-action-hint-code="${code}"]`)).toHaveCount(0);

  await page.keyboard.press("Escape");
  await enterActionHints(page);
  for (const { label } of retired) await expect(dialog.getByLabel(new RegExp(` — ${label}$`))).toBeVisible();
  await page.keyboard.press("Escape");

  await page.locator(".task-list-scroll").evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await enterActionHints(page);
  const last = dialog.getByLabel(/Open task: Action Hint Task 48$/);
  await expect(last).toBeVisible();
  await page.keyboard.type((await last.getAttribute("data-action-hint-code")).toLowerCase());
  await expect(page).toHaveURL("/tasks/action_hint_48");
});

test("opens global shortcut help from Normal and replaces Action Hints", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installActionHintFixture(page, actionHintTasks(2));
  await page.goto("/tasks");
  await waitForInitialRoute(page);

  const opener = page.locator(".task-workspace-surface");
  const help = page.locator(
    "caffold-keyboard-shortcut-dialog > dialog:modal",
  );
  await opener.focus();
  await page.keyboard.press("?");
  await expect(help).toBeVisible();
  await expect(help.getByRole("heading", { name: "Keyboard shortcuts" }))
    .toBeVisible();
  // The first is F's row; its key combination's row shares the description.
  await expect(help.getByText("Show available actions", { exact: true }).first())
    .toBeVisible();
  await expect(help.getByText("Scroll left or right", { exact: true }))
    .toBeVisible();
  await expect(help).toContainText("Select a scroll area");
  await expect(help).toContainText("Switch conversation");
  await expect(help.locator("h3").last()).toHaveText("Key combinations");
  const terminal = help.locator("dl > div").filter({
    hasText: "Open the terminal, or return from it",
  });
  await expect(terminal.locator("dt kbd")).toHaveText(["⌘J", "Ctrl+`"]);
  await expect(page.locator("caffold-app-shell")).toHaveAttribute(
    "data-keyboard-shortcut-help",
    "open",
  );
  await captureReviewScreenshot(page, testInfo, "keyboard-shortcut-help");

  await page.keyboard.press("?");
  await expect(help).toBeHidden();
  await expect(opener).toBeFocused();

  await page.keyboard.press("f");
  const hints = actionHintDialog(page);
  await expect(hints).toBeVisible();
  await page.keyboard.press("?");
  await expect(hints).toBeHidden();
  await expect(help).toBeVisible();
  await expect(page.locator("caffold-app-shell")).toHaveAttribute(
    "data-action-hint-last-exit",
    "shortcut-help",
  );

  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();
  await expect(hints).toBeHidden();
  await expect(opener).toBeFocused();
});

test("⇧⌘F and Ctrl+Shift+F show actions from the prompt, even with keyboard navigation off", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installActionHintFixture(page, actionHintTasks(2));
  await page.goto("/tasks");
  await waitForInitialRoute(page);
  const prompt = page.locator('caffold-task-new textarea[name="prompt"]');
  const hints = actionHintDialog(page);

  await prompt.fill("draft");
  await page.keyboard.press("Meta+Shift+KeyF");
  await expect(hints).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(hints).toBeHidden();
  await expect(prompt).toBeFocused();
  await expect(prompt).toHaveValue("draft");

  await page.goto("/settings/keyboard");
  await page.getByRole("switch", { name: "Keyboard navigation" }).uncheck();
  await page.goto("/tasks");
  await prompt.focus();
  await page.keyboard.press("Control+Shift+KeyF");
  await expect(hints).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(hints).toBeHidden();
  await expect(prompt).toBeFocused();
});

test("Action Hints inside shortcut help reach its Close button", { tag: "@server-steady" }, async ({
  page,
}, testInfo) => {
  await installActionHintFixture(page, actionHintTasks(2));
  await page.goto("/tasks");
  await waitForInitialRoute(page);

  const opener = page.locator(".task-workspace-surface");
  const help = page.locator(
    "caffold-keyboard-shortcut-dialog > dialog:modal",
  );
  const hints = help.locator("caffold-action-hint-dialog > dialog:modal");
  await opener.focus();
  await page.keyboard.press("?");
  await expect(help).toBeVisible();

  await page.keyboard.press("f");
  await expect(hints).toBeVisible();
  await expect(hints.locator("button[data-action-hint-code]")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(hints).toBeHidden();
  await expect(help).toBeVisible();

  await page.keyboard.press("f");
  const close = hints.getByLabel(/ — Close keyboard shortcuts$/);
  await expect(close).toBeVisible();
  await captureReviewScreenshot(page, testInfo, "shortcut-help-action-hints");
  const code = await close.getAttribute("data-action-hint-code");
  await page.keyboard.type(code.toLowerCase());
  await expect(help).toBeHidden();
  await expect(opener).toBeFocused();
});

test("closes Hint when printable input cannot match an action", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installActionHintFixture(page, actionHintTasks(2));
  await page.goto("/tasks");
  await expect(page.locator("caffold-active-task-row > button.task-row")).toHaveCount(2);
  // Bootstrap applies the final route before publishing initial activation.
  await expect.poll(() => page.evaluate(() => {
    const snapshot = document.querySelector("caffold-app-shell")?.foregroundRecoverySnapshot;
    return snapshot?.lastTrigger === "bootstrap" ? snapshot.generation : 0;
  })).toBeGreaterThan(0);

  const opener = page.locator(".task-list-actions");
  await opener.focus();
  await page.keyboard.press("f");
  const dialog = actionHintDialog(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-action-hint-code="TA"]')).toBeVisible();
  await expect(dialog.locator('[data-action-hint-code^="TX"]')).toHaveCount(0);
  const unrelatedBadge = dialog.locator(
    'button[data-action-hint-code]:not([data-action-hint-code^="T"])',
  ).first();
  await expect(unrelatedBadge).toBeVisible();

  await page.keyboard.press("t");
  await expect(dialog).toHaveAttribute("data-input-state", "partial");
  await expect(unrelatedBadge).toBeHidden();
  await page.keyboard.press("Backspace");
  await expect(unrelatedBadge).toBeVisible();
  await page.keyboard.press("t");
  await page.keyboard.press("x");

  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
  await expect(page.locator("caffold-app-shell")).toHaveAttribute(
    "data-action-hint-last-exit",
    "no-match",
  );

  await page.keyboard.press("f");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("1");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
  await expect(page.locator("caffold-app-shell")).toHaveAttribute(
    "data-action-hint-last-exit",
    "no-match",
  );

  await page.keyboard.press("f");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("keeps Hint ownership across an unrelated disclosure change", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installActionHintFixture(page, actionHintTasks(2));
  await page.goto("/tasks");
  await waitForInitialRoute(page);
  await enterActionHints(page);
  const hint = actionHintDialog(page);

  await page.evaluate(() => {
    const details = document.createElement("details");
    details.dataset.actionHintUnrelatedDisclosure = "";
    details.append(document.createElement("summary"));
    document.body.append(details);
  });
  await page.locator("details[data-action-hint-unrelated-disclosure]").evaluate(
    (details) => {
      details.open = true;
    },
  );

  await expect(hint).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(hint).toBeHidden();
  await page.locator("details[data-action-hint-unrelated-disclosure]").evaluate(
    (details) => details.remove(),
  );
});

test("activates a Task through its existing route and responsive focus owner", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const tasks = actionHintTasks(2);
  await installActionHintFixture(page, tasks);
  await page.goto("/tasks");
  await expect(page.locator("caffold-active-task-row")).toHaveCount(tasks.length);

  await enterActionHints(page);
  await page.keyboard.press("t");
  await page.keyboard.press("a");
  await expect(page).toHaveURL(`/tasks/${tasks[0].taskId}`);
  await expect(actionHintDialog(page)).toBeHidden();
  if (testInfo.project.name === "phone") {
    await expect(page.locator(".tasks-detail-pane")).toBeFocused();
  } else {
    await expect(
      page.locator(`.task-row[data-task-id="${tasks[0].taskId}"]`),
    ).toBeFocused();
  }
  await expect(
    page.locator(
      ".task-follow-up-form textarea[name='prompt']",
    ),
  ).toBeVisible();

  const streamedPatch = page.locator(
    ".task-conversation [data-action-hint-conversation-patch]",
  );
  await page.locator(".task-conversation").evaluate((list) => {
    const patch = document.createElement("li");
    patch.dataset.actionHintConversationPatch = "";
    patch.setAttribute("aria-hidden", "true");
    patch.style.blockSize = "1px";
    patch.style.overflow = "hidden";
    patch.textContent = "Streamed Conversation patch A";
    list.append(patch);
  });
  if (testInfo.project.name === "phone") {
    await page.locator(".tasks-detail-pane").focus();
  } else {
    await page.locator(
      `.task-row[data-task-id="${tasks[0].taskId}"]`,
    ).focus();
  }
  await page.keyboard.press("f");
  const dialog = actionHintDialog(page);
  await expect(dialog).toBeVisible();

  await streamedPatch.evaluate((patch) => {
    patch.textContent = "Streamed Conversation patch B";
  });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-action-hint-code="M"]')).toBeVisible();
  await expect(dialog.locator('[data-action-hint-code="P"]')).toHaveAttribute(
    "aria-label",
    "P — Edit follow-up prompt",
  );

  await page.locator(".task-list-scroll").evaluate((scroller) => {
    scroller.dispatchEvent(new Event("scroll"));
  });
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
});

test("allocates Settings navigation automatically and accepts F inside Hint mode", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installActionHintFixture(page, actionHintTasks(2));
  await page.goto("/settings");
  await waitForInitialRoute(page);

  await enterActionHints(page);
  const dialog = actionHintDialog(page);
  await page.locator(".settings-navigator-list").evaluate((scroller) => {
    scroller.dispatchEvent(new Event("scroll"));
  });
  await expect(dialog).toBeVisible();
  const codes = await dialog.locator("button[data-action-hint-code]").evaluateAll(
    (badges) => badges.map((badge) => badge.dataset.actionHintCode),
  );
  expect(codes.length).toBeGreaterThanOrEqual(4);
  // More targets than one-letter codes give the last ones two letters, and
  // no code starts another.
  expect(
    codes.filter((code) =>
      codes.some((other) => other !== code && other.startsWith(code)),
    ),
  ).toEqual([]);
  expect(codes.every((code) => !["N", "M", "P", "T"].includes(code[0])))
    .toBe(true);

  const fBadge = dialog.locator('[data-action-hint-code="F"]');
  await expect(fBadge).toBeVisible();
  await page.keyboard.press("f");
  await expect(dialog).toBeHidden();
  await expect(page.locator("caffold-app-shell")).toHaveAttribute(
    "data-action-hint-last-exit",
    "activated:F",
  );

  await page.goto("/settings");
  await enterActionHints(page);
  await dialog.getByLabel(/Open Tasks$/).click();
  await expect(page).toHaveURL("/");

  await page.goto("/settings/keyboard");
  await enterActionHints(page);
  await expect(dialog.getByLabel(/Open Keyboard settings$/)).toHaveCount(0);
  await expect(dialog.getByLabel(/Action Hints/)).toHaveCount(0);
  await page.locator(".settings-navigator-list").evaluate((scroller) => {
    scroller.dispatchEvent(new Event("scroll"));
  });
  await expect(dialog).toBeVisible();

  const back = dialog.getByLabel(/Back to settings$/);
  if (testInfo.project.name === "phone") {
    await expect(back).toBeVisible();
    const code = await back.getAttribute("data-action-hint-code");
    await page.keyboard.type(code.toLowerCase());
    await expect(page).toHaveURL("/settings");
  } else {
    await expect(back).toHaveCount(0);
    await page.keyboard.press("Escape");
  }
});

test("keeps badge Tab order and native click, Enter, and Space activation", { tag: "@server-steady" }, async ({
  page,
}) => {
  const tasks = actionHintTasks(1);
  await installActionHintFixture(page, tasks);
  await page.goto("/tasks");
  await expect(page.locator("caffold-active-task-row")).toHaveCount(tasks.length);

  await enterActionHints(page);
  const dialog = actionHintDialog(page);
  await page.keyboard.press("Tab");
  await expect(dialog.locator("button:focus")).toHaveCount(1);
  await page.keyboard.press("Escape");

  // New Task sits in the Task list actions menu: its badge opens the menu's
  // badges, where N opens New Task.
  await enterActionHints(page);
  const menuBadge = dialog.getByRole("button", { name: / — Task list actions$/ });
  const popoverHint = popoverActionHintDialog(page);
  await menuBadge.focus();
  await page.keyboard.press("Enter");
  await expect(popoverHint).toBeVisible();
  await popoverHint.locator('[data-action-hint-code="N"]').focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/tasks/new");

  await page.goto("/tasks");
  await expect(page.locator("caffold-active-task-row")).toHaveCount(tasks.length);
  await enterActionHints(page);
  await menuBadge.click();
  await expect(popoverHint).toBeVisible();
  await popoverHint.locator('[data-action-hint-code="N"]').click();
  await expect(page).toHaveURL("/tasks/new");

  await page.goto("/tasks");
  await expect(page.locator("caffold-active-task-row")).toHaveCount(tasks.length);
  await enterActionHints(page);
  await dialog.locator('[data-action-hint-code="TA"]').focus();
  await page.keyboard.press("Space");
  await expect(page).toHaveURL(`/tasks/${tasks[0].taskId}`);
});

test("puts N on the empty-list guide's New Task", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installActionHintFixture(page, []);
  await page.goto("/tasks");
  await expect(
    page.locator('caffold-active-task-list [data-task-action="open-new-from-empty-list"]'),
  ).toBeVisible();

  const dialog = await enterActionHints(page);
  await expect(dialog.locator('[data-action-hint-code="N"]')).toHaveAttribute(
    "aria-label",
    "N — New Task",
  );
  await page.keyboard.press("n");
  await expect(page).toHaveURL("/tasks/new");
  await expect(dialog).toBeHidden();
});

test("keeps keyboard navigation available after opening New Task", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installActionHintFixture(page, actionHintTasks(2));
  await page.goto("/tasks");
  await waitForInitialRoute(page);

  const dialog = await enterActionHints(page);
  const menuCode = await dialog
    .getByRole("button", { name: / — Task list actions$/ })
    .getAttribute("data-action-hint-code");
  await page.keyboard.type(menuCode.toLowerCase());
  await expect(popoverActionHintDialog(page)).toBeVisible();
  await page.keyboard.press("n");
  await expect(page).toHaveURL("/tasks/new");
  await expect(actionHintDialog(page)).toBeHidden();
  const prompt = page.locator(
    'caffold-task-new textarea[name="prompt"]',
  );
  await expect(prompt).toBeVisible();
  await expect(prompt).not.toBeFocused();

  await page.keyboard.press("f");
  await expect(actionHintDialog(page)).toBeVisible();
  await page.keyboard.press("p");
  await expect(actionHintDialog(page)).toBeHidden();
  await expect(prompt).toBeFocused();
  await expect(prompt).toHaveValue("");
});

test("does not enter while a Task route is still loading", { tag: "@server-steady" }, async ({
  page,
}) => {
  const tasks = actionHintTasks(1);
  await installActionHintFixture(page, tasks, { bootstrapDetail: false });
  await page.goto("/tasks");
  await expect(page.locator("caffold-active-task-row")).toHaveCount(tasks.length);

  await enterActionHints(page);
  await page.keyboard.press("t");
  await page.keyboard.press("a");
  await expect(page).toHaveURL(`/tasks/${tasks[0].taskId}`);
  await expect(page.getByText("Loading conversation…", { exact: true })).toBeVisible();

  const row = page.locator(
    `.task-row[data-task-id="${tasks[0].taskId}"]`,
  );
  await row.focus();
  await page.keyboard.press("f");
  await expect(actionHintDialog(page)).toBeHidden();
  await expect(row).toBeFocused();
});

test("hands create M to the native model popover and P to prompt editing", { tag: "@all-viewports" }, async ({
  page,
}) => {
  await installActionHintFixture(page, []);
  await page.goto("/tasks");

  const prompt = page.locator(
    'caffold-task-new textarea[name="prompt"]',
  );
  await expect(prompt).toBeVisible();
  await prompt.focus();
  await page.keyboard.press("Escape");
  await expect(page.locator(".tasks-detail-pane")).toBeFocused();

  await page.keyboard.press("f");
  await page.keyboard.press("m");
  const modelButton = page.locator("caffold-task-new .task-model-button");
  const modelPopover = page.locator(
    "caffold-task-new .task-model-popover",
  );
  await expect(modelPopover).toBeVisible();
  const popoverHint = popoverActionHintDialog(page);
  await expect(popoverHint).toBeVisible();
  const lowBadge = popoverHint.getByRole("button", {
    name: / — low.*Selected$/,
  });
  await expect(lowBadge).toBeVisible();
  await expectBadgeBeforeName(
    lowBadge,
    modelPopover.locator(
      '[data-turn-options-action="select-effort"][data-effort="low"]',
    ),
  );
  await expectBadgeBeforeName(
    popoverHint.getByRole("button", { name: / — GPT-5\.6-Sol.*Selected$/ }),
    modelPopover.locator(
      '[data-turn-options-action="select-model"][aria-pressed="true"]',
    ),
  );
  await expect.poll(() => badgeAtRowEndMiddle(
    popoverHint.getByRole("button", { name: / — Codex$/ }),
    modelPopover.locator('[data-turn-options-action="browse-provider"][data-provider="codex"]'),
  )).toEqual({ atEnd: true, middle: true });

  await page.keyboard.press("Escape");
  await expect(popoverHint).toBeHidden();
  await expect(modelPopover).toBeHidden();
  await expect(modelButton).toBeFocused();

  const selectedModel = modelPopover.locator(
    '[data-turn-options-action="select-model"][aria-pressed="true"]',
  );
  await modelButton.click();
  await expect(modelPopover).toBeVisible();
  await expect(popoverHint).toBeHidden();
  await expect(selectedModel).toBeFocused();
  await page.keyboard.press("f");
  await expect(popoverHint).toBeVisible();
  const high = popoverHint.getByRole("button", { name: / — high$/ });
  const highCode = await high.getAttribute("data-action-hint-code");
  expect(highCode).toBeTruthy();
  await page.keyboard.type(highCode.toLowerCase());
  await expect(popoverHint).toBeHidden();
  await expect(modelPopover).toBeHidden();
  await expect(modelButton).toContainText("high");

  const refresh = Promise.withResolvers();
  await page.route(AGENT_MODELS_ROUTE, async (route) => {
    await refresh.promise;
    await fulfillAgentModels(route, { json: {
      ...AGENT_MODELS_FIXTURE,
      models: AGENT_MODELS_FIXTURE.models.map((option, index) => index === 0
        ? { ...option, displayName: `${option.displayName} Refreshed` }
        : option),
    } });
  });

  await modelButton.click();
  await expect(modelPopover).toBeVisible();
  await expect(popoverHint).toBeHidden();
  await expect(selectedModel).toBeFocused();
  await page.keyboard.press("f");
  await expect(popoverHint).toBeVisible();
  const selectedCode = await popoverHint
    .getByRole("button", { name: / — GPT-5\.6-Sol.*Selected$/ })
    .getAttribute("data-action-hint-code");
  expect(selectedCode).toBeTruthy();

  const rootBeforeRefresh = await modelPopover.elementHandle();
  const presentation = modelPopover.locator(":scope > caffold-keyboard-navigation-presentation");
  const presentationBeforeRefresh = await presentation.elementHandle();
  refresh.resolve();
  // The option buttons stay, so the open hints keep their codes and show the
  // new name.
  const refreshed = popoverHint.getByRole("button", {
    name: / — GPT-5\.6-Sol Refreshed.*Selected$/,
  });
  await expect(refreshed).toBeVisible();
  expect(await modelPopover.evaluate((node, previous) => node === previous, rootBeforeRefresh)).toBe(true);
  expect(await presentation.evaluate((node, previous) => node === previous, presentationBeforeRefresh)).toBe(true);
  expect(await refreshed.getAttribute("data-action-hint-code")).toBe(
    selectedCode,
  );
  await expect(modelPopover).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(popoverHint).toBeHidden();
  await expect(modelPopover).toBeHidden();

  await page.keyboard.press("f");
  await page.keyboard.press("p");
  await expect(prompt).toBeFocused();
  await page.keyboard.type("f");
  await expect(prompt).toHaveValue("f");
  await expect(actionHintDialog(page)).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(page.locator(".tasks-detail-pane")).toBeFocused();

  await page.evaluate(() => {
    const dialog = document.createElement("dialog");
    dialog.dataset.actionHintExternalOwner = "";
    dialog.tabIndex = -1;
    const input = document.createElement("input");
    dialog.append(input);
    document.body.append(dialog);
    dialog.showModal();
    dialog.focus();
  });
  const externalDialog = page.locator(
    "dialog[data-action-hint-external-owner]",
  );
  await expect(externalDialog).toBeVisible();
  await page.keyboard.press("f");
  await expect(actionHintDialog(page)).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(externalDialog).toBeHidden();
  await externalDialog.evaluate((dialog) => dialog.remove());
});

test(
  "an external popover keeps the keyboard only while it holds focus",
  { tag: ["@server-steady", "@webkit"] },
  async ({ page }) => {
    await installActionHintFixture(page, []);
    await page.goto("/tasks");
    const workspace = page.locator(".task-workspace-surface");
    await expect(workspace).toBeVisible();

    await page.evaluate(() => {
      const popover = document.createElement("div");
      popover.popover = "manual";
      popover.tabIndex = -1;
      const button = document.createElement("button");
      button.textContent = "External action";
      popover.append(button);
      document.body.append(popover);
      popover.showPopover();
      popover.focus();
    });

    const popover = page.locator("body > :popover-open");
    await expect(popover).toBeFocused();
    await page.keyboard.press("f");
    await expect(actionHintDialog(page)).toBeHidden();

    await popover.getByRole("button").focus();
    await page.keyboard.press("f");
    await expect(actionHintDialog(page)).toBeHidden();

    await workspace.focus();
    await expect(popover).toBeVisible();
    await page.keyboard.press("f");
    await expect(actionHintDialog(page)).toBeVisible();
  },
);

test("hands follow-up M to the native model popover and P to prompt editing", { tag: "@server-steady" }, async ({
  page,
}) => {
  const [task] = actionHintTasks(1);
  await installActionHintFixture(page, [task]);
  await page.goto(`/tasks/${task.taskId}`);

  const prompt = page.locator(
    '.task-follow-up-form textarea[name="prompt"]',
  );
  await expect(prompt).toBeVisible();
  await enterActionHints(page);
  const dialog = actionHintDialog(page);
  await expect(dialog.locator('[data-action-hint-code="M"]')).toBeVisible();
  await expect(dialog.locator('[data-action-hint-code="P"]')).toHaveAttribute(
    "aria-label",
    "P — Edit follow-up prompt",
  );

  await page.keyboard.press("m");
  const modelPopover = page.locator(
    "caffold-task-detail .task-follow-up-form .task-model-popover",
  );
  await expect(modelPopover).toBeVisible();
  const popoverHint = popoverActionHintDialog(page);
  await expect(popoverHint).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(popoverHint).toBeHidden();
  await expect(modelPopover).toBeHidden();
  await expect(
    page.locator("caffold-task-detail .task-follow-up-form .task-model-button"),
  ).toBeFocused();

  await enterActionHints(page);
  await page.keyboard.press("p");
  await expect(prompt).toBeFocused();
  await page.keyboard.type("follow-up f");
  await expect(prompt).toHaveValue("follow-up f");
  await expect(dialog).toBeHidden();
});

test("switches a session-bound popover to Scroll with S and recaptures hints with F", { tag: "@all-viewports" }, async ({
  page,
}) => {
  await installActionHintFixture(page, []);
  await page.route(AGENT_MODELS_ROUTE, (route) =>
    fulfillAgentModels(route, { json: manyAgentModels(40) })
  );
  await page.goto("/tasks");

  const prompt = page.locator(
    'caffold-task-new textarea[name="prompt"]',
  );
  await expect(prompt).toBeVisible();
  await prompt.focus();
  await page.keyboard.press("Escape");
  await expect(page.locator(".tasks-detail-pane")).toBeFocused();

  await page.keyboard.press("f");
  await page.keyboard.press("m");
  const modelPopover = page.locator(
    "caffold-task-new .task-model-popover",
  );
  const modelList = modelPopover.locator(".task-model-list");
  await expect(modelPopover).toBeVisible();
  await expect.poll(() => modelList.evaluate(
    (list) => list.scrollHeight > list.clientHeight,
  )).toBe(true);
  const popoverHint = popoverActionHintDialog(page);
  await expect(popoverHint).toBeVisible();
  await expect(
    popoverHint.locator('[data-action-hint-code^="S"]'),
  ).toHaveCount(0);
  await expect(
    popoverHint.getByRole("button", { name: / — Model 40$/ }),
  ).toHaveCount(0);

  await page.keyboard.press("s");
  await expect(popoverHint).toBeHidden();
  await expect(modelPopover).toBeVisible();
  await expect(
    modelPopover.locator("caffold-scroll-mode-hud .scroll-mode-status"),
  ).toBeVisible();
  const before = await scrollTop(modelList);
  await page.keyboard.press("d");
  await expect.poll(() => scrollTop(modelList)).toBeGreaterThan(before);
  for (let step = 0; step < 12; step += 1) {
    if (await isScrolledToBottom(modelList)) {
      break;
    }
    await page.keyboard.press("d");
  }
  await expect.poll(() => isScrolledToBottom(modelList)).toBe(true);

  await page.keyboard.press("f");
  await expect(popoverHint).toBeVisible();
  await expect(
    popoverHint.getByRole("button", { name: / — Model 40$/ }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(popoverHint).toBeHidden();
  await expect(modelPopover).toBeHidden();
});

test("keeps same-named models distinct by provider through native selection", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installActionHintFixture(page, []);
  await page.route(AGENT_MODELS_ROUTE, (route) =>
    fulfillAgentModels(route, {
      json: {
        models: [
          {
            provider: "codex",
            model: "shared-model",
            displayName: "Codex Shared",
            isDefault: true,
            defaultEffort: "medium",
            efforts: ["medium"],
            speeds: [],
          },
          {
            provider: "claude",
            model: "shared-model",
            displayName: "Claude Shared",
            isDefault: false,
            defaultEffort: "high",
            efforts: ["high"],
            speeds: [],
          },
        ],
        unavailable: [],
      },
    })
  );
  await page.goto("/tasks");
  await waitForInitialRoute(page);

  const options = page.locator("caffold-task-new caffold-turn-options");
  await options.locator(".task-model-button").click();
  await page.keyboard.press("f");
  const hint = actionHintDialog(page);
  await expect(hint).toBeVisible();
  await expect(
    hint.getByRole("button", { name: / — Codex Shared.*Selected$/ }),
  ).toBeVisible();
  await expect(hint.getByRole("button", { name: / — Claude Shared$/ })).toHaveCount(0);
  const provider = hint.getByRole("button", { name: / — Claude$/ });
  const providerCode = await provider.getAttribute("data-action-hint-code");
  expect(providerCode).toBeTruthy();
  await page.keyboard.type(providerCode.toLowerCase());
  await expect(hint).toBeHidden();
  await expect(options.locator('[data-turn-options-action="browse-provider"][data-provider="claude"]')).toBeFocused();
  expect(await options.evaluate((element) => element.submissionOptions()))
    .toMatchObject({ provider: "codex", model: "shared-model" });

  await page.keyboard.press("f");
  const claude = hint.getByRole("button", { name: / — Claude Shared$/ });
  const claudeCode = await claude.getAttribute("data-action-hint-code");
  expect(claudeCode).toBeTruthy();
  await page.keyboard.type(claudeCode.toLowerCase());

  await expect(options.locator(".task-model-popover")).toBeVisible();
  await expect(options.locator('[data-model="shared-model"]')).toBeFocused();
  await expect(options.locator(".task-model-button")).toContainText(
    "Claude Shared",
  );
  await expect.poll(() => options.evaluate((element) =>
    element.submissionOptions()
  )).toMatchObject({ provider: "claude", model: "shared-model" });
  await page.keyboard.press("Escape");
  await expect(options.locator(".task-model-button")).toBeFocused();
});

test("uses a mouse-open Permission context and preserves its existing confirmation", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installActionHintFixture(page, []);
  await page.goto("/tasks");
  await waitForInitialRoute(page);

  const permissionButton = page.locator(
    "caffold-task-new .task-permission-button",
  );
  const permissionPopover = page.locator(
    "caffold-task-new .task-permission-popover",
  );
  await expect(permissionButton).toBeEnabled();
  await permissionButton.click();
  await expect(permissionPopover).toBeVisible();
  await expect(popoverActionHintDialog(page)).toBeHidden();
  await expect(
    permissionPopover.locator(
      '[data-permission-mode="approveForMe"][aria-pressed="true"]',
    ),
  ).toBeFocused();

  await page.keyboard.press("f");
  const hint = actionHintDialog(page);
  await expect(hint).toBeVisible();
  await expect(
    hint.getByRole("button", { name: / — Approve for me.*Selected$/ }),
  ).toBeVisible();
  let fullAccess = hint.getByRole("button", { name: / — Full access/ });
  // Each badge sits at the middle of its option's end, past the option's text;
  // on the selected option it covers the check.
  for (const [badge, mode] of [
    [hint.getByRole("button", { name: / — Approve for me.*Selected$/ }), "approveForMe"],
    [fullAccess, "fullAccess"],
  ]) {
    const option = permissionPopover.locator(`[data-permission-mode="${mode}"]`);
    await expect.poll(() => badgeAtRowEndMiddle(badge, option))
      .toEqual({ atEnd: true, middle: true });
    const [badgeBox, textBox] = await Promise.all([
      badge.boundingBox(),
      option.locator(":scope > span:not(.sr-only)").boundingBox(),
    ]);
    expect(badgeBox.x).toBeGreaterThanOrEqual(textBox.x + textBox.width);
  }

  let fullAccessCode = await fullAccess.getAttribute("data-action-hint-code");
  expect(fullAccessCode).toBeTruthy();
  page.once("dialog", async (dialog) => {
    expect(dialog.type()).toBe("confirm");
    expect(dialog.message()).toContain("Full access removes sandbox restrictions");
    await dialog.dismiss();
  });
  await page.keyboard.type(fullAccessCode.toLowerCase());
  await expect(hint).toBeHidden();
  await expect(permissionPopover).toBeVisible();
  await expect(
    permissionPopover.locator(
      '[data-permission-mode="approveForMe"][aria-pressed="true"]',
    ),
  ).toBeVisible();
  await expect(
    permissionPopover.locator('[data-permission-mode="fullAccess"]'),
  ).toBeFocused();

  await page.keyboard.press("f");
  await expect(hint).toBeVisible();
  fullAccess = hint.getByRole("button", { name: / — Full access/ });
  fullAccessCode = await fullAccess.getAttribute("data-action-hint-code");
  page.once("dialog", async (dialog) => {
    await dialog.accept();
  });
  await page.keyboard.type(fullAccessCode.toLowerCase());
  await expect(hint).toBeHidden();
  await expect(permissionPopover).toBeHidden();
  await expect(permissionButton).toContainText("Full access");
});

test("selects Reorder through its declared popover and entered-mode contexts", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installActionHintFixture(page, actionHintTasks(2));
  await page.goto("/tasks");
  await expect(page.locator("caffold-active-task-row > button.task-row")).toHaveCount(2);
  // Bootstrap applies the final route before publishing initial activation.
  await expect.poll(() => page.evaluate(() => {
    const snapshot = document.querySelector("caffold-app-shell")?.foregroundRecoverySnapshot;
    return snapshot?.lastTrigger === "bootstrap" ? snapshot.generation : 0;
  })).toBeGreaterThan(0);

  await enterActionHints(page);
  let hint = actionHintDialog(page);
  const reorderOpener = hint.getByRole("button", {
    name: / — Task list actions$/,
  });
  const openerCode = await reorderOpener.getAttribute("data-action-hint-code");
  expect(openerCode).toBeTruthy();
  await page.keyboard.type(openerCode.toLowerCase());

  const navigator = page.locator("caffold-task-navigator");
  const popover = navigator.locator(".task-list-actions-popover");
  await expect(popover).toBeVisible();
  hint = popoverActionHintDialog(page);
  await expect(hint).toBeVisible();
  await expect(
    hint.getByRole("button", { name: / — Reorder Sections$/ }),
  ).toBeVisible();
  const tasks = hint.getByRole("button", { name: / — Reorder Tasks$/ });
  await expect(tasks).toBeVisible();
  await expect.poll(() => actionHintBadgePresentation(tasks)).toEqual({
    backgroundMatches: true,
    borderVisible: true,
    colorMatches: true,
    hasBlockPadding: true,
    position: "absolute",
  });
  await captureReviewScreenshot(
    page,
    testInfo,
    "action-hints-reorder-popover",
  );
  await expect.poll(() => badgeAtRowEndMiddle(
    tasks,
    popover.getByRole("button", { name: "Reorder Tasks", exact: true }),
  )).toEqual({ atEnd: true, middle: true });
  const tasksCode = await tasks.getAttribute("data-action-hint-code");
  expect(tasksCode).toBeTruthy();
  await page.keyboard.type(tasksCode.toLowerCase());

  await expect(popover).toBeHidden();
  await expect(navigator).toHaveAttribute("data-reorder-mode", "tasks");
  await page.keyboard.press("f");
  hint = actionHintDialog(page);
  await expect(hint).toBeVisible();
  await expect(hint.getByLabel(/ — Finish reordering Tasks$/)).toBeVisible();
  await expect(
    hint.getByLabel(/Use Up and Down arrow keys to move\.$/),
  ).toHaveCount(2);
  await expect(hint.getByLabel(/ — Open task:/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await navigator.getByRole("button", {
    name: "Finish reordering Tasks",
  }).click();
  await expect(navigator).toHaveAttribute("data-reorder-mode", "none");
});

test("honors the setting, editing ownership, and composition-safe Latin fallback", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installActionHintFixture(page, []);
  await page.goto("/settings/keyboard");

  const setting = page.getByRole("switch", { name: "Keyboard navigation" });
  await expect(setting).toBeChecked();
  await setting.uncheck();
  await page.goto("/tasks");
  // The bootstrap activation starts after health applies the final route.
  // Then wait for the owning textarea's actionability and focus before typing.
  await expect.poll(() => page.evaluate(() => {
    const snapshot = document.querySelector("caffold-app-shell")?.foregroundRecoverySnapshot;
    return snapshot?.lastTrigger === "bootstrap" ? snapshot.generation : 0;
  })).toBeGreaterThan(0);
  const offPrompt = page.locator(
    'caffold-task-new textarea[name="prompt"]',
  );
  await expect(offPrompt).toBeEnabled();
  await offPrompt.focus();
  await page.keyboard.press("Escape");
  await expect(offPrompt).toBeFocused();
  await page.locator(".tasks-detail-pane").focus();
  await page.keyboard.press("f");
  await expect(actionHintDialog(page)).toBeHidden();
  await page.keyboard.press("?");
  await expect(page.locator(
    "caffold-keyboard-shortcut-dialog > dialog:modal",
  )).toBeHidden();

  await page.goto("/settings/keyboard");
  await setting.check();
  await page.goto("/tasks");
  await expect.poll(() => page.evaluate(() => {
    const snapshot = document.querySelector("caffold-app-shell")?.foregroundRecoverySnapshot;
    return snapshot?.lastTrigger === "bootstrap" ? snapshot.generation : 0;
  })).toBeGreaterThan(0);
  const prompt = page.locator(
    'caffold-task-new textarea[name="prompt"]',
  );
  await expect(prompt).toBeEnabled();
  await prompt.focus();
  await expect(prompt).toBeFocused();
  await page.keyboard.press("f");
  await expect(prompt).toHaveValue("f");
  await expect(actionHintDialog(page)).toBeHidden();
  await page.keyboard.press("?");
  await expect(prompt).toHaveValue("f?");
  await expect(page.locator(
    "caffold-keyboard-shortcut-dialog > dialog:modal",
  )).toBeHidden();

  await prompt.evaluate((textarea) => {
    textarea.dispatchEvent(new CompositionEvent("compositionstart", {
      bubbles: true,
      composed: true,
      data: "ㅎ",
    }));
    textarea.dispatchEvent(new KeyboardEvent("keydown", {
      bubbles: true,
      composed: true,
      cancelable: true,
      code: "Escape",
      isComposing: true,
      key: "Escape",
    }));
  });
  await expect(prompt).toBeFocused();
  await prompt.evaluate((textarea) => {
    textarea.dispatchEvent(new CompositionEvent("compositionend", {
      bubbles: true,
      composed: true,
      data: "ㅎ",
    }));
  });

  await page.keyboard.press("Escape");
  const detail = page.locator(".tasks-detail-pane");
  await expect(detail).toBeFocused();
  const ignoredKeys = await detail.evaluate((region) => {
    const dispatch = (init) => {
      const event = new KeyboardEvent("keydown", {
        bubbles: true,
        composed: true,
        cancelable: true,
        code: "KeyF",
        key: "f",
        ...init,
      });
      region.dispatchEvent(event);
      return event.defaultPrevented;
    };
    return {
      ctrl: dispatch({ ctrlKey: true }),
      repeat: dispatch({ repeat: true }),
    };
  });
  expect(ignoredKeys).toEqual({ ctrl: false, repeat: false });
  await expect(actionHintDialog(page)).toBeHidden();

  await detail.evaluate((region) => {
    region.dispatchEvent(new KeyboardEvent("keydown", {
      bubbles: true,
      composed: true,
      cancelable: true,
      code: "KeyF",
      key: "ㄹ",
    }));
  });
  const dialog = actionHintDialog(page);
  await expect(dialog).toBeVisible();

  await dialog.evaluate((element) => {
    element.dispatchEvent(new CompositionEvent("compositionstart", {
      bubbles: true,
      composed: true,
      data: "ㅎ",
    }));
    element.dispatchEvent(new Event("cancel", {
      cancelable: true,
    }));
  });
  await expect(dialog).toBeVisible();
  await dialog.evaluate((element) => {
    element.dispatchEvent(new CompositionEvent("compositionend", {
      bubbles: true,
      composed: true,
      data: "ㅎ",
    }));
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("keeps unaffected row owners through local actionability, scroll, and topology changes", { tag: "@all-viewports" }, async ({
  page,
}) => {
  const tasks = actionHintTasks(48);
  await installActionHintFixture(page, tasks);
  await page.goto("/tasks");
  await expect(page.locator("caffold-active-task-row")).toHaveCount(tasks.length);
  await enterActionHints(page);

  const dialog = actionHintDialog(page);
  await expect(dialog).toBeVisible();
  const firstRow = page.locator('.task-row[data-task-id="action_hint_01"]');
  await firstRow.evaluate((row) => {
    window.__actionHintRow = row;
  });
  const rowIdentity = await page.locator("caffold-active-task-list").evaluate(
    (list) => {
      const task = list.taskFor("action_hint_01");
      list.upsertCanonicalTask({
        ...task,
        title: "Renamed Action Hint Task 01",
        latestTurnStatus: "inProgress",
        threadStatus: { type: "active", activeFlags: [] },
        activeTurn: { id: "turn_action_hint", startedAtMs: Date.now() },
      });
      return Boolean(window.__actionHintRow);
    },
  );
  expect(rowIdentity).toBe(true);
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-action-hint-code="TA"]')).toHaveAttribute(
    "aria-label",
    "TA — Open task: Renamed Action Hint Task 01",
  );
  expect(await firstRow.evaluate((row) => window.__actionHintRow === row)).toBe(true);

  const offscreenRow = page.locator(
    'button.task-row[data-task-id="action_hint_48"]',
  );
  await expect(offscreenRow).not.toBeInViewport();
  await offscreenRow.evaluate((button) => {
    button.disabled = true;
  });
  await expect(dialog).toBeVisible();
  await offscreenRow.evaluate((button) => {
    button.disabled = false;
  });

  const scroll = page.locator(".task-list-scroll");
  const routeBeforeCancel = page.url();
  const before = await scroll.evaluate((element) => element.scrollTop);
  await page.mouse.move(5, 5);
  await page.mouse.wheel(0, 240);
  await expect(dialog).toBeVisible();
  expect(await scroll.evaluate((element) => element.scrollTop)).toBe(before);

  await scroll.evaluate((element) => {
    element.scrollTop += 24;
  });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-action-hint-code="TA"]')).toBeVisible();
  const firstRowHandle = await firstRow.elementHandle();
  await expect.poll(() => dialog.locator('[data-action-hint-code="TA"]').evaluate((badge, control) =>
    Math.abs(
      control.getBoundingClientRect().top - badge.getBoundingClientRect().top,
    ), firstRowHandle)).toBeLessThanOrEqual(1);
  await expect(page).toHaveURL(routeBeforeCancel);
  await page.keyboard.press("Escape");

  await enterActionHints(page);
  await expect(dialog).toBeVisible();
  const removedBadge = dialog.getByLabel(
    / — Open task: Action Hint Task 02$/,
  );
  const removedCode = await removedBadge.getAttribute("data-action-hint-code");
  expect(removedCode).toBeTruthy();
  await page.locator("caffold-active-task-list").evaluate((list) => {
    list.removeTask("action_hint_02");
  });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(
    `[data-action-hint-code="${removedCode}"]`,
  )).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: / — Task list actions$/ }),
  ).toBeVisible();
  await expect(page).toHaveURL(routeBeforeCancel);
  await page.keyboard.press("Escape");
});

test("retires only a changed Conversation owner while preserving codes and the reading anchor", { tag: "@all-viewports" }, async ({
  page,
}) => {
  const [task] = actionHintTasks(1);
  await installActionHintFixture(page, [task]);
  await page.goto(`/tasks/${task.taskId}`);
  const conversation = page.locator("caffold-conversation");
  await expect(conversation).toBeVisible();

  await conversation.evaluate((element, { imageUrl, taskId }) => {
    const now = 1_780_000_100_000;
    const events = Array.from({ length: 17 }, (_, index) => ({
      id: `conversation_hint_filler_${index + 1}`,
      taskId,
      type: "user_message",
      summary: "User prompt",
      payload: {
        text: `Conversation anchor line ${index + 1}.`,
      },
      position: { anchorMs: now + index, index: 0 },
    }));
    events[8] = {
      ...events[8],
      id: "conversation_hint_reading_anchor",
      payload: { text: "Retain this exact reading position." },
    };
    events[9] = {
      ...events[9],
      id: "conversation_hint_owner_a",
      payload: {
        text: "Owner A before update.",
        content: [{
          type: "image",
          url: imageUrl,
          name: "owner-a.png",
        }],
      },
    };
    events[10] = {
      ...events[10],
      id: "conversation_hint_owner_b",
      payload: {
        text: "Owner B remains retained.",
        content: [{
          type: "image",
          url: imageUrl,
          name: "owner-b.png",
        }],
      },
    };
    element.setSnapshot({
      ...element.snapshot,
      events,
    });
  }, {
    imageUrl:
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X3PxWQAAAABJRU5ErkJggg==",
    taskId: task.taskId,
  });

  const scroller = conversation.locator(".task-conversation-scroll");
  await expect.poll(() => scroller.evaluate(
    (element) => element.scrollHeight > element.clientHeight + 1,
  )).toBe(true);
  const firstPreview = conversation.getByRole("button", {
    name: "Preview owner-a.png",
  });
  const survivorPreview = conversation.getByRole("button", {
    name: "Preview owner-b.png",
  });
  await expect(firstPreview).toBeVisible();
  await expect(survivorPreview).toBeVisible();
  for (const preview of [firstPreview, survivorPreview]) {
    await preview.evaluate((button) => {
      button.style.minHeight = "24px";
      button.style.maxHeight = "24px";
    });
  }

  const anchor = await scroller.evaluate((element) => {
    const event = element.querySelector(
      '.task-event[data-event-id="conversation_hint_reading_anchor"]',
    );
    const bounds = element.getBoundingClientRect();
    element.scrollTop += event.getBoundingClientRect().top - bounds.top - 8;
    element.dispatchEvent(new Event("scroll"));
    return {
      eventId: event.dataset.eventId,
      offset: event.getBoundingClientRect().top -
        element.getBoundingClientRect().top,
    };
  });
  await page.evaluate(() => new Promise((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(resolve))
  ));
  await expect(firstPreview).toBeInViewport();
  await expect(survivorPreview).toBeInViewport();

  const dialog = await enterActionHints(page);
  const firstBadge = dialog.getByLabel(/ — Preview owner-a\.png$/);
  const survivorBadge = dialog.getByLabel(/ — Preview owner-b\.png$/);
  const outsideBadge = dialog.getByLabel(/ — Open Review$/);
  await expect(firstBadge).toBeVisible();
  await expect(survivorBadge).toBeVisible();
  await expect(outsideBadge).toBeVisible();
  const firstCode = await firstBadge.getAttribute("data-action-hint-code");
  const survivorCode = await survivorBadge.getAttribute(
    "data-action-hint-code",
  );
  const outsideCode = await outsideBadge.getAttribute("data-action-hint-code");
  expect(firstCode).toBeTruthy();
  expect(survivorCode).toBeTruthy();
  expect(outsideCode).toBeTruthy();
  const initialSurvivorTop = await survivorBadge.evaluate(
    (element) => element.getBoundingClientRect().top,
  );
  await survivorBadge.evaluate((element) => {
    window.__conversationHintSurvivorBadge = element;
  });
  await outsideBadge.evaluate((element) => {
    window.__conversationHintOutsideBadge = element;
  });
  // The entry sits in the conversation's root, the button in the attachments'.
  const survivorOwner = conversation
    .locator(".task-event[data-conversation-entry-key]")
    .filter({ has: page.getByRole("button", { name: "Preview owner-b.png" }) });
  await survivorPreview.evaluate((element, owner) => {
    window.__conversationHintSurvivorControl = element;
    window.__conversationHintSurvivorOwner = owner;
  }, await survivorOwner.elementHandle());

  await conversation.evaluate((element, imageUrl) => {
    const ownerB = element.snapshot.events.find(
      (event) => event.id === "conversation_hint_owner_b",
    );
    const events = [...element.snapshot.events, {
      id: "conversation_hint_owner_c",
      taskId: element.snapshot.taskId,
      type: "user_message",
      summary: "User prompt",
      payload: {
        text: "Owner C is new during the frozen Hint session.",
        content: [{
          type: "image",
          url: imageUrl,
          name: "owner-c-new.png",
        }],
      },
      position: {
        anchorMs: ownerB.position.anchorMs + 0.5,
        index: 0,
      },
    }];
    element.setSnapshot({
      ...element.snapshot,
      updateKind: "live",
      events,
    });
  }, "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X3PxWQAAAABJRU5ErkJggg==");

  const newPreview = conversation.getByRole("button", {
    name: "Preview owner-c-new.png",
  });
  await expect(newPreview).toBeVisible();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel(
    / — Preview owner-c-new\.png$/,
  )).toHaveCount(0);
  await expect(dialog.locator(
    `[data-action-hint-code="${firstCode}"]`,
  )).toBeVisible();
  await expect(dialog.locator(
    `[data-action-hint-code="${survivorCode}"]`,
  )).toBeVisible();
  await expect(dialog.locator(
    `[data-action-hint-code="${outsideCode}"]`,
  )).toBeVisible();
  expect(await dialog.locator(
    `[data-action-hint-code="${survivorCode}"]`,
  ).evaluate((badge) => badge === window.__conversationHintSurvivorBadge)).toBe(true);
  expect(await dialog.locator(
    `[data-action-hint-code="${outsideCode}"]`,
  ).evaluate((badge) => badge === window.__conversationHintOutsideBadge)).toBe(true);

  await conversation.evaluate(async (element) => {
    // A new picture replaces Owner A's preview button; new words alone would
    // leave the same button in place.
    const events = element.snapshot.events.map((event) =>
      event.id === "conversation_hint_owner_a"
        ? {
            ...event,
            payload: {
              ...event.payload,
              text: [
                "Owner A after update.",
                "The surviving owner below must move without a new code.",
              ].join("\n"),
              content: [{
                ...event.payload.content[0],
                url: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
              }],
            },
          }
        : event
    );
    element.setSnapshot({
      ...element.snapshot,
      updateKind: "live",
      events,
    });
    await element.updateComplete;
    const message = element.conversationList().querySelector(
      '[data-event-id="conversation_hint_owner_a"] caffold-user-message',
    );
    await message.updateComplete;
    await message.shadowRoot.querySelector("caffold-message-attachments").updateComplete;
    // The button sits in the attachments' root, inside the message's.
    const find = (root, selector) =>
      root.querySelector(selector) ??
      [...root.querySelectorAll("*")]
        .filter((child) => child.shadowRoot)
        .map((child) => find(child.shadowRoot, selector))
        .find(Boolean) ??
      null;
    const changedPreview = find(
      element.shadowRoot,
      'button[aria-label="Preview owner-a.png"]',
    );
    changedPreview.style.minHeight = "40px";
    changedPreview.style.maxHeight = "40px";
  });

  await expect(newPreview).toBeVisible();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(
    `[data-action-hint-code="${firstCode}"]`,
  )).toHaveCount(0);
  await expect(dialog.getByLabel(/ — Preview owner-c-new\.png$/)).toHaveCount(0);
  await expect(dialog.locator(
    `[data-action-hint-code="${survivorCode}"]`,
  )).toHaveAttribute("aria-label", `${survivorCode} — Preview owner-b.png`);
  await expect(dialog.locator(
    `[data-action-hint-code="${outsideCode}"]`,
  )).toBeVisible();
  expect(await dialog.locator(
    `[data-action-hint-code="${survivorCode}"]`,
  ).evaluate((badge) => badge === window.__conversationHintSurvivorBadge)).toBe(true);
  expect(await dialog.locator(
    `[data-action-hint-code="${outsideCode}"]`,
  ).evaluate((badge) => badge === window.__conversationHintOutsideBadge)).toBe(true);
  expect(await survivorPreview.evaluate((element, owner) =>
    element === window.__conversationHintSurvivorControl &&
    owner === window.__conversationHintSurvivorOwner
  , await survivorOwner.elementHandle())).toBe(true);
  await expect.poll(async () => dialog.locator(
    `[data-action-hint-code="${survivorCode}"]`,
  ).evaluate((badge, control) => {
    if (!control) {
      return Infinity;
    }
    return Math.abs(
      control.getBoundingClientRect().top - badge.getBoundingClientRect().top,
    );
  }, await survivorPreview.elementHandle())).toBeLessThanOrEqual(1);
  const currentSurvivorTop = await dialog.locator(
    `[data-action-hint-code="${survivorCode}"]`,
  ).evaluate((element) => element.getBoundingClientRect().top);
  expect(Math.abs(currentSurvivorTop - initialSurvivorTop)).toBeGreaterThan(8);
  await expect.poll(() => scroller.evaluate((element, expected) => {
    const event = element.querySelector(
      `.task-event[data-event-id="${expected.eventId}"]`,
    );
    return event
      ? Math.abs(
          event.getBoundingClientRect().top -
            element.getBoundingClientRect().top -
            expected.offset,
        )
      : Infinity;
  }, anchor)).toBeLessThan(1);

  await page.keyboard.type(survivorCode.toLowerCase());
  await expect(dialog).toBeHidden();
  const previewDialog = page.locator(
    "caffold-image-preview-dialog > caffold-content-dialog > dialog:modal",
  );
  await expect(previewDialog).toBeVisible();
  await expect(previewDialog.locator("header p"))
    .toHaveText("owner-b.png");
  await previewDialog.getByRole("button", {
    name: "Close image preview",
  }).click();
  await expect(previewDialog).toBeHidden();

  await newPreview.scrollIntoViewIfNeeded();
  await enterActionHints(page);
  await expect(dialog.getByLabel(/ — Preview owner-c-new\.png$/)).toBeVisible();
  await page.keyboard.press("Escape");
});

test("reconciles local owners and cancels on interaction, viewport, and route changes", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installActionHintFixture(page, actionHintTasks(8));
  await page.goto("/tasks");
  await expect(page.locator("caffold-active-task-row")).toHaveCount(8);
  const dialog = actionHintDialog(page);
  const workspace = page.locator("caffold-app-shell");
  const switcher = page.locator("caffold-task-navigator .switcher-button");
  const switcherBadge = dialog.getByRole("button", { name: / — Switch conversation$/ });

  await enterActionHints(page);
  await switcherBadge.evaluate((element) => {
    window.__actionHintRetainedSwitcherBadge = element;
  });
  await switcher.evaluate((button) => {
    button.style.width = `${button.getBoundingClientRect().width + 20}px`;
  });
  await expect(dialog).toBeVisible();
  expect(await switcherBadge.evaluate((element) =>
    element === window.__actionHintRetainedSwitcherBadge
  )).toBe(true);
  await switcher.evaluate((button) => button.style.removeProperty("width"));
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");

  await enterActionHints(page);
  await expect(switcherBadge).toBeVisible();
  await switcher.evaluate((button) => {
    button.disabled = true;
  });
  await expect(dialog).toBeVisible();
  await expect(switcherBadge).toHaveCount(0);
  await switcher.evaluate((button) => {
    button.disabled = false;
  });
  await expect(switcherBadge).toHaveCount(0);
  await page.keyboard.press("Escape");

  await enterActionHints(page);
  await page.locator("caffold-task-navigator").evaluate((navigator) => {
    navigator.setReorderMode("tasks");
  });
  await expect(dialog).toBeVisible();
  await page.locator("caffold-task-navigator").evaluate((navigator) => {
    navigator.setReorderMode("none");
  });
  await page.keyboard.press("Escape");

  await enterActionHints(page);
  const permissionPopover = page.locator(
    "caffold-task-new .task-permission-popover",
  );
  await permissionPopover.evaluate((popover) => popover.showPopover());
  await expect(dialog).toBeHidden();
  await expect(workspace).toHaveAttribute(
    "data-action-hint-last-exit",
    "interaction-owner",
  );
  await expect(permissionPopover).toBeVisible();
  await permissionPopover.evaluate((popover) => popover.hidePopover());

  await enterActionHints(page);
  await page.evaluate(() => window.dispatchEvent(new Event("resize")));
  await expect(dialog).toBeVisible();
  const viewport = page.viewportSize();
  await page.setViewportSize({
    width: viewport.width - 20,
    height: viewport.height,
  });
  await expect(dialog).toBeHidden();
  await expect(workspace).toHaveAttribute(
    "data-action-hint-last-exit",
    /^(?:viewport|snapshot-invalidated)$/,
  );

  await enterActionHints(page);
  await workspace.evaluate((element) => {
    element.dispatchEvent(
      new CustomEvent("caffold:request-tasks-route", {
        bubbles: true,
        detail: { route: { kind: "tasks", new: true } },
      }),
    );
  });
  await expect(page).toHaveURL("/tasks/new");
  await expect(dialog).toBeHidden();
  await expect(workspace).toHaveAttribute(
    "data-action-hint-last-exit",
    "route",
  );

  await enterActionHints(page);
  const disconnected = await workspace.evaluate((element) => {
    const controller = element.actionHints;
    window.__actionHintDetachedShell = element;
    element.remove();
    return {
      connected: controller.connected,
      hasSession: Boolean(controller.session),
    };
  });
  expect(disconnected).toEqual({ connected: false, hasSession: false });
  await expect(dialog).toBeHidden();

  await page.evaluate(() => {
    document.body.append(window.__actionHintDetachedShell);
  });
  await expect.poll(() => workspace.evaluate(
    (element) => element.actionHints.connected,
  )).toBe(true);
  await page.locator(".task-workspace-surface").focus();
  await page.keyboard.press("f");
  await expect(dialog).toBeVisible();
  await expect(page.locator("caffold-action-hint-dialog > dialog:modal"))
    .toHaveCount(1);
  await page.keyboard.press("Escape");
});

test("keeps badges aligned and legible at appearance and zoom extremes", { tag: "@all-viewports" }, async ({
  context,
  page,
}, testInfo) => {
  await installActionHintFixture(page, actionHintTasks(8));
  await page.goto("/tasks");
  await expect(
    page.getByRole("button", { name: "Task list actions" }),
  ).toBeVisible();
  await expect(page.locator("caffold-active-task-row")).toHaveCount(8);
  // The expected target map reads the New Task pickers, which settle only once
  // the model list has landed.
  await expect
    .poll(async () => {
      const taskNew = page.locator("caffold-task-new:not([hidden])");
      return !(await taskNew.count()) ||
        (await taskNew.locator("caffold-turn-options .task-model-name").count()) > 0;
    })
    .toBe(true);
  const devtools = await context.newCDPSession(page);
  // A mobile browser holds the page at the viewport's fixed scale.
  const pageZooms = !testInfo.project.use.isMobile;

  const settingsModule = await importPageModule(page, "/assets/settings.js");
  for (const scenario of [
    { interfaceScalePercent: 90, pageScaleFactor: 1, themeMode: "light" },
    { interfaceScalePercent: 120, pageScaleFactor: pageZooms ? 1.25 : 1, themeMode: "dark" },
  ]) {
    await settingsModule.evaluate((settings, { interfaceScalePercent, themeMode }) => {
      settings.setAppearanceRangeSetting("interfaceScalePercent", interfaceScalePercent);
      settings.setThemeMode(themeMode);
    }, scenario);
    await devtools.send("Emulation.setPageScaleFactor", {
      pageScaleFactor: scenario.pageScaleFactor,
    });
    await expect.poll(() => page.evaluate(() => window.visualViewport?.scale ?? 1))
      .toBeCloseTo(scenario.pageScaleFactor, 2);
    await page.evaluate(() => new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve))
    ));

    await enterActionHints(page);
    const visual = await captureActionHintVisualState(page);
    expect(visual.scale).toBeCloseTo(scenario.pageScaleFactor, 2);
    expect(visual.alignmentErrors).toEqual([]);
    expect(visual.viewportEscapes).toEqual([]);
    expect(
      Math.abs(
        visual.badgeGeometry.singleWidth -
          visual.badgeGeometry.singleHeight,
      ),
    ).toBeLessThanOrEqual(1);
    expect(
      Math.abs(
        visual.badgeGeometry.singleWidth -
          visual.badgeGeometry.visualSize,
      ),
    ).toBeLessThanOrEqual(1);
    expect(visual.badgeGeometry.multipleWidth).toBeGreaterThan(
      visual.badgeGeometry.singleWidth,
    );
    expect(visual.badgeGeometry.multipleHeight).toBeCloseTo(
      visual.badgeGeometry.singleHeight,
      1,
    );
    expect(visual.badgeGeometry.hitWidth).toBeGreaterThanOrEqual(
      Math.max(
        visual.badgeGeometry.singleWidth,
        visual.badgeGeometry.targetFloor,
      ) - 1,
    );
    expect(visual.badgeGeometry.hitHeight).toBeGreaterThanOrEqual(
      Math.max(
        visual.badgeGeometry.singleHeight,
        visual.badgeGeometry.targetFloor,
      ) - 1,
    );
    expect(visual.contrastRatio).toBeGreaterThanOrEqual(4.5);
    // Focus turns the badge's own face over rather than ringing it.
    expect(visual.focusTurnsFace).toBe(true);
    expect(visual.outlineStyle).toBe("none");
    if (scenario.interfaceScalePercent === 120) {
      await captureReviewScreenshot(
        page,
        testInfo,
        "action-hints-appearance-max-zoom",
      );
    }
    await page.keyboard.press("Escape");
  }
});

function actionHintDialog(page) {
  return page.locator("caffold-action-hint-dialog > dialog:modal");
}

function popoverActionHintDialog(page) {
  return page.locator(
    ":popover-open caffold-action-hint-dialog > dialog:modal",
  );
}

function manyAgentModels(count) {
  return {
    models: Array.from({ length: count }, (_, index) => ({
      provider: "codex",
      model: `model-${index + 1}`,
      displayName: `Model ${index + 1}`,
      description: "",
      isDefault: index === 0,
      defaultEffort: "low",
      efforts: ["low"],
      speeds: [],
    })),
    unavailable: [],
  };
}

// The badge covers the option's check, centered on the row, and stops before
// its name, so it reads as that name's key.
async function expectBadgeBeforeName(badge, option) {
  await expect.poll(async () => {
    const [badgeBox, optionBox, nameBox] = await Promise.all([
      badge.boundingBox(),
      option.boundingBox(),
      option.locator("strong").boundingBox(),
    ]);
    if (!badgeBox || !optionBox || !nameBox) {
      return null;
    }
    return {
      atStart: Math.abs(badgeBox.x - optionBox.x) <= 0.5,
      middle: Math.abs(badgeBox.y + badgeBox.height / 2 - (optionBox.y + optionBox.height / 2)) <= 0.5,
      clearOfName: badgeBox.x + badgeBox.width <= nameBox.x + 0.5,
    };
  }).toEqual({ atStart: true, middle: true, clearOfName: true });
}

async function enterActionHints(page) {
  await page.locator(".task-workspace-surface").focus();
  await page.keyboard.press("f");
  const dialog = actionHintDialog(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

function actionHintTasks(count) {
  const now = 1_780_000_000_000;
  return Array.from({ length: count }, (_, index) => {
    const number = `${index + 1}`.padStart(2, "0");
    return {
      id: `action_hint_${number}`,
      taskId: `action_hint_${number}`,
      ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
      title: `Action Hint Task ${number}`,
      preview: `Action Hint Task ${number} preview`,
      cwd: "frontend/tests/e2e/fixtures/action-hints",
      cwdPath: "frontend/tests/e2e/fixtures/action-hints",
      relativeCwd: "",
      worktree: null,
      createdMs: now - index,
      updatedMs: now - index,
      recencyMs: now - index,
      lastCompletedMs: now - index,
      lastEventSummary: `Action Hint Task ${number} complete`,
    };
  });
}

async function installActionHintFixture(
  page,
  tasks,
  { bootstrapDetail = true } = {},
) {
  await page.exposeFunction(
    "__actionHintTaskDetailBootstrap",
    (taskId) => {
      const task = tasks.find((candidate) => candidate.taskId === taskId);
      return bootstrapDetail && task ? actionHintTaskDetail(task) : null;
    },
  );
  await installEventSourceMock(page, {
    autoOpen: true,
    bootstrapFunctionKey: "__actionHintTaskDetailBootstrap",
  });

  await mockAgentModels(page);
  await page.route(/\/api\/agent\/permissions(?:\?|$)/, (route) =>
    route.fulfill({ json: TASK_PERMISSION_FIXTURE })
  );
  await page.route(/\/api\/current-plan(?:\?|$)/, (route) => {
    const path = new URL(route.request().url()).searchParams.get("path") ?? "";
    return route.fulfill({
      json: {
        status: "absent",
        watchPath: path,
        plan: null,
        problems: [],
      },
    });
  });
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection(tasks)),
    })
  );
  await page.route(
    /\/api\/tasks\/(?!archived(?:[/?]|$))([^/?]+)(?:\?|$)/,
    (route) => {
      const taskId = new URL(route.request().url()).pathname.split("/").at(-1);
      const task = tasks.find((candidate) => candidate.taskId === taskId);
      return route.fulfill({
        status: task ? 200 : 404,
        contentType: "application/json",
        body: JSON.stringify(
          task ? actionHintTaskDetail(task) : { error: "Task not found" },
        ),
      });
    },
  );
}

function actionHintTaskDetail(task) {
  return {
    taskId: task.taskId,
    syncState: "ready",
    revision: 1,
    eventRevision: 1,
    task,
    events: [],
    fileLinks: [],
    eventsPage: { nextCursor: null },
    pendingApprovals: [],
    eventsRange: { from: null, to: null },
    historyLoading: false,
    permissionMode: "approveForMe",
  };
}

async function visibleTaskTitles(page) {
  return page.locator("caffold-task-navigator").evaluate((navigator) => {
    // Every match below `root`, through the open shadow roots under it, in tree
    // order.
    const deepAll = (root, selector) => [...root.querySelectorAll("*")].flatMap((element) => [
      ...(element.matches(selector) ? [element] : []),
      ...(element.shadowRoot ? deepAll(element.shadowRoot, selector) : []),
    ]);

    const scroll = navigator.shadowRoot.querySelector(".task-list-scroll");
    const navigatorRect = navigator.getBoundingClientRect();
    const scrollRect = scroll.getBoundingClientRect();
    const panel = deepAll(document, "caffold-task-workspace-navigation")[0].getBoundingClientRect();
    const viewport = {
      left: window.visualViewport?.offsetLeft ?? 0,
      top: window.visualViewport?.offsetTop ?? 0,
      right:
        (window.visualViewport?.offsetLeft ?? 0) +
        (window.visualViewport?.width ?? document.documentElement.clientWidth),
      bottom:
        (window.visualViewport?.offsetTop ?? 0) +
        (window.visualViewport?.height ?? document.documentElement.clientHeight),
    };

    return deepAll(navigator.shadowRoot, "button.task-row:not(:disabled)").filter((row) =>
      row.getRootNode().host.localName === "caffold-active-task-row"
    ).filter((row) => {
      const rect = row.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      const left = Math.max(rect.left, navigatorRect.left, scrollRect.left, viewport.left);
      const top = Math.max(rect.top, navigatorRect.top, scrollRect.top, viewport.top);
      const right = Math.min(rect.right, navigatorRect.right, scrollRect.right, viewport.right);
      const bottom = Math.min(rect.bottom, navigatorRect.bottom, scrollRect.bottom, viewport.bottom);
      const covered = Math.min(right, panel.right) > Math.max(left, panel.left) &&
        Math.min(bottom, panel.bottom) > Math.max(top, panel.top);
      return right > left && bottom > top && !covered &&
        centerX >= left && centerX <= right &&
        centerY >= top && centerY <= bottom;
    }).map((row) => row.querySelector(".task-row-title").textContent);
  });
}

async function captureActionHintVisualState(page) {
  const badges = actionHintDialog(page).locator("button[data-action-hint-code]");
  return badges.evaluateAll((badges) => {
    const viewport = {
      left: window.visualViewport?.offsetLeft ?? 0,
      top: window.visualViewport?.offsetTop ?? 0,
      right:
        (window.visualViewport?.offsetLeft ?? 0) +
        (window.visualViewport?.width ?? document.documentElement.clientWidth),
      bottom:
        (window.visualViewport?.offsetTop ?? 0) +
        (window.visualViewport?.height ?? document.documentElement.clientHeight),
    };

    const intersection = (rects) => ({
      left: Math.max(...rects.map((rect) => rect.left)),
      top: Math.max(...rects.map((rect) => rect.top)),
      right: Math.min(...rects.map((rect) => rect.right)),
      bottom: Math.min(...rects.map((rect) => rect.bottom)),
    });

    // Every match below `root`, through the open shadow roots under it, in tree
    // order.
    const deepAll = (root, selector) => [...root.querySelectorAll("*")].flatMap((element) => [
      ...(element.matches(selector) ? [element] : []),
      ...(element.shadowRoot ? deepAll(element.shadowRoot, selector) : []),
    ]);

    const first = (selector) => deepAll(document, selector)[0] ?? null;
    const panel = first("caffold-task-workspace-navigation").getBoundingClientRect();

    const target = (element, clips, content = true) => {
      if (!element) {
        return null;
      }
      const anchor = element.getBoundingClientRect();
      const visible = intersection([
        anchor,
        ...clips.map((clip) => clip.getBoundingClientRect()),
        viewport,
      ]);
      const centerX = anchor.left + anchor.width / 2;
      const centerY = anchor.top + anchor.height / 2;
      const covered = content &&
        Math.min(visible.right, panel.right) > Math.max(visible.left, panel.left) &&
        Math.min(visible.bottom, panel.bottom) > Math.max(visible.top, panel.top);
      return !covered && visible.right > visible.left &&
          visible.bottom > visible.top &&
          centerX >= visible.left && centerX <= visible.right &&
          centerY >= visible.top && centerY <= visible.bottom
        ? visible
        : null;
    };

    const navigator = first("caffold-task-navigator");
    const taskScroll = navigator.shadowRoot.querySelector(".task-list-scroll");
    const taskTargets = deepAll(navigator.shadowRoot, "button.task-row:not(:disabled)")
      .filter((row) => row.getRootNode().host.localName === "caffold-active-task-row")
      .map((row) => target(row, [navigator, taskScroll])).filter(Boolean);

    const taskNew = first("caffold-task-new:not([hidden])");
    const createScroll = taskNew?.shadowRoot.querySelector(".task-new-workspace");
    const inTaskNew = (selector) => (taskNew ? deepAll(taskNew.shadowRoot, selector) : []);
    const fixedTargets = new Map([
      ["M", target(inTaskNew(".task-model-button")[0], [taskNew, createScroll])],
      ["P", target(inTaskNew("textarea[name='prompt']")[0], [taskNew, createScroll])],
    ]);

    const automaticTargets = new Map();
    for (const selector of [".switcher-button", ".task-list-actions"]) {
      const [control] = deepAll(navigator.shadowRoot, selector);
      automaticTargets.set(
        control.getAttribute("aria-label"),
        target(control, [navigator]),
      );
    }
    const permission = inTaskNew(".task-permission-button")[0];
    if (permission) {
      automaticTargets.set(
        permission.getAttribute("aria-label"),
        target(permission, [taskNew, createScroll]),
      );
    }
    for (const control of inTaskNew(
      'button[data-composer-action="attach"], .task-directory-field-toggle, .task-directory-field-edit, button[data-composer-action="voice"]',
    )) {
      if (control.disabled) {
        continue;
      }
      const label = control.getAttribute("aria-label") ||
        control.textContent?.trim() || "";
      automaticTargets.set(
        label,
        target(control, [taskNew, createScroll]),
      );
    }

    for (const header of deepAll(navigator.shadowRoot, ".task-repository-header")) {
      const name = header.querySelector(".task-repository-label")?.textContent.trim() ?? "";
      const fold = header.querySelector(
        '.task-repository-select[data-active-task-section-action="toggle-section"]',
      );
      if (fold) {
        const verb = fold.getAttribute("aria-expanded") === "true" ? "Collapse" : "Expand";
        automaticTargets.set(`${verb} ${name}`, target(fold, [navigator, taskScroll]));
      }
      const open = header.querySelector(
        '.section-open[data-active-task-section-action="open-section"]',
      );
      if (open) {
        automaticTargets.set(`New Task in ${name}`, target(open, [navigator, taskScroll]));
      }
    }

    const workspaceNavigation = first("caffold-task-workspace-navigation");
    const workspaceModeNames = {
      tasks: "Tasks",
      bots: "Bots",
      notes: "Notes",
      settings: "Settings",
    };
    for (const control of workspaceNavigation?.shadowRoot.querySelectorAll(
      "button[data-workspace-mode]",
    ) ?? []) {
      const mode = control.dataset.workspaceMode;
      const label = control.getAttribute("aria-label") ||
        `Open ${workspaceModeNames[mode]}`;
      automaticTargets.set(label, target(control, [
        first("caffold-task-workspace"),
        first(".task-workspace-master-detail"),
      ], false));
    }
    const workspace = first("caffold-task-workspace");
    const masterDetail = workspace?.shadowRoot.querySelector(
      ".task-workspace-surface > .task-workspace-master-detail",
    );
    const workspaceSeparator = workspace?.shadowRoot.querySelector(
      ".task-workspace-surface > .task-workspace-master-detail > caffold-pane-resizer",
    );
    const workspaceHandle = workspaceSeparator?.shadowRoot.querySelector(
      ".pane-resizer-handle",
    );
    if (workspaceSeparator && workspaceHandle && masterDetail) {
      automaticTargets.set(
        workspaceSeparator.getAttribute("aria-label"),
        target(workspaceHandle, [workspaceSeparator, workspace, masterDetail], false),
      );
    }

    let taskIndex = 0;
    const alignmentErrors = [];
    const viewportEscapes = [];
    for (const badge of badges) {
      const code = badge.dataset.actionHintCode;
      const label = badge.getAttribute("aria-label")
        ?.replace(new RegExp(`^${code} — `), "") ?? "";
      const visible = code.startsWith("T")
        ? taskTargets[taskIndex++]
        : fixedTargets.get(code) ?? automaticTargets.get(label);
      const bounds = badge.getBoundingClientRect();
      if (!visible) {
        alignmentErrors.push(`${code}:missing-target`);
        continue;
      }
      const expectedLeft = Math.min(
        Math.max(visible.left, viewport.left + 4),
        Math.max(viewport.left + 4, viewport.right - bounds.width - 4),
      );
      const expectedTop = Math.min(
        Math.max(visible.top, viewport.top + 4),
        Math.max(viewport.top + 4, viewport.bottom - bounds.height - 4),
      );
      if (
        Math.abs(bounds.left - expectedLeft) > 1 ||
        Math.abs(bounds.top - expectedTop) > 1
      ) {
        alignmentErrors.push(code);
      }
      if (
        bounds.left < viewport.left - 1 ||
        bounds.top < viewport.top - 1 ||
        bounds.right > viewport.right + 1 ||
        bounds.bottom > viewport.bottom + 1
      ) {
        viewportEscapes.push(code);
      }
    }

    const sample = badges[0];
    const single = badges.find(
      ({ dataset }) => dataset.actionHintCode.length === 1,
    );
    const multiple = badges.find(
      ({ dataset }) => dataset.actionHintCode.length > 1,
    );
    const singleBounds = single.getBoundingClientRect();
    const multipleBounds = multiple.getBoundingClientRect();
    const singleStyle = getComputedStyle(single);
    const hitStyle = getComputedStyle(single, "::before");
    const inset = (value) => Number.parseFloat(value) || 0;
    const rootStyle = getComputedStyle(document.documentElement);
    const restingBackground = getComputedStyle(sample).backgroundColor;
    sample.focus();
    const style = getComputedStyle(sample);
    return {
      alignmentErrors,
      badgeGeometry: {
        hitHeight:
          singleBounds.height - inset(hitStyle.top) - inset(hitStyle.bottom),
        hitWidth:
          singleBounds.width - inset(hitStyle.left) - inset(hitStyle.right),
        multipleHeight: multipleBounds.height,
        multipleWidth: multipleBounds.width,
        singleHeight: singleBounds.height,
        singleWidth: singleBounds.width,
        targetFloor: Number.parseFloat(
          rootStyle.getPropertyValue("--interface-target-floor"),
        ) || 0,
        visualSize: Number.parseFloat(singleStyle.minWidth),
      },
      contrastRatio: colorContrast(style.color, style.backgroundColor),
      focusTurnsFace: style.backgroundColor !== restingBackground,
      outlineStyle: style.outlineStyle,
      scale: window.visualViewport?.scale ?? 1,
      viewportEscapes,
    };

    function colorContrast(foreground, background) {
      const luminance = (value) => {
        const channels = value.match(/[\d.]+/g).slice(0, 3).map(Number);
        const linear = channels.map((channel) => {
          const normalized = channel / 255;
          return normalized <= 0.04045
            ? normalized / 12.92
            : ((normalized + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
      };
      const foregroundLuminance = luminance(foreground);
      const backgroundLuminance = luminance(background);
      return (
        (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
        (Math.min(foregroundLuminance, backgroundLuminance) + 0.05)
      );
    }
  });
}
