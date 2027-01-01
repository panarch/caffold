import { expect, test } from "@playwright/test";
import { activateActionHint, workspaceTargets } from "./support/action-hints.js";
import { installBrowserDefaults } from "./support/browser-defaults.js";
import { formDialog } from "./support/form-dialog.js";
import { providerRow, providerStatus } from "./support/provider-list.js";
import { mockAgentModels } from "./support/task-fixtures.js";
import { installVoiceSettings } from "./support/voice-settings.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
  await mockAgentModels(page);
});

test("leaving Settings pauses download polling and closes the key dialog with what was typed in it", { tag: "@server-steady" }, async ({ page }) => {
  await installVoiceSettings(page, { downloading: true });
  let reads = 0;
  await page.route("**/api/voice/settings", async route => {
    reads += 1;
    await route.fallback();
  });

  await page.clock.install();
  await page.goto("/settings/voice");
  const voice = page.locator("caffold-settings-voice-page");
  const manage = providerRow(voice, "openai").getByRole("button");
  const navigation = page.locator("caffold-task-workspace-navigation");
  const settingsTab = navigation.locator('button[data-workspace-mode="settings"]');
  await expect(manage).toBeEnabled();
  await navigation.locator('button[data-workspace-mode="tasks"]').click();
  await settingsTab.click();
  await manage.click();
  const dialog = formDialog(page, { name: "OpenAI API key" });
  const key = dialog.getByLabel("API key", { exact: true });
  await key.fill("unsaved-test-key");

  await page.goBack();
  await expect(voice).toBeHidden();
  await expect(dialog).toBeHidden();
  const away = reads;
  await page.clock.runFor(60_000);
  expect(reads).toBe(away);

  await settingsTab.click();
  await manage.click();
  await expect(key).toHaveValue("");
  await expect.poll(() => reads).toBe(away + 1);
  await page.clock.runFor(2_000);
  await expect.poll(() => reads).toBeGreaterThan(away + 1);
});

test("adds, replaces, and removes an API key in a dialog for each without showing it again", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { requests } = await installVoiceSettings(page);

  await page.goto("/settings/voice");
  const voicePage = page.locator("caffold-settings-voice-page");
  await expect(
    page.getByRole("heading", { level: 1, name: "Voice Input" }),
  ).toBeVisible();
  await expect(voicePage.getByRole("radio", { name: /^Whisper/ })).toBeChecked();

  const status = providerStatus(voicePage, "openai");
  await expect(providerRow(voicePage, "openai")).toContainText("gpt-transcribe · No key");
  const openaiChoice = voicePage.getByRole("radio", { name: /^OpenAI/ });
  await openaiChoice.click();
  await expect(openaiChoice).toBeChecked();
  await expect(status).toHaveText("Add a key to use it");

  const add = voicePage.getByRole("button", { name: "OpenAI: Add key" });
  await add.click();
  const dialog = formDialog(page, { name: "OpenAI API key" });
  await expect(dialog).toContainText("This key is used only for Voice Input.");
  const first = dialog.getByLabel("API key", { exact: true });
  await expect(first).toBeFocused();
  await expect(first).toHaveAttribute("type", "password");
  await first.fill("sk-e2e-first-secret");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await expect(status).toHaveText("Key saved");

  const manage = voicePage.getByRole("button", { name: "OpenAI: Manage key" });
  await expect(manage).toBeFocused();
  await manage.click();
  await voicePage.getByRole("button", { name: "Replace key" }).click();
  await expect(dialog).toContainText("This key is used only for Voice Input.");
  const replacement = dialog.getByLabel("New API key", { exact: true });
  await expect(replacement).toHaveValue("");
  await replacement.fill("sk-e2e-second-secret");
  await replacement.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(status).toHaveText("Key saved");
  await expect(voicePage).not.toContainText("sk-e2e");

  await manage.click();
  await voicePage.getByRole("button", { name: "Remove key" }).click();
  const confirm = formDialog(page, { name: "Remove the OpenAI API key?" });
  await expect(confirm).toContainText("Voice input stops working until you add a new key.");
  await confirm.getByRole("button", { name: "Remove" }).click();
  await expect(confirm).toBeHidden();
  await expect(status).toHaveText("Add a key to use it");
  await expect(add).toBeFocused();
  await expect(openaiChoice).toBeChecked();
  expect(requests).toEqual([
    ["provider", { provider: "openai" }],
    ["PUT", "openai", { key: "sk-e2e-first-secret" }],
    ["PUT", "openai", { key: "sk-e2e-second-secret" }],
    ["DELETE", "openai", null],
  ]);
});

