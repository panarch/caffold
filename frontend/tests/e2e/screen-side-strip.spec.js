import { expect, test } from "@playwright/test";

import { installBrowserDefaults } from "./support/browser-defaults.js";
import { waitForInitialRoute } from "./support/initial-route.js";
import { showSideStrip } from "./support/side-strip.js";
import { mockAgentModels } from "./support/task-fixtures.js";
import { openCompletedTaskForReview } from "./support/task-review-test.js";

// What is placed against the screen rather than in the workspace, each opened
// from a Task. Most are a sheet or a full-width window on the folded screen
// and a window or a menu beside their button on the opened one.
const WINDOWS = {
  "the Task list's menu": async (page) => {
    await page.goto("/");
    await page.locator(".task-list-actions").click();
    return page.locator(".task-list-actions-popover");
  },
  "Task details": async (page) => {
    await page.getByRole("button", { name: /Task details/ }).click();
    return page.locator(".task-detail-popover");
  },
  "the model picker": async (page) => {
    await page.locator(".task-follow-up-form .task-model-button").click();
    return page.locator(".task-follow-up-form .task-model-popover");
  },
  "the conversation switcher": async (page) => {
    await pressOverWorkspace(page, "t");
    return page.locator("caffold-conversation-switcher-dialog > dialog");
  },
  "keyboard help": async (page) => {
    await pressOverWorkspace(page, "?");
    return page.locator("caffold-keyboard-shortcut-dialog > dialog");
  },
  "a form dialog": (page) => showDialog(page, "caffold-form-dialog"),
  "a content dialog": (page) => showDialog(page, "caffold-content-dialog"),
  "the floating conversation": async (page) => {
    await page.goto(`${new URL(page.url()).pathname}/review?nav=files&view=source&file=planner.rs`);
    await page.getByRole("button", { name: "Show the conversation" }).click();
    return page.locator(".floating-conversation-card");
  },
};

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
  await mockAgentModels(page);
});

for (const screen of ["folded", "opened"]) {
  for (const [name, open] of Object.entries(WINDOWS)) {
    test(`${name} keeps out of the strip beside a Duo's ${screen} screen`, { tag: "@phone" }, async ({ page }) => {
      const contentRight = await showSideStrip(page, screen);
      await openCompletedTaskForReview(page);
      await expect(page.locator("caffold-task-detail")).toBeVisible();

      const shown = await open(page);
      await expect(shown).toBeVisible();

      // Where it comes to rest, past any motion it opens with.
      await expect.poll(async () => {
        const box = await shown.boundingBox();
        return box.x >= 0 && box.width > 100 && box.x + box.width <= contentRight;
      }).toBe(true);
    });
  }
}

async function pressOverWorkspace(page, key) {
  await waitForInitialRoute(page);
  const surface = page.locator(".task-workspace-surface");
  await surface.evaluate((element) => element.focus({ preventScroll: true }));
  await page.keyboard.press(key);
}

async function showDialog(page, name) {
  await page.evaluate(async (tag) => {
    await customElements.whenDefined(tag);
    const dialog = document.createElement(tag);
    dialog.id = "side-strip-probe";
    dialog.heading = "Restart Codex runtime?";
    dialog.keyboardId = "side-strip-probe";
    document.body.append(dialog);
    await dialog.updateComplete;
    dialog.show();
  }, name);
  return page.locator("#side-strip-probe > dialog");
}
