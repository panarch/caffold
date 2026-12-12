import { expect, test } from "@playwright/test";
import { installBrowserDefaults } from "./support/browser-defaults.js";
import { museSettings } from "./support/muse-settings.js";
import { captureReviewScreenshot } from "./support/task-fixtures.js";

test("Muse Settings keep account, usage and daemon status separate across refresh and navigation", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, info) => {
  await installBrowserDefaults(page);
  let status = museSettings;
  await page.route("**/api/muse/status", route => route.fulfill({ json: status }));
  await page.goto("/settings");
  const nav = page.getByRole("navigation", { name: "Settings sections" });
  const muse = nav.getByRole("button", { name: "Muse Code", exact: true });
  const phone = info.project.name === "phone";
  if (phone) await muse.tap();
  else await muse.click();
  await expect(page).toHaveURL(/\/settings\/muse$/);
  const owner = page.locator("caffold-settings-muse-page");
  await expect(owner).toContainText("Muse Tester");
  await expect(owner).toContainText("1.4.28");
  await expect(owner).toContainText("1.4.29");
  await expect(owner).toContainText("25%");
  await expect(owner).toContainText("100%");
  await expect(owner.getByRole("listitem")).toHaveText(museSettings.models[0].displayName);
  await expect(nav).toBeVisible({ visible: !phone });
  await captureReviewScreenshot(page, info, "settings-muse");
  const refresh = owner.getByRole("button", { name: "Refresh", exact: true });
  status = {
    ...museSettings,
    account: { state: "loggedOut", credentialRequired: true, label: null },
    usage: null,
    models: [],
  };
  if (phone) await refresh.tap();
  else await refresh.press("Enter");
  await expect(owner).not.toContainText("Muse Tester");
  await expect(owner).not.toContainText("25%");
  status = { ...museSettings, error: "Check billing for your Muse account." };
  await refresh.click();
  await expect(owner.locator("caffold-settings-alert")).toContainText("Check billing");
  await expect(owner).toContainText("Muse Tester");
  if (phone) {
    await page.getByRole("button", {name: "Back to settings" }).tap();
    await expect(muse).toBeVisible();
  }
});

test("Muse Settings lists models when subscription data is absent", { tag: "@server-steady" }, async ({ page }) => {
  await installBrowserDefaults(page);
  const ids = ["muse-ember-1.1", "muse-ember-1.0", "muse-spark-1.3", "muse-spark-1.3-contributor", "muse-spark-1.2", "muse-spark-1.2-contributor"];
  await page.route("**/api/muse/status", route => route.fulfill({
    json: { ...museSettings, usage: null, models: ids.map(model => ({ model, displayName: model })) },
  }));
  await page.goto("/settings/muse");
  const owner = page.locator("caffold-settings-muse-page");
  await expect(owner.getByRole("listitem")).toHaveText(ids);
  await expect(owner).toContainText("Muse Tester");
  await expect(owner).not.toContainText("Unavailable");
  await expect(owner.getByText("Usage", { exact: true })).toHaveCount(0);
  await expect(owner.getByText("Plan", { exact: true })).toHaveCount(0);
});

test("Muse Settings wraps long values in every display language at phone width", { tag: "@phone" }, async ({ page }) => {
  await installBrowserDefaults(page);
  await page.route("**/api/muse/status", (route) => route.fulfill({ json: museSettings }));
  await page.goto("/settings/muse");
  const settings = page.locator("caffold-settings-muse-page");
  await expect(settings).toContainText("Muse Tester");

  const locales = await page.evaluate(async () =>
    Object.keys((await import("/assets/localization.js")).displayLanguages));
  expect(locales).toHaveLength(12);
  for (const locale of locales) {
    await settings.evaluate(async (element, locale) => {
      const { applyDisplayLocale } = await import("/assets/localization.js");
      applyDisplayLocale(locale);
      await element.updateComplete;
      await document.fonts.ready;
    }, locale);
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
    await expect(page.locator("html")).toHaveAttribute("dir", locale === "ar" ? "rtl" : "ltr");

    const models = settings.getByRole("listitem");
    await models.scrollIntoViewIfNeeded();
    await expect(models).toHaveText(museSettings.models[0].displayName);
    const widths = await settings.locator(".settings-content-scroll, li, dd, header").evaluateAll(
      (nodes) => nodes.map((node) => node.scrollWidth - node.clientWidth),
    );
    expect(widths.length).toBeGreaterThan(3);
    expect(Math.max(...widths), locale).toBeLessThanOrEqual(1);
  }
});

test("Muse Settings retains selection and model scroll when the panes change width", { tag: ["@desktop", "@webkit"] }, async ({ page }) => {
  await installBrowserDefaults(page);
  await page.route("**/api/muse/status", (route) => route.fulfill({
    json: {
      ...museSettings,
      models: Array.from({ length: 80 }, (_, i) => ({ model: "m" + i, displayName: "Model " + i })),
    },
  }));
  await page.goto("/settings/muse");
  const owner = page.locator("caffold-settings-muse-page");
  const scroll = owner.locator(".settings-content-scroll");
  await expect(owner.getByRole("listitem")).toHaveCount(80);
  await scroll.evaluate((element) => { element.scrollTop = 160; });
  await page.setViewportSize({ width: 933, height: 704 });
  await expect(page.getByRole("navigation", { name: "Settings sections" })).toBeVisible();
  await expect(page).toHaveURL(/\/settings\/muse$/);
  await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("navigation", { name: "Settings sections" })).toBeHidden();
  await expect(owner.getByRole("listitem").first()).toHaveText("Model 0");
  await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
});
