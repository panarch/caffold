import { expect, test } from "@playwright/test";
import { installBrowserDefaults, mockCodexStatus } from "./support/browser-defaults.js";
import { copilotSettings } from "./support/copilot-settings.js";
import { mockAgentModels } from "./support/task-fixtures.js";
import { formDialog } from "./support/form-dialog.js";
import { providerRow } from "./support/provider-list.js";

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
          bytes: 1_624_555_275,
          installed: true,
          downloading: false,
          downloadError: null,
        },
        openai: { model: "gpt-transcribe", keyConfigured: true },
        gemini: { model: "gemini-transcribe-1", keyConfigured: false },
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
  await providerRow(voicePage, "gemini").getByRole("button").click();
  const dialog = voicePage.locator("caffold-settings-key-dialog");
  const key = dialog.locator("input");
  await key.fill("not a key");
  await dialog.locator('button[type="submit"]').click();
  const alert = dialog.locator("caffold-settings-alert");
  await expect(alert).toHaveText("An API key can contain only visible ASCII characters.");
  return { alert, key };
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
  const { alert, key } = await saveGeminiKey(page);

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
});

test("starts a refused change's message on the right where field text starts in an Arabic interface", { tag: "@server-steady" }, async ({
  page,
}) => {
  await refuseVoiceKeys(page, { displayLocale: "ar" });
  const { alert, key } = await saveGeminiKey(page);
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");

  expect(Math.abs((await textStart(alert, "right")) - (await textStart(key, "right")))).toBeLessThanOrEqual(0.5);
});

test("stands Voice Input's refused provider a section gap from the header and from the providers", { tag: "@server-steady" }, async ({
  page,
}) => {
  await refuseVoiceKeys(page);
  await page.route("**/api/voice/provider", (route) =>
    route.fulfill({
      status: 400,
      json: { error: { code: "invalid_voice_provider", message: "The provider cannot be chosen." } },
    }),
  );
  await page.goto("/settings/voice");
  const voicePage = page.locator("caffold-settings-voice-page");
  await voicePage.getByRole("radio", { name: /^Gemini/ }).click();
  const alert = voicePage.locator(".settings-voice-message");
  await expect(alert).toBeVisible();

  const [header, box, providers] = await Promise.all([
    voicePage.locator(".settings-content-section > header").boundingBox(),
    alert.boundingBox(),
    voicePage.locator("caffold-settings-provider-list").boundingBox(),
  ]);
  const above = box.y - (header.y + header.height);
  const below = providers.y - (box.y + box.height);
  expect(Math.abs(above - below)).toBeLessThanOrEqual(0.5);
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
    ["/settings/fonts", "caffold-settings-fonts-page", [".settings-fonts-message", ".settings-fonts-rejected"]],
    ["/settings/remote-access", "caffold-settings-remote-access-page", [".settings-remote-message"]],
    ["/settings/codex", "caffold-settings-codex-page", [".settings-status-message"]],
    ["/settings/copilot", "caffold-settings-copilot-page", [".settings-copilot-message"]],
    ["/settings/antigravity", "caffold-settings-antigravity-page", [".settings-antigravity-message"]],
  ]) {
    await page.goto(route);
    for (const selector of alerts) {
      await expect(page.locator(`${owner} caffold-settings-alert${selector}`).first(), `${route} ${selector}`).toBeAttached();
    }
  }
});

// The space above `middle` and the space below it, down to `bottom`.
async function gapsAround(top, middle, bottom) {
  const [a, b, c] = await Promise.all([top.boundingBox(), middle.boundingBox(), bottom.boundingBox()]);
  return [b.y - (a.y + a.height), c.y - (b.y + b.height)];
}

function colorOf(locator) {
  return locator.evaluate((element) => getComputedStyle(element).color);
}