test("starts, cancels, and deletes the Whisper model from the server's download state", { tag: "@server-changes" }, async ({
  page,
}) => {
  const { state, requests } = await installVoiceSettings(page);

  await page.goto("/settings/voice");
  const whisper = providerRow(page.locator("caffold-settings-voice-page"), "whisper");
  const status = whisper.locator(".status");
  const download = whisper.getByRole("button", { name: "Whisper: Download" });
  const cancel = whisper.getByRole("button", { name: "Whisper: Cancel download" });
  const remove = whisper.getByRole("button", { name: "Whisper: Delete model" });
  await expect(whisper).toContainText("large-v3-turbo · Not downloaded (1.5 GB)");

  await download.click();
  await expect(status).toHaveText("Downloading (1.5 GB)");
  await cancel.click();
  await expect(status).toHaveText("Not downloaded (1.5 GB)");

  await download.click();
  await expect(cancel).toBeVisible();
  state.downloading = false;
  state.installed = true;
  await expect(status).toHaveText("Downloaded");

  await remove.click();
  const confirm = formDialog(page, { name: "Delete the Whisper model?" });
  await expect(confirm).toContainText("you will have to download 1.5 GB again");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();
  await expect(remove).toBeFocused();
  await expect(status).toHaveText("Downloaded");

  await remove.click();
  await confirm.getByRole("button", { name: "Delete model" }).click();
  await expect(status).toHaveText("Not downloaded (1.5 GB)");
  expect(requests).toEqual([
    ["download"],
    ["remove-model"],
    ["download"],
    ["remove-model"],
  ]);
});

test("retries settings that could not be loaded and then shows the last download failure", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installVoiceSettings(page, {
    downloadError: "The model download failed checksum verification.",
  });
  let loads = 0;
  await page.route("**/api/voice/settings", (route) => {
    loads += 1;
    if (loads === 1) {
      return route.fulfill({
        status: 500,
        json: {
          error: {
            code: "voice_settings_unavailable",
            message: "Caffold could not read its voice settings.",
          },
        },
      });
    }
    return route.fallback();
  });

  await page.goto("/settings/voice");
  const voicePage = page.locator("caffold-settings-voice-page");
  await expect(voicePage.getByRole("alert")).toContainText(
    "Caffold could not read its voice settings.",
  );
  await expect(voicePage.getByRole("radio", { name: /^Whisper/ })).toBeDisabled();
  for (const provider of ["whisper", "openai"]) {
    await expect(providerStatus(voicePage, provider)).toHaveText("—");
    await expect(providerRow(voicePage, provider).getByRole("button")).toHaveCount(0);
  }

  await voicePage.getByRole("button", { name: "Retry" }).click();
  await expect(voicePage.getByRole("button", { name: "Retry" })).toBeHidden();
  await expect(voicePage.getByRole("radio", { name: /^Whisper/ })).toBeEnabled();
  await expect(providerRow(voicePage, "whisper")).toContainText("large-v3-turbo");
  await expect(voicePage.locator(".settings-voice-download-error")).toHaveText(
    "The model download failed checksum verification.",
  );
});

test("keeps settings current after a rejected key but asks to retry after a failed provider change", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installVoiceSettings(page);
  await page.route("**/api/voice/keys/gemini", (route) =>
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
  await page.route("**/api/voice/provider", (route) =>
    route.fulfill({
      status: 500,
      json: {
        error: {
          code: "voice_settings_write_failed",
          message: "Caffold's voice service encountered an internal error.",
        },
      },
    }),
  );

  await page.goto("/settings/voice");
  const voicePage = page.locator("caffold-settings-voice-page");
  await expect(voicePage.getByRole("radio", { name: /^Whisper/ })).toBeChecked();

  await providerRow(voicePage, "gemini").getByRole("button").click();
  const dialog = formDialog(page, { name: "Gemini API key" });
  const key = dialog.getByLabel("API key", { exact: true });
  await key.fill("not a key");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "An API key can contain only visible ASCII characters.",
  );
  await expect(key).toBeEditable();
  await expect(key).toHaveValue("not a key");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(providerRow(voicePage, "gemini")).toContainText("gemini-transcribe-1 · No key");
  await expect(voicePage.getByRole("alert")).toBeHidden();
  await expect(voicePage.getByRole("button", { name: "Retry" })).toBeHidden();

  const geminiChoice = voicePage.getByRole("radio", { name: /^Gemini/ });
  await geminiChoice.click();
  await expect(voicePage.getByRole("alert")).toContainText(
    "Caffold's voice service encountered an internal error.",
  );
  await expect(voicePage.getByRole("radio", { name: /^Whisper/ })).toBeChecked();
  await expect(geminiChoice).not.toBeChecked();
  await expect(geminiChoice).toBeDisabled();
  await expect(voicePage.getByRole("button", { name: "Retry" })).toBeVisible();
});

