import { expect, test } from "@playwright/test";
import {
  AGENT_CATALOG,
  AGENT_MODELS_ROUTE,
  fulfillAgentModels,
  installAgentCatalog,
} from "../support/agent-catalog-fixture.js";
import {
  TASK_PERMISSION_FIXTURE,
  installTaskApiFixture,
  taskDetailFixture,
} from "../support/task-api-fixture.js";
import {
  AGENT_MODELS_FIXTURE,
  captureReviewScreenshot,
  emitTaskDetailBootstrap,
} from "../support/task-fixtures.js";

// A closed picker shows a spinner only for a list still pending after this
// long; a quicker list is never seen loading.
const LOADING_DELAY_MS = 180;
const INSTALLED_AT = new Date("2026-01-01T00:00:00Z");
const PAUSED_AT = new Date("2026-01-01T00:01:00Z");

test("a model list that arrives before the delay is never seen loading", { tag: "@server-changes" }, async ({
  page,
}) => {
  const { models } = await installGatedTurnOptions(page);
  await page.goto("/tasks/new?cwd=src");
  const form = page.locator('.task-new-form[data-task-form="create"]');
  const { modelButton, spinner } = pickerLocators(form);
  await expect(modelButton).toHaveAttribute("aria-busy", "true");
  await expect(spinner).toHaveCount(1);
  await expect(spinner).toBeHidden();
  await expect(modelButton.locator(".task-model-name")).toHaveCount(0);

  models.resolve();
  await expect(modelButton).toContainText("5.6 Sol");
  await expect(modelButton).toContainText("low");
  await expect(modelButton).not.toHaveAttribute("aria-busy");

  await page.clock.runFor(LOADING_DELAY_MS);
  await expect(spinner).toHaveCount(0);
  await expect(modelButton).not.toHaveAttribute("aria-busy");
  await expect
    .poll(() => turnOptionsState(form))
    .toEqual(
      expect.objectContaining({
        modelsAnswered: true,
        modelFeedback: { timer: null, visible: false },
      }),
    );
});

test("a model list still pending after the delay earns a spinner without moving anything", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const { models } = await installGatedTurnOptions(page);
  await page.goto("/tasks/new?cwd=src");
  const form = page.locator('.task-new-form[data-task-form="create"]');
  const { modelButton, spinner, permissionPicker, permissionButton, send } =
    pickerLocators(form);
  await expect(spinner).toHaveCount(1);
  await expect(spinner).toBeHidden();
  await expect(modelButton).toHaveAccessibleDescription("Loading models");
  await expect(permissionPicker).toHaveAttribute("hidden", "");
  await expect(permissionPicker).toBeHidden();
  const deferred = {
    model: await modelButton.boundingBox(),
    send: await send.boundingBox(),
  };

  await page.clock.runFor(LOADING_DELAY_MS - 1);
  await expect(spinner).toBeHidden();
  await page.clock.runFor(1);
  await expect(spinner).toBeVisible();
  await expect(spinner).toHaveCSS("animation-name", "caffold-busy-spin");
  await expect(modelButton).toHaveAttribute("aria-busy", "true");
  await expect(modelButton).toHaveAttribute("aria-label", "Choose model");
  await expect(modelButton.locator(".task-model-name")).toHaveCount(0);
  await expect(permissionPicker).toBeHidden();
  expect(await modelButton.boundingBox()).toEqual(deferred.model);
  await captureReviewScreenshot(page, testInfo, "turn-options-model-loading");

  models.resolve();
  await expect(modelButton).toContainText("5.6 Sol");
  await expect(modelButton).toContainText("low");
  await expect(spinner).toHaveCount(0);
  await expect(modelButton).not.toHaveAttribute("aria-busy");
  await expect(modelButton).toHaveAttribute(
    "aria-label",
    "Choose model, reasoning, and speed",
  );
  await expect(permissionPicker).toBeVisible();
  await expect(permissionButton).toContainText("Auto review");
  await captureReviewScreenshot(page, testInfo, "turn-options-model-loaded");
  const settled = {
    model: await modelButton.boundingBox(),
    send: await send.boundingBox(),
  };
  expect(settled.model.x).toBe(deferred.model.x);
  expect(settled.model.height).toBe(deferred.model.height);
  expect(settled.model.width).toBeGreaterThan(deferred.model.width);
  expect(settled.send).toEqual(deferred.send);
});

