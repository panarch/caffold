import { expect, test } from "@playwright/test";
import { activateActionHint, workspaceTargets } from "./support/action-hints.js";
import { installBrowserDefaults } from "./support/browser-defaults.js";
import { setPageDisplayLocale } from "./support/display-locale.js";
import { formDialog } from "./support/form-dialog.js";
import { providerRow, providerStatus } from "./support/provider-list.js";
import { mockAgentModels } from "./support/task-fixtures.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
  await mockAgentModels(page);
});

async function installDecisionModelSettings(page, overrides = {}) {
  const state = {
    selected: "jev",
    criteria: "",
    jev: { keyConfigured: false },
    openai: { keyConfigured: false },
    ...overrides,
  };
  const requests = [];
  const settings = () => structuredClone(state);

  await page.route("**/api/decision-model/settings", (route) =>
    route.fulfill({ json: settings() }),
  );
  await page.route("**/api/decision-model/provider", (route) => {
    const body = route.request().postDataJSON();
    requests.push(["provider", body]);
    state.selected = body.provider;
    return route.fulfill({ json: settings() });
  });
  await page.route("**/api/decision-model/criteria", (route) => {
    const body = route.request().postDataJSON();
    requests.push(["criteria", body]);
    state.criteria = body.criteria;
    return route.fulfill({ json: settings() });
  });
  await page.route("**/api/decision-model/keys/*", (route) => {
    const request = route.request();
    const provider = new URL(request.url()).pathname.split("/").at(-1);
    const saved = request.method() === "PUT";
    requests.push([request.method(), provider, saved ? request.postDataJSON() : null]);
    state[provider] = { keyConfigured: saved };
    return route.fulfill({ json: { ...settings(), keyProblem: null } });
  });
  return { state, requests };
}

function settingsPage(page) {
  return page.locator("caffold-settings-decision-model-page");
}

test("chooses a model, keeps a key for each, and never shows a key again", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { requests } = await installDecisionModelSettings(page);

  await page.goto("/settings/decision-model");
  const decisionModel = settingsPage(page);
  await expect(
    page.getByRole("heading", { level: 1, name: "Approval Model" }),
  ).toBeVisible();
  await expect(decisionModel.getByRole("radio", { name: /Jev/ })).toBeChecked();
  await expect(providerRow(decisionModel, "jev")).toContainText("TypeSafe · Add a key to use it");
  await expect(providerStatus(decisionModel, "openai")).toHaveText("No key");

  await decisionModel.getByRole("radio", { name: /OpenAI/ }).click();
  await expect(decisionModel.getByRole("radio", { name: /OpenAI/ })).toBeChecked();
  await expect(providerStatus(decisionModel, "jev")).toHaveText("No key");

  await providerRow(decisionModel, "openai").getByRole("button").click();
  const openai = formDialog(page, { name: "OpenAI API key" });
  await expect(openai).toContainText("This key is used only for the Approval Model.");
  await openai.getByLabel("API key", { exact: true }).fill("sk-e2e-secret");
  await openai.getByRole("button", { name: "Save" }).click();
  await expect(openai).toBeHidden();
  await expect(providerStatus(decisionModel, "openai")).toHaveText("Key saved");
  await expect(providerStatus(decisionModel, "jev")).toHaveText("No key");

  await providerRow(decisionModel, "jev").getByRole("button").click();
  const jev = formDialog(page, { name: "Jev API key" });
  await jev.getByLabel("API key", { exact: true }).fill("ts-e2e-secret");
  await jev.getByRole("button", { name: "Save" }).click();
  await expect(jev).toBeHidden();
  await expect(providerStatus(decisionModel, "jev")).toHaveText("Key saved");
  await expect(decisionModel).not.toContainText("e2e-secret");

  await decisionModel.getByRole("button", { name: "OpenAI: Manage key" }).click();
  await decisionModel.getByRole("button", { name: "Remove key" }).click();
  const confirm = formDialog(page, { name: "Remove the OpenAI API key?" });
  await expect(confirm).toContainText(
    "The approval model cannot decide permission requests until you add a new key.",
  );
  await confirm.getByRole("button", { name: "Remove" }).click();
  await expect(confirm).toBeHidden();
  await expect(providerStatus(decisionModel, "openai")).toHaveText("Add a key to use it");
  await expect(providerStatus(decisionModel, "jev")).toHaveText("Key saved");

  await decisionModel.getByLabel("Extra rules").fill("Reading inside the worktree is allowed.");
  await decisionModel.getByRole("button", { name: "Save extra rules" }).click();
  await expect(decisionModel.getByLabel("Extra rules")).toHaveValue(
    "Reading inside the worktree is allowed.",
  );
  // The field held the rules before the click, so only the request itself
  // says the save went out.
  await expect.poll(() => requests).toEqual([
    ["provider", { provider: "openai" }],
    ["PUT", "openai", { key: "sk-e2e-secret" }],
    ["PUT", "jev", { key: "ts-e2e-secret" }],
    ["DELETE", "openai", null],
    ["criteria", { criteria: "Reading inside the worktree is allowed." }],
  ]);

  await setPageDisplayLocale(page, "ko");
  await expect(page.getByRole("heading", { level: 1, name: "권한 승인 모델" })).toBeVisible();
});