test("saves the keyword lines as written and shows the list the server kept", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { requests } = await installVoiceSettings(page, {
    selected: "openai",
    openai: true,
    keywords: ["Caffold"],
  });

  await page.goto("/settings/voice");
  const voicePage = page.locator("caffold-settings-voice-page");
  const keywords = voicePage.getByLabel("Keywords", { exact: true });
  await expect(keywords).toHaveValue("Caffold");
  await expect(keywords).toHaveAccessibleDescription(
    "Names and terms OpenAI, Gemini, and Grok should listen for, one per line. Up to 100, each up to 50 characters.",
  );
  await expect(voicePage.getByText("Whisper does not use keywords.")).toBeHidden();

  await keywords.scrollIntoViewIfNeeded();
  await activateActionHint(page, /Focus Keywords$/);
  await expect(keywords).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.type("\n  .caffold \n\nGlueSQL\nCaffold");
  await voicePage.getByRole("button", { name: "Save keywords" }).click();

  await expect(keywords).toHaveValue("Caffold\n.caffold\nGlueSQL");
  expect(requests).toEqual([
    ["keywords", { keywords: ["Caffold", "  .caffold ", "", "GlueSQL", "Caffold"] }],
  ]);
});

test("keeps the typed keywords and names the reason between them and Save when the server refuses them", { tag: ["@desktop", "@phone"] }, async ({
  page,
}) => {
  await installVoiceSettings(page, { keywords: ["Caffold"] });
  await page.route("**/api/voice/keywords", (route) =>
    route.fulfill({
      status: 400,
      json: {
        error: {
          code: "invalid_voice_keywords",
          message: 'Keywords cannot contain <, >, or a line break: "<b>".',
        },
      },
    }),
  );

  await page.goto("/settings/voice");
  const voicePage = page.locator("caffold-settings-voice-page");
  const keywords = voicePage.getByLabel("Keywords", { exact: true });
  await expect(keywords).toHaveValue("Caffold");
  // Long enough that the field stops growing and scrolls inside.
  const typed = [
    ...Array.from({ length: 60 }, (_, index) => `term ${index + 1}`),
    "<b>",
  ].join("\n");
  await keywords.fill(typed);
  expect(
    await keywords.evaluate((field) => field.scrollHeight > field.clientHeight),
  ).toBe(true);
  const save = voicePage.getByRole("button", { name: "Save keywords" });
  await save.scrollIntoViewIfNeeded();
  await save.click();

  const reason = voicePage.locator(".settings-voice-keywords").getByRole("alert");
  await expect(reason).toHaveText(
    'Keywords cannot contain <, >, or a line break: "<b>".',
  );
  await expect(reason).toBeInViewport();
  const [fieldBox, reasonBox, saveBox] = await Promise.all([
    keywords.boundingBox(),
    reason.boundingBox(),
    save.boundingBox(),
  ]);
  expect(reasonBox.y).toBeGreaterThanOrEqual(fieldBox.y + fieldBox.height);
  expect(reasonBox.y + reasonBox.height).toBeLessThanOrEqual(saveBox.y);
  await expect(voicePage.locator(".settings-voice-message")).toBeHidden();
  await expect(keywords).toBeEnabled();
  await expect(keywords).toHaveValue(typed);
  await expect(voicePage.getByRole("button", { name: "Retry" })).toBeHidden();
});

