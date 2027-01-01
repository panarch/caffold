import { expect, test } from "@playwright/test";
import { activateActionHint, enterActionHints } from "./support/action-hints.js";
import { installBrowserDefaults } from "./support/browser-defaults.js";
import { formDialog, formDialogWindow } from "./support/form-dialog.js";
import { waitForInitialRoute } from "./support/initial-route.js";
import { importPageModule } from "./support/page-modules.js";
import { captureReviewScreenshot } from "./support/task-fixtures.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

const surface = "caffold-settings-previews-page";
const localUrl = "http://localhost:5241";
const remoteUrl = "https://studio.long-tailnet-name.ts.net:8459";

function item(n, title, description = "") {
  const previewId = `90000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
  return { previewId, title, description, url: `${remoteUrl}/${previewId}/` };
}

function catalog() {
  return {
    server: { localUrl, remote: { state: "ready", url: remoteUrl } },
    groups: [
      {
        kind: "bot", id: "planner", name: "나침반",
        items: [
          item(1, "주간 일정 보기", "이번 주 회의와 마감 일정을 요일별로 모았습니다."),
          item(2, "월간 캘린더", "한 달 동안의 주요 일정과 마감일을 달력에서 한눈에 확인합니다."),
        ],
      },
      {
        kind: "task", id: "layout", name: "프리뷰 목록 다듬기",
        items: [
          item(3, "삭제 버튼 위쪽 정렬", "설명이 여러 줄이어도 삭제 버튼을 제목과 같은 높이에 둡니다."),
          item(4, "삭제 버튼 가운데 정렬", "제목과 설명을 합친 높이에 맞춰 삭제 버튼을 배치합니다."),
        ],
      },
    ],
  };
}

test("Web Previews groups entries under their owners, with readable addresses and inset rows",
  { tag: "@all-viewports" }, async ({ page }, testInfo) => {
    const data = catalog();
    const long = "2026-12-29-calendar-".repeat(10);
    data.groups.push({
      kind: "task", id: "narrow", name: long,
      items: [item(5, long, long), item(6, "More", long)],
    });
    await page.route("**/api/previews", (route) => route.fulfill({ json: data }));
    const setLanguage = await openLocalizedPreviews(page);
    const view = page.locator(surface);
    await expect(view.getByText(remoteUrl)).toBeVisible();
    await expect(view.getByText(localUrl)).toBeVisible();
    await setLanguage("ko");
    await expect(view.getByRole("heading", { level: 2 })).toHaveText("등록된 웹 프리뷰 (6)");
    await expect(view.getByText(/에이전트가 만든 웹 시안을 브라우저에서/)).toBeVisible();
    await expect(view.getByText(/웹 프리뷰를 요청할 수 있습니다|캘린더 로딩/)).toHaveCount(0);
    const groups = view.locator(".group");
    await expect(groups).toHaveCount(3);
    await expect(groups.first().locator("h3")).toContainText("나침반");
    await expect(groups.nth(1).locator("h3")).toContainText("작업");
    await expect(view.getByRole("link")).toHaveCount(6);
    const port = view.locator(".settings-content-scroll");
    await expect.poll(() => port.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    const layout = await groups.first().evaluate((group) => {
      const bounds = group.getBoundingClientRect();
      const next = group.nextElementSibling.getBoundingClientRect();
      const inset = group.querySelector("caffold-preview-list").getBoundingClientRect();
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
      return { gap: Math.round((next.top - bounds.bottom) / rem), inset: inset.left > bounds.left };
    });
    expect(layout).toEqual({ gap: 2, inset: true });
    await captureReviewScreenshot(page, testInfo, "settings-previews");
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    for (const locale of ["ko", "ar"]) {
      await setLanguage(locale);
      await expect(groups.first().locator("h3")).toContainText(locale === "ar" ? "روبوت" : "봇");
      await view.getByRole("link", { name: "More" }).scrollIntoViewIfNeeded();
      expect(await port.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      expect(await view.locator(".settings-content-scroll, article, h3, dd, a, article button")
        .evaluateAll((nodes) => nodes.filter((el) => el.scrollWidth > el.clientWidth + 1)
          .map((el) => el.localName))).toEqual([]);

      // Copy's hit area reaches into the gap on either side of its icon.
      // Measure the buttons themselves, including that reach, in both directions.
      const row = view.locator("article").filter({ has: page.getByRole("link", { name: long }) });
      const link = await row.getByRole("link").boundingBox();
      const copy = await row.locator("caffold-copy-value button").boundingBox();
      const remove = await row.locator(".button").boundingBox();
      const ordered = locale === "ar" ? [remove, copy, link] : [link, copy, remove];
      expect(ordered[0].x + ordered[0].width).toBeLessThanOrEqual(ordered[1].x);
      expect(ordered[1].x + ordered[1].width).toBeLessThanOrEqual(ordered[2].x);
      if (locale === "ar") await captureReviewScreenshot(page, testInfo, "settings-previews-rtl");
    }
  });

test("Settings web previews share title, copy and delete actions and keep the final empty state",
  { tag: ["@server-changes", "@webkit"] }, async ({ page, browserName }, testInfo) => {
    const data = catalog();
    const row = item(1, "Week");
    data.groups[0].items = [row];
    data.groups[1].items = [item(2, "Month")];
    await page.route("**/api/previews", (route) => route.fulfill({ json: data }));
    const removed = [];
    await page.route("**/api/previews/*", (route) => {
      const request = route.request();
      const previewId = new URL(request.url()).pathname.split("/").at(-1);
      removed.push([request.method(), previewId]);
      return route.fulfill({ json: { previewId, filesRemoved: true } });
    });
    const setLanguage = await openLocalizedPreviews(page);
    const view = page.locator(surface);
    const link = view.getByRole("link", { name: "Week" });
    await expect(link).toHaveAttribute("href", row.url);
    await expect(view.locator("caffold-copy-value").first()).toHaveJSProperty("value", row.url);
    const tab = browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
    await link.focus();
    await page.keyboard.press(tab);
    await expect(view.getByRole("button", { name: /Copy Link to .*Week/ })).toBeFocused();
    await page.keyboard.press(tab);
    const remove = view.getByRole("button", { name: /Delete.*Week/ });
    await expect(remove).toBeFocused();
    const hints = await enterActionHints(page);
    await expect(hints.getByLabel(/Copy Link to .*Week/)).toBeVisible();
    await expect(hints.getByLabel(/Delete.*Month/)).toBeVisible();
    await page.keyboard.press("Escape");
    await activateActionHint(page, /Delete.*Week/);
    const confirm = formDialog(page, { name: /Week/ });
    await expect(formDialogWindow(confirm)).toBeFocused();
    await setLanguage("ko");
    await expect(confirm.getByRole("button", { name: "삭제" })).toBeVisible();
    await page.keyboard.press("Escape");
    const translated = view.getByRole("button", { name: /Week.*삭제/ });
    await expect(translated).toBeFocused();
    await expect(translated).toHaveAttribute("title", /Week.*삭제/);
    expect(removed).toEqual([]);
    await translated.press("Enter");
    await expect(formDialogWindow(confirm)).toBeFocused();
    await confirm.getByRole("button", { name: "취소" }).click();
    await expect(translated).toBeFocused();
    await translated.press("Enter");
    await expect(formDialogWindow(confirm)).toBeFocused();
    await confirm.getByRole("button", { name: "삭제" }).click();
    await expect(view.locator(".group")).toHaveCount(1);
    await expect(view.locator(".settings-content-scroll")).toBeFocused();
    await view.getByRole("button", { name: /Month.*삭제/ }).click();
    await formDialog(page, { name: /Month/ }).getByRole("button", { name: "삭제" }).click();
    await expect(view.locator(".group")).toHaveCount(0);
    await expect(view.getByText("등록된 웹 프리뷰 (0)")).toBeVisible();
    await expect(view.locator(".empty p")).toHaveText([
      "아직 웹 프리뷰가 없습니다",
      "봇이나 작업에서 에이전트에게 웹 프리뷰를 요청할 수 있습니다.",
    ]);
    await expect(view.getByText(/캘린더 로딩/)).toHaveCount(0);
    await expect(view.getByText(remoteUrl)).toBeVisible();
    expect(removed).toEqual([["DELETE", row.previewId], ["DELETE", data.groups[1].items[0].previewId]]);
    await captureReviewScreenshot(page, testInfo, "settings-previews-empty");
  });

test("an unavailable link stays removable and a failed delete remains retryable",
  { tag: ["@server-changes", "@webkit"] }, async ({ page }) => {
    const row = { ...item(1, "Week"), url: null };
    const groups = [{ kind: "task", id: "archived", name: "Last year", items: [row] }];
    await page.route("**/api/previews", (route) => route.fulfill({ json: {
      server: { localUrl, remote: { state: "unavailable" } }, groups,
    } }));
    let attempts = 0;
    await page.route("**/api/previews/*", (route) => ++attempts === 1
      ? route.fulfill({ status: 500, json: {} })
      : route.fulfill({ json: { previewId: row.previewId, filesRemoved: false } }));
    await page.goto("/settings/previews");
    const view = page.locator(surface);
    await expect(view.getByText("Running")).toBeVisible();
    await expect(view.getByText("Unavailable", { exact: true })).toBeVisible();
    await expect(view.getByText(/Link unavailable/)).toBeVisible();
    await expect(view.locator("a, caffold-copy-value")).toHaveCount(0);
    const remove = view.getByRole("button", { name: /Delete.*Week/ });
    const submit = formDialog(page, { name: /Week/ }).getByRole("button", { name: "Delete", exact: true });
    await remove.click();
    await submit.click();
    await expect(view.getByRole("alert")).toHaveText("Could not confirm deletion.");
    await expect(remove).toBeFocused();
    await remove.click();
    await submit.click();
    await expect(view.getByRole("alert")).toHaveText(/Some files could not be deleted/);
    await expect(view.getByText("No web previews yet")).toBeVisible();
  });

test("a failed read stays distinct from an empty catalog and reentry reads again",
  { tag: "@server-changes" }, async ({ page }) => {
    let reads = 0;
    await page.route("**/api/previews", (route) => ++reads === 1
      ? route.fulfill({ status: 500, json: {} })
      : route.fulfill({ json: { server: { localUrl, remote: { state: "off" } }, groups: [] } }));
    await page.goto("/settings/previews");
    const view = page.locator(surface);
    await expect(view.getByRole("alert")).toHaveText("Could not load web previews.");
    const guidance = view.getByText("You can ask the agent for a web preview in a Bot or Task.");
    await expect(view.getByText("No web previews yet")).toHaveCount(0);
    await expect(guidance).toHaveCount(0);
    await page.locator('button[data-settings-section="appearance"]').click();
    await expect(view).toBeHidden();
    await page.locator('button[data-settings-section="previews"]').click();
    await expect(view.getByText("No web previews yet")).toBeVisible();
    await expect(guidance).toBeVisible();
    await expect(view.getByText("Off", { exact: true })).toBeVisible();
    await expect(view.getByText(localUrl)).toBeVisible();
    expect(reads).toBe(2);
  });

test("Web Previews keeps registered items when the listener is unavailable",
  { tag: "@server-steady" }, async ({ page }) => {
    const data = catalog();
    data.server = null;
    for (const group of data.groups) {
      for (const item of group.items) item.url = null;
    }
    await page.route("**/api/previews", (route) => route.fulfill({ json: data }));
    await page.goto("/settings/previews");
    const view = page.locator(surface);
    await expect(view.getByText("Registered web previews (4)")).toBeVisible();
    await expect(view.locator("dd")).toHaveText(["Unavailable", "Unavailable", "Unavailable"]);
    await expect(view.locator("a, caffold-copy-value")).toHaveCount(0);
    await expect(view.getByRole("button", { name: /Delete/ })).toHaveCount(4);
  });

async function openLocalizedPreviews(page) {
  // The live connection can refresh the host language after the dialog opens.
  // Give every read the selected language, including that late refresh.
  let displayLocale = "en";
  await page.route("**/api/server/settings", (route) =>
    route.fulfill({ json: { name: "Caffold", icon: "default", icons: [], displayLocale } }),
  );

  await page.goto("/settings/previews");
  await waitForInitialRoute(page);
  const host = await importPageModule(page, "/assets/host-locale.js");

  return async (locale) => {
    displayLocale = locale;
    await host.evaluate((module) => {
      void module.refreshHostLocale();
    });
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
  };
}