test("extra rules follow the saved and edited text direction in an Arabic interface", { tag: "@server-steady" }, async ({ page }) => {
  await installDecisionModelSettings(page, { criteria: "Review the diff first." });
  await page.route("**/api/server/settings", (route) => route.fulfill({
    json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ar" },
  }));
  await page.goto("/settings/decision-model");

  const rules = settingsPage(page).locator('textarea[name="criteria"]');
  await expect(settingsPage(page)).toHaveCSS("direction", "rtl");
  await expect(rules).toHaveValue("Review the diff first.");
  await expect(rules).toHaveCSS("direction", "ltr");
  await rules.fill("راجع التغييرات أولًا.");
  await expect(rules).toHaveCSS("direction", "rtl");

  await rules.fill("");
  await expect(rules).not.toHaveAttribute("dir", "auto");
  await expect(rules).toHaveCSS("direction", "rtl");
  await expect(rules).toBeFocused();
});

test("Action Hints focus the rules, and Escape leaves them", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installDecisionModelSettings(page);

  await page.goto("/settings/decision-model");
  const rules = settingsPage(page).getByLabel("Extra rules");
  await expect(rules).toBeEnabled();
  await rules.scrollIntoViewIfNeeded();

  await activateActionHint(page, /Focus Extra rules$/);
  await expect(rules).toBeFocused();
  await page.keyboard.type("Allow reads.");
  await expect(rules).toHaveValue("Allow reads.");
  await page.keyboard.press("Escape");
  const pane = page.locator(".settings-workspace-detail-pane");
  await expect(pane).toBeFocused();
  expect(await pane.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
  await expect(pane).toHaveCSS("outline-style", "none");
  await expect(rules).toHaveValue("Allow reads.");
});

test("a saved key that could not be checked keeps its dialog open with the reason", { tag: "@server-steady" }, async ({
  page,
}) => {
  const { state } = await installDecisionModelSettings(page, { selected: "openai" });
  await page.route("**/api/decision-model/keys/openai", (route) => {
    if (route.request().postDataJSON().key !== "sk-e2e-wrong") return route.fallback();
    state.openai = { keyConfigured: true };
    return route.fulfill({
      json: { ...state, keyProblem: "OpenAI rejected the API key." },
    });
  });

  await page.goto("/settings/decision-model");
  const decisionModel = settingsPage(page);
  await providerRow(decisionModel, "openai").getByRole("button").click();
  const dialog = formDialog(page, { name: "OpenAI API key" });
  await dialog.getByLabel("API key", { exact: true }).fill("sk-e2e-wrong");
  await dialog.getByRole("button", { name: "Save" }).click();

  await expect(dialog.getByRole("alert")).toHaveText(
    "The key was saved, but it could not be checked. OpenAI rejected the API key.",
  );
  await expect(providerStatus(decisionModel, "openai")).toHaveText("Key saved");
  const replacement = dialog.getByLabel("New API key", { exact: true });
  await expect(replacement).toHaveValue("");

  await replacement.fill("sk-e2e-right");
  await dialog.getByRole("button", { name: "Replace" }).click();
  await expect(dialog).toBeHidden();
  await expect(decisionModel.getByRole("alert")).toBeHidden();
});