test("stands Display Language's failed save below the description, a section gap from the choices", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.route("**/api/server/settings", (route) =>
    route.request().method() === "PATCH"
      ? route.fulfill({ status: 500, json: { error: { code: "write_failed", message: "disk" } } })
      : route.fulfill({ json: { name: "Caffold", icon: "default", icons: [], displayLocale: "en" } }),
  );
  await page.goto("/settings/display-language");
  const settings = page.locator("caffold-settings-display-language-page");
  await settings.getByRole("radio", { name: "한국어" }).click();
  const alert = settings.locator("caffold-settings-alert");
  await expect(alert).toHaveText("Could not save the display language. Choose a language to try again.");

  const [above, below] = await gapsAround(settings.locator("header"), alert, settings.locator("fieldset"));
  expect(Math.abs(above - below)).toBeLessThanOrEqual(0.5);
});

test("stands Codex's unreadable status below the description, a section gap from Usage", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.route(/\/api\/codex\/status(?:\?|$)/, (route) =>
    route.fulfill({ status: 503, json: { error: { code: "codex_unavailable", message: "Caffold could not read the Codex status." } } }),
  );
  await page.goto("/settings/codex");
  const codex = page.locator("caffold-settings-codex-page");
  const alert = codex.locator("caffold-settings-alert.settings-status-message");
  await expect(alert).toHaveText("Caffold could not read the Codex status.");

  const [above, below] = await gapsAround(
    codex.locator(".settings-content-section > header"),
    alert,
    codex.locator('section[aria-labelledby="settings-codex-usage-title"]'),
  );
  expect(Math.abs(above - below)).toBeLessThanOrEqual(0.5);
});

test("colors why Codex's reset credits are unavailable red, without an alert", { tag: "@server-steady" }, async ({ page }) => {
  await page.route(/\/api\/codex\/status(?:\?|$)/, (route) =>
    route.fulfill({ status: 503, json: { error: { code: "codex_unavailable", message: "Caffold could not read the Codex status." } } }),
  );
  await page.goto("/settings/codex");
  const reason = page.locator("caffold-settings-codex-page [data-reset-credit-note]");
  await expect(reason).toHaveText("Could not refresh reset credits. Try Refresh.");
  expect(await colorOf(reason)).toBe(await tokenValue(page, "color", "--danger"));
});

test("shows a Codex restart that failed as an alert below Runtime", { tag: "@server-steady" }, async ({ page }) => {
  await page.route(/\/api\/codex\/status(?:\?|$)/, (route) => route.fulfill({ json: mockCodexStatus() }));
  await page.route(/\/api\/codex\/restart(?:\?|$)/, (route) =>
    route.fulfill({ status: 502, json: { error: { code: "agent_error", message: "Codex runtime could not be restarted." } } }),
  );
  await page.goto("/settings/codex");
  const codex = page.locator("caffold-settings-codex-page");
  await codex.getByRole("button", { name: "Restart runtime" }).click();
  await formDialog(page, { name: "Restart Codex runtime?" }).getByRole("button", { name: "Restart Codex" }).click();

  const message = codex.locator("[data-restart-message]");
  await expect(message).toHaveText("Codex runtime could not be restarted.");
  await expect(message).toHaveAttribute("role", "alert");
  expect(await message.evaluate((element) => element.localName)).toBe("caffold-settings-alert");
});

test("stands Copilot's unreadable status below the description, a section gap from Usage", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.route("**/api/copilot/status", (route) =>
    route.fulfill({ status: 503, json: { error: { code: "copilot_unavailable", message: "Caffold could not read the Copilot status." } } }),
  );
  await page.goto("/settings/copilot");
  const copilot = page.locator("caffold-settings-copilot-page");
  const alert = copilot.locator("caffold-settings-alert.settings-copilot-message");
  await expect(alert).toHaveText("Caffold could not read the Copilot status.");

  const [above, below] = await gapsAround(
    copilot.locator(".settings-content-section > header"),
    alert,
    copilot.locator('section[aria-labelledby="copilot-usage"]'),
  );
  expect(Math.abs(above - below)).toBeLessThanOrEqual(0.5);
});

