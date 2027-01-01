import { test, expect } from "@playwright/test";
import {
  activateActionHint,
  badgeAtRowEndMiddle,
  popoverActionHintDialog,
} from "./support/action-hints.js";
import { installAgentCatalog } from "./support/agent-catalog-fixture.js";
import { installExternalModuleDefaults } from "./support/browser-defaults.js";
import { waitForInitialRoute } from "./support/initial-route.js";
import { importPageModule } from "./support/page-modules.js";

test(
  "pairs a fresh browser, edits its alias, and revokes only that browser",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page, browser, baseURL }, testInfo) => {
    // Two independent first loads and a full registration and revocation.
    test.setTimeout(60_000);

    await installExternalModuleDefaults(page);
    await installAgentCatalog(page);
    await page.clock.install();

    const panel = await openDevices(page);
    await expect(panel).toBeVisible();

    const other = await browser.newContext({
      baseURL,
      storageState: { cookies: [], origins: [] },
      locale: "ko-KR",
      viewport: page.viewportSize(),
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Version/26.0 Safari/605.1.15",
    });

    try {
      // iPad Safari can send the same user agent as desktop Safari.
      await other.addInitScript(() => {
        Object.defineProperty(navigator, "platform", { value: "MacIntel" });
        Object.defineProperty(navigator, "maxTouchPoints", { value: 5 });
      });

      const guest = await other.newPage();
      await installExternalModuleDefaults(guest);
      await guest.clock.install();

      const requested = [];
      guest.on("request", (request) => requested.push(new URL(request.url()).pathname));
      await guest.goto("/settings/devices");

      await expect(guest.getByRole("heading", { name: "기기 인증" })).toBeVisible();
      await expect(guest.locator("#key")).toBeFocused();
      expect(
        requested.every((path) =>
          ["/settings/devices", "/assets/icons/caffold.png", "/api/auth/session"].includes(path),
        ),
      ).toBe(true);
      await expect(guest.locator("details")).not.toHaveAttribute("open");
      await expect(guest.getByRole("button", { name: "연결하기" }).locator("svg")).toBeVisible();
      await guest.screenshot({ path: testInfo.outputPath("entry-closed.png") });

      await guest.locator("summary").click();
      await expect(guest.locator("details")).toContainText("caffold auth pair");
      await expect(guest.locator("details")).toContainText("설정 → 기기 관리 → 새 기기 추가");
      const fits = await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
      expect(fits).toBe(true);
      await guest.screenshot({ path: testInfo.outputPath("entry.png") });

      await guest.keyboard.press("Escape");
      await expect(guest.locator("summary")).toBeFocused();
      await expect(guest.locator("details")).not.toHaveAttribute("open");

      const add = panel.getByRole("button", { name: "Add device" });
      if (testInfo.project.name === "desktop") await activateActionHint(page, /Add device$/);
      else await add.click();

      const dialog = panel.locator("caffold-form-dialog");
      const key = await dialog.locator("code").innerText();
      await expect(
        dialog.getByRole("button", { name: "Copy pairing key", exact: true }),
      ).toBeVisible();

      await installAgentCatalog(guest);
      await guest.locator("#key").fill(key.toLowerCase().replaceAll("-", " "));
      const registered = guest.waitForResponse(
        (response) =>
          response.request().isNavigationRequest() &&
          new URL(response.url()).pathname === "/settings/devices",
      );
      const activity = guest.waitForEvent("requestfinished", (request) =>
        request.url().endsWith("/api/auth/activity"),
      );
      await guest.locator("#key").press("Enter");
      expect((await registered).status()).toBe(200);
      const completed = await activity;
      expect((await completed.response()).status()).toBe(204);
      expect(await completed.headerValue("x-caffold-ipad")).toBe("1");

      await expect(guest.locator("caffold-settings-devices-page")).toBeVisible();
      await waitForInitialRoute(guest);
      expect(await guest.evaluate(() => document.cookie.includes("caffold-"))).toBe(false);

      const session = await guest.request.head("/api/auth/session");
      expect(session.status()).toBe(204);
      expect(session.headers()["cache-control"]).toBe("no-store");

      await page.keyboard.press("Escape");
      await expect(add).toBeFocused();

      const rows = panel.locator("article");
      const current = guest.locator("caffold-settings-devices-page article p:has(> strong) > code");
      const id = await current.innerText();
      const row = rows.filter({ has: page.locator("p > code", { hasText: id }) });
      await page.clock.fastForward(5_000);
      await expect(row.locator("h4")).toHaveText("Safari · iPadOS");

      await row.locator(".more").click();
      await expect(row.locator(":popover-open button")).toHaveText(["Edit alias", "Revoke device"]);
      await page.screenshot({ path: testInfo.outputPath("actions.png") });

      await row.getByRole("button", { name: "Edit alias" }).click();
      const alias = dialog.locator("input");
      await expect(alias).toBeFocused();
      await expect(dialog.getByRole("button", { name: "Cancel" }).locator("svg")).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Save" }).locator("svg")).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath("alias.png") });

      const name = "Test tablet " + "T".repeat(60);
      await alias.fill(name);
      await alias.press("Enter");

      await expect(row).toContainText(name);
      await expect(row.locator(".more")).toBeFocused();
      expect(await row.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath("devices.png") });

      await row.locator(".more").click();
      await row.getByRole("button", { name: "Revoke device" }).click();
      await expect(dialog).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath("revoke.png") });

      await page.keyboard.press("Escape");
      await expect(row.locator(".more")).toBeFocused();

      await row.locator(".more").click();
      await row.getByRole("button", { name: "Revoke device" }).click();
      await dialog.getByRole("button", { name: "Revoke device" }).click();

      await expect(row).toHaveCount(0);
      await expect(add).toBeFocused();
      await guest.clock.fastForward(5_000);
      await expect(guest.locator("#key")).toBeVisible();
      await expect(panel).toBeVisible();

      await panel.getByRole("button", { name: "Auth log" }).click();
      await expect(panel.getByRole("region", { name: "Auth log" })).toContainText("Device revoked");
    } finally {
      await other.close();
    }
  },
);

