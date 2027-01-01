import { expect, test } from "@playwright/test";
import {
  activateActionHint,
  activateActionHintIntoPopover,
  enterActionHints,
  popoverActionHintDialog,
} from "./support/action-hints.js";
import { installBrowserDefaults } from "./support/browser-defaults.js";
import { waitForDialogMotion } from "./support/dialog-frame.js";
import { setPageDisplayLocale } from "./support/display-locale.js";
import {
  CALENDAR_NOW,
  conversation,
  mockScheduleCalendar,
  publishBots,
  schedule,
  scheduleCalendarChanged,
} from "./support/schedule-calendar-fixture.js";
import {
  activeTaskProjection,
  captureReviewScreenshot,
  emitTaskDetailBootstrap,
  installEventSourceMock,
  mockAgentModels,
} from "./support/task-fixtures.js";

test.use({ serviceWorkers: "block", timezoneId: "Asia/Seoul" });

const HALF_HOURS = Array.from({ length: 18 }, (_, i) =>
  `${String(9 + Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);
const EVERY_20_MINUTES = Array.from({ length: 30 }, (_, i) =>
  `${String(8 + Math.floor(i / 3)).padStart(2, "0")}:${["00", "20", "40"][i % 3]}`);
const WORKDAYS = ["MO", "TU", "WE", "TH", "FR"];
const REPEATED = [
  ["pm", "서비스 상태 점검", HALF_HOURS, WORKDAYS],
  ["pm", "배포 점검", ["10:00", "16:00"], WORKDAYS],
  ["pm", "운영 환경 데이터 정합성과 백업 상태 점검", HALF_HOURS.slice(0, 10), ["TU", "TH"]],
  ["pm", "CLI 점검", "09:00", ["MO", "TH"]],
].map((row) => schedule(...row));

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(CALENDAR_NOW);
  await installBrowserDefaults(page);
  await installEventSourceMock(page, { registryKey: "__calendarSources", autoOpen: true });
  await mockAgentModels(page);
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([]) }));
});

test("a month opens from the Bot list and a date opens the list of its day", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  await mockScheduleCalendar(page);
  await page.goto("/bots");
  const row = page.locator("caffold-bot-navigator .row.calendar");
  await row.click();
  await expect(page).toHaveURL("/bots/calendar");

  const shared = calendar(page);
  await expect(shared.locator("h3")).toHaveText("December 2026");
  await expect(shared.locator(".day")).toHaveCount(35);
  const today = date(shared, "Thursday, December 24");
  await expect(today).toHaveAccessibleName("Thursday, December 24, Runs: 5, Upcoming: 4");
  await expect(today).toHaveAttribute("aria-current", "date");
  await expect(today.locator(".total")).toHaveText("All 9");
  await expect(today.locator(".total")).toBeVisible();
  await expect(date(shared, "Saturday, December 26").locator(".total")).toBeHidden();
  await captureReviewScreenshot(page, testInfo, "month");

  await today.click();
  const day = dayDialog(page);
  await expect(day).toHaveAccessibleName("Thursday, December 24");
  await waitForDialogMotion(day);
  const { height } = page.viewportSize();
  const rem = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
  const expected = testInfo.project.name === "phone" ? 0.8 * height : Math.min(32 * rem, height - 2 * rem);
  expect((await day.boundingBox()).height).toBeCloseTo(expected, 0);
  await expect(day.locator("header p")).toHaveText("Total: 9 · Runs: 5 · Upcoming: 4");
  await expect(rows(page).locator("time")).toHaveText(
    ["08:00", "09:07", "10:00", "10:30", "11:30", "14:00", "15:30", "16:00", "17:30"]);
  await expect(rows(page).nth(1).locator(".name")).toHaveText("CLI 점검");
  await expect(rows(page).nth(1).locator(".bot")).toHaveText("🤖 Caffold PM");
  await expect(rows(page).nth(1).locator(".standing")).toHaveText("Run");
  await expect(rows(page).nth(5).locator(".standing")).toHaveText("Upcoming");
  await captureReviewScreenshot(page, testInfo, "day-height");

  await rows(page).nth(1).click();
  const details = page.locator("caffold-schedule-details");
  await expect(field(details, "Submission")).toHaveText("Accepted");
  await expect(field(details, "Scheduled for")).toContainText("09:00");
  await expect(field(details, "Attempted at")).toContainText("09:07:00");
  await expect(details.locator(".prompt")).toContainText("새로 나온 CLI 버전");
  await captureReviewScreenshot(page, testInfo, "day");

  await page.keyboard.press("Escape");
  await expect(day).toBeHidden();
  await expect(today).toBeFocused();

  await date(shared, "Saturday, December 5").click();
  await expect(day.locator("header p")).toHaveText("Total: 1 · Runs: 1");
  await page.keyboard.press("Escape");
  await expect(day).toBeHidden();
  await date(shared, "Monday, December 21").click();
  await expect(rows(page).filter({ hasText: "PR 검토" }).locator("caffold-run-outcome"))
    .toHaveText("Rejected");
});

test("a schedule that runs many times a day is one item with its count at the end", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  await mockScheduleCalendar(page, { schedules: REPEATED });
  await page.goto("/bots/calendar");
  const shared = calendar(page);
  const today = date(shared, "Thursday, December 24");
  await expect(today).toHaveAccessibleName("Thursday, December 24, Runs: 4, Upcoming: 3");
  await expect(today.locator(".total")).toHaveText("All 7");
  const names = (cell) => cell.locator(".item").evaluateAll((items) =>
    items.map((item) => [item.hasAttribute("data-run"), item.textContent.replace(/[\s\u2066-\u2069]+/g, " ").trim()]));
  await expect.poll(() => names(today)).toEqual([
    [true, "서비스 상태 점검 ×9"],
    [true, "운영 환경 데이터 정합성과 백업 상태 점검 ×9"],
    [true, "CLI 점검"],
    [true, "배포 점검"],
    [false, "서비스 상태 점검 ×9"],
    [false, "운영 환경 데이터 정합성과 백업 상태 점검"],
    [false, "배포 점검"],
  ]);

  await expect.poll(() => misplaced(shared)).toEqual([]);
  await captureReviewScreenshot(page, testInfo, "repeated");

  await setPageDisplayLocale(page, "ar");
  await expect.poll(() => misplaced(shared)).toEqual([]);
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: viewport.width - 60, height: viewport.height - 120 });
  await expect.poll(() => misplaced(shared)).toEqual([]);
});

test("the month stays whole at the largest interface size", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("caffold:settings", JSON.stringify({
    interfaceScalePercent: 120,
    themeMode: "dark",
  })));
  await mockScheduleCalendar(page, { schedules: REPEATED });
  await page.goto("/bots/calendar");
  const shared = calendar(page);
  await expect(shared.locator(".item").first()).toBeVisible();
  await expect.poll(() => misplaced(shared)).toEqual([]);

  // Each part keeps its words whole and its own place.
  const toolbar = await shared.locator(".toolbar").evaluate((element) => {
    const title = element.querySelector("caffold-month-picker").shadowRoot.querySelector(".words");
    const parts = [title, ...element.querySelectorAll(".legend span")];
    const boxes = parts.map((part) => part.getBoundingClientRect());
    const apart = (a, b) => a.right <= b.left + 0.5 || a.bottom <= b.top + 0.5;
    return {
      inside: element.scrollWidth <= element.clientWidth,
      apart: boxes.slice(1).every((box, i) => apart(boxes[i], box)),
      oneLine: parts.every((part) => {
        const text = document.createRange();
        text.selectNodeContents(part);
        return new Set([...text.getClientRects()].map((line) => Math.round(line.top))).size === 1;
      }),
    };
  });
  expect(toolbar).toEqual({ inside: true, apart: true, oneLine: true });
  await captureReviewScreenshot(page, testInfo, "largest");

  await setPageDisplayLocale(page, "ko");
  await expect(shared.locator(".total").first()).toHaveText(/^총 \d개$/);
  await expect.poll(() => misplaced(shared)).toEqual([]);
});

test("a narrow phone keeps the Bot filter clear of the title and Switch conversation", { tag: "@phone" }, async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.addInitScript(() => localStorage.setItem("caffold:settings", JSON.stringify({
    interfaceScalePercent: 120,
  })));
  await mockScheduleCalendar(page);
  await page.goto("/bots/calendar");
  await setPageDisplayLocale(page, "es");
  const title = page.locator("caffold-bot-calendar h2");
  const trigger = page.locator("caffold-bot-filter .trigger");
  await expect(title).toHaveText("Calendario");
  await expect(trigger).toHaveText("Todos los bots");
  await captureReviewScreenshot(page, testInfo, "narrow-header");

  expect(await title.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  const parts = [title, page.locator(".task-workspace-switcher"), trigger, calendar(page)];
  const [name, switcher, filter, month] = await Promise.all(parts.map((part) => part.boundingBox()));
  expect(name.x + name.width).toBeLessThanOrEqual(switcher.x);
  expect(filter.y).toBeGreaterThanOrEqual(Math.max(name.y + name.height, switcher.y + switcher.height));
  for (const { x, width } of [filter, month]) expect(x + width).toBeLessThanOrEqual(320);

  // The filter's arrow ends below the icon of Switch conversation.
  const icons = [".task-workspace-switcher svg", "caffold-bot-filter .trigger svg"];
  const [above, arrow] = await Promise.all(icons.map((icon) => page.locator(icon).boundingBox()));
  expect(Math.abs(above.x + above.width - arrow.x - arrow.width)).toBeLessThan(1.5);
});

test("a month of six weeks shows whole, and scrolls only in a very low window", { tag: ["@all-viewports", "@webkit"] }, async ({ page }) => {
  const { width } = page.viewportSize();
  await page.setViewportSize({ width, height: 670 });
  await mockScheduleCalendar(page, { schedules: REPEATED });
  await page.goto("/bots/calendar");
  const shared = calendar(page);
  await expect(shared.locator(".item").first()).toBeVisible();
  await shared.locator(".step").nth(1).click();
  await expect(shared.locator(".day")).toHaveCount(42);
  await expect(shared.locator(".item").first()).toBeVisible();
  const month = () => shared.evaluate(({ shadowRoot }) => {
    const [grid, view] = [".month", ".view"].map((part) => shadowRoot.querySelector(part));
    return {
      cut: grid.scrollHeight > grid.clientHeight,
      scrolls: view.scrollHeight > view.clientHeight,
      name: getComputedStyle(shadowRoot.querySelector(".item")).fontSize,
    };
  });
  const name = width > 1000 ? "12px" : "10px";
  await expect.poll(month).toEqual({ cut: false, scrolls: false, name });
  await expect.poll(() => misplaced(shared)).toEqual([]);

  // Folding the list widens the calendar and changes no size.
  if (width > 860) {
    await page.getByRole("button", { name: "Hide navigation pane" }).click();
    await expect.poll(() => shared.evaluate((element) => element.clientWidth)).toBe(width);
    await expect.poll(month).toEqual({ cut: false, scrolls: false, name });
    await expect.poll(() => misplaced(shared)).toEqual([]);
  }

  await page.setViewportSize({ width, height: 420 });
  await expect.poll(month).toEqual({ cut: false, scrolls: true, name });
  await shared.locator(".day").last().scrollIntoViewIfNeeded();
  await expect(shared.locator(".day").last()).toBeInViewport({ ratio: 1 });
  await expect.poll(() => misplaced(shared)).toEqual([]);
});

test("a wide window keeps the month as wide as a conversation", { tag: "@desktop" }, async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1000 });
  await mockScheduleCalendar(page);
  await page.goto("/bots/calendar");
  const shared = calendar(page);
  await expect(shared.locator(".item").first()).toBeVisible();
  const [month, legend, pane] = await shared.evaluate(({ shadowRoot }) =>
    [".month", ".legend", ".calendar"].map((part) => shadowRoot.querySelector(part).getBoundingClientRect().toJSON()));
  expect(month.width).toBe(980);
  expect(month.left - pane.left).toBe(pane.right - month.right);
  expect(legend.right).toBe(month.right);
  expect(await dateOffset(shared)).toBeCloseTo(0, 0);
});

test("a month on a touch screen keeps the space a conversation has beside it, and as much below", { tag: ["@foldable", "@phone"] }, async ({ page }) => {
  await mockScheduleCalendar(page);
  await page.goto("/bots/pm");
  await emitTaskDetailBootstrap(page, conversation("pm-task"));
  const column = page.locator(".task-conversation-column");
  await expect(column).toBeAttached();
  const beside = await column.evaluate((element) =>
    element.getBoundingClientRect().left
      - element.closest(".task-conversation-scroll").getBoundingClientRect().left);
  expect(beside).toBeGreaterThan(0);

  await page.goto("/bots/calendar");
  const shared = calendar(page);
  await expect(shared.locator(".item").first()).toBeVisible();
  const gaps = await shared.evaluate(({ shadowRoot }) => {
    const [month, pane] = [".month", ".calendar"].map((part) =>
      shadowRoot.querySelector(part).getBoundingClientRect());
    return [month.left - pane.left, pane.right - month.right, pane.bottom - month.bottom];
  });
  for (const gap of gaps) expect(gap).toBeCloseTo(beside, 0);
  expect(await dateOffset(shared)).toBeCloseTo(0, 0);
});

test("the list of a day keeps its window as it is read", { tag: ["@all-viewports", "@webkit"] }, async ({ page }) => {
  const prompt = Array.from({ length: 40 }, (_, i) => `${i + 1}번째 확인 항목`).join("\n\n");
  await mockScheduleCalendar(page, {
    schedules: [...REPEATED, schedule("pm", "긴 요청", "08:00", "2026-12-24", prompt)],
  });
  await page.goto("/bots/calendar");
  const shared = calendar(page);
  const day = dayDialog(page);
  const frame = async () => {
    await waitForDialogMotion(day);
    const box = await day.boundingBox();
    const heading = await day.locator("header").boundingBox();
    return [box.y, box.height, heading.y, heading.height].map(Math.round);
  };

  await date(shared, "Saturday, December 26").click();
  await expect(page.locator("caffold-schedule-day .body").getByRole("status")).toHaveText("No schedules on this day.");
  const empty = await frame();
  await page.keyboard.press("Escape");
  await expect(day).toBeHidden();

  await date(shared, "Thursday, December 24").click();
  await expect(rows(page)).toHaveCount(8);
  expect((await frame()).slice(0, 3)).toEqual(empty.slice(0, 3));

  await rows(page).first().click();
  await expect(page.locator("caffold-schedule-details")).toContainText("40번째 확인 항목");
  const read = await frame();
  const body = page.locator("caffold-schedule-day .body");
  await body.evaluate((element) => element.scrollTo(0, element.scrollHeight));
  await expect(rows(page).last()).toBeInViewport();
  expect(await frame()).toEqual(read);
});

test("the chosen Bots stay chosen in this browser", { tag: ["@server-changes", "@webkit"] }, async ({ page }, testInfo) => {
  const state = await mockScheduleCalendar(page);
  await page.goto("/bots/calendar");
  const shared = calendar(page);
  const filter = page.locator("caffold-bot-filter");
  const trigger = filter.locator(".trigger");
  const option = (name) => filter.getByRole("button", { name, exact: true });
  const today = date(shared, "Thursday, December 24");
  await expect(trigger).toHaveText("All bots");
  await expect(today).toHaveAccessibleName(/Runs: 5, Upcoming: 4/);

  await trigger.click();
  await expect(filter.locator(".all button svg")).toHaveCount(2);
  await option("Clear all").click();
  await expect(trigger).toHaveText("None selected");
  await expect(today).toHaveAccessibleName("Thursday, December 24");
  for (const name of ["🤖 Caffold PM", "🧊 GlueSQL PM", "☀️ 일상 봇"]) await option(name).click();
  await expect(filter.locator(".panel")).toBeVisible();
  await expect(trigger).toHaveText("Bots: 3");
  await expect(option("🤖 Caffold PM")).toHaveAttribute("aria-pressed", "true");
  await expect(option("문서 관리")).toHaveAttribute("aria-pressed", "false");
  await expect(today).toHaveAccessibleName(/Runs: 5, Upcoming: 3/);
  await captureReviewScreenshot(page, testInfo, "filter");
  await page.keyboard.press("Escape");
  await expect(filter.locator(".panel")).toBeHidden();
  expect(state.requests).toHaveLength(1);

  await trigger.press("Enter");
  await expect(filter.locator(".panel")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();

  await page.reload();
  await expect(trigger).toHaveText("Bots: 3");
  await today.click();
  await expect(rows(page)).toHaveCount(8);
  await page.keyboard.press("Escape");

  // One that is gone leaves the count, and one with its first schedule stays
  // out of a few.
  const made = { botId: "made", title: "새 봇", workspace: "Caffold" };
  const without = state.bots.filter(({ botId }) => botId !== "daily");
  const later = { ...made, botId: "later", title: "다음 봇" };
  state.bots = [...without, made, later];
  await publishBots(page, state.bots);
  await expect(trigger).toHaveText("Bots: 2");
  await trigger.click();
  await expect(option("문서 관리")).toBeVisible();
  await expect(option("새 봇")).toHaveCount(0);
  state.schedules.push(schedule("made", "첫 예약", "09:00", ["MO"]));
  await scheduleCalendarChanged(page);
  await expect(option("새 봇")).toHaveAttribute("aria-pressed", "false");

  await option("Select all").click();
  await expect(trigger).toHaveText("All bots");
  state.schedules.push(schedule("later", "첫 예약", "09:00", ["MO"]));
  await scheduleCalendarChanged(page);
  await expect(option("다음 봇")).toHaveAttribute("aria-pressed", "true");
  await expect(trigger).toHaveText("All bots");
});

test("the Bot filter offers the Bots that ever had a schedule, in every month", { tag: ["@server-changes", "@webkit"] }, async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem("caffold:schedule-calendar-bots", JSON.stringify(["pm", "docs"])));
  const state = await mockScheduleCalendar(page, {
    schedules: [
      schedule("pm", "CLI 점검", "09:00", ["MO", "TH"]),
      schedule("docs", "지난 점검", "09:00", "2026-03-02"),
      schedule("daily", "출발 준비", "08:00", "2026-12-24"),
    ],
  });
  let answer;
  await page.route(/\/api\/schedule-calendar\?/, async (route) => {
    await new Promise((resolve) => { answer = resolve; });
    return route.fallback();
  }, { times: 1 });
  await page.goto("/bots/calendar");
  const filter = page.locator("caffold-bot-filter");
  const trigger = filter.locator(".trigger");
  const options = filter.locator(".option");
  await expect.poll(() => Boolean(answer)).toBe(true);
  await expect(trigger).toHaveText("Bots: 2");
  await expect(trigger).toBeDisabled();
  answer();

  await trigger.click();
  await expect(options).toHaveText(["🤖 Caffold PM", "문서 관리", "☀️ 일상 봇"]);
  await expect(filter.locator("h3")).toHaveText(["Caffold", "GlueSQL", "일상"]);
  await options.last().click();
  await expect(trigger).toHaveText("All bots");
  await page.keyboard.press("Escape");
  await calendar(page).getByRole("button", { name: "Next month" }).click();
  await expect(date(calendar(page), "Monday, January 4")).toHaveAccessibleName(/Upcoming: 1/);
  await trigger.click();
  await expect(options).toHaveCount(3);
  await page.keyboard.press("Escape");

  state.schedules = [];
  await scheduleCalendarChanged(page);
  await expect(trigger).toBeDisabled();
  await expect(trigger).toHaveText("All bots");
});

test("the calendar keeps its month across screens and a reload returns to this one", { tag: ["@desktop", "@phone"] }, async ({ page }, testInfo) => {
  const state = await mockScheduleCalendar(page);
  await page.goto("/bots/calendar");
  const shared = calendar(page);
  await expect(shared.locator(".item").first()).toBeVisible();
  await shared.getByRole("button", { name: "Next month" }).click();
  await expect(shared.locator("h3")).toHaveText("January 2027");
  await expect(date(shared, "Monday, January 4")).toHaveAccessibleName(/Upcoming: 3/);

  const reads = state.requests.length;
  if (testInfo.project.name === "phone") {
    await page.locator(".task-workspace-back").click();
    await expect(page).toHaveURL("/bots");
  } else {
    await page.locator("caffold-bot-navigator").getByText("문서 관리").click();
    await expect(page).toHaveURL("/bots/docs");
  }
  await page.locator("caffold-bot-navigator .row.calendar").click();
  await expect(page).toHaveURL("/bots/calendar");
  await expect(shared.locator("h3")).toHaveText("January 2027");
  await expect.poll(() => state.requests.length).toBe(reads + 1);

  await shared.locator("h3 button").click();
  await picker(shared).getByRole("button", { name: "Today" }).click();
  await expect(shared.locator("h3")).toHaveText("December 2026");
  await expect(shared.locator('.day[aria-current="date"]')).toBeInViewport();
  await shared.getByRole("button", { name: "Previous month" }).click();
  await expect(shared.locator("h3")).toHaveText("November 2026");
  await page.reload();
  await expect(shared.locator("h3")).toHaveText("December 2026");
});

test("the title opens a year of months to go to, with the way back to today", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  await page.setViewportSize({ width: page.viewportSize().width, height: 420 });
  await mockScheduleCalendar(page);
  await page.goto("/bots/calendar");
  const shared = calendar(page);
  const title = shared.locator("h3");
  const panel = picker(shared);
  const month = (name) => panel.getByRole("button", { name, exact: true });
  await expect(shared.locator(".item").first()).toBeVisible();

  await title.click();
  await expect(panel.locator(".year > span")).toHaveText("2026");
  await expect(panel.locator(".months button")).toHaveText(
    ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]);
  await expect(month("December 2026")).toHaveAttribute("aria-pressed", "true");
  await expect(month("December 2026")).toHaveAttribute("aria-current", "date");
  expect(await placement(shared)).toEqual({ below: true, aligned: true, whole: true });
  await captureReviewScreenshot(page, testInfo, "month-picker");

  // Turning the year leaves the month on screen as it is.
  await panel.getByRole("button", { name: "Next year" }).click();
  await expect(panel.locator(".year > span")).toHaveText("2027");
  await expect(panel.locator('[aria-pressed="true"], [aria-current]')).toHaveCount(0);
  await expect(title).toHaveText("December 2026");

  await month("March 2027").click();
  await expect(panel).toBeHidden();
  await expect(title).toHaveText("March 2027");
  await expect(date(shared, "Monday, March 8")).toHaveAccessibleName(/Upcoming: 3/);

  await title.click();
  await expect(month("March 2027")).toHaveAttribute("aria-pressed", "true");
  await panel.getByRole("button", { name: "Previous year" }).click();
  await expect(month("December 2026")).toHaveAttribute("aria-current", "date");
  await expect(month("December 2026")).toHaveAttribute("aria-pressed", "false");
  await expect(month("December 2026")).toHaveCSS("font-weight", "600");
  await expect(month("November 2026")).toHaveCSS("font-weight", "400");

  // It opens on the year of the month on screen again.
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await title.click();
  await expect(panel.locator(".year > span")).toHaveText("2027");

  await panel.getByRole("button", { name: "Today" }).click();
  await expect(panel).toBeHidden();
  await expect(title).toHaveText("December 2026");
  // Scrolling stops on a whole pixel, which can leave half of one outside.
  await expect(shared.locator('.day[aria-current="date"]')).toBeInViewport({ ratio: 0.99 });
});

test("the month picker stays whole at the largest interface size, from right to left too", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("caffold:settings", JSON.stringify({
    interfaceScalePercent: 120,
    themeMode: "dark",
  })));
  await mockScheduleCalendar(page);
  await page.goto("/bots/calendar");
  const shared = calendar(page);
  await expect(shared.locator(".item").first()).toBeVisible();
  await shared.locator("h3 button").click();
  // A phone without room for it beside the title moves it over.
  const whole = { below: true, aligned: page.viewportSize().width > 400, whole: true };
  expect(await placement(shared)).toEqual(whole);
  await captureReviewScreenshot(page, testInfo, "month-picker-largest");

  await setPageDisplayLocale(page, "ar");
  await expect(picker(shared).getByRole("button", { name: "السنة السابقة" })).toBeVisible();
  await expect.poll(() => placement(shared)).toEqual(whole);
  const arrows = picker(shared).locator(".year .icon");
  expect((await arrows.first().boundingBox()).x).toBeGreaterThan((await arrows.last().boundingBox()).x);
  for (const arrow of await arrows.all()) await expect(arrow).toHaveCSS("scale", "-1 1");
});

test("an open row follows its reservation as it becomes a run", { tag: "@server-changes" }, async ({ page }) => {
  const state = await mockScheduleCalendar(page);
  await page.goto("/bots/calendar");
  const shared = calendar(page);
  await date(shared, "Thursday, December 24").click();
  const row = rows(page).filter({ hasText: "시연 자료 확인" });
  await row.press("Enter");
  const details = page.locator("caffold-schedule-details");
  await expect(details.locator(".prompt")).toContainText("발표 자료를 확인하고");
  await expect(field(details, "Scheduled for")).toHaveCount(0);
  expect(state.runRequests).toEqual([]);

  state.now += 45 * 60 * 1000;
  state.runs["pm-시연-자료-확인@2026-12-24T14:00"] = { attemptedAt: "2026-12-24T14:02" };
  await scheduleCalendarChanged(page);
  await expect(row.locator("time")).toHaveText("14:02");
  await expect(row).toHaveAttribute("aria-expanded", "true");
  await expect(row).toBeFocused();
  await expect(field(details, "Scheduled for")).toContainText("14:00");
  await expect(field(details, "Attempted at")).toContainText("14:02:00");
  await expect(dayDialog(page).locator("header p")).toHaveText("Total: 9 · Runs: 6 · Upcoming: 3");

  state.schedules = state.schedules.filter(({ name }) => name !== "시연 자료 확인");
  await scheduleCalendarChanged(page);
  await expect(row).toHaveCount(0);
  await expect(details).toHaveCount(0);
});

test("runs of one schedule open on what went wrong and go on to the last", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  const id = "pm-서비스-상태-점검";
  const state = await mockScheduleCalendar(page, {
    schedules: [
      schedule("pm", "서비스 상태 점검", EVERY_20_MINUTES, WORKDAYS, "응답이 느린 서비스를 확인해 줘."),
      schedule("daily", "출발 준비", "08:10", "2026-12-24"),
    ],
    runs: {
      [`${id}@2026-12-24T09:00`]: { result: "unconfirmed", reason: "요청 결과를 확인하지 못했습니다." },
      [`${id}@2026-12-24T10:20`]: { result: "rejected", reason: "선택한 모델을 사용할 수 없습니다." },
      [`${id}@2026-12-24T13:20`]: { attemptedAt: "2026-12-24T13:24" },
    },
  });
  await page.goto("/bots/calendar");
  await date(calendar(page), "Thursday, December 24").click();
  await expect(dayDialog(page).locator("header p")).toHaveText("Total: 3 · Runs: 2 · Upcoming: 1");
  const [runs, single, ahead] = [rows(page).nth(0), rows(page).nth(1), rows(page).nth(2)];
  await expect(runs.locator("time")).toHaveText(["08:00", "13:24"]);
  await expect(runs.locator(".count")).toHaveText("×17");
  await expect(runs.locator("caffold-run-outcome")).toHaveText(["Rejected: 1", "Unconfirmed: 1"]);
  await expect(single.locator("time")).toHaveText(["08:10"]);
  await expect(ahead.locator("time")).toHaveText(["13:40", "17:40"]);
  await expect(ahead.locator(".count")).toHaveText("×13");

  await ahead.click();
  const details = page.locator("caffold-schedule-details");
  await expect(details.locator(".prompt")).toContainText("응답이 느린 서비스");
  await expect(details.locator("li")).toHaveCount(0);
  await ahead.click();
  expect(state.runRequests).toEqual([]);

  await runs.click();
  const list = details.locator("li");
  await expect(list).toHaveCount(10);
  await expect(list.nth(0)).toContainText(/10:20\s*Rejected\s*선택한 모델을 사용할 수 없습니다\./);
  await expect(list.nth(1)).toContainText(/09:00\s*Unconfirmed/);
  await expect(list.nth(2)).toContainText(/13:24\s*Accepted\s*Scheduled for 13:20/);
  await expect(details.locator(".planned")).toHaveCount(1);
  await expect(field(details, "Submission")).toHaveCount(0);
  await expect(details.locator(".prompt")).toHaveCount(1);
  await waitForDialogMotion(dayDialog(page));
  await captureReviewScreenshot(page, testInfo, "runs");

  const more = details.getByRole("button", { name: "Show more" });
  await more.press("Enter");
  await expect(list).toHaveCount(17);
  await expect(list.last()).toContainText("08:00");
  await expect(more).toHaveCount(0);
  await expect(runs).toBeFocused();

  // Another one runs. What is being read stays, and it comes on top.
  state.now += 15 * 60 * 1000;
  await scheduleCalendarChanged(page);
  await expect(list).toHaveCount(18);
  await expect(list.nth(2)).toContainText("13:40");
  await expect(runs.locator(".count")).toHaveText("×18");
  await expect(runs).toHaveAttribute("aria-expanded", "true");
  expect(state.runRequests.map(({ limit }) => limit)).toEqual(["10", "20", "21"]);

  // Arabic weeks start on another day, so the month is read again.
  await setPageDisplayLocale(page, "ar");
  await expect(details).toHaveCount(0);
  await runs.click();
  await expect(list.first()).toHaveCSS("direction", "rtl");
  const body = page.locator("caffold-schedule-day .body");
  expect(await body.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test("runs that cannot be read further stay, and can be asked for again", { tag: "@server-changes" }, async ({ page }) => {
  await mockScheduleCalendar(page, {
    schedules: [schedule("pm", "서비스 상태 점검", EVERY_20_MINUTES, WORKDAYS)],
  });
  let failing = false;
  await page.route("**/api/bots/*/schedules/*/runs?*", (route) =>
    failing
      ? route.fulfill({ status: 500, json: { error: { message: "failed" } } })
      : route.fallback());
  await page.goto("/bots/calendar");
  await date(calendar(page), "Thursday, December 24").click();
  await rows(page).first().click();
  const details = page.locator("caffold-schedule-details");
  await expect(details.locator("li")).toHaveCount(10);

  failing = true;
  await details.getByRole("button", { name: "Show more" }).click();
  await expect(details.getByRole("alert")).toHaveText("Couldn’t load run history.");
  await expect(details.locator("li")).toHaveCount(10);

  failing = false;
  await page.keyboard.press("f");
  await chooseHint(page, page.locator("caffold-schedule-day .action-hint-dialog"), "Retry");
  await expect(details.locator("li")).toHaveCount(17);
  await expect(details.getByRole("alert")).toHaveCount(0);
});

test("a schedule replaced during the day has a row for each request", { tag: "@server-steady" }, async ({ page }) => {
  const replaced = { active: false, nextScheduleId: "pm-교체-뒤" };
  await mockScheduleCalendar(page, {
    schedules: [
      schedule("pm", "교체 전", ["09:00", "10:00"], "2026-12-24", "예전 요청", replaced),
      schedule("pm", "교체 뒤", ["11:00", "12:00"], "2026-12-24", "새 요청", { previousScheduleId: "pm-교체-전" }),
    ],
  });
  await page.goto("/bots/calendar");
  await date(calendar(page), "Thursday, December 24").click();
  await expect(rows(page)).toHaveText([/교체 전\s*×2/, /교체 뒤\s*×2/]);
  await rows(page).first().click();
  await rows(page).last().click();
  await expect(page.locator("caffold-schedule-details .prompt")).toHaveText([/예전 요청/, /새 요청/]);
});

test("a run requested after midnight stands on that day with its planned time inside", { tag: "@server-steady" }, async ({ page }) => {
  await mockScheduleCalendar(page, {
    schedules: [schedule("pm", "야간 점검", "23:58", "2026-12-22", "야간 점검", {
      timeZone: "America/New_York",
    })],
    runs: { "pm-야간-점검@2026-12-22T23:58": { attemptedAt: "2026-12-23T00:03" } },
  });
  await page.goto("/bots/calendar");
  const shared = calendar(page);
  await expect(date(shared, "Tuesday, December 22")).toHaveAccessibleName("Tuesday, December 22");
  await date(shared, "Wednesday, December 23").click();
  await expect(rows(page).locator("time")).toHaveText(["00:03"]);

  // Inside, every time is the schedule's own.
  await rows(page).click();
  const details = page.locator("caffold-schedule-details");
  await expect(field(details, "Scheduled for")).toContainText("Dec 22, 2026, 09:58");
  await expect(field(details, "Attempted at")).toContainText("Dec 22, 2026, 10:03:00");
});

test("only a month without an answer looks like it is loading", { tag: "@server-changes" }, async ({ page }) => {
  await mockScheduleCalendar(page);
  const held = [];
  await page.route(/\/api\/schedule-calendar\?/, async (route) => {
    await new Promise((resolve) => held.push(resolve));
    return route.fallback();
  });
  await page.goto("/bots/calendar");
  const shared = calendar(page);
  const month = shared.locator(".month");
  const title = shared.locator("h3");
  const words = title.locator(".words");
  const loading = title.locator("caffold-loading-text");
  await expect.poll(() => held.length).toBe(1);
  await expect(loading).toHaveText("December 2026");
  await expect(loading).toHaveCSS("opacity", "1");
  await expect(words).toHaveCSS("opacity", "0");
  await expect(title).toHaveAccessibleName("December 2026");

  held.shift()();
  const today = date(shared, "Thursday, December 24");
  await expect(today).toBeEnabled();
  await expect(loading).toHaveCount(0);
  await expect(words).toHaveCSS("opacity", "1");

  // A change is read behind the month on screen.
  await scheduleCalendarChanged(page);
  await expect.poll(() => held.length).toBe(1);
  await expect(month).toHaveAttribute("aria-busy", "true");
  await expect(loading).toHaveCount(0);
  await expect(today).toHaveAccessibleName(/Runs: 5/);
  held.shift()();
  await expect(month).toHaveAttribute("aria-busy", "false");

  await shared.getByRole("button", { name: "Next month" }).click();
  await expect.poll(() => held.length).toBe(1);
  await expect(date(shared, "Monday, January 4")).toBeDisabled();
  await expect(loading).toHaveText("January 2027");
  await expect(loading).toHaveCSS("opacity", "1");
  const place = () => shared.evaluate(({ shadowRoot }) =>
    ["caffold-month-picker", ".step:nth-of-type(2)", ".legend"].map((part) => {
      const { left, top, width, height } = shadowRoot.querySelector(part).getBoundingClientRect();
      return [left, top, width, height];
    }));
  const whileLoading = await place();
  held.shift()();
  await expect(date(shared, "Monday, January 4")).toHaveAccessibleName(/Upcoming: 3/);
  await expect(loading).toHaveCount(0);
  expect(await place()).toEqual(whileLoading);

  // A title drawn for the first time shows before the loading text comes in.
  const firstDrawn = await page.evaluate(async () => {
    const calendar = document.createElement("caffold-schedule-calendar");
    document.body.append(calendar);
    await calendar.updateComplete;
    const picker = calendar.shadowRoot.querySelector("caffold-month-picker");
    await picker.updateComplete;
    const parts = [...picker.shadowRoot.querySelectorAll(".trigger > *")]
      .map((part) => [part.localName, getComputedStyle(part).opacity]);
    calendar.remove();
    return parts;
  });
  expect(firstDrawn).toEqual([["span", "1"], ["caffold-loading-text", "0"]]);
});

test("a month that cannot be read says so and never looks empty", { tag: "@server-changes" }, async ({ page }) => {
  await mockScheduleCalendar(page);
  let answer = "fail";
  let release;
  await page.route(/\/api\/schedule-calendar\?/, async (route) => {
    if (answer === "fail")
      return route.fulfill({ status: 500, json: { error: { message: "failed" } } });
    if (answer === "hold") await new Promise((resolve) => { release = resolve; });
    return route.fallback();
  });
  await page.goto("/bots/calendar");
  const shared = calendar(page);
  const today = date(shared, "Thursday, December 24");
  const retry = shared.getByRole("button", { name: "Retry" });
  await expect(shared.getByRole("alert")).toHaveText("Couldn’t load schedules.");
  await expect(shared.locator("caffold-loading-text")).toHaveCount(0);
  await expect(retry.locator(".icon")).toHaveCSS("animation-name", "none");
  await expect(today).toBeDisabled();

  answer = "hold";
  await retry.click();
  await expect.poll(() => Boolean(release)).toBe(true);
  await expect(retry.locator(".icon")).toHaveCSS("animation-name", "caffold-busy-spin");
  answer = "pass";
  release();
  await expect(shared.getByRole("alert")).toHaveCount(0);
  await expect(today).toHaveAccessibleName(/Runs: 5/);

  answer = "fail";
  await scheduleCalendarChanged(page);
  await expect(shared.getByRole("alert")).toBeVisible();
  await expect(today).toHaveAccessibleName(/Runs: 5/);
});

test("another version opens over the list of its day and gives the place back", { tag: ["@server-steady", "@webkit"] }, async ({ page }) => {
  await mockScheduleCalendar(page, { schedules: versions() });
  await page.goto("/bots/calendar");
  await date(calendar(page), "Thursday, December 24").click();
  await rows(page).click();
  const link = page.locator("caffold-schedule-details").getByRole("button", { name: "Previous version" });
  await link.click();

  const version = page.locator("caffold-schedule-dialog");
  await expect(version.getByRole("heading", { name: "예전 점검" })).toBeVisible();
  await expect(page.locator("dialog:modal")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(shownWindow(version)).toHaveCount(0);
  await expect(dayDialog(page)).toBeVisible();
  await expect(link).toBeFocused();
});

test("a Bot's own calendar opens from Automation, whatever the shared one shows", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem("caffold:schedule-calendar-bots", "[]"));
  const state = await mockScheduleCalendar(page, { schedules: versions() });
  await page.goto("/bots/pm");
  const automation = page.locator("caffold-bot-automation");
  const trigger = automation.locator(".tool");
  await trigger.click();
  const open = automation.getByRole("button", { name: "Schedule calendar" });
  const distance = await automation.evaluate((element) => {
    const middle = (button) => {
      const box = button.getBoundingClientRect();
      return box.x + box.width / 2;
    };
    const [calendarButton, historyButton] = element.shadowRoot.querySelectorAll(".open");
    return middle(historyButton) - middle(calendarButton);
  });
  const toolbar = await trigger.evaluate((element) => {
    const style = getComputedStyle(document.documentElement);
    const rem = parseFloat(style.fontSize);
    return element.getBoundingClientRect().width + (rem > 16 ? 0 : rem / 2);
  });
  expect(Math.abs(distance - toolbar)).toBeLessThan(1);

  await open.click();
  await expect(automation.locator("#automation")).toBeHidden();
  const own = automation.locator("caffold-schedule-calendar");
  const month = automation.getByRole("dialog", { name: "Schedule calendar" });
  await expect(month).toBeVisible();
  const today = date(own, "Thursday, December 24");
  await expect(today).toHaveAccessibleName(/Runs: 1/);
  expect(state.requests.at(-1).botId).toBe("pm");
  await captureReviewScreenshot(page, testInfo, "own-month");

  await today.click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).locator(".bot")).toHaveCount(0);
  await rows(page).click();
  await page.locator("caffold-schedule-details").getByRole("button", { name: "Previous version" }).click();
  const version = automation.locator("caffold-schedule-dialog");
  await expect(version.getByRole("heading", { name: "예전 점검" })).toBeVisible();
  await expect(dayDialog(page)).toHaveCount(0);
  await expect(page.locator("dialog:modal")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(shownWindow(version)).toHaveCount(0);
  await expect(month).toBeVisible();
  await expect(today).toBeFocused();

  await own.getByRole("button", { name: "Next month" }).click();
  await expect(own.locator("h3")).toHaveText("January 2027");
  await page.keyboard.press("Escape");
  await expect(month).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await open.click();
  await expect(own.locator("h3")).toHaveText("December 2026");
});

test("the month picker opens over a Bot's own calendar and closes before it", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  await mockScheduleCalendar(page, { schedules: versions() });
  await page.goto("/bots/pm");
  const automation = page.locator("caffold-bot-automation");
  await automation.locator(".tool").click();
  await automation.getByRole("button", { name: "Schedule calendar" }).click();
  const own = automation.locator("caffold-schedule-calendar");
  const month = automation.getByRole("dialog", { name: "Schedule calendar" });
  const title = own.locator("h3 button");
  await expect(date(own, "Thursday, December 24")).toHaveAccessibleName(/Runs: 1/);
  await waitForDialogMotion(month);

  await title.press("Enter");
  expect(await placement(own)).toEqual({ below: true, aligned: true, whole: true });
  await captureReviewScreenshot(page, testInfo, "own-month-picker");

  await picker(own).getByRole("button", { name: "Next year" }).press("Enter");
  await page.keyboard.press("Escape");
  await expect(picker(own)).toBeHidden();
  await expect(month).toBeVisible();
  await expect(title).toBeFocused();

  await title.press("Enter");
  await picker(own).getByRole("button", { name: "January 2026" }).press("Enter");
  await expect(own.locator("h3")).toHaveText("January 2026");
  await expect(title).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(month).toBeHidden();
});

test("the keyboard reaches the month picker and what is in it", { tag: "@server-steady" }, async ({ page }) => {
  await mockScheduleCalendar(page, { schedules: versions() });
  await page.goto("/bots/calendar");
  const shared = calendar(page);
  const title = shared.locator("h3 button");
  const panel = picker(shared);
  await expect(shared.locator(".item").first()).toBeVisible();

  await title.press("Enter");
  await expect(panel).toBeVisible();
  for (const name of ["Previous year", "Next year", "January 2026"]) {
    await page.keyboard.press("Tab");
    await expect(panel.getByRole("button", { name, exact: true })).toBeFocused();
  }
  await page.keyboard.press("Space");
  await expect(panel).toBeHidden();
  await expect(title).toHaveText("January 2026");
  await expect(title).toBeFocused();

  await title.press("Enter");
  const today = panel.getByRole("button", { name: "Today" });
  await page.keyboard.press("Tab");
  for (let i = 0; i < 14; i++) await page.keyboard.press("Tab");
  await expect(today).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(title).toHaveText("December 2026");
  await expect(title).toBeFocused();

  await activateActionHintIntoPopover(page, "Choose month");
  await chooseHint(page, popoverActionHintDialog(page), "Next year");
  await expect(panel.locator(".year > span")).toHaveText("2027");
  await page.keyboard.press("f");
  await chooseHint(page, popoverActionHintDialog(page), "May 2027");
  await expect(panel).toBeHidden();
  await expect(title).toHaveText("May 2027");

  await activateActionHintIntoPopover(page, "Choose month");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
});

test("the keyboard reaches the dates and what opens from them", { tag: "@server-steady" }, async ({ page }) => {
  await mockScheduleCalendar(page, { schedules: versions() });
  await page.goto("/bots/calendar");
  const shared = calendar(page);
  await expect(shared.locator(".item").first()).toBeVisible();
  await activateActionHint(page, "Next month");
  await expect(shared.locator("h3")).toHaveText("January 2027");
  await activateActionHintIntoPopover(page, "Choose month");
  await chooseHint(page, popoverActionHintDialog(page), "Today");
  await expect(date(shared, "Thursday, December 24")).toHaveAccessibleName(/Runs: 1/);
  await activateActionHint(page, "Thursday, December 24, Runs: 1");
  await expect(dayDialog(page)).toBeVisible();

  await page.keyboard.press("f");
  const hints = page.locator("caffold-schedule-day .action-hint-dialog");
  await expect(hints.getByLabel("새 점검")).toBeVisible();
  await expect(hints.getByLabel("Next month")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(dayDialog(page)).toBeHidden();
  const dialog = await enterActionHints(page);
  await expect(dialog.getByLabel("Bots in the calendar")).toBeVisible();
});

test("the keyboard reaches the Bot filter and a Bot's own calendar", { tag: "@server-steady" }, async ({ page }) => {
  const rest = schedule("docs", "예제 확인", "14:30", ["TU"]);
  await mockScheduleCalendar(page, { schedules: [...versions(), rest] });
  await page.goto("/bots/calendar");
  await expect(calendar(page).locator(".item").first()).toBeVisible();
  await activateActionHintIntoPopover(page, "Bots in the calendar");
  await chooseHint(page, popoverActionHintDialog(page), "문서 관리");
  await expect(page.locator("caffold-bot-filter .trigger")).toHaveText("Bots: 1");
  await page.keyboard.press("Escape");

  await page.goto("/bots/pm");
  await activateActionHintIntoPopover(page, "Automation");
  await chooseHint(page, popoverActionHintDialog(page), "Schedule calendar");
  const own = page.locator("caffold-bot-automation caffold-schedule-calendar");
  await expect(date(own, "Thursday, December 24")).toHaveAccessibleName(/Runs: 1/);
  await page.keyboard.press("f");
  const hints = page.locator("caffold-bot-automation .action-hint-dialog[open]");
  await chooseHint(page, hints, "Next month");
  await expect(own.locator("h3")).toHaveText("January 2027");
  await page.keyboard.press("f");
  await chooseHint(page, hints, "Choose month");
  await chooseHint(page, popoverActionHintDialog(page), "Today");
  await expect(own.locator("h3")).toHaveText("December 2026");
});

test("a link in a request leaves the calendar with its windows closed", { tag: "@server-steady" }, async ({ page }) => {
  await mockScheduleCalendar(page, {
    schedules: [schedule("pm", "링크 확인", "09:00", "2026-12-24", "[보드](/workspaces/workspace-Caffold/board)를 확인해 줘.")],
  });
  await page.goto("/bots/calendar");
  await date(calendar(page), "Thursday, December 24").click();
  await rows(page).click();
  await page.locator("caffold-schedule-details").getByRole("link", { name: "보드" }).click();
  await expect(page).toHaveURL("/workspaces/workspace-Caffold/board");
  await expect(page.locator("dialog:modal")).toHaveCount(0);
});

function calendar(page) {
  return page.locator("caffold-bot-calendar caffold-schedule-calendar");
}

function date(owner, name) {
  return owner.locator(`.day[aria-label^="${name}"]`);
}

function picker(owner) {
  return owner.locator("caffold-month-picker .panel");
}

// Whether the month picker hangs from the title, starts with it, and shows all
// it holds.
function placement(owner) {
  return owner.locator("caffold-month-picker").evaluate((element) => {
    const [trigger, panel] = [".trigger", ".panel"].map((part) => element.shadowRoot.querySelector(part));
    const [title, box] = [trigger, panel].map((part) => part.getBoundingClientRect());
    const start = getComputedStyle(element).direction === "rtl" ? "right" : "left";
    return {
      below: box.top >= title.bottom && box.top - title.bottom < 8,
      aligned: Math.abs(box[start] - title[start]) < 1,
      whole: box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight
        && panel.scrollHeight <= panel.clientHeight && panel.scrollWidth <= panel.clientWidth,
    };
  });
}

// How far a date stands from the middle of its cell.
function dateOffset(owner) {
  return owner.locator(".day").first().evaluate((cell) => {
    const middle = (element) => {
      const box = element.getBoundingClientRect();
      return box.left + box.width / 2;
    };
    return middle(cell.querySelector(".number")) - middle(cell);
  });
}

function dayDialog(page) {
  return shownWindow(page.locator("caffold-schedule-day"));
}

// The dialog itself, beside the ones its keyboard navigation keeps ready.
function shownWindow(owner) {
  return owner.locator('dialog[aria-labelledby="content-dialog-heading"]');
}

function rows(page) {
  return page.locator("caffold-schedule-day .entry > .row");
}

async function chooseHint(page, hints, name) {
  const code = await hints.getByLabel(name).getAttribute("data-action-hint-code");
  await page.keyboard.type(code.toLowerCase());
}

function field(details, name) {
  return details.locator("dl > div")
    .filter({ has: details.page().locator("dt", { hasText: name }) })
    .locator("dd");
}

function versions() {
  return [
    schedule("pm", "예전 점검", "09:00", "2026-12-10", "예전 요청", {
      active: false,
      nextScheduleId: "pm-새-점검",
    }),
    schedule("pm", "새 점검", "09:00", "2026-12-24", "새 요청", {
      active: false,
      previousScheduleId: "pm-예전-점검",
    }),
  ];
}

// What a month must never show: an item cut by its cell or by the line for
// the rest, a name under its count, more than two lines, a day with schedules
// but no item, or a full cell that does not say in full how many there are.
function misplaced(owner) {
  return owner.locator(".day").evaluateAll((cells) => cells.flatMap((cell) => {
    const problems = [];
    const box = cell.querySelector(".items").getBoundingClientRect();
    const total = cell.querySelector(".total").getBoundingClientRect();
    let hidden = 0;

    for (const item of cell.querySelectorAll(".item")) {
      const edge = item.getBoundingClientRect();
      if (edge.right <= box.left || edge.left >= box.right) {
        hidden++;
        continue;
      }
      const name = item.textContent.trim();
      if (edge.bottom > box.bottom + 0.5) problems.push(["cut", cell.ariaLabel, name]);

      const lines = item.querySelector(".lines");
      const height = parseFloat(getComputedStyle(lines).lineHeight);
      if (lines.clientHeight > 2 * height + 1) problems.push(["lines", cell.ariaLabel, name]);

      if (!item.querySelector(".count")) continue;
      const text = document.createRange();
      text.selectNodeContents(item.querySelector(".count"));
      const count = text.getBoundingClientRect();
      const bounds = lines.getBoundingClientRect();
      text.selectNodeContents(item.querySelector("bdi"));
      for (const line of text.getClientRects()) {
        if (line.top > bounds.bottom - 2 || line.width < 1) continue;
        const beside = line.left < count.right - 1 && line.right > count.left + 1;
        const level = line.top < count.bottom - 2 && line.bottom > count.top + 2;
        if (beside && level) problems.push(["overlap", cell.ariaLabel, name]);
      }
      if (Math.abs(count.bottom - bounds.bottom) > 1.5) problems.push(["count", cell.ariaLabel, name]);
    }
    const items = cell.querySelectorAll(".item").length;
    if (items > 0 && hidden === items) problems.push(["empty", cell.ariaLabel]);
    if (total.height && total.top < box.bottom - 0.5) problems.push(["covered", cell.ariaLabel]);
    if (hidden > 0 !== total.height > 0) problems.push(["total", cell.ariaLabel, hidden]);
    const { scrollWidth, clientWidth } = cell.querySelector(".total");
    if (scrollWidth > clientWidth) problems.push(["clipped total", cell.ariaLabel]);
    return problems;
  }));
}
