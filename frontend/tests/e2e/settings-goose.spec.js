import { expect, test } from "@playwright/test";
import { installBrowserDefaults } from "./support/browser-defaults.js";
import { captureReviewScreenshot } from "./support/task-fixtures.js";
import { activateActionHint } from "./support/action-hints.js";
import { setPageDisplayLocale } from "./support/display-locale.js";

function fixture() {
  const model = (id, visibility = "hidden") => ({
    id,
    key: "opaque-" + id,
    name: id,
    group: id.includes("/") ? id.split("/")[0] : null,
    visibility,
  });
  return {
    installation: {
      state: "ready",
      version: "1.64.0",
      executable: "/opt/bin/goose",
    },
    runtime: { running: false, restarting: false, error: null },
    providers: [
      {
        id: "chatgpt_codex",
        name: "ChatGPT Codex",
        state: "ready",
        models: [model("gpt-test", "default")],
      },
      {
        id: "openrouter",
        name: "OpenRouter",
        state: "stale",
        models: [
          model("openai/gpt-4.1-nano"),
          model("openai/gpt-oss-20b", "shown"),
          ...Array.from({ length: 394 }, (_, i) =>
            model("vendor-" + (i % 49) + "/large-" + i + "-model".repeat(16)),
          ),
        ],
      },
    ],
  };
}

test(
  "Goose shows its default and saves one server picker choice at a time",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, info) => {
    await installBrowserDefaults(page);
    const status = fixture();
    const changes = [];
    const refresh = [];
    await page.route("**/api/goose/**", (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.endsWith("/refresh"))
        refresh.push(url.searchParams.get("force"));
      if (url.pathname.endsWith("/visibility")) {
        const change = route.request().postDataJSON();
        changes.push(change);
        status.providers[1].models[0].visibility = change.visible
          ? "shown"
          : "hidden";
      }
      return route.fulfill({ json: status });
    });
    await page.goto("/settings/goose");
    const pageOwner = page.locator("caffold-settings-goose-page");
    const tree = pageOwner.locator("caffold-goose-model-tree");
    const row = (pattern) => tree.getByRole("button", { name: pattern });
    await expect.poll(() => refresh).toEqual(["false"]);
    await row(/ChatGPT Codex/).click();
    await expect(row(/gpt-test/)).toHaveAttribute("aria-pressed", "true");
    await expect(row(/gpt-test/)).toBeDisabled();
    await row(/OpenRouter/).click();
    await row(/^openai\s/).click();
    const nano = row(/gpt-4.1-nano/);
    await expect(nano).toHaveAttribute("aria-pressed", "false");
    await nano.click();
    await expect(nano).toHaveAttribute("aria-pressed", "true");
    await expect(row(/OpenRouter/)).toContainText("2/396");
    await nano.focus();
    await nano.press("Space");
    await expect(nano).toBeFocused();
    await expect(nano).toHaveAttribute("aria-pressed", "false");
    expect(changes).toEqual(
      [true, false].map((visible) => ({
        key: "opaque-openai/gpt-4.1-nano",
        visible,
      })),
    );
    const search = tree.getByRole("searchbox");
    await search.fill("LARGE-222-");
    await expect(tree.locator('.model[aria-pressed="false"]')).toHaveCount(1);
    expect(await tree.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await search.press("Escape");
    await expect(search).not.toBeFocused();
    await expect(search).toHaveValue("LARGE-222-");
    await search.fill("");
    await expect(nano).toBeVisible();
    await captureReviewScreenshot(page, info, "goose-model-tree");
    await search.blur();
    await activateActionHint(page, "Refresh");
    await expect.poll(() => refresh).toEqual(["false", "true"]);
  },
);