test("a new Task offers the agents that answered while another is still on its way", { tag: "@server-changes" }, async ({
  page,
}) => {
  const copilot = await holdCopilotModels(page);
  await page.goto("/tasks/new?cwd=src");
  const form = page.locator('.task-new-form[data-task-form="create"]');
  const { modelButton, permissionButton, send } = pickerLocators(form);
  await expect(modelButton).toContainText("6 Astra");
  await expect(permissionButton).toContainText("Auto review");
  await form.getByRole("textbox", { name: "New task prompt" }).fill("Start without GitHub Copilot");
  await expect(send).toBeEnabled();

  await modelButton.click();
  const menu = form.locator(".task-model-popover");
  await expect(menu.locator(".task-provider-option")).toHaveText([
    "Codex", "Claude", "Grok", "GitHub Copilot",
  ]);
  const copilotOption = menu.locator('.task-provider-option[data-provider="copilot"]');
  await copilotOption.click();
  const models = menu.locator(".task-provider-models");
  await expect(models).toContainText("Loading models...");
  await expect(copilotOption).not.toHaveClass(/is-unavailable/);

  copilot.resolve((route) =>
    route.fulfill({
      json: { models: [], unavailable: "Copilot CLI did not answer in time.", installed: true },
    }),
  );
  await expect(copilotOption).toHaveClass(/is-unavailable/);
  await expect(copilotOption).toHaveAttribute(
    "title",
    "Models could not be loaded. Copilot CLI did not answer in time.",
  );
  await expect(models.locator(".task-model-note")).toHaveText(
    "Models could not be loaded. Copilot CLI did not answer in time.",
  );
  await expect(modelButton).toContainText("6 Astra");
});

test("a follow-up composer sends without waiting for another agent's list", { tag: "@server-changes" }, async ({
  page,
}) => {
  const copilot = await holdCopilotModels(page);
  const detail = await installFollowUpTask(page);
  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const form = followUpForm(page);
  const { modelButton, permissionButton, send } = pickerLocators(form);
  await expect(modelButton).toContainText("5.6 Sol");
  await expect(permissionButton).toContainText("Auto review");
  await form.getByRole("textbox", { name: "Follow-up prompt" }).fill("Continue without GitHub Copilot");
  await expect(send).toBeEnabled();
  copilot.resolve((route) => fulfillAgentModels(route, { json: AGENT_CATALOG }));
});

test("a follow-up composer asks for no mode list until its model is known", { tag: "@server-changes" }, async ({
  page,
}) => {
  const { models, permissions } = await installGatedTurnOptions(page, {
    gatePermissions: true,
  });
  const detail = await installFollowUpTask(page);
  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const form = followUpForm(page);
  const { modelButton, spinner, permissionPicker, permissionButton } =
    pickerLocators(form);
  await page.clock.runFor(LOADING_DELAY_MS);
  await expect(spinner).toBeVisible();
  await expect(permissionPicker).toBeHidden();
  // The modes on offer belong to a model, so there is nothing to ask for yet.
  expect(await turnOptionsState(form)).toEqual(
    expect.objectContaining({ modelsAnswered: false, permissionAsked: false }),
  );

  models.resolve();
  await expect(modelButton).toContainText("5.6 Sol");
  await expect
    .poll(() => turnOptionsState(form))
    .toEqual(expect.objectContaining({ modelsAnswered: true, permissionAsked: true }));
  permissions.resolve();
  await expect(permissionButton).toContainText("Auto review");
});