test("rules the server refuses are reported between them and Save without losing what was typed", { tag: ["@desktop", "@phone"] }, async ({
  page,
}) => {
  await installDecisionModelSettings(page);
  await page.route("**/api/decision-model/criteria", (route) =>
    route.fulfill({
      status: 400,
      json: {
        error: {
          code: "decision_model_criteria_too_long",
          message: "The rules are too long.",
        },
      },
    }),
  );

  await page.goto("/settings/decision-model");
  const decisionModel = settingsPage(page);
  const rules = decisionModel.getByLabel("Extra rules");
  // Long enough that the field stops growing and scrolls inside.
  const typed = Array.from(
    { length: 60 },
    (_, index) => `Rule ${index + 1}: far too much judgement.`,
  ).join("\n");
  await rules.fill(typed);
  expect(
    await rules.evaluate((field) => field.scrollHeight > field.clientHeight),
  ).toBe(true);
  const save = decisionModel.getByRole("button", { name: "Save extra rules" });
  await save.scrollIntoViewIfNeeded();
  await save.click();

  const reason = decisionModel
    .locator(".settings-decision-model-criteria")
    .getByRole("alert");
  await expect(reason).toHaveText("The rules are too long.");
  await expect(reason).toBeInViewport();
  const [rulesBox, reasonBox, saveBox] = await Promise.all([
    rules.boundingBox(),
    reason.boundingBox(),
    save.boundingBox(),
  ]);
  expect(reasonBox.y).toBeGreaterThanOrEqual(rulesBox.y + rulesBox.height);
  expect(reasonBox.y + reasonBox.height).toBeLessThanOrEqual(saveBox.y);
  await expect(decisionModel.locator(".settings-decision-model-message")).toBeHidden();
  await expect(rules).toHaveValue(typed);
  await expect(decisionModel.getByRole("button", { name: "Retry" })).toBeHidden();
});

test("unreadable settings offer a retry instead of an empty page", { tag: "@server-changes" }, async ({
  page,
}) => {
  let attempts = 0;
  await page.route("**/api/decision-model/settings", (route) => {
    attempts += 1;
    if (attempts === 1) {
      return route.fulfill({
        status: 500,
        json: {
          error: {
            code: "decision_model_settings_unavailable",
            message: "Caffold could not read its approval model settings.",
          },
        },
      });
    }
    return route.fulfill({
      json: {
        selected: "jev",
        criteria: "Allow reads.",
        jev: { keyConfigured: false },
        openai: { keyConfigured: false },
      },
    });
  });

  await page.goto("/settings/decision-model");
  const decisionModel = settingsPage(page);
  const retry = decisionModel.getByRole("button", { name: "Retry" });
  await expect(decisionModel.locator(".settings-decision-model-message")).toHaveText(
    "Caffold could not read its approval model settings.",
  );
  await expect(retry).toBeVisible();

  await retry.click();

  await expect(retry).toBeHidden();
  await expect(decisionModel.getByLabel("Extra rules")).toHaveValue("Allow reads.");
});

test("the page holds its own width on a phone", { tag: "@phone" }, async ({
  page,
}) => {
  await installDecisionModelSettings(page, {
    criteria: "A fairly long rule that a person wrote about what an agent may do.",
    jev: { keyConfigured: true },
  });

  await page.goto("/settings/decision-model");
  await expect(providerStatus(settingsPage(page), "jev")).toHaveText("Key saved");

  const overflow = await settingsPage(page)
    .locator(".settings-content-scroll")
    .evaluate((scrollport) => scrollport.scrollWidth - scrollport.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test("offers the choice, key, and rules controls it shows as Action Hints", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installDecisionModelSettings(page, {
    jev: { keyConfigured: true },
  });

  await page.goto("/settings/decision-model");
  await expect(providerStatus(settingsPage(page), "jev")).toHaveText("Key saved");

  await expect.poll(() => workspaceTargets(page, "settings:decision-model:")).toEqual([
    ["criteria", "Focus Extra rules"],
    ["save-criteria", "Save the extra rules"],
    ["action:jev", "Jev: Manage key"],
    ["provider:openai", "Use OpenAI for permission decisions"],
    ["action:openai", "OpenAI: Add key"],
  ]);
});