test(
  "device icons and actions stay on the first name line at every width",
  { tag: "@all-viewports" },
  async ({ page }) => {
    await installExternalModuleDefaults(page);
    await installAgentCatalog(page);

    const names = ["Desk", "Tablet " + "T".repeat(70), "", "Unknown"];
    const agents = ["Safari on Mac OS X", "Safari on Mac OS X", "iPhone Safari", ""];
    const issuers = ["host", "ABCD22", "ABCD23", "ABCD24"];

    await page.route("**/api/auth/devices", (route) =>
      route.fulfill({
        json: names.map((alias, i) => ({
          alias,
          id: "ABCD2" + (i + 2),
          browser: agents[i],
          ipad: i === 1,
          isCurrent: i === 0,
          issuer: issuers[i],
          registeredAt: 1760000000,
          lastUsedAt: 1760000200,
        })),
      }),
    );

    const panel = await openDevices(page);
    const rows = panel.locator("article");
    await expect(rows).toHaveCount(names.length);
    await expect(rows.nth(0)).toContainText("Safari · macOS");
    await expect(rows.nth(1)).toContainText("Safari · iPadOS");
    await expect(rows.locator("dd:last-child")).toHaveText([
      "Host",
      "Desk (ABCD22)",
      `${names[1]} (ABCD23)`,
      "Safari · iOS (ABCD24)",
    ]);

    const icons = new Set();
    for (const row of await rows.all()) {
      const symbol = row.locator(":scope > svg");
      await expect(symbol).toBeVisible();
      icons.add(await symbol.innerHTML());

      const layout = await row.evaluate((el) => {
        const title = el.querySelector("h4 bdi").getClientRects()[0];
        const middle = (box) => box.top + box.height / 2;
        const icon = el.querySelector(":scope > svg").getBoundingClientRect();
        const menu = el.querySelector(".more").getBoundingClientRect();
        const facts = [...el.querySelectorAll("dd")].map((dd) => dd.getBoundingClientRect());

        return {
          separateLines:
            facts.length === 3 &&
            facts.slice(1).every((r, i) => r.top >= facts[i].bottom && r.left === facts[0].left),
          inBounds:
            el.scrollWidth <= el.clientWidth && icon.right <= title.left && title.right <= menu.left,
          iconSize: [icon.width, icon.height],
          offset: Math.max(
            Math.abs(middle(icon) - middle(title)),
            Math.abs(middle(menu) - middle(title)),
          ),
        };
      });

      expect(layout.inBounds).toBe(true);
      expect(layout.separateLines).toBe(true);
      expect(layout.iconSize[0]).toBe(layout.iconSize[1]);
      expect(layout.offset).toBeLessThanOrEqual(1);
    }

    expect(icons.size).toBe(4);
  },
);