test("Goose summarizes checked models and restores the full tree after filtering", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, info) => {
  await installBrowserDefaults(page);
  const status = fixture();
  status.providers[1].models[1].name = "GPT-OSS 20B";
  const changes = [];
  await page.route("**/api/goose/**", (route) => {
    if (route.request().url().endsWith("/visibility")) {
      const change = route.request().postDataJSON();
      changes.push(change);
      const model = status.providers[1].models.find((m) => m.key === change.key);
      model.visibility = change.visible ? "shown" : "hidden";
    }
    return route.fulfill({ json: status });
  });
  await page.goto("/settings/goose");
  const tree = page.locator("caffold-goose-model-tree");
  const row = (name) => tree.getByRole("button", { name });
  const search = tree.getByRole("searchbox");
  const shown = row("Shown");
  const all = row("All");
  const provider = row(/^OpenRouter/);
  const group = row(/^openai\s/);
  await expect(shown).toHaveAccessibleDescription("2");
  await expect(provider).toContainText("GPT-OSS 20B");
  await expect(provider).toContainText("1/396");
  await provider.click();
  await expect(group).toContainText("GPT-OSS 20B");
  await group.click();
  const nano = row(/gpt-4.1-nano/);
  const name = nano.locator(".name");
  const before = await name.boundingBox();
  await expect(nano.locator(".icon svg rect")).toHaveCount(1);
  await expect(nano.locator(".icon svg path")).toHaveCount(0);
  await nano.click();
  await expect(shown).toHaveAccessibleDescription("3");
  expect(await name.boundingBox()).toEqual(before);
  await expect(nano.locator(".icon svg path")).toHaveCount(1);
  await group.click();
  await expect(group).toContainText("openai/gpt-4.1-nano +1");
  await group.click();
  await shown.click();
  await expect(shown).toHaveAttribute("aria-pressed", "true");
  await expect(tree.locator(".model")).toHaveCount(3);
  await expect(group).toHaveCount(0);
  await expect(provider).toContainText("2/396");
  await expect(row(/gpt-test/)).toBeDisabled();
  await search.fill("openrouter oss");
  await expect(tree.locator(".model")).toHaveCount(1);
  await expect(shown).toHaveAccessibleDescription("3");
  await search.fill("");
  await nano.focus();
  await nano.press("Enter");
  await expect(nano).toHaveCount(0);
  await expect(search).toBeFocused();
  await expect(shown).toHaveAccessibleDescription("2");
  await captureReviewScreenshot(page, info, "goose-shown");
  await all.click();
  await expect(group).toHaveAttribute("aria-expanded", "true");
  await expect(nano).toHaveAttribute("aria-pressed", "false");
  expect(changes.map(({ visible }) => visible)).toEqual([true, false]);
});

