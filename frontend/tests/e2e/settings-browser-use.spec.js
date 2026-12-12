import { expect, test } from "@playwright/test";
import { activateActionHint } from "./support/action-hints.js";
import { installBrowserDefaults } from "./support/browser-defaults.js";
import { buttonLook, sharedButtonLook } from "./support/button-look.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

const ready = { state: "ready", channel: "chrome", version: "0.1.26" };

test(
  "refreshing preserves unsaved rules and saving restores them on the next visit",
  { tag: "@server-changes" },
  async ({ page }) => {
    const settings = {
      readiness: ready,
      extraRules: "Use a desktop viewport.",
      profiles: [],
    };

    await page.route("**/api/browser-use", (route) =>
      route.fulfill({ json: settings }),
    );
    await page.route("**/api/browser-use/check", (route) =>
      route.fulfill({ json: ready }),
    );
    await page.route("**/api/browser-use/rules", (route) => {
      expect(route.request().method()).toBe("PUT");
      settings.extraRules = route.request().postDataJSON().extraRules;
      return route.fulfill({ json: {} });
    });

    await page.goto("/settings/browser-use");
    const panel = page.locator("caffold-settings-browser-use-page");
    const rules = panel.getByLabel("Extra rules");
    await expect(rules).toHaveValue("Use a desktop viewport.");
    await rules.fill("Use 800 × 600.");

    const refreshed = page.waitForResponse(
      (response) => new URL(response.url()).pathname === "/api/browser-use",
    );
    await activateActionHint(page, /Refresh$/);
    await refreshed;
    await expect(panel.getByRole("button", { name: "Save extra rules" })).toBeEnabled();
    await expect(rules).toHaveValue("Use 800 × 600.");

    await panel.getByRole("button", { name: "Save extra rules" }).click();
    await expect.poll(() => settings.extraRules).toBe("Use 800 × 600.");

    await page.reload();
    await expect(rules).toHaveValue("Use 800 × 600.");
  },
);

test(
  "a failed refresh after saving keeps the acknowledged rules on screen",
  { tag: "@server-changes" },
  async ({ page }) => {
    const settings = { readiness: ready, profiles: [], extraRules: "Old" };
    let saved = false;

    await page.route("**/api/browser-use", (route) => {
      if (saved) {
        return route.fulfill({
          status: 503,
          json: { error: { message: "Settings temporarily unavailable." } },
        });
      }
      return route.fulfill({ json: settings });
    });

    await page.route("**/api/browser-use/rules", (route) => {
      expect(route.request().postDataJSON()).toEqual({ extraRules: "New" });
      saved = true;
      return route.fulfill({ json: {} });
    });

    await page.goto("/settings/browser-use");
    const panel = page.locator("caffold-settings-browser-use-page");
    const rules = panel.getByLabel("Extra rules");
    await expect(rules).toHaveValue("Old");

    await rules.fill("New");
    await panel.getByRole("button", { name: "Save extra rules" }).click();
    await expect(panel.locator("caffold-settings-alert")).toContainText(
      "Settings temporarily unavailable.",
    );
    await expect(rules).toHaveValue("New");
  },
);

test(
  "a busy profile stays visible and can be deleted when its browser closes",
  { tag: "@server-changes" },
  async ({ page }) => {
    const profile = {
      id: "work",
      name: "Work – customer ordering",
      purpose: "Orders",
    };
    const settings = { readiness: ready, extraRules: "", profiles: [profile] };
    await page.route("**/api/browser-use", (route) =>
      route.fulfill({ json: settings }),
    );

    let busy = true;
    await page.route("**/api/browser-use/profiles/work", (route) => {
      expect(route.request().method()).toBe("DELETE");
      if (busy) {
        return route.fulfill({
          status: 409,
          json: {
            error: {
              code: "browser_profile_busy",
              message: "Close its browser first.",
            },
          },
        });
      }

      settings.profiles = [];
      return route.fulfill({ json: {} });
    });

    await page.goto("/settings/browser-use");
    const panel = page.locator("caffold-settings-browser-use-page");
    const remove = panel.getByRole("button", { name: "Delete", exact: true });

    await remove.click();
    await expect(panel.getByRole("button", { name: "Cancel" })).toBeVisible();
    await remove.click();
    await expect(panel.locator("caffold-settings-alert")).toBeVisible();
    await expect(panel.getByText(profile.name)).toBeVisible();

    busy = false;
    await remove.click();
    await expect(
      panel.getByText(/Ask an agent to create a profile/),
    ).toBeVisible();
  },
);