test("a first permission pill appears where it will stay and turns once its own list is late", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const { models, permissions } = await installGatedTurnOptions(page, {
    gatePermissions: true,
  });
  const detail = await installFollowUpTask(page);
  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const form = followUpForm(page);
  const {
    modelButton,
    permissionPicker,
    permissionButton,
    permissionSpinner,
    send,
  } = pickerLocators(form);
  await expect(permissionPicker).toBeHidden();

  models.resolve();
  await expect(modelButton).toContainText("5.6 Sol");
  await expect(permissionPicker).toBeVisible();
  await expect(permissionButton).toHaveClass(/is-deferred/);
  await expect(permissionSpinner).toBeHidden();
  await expect(permissionButton).toHaveAttribute("aria-busy", "true");
  await expect(permissionButton).toHaveAccessibleDescription(
    "Loading permission modes",
  );
  const appeared = {
    model: await modelButton.boundingBox(),
    permission: await permissionButton.boundingBox(),
    send: await send.boundingBox(),
  };

  await page.clock.runFor(LOADING_DELAY_MS);
  await expect(permissionSpinner).toBeVisible();
  await expect(permissionSpinner).toHaveCSS("animation-name", "caffold-busy-spin");
  await expect(permissionButton).not.toHaveClass(/is-deferred/);
  expect(await permissionButton.boundingBox()).toEqual(appeared.permission);
  await captureReviewScreenshot(
    page,
    testInfo,
    "turn-options-permission-loading",
  );

  permissions.resolve();
  await expect(permissionButton).toContainText("Auto review");
  await expect(permissionSpinner).toHaveCount(0);
  await expect(permissionButton).not.toHaveAttribute("aria-busy");
  const settled = {
    model: await modelButton.boundingBox(),
    permission: await permissionButton.boundingBox(),
    send: await send.boundingBox(),
  };
  expect(settled.model).toEqual(appeared.model);
  expect(settled.permission.x).toBe(appeared.permission.x);
  expect(settled.permission.height).toBe(appeared.permission.height);
  expect(settled.send).toEqual(appeared.send);
});

test("a mode list asked for again keeps the label it replaces until the delay", { tag: "@server-changes" }, async ({
  page,
}) => {
  const asked = Promise.withResolvers();
  const answered = Promise.withResolvers();
  await installPausedAgentCatalog(page, async ({ provider, modes, route }) => {
    if (provider === "claude") {
      asked.resolve();
      await answered.promise;
    }
    return route.fulfill({ json: modes });
  });
  await page.goto("/tasks/new?cwd=src");
  const form = page.locator('.task-new-form[data-task-form="create"]');
  const { modelButton, permissionButton, permissionSpinner, send } =
    pickerLocators(form);
  await expect(permissionButton).toContainText("Auto review");
  await form.getByRole("textbox", { name: "New task prompt" }).fill("Inspect the task");
  await expect(send).toBeEnabled();

  await modelButton.click();
  await form.locator('[data-turn-options-action="browse-provider"][data-provider="claude"]').click();
  await form.locator('.task-model-popover [data-model="opus[1m]"]').click();
  await asked.promise;
  await expect(send).toBeDisabled();
  await expect(permissionButton).toContainText("Auto review");
  await expect(permissionButton).toHaveAttribute("aria-busy", "true");

  await page.clock.runFor(LOADING_DELAY_MS - 1);
  await expect(permissionButton).toContainText("Auto review");
  await page.clock.runFor(1);
  await expect(permissionSpinner).toBeVisible();
  await expect(permissionButton).not.toContainText("Auto review");

  answered.resolve();
  await expect(permissionButton).toContainText("Automatic");
  await expect(permissionSpinner).toHaveCount(0);
  await expect(send).toBeEnabled();
});

test("a mode list that returns before the delay swaps the label without a spinner", { tag: "@server-changes" }, async ({
  page,
}) => {
  const answered = Promise.withResolvers();
  await installPausedAgentCatalog(page, async ({ provider, modes, route }) => {
    if (provider === "claude") {
      await answered.promise;
    }
    return route.fulfill({ json: modes });
  });
  await page.goto("/tasks/new?cwd=src");
  const form = page.locator('.task-new-form[data-task-form="create"]');
  const { modelButton, permissionButton, permissionSpinner } =
    pickerLocators(form);
  await expect(permissionButton).toContainText("Auto review");

  await modelButton.click();
  await form.locator('[data-turn-options-action="browse-provider"][data-provider="claude"]').click();
  await form.locator('.task-model-popover [data-model="opus[1m]"]').click();
  await expect(permissionButton).toHaveAttribute("aria-busy", "true");
  await page.clock.runFor(LOADING_DELAY_MS - 1);
  answered.resolve();
  await expect(permissionButton).toContainText("Automatic");

  await page.clock.runFor(1);
  await expect(permissionSpinner).toHaveCount(0);
  await expect(permissionButton).not.toHaveAttribute("aria-busy");
});