test("reports a Copilot restart below Runtime, as an alert when it fails and as text when it succeeds", { tag: "@server-changes" }, async ({
  page,
}) => {
  let refuse = true;
  await page.route("**/api/copilot/status", (route) => route.fulfill({ json: copilotSettings }));
  await page.route("**/api/copilot/restart", (route) =>
    refuse
      ? route.fulfill({
          status: 409,
          json: { error: { code: "copilot_runtime_busy", message: "Wait for the current Copilot runtime operation to finish." } },
        })
      : route.fulfill({ json: copilotSettings }),
  );
  await page.goto("/settings/copilot");
  const copilot = page.locator("caffold-settings-copilot-page");
  const runtime = copilot.locator("caffold-settings-runtime");
  const restart = async () => {
    await copilot.getByRole("button", { name: "Restart runtime" }).click();
    await formDialog(page).getByRole("button", { name: "Restart Copilot", exact: true }).click();
  };

  await restart();
  await expect(runtime.locator("caffold-settings-alert")).toHaveText("Wait for the current Copilot runtime operation to finish.");
  await expect(copilot.locator(".settings-copilot-message")).toBeHidden();

  refuse = false;
  await restart();
  const done = runtime.locator("p.settings-runtime-message");
  await expect(done).toHaveText("Copilot runner restarted.");
  await expect(runtime.locator("caffold-settings-alert")).toHaveCount(0);
  expect(await colorOf(done)).toBe(await tokenValue(page, "color", "--success"));
});

test("colors Copilot's own reasons red under the values they explain", { tag: "@server-steady" }, async ({ page }) => {
  await page.route("**/api/copilot/status", (route) =>
    route.fulfill({
      json: {
        ...copilotSettings,
        error: "Sign in to GitHub with copilot login.",
        usage: { ...copilotSettings.usage, errors: ["Copilot did not report this account's allowance."] },
      },
    }),
  );
  await page.goto("/settings/copilot");
  const copilot = page.locator("caffold-settings-copilot-page");
  const signIn = copilot.locator('section[aria-labelledby="copilot-agent"] .settings-copilot-problem');
  const allowance = copilot.locator('section[aria-labelledby="copilot-usage"] .settings-copilot-problem');
  await expect(signIn).toHaveText("Sign in to GitHub with copilot login.");
  await expect(allowance).toHaveText("Copilot did not report this account's allowance.");
  const danger = await tokenValue(page, "color", "--danger");
  expect([await colorOf(signIn), await colorOf(allowance)]).toEqual([danger, danger]);
});

function antigravityStatus() {
  return {
    runtime: { restarting: false, running: true, pid: 4301, version: "0.7.2", sessions: 2, idleTimeoutSecs: 600, error: null },
    installation: {
      ready: true,
      version: "1.5.23",
      minimumVersion: "1.5.23",
      installed: true,
      executable: "/Users/server/.local/bin/agy",
      error: null,
    },
    auth: { verified: null },
    usage: { windows: [], error: null },
    refreshing: false,
    modelsAvailable: false,
    modelsError: null,
  };
}

test("stands Antigravity's unreadable status below the description, a section gap from Usage", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.route("**/api/antigravity/**", (route) =>
    route.fulfill({ status: 503, json: { error: { message: "Antigravity inspection is unavailable." } } }),
  );
  await page.goto("/settings/antigravity");
  const owner = page.locator("caffold-settings-antigravity-page");
  const alert = owner.locator("caffold-settings-alert.settings-antigravity-message");
  await expect(alert).toHaveText("Antigravity inspection is unavailable.");

  const [above, below] = await gapsAround(
    owner.locator(".settings-content-section > header"),
    alert,
    owner.locator('section[aria-labelledby="agy-usage-title"]'),
  );
  expect(Math.abs(above - below)).toBeLessThanOrEqual(0.5);
});