test(
  "long device labels wrap before they push the issuing ID off a narrow screen",
  { tag: "@phone" },
  async ({ page }) => {
    await installExternalModuleDefaults(page);
    await installAgentCatalog(page);
    await page.setViewportSize({ width: 320, height: 580 });

    await page.route("**/api/server/settings", (route) =>
      route.fulfill({
        json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ru" },
      }),
    );
    await page.route("**/api/auth/devices", (route) =>
      route.fulfill({
        json: [
          {
            alias: "",
            id: "ABCD22",
            browser: "iPad Safari",
            isCurrent: true,
            issuer: "AKBR28",
            registeredAt: 1760000000,
            lastUsedAt: 1760000200,
          },
        ],
      }),
    );

    const panel = await openDevices(page);
    const settings = await importPageModule(page, "/assets/settings.js");
    await settings.evaluate((s) => s.setAppearanceRangeSetting("interfaceScalePercent", 120));

    await expect(page.locator("html")).toHaveAttribute("lang", "ru");
    const issuer = panel.locator("dd").last();
    await expect(issuer).toHaveText("AKBR28");

    const fits = (el) => el.scrollWidth <= el.clientWidth;
    expect(await issuer.evaluate(fits)).toBe(true);
    expect(await panel.locator(".scroll").evaluate(fits)).toBe(true);
  },
);

test(
  "device actions follow the control color in both themes",
  { tag: ["@server-steady", "@webkit"] },
  async ({ page }, testInfo) => {
    await installExternalModuleDefaults(page);
    await installAgentCatalog(page);
    await page.route("**/api/server/settings", (route) =>
      route.fulfill({
        json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ko" },
      }),
    );

    const panel = await openDevices(page);
    const button = panel.locator("article .more").first();
    const settings = await importPageModule(page, "/assets/settings.js");
    await expect(page.locator("#app-startup")).toBeHidden();
    await expect(page.locator("#settings-workspace-title")).toHaveText("기기 관리");

    for (const mode of ["light", "dark"]) {
      await settings.evaluate((s, mode) => s.setThemeMode(mode), mode);
      await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
      const expected = await panel.evaluate((owner) => {
        const probe = document.createElement("span");
        probe.style.color = "var(--control-fg)";
        owner.shadowRoot.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      });

      await expect(button).toHaveCSS("color", expected);
      await expect(button.locator("svg")).toHaveCSS("color", expected);

      await button.click();
      await panel.getByRole("button", { name: "이름 변경" }).click();
      const form = panel.locator("caffold-form-dialog");
      await expect(form.getByRole("textbox", { name: /^기기 이름/ })).toBeFocused();
      await form.getByRole("button", { name: "취소" }).click();
      await expect(button).toBeFocused();
      await expect(button).toHaveCSS("color", expected);
      await page.screenshot({ path: testInfo.outputPath(`device-controls-${mode}.png`) });
    }
  },
);