test(
  "a failed refresh after deletion does not restore the removed profile",
  { tag: "@server-changes" },
  async ({ page }) => {
    const profile = { id: "personal", name: "Personal", purpose: "Mail" };
    let deleted = false;

    await page.route("**/api/browser-use", (route) => {
      if (deleted) {
        return route.fulfill({
          status: 503,
          json: { error: { message: "Settings temporarily unavailable." } },
        });
      }
      return route.fulfill({
        json: { readiness: ready, profiles: [profile], extraRules: "" },
      });
    });

    await page.route("**/api/browser-use/profiles/personal", (route) => {
      deleted = true;
      return route.fulfill({ json: {} });
    });

    await page.goto("/settings/browser-use");
    const panel = page.locator("caffold-settings-browser-use-page");
    const remove = panel.getByRole("button", { name: "Delete", exact: true });

    await remove.click();
    await expect(panel.getByRole("button", { name: "Cancel" })).toBeVisible();
    await remove.click();
    await expect(panel.locator("caffold-settings-alert")).toContainText(
      "Settings temporarily unavailable.",
    );
    await expect(panel.getByText(profile.name)).toHaveCount(0);
    await expect(
      panel.getByText(/Ask an agent to create a profile/),
    ).toBeVisible();
  },
);

test(
  "copies the missing CLI's install command and refreshes readiness after installation",
  { tag: "@server-changes" },
  async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const settings = {
      readiness: { state: "missing", channel: "chrome", version: null },
      profiles: [],
      extraRules: "",
    };

    await page.route("**/api/browser-use", (route) =>
      route.fulfill({ json: settings }),
    );
    await page.route("**/api/browser-use/check", (route) => {
      settings.readiness = {
        state: "ready",
        channel: "chrome",
        version: "0.1.26",
      };
      return route.fulfill({ json: settings.readiness });
    });

    await page.goto("/settings/browser-use");
    const panel = page.locator("caffold-settings-browser-use-page");
    await expect(
      panel.getByText("Run this command on the computer running Caffold."),
    ).toBeVisible();
    await expect(panel.getByText("npm install -g @playwright/cli")).toBeVisible();
    await expect(
      panel.getByRole("button", { name: "Ask an agent to install" }),
    ).toHaveCount(0);

    await panel
      .getByRole("button", {
        name: "Copy npm install -g @playwright/cli",
        exact: true,
      })
      .click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe("npm install -g @playwright/cli");

    await expect(
      panel.getByRole("link", { name: "Installation guide" }),
    ).toHaveAttribute("href", "https://playwright.dev/agent-cli/installation");

    await panel.getByRole("button", { name: "Refresh" }).click();
    await expect(panel.getByText("Ready", { exact: true })).toBeVisible();
    await expect(panel.getByText("0.1.26")).toBeVisible();
    await expect(panel.getByText("npm install -g @playwright/cli")).toHaveCount(
      0,
    );
    await expect(
      panel.getByRole("link", { name: "Installation guide" }),
    ).toHaveCount(0);
  },
);