test("Goose keeps the model controls reachable and ends each guide at the last child", { tag: "@all-viewports" }, async ({ page }) => {
  await installBrowserDefaults(page);
  const status = fixture();
  await page.route("**/api/goose/**", (route) => route.fulfill({ json: status }));
  await page.goto("/settings/goose");
  const owner = page.locator("caffold-settings-goose-page");
  const tree = owner.locator("caffold-goose-model-tree");
  const search = tree.getByRole("searchbox");
  await tree.getByRole("button", { name: /^OpenRouter/ }).click();
  const area = owner.locator(".settings-content-scroll");
  await area.evaluate((el) => { el.scrollTop += 700; });
  await expect(search).toBeInViewport({ ratio: 1 });
  const controls = await tree.locator(".tools").boundingBox();
  const viewport = await area.boundingBox();
  expect(Math.abs(controls.y - viewport.y)).toBeLessThan(1);
  await expect(tree.locator("caffold-segmented-control")).toBeInViewport({ ratio: 1 });
  await search.fill("large-222-");
  const leaf = tree.locator(".model");
  await expect(leaf).toHaveCount(1);
  await expect(leaf).toBeInViewport({ ratio: 1 });
  const bounds = await leaf.evaluate((el) => {
    const branch = el.parentElement;
    const row = el.getBoundingClientRect();
    const vertical = getComputedStyle(branch, "::before");
    const horizontal = getComputedStyle(branch, "::after");
    return {
      height: row.height,
      end: parseFloat(vertical.height),
      top: parseFloat(horizontal.top),
      width: parseFloat(horizontal.width),
    };
  });
  expect(bounds.width).toBeGreaterThan(1);
  expect(bounds.end).toBeCloseTo(bounds.height / 2, 1);
  expect(bounds.top).toBeCloseTo(bounds.end, 1);
  const input = await search.boundingBox();
  const row = await leaf.boundingBox();
  expect(row.y).toBeGreaterThanOrEqual(input.y + input.height);
  expect(await area.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("Goose can return to All after removing the last shown model", { tag: "@server-changes" }, async ({ page }) => {
  await installBrowserDefaults(page);
  const status = fixture();
  status.providers.shift();
  await page.route("**/api/goose/**", (route) => {
    if (route.request().url().endsWith("/visibility")) {
      status.providers[0].models[1].visibility = "hidden";
    }
    return route.fulfill({ json: status });
  });
  await page.goto("/settings/goose");
  const tree = page.locator("caffold-goose-model-tree");
  await expect(tree.getByRole("button", { name: "Shown" })).toBeEnabled();
  await activateActionHint(page, "Select Shown");
  await tree.getByRole("button", { name: /gpt-oss/ }).click();
  await expect(tree.getByRole("status")).toContainText("Choose models in All");
  await tree.getByRole("button", { name: "All" }).click();
  await expect(tree.getByRole("button", { name: /^OpenRouter/ })).toContainText("0/396");
});

test(
  "Goose keeps the confirmed choice after a save fails",
  { tag: "@all-viewports" },
  async ({ page }, info) => {
    await installBrowserDefaults(page);
    const status = fixture();
    await page.route("**/api/goose/**", (route) =>
      route.request().url().endsWith("/visibility")
        ? route.fulfill({
            status: 409,
            json: {
              error: { code: "goose_action_failed", message: "Could not save" },
            },
          })
        : route.fulfill({ json: status }),
    );
    await page.goto("/settings/goose");
    const tree = page.locator("caffold-goose-model-tree");
    await tree.getByRole("searchbox").fill("nano");
    const row = tree.getByRole("button", { name: /gpt-4.1-nano/ });
    await row.click();
    await expect(page.locator(".settings-goose-message")).toContainText(
      "Could not save",
    );
    await expect(row).toHaveAttribute("aria-pressed", "false");
    await setPageDisplayLocale(page, "ar");
    await expect(tree.getByRole("searchbox")).toBeVisible();
    await expect(page.locator('caffold-settings-goose-page [data-key="path"] code')).toHaveText("\u2066/opt/bin/goose\u2069");
    await captureReviewScreenshot(page, info, "goose-model-tree-rtl");
  },
);

test("Goose offers models to show when its default uses another harness", { tag: "@server-steady" }, async ({ page }) => {
  await installBrowserDefaults(page);
  const status = fixture();
  status.providers.shift();
  await page.route("**/api/goose/**", (route) =>
    route.fulfill({ json: status }),
  );
  await page.goto("/settings/goose");
  const owner = page.locator("caffold-settings-goose-page");
  await expect(owner.getByText(/No supported Goose default\. Choose models to show in Tasks/)).toBeVisible();
  await owner.getByRole("button", { name: /OpenRouter/ }).click();
  await owner.getByRole("button", { name: /^openai\s/ }).click();
  await expect(owner.getByRole("button", { name: /gpt-oss/ })).toBeEnabled();
});

test("Goose ignores the former page's refresh after returning to Settings", { tag: "@server-changes" }, async ({ page }) => {
  await installBrowserDefaults(page);
  const older = fixture();
  const newer = fixture();
  newer.providers[1].models[0].visibility = "shown";
  let requests = 0;
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route("**/api/goose/**", async (route) => {
    if (route.request().method() === "POST" && ++requests === 1) {
      await held;
      return route.fulfill({ json: older });
    }
    return route.fulfill({ json: newer });
  });

  await page.goto("/settings/goose");
  const owner = page.locator("caffold-settings-goose-page");
  await expect.poll(() => requests).toBe(1);
  const nav = page.locator('nav[aria-label="Settings sections"]');
  await nav.getByRole("button", { name: "Appearance", exact: true }).click();
  await expect(owner).toBeHidden();
  await nav.getByRole("button", { name: "Goose", exact: true }).click();
  await expect.poll(() => requests).toBe(2);
  await expect(owner.getByRole("button", { name: "Refresh", exact: true })).toBeEnabled();
  const done = page.waitForResponse(response => new URL(response.url()).pathname === "/api/goose/refresh");
  release();
  await (await done).finished();
  await owner.getByRole("searchbox").fill("nano");
  await expect(owner.getByRole("button", { name: /gpt-4.1-nano/ })).toHaveAttribute("aria-pressed", "true");
});

test("an unreadable Goose version does not claim the CLI is missing or refresh providers", { tag: "@server-steady" }, async ({ page }) => {
  await installBrowserDefaults(page);
  const status = { ...fixture(), installation: { state: "unavailable", error: "Inspection failed" } };
  let refreshed = false;
  await page.route("**/api/goose/**", route => {
    if (route.request().method() === "POST") refreshed = true;
    return route.fulfill({ json: status });
  });
  await page.goto("/settings/goose");
  const owner = page.locator("caffold-settings-goose-page");
  await expect(owner).toContainText("Inspection failed");
  await expect(owner).not.toContainText("Install Goose CLI");
  await expect(owner.getByRole("searchbox")).toHaveCount(0);
  expect(refreshed).toBe(false);
});
