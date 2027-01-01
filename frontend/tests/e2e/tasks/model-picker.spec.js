import { expect, test } from "@playwright/test";
import { popoverActionHintDialog } from "../support/action-hints.js";
import { waitForInitialRoute } from "../support/initial-route.js";
import { importPageModule } from "../support/page-modules.js";
import { installTaskApiFixture, taskDetailFixture } from "../support/task-api-fixture.js";
import { captureReviewScreenshot, emitTaskDetailBootstrap, isScrolledToBottom } from "../support/task-fixtures.js";
import {
  AGENT_MODELS_ROUTE,
  AGENTS,
  fulfillAgentModels,
} from "../support/agent-catalog-fixture.js";

test("menus switch between their own anchors and mobile placement when resized", { tag: ["@all-viewports", "@webkit"] }, async ({ page }) => {
  await installCatalog(page);
  await page.goto("/tasks/new?cwd=src");
  await waitForInitialRoute(page);
  const picker = page.locator(".task-new-form caffold-turn-options");
  await expect(picker.locator(".task-permission-button")).toContainText("Auto review");
  const viewport = page.viewportSize();
  for (const kind of ["model", "permission"]) {
    const button = picker.locator(`.task-${kind}-button`);
    const menu = picker.locator(`.task-${kind}-popover`);
    await button.focus();
    await page.keyboard.press("Enter");
    await expect(menu).toBeVisible();
    const anchor = await button.evaluate((element) => getComputedStyle(element).anchorName);
    expect(anchor).toMatch(/^--caffold-task-/);
    for (const width of [viewport.width, 1000, 899, viewport.width]) {
      await page.setViewportSize({ width, height: viewport.height });
      await expect(menu).toHaveCSS("position-anchor", width <= 899 ? "none" : anchor);
      await expect(menu).toBeVisible();
    }
    await page.keyboard.press("Escape");
    await expect(button).toBeFocused();
  }
});

