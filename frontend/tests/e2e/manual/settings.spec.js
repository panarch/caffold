import { expect, test } from "@playwright/test";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { museSettings } from "../support/muse-settings.js";
import { copilotSettings } from "../support/copilot-settings.js";
import {
  installManualDefaults,
  installManualAntigravity,
  installManualLanguageServers,
  installManualNotifications,
  installManualServerName,
  installManualSettings,
  MANUAL_DECISION_MODEL_RULES,
  MANUAL_SERVER_NAME,
} from "../support/manual-fixture.js";
import { captureReviewScreenshot } from "../support/task-fixtures.js";

// Each test renders one state the user manual shows and checks what the
// manual says about it before capturing the image. See docs/development/testing.md.

test.use({ timezoneId: "UTC", locale: "en-US" });

for (const theme of ["light", "dark"]) {
  test.describe(`${theme} manual screenshots`, () => {
    test.beforeEach(async ({ page }) => {
      await installBrowserDefaults(page);
      await installManualDefaults(page, theme);
      await installManualSettings(page);
    });

    test("Language Servers turns languages on and lists the running servers", { tag: "@desktop" }, async ({ page }, testInfo) => {
      await installManualLanguageServers(page);
      await page.goto("/settings/language-servers");

      const settings = page.locator("caffold-settings-language-servers-page");
      await expect(settings.getByRole("switch", { name: "TypeScript/JavaScript" })).toBeChecked();
      await expect(settings.getByRole("switch", { name: "Rust" })).not.toBeChecked();
      await expect(settings.getByRole("heading", { name: "Running · 412 MB in total" })).toBeVisible();
      await expect(settings.getByRole("button", { name: "Turn off" })).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `settings-language-servers-${theme}`);
    });

    test("Codex Settings shows usage, the credit balance and reset credits", { tag: "@desktop" }, async ({ page }, testInfo) => {
      await page.goto("/settings/codex");

      const codex = page.locator("caffold-settings-codex-page");
      await expect(codex.locator('[data-key="runtime-version"] dt')).toHaveText("App-server version");
      await expect(codex.locator('[data-key="cli-version"] dt')).toHaveText("CLI version");
      await expect(codex.getByRole("heading", { name: "CLI and diagnostics" })).toBeVisible();
      await expect(codex.locator("[data-codex-usage] dt")).toHaveText(["5 hours", "1 week", "Credit balance"]);
      await expect(codex.locator('[data-key="credit-balance"] dd')).toHaveText("1,250");
      const credits = codex.locator(".settings-codex-reset-credits");
      await expect(credits.locator("[data-reset-credit-count]")).toHaveText("2 available");
      await expect(credits.getByRole("button", { name: "Use this reset" })).toHaveCount(2);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `settings-codex-${theme}`);
    });

    test("Appearance sets the theme and text sizes", { tag: "@desktop" }, async ({ page }, testInfo) => {
      await page.goto("/settings/appearance");

      const appearance = page.locator("caffold-settings-appearance-page");
      await expect(appearance.getByRole("radio", { name: theme === "light" ? "Light" : "Dark" })).toBeChecked();
      await expect(appearance).toContainText("Interface size");
      await expect(appearance).toContainText("Code text");
      await expect(page.locator('button[data-settings-section="display-language"] svg')).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `settings-appearance-${theme}`);
    });

    test("Fonts chooses this browser's fonts and lists the presets to download and uploaded fonts", { tag: "@desktop" }, async ({ page }, testInfo) => {
      await page.goto("/settings/fonts");

      const fonts = page.locator("caffold-settings-fonts-page");
      await expect(fonts.getByLabel("Interface font")).toHaveValue("geist-sans");
      await expect(fonts.getByLabel("Code font")).toHaveValue("geist-mono-nerd-font");
      await expect(fonts.locator('li[data-preset="inter"]').getByRole("button")).toHaveText("Download");
      await expect(fonts.locator('li[data-preset="pretendard"]').getByRole("button")).toHaveText("Delete");
      await expect(fonts.getByRole("button", { name: "Upload fonts" })).toBeVisible();
      await expect(fonts.locator("li[data-upload]")).toContainText("Iosevka Term");
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `settings-fonts-${theme}`);
    });

    test("Approval Model keeps the chosen model, a saved key, and extra rules", { tag: "@desktop" }, async ({ page }, testInfo) => {
      await page.goto("/settings/decision-model");

      const decisionModel = page.locator("caffold-settings-decision-model-page");
      await expect(page.getByRole("heading", { level: 1, name: "Approval Model" })).toBeVisible();
      await expect(decisionModel.getByRole("radio", { name: /Jev/ })).toBeChecked();
      await expect(
        decisionModel.locator('section[data-provider="jev"] caffold-settings-detail-list [data-key="api-key"] dd'),
      ).toHaveText("Saved");
      await expect(decisionModel.getByLabel("Extra rules")).toHaveValue(MANUAL_DECISION_MODEL_RULES);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `settings-decision-model-${theme}`);
    });

    test("Browser Use shows the host readiness, saved profile, and extra rules", { tag: "@desktop" }, async ({ page }, testInfo) => {
      await page.route("**/api/browser-use", (route) => route.fulfill({
        json: {
          readiness: { state: "ready", channel: "chrome", version: "0.1.26" },
          profiles: [{ id: "work", name: "Work", purpose: "Ordering portal" }],
          extraRules: "Use a 1280 × 800 viewport.",
        },
      }));

      await page.goto("/settings/browser-use");
      const settings = page.locator("caffold-settings-browser-use-page");
      await expect(settings.getByText("Ready", { exact: true })).toBeVisible();
      await expect(settings.getByText("Ordering portal")).toBeVisible();
      await expect(settings.getByLabel("Extra rules")).toHaveValue("Use a 1280 × 800 viewport.");
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `settings-browser-use-${theme}`);
    });

    test("Name & Icon names the host and picks its icon", { tag: "@desktop" }, async ({ page }, testInfo) => {
      await installManualServerName(page);
      await page.goto("/settings/name-and-icon");

      const nameAndIcon = page.locator("caffold-settings-name-and-icon-page");
      await expect(nameAndIcon.getByLabel("Name", { exact: true })).toHaveValue(MANUAL_SERVER_NAME);
      await expect(nameAndIcon.getByRole("radio")).toHaveCount(12);
      await expect(nameAndIcon.getByRole("radio", { name: "Default" })).not.toBeChecked();
      await expect(nameAndIcon.getByRole("radio", { name: "Blue" })).toBeChecked();
      await expect.poll(() =>
        page.locator("caffold-settings-name-and-icon-page img")
          .evaluateAll((images) => images.every((image) => image.complete && image.naturalWidth > 0)),
      ).toBe(true);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `settings-name-and-icon-${theme}`);
      await page.unrouteAll({ behavior: "wait" });
    });

    test("Notifications lists every subscribed browser", { tag: "@desktop" }, async ({ page }, testInfo) => {
      await installManualNotifications(page);
      await page.goto("/settings/notifications");

      const notifications = page.locator("caffold-settings-notifications-page");
      await expect(notifications.locator(".settings-notification-status")).toHaveAttribute(
        "data-state",
        "subscribed",
      );
      await expect(notifications.getByRole("button", { name: "Disable" })).toBeVisible();
      await expect(notifications).toContainText("Chrome on Android · phone");
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await captureReviewScreenshot(page, testInfo, `settings-notifications-${theme}`);
    });

    test(
      "Muse Settings distinguishes CLI and daemon versions",
      { tag: "@desktop" },
      async ({ page }, testInfo) => {
        await page.route("**/api/muse/status", (route) =>
          route.fulfill({
            json: {
              ...museSettings,
              cliPath: "/usr/local/bin/muse",
              account: { ...museSettings.account, label: "Avery" },
              usage: {
                ...museSettings.usage,
                tier: "Pro",
                weekly: { ...museSettings.usage.weekly, usedPercent: 42 },
              },
              models: [{ model: "muse-ember-1.1", displayName: "Muse Ember 1.1" }],
            },
          }),
        );

        await page.goto("/settings/muse");
        const settings = page.locator("caffold-settings-muse-page");
        await expect(settings).toContainText("Avery");
        await expect(settings).toContainText("1.4.29");
        await expect(settings).toContainText("1.4.28");
        await expect(settings).toContainText("42%");
        await expect(settings).toContainText("Muse Ember 1.1");
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await showSelectedAgent(page);
        await captureReviewScreenshot(page, testInfo, `settings-muse-${theme}`);
      },
    );

    test(
      "Copilot Settings lists the signed-in GitHub account and its models",
      { tag: "@desktop" },
      async ({ page }, testInfo) => {
        await page.route("**/api/copilot/status", (route) =>
          route.fulfill({
            json: {
              ...copilotSettings,
              login: "avery",
              models: [
                { model: "auto", displayName: "Auto" },
                { model: "claude-sonnet-5", displayName: "Claude Sonnet 5" },
                { model: "gpt-5.3-codex", displayName: "GPT-5.3-Codex" },
                { model: "mai-code-2-flash", displayName: "MAI Code 2 Flash" },
              ],
            },
          }),
        );

        await page.goto("/settings/copilot");
        const settings = page.locator("caffold-settings-copilot-page");
        await expect(settings).toContainText("avery");
        await expect(settings).toContainText("Copilot Pro");
        await expect(settings).toContainText("AI credits");
        await expect(settings).toContainText("87.5% remaining");
        await expect(settings).toContainText("/usr/local/bin/copilot");
        const models = settings.getByRole("region", { name: "Models (4)" });
        await expect(models.getByRole("listitem")).toHaveCount(4);
        await expect(settings).toContainText("MAI Code 2 Flash");
        await expect(settings.getByRole("link", { name: "Service status" }))
          .toHaveAttribute("href", "https://www.githubstatus.com/");
        await expect(settings.getByRole("button", { name: "Restart runtime" }))
          .toBeEnabled();
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
        await showSelectedAgent(page);
        await captureReviewScreenshot(page, testInfo, `settings-copilot-${theme}`);

        await models.scrollIntoViewIfNeeded();
        await expect(models.getByText("MAI Code 2 Flash")).toBeInViewport();
        await showSelectedAgent(page);
        await captureReviewScreenshot(page, testInfo, `settings-copilot-models-${theme}`);
      },
    );

    test("Antigravity Settings shows the installed CLI and shared account",{tag:"@desktop"},async({page},testInfo)=>{
      await installManualAntigravity(page);
      await page.goto("/settings/antigravity");
      const owner=page.locator("caffold-settings-antigravity-page");
      await expect(owner).toContainText("1.5.23");
      await expect(owner).toContainText("/Users/alex/.local/bin/agy");
      await expect(owner.getByRole("button",{name:"Sign in",exact:true})).toHaveCount(0);
      await expect(owner).toContainText("Google AI Pro");
      await expect(owner).toContainText("Signed in");
      await expect(owner.getByRole("button",{name:"Refresh",exact:true})).toBeEnabled();
      await expect(owner).toContainText("9% used · resets");
      await expect(owner.getByRole("link", {name: "Service status"})).toHaveAttribute("href", "https://aistudio.google.com/status");
      await expect(owner).toContainText("Running · pid 4301");
      await expect(owner.getByRole("button", {name: "Restart runtime", exact: true})).toBeEnabled();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await showSelectedAgent(page);
      await captureReviewScreenshot(page, testInfo, `settings-antigravity-${theme}`);

      await owner.locator("caffold-settings-runtime").scrollIntoViewIfNeeded();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await showSelectedAgent(page);
      await captureReviewScreenshot(page, testInfo, `settings-antigravity-runtime-${theme}`);
    });
  });
}

// Reveal the lower agent rows above the floating navigation.
async function showSelectedAgent(page) {
  const selected = page.locator(".settings-navigator-list button[aria-current]");
  await selected.evaluate((button) => button.scrollIntoView({ block: "center" }));
  await expect(selected).toBeInViewport({ ratio: 1 });
}