test("says Whisper does not use keywords while it is chosen and keeps the list editable", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { requests } = await installVoiceSettings(page);

  await page.goto("/settings/voice");
  const voicePage = page.locator("caffold-settings-voice-page");
  await expect(voicePage.getByRole("radio", { name: /^Whisper/ })).toBeChecked();
  const keywords = voicePage.getByLabel("Keywords", { exact: true });
  const whisperNote = voicePage.getByText("Whisper does not use keywords.");
  await expect(whisperNote).toBeVisible();
  await expect(keywords).toHaveAccessibleDescription(
    /one per line\. .* Whisper does not use keywords\.$/,
  );

  await keywords.fill("Caffold");
  await voicePage.getByRole("button", { name: "Save keywords" }).click();
  await expect(keywords).toHaveValue("Caffold");

  await keywords.fill("Caffold\nGlueSQL");
  await voicePage.getByRole("radio", { name: /^Grok/ }).click();
  await expect(voicePage.getByRole("radio", { name: /^Grok/ })).toBeChecked();
  await expect(whisperNote).toBeHidden();
  await expect(keywords).toHaveValue("Caffold\nGlueSQL");
  expect(requests).toEqual([
    ["keywords", { keywords: ["Caffold"] }],
    ["provider", { provider: "grok" }],
  ]);
});

test("wraps a long download failure inside the page on narrow screens", { tag: ["@foldable", "@phone"] }, async ({
  page,
}) => {
  const failure =
    "The model download failed: error sending request for url (https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-large-v3-turbo.bin)";
  await installVoiceSettings(page, { downloadError: failure });

  await page.goto("/settings/voice");
  const voicePage = page.locator("caffold-settings-voice-page");
  await expect(
    voicePage.locator(".settings-voice-download-error"),
  ).toHaveText(failure);
  const layout = await voicePage
    .locator(".settings-content-scroll")
    .evaluate((scrollport) => ({
      overflow: scrollport.scrollWidth - scrollport.clientWidth,
      failureRight: scrollport
        .querySelector(".settings-voice-download-error")
        .getBoundingClientRect().right,
      scrollportRight: scrollport.getBoundingClientRect().right,
    }));
  expect(layout.overflow).toBeLessThanOrEqual(0);
  expect(layout.failureRight).toBeLessThanOrEqual(layout.scrollportRight);
});

test("keeps the keyword field, its note, and its button inside the page on narrow screens", { tag: ["@foldable", "@phone"] }, async ({
  page,
}) => {
  await installVoiceSettings(page, {
    keywords: ["Caffold", "a keyword that is exactly fifty characters long xx"],
  });

  await page.goto("/settings/voice");
  const voicePage = page.locator("caffold-settings-voice-page");
  const keywords = voicePage.getByLabel("Keywords", { exact: true });
  await expect(keywords).toHaveValue(/^Caffold\n/);
  const save = voicePage.getByRole("button", { name: "Save keywords" });
  await save.scrollIntoViewIfNeeded();
  await expect(save).toBeVisible();
  const layout = await voicePage
    .locator(".settings-content-scroll")
    .evaluate((scrollport) => {
      const right = (selector) =>
        scrollport.querySelector(selector).getBoundingClientRect().right;
      return {
        overflow: scrollport.scrollWidth - scrollport.clientWidth,
        scrollportRight: scrollport.getBoundingClientRect().right,
        fieldRight: right("#settings-voice-keywords"),
        noteRight: right("#settings-voice-keywords-note"),
        saveRight: right('.settings-voice-keywords button[type="submit"]'),
      };
    });
  expect(layout.overflow).toBeLessThanOrEqual(0);
  for (const edge of [layout.fieldRight, layout.noteRight, layout.saveRight]) {
    expect(edge).toBeLessThanOrEqual(layout.scrollportRight);
  }
});

test("offers each voice control it shows as an Action Hint", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installVoiceSettings(page, { installed: true, openai: true });

  await page.goto("/settings/voice");
  const voicePage = page.locator("caffold-settings-voice-page");
  await expect(voicePage.getByRole("radio", { name: /^Whisper/ })).toBeChecked();

  await expect.poll(() => workspaceTargets(page, "settings:voice:")).toEqual([
    ["keywords", "Focus Keywords"],
    ["save-keywords", "Save the keywords"],
    ["action:whisper", "Whisper: Delete model"],
    ["provider:openai", "Use OpenAI for voice input"],
    ["action:openai", "OpenAI: Manage key"],
    ["provider:gemini", "Use Gemini for voice input"],
    ["action:gemini", "Gemini: Add key"],
    ["provider:grok", "Use Grok for voice input"],
    ["action:grok", "Grok: Add key"],
  ]);
});