test(
  "copies the Chromium install command when the CLI is already available",
  { tag: "@server-steady" },
  async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const readiness = {
      state: "browserUnavailable",
      channel: "chromium",
      version: "0.1.26",
    };

    await page.route("**/api/browser-use", (route) =>
      route.fulfill({ json: { readiness, profiles: [], extraRules: "" } }),
    );

    await page.goto("/settings/browser-use");
    const panel = page.locator("caffold-settings-browser-use-page");
    await expect(panel.getByText("0.1.26")).toBeVisible();
    await expect(
      panel.getByText("playwright-cli install-browser chromium"),
    ).toBeVisible();

    await panel
      .getByRole("button", {
        name: "Copy playwright-cli install-browser chromium",
        exact: true,
      })
      .click();
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe("playwright-cli install-browser chromium");
  },
);

test(
  "a long German profile keeps its delete control inside the pane at large Interface size",
  { tag: "@all-viewports" },
  async ({ page }) => {
    await page.addInitScript(() =>
      localStorage.setItem(
        "caffold:settings",
        JSON.stringify({ interfaceScalePercent: 120 }),
      ),
    );
    await page.route("**/api/server/settings", (route) =>
      route.fulfill({ json: { displayLocale: "de", name: "Caffold" } }),
    );

    await page.route("**/api/browser-use", (route) =>
      route.fulfill({
        json: {
          readiness: { state: "ready", channel: "chrome", version: "0.1.26" },
          extraRules: "",
          profiles: [
            {
              id: "work",
              name: "CompanyDivisionWithoutSpaces".repeat(5),
              purpose: "International ordering and delivery administration "
                .repeat(12)
                .trim(),
            },
          ],
        },
      }),
    );

    await page.goto("/settings/browser-use");
    const panel = page.locator("caffold-settings-browser-use-page");
    const remove = panel.getByRole("button", { name: "Löschen" });
    await expect(remove).toBeVisible();
    expect(await buttonLook(remove)).toEqual(await sharedButtonLook(page));

    await page.locator("#app-startup").waitFor({ state: "hidden" });
    expect(
      await panel
        .locator(".settings-content-scroll")
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
  },
);

test(
  "a failed settings read can retry and a late read cannot replace a newer visit",
  { tag: "@server-changes" },
  async ({ page }) => {
    let requests = 0;
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });

    let consumed;
    const oldRead = new Promise((resolve) => {
      consumed = resolve;
    });

    await page.exposeFunction("oldBrowserSettingsConsumed", consumed);
    await page.addInitScript(() => {
      const read = Response.prototype.json;
      Response.prototype.json = async function () {
        const value = await read.call(this);
        if (this.headers.has("x-old-browser-settings"))
          setTimeout(() => window.oldBrowserSettingsConsumed(), 0);
        return value;
      };
    });

    const ready = {
      readiness: { state: "ready", channel: "chrome", version: "0.1.26" },
      profiles: [],
      extraRules: "Current visit",
    };

    await page.route("**/api/browser-use", async (route) => {
      requests++;
      if (requests === 1)
        return route.fulfill({
          status: 503,
          json: { error: { message: "Test host is starting." } },
        });

      if (requests === 2) {
        await held;
        return route.fulfill({
          headers: { "x-old-browser-settings": "1" },
          json: { ...ready, extraRules: "Old visit" },
        });
      }
      return route.fulfill({ json: ready });
    });
    await page.route("**/api/browser-use/check", (route) =>
      route.fulfill({ json: ready.readiness }),
    );

    await page.goto("/settings/browser-use");
    const panel = page.locator("caffold-settings-browser-use-page");
    await expect(panel.locator("caffold-settings-alert")).toContainText(
      "Test host is starting.",
    );

    await panel.getByRole("button", { name: "Refresh" }).click();
    await expect.poll(() => requests).toBe(2);

    await page.locator('button[data-settings-section="decision-model"]').click();
    await page.locator('button[data-settings-section="browser-use"]').click();
    await expect(panel.getByLabel("Extra rules")).toHaveValue("Current visit");

    release();
    await oldRead;
    await expect(panel.getByLabel("Extra rules")).toHaveValue("Current visit");
  },
);
