import { expect, test } from "@playwright/test";
import { installBrowserDefaults, mockCodexStatus } from "./support/browser-defaults.js";
import { buttonLook, sharedButtonLook } from "./support/button-look.js";
import { mockAgentModels } from "./support/task-fixtures.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
  await mockAgentModels(page);
});

// A size token's computed value inside the page.
const tokenSize = (page, token) =>
  page.evaluate((name) => {
    const probe = document.createElement("div");
    probe.style.height = `var(${name})`;
    document.body.append(probe);
    const { height } = probe.getBoundingClientRect();
    probe.remove();
    return height;
  }, token);

test("keeps the shared button's label on one line beside a long page description", { tag: "@desktop" }, async ({
  page,
}) => {
  await page.goto("/settings/notifications");
  const refresh = page.locator("caffold-settings-notifications-page").getByRole("button", { name: "Refresh" });
  await expect(refresh).toBeVisible();
  expect(await buttonLook(refresh)).toEqual(await sharedButtonLook(page));
  const { height } = await refresh.boundingBox();
  expect(Math.abs(height - (await tokenSize(page, "--interface-control-visual-size")))).toBeLessThan(0.5);
});

test("draws an icon button's icon above its surface at the icon size", { tag: "@desktop" }, async ({ page }) => {
  // Appearance shows its Theme reset once the theme is not the default.
  await page.addInitScript(() => {
    const key = "caffold:settings";
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? "{}"), themeMode: "light" }));
  });
  await page.goto("/settings/appearance");
  const reset = page.locator("caffold-settings-appearance-page .settings-inline-reset:visible").first();
  await expect(reset.locator("svg")).toBeVisible();
  const icon = await reset.evaluate((button) => {
    const svg = button.querySelector("svg");
    const box = svg.getBoundingClientRect();
    const hit = button.getRootNode().elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return { width: box.width, height: box.height, onTop: Boolean(hit) && svg.contains(hit) };
  });
  const iconSize = await tokenSize(page, "--interface-icon-size");
  expect(icon).toEqual({ width: iconSize, height: iconSize, onTop: true });
});

test("stands a key field and its buttons one height on the line they share", { tag: ["@desktop", "@phone"] }, async ({
  page,
}) => {
  await page.goto("/settings/voice");
  const row = page.locator('caffold-settings-voice-page [data-provider="openai"] .settings-voice-key-row');
  const field = row.locator("input");
  const save = row.getByRole("button", { name: "Save key" });
  await expect(save).toBeVisible();
  const [fieldBox, saveBox] = await Promise.all([field.boundingBox(), save.boundingBox()]);
  if (Math.abs(fieldBox.y - saveBox.y) < 1) {
    expect(Math.abs(fieldBox.height - saveBox.height)).toBeLessThanOrEqual(0.5);
  } else {
    // A narrow page moves the buttons below the field; they keep the shared height.
    expect(saveBox.height).toBeLessThan(fieldBox.height + 0.5);
  }

  await page.goto("/settings/name-and-icon");
  const name = page.locator("caffold-settings-name-and-icon-page").getByLabel("Name", { exact: true });
  const nameSave = page.locator("caffold-settings-name-and-icon-page").getByRole("button", { name: "Save", exact: true });
  await expect(nameSave).toBeVisible();
  const [nameBox, nameSaveBox] = await Promise.all([name.boundingBox(), nameSave.boundingBox()]);
  expect(Math.abs(nameBox.height - nameSaveBox.height)).toBeLessThanOrEqual(0.5);
});

test("colors a recommended action like the primary action and an unavailable one gray", { tag: "@server-steady" }, async ({
  page,
}) => {
  const outdated = mockCodexStatus({ readiness: { ...mockCodexStatus().readiness, state: "restartRequired" } });
  await page.route(/\/api\/codex\/status(?:\?|$)/, (route) => route.fulfill({ json: outdated }));
  await page.goto("/settings/codex");
  const codex = page.locator("caffold-settings-codex-page");
  const restart = codex.getByRole("button", { name: "Restart runtime" });
  const update = codex.locator('[data-action="open-codex-update"]');
  await expect(restart).toBeEnabled();
  await expect(update).toBeDisabled();

  const colors = (locator) =>
    locator.evaluate((element) => {
      const style = getComputedStyle(element);
      return [style.borderTopColor, style.backgroundColor, style.color];
    });

  const tokens = (names) =>
    page.evaluate((list) => {
      const probe = document.createElement("div");
      document.body.append(probe);
      const values = list.map(([property, token]) => {
        probe.style.setProperty(property, `var(${token})`);
        return getComputedStyle(probe).getPropertyValue(property);
      });
      probe.remove();
      return values;
    }, names);

  expect(await colors(restart)).toEqual(
    await tokens([
      ["border-top-color", "--primary-action-border"],
      ["background-color", "--primary-action-bg"],
      ["color", "--primary-action-fg"],
    ]),
  );
  expect(await colors(update)).toEqual(
    await tokens([
      ["border-top-color", "--layer-line"],
      ["background-color", "--layer-tint"],
      ["color", "--disabled-text"],
    ]),
  );
});
