import { expect, test } from "@playwright/test";
import {
  actionHintDialog,
  activateActionHint,
  activateActionHintIntoPopover,
  popoverActionHintDialog,
} from "./support/action-hints.js";
import { installBrowserDefaults } from "./support/browser-defaults.js";
import { formDialog, formDialogWindow } from "./support/form-dialog.js";
import { providerRow, providerStatus } from "./support/provider-list.js";
import { mockAgentModels } from "./support/task-fixtures.js";
import { installVoiceSettings } from "./support/voice-settings.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
  await mockAgentModels(page);
});

test("a row chooses its provider and its button only manages the key", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { requests } = await installVoiceSettings(page, { openai: true });

  await page.goto("/settings/voice");
  const voicePage = page.locator("caffold-settings-voice-page");
  const whisper = voicePage.getByRole("radio", { name: /^Whisper/ });
  await expect(whisper).toBeChecked();

  const manage = voicePage.getByRole("button", { name: "OpenAI: Manage key" });
  const dialog = formDialog(page, { name: "OpenAI API key" });
  const confirm = formDialog(page, { name: "Remove the OpenAI API key?" });
  for (const [item, opened] of [["Replace key", dialog], ["Remove key", confirm]]) {
    await manage.click();
    await voicePage.getByRole("button", { name: item }).click();
    await expect(opened).toBeVisible();
    await expect(opened).not.toContainText("stops working");
    await opened.getByRole("button", { name: "Cancel" }).click();
    await expect(opened).toBeHidden();
    await expect(manage).toBeFocused();
  }
  await expect(providerStatus(voicePage, "openai")).toHaveText("Key saved");
  await expect(whisper).toBeChecked();
  expect(requests).toEqual([]);

  await providerStatus(voicePage, "gemini").click();
  await expect(voicePage.getByRole("radio", { name: /^Gemini/ })).toBeChecked();
  await expect(dialog).toBeHidden();
  await voicePage.getByRole("radio", { name: /^Gemini/ }).press("ArrowDown");
  await expect(voicePage.getByRole("radio", { name: /^Grok/ })).toBeChecked();
  expect(requests).toEqual([
    ["provider", { provider: "gemini" }],
    ["provider", { provider: "grok" }],
  ]);
});

test("keeps a long model name inside its row and the button's icon alone where the rows are narrow", { tag: ["@desktop", "@phone"] }, async ({
  page,
}) => {
  await installVoiceSettings(page, { selected: "grok" });

  await page.goto("/settings/voice");
  const voicePage = page.locator("caffold-settings-voice-page");
  const grok = providerRow(voicePage, "grok");
  await expect(grok).toContainText("grok-voice-transcribe-2.0 · Add a key to use it");
  const overflow = await voicePage
    .locator(".settings-content-scroll")
    .evaluate((scrollport) => scrollport.scrollWidth - scrollport.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  const add = voicePage.getByRole("button", { name: "Grok: Add key" });
  const [row, copy, button] = await Promise.all([
    grok.boundingBox(),
    grok.locator(".copy").boundingBox(),
    add.boundingBox(),
  ]);
  expect(copy.x + copy.width).toBeLessThanOrEqual(button.x);
  expect(button.x + button.width).toBeLessThan(row.x + row.width);

  const rem = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).fontSize));
  const label = add.getByText("Add key");
  if (row.width <= 34 * rem) {
    await expect(label).toBeHidden();
    expect(button.width).toBeCloseTo(button.height, 0);
  } else {
    await expect(label).toBeVisible();
  }
});