test(
  "device actions use the menu's trailing hint space and return focus after renaming is cancelled",
  { tag: ["@server-steady", "@webkit"] },
  async ({ page }) => {
    await installExternalModuleDefaults(page);
    await installAgentCatalog(page);

    await page.route("**/api/server/settings", (route) =>
      route.fulfill({
        json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ko" },
      }),
    );

    const panel = await openDevices(page);
    const opener = panel.locator("article .more").first();
    await expect(page.locator("#settings-workspace-title")).toHaveText("기기 관리");
    await expect(panel.locator("article").first().locator("dt")).toHaveText([
      "등록 시각",
      "마지막 사용",
      "키 발급처",
    ]);
    await expect(panel.getByRole("button", { name: "인증 로그" })).toBeVisible();

    await opener.click();
    const choices = panel.locator(":popover-open > button");
    await expect(choices).toHaveText(["이름 변경", "기기 해제"]);
    const width = (await choices.first().boundingBox()).width;

    await page.keyboard.press("f");
    const hints = popoverActionHintDialog(page);
    const rename = hints.getByLabel(/ — 이름 변경$/);
    await expect(rename).toBeVisible();

    for (const [hint, button] of [
      [rename, choices.first()],
      [hints.getByLabel(/ — 기기 해제$/), choices.last()],
    ]) {
      await expect
        .poll(() => badgeAtRowEndMiddle(hint, button))
        .toEqual({ atEnd: true, middle: true });
      const text = await button.locator("span:last-child").boundingBox();
      expect(text.x + text.width).toBeLessThan((await hint.boundingBox()).x);
    }

    expect((await choices.first().boundingBox()).width).toBe(width);

    await page.keyboard.type((await rename.getAttribute("data-action-hint-code")).toLowerCase());
    const form = panel.locator("caffold-form-dialog");
    const dialog = form.getByRole("dialog", { name: "이름 변경" });
    await expect(dialog).toBeVisible();
    await expect(form.getByRole("textbox", { name: /^기기 이름/ })).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(opener).toBeFocused();
  },
);

