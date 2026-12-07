import { expect, test } from "@playwright/test";
import { installBrowserDefaults } from "./support/browser-defaults.js";
import { mockAgentModels } from "./support/task-fixtures.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
  await mockAgentModels(page);
});

async function refuseVoiceKeys(page, { displayLocale } = {}) {
  if (displayLocale) {
    await page.route("**/api/server/settings", (route) =>
      route.fulfill({ json: { name: "Caffold", icon: "default", icons: [], displayLocale } }),
    );
  }
  await page.route("**/api/voice/settings", (route) =>
    route.fulfill({
      json: {
        selected: "openai",
        whisper: {
          model: "large-v3-turbo",
          revision: "5359861c739e955e79d9a303bcbc70fb988958b1",
          bytes: 1_624_555_275,
          installed: true,
          loaded: false,
          downloading: false,
          downloadError: null,
        },
        openai: { model: "gpt-transcribe", keyConfigured: true },
        gemini: { model: "gemini-3.5-transcribe", keyConfigured: false },
        grok: { model: "grok-voice-transcribe-2.0", keyConfigured: false },
        keywords: [],
      },
    }),
  );
  await page.route("**/api/voice/keys/*", (route) =>
    route.fulfill({
      status: 400,
      json: {
        error: {
          code: "invalid_voice_key",
          message: "An API key can contain only visible ASCII characters.",
        },
      },
    }),
  );
}

async function saveGeminiKey(page) {
  await page.goto("/settings/voice");
  const voicePage = page.locator("caffold-settings-voice-page");
  const key = voicePage.locator('[data-provider="gemini"]').getByLabel("API key");
  await key.fill("not a key");
  await voicePage
    .locator('[data-provider="gemini"]')
    .getByRole("button", { name: "Save key" })
    .click();
  const alert = voicePage.locator(".settings-voice-message");
  await expect(alert).toHaveText("An API key can contain only visible ASCII characters.");
  return { voicePage, alert, key };
}

// Where a line of text starts inside an element: past its border and padding.
function textStart(locator, side) {
  return locator.evaluate((element, edge) => {
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return edge === "left"
      ? box.left + Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(style.paddingLeft)
      : box.right - Number.parseFloat(style.borderRightWidth) - Number.parseFloat(style.paddingRight);
  }, side);
}

function tokenValue(page, property, token) {
  return page.evaluate(
    ([name, variable]) => {
      const probe = document.createElement("div");
      probe.style.setProperty(name, `var(${variable})`);
      document.body.append(probe);
      const value = getComputedStyle(probe).getPropertyValue(name);
      probe.remove();
      return value;
    },
    [property, token],
  );
}

test("draws a refused change as a light red box whose message starts where field text starts", { tag: ["@desktop", "@phone"] }, async ({
  page,
}) => {
  await refuseVoiceKeys(page);
  const { voicePage, alert, key } = await saveGeminiKey(page);

  await expect(alert).toHaveAttribute("role", "alert");
  const look = await alert.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      background: style.backgroundColor,
      color: style.color,
      radius: style.borderTopLeftRadius,
      edge: style.borderLeftColor,
    };
  });
  expect(look).toEqual({
    background: await tokenValue(page, "background-color", "--danger-subtle"),
    color: await tokenValue(page, "color", "--danger-strong"),
    radius: "5px",
    edge: "rgba(0, 0, 0, 0)",
  });
  expect(Math.abs((await textStart(alert, "left")) - (await textStart(key, "left")))).toBeLessThanOrEqual(0.5);

  const [header, box, options] = await Promise.all([
    voicePage.locator(".settings-content-section > header").boundingBox(),
    alert.boundingBox(),
    voicePage.locator(".settings-voice-options").boundingBox(),
  ]);
  const above = box.y - (header.y + header.height);
  const below = options.y - (box.y + box.height);
  expect(Math.abs(above - below)).toBeLessThanOrEqual(0.5);
});