test("browses providers without changing the selected model or requesting its permissions", { tag: "@server-steady" }, async ({ page }) => {
  const requests = await installCatalog(page);
  await page.goto("/tasks/new?cwd=src");
  await waitForInitialRoute(page);
  const form = page.locator(".task-new-form");
  const picker = form.locator("caffold-turn-options");
  const menu = picker.locator(".task-model-popover");
  const trigger = picker.locator(".task-model-button");
  await expect(form.locator(".task-permission-button")).toContainText("Auto review");
  const initialRequests = requests.length;

  await trigger.click();
  await menu.getByRole("button", { name: "Claude", exact: true }).click();
  await expect(menu.locator('[data-model="shared"]')).toContainText("Claude Shared");
  await expect(menu.locator('[data-model][aria-pressed="true"]')).toHaveCount(0);
  await expect(menu.locator(".task-model-settings")).toBeEmpty();
  expect(await picker.evaluate((element) => element.submissionOptions())).toMatchObject({
    provider: "codex", model: "shared", effort: "xhigh", speed: "default",
  });
  expect(requests).toHaveLength(initialRequests);

  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(menu.getByRole("button", { name: "Codex", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(menu.locator('[data-model="shared"]')).toBeFocused();
});

test("chooses a model before exposing only that model's settings", { tag: "@server-steady" }, async ({ page }) => {
  const requests = await installCatalog(page);
  await page.goto("/tasks/new?cwd=src");
  const picker = page.locator(".task-new-form caffold-turn-options");
  const menu = picker.locator(".task-model-popover");
  const trigger = picker.locator(".task-model-button");

  await trigger.click();
  await menu.locator('[data-speed="priority"]').click();
  await trigger.click();
  await menu.getByRole("button", { name: "Claude", exact: true }).click();
  await menu.locator('[data-model="shared"]').click();
  await expect(menu).toBeVisible();
  await expect(menu.locator('[data-model][aria-pressed="true"]')).toHaveCount(1);
  await expect(menu.locator(".task-model-settings")).not.toContainText("Claude Shared");
  await expect(menu.locator('[data-effort="high"]')).toHaveAttribute("aria-pressed", "true");
  await expect(menu.locator('[data-effort="xhigh"]')).toHaveAttribute("aria-pressed", "false");
  await expect(menu.locator('[data-speed="default"]')).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => requests.at(-1)).toEqual({ provider: "claude", model: "shared" });

  await menu.getByRole("button", { name: "Antigravity", exact: true }).click();
  await menu.locator('[data-model="budget-model"]').click();
  await expect(menu.locator('[data-effort]')).toHaveCount(2);
  await expect(menu.locator('[data-effort="adaptive"]')).toHaveAttribute("aria-pressed", "true");
  await expect(menu.locator('[data-speed]')).toHaveCount(0);
  expect(await picker.evaluate((element) => element.submissionOptions())).toMatchObject({
    provider: "antigravity", model: "budget-model", effort: "adaptive", speed: "default",
  });

  await menu.getByRole("button", { name: "Grok", exact: true }).click();
  await menu.locator('[data-model="grok-4.5"]').click();
  await expect(menu.locator('[data-effort]')).toHaveCount(4);
  await expect(menu.locator('[data-effort="xhigh"]')).toHaveAttribute("aria-pressed", "true");
  await expect(menu.locator('[data-speed]')).toHaveCount(0);
  expect(await picker.evaluate((element) => element.submissionOptions())).toMatchObject({
    provider: "grok", model: "grok-4.5", effort: "xhigh", speed: "default",
  });

  await menu.getByRole("button", { name: "GitHub Copilot", exact: true }).click();
  await menu.locator('[data-model="plain-model"]').click();
  await expect(menu.locator(".task-model-settings")).toBeEmpty();
  const options = await picker.evaluate((element) => element.submissionOptions());
  expect(options).toMatchObject({ provider: "copilot", model: "plain-model", speed: "default" });
  expect(options).not.toHaveProperty("effort");
});

test(
  "selecting a GitHub Copilot model asks for its permissions and submits its native model ID",
  { tag: "@server-steady" },
  async ({ page }) => {
    const requests = await installCatalog(page, [
      ...catalog(),
      {
        provider: "copilot",
        model: "mai-code-2-flash",
        displayName: "MAI Code 2 Flash",
        isDefault: false,
        efforts: [],
        speeds: [],
        supportsAutoMode: false,
      },
    ]);

    await page.goto("/tasks/new?cwd=src");
    const picker = page.locator(".task-new-form caffold-turn-options");
    await picker.locator(".task-model-button").click();
    await picker.getByRole("button", { name: "GitHub Copilot", exact: true }).click();
    await picker.locator('[data-model="mai-code-2-flash"]').click();

    await expect.poll(() => requests.at(-1)).toEqual({
      provider: "copilot",
      model: "mai-code-2-flash",
    });
    const options = await picker.evaluate((element) => element.submissionOptions());
    expect(options).toMatchObject({
      provider: "copilot",
      model: "mai-code-2-flash",
      speed: "default",
    });
    expect(options).not.toHaveProperty("effort");
  },
);

test("only the chosen model waits for reasoning and retry restores submission", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  const model = JSON.stringify(["openrouter", "org/test"]);
  await installCatalog(page, [
    ...catalog(),
    { provider: "goose", model, displayName: "OpenRouter · Test", isDefault: true,
      effortStatus: "deferred", efforts: [], defaultEffort: null, speeds: [] },
  ]);
  const first = Promise.withResolvers();
  const started = Promise.withResolvers();
  const requests = [];
  await page.route("**/api/agent/efforts?*", async (route) => {
    requests.push(Object.fromEntries(new URL(route.request().url()).searchParams));
    if (requests.length === 1) {
      started.resolve();
      await first.promise;
      return route.fulfill({ status: 503, json: { error: "offline" } });
    }
    return route.fulfill({ json: { effortStatus: "available", efforts: ["off", "low", "high"], defaultEffort: "low" } });
  });

  await page.goto("/tasks/new?cwd=src");
  await waitForInitialRoute(page);
  const form = page.locator(".task-new-form");
  const prompt = form.locator('textarea[name="prompt"]');
  const send = form.locator(".task-primary-action-button");
  const picker = form.locator("caffold-turn-options");
  const trigger = picker.locator(".task-model-button");
  const menu = picker.locator(".task-model-popover");
  const settings = menu.locator(".task-model-settings");

  await prompt.fill("Check the draft");
  await expect(send).toBeEnabled();
  await trigger.focus();
  await page.keyboard.press("Enter");
  await menu.getByRole("button", { name: "Goose", exact: true }).press("Enter");
  const option = menu.locator("[data-model]").filter({ hasText: "OpenRouter" });
  await expect(option).toBeVisible();
  expect(requests).toEqual([]);
  await option.press("Enter");
  await started.promise;
  await expect(trigger).toHaveAttribute("aria-busy", "true");
  await expect(settings.getByRole("status")).toBeVisible();
  await expect(send).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await prompt.press("Enter");
  await expect(prompt).toHaveValue("Check the draft");
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(settings.getByRole("status")).toBeVisible();

  const localization = await importPageModule(page, "/assets/localization.js");
  await localization.evaluate((module) => module.applyDisplayLocale("ko"));
  await expect(trigger).toHaveAccessibleName(/추론 수준 확인 중/);
  await expect(trigger).toHaveAttribute("title", /추론 수준 확인 중/);
  first.resolve();
  const retry = settings.getByRole("button", { name: "다시 시도" });
  await expect(retry).toBeVisible();
  await expect(trigger).toContainText("다시 시도");
  await expect(trigger).toHaveAccessibleName(/추론 수준을 불러오지 못했습니다/);
  await expect(send).toBeDisabled();
  await expect(settings.getByRole("alert")).toBeVisible();
  await expect(settings.locator("[data-effort]")).toHaveCount(0);
  expect(await settings.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await captureReviewScreenshot(page, testInfo, "reasoning-retry");

  await retry.focus();
  await page.keyboard.press("f");
  const hint = popoverActionHintDialog(page).getByLabel("다시 시도");
  await expect(hint).toBeVisible();
  const code = await hint.getAttribute("data-action-hint-code");
  await page.keyboard.type(code.toLowerCase());
  await expect(option).toBeFocused();
  await expect(menu.locator('[data-effort="low"]')).toHaveAttribute("aria-pressed", "true");
  await expect(send).toBeEnabled();
  expect(requests).toEqual([{ provider: "goose", model }, { provider: "goose", model }]);
  await captureReviewScreenshot(page, testInfo, "reasoning-resolved");
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
});

test("Goose offers a different model's reasoning levels before sending", { tag: "@server-steady" }, async ({ page }) => {
  const opus = JSON.stringify(["openrouter", "anthropic/claude-opus-5.6"]);
  const nano = JSON.stringify(["openrouter", "openai/gpt-4.1-nano"]);
  await installCatalog(page, [
    ...catalog(),
    { provider: "goose", model: nano, displayName: "OpenRouter · Nano", isDefault: true, efforts: [], speeds: [] },
    { provider: "goose", model: opus, displayName: "OpenRouter · Opus", isDefault: false,
      efforts: ["off", "low", "medium", "high", "max"], defaultEffort: "medium", speeds: [] },
  ]);
  await page.goto("/tasks/new?cwd=src");
  const picker = page.locator(".task-new-form caffold-turn-options");
  await picker.locator(".task-model-button").click();
  await picker.getByRole("button", { name: "Goose", exact: true }).click();
  await picker.locator("[data-model]").filter({ hasText: "Nano" }).click();
  await expect(picker.locator("[data-effort]")).toHaveCount(0);
  await picker.locator("[data-model]").filter({ hasText: "Opus" }).click();
  await expect(picker.locator("[data-effort]")).toHaveCount(5);
  await expect(picker.locator('[data-effort="medium"]')).toHaveAttribute("aria-pressed", "true");
  await picker.locator('[data-effort="high"]').click();
  expect(await picker.evaluate((el) => el.submissionOptions())).toMatchObject({
    provider: "goose", model: opus, effort: "high",
  });
});

test("Goose keeps the opaque provider and model together through selection", { tag: "@server-steady" }, async ({ page }) => {
  const model = JSON.stringify(["openrouter", "openai/gpt-4.1-nano"]);
  const requests = await installCatalog(page, [
    ...catalog(),
    { provider: "goose", model, displayName: "OpenRouter · GPT-4.1 Nano", isDefault: false, efforts: [], speeds: [] },
    { provider: "muse", model: "muse-test", displayName: "Muse Test", isDefault: false, efforts: [], speeds: [] },
  ]);
  await page.goto("/tasks/new?cwd=src");
  const picker = page.locator(".task-new-form caffold-turn-options");
  await picker.locator(".task-model-button").click();
  await expect(picker.locator(".task-provider-option")).toHaveText([
    "Codex", "Claude", "Grok", "Antigravity", "GitHub Copilot", "Muse Code", "Goose",
  ]);
  await picker.getByRole("button", { name: "Goose", exact: true }).click();
  await picker.locator("[data-model]").filter({ hasText: "GPT-4.1 Nano" }).click();
  await expect.poll(() => requests.at(-1)).toEqual({ provider: "goose", model });
  const choice = await picker.evaluate((element) => element.submissionOptions());
  expect(choice).toMatchObject({ provider: "goose", model });
  expect(choice).not.toHaveProperty("effort");
});

test("retains two readable columns and model-specific controls at each viewport", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  await installCatalog(page, visualCatalog());
  await page.goto("/tasks/new?cwd=src");
  const menu = page.locator(".task-new-form .task-model-popover");
  await page.locator(".task-new-form .task-model-button").click();
  await expect(menu).toBeVisible();

  const layout = await menu.evaluate((element) => {
    const left = element.querySelector(".task-provider-options").getBoundingClientRect();
    const right = element.querySelector(".task-provider-models").getBoundingClientRect();
    const bounds = element.getBoundingClientRect();
    return {
      separated: left.right <= right.left,
      aligned: Math.abs(left.top - right.top) < 1,
      widerModels: right.width > left.width,
      contained: bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight,
      overflow: element.scrollWidth > element.clientWidth,
    };
  });
  expect(layout).toEqual({ separated: true, aligned: true, widerModels: true, contained: true, overflow: false });

  const reasoning = menu.getByRole("region", { name: "Reasoning level", exact: true });
  const cells = await reasoning.locator("[data-effort]").evaluateAll((elements) =>
    elements.map((element) => {
      const { x, y, width } = element.getBoundingClientRect();
      return { x, y, width };
    })
  );
  const firstColumn = cells.filter((cell) => Math.abs(cell.x - cells[0].x) < 1);
  expect(cells[1].x).toBeGreaterThan(cells[0].x);
  expect(firstColumn.length).toBeGreaterThan(1);
  expect(firstColumn[1].y).toBeGreaterThan(firstColumn[0].y);
  expect(Math.max(...cells.map((cell) => cell.width)) - Math.min(...cells.map((cell) => cell.width))).toBeLessThan(1);
  await expect(menu.locator(".task-model-settings")).not.toContainText("GPT-6-Astra");
  await captureReviewScreenshot(page, testInfo, "model-picker-columns");

  await menu.getByRole("button", { name: "GitHub Copilot", exact: true }).click();
  await menu.locator('[data-model="plain-model"]').click();
  await expect(menu.locator(".task-model-settings")).toBeEmpty();
  const shortDividerLayout = await menu.evaluate((element) => {
    const left = element.querySelector(".task-provider-options").getBoundingClientRect();
    const right = element.querySelector(".task-provider-models").getBoundingClientRect();
    return {
      alignedTop: Math.abs(left.top - right.top) < 1,
      dividerReachesBottom: right.bottom >= left.bottom - 1,
    };
  });
  expect(shortDividerLayout).toEqual({ alignedTop: true, dividerReachesBottom: true });
  await captureReviewScreenshot(page, testInfo, "model-picker-short");
});

test("keeps reasoning level names on one line at every Interface size", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  await installCatalog(page, catalogWithEfforts(["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]));
  await page.goto("/tasks/new?cwd=src");
  const menu = page.locator(".task-new-form .task-model-popover");
  await page.locator(".task-new-form .task-model-button").click();
  await expect(menu).toBeVisible();
  await page.evaluate(() => document.fonts.ready);

  const settings = await importPageModule(page, "/assets/settings.js");
  const setInterfaceScale = (percent) =>
    settings.evaluate((module, value) => {
      module.setAppearanceRangeSetting("interfaceScalePercent", value);
    }, percent);
  const viewport = page.viewportSize();
  const widths = testInfo.project.name === "phone" ? [320, 350, 360, viewport.width] : [viewport.width];
  const broken = [];
  for (const width of widths) {
    await page.setViewportSize({ width, height: viewport.height });
    for (const scale of [90, 95, 100, 105, 110, 115, 120]) {
      await setInterfaceScale(scale);
      const { wrapped } = await reasoningNames(menu);
      broken.push(...wrapped.map((name) => `${name} at ${width}px, ${scale}%`));
    }
  }
  expect(broken).toEqual([]);

  await setInterfaceScale(100);
  await captureReviewScreenshot(page, testInfo, "model-picker-reasoning-names");
});

test("keeps speeds in line with reasoning levels when a long name widens a column", { tag: ["@desktop", "@phone"] }, async ({ page }) => {
  await installCatalog(page, catalogWithEfforts(["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]));
  await page.goto("/tasks/new?cwd=src");
  const menu = page.locator(".task-new-form .task-model-popover");
  await page.locator(".task-new-form .task-model-button").click();
  await expect(menu).toBeVisible();
  await page.evaluate(() => document.fonts.ready);

  const { efforts, speeds } = await menu.evaluate((element) => {
    const boxes = (selector) => [...element.querySelectorAll(selector)].map((option) => {
      const { x, width } = option.getBoundingClientRect();
      return { x, width };
    });
    return { efforts: boxes("[data-effort]"), speeds: boxes("[data-speed]") };
  });
  expect(efforts[0].width).toBeGreaterThan(efforts[1].width + 1);
  expect(speeds).toEqual(efforts.slice(0, 2));
});

test("wraps a reasoning level name longer than its column inside the menu", { tag: ["@desktop", "@phone"] }, async ({ page }, testInfo) => {
  await installCatalog(page, catalogWithEfforts(["low", "extraordinarily-persistent", "uninterruptedthinkingmode", "max"]));
  await page.goto("/tasks/new?cwd=src");
  const menu = page.locator(".task-new-form .task-model-popover");
  await page.locator(".task-new-form .task-model-button").click();
  await expect(menu).toBeVisible();

  expect(await reasoningNames(menu)).toEqual({
    wrapped: ["extraordinarily-persistent", "uninterruptedthinkingmode"],
    clipped: [],
    overflow: false,
  });
  await captureReviewScreenshot(page, testInfo, "model-picker-long-reasoning-names");
});

test("keeps an agent that could not be read, its reason, and the way to its Settings readable at each viewport", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  const reason =
    "GitHub Copilot CLI did not answer in time. Its runtime may still be starting, or GitHub may be slow to answer its model request.";
  await installTaskApiFixture(page);
  await page.unroute(AGENT_MODELS_ROUTE);
  await page.route(AGENT_MODELS_ROUTE, (route) =>
    fulfillAgentModels(route, {
      json: {
        models: catalog().filter((model) => model.provider !== "copilot"),
        unavailable: [{ provider: "copilot", message: reason }],
      },
    }),
  );

  await page.goto("/tasks/new?cwd=src");
  const menu = page.locator(".task-new-form .task-model-popover");
  await page.locator(".task-new-form .task-model-button").click();
  const copilot = menu.locator('.task-provider-option[data-provider="copilot"]');
  await expect(copilot).toHaveClass(/is-unavailable/);
  await copilot.click();
  await expect(menu.locator(".task-provider-models")).toContainText(reason);
  await expect(
    menu.getByRole("button", { name: "Open GitHub Copilot settings", exact: true }),
  ).toBeVisible();

  const layout = await menu.evaluate((element) => {
    const pane = element.querySelector(".task-provider-models").getBoundingClientRect();
    const note = element.querySelector(".task-provider-models .task-model-note");
    const noteBox = note.getBoundingClientRect();
    const name = element.querySelector('.task-provider-option[data-provider="copilot"] strong');
    const nameBox = name.getBoundingClientRect();
    const row = name.closest("button").getBoundingClientRect();
    const settings = element.querySelector(".task-provider-models .task-model-action-button");
    const settingsBox = settings.getBoundingClientRect();
    const settingsLabel = settings.querySelector("span:last-child");
    return {
      noteInsideColumn: noteBox.left >= pane.left - 0.5 && noteBox.right <= pane.right + 0.5,
      noteUnclipped: note.scrollWidth <= note.clientWidth + 1,
      nameInsideRow: nameBox.left >= row.left - 0.5 && nameBox.right <= row.right + 0.5,
      nameUnclipped: name.scrollWidth <= name.clientWidth + 1,
      settingsBelowNote: settingsBox.top >= noteBox.bottom - 0.5,
      settingsInsideColumn: settingsBox.left >= pane.left - 0.5 && settingsBox.right <= pane.right + 0.5,
      settingsUnclipped: settingsLabel.scrollWidth <= settingsLabel.clientWidth + 1,
      overflow: element.scrollWidth > element.clientWidth,
    };
  });
  expect(layout).toEqual({
    noteInsideColumn: true, noteUnclipped: true, nameInsideRow: true, nameUnclipped: true,
    settingsBelowNote: true, settingsInsideColumn: true, settingsUnclipped: true, overflow: false,
  });
  await captureReviewScreenshot(page, testInfo, "model-picker-unavailable-agent");
});

test("leaves out agents that are not installed and opens Settings for one installed that cannot answer", { tag: "@server-steady" }, async ({ page }) => {
  await installTaskApiFixture(page);
  await page.unroute(AGENT_MODELS_ROUTE);
  await page.route(AGENT_MODELS_ROUTE, (route) =>
    fulfillAgentModels(route, {
      json: {
        models: catalog().filter((model) => ["codex", "claude"].includes(model.provider)),
        unavailable: [
          { provider: "grok", message: "grok was not found on PATH.", installed: false },
          { provider: "antigravity", message: "Refresh Antigravity Settings after signing in", installed: false },
          { provider: "copilot", message: "GitHub Copilot CLI is signed out.", installed: true },
        ],
      },
    }),
  );
  await page.goto("/tasks/new?cwd=src");
  const menu = page.locator(".task-new-form .task-model-popover");
  await page.locator(".task-new-form .task-model-button").click();

  await expect(menu.locator(".task-provider-option")).toHaveText(["Codex", "Claude", "GitHub Copilot"]);
  const copilot = menu.locator('.task-provider-option[data-provider="copilot"]');
  await expect(copilot).toHaveClass(/is-unavailable/);
  await copilot.click();
  await expect(menu.locator(".task-provider-models .task-model-note")).toHaveText(
    "Models could not be loaded. GitHub Copilot CLI is signed out.",
  );
  await menu.getByRole("button", { name: "Open GitHub Copilot settings", exact: true }).click();

  await expect(page).toHaveURL(/\/settings\/copilot$/);
  await expect(menu).toBeHidden();
});

test("says no agent is installed and opens Settings when none is", { tag: "@server-steady" }, async ({ page }) => {
  await installTaskApiFixture(page);
  await page.unroute(AGENT_MODELS_ROUTE);
  await page.route(AGENT_MODELS_ROUTE, (route) =>
    fulfillAgentModels(route, {
      json: {
        models: [],
        unavailable: AGENTS.map((provider) => ({
          provider,
          message: `${provider} was not found.`,
          installed: false,
        })),
      },
    }),
  );
  await page.goto("/tasks/new?cwd=src");
  const trigger = page.locator(".task-new-form .task-model-button");
  const menu = page.locator(".task-new-form .task-model-popover");
  await expect(trigger).toHaveAttribute(
    "title",
    "Models could not be loaded. No agent is installed.",
  );
  await trigger.click();

  await expect(menu.locator(".task-provider-option")).toHaveCount(0);
  await expect(menu.locator(".task-model-note")).toHaveText("No agent is installed.");
  await menu.getByRole("button", { name: "Open Settings", exact: true }).click();

  await expect(page).toHaveURL(/\/settings$/);
});

test("keeps a Task's own agent in its menu when that agent is not installed", { tag: "@server-steady" }, async ({ page }) => {
  await installTaskApiFixture(page);
  await page.unroute(AGENT_MODELS_ROUTE);
  await page.route(AGENT_MODELS_ROUTE, (route) =>
    fulfillAgentModels(route, {
      json: {
        models: catalog().filter((model) => model.provider === "claude"),
        unavailable: ["codex", "grok", "antigravity", "copilot"].map((provider) => ({
          provider,
          message: `${provider} was not found.`,
          installed: false,
        })),
      },
    }),
  );
  const detail = taskDetailFixture({ model: "shared" });
  await page.route("**/api/tasks/thread-1", (route) => route.fulfill({ json: detail }));
  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const picker = page.locator(".task-follow-up-form caffold-turn-options");
  await picker.locator(".task-model-button").click();
  const menu = picker.locator(".task-model-popover");

  await expect(menu.locator(".task-provider-option")).toHaveText(["Codex"]);
  await expect(menu.locator(".task-provider-option")).toHaveClass(/is-unavailable/);
  await expect(menu.locator(".task-model-note")).toHaveText(
    "Models could not be loaded. codex was not found.",
  );
  await expect(menu.getByRole("button", { name: "Open Codex settings", exact: true })).toBeVisible();
});

test("scrolls a long model list in place with readable names, stable selection, and its settings in view", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  const longName = "Model-with-an-unusually-long-unbroken-name-for-inspection";
  const models = Array.from({ length: 22 }, (_, index) => ({
    ...catalog()[0], model: `long-${index}`, displayName: `${longName}-${index}`, isDefault: index === 0,
  }));
  models.push({ ...catalog()[3], provider: "copilot" });
  await installCatalog(page, models);
  await page.goto("/tasks/new?cwd=src");
  const picker = page.locator(".task-new-form caffold-turn-options");
  const menu = picker.locator(".task-model-popover");
  const trigger = picker.locator(".task-model-button");
  const list = menu.locator(".task-model-list");
  const chosenModel = menu.locator('[data-model="long-21"]');

  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(menu).toBeVisible();
  await chosenModel.focus();
  await page.keyboard.press("Enter");
  await expect(chosenModel).toHaveAttribute("aria-pressed", "true");

  const before = await list.evaluate((element) => element.scrollTop);
  expect(before).toBeGreaterThan(0);
  const after = await picker.evaluate(async (element) => {
    const popover = element.shadowRoot.querySelector("caffold-model-picker").shadowRoot
      .querySelector(".task-model-popover");
    const providers = popover.querySelector(".task-provider-options");
    const selected = popover.querySelector('[data-model][aria-pressed="true"]');
    element.requestUpdate();
    await element.updateComplete;
    const bounds = popover.getBoundingClientRect();
    const settings = popover.querySelector(".task-model-settings").getBoundingClientRect();
    const rows = [...popover.querySelectorAll("[data-model]")].map((row) => ({
      row: row.getBoundingClientRect(),
      name: row.querySelector("strong").getBoundingClientRect(),
    }));
    const column = popover.querySelector(".task-provider-models");
    return {
      scroll: popover.querySelector(".task-model-list").scrollTop,
      menuScroll: popover.scrollTop,
      columnScrolls: column.scrollHeight > column.clientHeight,
      settingsInView: settings.height > 0 && settings.top >= bounds.top && settings.bottom <= bounds.bottom,
      namesInsideRows: rows.every(({ row, name }) => name.top >= row.top && name.bottom <= row.bottom),
      rowsStacked: rows.every(({ row }, index) => index === 0 || row.top >= rows[index - 1].row.bottom - 0.5),
      retainedProvider: providers === popover.querySelector(".task-provider-options"),
      retainedModel: selected === popover.querySelector('[data-model][aria-pressed="true"]'),
      overflow: [...popover.querySelectorAll("button, strong")].some((node) => node.scrollWidth > node.clientWidth + 1),
      outerOverflow: popover.scrollWidth > popover.clientWidth,
    };
  });
  expect(after).toEqual({
    scroll: before, menuScroll: 0, columnScrolls: false, settingsInView: true, namesInsideRows: true, rowsStacked: true,
    retainedProvider: true, retainedModel: true, overflow: false, outerOverflow: false,
  });
  await captureReviewScreenshot(page, testInfo, "model-picker-long");

  // Opening the menu again scrolls the list itself to the chosen model.
  await list.evaluate((element) => { element.scrollTop = 0; });
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(chosenModel).toBeFocused();
  await expect.poll(() => menu.evaluate((popover) => {
    const shown = popover.querySelector(".task-model-list").getBoundingClientRect();
    const chosen = popover.querySelector('[data-model="long-21"]').getBoundingClientRect();
    return chosen.top >= shown.top - 1 && chosen.bottom <= shown.bottom + 1;
  })).toBe(true);
});

test("fits a narrow phone with enlarged Interface text", { tag: "@phone" }, async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.addInitScript(() => {
    localStorage.setItem("caffold:settings", JSON.stringify({ interfaceScalePercent: 120 }));
  });
  await installCatalog(page);
  await page.goto("/tasks/new?cwd=src");
  const menu = page.locator(".task-new-form .task-model-popover");
  await page.locator(".task-new-form .task-model-button").click();
  await expect(menu).toBeVisible();

  expect(await menu.evaluate((element) => {
    const list = element.querySelector(".task-model-list");
    const shown = list.getBoundingClientRect();
    return {
      contained: element.getBoundingClientRect().right <= innerWidth,
      overflow: element.scrollWidth > element.clientWidth,
      labelsClipped: [...element.querySelectorAll("button strong")].some((node) => node.scrollWidth > node.clientWidth + 1),
      listScrolls: list.scrollHeight > list.clientHeight,
      modelsWhole: [...list.querySelectorAll("[data-model]")].every((row) => {
        const { top, bottom } = row.getBoundingClientRect();
        return top >= shown.top && bottom <= shown.bottom;
      }),
    };
  })).toEqual({ contained: true, overflow: false, labelsClipped: false, listScrolls: false, modelsWhole: true });
  await captureReviewScreenshot(page, testInfo, "model-picker-narrow-large");
});

test("keeps two rows of a long model list on a narrow phone and scrolls the column for the rest", { tag: "@phone" }, async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.addInitScript(() => {
    localStorage.setItem("caffold:settings", JSON.stringify({ interfaceScalePercent: 120 }));
  });
  await installCatalog(page, visualCatalog());
  await page.goto("/tasks/new?cwd=src");
  const menu = page.locator(".task-new-form .task-model-popover");
  const column = menu.locator(".task-provider-models");
  await page.locator(".task-new-form .task-model-button").click();
  await expect(menu).toBeVisible();

  const layout = await menu.evaluate((element) => {
    const list = element.querySelector(".task-model-list");
    const [first, second] = list.querySelectorAll("[data-model]");
    const column = element.querySelector(".task-provider-models");
    return {
      listScrolls: list.scrollHeight > list.clientHeight,
      twoRowsTall: list.clientHeight >= second.getBoundingClientRect().bottom - first.getBoundingClientRect().top - 1,
      columnScrolls: column.scrollHeight > column.clientHeight,
      menuScrolls: element.scrollHeight > element.clientHeight,
    };
  });
  expect(layout).toEqual({ listScrolls: true, twoRowsTall: true, columnScrolls: true, menuScrolls: false });

  const fast = menu.locator('[data-speed="priority"]');
  await fast.scrollIntoViewIfNeeded();
  await expect(fast).toBeInViewport();
  await expect.poll(() => isScrolledToBottom(column)).toBe(true);
  await captureReviewScreenshot(page, testInfo, "model-picker-narrow-long");
});

test("opens both menus as a sheet along a portrait phone's bottom edge and as a centered card when it turns", { tag: "@phone" }, async ({ page }) => {
  await installCatalog(page);
  const detail = taskDetailFixture({ model: "shared", reasoningEffort: "xhigh" });
  await page.route("**/api/tasks/thread-1", (route) => route.fulfill({ json: detail }));
  const portrait = page.viewportSize();
  // New Task opens the menus below its controls, a Task's follow-up Composer
  // above them; each placement has its own rules to override.
  const composers = [
    { path: "/tasks/new?cwd=src", form: ".task-new-form", placement: "below" },
    { path: "/tasks/thread-1?cwd=src", form: ".task-follow-up-form", placement: "above" },
  ];
  for (const composer of composers) {
    await page.goto(composer.path);
    if (composer.placement === "above") {
      await emitTaskDetailBootstrap(page, detail);
    }
    const picker = page.locator(`${composer.form} caffold-turn-options`);
    for (const kind of ["model", "permission"]) {
      const menu = picker.locator(`.task-${kind}-popover`);
      await expect(menu).toHaveAttribute("data-placement", composer.placement);
      await picker.locator(`.task-${kind}-button`).click();
      await expect(menu).toBeVisible();
      expect(await menu.evaluate(menuPlacement)).toMatchObject({
        sides: [0, 0],
        bottom: 0,
        bottomBorder: "0px",
        corners: [1, 1, 0, 0],
        padding: [1.125, 1.125, 1.125],
      });

      await page.setViewportSize({ width: portrait.height, height: portrait.width });
      await expect(menu).toBeVisible();
      expect(await menu.evaluate(menuPlacement)).toMatchObject({
        centered: true,
        bottom: 0.625,
        bottomBorder: "1px",
        corners: [1, 1, 1, 1],
      });
      await page.setViewportSize(portrait);
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
    }
  }
});

test("opening the menu again offers the models the agents answer now", { tag: "@server-changes" }, async ({ page }) => {
  const agents = { models: catalog() };
  const asked = await answerModelsFrom(page, agents);
  await page.goto("/tasks/new?cwd=src");
  const picker = page.locator(".task-new-form caffold-turn-options");
  const menu = picker.locator(".task-model-popover");
  await expect(picker.locator(".task-permission-button")).toContainText("Auto review");
  const before = asked.length;

  agents.models = [...catalog(), { ...catalog()[0], model: "gpt-7-nova", displayName: "GPT-7-Nova", isDefault: false }];
  agents.held = Promise.withResolvers();
  await picker.locator(".task-model-button").click();
  await expect.poll(() => asked.length).toBe(before + AGENTS.length);
  await expect(menu.locator('[data-model="shared"]')).toContainText("Codex Shared");
  await expect(menu.locator('[data-model="gpt-7-nova"]')).toHaveCount(0);

  agents.held.resolve();
  await expect(menu.locator('[data-model="gpt-7-nova"]')).toContainText("GPT-7-Nova");
  await expect(menu.locator('[data-model="shared"]')).toHaveAttribute("aria-pressed", "true");
});

test("a list that cannot be read again leaves the model unavailable", { tag: "@server-changes" }, async ({ page }) => {
  const agents = { models: catalog() };
  const asked = await answerModelsFrom(page, agents);
  await page.goto("/tasks/new?cwd=src");
  const picker = page.locator(".task-new-form caffold-turn-options");
  const trigger = picker.locator(".task-model-button");
  await expect(picker.locator(".task-permission-button")).toContainText("Auto review");
  const before = asked.length;

  agents.refusal = { code: "agent_unavailable", message: "The agent could not be reached." };
  await trigger.click();
  await expect.poll(() => asked.length).toBe(before + AGENTS.length);
  await expect(trigger).toHaveText("Unavailable");
  await expect(trigger).toHaveAttribute(
    "title",
    "Models could not be loaded. No agent offered a model.",
  );
  await expect(picker.locator(".task-permission-picker")).toBeHidden();
  await expect(
    picker.locator(".task-model-popover .task-provider-option.is-unavailable"),
  ).toHaveCount(AGENTS.length);
});

test("keeps the Task's provider boundary when handoff is not available", { tag: "@server-steady" }, async ({ page }) => {
  await installCatalog(page);
  const detail = taskDetailFixture({ model: "shared", reasoningEffort: "xhigh" });
  await page.route("**/api/tasks/thread-1", (route) => route.fulfill({ json: detail }));
  await page.goto("/tasks/thread-1?cwd=src");
  await emitTaskDetailBootstrap(page, detail);
  const picker = page.locator(".task-follow-up-form caffold-turn-options");
  await picker.locator(".task-model-button").click();
  await expect(picker.locator(".task-provider-option")).toHaveCount(1);
  await expect(picker.locator(".task-provider-option")).toHaveText("Codex");
  await expect(picker.locator('[data-model="shared"]')).toContainText("Codex Shared");
});

// Representative choices cover adaptive effort, ordinary effort and no settings.
function catalog() {
  return [
    { provider: "codex", model: "shared", displayName: "Codex Shared", isDefault: true, defaultEffort: "xhigh", efforts: ["low", "medium", "high", "xhigh", "max", "ultra"], speeds: [{ id: "priority", name: "Fast", description: null }] },
    { provider: "claude", model: "shared", displayName: "Claude Shared", defaultEffort: "high", efforts: ["high", "xhigh"], speeds: [{ id: "fast", name: "Fast", description: null }] },
    { provider: "grok", model: "grok-4.6", displayName: "Grok 4.6", description: "Grok 4.6 (Latest)", defaultEffort: "xhigh", efforts: ["low", "medium", "high", "xhigh"], speeds: [], supportsAutoMode: true },
    { provider: "grok", model: "grok-4.5", displayName: "Grok 4.5", description: "Grok 4.5", defaultEffort: "xhigh", efforts: ["low", "medium", "high", "xhigh"], speeds: [], supportsAutoMode: true },
    { provider: "antigravity", model: "budget-model", displayName: "Adaptive Model", defaultEffort: "adaptive", efforts: ["adaptive", "budgeted"], speeds: [] },
    { provider: "copilot", model: "plain-model", displayName: "Plain Model", efforts: [], speeds: [] },
  ];
}

function visualCatalog() {
  const models = catalog();
  models[0].displayName = "GPT-6-Astra";
  models.splice(1, 0, ...[
    "GPT-5.6-Sol", "GPT-5.6-Terra", "GPT-5.6-Luna", "GPT-5.5", "GPT-5.3-Codex-Spark",
  ].map((displayName) => ({ ...models[0], model: displayName, displayName, isDefault: false })));
  return models;
}

function catalogWithEfforts(efforts) {
  const [chosen, ...others] = catalog();
  return [{ ...chosen, defaultEffort: efforts[0], efforts }, ...others];
}

// Which reasoning level names take more than one line or lose part of
// themselves, and whether the model column scrolls sideways.
function reasoningNames(menu) {
  return menu.evaluate((element) => {
    const names = [...element.querySelectorAll("[data-effort] strong")];
    const lineCount = (name) => {
      const text = document.createRange();
      text.selectNodeContents(name);
      return new Set([...text.getClientRects()].map(({ top }) => Math.round(top))).size;
    };
    const column = element.querySelector(".task-provider-models");
    return {
      wrapped: names.filter((name) => lineCount(name) > 1).map((name) => name.textContent),
      clipped: names.filter((name) => name.scrollWidth > name.clientWidth + 1).map((name) => name.textContent),
      overflow: column.scrollWidth > column.clientWidth,
    };
  });
}

// Where an open menu sits in the viewport and how its edges are drawn. Lengths
// are in rem: the gaps to the left and right edges and to the bottom edge, the
// corner radii from the top left clockwise, and the left, right, and bottom
// padding.
function menuPlacement(element) {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const inRem = (pixels) => Math.round((pixels / rem) * 1000) / 1000;
  const box = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  const left = box.left;
  const right = innerWidth - box.right;
  return {
    sides: [left, right].map(inRem),
    centered: Math.abs(left - right) < 1,
    bottom: inRem(innerHeight - box.bottom),
    bottomBorder: style.borderBottomWidth,
    corners: [
      style.borderTopLeftRadius,
      style.borderTopRightRadius,
      style.borderBottomRightRadius,
      style.borderBottomLeftRadius,
    ].map((radius) => inRem(parseFloat(radius))),
    padding: [style.paddingLeft, style.paddingRight, style.paddingBottom].map((value) => inRem(parseFloat(value))),
  };
}

async function installCatalog(page, models = catalog()) {
  await installTaskApiFixture(page);
  await page.unroute(AGENT_MODELS_ROUTE);
  await page.route(AGENT_MODELS_ROUTE, (route) => fulfillAgentModels(route, { json: { models, unavailable: [] } }));
  const requests = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/agent/permissions") {
      requests.push({ provider: url.searchParams.get("provider"), model: url.searchParams.get("model") });
    }
  });
  return requests;
}

// Answers each model list request with what `agents` holds when it arrives:
// a request waits while `agents.held` is pending, and `agents.refusal` refuses it.
async function answerModelsFrom(page, agents) {
  await installTaskApiFixture(page);
  await page.unroute(AGENT_MODELS_ROUTE);
  const asked = [];
  await page.route(AGENT_MODELS_ROUTE, async (route) => {
    asked.push(route.request().url());
    await agents.held?.promise;
    return agents.refusal
      ? route.fulfill({ status: 503, json: { error: agents.refusal } })
      : fulfillAgentModels(route, { json: { models: agents.models, unavailable: [] } });
  });
  return asked;
}