test(
  "the auth log opens on demand and retains older events while its dialog scrolls",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, testInfo) => {
    await installExternalModuleDefaults(page);
    await installAgentCatalog(page);

    const first = Array.from({ length: 50 }, (_, i) => `Security event ${60 - i}`);
    const last = Array.from({ length: 10 }, (_, i) => `Security event ${10 - i}`);
    let updated = false;
    const reads = [];

    await page.route("**/api/auth/devices", (route) =>
      route.fulfill({
        json: [
          {
            alias: updated ? "Updated" : "Original",
            id: "AKBR28",
            browser: "Safari",
            isCurrent: true,
            issuer: "host",
            registeredAt: 1760000000,
            lastUsedAt: 1760000200,
          },
        ],
      }),
    );

    await page.route("**/api/auth/events*", (route) => {
      const before = new URL(route.request().url()).searchParams.get("before");
      reads.push(before);

      const lines = updated ? ["New event", ...first.slice(0, 49)] : first;
      return route.fulfill({
        json: before === "10" ? { lines: last, before: null } : { lines, before: 10 },
      });
    });

    await page.clock.install();
    const panel = await openDevices(page);
    await expect(panel.locator("h4")).toHaveText("Original");

    const opener = panel.getByRole("button", { name: "Auth log" });
    const dialog = panel.getByRole("dialog", { name: "Auth log" });
    await expect(dialog).toHaveCount(0);
    expect(reads).toEqual([]);

    if (testInfo.project.name === "desktop") await activateActionHint(page, /Auth log$/);
    else await opener.click();
    await expect(dialog).toBeVisible();

    const log = panel.getByRole("region", { name: "Auth log" });
    const older = log.getByRole("button", { name: "Show older events" });
    const lines = log.locator("code");
    await expect(lines).toHaveText(first);

    const close = dialog.getByRole("button", { name: "Close" });
    await expect(close).toBeInViewport();

    const outside = panel.locator(".scroll");
    const outerHeight = await outside.evaluate((el) => el.scrollHeight);
    const height = await log.evaluate((el) => el.clientHeight);
    expect(await log.evaluate((el) => el.scrollHeight)).toBeGreaterThan(height);

    if (testInfo.project.name === "desktop") {
      await page.keyboard.press("s");
      await expect(panel.locator("caffold-content-dialog .scroll-mode-status")).toContainText(
        "Scroll: Auth log",
      );
      await page.keyboard.press("j");
      await expect.poll(() => log.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      await page.keyboard.press("Escape");
      await expect(dialog).toBeVisible();
    }

    await log.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(older).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath("history-more.png") });

    await older.click();
    await expect(lines).toHaveText([...first, ...last]);
    await expect(older).toHaveCount(0);
    expect(await log.evaluate((el) => el.clientHeight)).toBe(height);
    expect(await outside.evaluate((el) => el.scrollHeight)).toBe(outerHeight);

    await log.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    const position = await log.evaluate((el) => el.scrollTop);

    updated = true;
    await page.clock.fastForward(5_000);
    await expect(panel.locator("h4")).toHaveText("Updated");
    await expect(lines).toHaveText([...first, ...last]);
    await expect(lines.last()).toBeInViewport();
    await expect(close).toBeInViewport();
    expect(await log.evaluate((el) => el.scrollTop)).toBe(position);

    await log.evaluate((el) => {
      el.scrollTop = 0;
    });
    await page.clock.fastForward(5_000);
    await expect(lines.first()).toHaveText("New event");

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();

    await opener.click();
    await expect(lines).toHaveCount(50);
    await close.click();
    await expect(opener).toBeFocused();
  },
);

test(
  "a failed history page retries the same cursor without losing the devices or earlier lines",
  { tag: ["@server-changes", "@webkit"] },
  async ({ page }) => {
    await installExternalModuleDefaults(page);
    await installAgentCatalog(page);

    const reads = [];
    await page.route("**/api/auth/events*", (route) => {
      const before = new URL(route.request().url()).searchParams.get("before");
      const firstAttempt = !reads.includes(before);
      reads.push(before);

      if (firstAttempt) return route.fulfill({ status: 503 });
      return route.fulfill({
        json: before ? { lines: ["Older"], before: null } : { lines: ["Latest"], before: 7 },
      });
    });

    const panel = await openDevices(page);
    const trigger = panel.getByRole("button", { name: "Auth log" });
    await expect(panel.locator("article").first()).toBeVisible();

    await trigger.click();
    const log = panel.getByRole("region", { name: "Auth log" });
    const retry = log.getByRole("button", { name: "Retry" });
    await retry.click();

    await log.getByRole("button", { name: "Show older events" }).click();
    await expect(retry).toBeVisible();
    await expect(log.locator("code")).toHaveText(["Latest"]);

    await retry.click();
    await expect(log.locator("code")).toHaveText(["Latest", "Older"]);
    expect(reads.slice(0, 2)).toEqual([null, null]);
    expect(reads.filter(Boolean)).toEqual(["7", "7"]);

    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await expect(panel.getByRole("alert")).toHaveCount(0);
    await expect(panel.locator("article").first()).toBeVisible();
  },
);

