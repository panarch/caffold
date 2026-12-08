import { expect, test } from "@playwright/test";
import { installBrowserDefaults, mockCodexStatus } from "./support/browser-defaults.js";
import { buttonLook, sharedButtonLook } from "./support/button-look.js";
import { mockAgentModels } from "./support/task-fixtures.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
  await mockAgentModels(page);
});

// The pages that show actions without a failure or a running server.
const PAGES = [
  "appearance",
  "fonts",
  "voice",
  "name-and-icon",
  "remote-access",
  "notifications",
  "decision-model",
  "codex",
  "claude",
  "grok",
  "antigravity",
  "copilot",
  "about",
];

// Icon-only actions use the shared icon button instead.
const ICON_ONLY = ".settings-inline-reset, .settings-fonts-reset";

test("draws every Settings action as a shared button whose icon shows before a one-line label", { tag: "@desktop" }, async ({
  page,
}) => {
  // Appearance shows its Theme reset once the theme is not the default.
  await page.addInitScript(() => {
    const key = "caffold:settings";
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key) ?? "{}"), themeMode: "light" }));
  });
  for (const name of PAGES) {
    await page.goto(`/settings/${name}`);
    const owner = page.locator(`caffold-settings-${name}-page`);
    await expect(owner.locator(".settings-button:visible").first()).toBeVisible();
    const actions = await owner.evaluate((host, iconOnly) => {
      // The page's own root and the Settings components that draw its actions.
      const roots = [host.shadowRoot];
      for (const element of host.shadowRoot.querySelectorAll("caffold-settings-refresh-button, caffold-settings-runtime")) {
        roots.push(element.shadowRoot);
      }
      const size = (root, token) => {
        const probe = document.createElement("div");
        probe.style.height = `var(${token})`;
        root.append(probe);
        const { height } = probe.getBoundingClientRect();
        probe.remove();
        return height;
      };
      return roots.flatMap((root) => {
        const iconSize = size(root, "--interface-icon-size");
        const controlHeight = size(root, "--interface-control-visual-size");
        return [...root.querySelectorAll("button, a.settings-button")]
          .filter((action) => action.checkVisibility())
          .map((action) => {
            action.scrollIntoView({ block: "center" });
            const icon = action.querySelector("svg");
            const box = icon?.getBoundingClientRect();
            const hit = box && root.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
            // A turning Refresh icon's box grows with the turn; its own size does not.
            const style = icon && getComputedStyle(icon);
            const textOnly = !action.matches(iconOnly);
            return {
              label: action.textContent.replace(/\s+/g, " ").trim(),
              shared: !textOnly || action.classList.contains("settings-button"),
              iconFirst: !textOnly || action.firstElementChild?.localName === "svg" || action.firstElementChild?.firstElementChild?.localName === "svg",
              iconSized: Boolean(style) && Math.abs(parseFloat(style.width) - iconSize) < 0.5 && Math.abs(parseFloat(style.height) - iconSize) < 0.5,
              // The surface sits under the icon, not over it.
              iconOnTop: Boolean(hit) && icon.contains(hit),
              oneLine: !textOnly || Math.abs(action.getBoundingClientRect().height - controlHeight) < 0.5,
            };
          });
      });
    }, ICON_ONLY);
    expect(actions.length, name).toBeGreaterThan(0);
    for (const action of actions) {
      expect(action, `${name}: ${action.label}`).toEqual({
        ...action,
        shared: true,
        iconFirst: true,
        iconSized: true,
        iconOnTop: true,
        oneLine: true,
      });
    }
  }

  await page.goto("/settings/voice");
  const download = page.locator("caffold-settings-voice-page .settings-button:visible").first();
  await expect(download).toBeVisible();
  expect(await buttonLook(download)).toEqual(await sharedButtonLook(page));
});

test("stands a key field and its buttons one height on the line they share", { tag: ["@desktop", "@phone"] }, async ({
  page,
}) => {
  await page.goto("/settings/voice");
  const row = page.locator('caffold-settings-voice-page [data-provider="openai"] .settings-voice-key-row');
  const field = row.locator("input");
  const save = row.getByRole("button", { name: "Save key" });
  await expect(save).toBeVisible();
  const [fieldBox, saveBox] = await Promise.all([field.boundingBox(), save.boundingBox()]);
  if (Math.abs(fieldBox.y - saveBox.y) < 1) {
    expect(Math.abs(fieldBox.height - saveBox.height)).toBeLessThanOrEqual(0.5);
  } else {
    // A narrow page moves the buttons below the field; they keep the shared height.
    expect(saveBox.height).toBeLessThan(fieldBox.height + 0.5);
  }

  await page.goto("/settings/name-and-icon");
  const name = page.locator("caffold-settings-name-and-icon-page").getByLabel("Name", { exact: true });
  const nameSave = page.locator("caffold-settings-name-and-icon-page").getByRole("button", { name: "Save", exact: true });
  await expect(nameSave).toBeVisible();
  const [nameBox, nameSaveBox] = await Promise.all([name.boundingBox(), nameSave.boundingBox()]);
  expect(Math.abs(nameBox.height - nameSaveBox.height)).toBeLessThanOrEqual(0.5);
});

test("colors a recommended action like the primary action and an unavailable one gray", { tag: "@server-steady" }, async ({
  page,
}) => {
  const outdated = mockCodexStatus({ readiness: { ...mockCodexStatus().readiness, state: "restartRequired" } });
  await page.route(/\/api\/codex\/status(?:\?|$)/, (route) => route.fulfill({ json: outdated }));
  await page.goto("/settings/codex");
  const codex = page.locator("caffold-settings-codex-page");
  const restart = codex.getByRole("button", { name: "Restart runtime" });
  const update = codex.locator('[data-action="open-codex-update"]');
  await expect(restart).toBeEnabled();
  await expect(update).toBeDisabled();

  const colors = (locator) =>
    locator.evaluate((element) => {
      const style = getComputedStyle(element);
      return [style.borderTopColor, style.backgroundColor, style.color];
    });
  const tokens = (names) =>
    page.evaluate((list) => {
      const probe = document.createElement("div");
      document.body.append(probe);
      const values = list.map(([property, token]) => {
        probe.style.setProperty(property, `var(${token})`);
        return getComputedStyle(probe).getPropertyValue(property);
      });
      probe.remove();
      return values;
    }, names);
  expect(await colors(restart)).toEqual(
    await tokens([
      ["border-top-color", "--primary-action-border"],
      ["background-color", "--primary-action-bg"],
      ["color", "--primary-action-fg"],
    ]),
  );
  expect(await colors(update)).toEqual(
    await tokens([
      ["border-top-color", "--border"],
      ["background-color", "--surface"],
      ["color", "--disabled-text"],
    ]),
  );
});