test("starts a refused change's message on the right where field text starts in an Arabic interface", { tag: "@server-steady" }, async ({
  page,
}) => {
  await refuseVoiceKeys(page, { displayLocale: "ar" });
  await page.goto("/settings/voice");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  const voicePage = page.locator("caffold-settings-voice-page");
  const gemini = voicePage.locator('[data-provider="gemini"]');
  const key = gemini.locator('input[name="key"]');
  await key.fill("not a key");
  await gemini.locator('button[type="submit"]').click();
  const alert = voicePage.locator(".settings-voice-message");
  await expect(alert).toBeVisible();

  expect(Math.abs((await textStart(alert, "right")) - (await textStart(key, "right")))).toBeLessThanOrEqual(0.5);
});

test("stands Name & Icon's refused name a section gap from the header and from the fields", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.route("**/api/server/settings", (route) =>
    route.request().method() === "PATCH"
      ? route.fulfill({
          status: 400,
          json: { error: { code: "invalid_server_name", message: "server name cannot exceed 64 characters" } },
        })
      : route.fulfill({ json: { name: "Caffold", icon: "default", icons: [], displayLocale: "en" } }),
  );
  await page.goto("/settings/name-and-icon");
  const settings = page.locator("caffold-settings-name-and-icon-page");
  const name = settings.getByLabel("Name", { exact: true });
  await expect(name).toHaveValue("Caffold");
  await name.fill("x".repeat(65));
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  const alert = settings.locator(".settings-name-and-icon-message");
  await expect(alert).toBeVisible();

  const [header, box, field] = await Promise.all([
    settings.locator(".settings-content-section > header").boundingBox(),
    alert.boundingBox(),
    settings.locator(".settings-field").first().boundingBox(),
  ]);
  const above = box.y - (header.y + header.height);
  const below = field.y - (box.y + box.height);
  expect(Math.abs(above - below)).toBeLessThanOrEqual(0.5);
});

test("spans Language Servers' section with its failure", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.route(/\/api\/language-servers(?:\?|$)/, (route) =>
    route.fulfill({
      status: 500,
      json: { error: { code: "language_servers_unavailable", message: "Caffold could not read its language servers." } },
    }),
  );
  await page.goto("/settings/language-servers");
  const section = page.locator(
    'caffold-settings-language-servers-page section[aria-labelledby="settings-language-servers-languages-title"]',
  );
  const alert = section.locator("caffold-settings-alert");
  await expect(alert).toHaveText("Caffold could not read its language servers.");

  const [sectionBox, alertBox] = await Promise.all([section.boundingBox(), alert.boundingBox()]);
  expect(Math.abs(alertBox.width - sectionBox.width)).toBeLessThanOrEqual(0.5);
});

test("gives every Settings page's failure its alert", { tag: "@server-steady" }, async ({ page }) => {
  for (const [route, owner, alerts] of [
    ["/settings/voice", "caffold-settings-voice-page", [".settings-voice-message", ".settings-voice-keywords-message"]],
    ["/settings/decision-model", "caffold-settings-decision-model-page", [".settings-decision-model-message", ".settings-decision-model-criteria-message"]],
    ["/settings/claude", "caffold-settings-claude-page", [".settings-claude-config-dir-message"]],
    ["/settings/language-servers", "caffold-settings-language-servers-page", [".settings-language-servers-message"]],
    ["/settings/name-and-icon", "caffold-settings-name-and-icon-page", [".settings-name-and-icon-message"]],
    ["/settings/fonts", "caffold-settings-fonts-page", [".settings-fonts-message"]],
    ["/settings/remote-access", "caffold-settings-remote-access-page", [".settings-remote-message"]],
  ]) {
    await page.goto(route);
    for (const selector of alerts) {
      await expect(page.locator(`${owner} caffold-settings-alert${selector}`).first(), `${route} ${selector}`).toBeAttached();
    }
  }
});