test(
  "a failed session check offers retry without loading the workspace or replaying a key",
  { tag: ["@server-changes", "@webkit"] },
  async ({ page, context }) => {
    await context.clearCookies();

    const pending = Promise.withResolvers();
    const checks = [];
    await page.route("**/api/auth/session", async (route) => {
      checks.push(route.request().method());
      if (checks.length === 1) {
        await pending.promise;
        await route.fulfill({ status: 503 });
      } else {
        await route.continue();
      }
    });

    const requests = [];
    page.on("request", (request) => requests.push(new URL(request.url()).pathname));
    await page.goto("/notes/original?view=detail");

    await expect.poll(() => checks).toEqual(["HEAD"]);
    await expect(page.locator("form")).toBeHidden();

    pending.resolve();
    const retry = page.getByRole("button", { name: "Retry" });
    await expect(retry).toBeFocused();
    await expect(retry.locator("svg")).toBeVisible();
    await expect(page.locator("progress")).toBeHidden();
    await retry.press("Enter");

    const input = page.locator("#key");
    await expect(input).toBeFocused();
    await expect(page.locator("progress")).toBeHidden();
    await input.fill("AAAA-BBBB-CCCC-DDDD");
    await input.press("Enter");

    await expect(page.locator("#error")).toContainText("Invalid, expired or used");
    await expect(input).toBeFocused();

    expect(checks).toEqual(["HEAD", "HEAD"]);
    expect(requests.filter((path) => path === "/api/auth/pair")).toHaveLength(1);
    expect(
      requests.every((path) =>
        [
          "/notes/original",
          "/assets/icons/caffold.png",
          "/api/auth/session",
          "/api/auth/pair",
        ].includes(path),
      ),
    ).toBe(true);
    await expect(page).toHaveURL(/\/notes\/original\?view=detail$/);
  },
);

test(
  "closing a pending pairing dialog retires its key and an expired key cannot be copied",
  { tag: ["@server-changes", "@webkit"] },
  async ({ page }) => {
    await installExternalModuleDefaults(page);
    await installAgentCatalog(page);

    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    let issued = 0;
    await page.route("**/api/auth/pairing-keys", async (route) => {
      const number = ++issued;
      if (number === 1) {
        started.resolve();
        await release.promise;
      }

      if (number === 2) return route.fulfill({ status: 503 });
      return route.fulfill({
        json: {
          key: "AAAA-BBBB-CCCC-DDDD",
          now: 100,
          expiresAt: number === 1 ? 400 : 100,
        },
      });
    });

    const panel = await openDevices(page);
    const add = panel.getByRole("button", { name: "Add device" });
    const dialog = panel.locator("caffold-form-dialog");

    await add.click();
    await started.promise;
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(add).toBeFocused();

    await add.click();
    await expect(dialog.getByRole("alert")).toContainText("Could not complete");

    const completed = page.waitForResponse(
      (response) => response.url().endsWith("/api/auth/pairing-keys") && response.ok(),
    );
    release.resolve();
    const response = await completed;
    await response.finished();

    await expect(dialog.getByRole("alert")).toContainText("Could not complete");
    await expect(dialog.locator("code")).toHaveCount(0);
    await page.keyboard.press("Escape");

    await add.click();
    await expect(dialog).toContainText("Key expired");
    await expect(dialog.locator("caffold-copy-value")).toHaveCount(0);

    await page.keyboard.press("Escape");
    await expect(add).toBeFocused();
  },
);

test(
  "remote plain HTTP never asks for a pairing key",
  { tag: "@server-steady" },
  async ({ page, context }) => {
    await context.clearCookies();

    const entry = await page.request.get("/settings/devices");
    const body = await entry.text();
    const requests = [];

    await page.route("http://remote.invalid/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      requests.push(path);
      if (path === "/settings/devices") return route.fulfill({ body, contentType: "text/html" });
      return route.abort();
    });

    await page.goto("http://remote.invalid/settings/devices");

    await expect(page.locator("#offline")).toContainText("HTTPS");
    await expect(page.locator("#key")).toBeHidden();
    await expect(page.locator("button:visible")).toHaveCount(0);
    expect(requests.some((path) => path.startsWith("/api/"))).toBe(false);
  },
);

async function openDevices(page) {
  await page.goto("/settings/devices");
  await waitForInitialRoute(page);
  return page.locator("caffold-settings-devices-page");
}