test("Action Hints open a provider's key dialog and work inside it", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installVoiceSettings(page);

  await page.goto("/settings/voice");
  const voicePage = page.locator("caffold-settings-voice-page");
  const add = voicePage.getByRole("button", { name: "OpenAI: Add key" });
  await expect(add).toBeEnabled();
  await activateActionHint(page, /OpenAI: Add key$/);
  const dialog = formDialog(page, { name: "OpenAI API key" });
  const key = dialog.getByLabel("API key", { exact: true });
  await expect(key).toBeFocused();

  await dialog.getByRole("button", { name: "Cancel" }).focus();
  await page.keyboard.press("f");
  const badge = actionHintDialog(page).getByLabel(/API key$/);
  await page.keyboard.type((await badge.getAttribute("data-action-hint-code")).toLowerCase());
  await expect(key).toBeFocused();

  // The first Escape ends the typing, the next closes the dialog.
  await page.keyboard.press("Escape");
  await expect(key).not.toBeFocused();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(add).toBeFocused();
});

test("Action Hints go on into a saved key's menu, and Escape leaves it", { tag: ["@server-steady", "@webkit"] }, async ({
  page,
}) => {
  await installVoiceSettings(page, { selected: "openai", openai: true });

  await page.goto("/settings/voice");
  const voicePage = page.locator("caffold-settings-voice-page");
  const manage = voicePage.getByRole("button", { name: "OpenAI: Manage key" });
  const menu = providerRow(voicePage, "openai").locator(":popover-open");
  await activateActionHintIntoPopover(page, /OpenAI: Manage key$/);
  await expect(menu.locator("> button")).toHaveText(["Replace key", "Remove key"]);
  const badge = popoverActionHintDialog(page).getByLabel(/ — Remove key$/);
  await page.keyboard.type((await badge.getAttribute("data-action-hint-code")).toLowerCase());
  await expect(menu).toHaveCount(0);
  const confirm = formDialog(page, { name: "Remove the OpenAI API key?" });
  await expect(confirm).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(confirm).toBeHidden();
  await expect(manage).toBeFocused();

  await manage.press("Enter");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(manage).toBeFocused();
});

test("a key being saved keeps its dialog open until the server answers", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installVoiceSettings(page);
  const answer = Promise.withResolvers();
  await page.route("**/api/voice/keys/openai", async (route) => {
    await answer.promise;
    await route.fallback();
  });

  await page.goto("/settings/voice");
  const voicePage = page.locator("caffold-settings-voice-page");
  await voicePage.getByRole("button", { name: "OpenAI: Add key" }).click();
  const dialog = formDialog(page, { name: "OpenAI API key" });
  const key = dialog.getByLabel("API key", { exact: true });
  await key.fill("sk-e2e-secret");
  await key.press("Enter");
  await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await expect(key).not.toBeEditable();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(formDialogWindow(dialog)).toHaveJSProperty("open", true);
  await expect(key).toHaveValue("sk-e2e-secret");

  answer.resolve();
  await expect(dialog).toBeHidden();
  await expect(providerStatus(voicePage, "openai")).toHaveText("Key saved");
});

test("a key that could not be removed keeps its dialog open with the reason", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installVoiceSettings(page, { selected: "openai", openai: true });
  await page.route("**/api/voice/keys/openai", (route) =>
    route.fulfill({
      status: 500,
      json: {
        error: {
          code: "voice_settings_write_failed",
          message: "Caffold's voice service encountered an internal error.",
        },
      },
    }),
    { times: 1 },
  );

  await page.goto("/settings/voice");
  const voicePage = page.locator("caffold-settings-voice-page");
  await voicePage.getByRole("button", { name: "OpenAI: Manage key" }).click();
  await voicePage.getByRole("button", { name: "Remove key" }).click();
  const confirm = formDialog(page, { name: "Remove the OpenAI API key?" });
  const remove = confirm.getByRole("button", { name: "Remove" });
  await remove.click();
  await expect(confirm.getByRole("alert")).toHaveText(
    "Caffold's voice service encountered an internal error.",
  );
  await expect(providerStatus(voicePage, "openai")).toHaveText("Key saved");

  await remove.click();
  await expect(confirm).toBeHidden();
  await expect(providerStatus(voicePage, "openai")).toHaveText("Add a key to use it");
});
