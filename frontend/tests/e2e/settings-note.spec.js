import { expect, test } from "@playwright/test";
import { installBrowserDefaults } from "./support/browser-defaults.js";
import { routeHostFaces } from "./support/host-fonts.js";
import { mockAgentModels } from "./support/task-fixtures.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
  await mockAgentModels(page);
});

const JETBRAINS = {
  id: "jetbrains-mono",
  name: "JetBrains Mono",
  role: "code",
  nerdFont: false,
  bytes: 186_752,
  downloadBytes: 191_151,
  source: "JetBrains/JetBrainsMono v2.304",
  state: "absent",
};

// How far a line of text sits from an element's start edge: its border and padding.
function inset(locator) {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(style.paddingLeft);
  });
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

test("explains a font the host lacks in a gray box whose text starts where field text starts", { tag: ["@desktop", "@phone"] }, async ({
  page,
}) => {
  await page.addInitScript(() =>
    localStorage.setItem("caffold:settings", JSON.stringify({ codeTypefacePreset: "jetbrains-mono" })),
  );
  await page.route("**/api/fonts", (route) => route.fulfill({ json: { presets: [JETBRAINS], uploads: [] } }));
  await routeHostFaces(page, ["jetbrains-mono"]);
  await page.route("**/api/fonts/jetbrains-mono/faces", (route) =>
    route.fulfill({ status: 404, json: { error: { code: "font_not_found" } } }),
  );
  await page.goto("/settings/fonts");
  const row = page.locator('caffold-settings-fonts-page [data-typeface-role="code"]');
  const note = row.locator("caffold-settings-note");
  await expect(note).toContainText("JetBrains Mono isn't on this host");

  await expect(note).toHaveAttribute("role", "note");
  const look = await note.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      background: style.backgroundColor,
      color: style.color,
      edge: style.borderLeftColor,
      edges: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
      radius: style.borderTopLeftRadius,
    };
  });
  expect(look).toEqual({
    background: await tokenValue(page, "background-color", "--surface-subtle"),
    color: await tokenValue(page, "color", "--muted"),
    edge: await tokenValue(page, "border-left-color", "--border-subtle"),
    edges: ["1px", "1px", "1px", "1px"],
    radius: "5px",
  });
  expect(Math.abs((await inset(note)) - (await inset(row.locator("select"))))).toBeLessThanOrEqual(0.5);

  const [box, download] = await Promise.all([
    note.boundingBox(),
    note.getByRole("button", { name: "Download JetBrains Mono" }).boundingBox(),
  ]);
  expect(download.x).toBeGreaterThanOrEqual(box.x);
  expect(download.x + download.width).toBeLessThanOrEqual(box.x + box.width);
  expect(download.y + download.height).toBeLessThanOrEqual(box.y + box.height);
});

test("explains Remote Access being read-only in the same gray box", { tag: "@server-steady" }, async ({ page }) => {
  await page.route(/\/api\/tailscale\/status(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        state: "ready",
        reasonCode: "readyReason",
        diagnosticMessage: "ready diagnostic from the Caffold server.",
        tailnetUrl: "https://caffold-review-host.long-tailnet-name.ts.net/",
        canManage: false,
      },
    }),
  );
  await page.goto("/settings/remote-access");
  const note = page.locator("caffold-settings-remote-access-page caffold-settings-note");
  await expect(note).toHaveText(/Serve settings are read-only/);
  await expect(note).toHaveAttribute("role", "note");
  await expect(note).toHaveClass("settings-remote-readonly");
});
