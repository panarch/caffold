import { expect, test } from "@playwright/test";
import {
  installBrowserDefaults,
  mockCaffoldUpdate,
} from "./support/browser-defaults.js";
import { captureReviewScreenshot, mockAgentModels } from "./support/task-fixtures.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
  await mockAgentModels(page);
});

test("keeps the action's label on one line beside a long value", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  // The narrowest Settings list leaves an open foldable a middling page, wide
  // enough for the action to stay beside the description.
  await page.addInitScript(() =>
    localStorage.setItem("caffold:pane-width:task-workspace", "280"),
  );
  await page.route(/\/api\/caffold\/update(?:\?|$)/, (route) =>
    route.fulfill({
      json: mockCaffoldUpdate({
        latestRelease: undefined,
        releaseError: "GitHub answered HTTP 403 Forbidden.",
        lastAttempt: {
          id: "20261004T121000.000Z",
          startedAt: "2026-10-04T12:08:00Z",
          finishedAt: "2026-10-04T12:10:00Z",
          fromVersion: "0.18.1",
          toVersion: "0.18.2",
          outcome: "succeeded",
        },
      }),
    }),
  );

  await page.goto("/settings/about");
  const card = page.locator("caffold-settings-about-page caffold-settings-action-card");
  await expect(card.locator('[data-key="last-update"] dd')).toContainText("Updated to 0.18.2");
  await captureReviewScreenshot(page, testInfo, "settings-action-card");

  const layout = await card.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const { paddingLeft, borderLeftWidth } = getComputedStyle(element);
    const inset = Number.parseFloat(paddingLeft) + Number.parseFloat(borderLeftWidth);
    const button = element.querySelector("button");
    const label = document.createRange();
    label.selectNodeContents(
      [...button.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.data.trim()),
    );
    const list = element.shadowRoot.querySelector("caffold-settings-detail-list");
    return {
      labelLines: label.getClientRects().length,
      content: { left: box.left + inset, right: box.right - inset },
      description: element.querySelector("p").getBoundingClientRect().toJSON(),
      button: button.getBoundingClientRect().toJSON(),
      list: list.getBoundingClientRect().toJSON(),
    };
  });
  expect(layout.labelLines).toBe(1);
  expect(layout.list.left).toBeCloseTo(layout.content.left, 0);
  expect(layout.list.right).toBeCloseTo(layout.content.right, 0);
  expect(layout.button.bottom).toBeLessThan(layout.list.top);
  if (testInfo.project.name === "phone") {
    expect(layout.button.top).toBeGreaterThan(layout.description.bottom);
    expect(layout.button.left).toBeCloseTo(layout.content.left, 0);
  } else {
    expect(layout.button.top).toBeLessThan(layout.description.bottom);
    expect(layout.button.right).toBeCloseTo(layout.content.right, 0);
  }
});

test("holds the runner's rows in the card that restarts it", { tag: "@server-steady" }, async ({ page }) => {
  await page.goto("/settings/claude");
  const runtime = page
    .locator("caffold-settings-claude-page")
    .getByRole("region", { name: "Runtime" })
    .locator("caffold-settings-action-card");

  await expect(runtime.getByRole("button", { name: "Restart runtime" })).toBeVisible();
  await expect(runtime.locator('[data-key="runner"] dd')).toHaveText("Running · pid 4242");
});