test("shows an Antigravity restart that failed as an alert below Runtime", { tag: "@server-steady" }, async ({ page }) => {
  await page.route("**/api/antigravity/**", (route) =>
    new URL(route.request().url()).pathname.endsWith("/restart")
      ? route.fulfill({
          status: 409,
          json: { error: { code: "antigravity_action_failed", message: "wait for the Settings refresh to finish" } },
        })
      : route.fulfill({ json: antigravityStatus() }),
  );
  await page.goto("/settings/antigravity");
  const owner = page.locator("caffold-settings-antigravity-page");
  const restart = owner.getByRole("button", { name: "Restart runtime" });
  await expect(restart).toBeEnabled();
  await restart.click();
  await formDialog(page, { name: "Restart Antigravity runtime?" }).getByRole("button", { name: "Restart Antigravity" }).click();

  await expect(owner.locator("caffold-settings-runtime caffold-settings-alert")).toHaveText("wait for the Settings refresh to finish");
  await expect(owner.locator(".settings-antigravity-message")).toBeHidden();
});

test("shows a Notifications request that failed as an alert below the status", { tag: "@server-steady" }, async ({ page }) => {
  await page.route("**/api/push/installations**", (route) =>
    route.fulfill({
      status: 500,
      json: { error: { code: "push_unavailable", message: "Caffold could not read this browser's notification state." } },
    }),
  );
  await page.goto("/settings/notifications");
  await expect(
    page.locator("caffold-settings-notifications-page caffold-settings-alert.settings-notification-message"),
  ).toHaveText("Caffold could not read this browser's notification state.");
});

test("shows a Whisper download that failed as an alert", { tag: "@server-steady" }, async ({ page }) => {
  await page.route("**/api/voice/settings", (route) =>
    route.fulfill({
      json: {
        selected: "whisper",
        whisper: {
          model: "large-v3-turbo",
          bytes: 1_624_555_275,
          installed: false,
          downloading: false,
          downloadError: "The model download failed checksum verification.",
        },
        openai: { model: "gpt-transcribe", keyConfigured: false },
        gemini: { model: "gemini-transcribe-1", keyConfigured: false },
        grok: { model: "grok-voice-transcribe-2.0", keyConfigured: false },
        keywords: [],
      },
    }),
  );
  await page.goto("/settings/voice");
  await expect(
    page.locator("caffold-settings-voice-page caffold-settings-alert.settings-voice-download-error"),
  ).toHaveText("The model download failed checksum verification.");
});

test("lists the font files Fonts refused inside one alert", { tag: "@server-steady" }, async ({ page }) => {
  const operator = {
    id: "upload-0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
    name: "Operator Mono",
    roles: ["code"],
    variable: false,
    missing: "bold",
    bytes: 71_680,
  };
  let fonts = { presets: [], uploads: [] };
  await page.route("**/api/fonts", (route) => route.fulfill({ json: fonts }));
  await page.route("**/api/fonts/uploads", (route) => {
    if (route.request().postDataBuffer().toString() === "italic") {
      return route.fulfill({ status: 422, json: { error: { code: "font_italic", message: "Italic fonts are not used." } } });
    }
    fonts = { presets: [], uploads: [operator] };
    return route.fulfill({ json: { font: operator, fonts } });
  });

  await page.goto("/settings/fonts");
  const settings = page.locator("caffold-settings-fonts-page");
  const chooser = page.waitForEvent("filechooser");
  await settings.getByRole("button", { name: "Upload fonts" }).click();
  await (await chooser).setFiles([
    { name: "OperatorMono-Regular.ttf", mimeType: "font/ttf", buffer: Buffer.from("regular") },
    { name: "OperatorMono-Italic.ttf", mimeType: "font/ttf", buffer: Buffer.from("italic") },
  ]);

  const alert = settings.locator("caffold-settings-alert.settings-fonts-rejected");
  await expect(alert).toHaveText("OperatorMono-Italic.ttf — Italic fonts are not used.");
  await expect(alert.locator("li")).toHaveCount(1);
});