// The clock is paused before navigation so that the delay is measured from a
// request that starts while the composer mounts; pausing later would let the
// real clock pass the threshold first.
async function installGatedTurnOptions(page, { gatePermissions = false } = {}) {
  await page.clock.install({ time: INSTALLED_AT });
  await page.clock.pauseAt(PAUSED_AT);
  await installTaskApiFixture(page);
  const models = Promise.withResolvers();
  await page.unroute(AGENT_MODELS_ROUTE);
  await page.route(AGENT_MODELS_ROUTE, async (route) => {
    await models.promise;
    return fulfillAgentModels(route, { json: AGENT_MODELS_FIXTURE });
  });
  const permissions = Promise.withResolvers();
  if (gatePermissions) {
    await page.unroute("**/api/agent/permissions*");
    await page.route("**/api/agent/permissions*", async (route) => {
      await permissions.promise;
      return route.fulfill({ json: TASK_PERMISSION_FIXTURE });
    });
  }
  return { models, permissions };
}

async function installPausedAgentCatalog(page, answer) {
  await page.clock.install({ time: INSTALLED_AT });
  await page.clock.pauseAt(PAUSED_AT);
  await installTaskApiFixture(page);
  await installAgentCatalog(page, { answer });
}

// Answers every agent from the catalog except GitHub Copilot, whose request
// waits until the test hands over how to answer it.
async function holdCopilotModels(page) {
  await installTaskApiFixture(page);
  await installAgentCatalog(page);
  const copilot = Promise.withResolvers();
  await page.unroute(AGENT_MODELS_ROUTE);
  await page.route(AGENT_MODELS_ROUTE, async (route) => {
    if (new URL(route.request().url()).searchParams.get("provider") !== "copilot") {
      return fulfillAgentModels(route, { json: AGENT_CATALOG });
    }
    const answer = await copilot.promise;
    return answer(route);
  });
  return copilot;
}

async function installFollowUpTask(page) {
  const detail = taskDetailFixture({
    model: "gpt-5.6-sol",
    reasoningEffort: "low",
  });
  await page.route("**/api/tasks/thread-1", (route) =>
    route.fulfill({ json: detail }),
  );
  await page.route("**/api/tasks/thread-1/stream*", (route) =>
    route.fulfill({ contentType: "text/event-stream", body: ": ready\n\n" }),
  );
  return detail;
}

function followUpForm(page) {
  return page.locator(
    'caffold-task-detail:not([hidden]) caffold-task-composer:not([hidden]) .task-follow-up-form[data-task-form="follow-up"]',
  );
}

function pickerLocators(form) {
  const modelButton = form.getByRole("button", { name: /Choose model/ });
  const permissionButton = form.getByRole("button", {
    name: "Choose approval mode",
  });
  return {
    modelButton,
    spinner: modelButton.locator(".task-picker-spinner"),
    permissionPicker: form.locator(".task-permission-picker"),
    permissionButton,
    permissionSpinner: permissionButton.locator(".task-picker-spinner"),
    send: form.locator(".task-primary-action-button"),
  };
}

function turnOptionsState(form) {
  return form.evaluate((element) => {
    const turnOptions = element.querySelector("caffold-task-turn-options");
    return {
      modelsAnswered: turnOptions.agentLists.every((list) => list.answer !== null),
      permissionAsked: Boolean(
        turnOptions.permissionRequest || turnOptions.permissionList,
      ),
      modelFeedback: { ...turnOptions.modelLoadingFeedback },
    };
  });
}
