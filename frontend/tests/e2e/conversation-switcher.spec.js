import { expect, test } from "@playwright/test";
import {
  enterActionHints,
  waitForActionHintTarget,
} from "./support/action-hints.js";
import { installBrowserDefaults } from "./support/browser-defaults.js";
import { dialogFrame, waitForDialogMotion } from "./support/dialog-frame.js";
import { setPageDisplayLocale } from "./support/display-locale.js";
import { waitForInitialRoute } from "./support/initial-route.js";
import { TASK_PERMISSION_FIXTURE } from "./support/task-api-fixture.js";
import {
  activeListTask,
  activeTaskProjection,
  canonicalTaskState,
  captureReviewScreenshot,
  emitTaskDetailBootstrap,
  installEventSourceMock,
  mockAgentModels,
} from "./support/task-fixtures.js";

const NOW = 1_781_000_000_000;

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

test("opens the recent Task list from a Task and moves to the chosen one", { tag: "@desktop" }, async ({
  page,
}, testInfo) => {
  const tasks = switcherTasks();
  await installSwitcherFixture(page, tasks);
  await page.goto("/tasks/switcher_oldest");
  await expect(page.locator("caffold-task-detail")).toBeVisible();
  await emitTaskDetailBootstrap(page, switcherTaskDetail(tasks[2]));
  await waitForInitialRoute(page);

  const dialog = await openSwitcher(page);
  await expect(taskTab(dialog).locator(".switcher-row-title")).toHaveText([
    "Middle task",
    "Oldest task",
    "Working task, finished long ago",
  ]);

  await expect(taskTab(dialog).locator(".switcher-row-place")).toHaveText([
    "a-deliberately-long-section-name-for-clipping",
    "home",
    "home",
  ]);
  await captureReviewScreenshot(page, testInfo, "conversation-switcher");

  const code = await hintCode(
    page,
    "Open task: Middle task in a-deliberately-long-section-name-for-clipping",
  );
  expect(code).toMatch(/^[A-Z]$/);
  expect(await badgesClearTitles(dialog, page)).toBe(true);
  await page.keyboard.type(code.toLowerCase());

  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/tasks\/switcher_middle$/);
  await expect(page.locator("caffold-task-detail")).toBeVisible();
  const pane = page.locator(".tasks-detail-pane");
  await expect(pane).toBeFocused();
  // The browser would ring this focus; the pane is not a control, so it does not.
  expect(await pane.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
  await expect(pane).toHaveCSS("outline-style", "none");
});

test("keeps the order it opened with while Tasks keep moving", { tag: "@server-changes" }, async ({
  page,
}) => {
  const tasks = switcherTasks();
  await installSwitcherFixture(page, tasks);
  await page.goto("/tasks");
  await waitForInitialRoute(page);

  const dialog = await openSwitcher(page);
  await expect(taskTab(dialog).locator(".switcher-row-title")).toHaveText([
    "Middle task",
    "Oldest task",
    "Working task, finished long ago",
  ]);
  const middle = dialog.locator('[data-conversation-id="switcher_middle"]');
  await expect(middle.locator(".switcher-row-status")).toHaveCount(0);

  await page.evaluate((updated) => {
    window.__taskListEventSource.emit("task-updated", updated);
  }, activeListTask({
    ...tasks[1],
    ...canonicalTaskState("active"),
    recencyMs: NOW + 10_000,
    updatedMs: NOW + 10_000,
    lastCompletedMs: NOW + 10_000,
  }));

  await expect(middle.locator(".switcher-row-status")).toHaveCount(1);
  await expect(middle.locator(".task-status-spinner")).toHaveCSS("animation-name", "caffold-busy-spin");
  await expect(taskTab(dialog).locator(".switcher-row-title")).toHaveText([
    "Middle task",
    "Oldest task",
    "Working task, finished long ago",
  ]);
});

test("draws no unviewed completion on the Task open now", { tag: "@server-steady" }, async ({
  page,
}) => {
  const tasks = switcherTasks();
  tasks[1].unseen = true;
  await installSwitcherFixture(page, tasks);
  await page.goto("/tasks/switcher_oldest");
  await expect(page.locator("caffold-task-detail")).toBeVisible();
  await emitTaskDetailBootstrap(page, switcherTaskDetail(tasks[2]));
  await waitForInitialRoute(page);

  const dialog = await openSwitcher(page);
  await expect(
    dialog.locator('[data-conversation-id="switcher_middle"] .switcher-row-unseen'),
  ).toHaveCount(1);
  await expect(
    dialog.locator('[data-conversation-id="switcher_oldest"] .switcher-row-unseen'),
  ).toHaveCount(0);
  await expect(
    dialog.locator('[data-conversation-id="switcher_oldest"] .switcher-row-time'),
  ).toHaveCount(1);
});

test("draws what a Task is doing before its unviewed completion", { tag: "@server-steady" }, async ({
  page,
}) => {
  const tasks = switcherTasks();
  tasks[0].unseen = true;
  await installSwitcherFixture(page, tasks);
  await page.goto("/tasks/switcher_middle");
  await expect(page.locator("caffold-task-detail")).toBeVisible();
  await emitTaskDetailBootstrap(page, switcherTaskDetail(tasks[1]));
  await waitForInitialRoute(page);

  const dialog = await openSwitcher(page);
  const working = dialog.locator('[data-conversation-id="switcher_newest"]');
  await expect(working.locator("caffold-conversation-status-chip")).toHaveAttribute(
    "data-status",
    "running",
  );
  await expect(working.locator(".switcher-row-unseen")).toHaveCount(0);
  await expect(
    dialog.locator('[data-conversation-id="switcher_oldest"] .switcher-row-unseen'),
  ).toHaveCount(1);
});

test("keeps running spinner phases through updates and reopening", { tag: "@server-changes" }, async ({
  page,
}) => {
  const tasks = switcherTasks().map((task) => ({
    ...task,
    ...canonicalTaskState("active"),
    unseen: false,
  }));
  await installSwitcherFixture(page, tasks);
  await page.goto("/tasks");

  await listSwitcherOpener(page).click();
  const dialog = page.locator("caffold-conversation-switcher-dialog > dialog");
  await expect(dialog).toBeVisible();
  const spinners = taskTab(dialog).locator(".task-status-spinner");

  const phases = () => spinners.evaluateAll((elements) => elements.map((spinner) => {
    const style = getComputedStyle(spinner);
    return {
      delay: style.animationDelay,
      duration: style.animationDuration,
      name: style.animationName,
    };
  }));

  await expect(spinners).toHaveCount(3);
  const initial = await phases();
  for (const phase of initial) {
    expect(phase.name).toBe("caffold-busy-spin");
    expect(phase.duration).toBe("0.8s");
    expect(Number.parseFloat(phase.delay)).toBeLessThan(0);
    expect(Number.parseFloat(phase.delay)).toBeGreaterThanOrEqual(-0.8);
  }

  const row = dialog.locator('[data-conversation-id="switcher_middle"]');
  const retainedSpinner = await row.locator(".task-status-spinner").elementHandle();
  const updated = { ...tasks[1], title: "Renamed running task" };
  await page.evaluate((task) => {
    window.__taskListEventSource.emit("task-updated", task);
  }, activeListTask(updated));
  await expect(row.locator(".switcher-row-title")).toHaveText(updated.title);
  expect(await phases()).toEqual(initial);
  expect(await row.locator(".task-status-spinner").evaluate(
    (spinner, retained) => spinner === retained,
    retainedSpinner,
  )).toBe(true);

  await dialog.getByRole("button", { name: "Close conversation switcher", exact: true }).click();
  await expect(dialog).toBeHidden();
  await listSwitcherOpener(page).click();
  await expect(dialog).toBeVisible();
  expect(await phases()).toEqual(initial);
  expect(await row.locator(".task-status-spinner").evaluate(
    (spinner, retained) => spinner === retained,
    retainedSpinner,
  )).toBe(true);

  await page.evaluate((task) => {
    window.__taskListEventSource.emit("task-updated", task);
  }, activeListTask({ ...updated, ...canonicalTaskState("idle") }));
  await expect(row.locator(".task-status-spinner")).toHaveCount(0);

  await page.evaluate((task) => {
    window.__taskListEventSource.emit("task-updated", task);
  }, activeListTask(updated));
  const restarted = row.locator(".task-status-spinner");
  await expect(restarted).toHaveCount(1);
  await expect(restarted).toHaveCSS("animation-name", "caffold-busy-spin");
  const delay = Number.parseFloat(await restarted.evaluate(
    (spinner) => getComputedStyle(spinner).animationDelay,
  ));
  expect(delay).toBeLessThan(0);
  expect(delay).toBeGreaterThanOrEqual(-0.8);
});

test("opens over a Settings page, which loads neither list itself", { tag: "@server-steady" }, async ({
  page,
}) => {
  let taskListRequests = 0;
  await installSwitcherFixture(page, switcherTasks(), {
    onTaskListRequest: () => {
      taskListRequests += 1;
    },
  });
  await page.goto("/settings/keyboard");
  await waitForInitialRoute(page);
  await expect(page.locator("caffold-settings-workspace")).toBeVisible();
  expect(taskListRequests).toBe(0);

  const dialog = await openSwitcher(page);
  await expect(tabButton(dialog, "Bots")).toHaveAttribute("aria-pressed", "true");
  await expect(botTab(dialog).locator(".switcher-row-title")).toHaveText([
    "Release helper",
    "Office helper",
    "Review helper",
  ]);
  await chooseByHint(page, / — Select Tasks$/);
  await expect(taskTab(dialog).locator(".switcher-row")).toHaveCount(3);
  expect(taskListRequests).toBe(1);

  await chooseByHint(page, / — Open task: Middle task/);
  await expect(page).toHaveURL("/tasks/switcher_middle");
  await expect(page.locator(".tasks-detail-pane")).toBeFocused();
});

test("reports an unloaded Task list instead of calling it empty", { tag: "@server-changes" }, async ({
  page,
}) => {
  const release = deferredTaskList();
  await installSwitcherFixture(page, switcherTasks(), {
    holdTaskList: release.promise,
  });
  await page.goto("/tasks");

  const dialog = await openSwitcher(page, { hints: false });
  await expect(taskTab(dialog).locator(".switcher-empty")).toHaveText(
    "Loading tasks…",
  );

  release.resolve();
  await expect(taskTab(dialog).locator(".switcher-row-title")).toHaveText([
    "Middle task",
    "Oldest task",
    "Working task, finished long ago",
  ]);
  await expect(taskTab(dialog).locator(".switcher-empty")).toBeHidden();
});

test("reopens at the newest Task after being scrolled and closed", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installSwitcherFixture(page, manySwitcherTasks(40));
  await page.goto("/tasks");
  await waitForInitialRoute(page);

  const dialog = await openSwitcher(page);
  const scrollport = taskTab(dialog);
  await scrollport.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  expect(await scrollport.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await openSwitcher(page);

  expect(await scrollport.evaluate((element) => element.scrollTop)).toBe(0);
});

test("closes the whole surface on one Escape and returns focus", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installSwitcherFixture(page, switcherTasks());
  await page.goto("/tasks");
  await waitForInitialRoute(page);

  const dialog = await openSwitcher(page);
  await page.keyboard.press("Escape");

  await expect(dialog).toBeHidden();
  await expect(hintDialog(page)).toBeHidden();
  const surface = page.locator(".task-workspace-surface");
  await expect(surface).toBeFocused();
  expect(await surface.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
  await expect(surface).toHaveCSS("outline-style", "none");
});

test("says an empty active list is empty instead of doing nothing", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installSwitcherFixture(page, []);
  await page.goto("/tasks");
  await expect(page.locator("caffold-task-new")).toBeVisible();

  const dialog = await openSwitcher(page, { hints: false });

  await expect(taskTab(dialog).locator(".switcher-empty")).toHaveText(
    "No active tasks.",
  );
  await expect(taskTab(dialog).locator(".switcher-item")).toHaveCount(0);
});

test("keeps every row on one line at the narrowest supported width", { tag: "@phone" }, async ({
  page,
}, testInfo) => {
  const tasks = switcherTasks();
  await installSwitcherFixture(page, tasks);
  await page.goto("/tasks/switcher_oldest");
  await expect(page.locator("caffold-task-detail")).toBeVisible();
  await expect(page.locator("caffold-task-navigator")).toBeHidden();
  await emitTaskDetailBootstrap(page, switcherTaskDetail(tasks[2]));
  await waitForInitialRoute(page);

  const dialog = await openSwitcher(page);

  const layout = await dialog.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const rows = element.querySelectorAll('[data-switcher-tab="tasks"] .switcher-row');
    return [...rows].map((row) => {
      const title = row.querySelector(".switcher-row-title");
      const context = row.querySelector(".switcher-row-place");
      const style = getComputedStyle(title);
      return {
        withinDialog: row.getBoundingClientRect().right <= bounds.right + 1,
        clipsTitle:
          style.whiteSpace === "nowrap" && style.textOverflow === "ellipsis",
        titleHeight: Math.round(title.getBoundingClientRect().height),
        titleWidth: Math.round(title.getBoundingClientRect().width),
        contextWidth: Math.round(context.getBoundingClientRect().width),
        contextContentWidth: context.scrollWidth,
        contextClipped: context.scrollWidth > context.clientWidth,
        contextRight: Math.round(context.getBoundingClientRect().right),
      };
    });
  });
  expect(layout).toHaveLength(3);
  expect(layout.every((row) => row.withinDialog)).toBe(true);
  expect(layout.every((row) => row.clipsTitle)).toBe(true);
  // A wrapped title would make its row taller than the short ones.
  expect(new Set(layout.map((row) => row.titleHeight)).size).toBe(1);
  // A short Section takes only the width it needs and hands the rest back.
  expect(layout[1].contextWidth).toBeLessThanOrEqual(
    layout[1].contextContentWidth + 1,
  );
  expect(layout[2].contextWidth).toBeLessThanOrEqual(
    layout[2].contextContentWidth + 1,
  );
  // A long one stops at the cap and clips instead of crowding the title out.
  expect(layout[0].contextClipped).toBe(true);
  expect(layout[0].titleWidth).toBeGreaterThan(0);
  // A fixed indicator column keeps every Section label in one line.
  expect(new Set(layout.map((row) => row.contextRight)).size).toBe(1);
  await captureReviewScreenshot(page, testInfo, "conversation-switcher");
});

test("keeps compact ages on one line and announces them in the selected language", { tag: "@phone" }, async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.clock.setFixedTime(NOW);
  await page.route("**/api/server/settings", (route) => route.fulfill({
    json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ko" },
  }));
  const hour = 3_600_000;
  await installSwitcherFixture(page, [
    switcherTask("hours", "최근 작업", { lastCompletedMs: NOW - 15 * hour, recencyMs: NOW }),
    switcherTask("days", "지난 작업", { lastCompletedMs: NOW - 13 * 24 * hour, recencyMs: NOW }),
    switcherTask("months", "오래된 작업", { lastCompletedMs: NOW - 330 * 24 * hour, recencyMs: NOW }),
  ]);

  await page.goto("/tasks");
  await expect(page.locator("html")).toHaveAttribute("lang", "ko");
  await listSwitcherOpener(page).click();
  const dialog = page.locator("caffold-conversation-switcher-dialog > dialog");
  const rows = taskTab(dialog).locator(".switcher-row");
  await expect(rows.locator("time")).toHaveText(["15h", "13d", "11M"]);
  await expect(rows.nth(0)).toHaveAccessibleDescription("15시간 전");
  await expect(rows.nth(1)).toHaveAccessibleDescription("13일 전");
  await expect(rows.nth(2)).toHaveAccessibleDescription("11개월 전");

  const geometry = await rows.evaluateAll((items) => items.map((row) => {
    const time = row.querySelector("time");
    const range = document.createRange();
    range.selectNodeContents(time);
    return {
      lines: range.getClientRects().length,
      fits: range.getBoundingClientRect().right <= row.getBoundingClientRect().right,
      height: row.getBoundingClientRect().height,
    };
  }));
  expect(geometry.every((row) => row.lines === 1 && row.fits && row.height === geometry[0].height)).toBe(true);
  await captureReviewScreenshot(page, testInfo, "conversation-switcher-compact-ages-ko");

  await setPageDisplayLocale(page, "ja");
  await expect(rows.locator("time")).toHaveText(["15h", "13d", "11M"]);
  await expect(rows.nth(0)).toHaveAccessibleDescription("15 時間前");
  await expect(rows.nth(1)).toHaveAccessibleDescription("13 日前");
  await expect(rows.nth(2)).toHaveAccessibleDescription("11 か月前");
  await captureReviewScreenshot(page, testInfo, "conversation-switcher-compact-ages-ja");

  await setPageDisplayLocale(page, "es");
  await expect(rows.locator("time")).toHaveText(["15h", "13d", "11M"]);
  await expect(rows.nth(0)).toHaveAccessibleDescription("hace 15 horas");
  await expect(rows.nth(1)).toHaveAccessibleDescription("hace 13 días");
  await expect(rows.nth(2)).toHaveAccessibleDescription("hace 11 meses");
  await captureReviewScreenshot(page, testInfo, "conversation-switcher-compact-ages-es");
});

test("jumps to another Task from the single visible pane", { tag: "@phone" }, async ({
  page,
}) => {
  const tasks = switcherTasks();
  await installSwitcherFixture(page, tasks);
  await page.goto("/tasks/switcher_oldest");
  await expect(page.locator("caffold-task-detail")).toBeVisible();
  await expect(page.locator("caffold-task-navigator")).toBeHidden();
  await emitTaskDetailBootstrap(page, switcherTaskDetail(tasks[2]));
  await waitForInitialRoute(page);

  const dialog = await openSwitcher(page);
  const code = await hintCode(page, "Open task: Working task, finished long ago in home");
  await page.keyboard.type(code.toLowerCase());

  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/tasks\/switcher_newest$/);
  await expect(page.locator("caffold-task-detail")).toBeVisible();
});

test("hands a long list to Scroll mode and gives the rows it reveals new codes", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installSwitcherFixture(page, manySwitcherTasks(40));
  await page.goto("/tasks");
  await waitForInitialRoute(page);

  const dialog = await openSwitcher(page);
  const firstLabels = await visibleHintLabels(page);
  expect(firstLabels.length).toBeGreaterThan(0);

  await page.keyboard.press("s");

  // One declared surface, so Scroll starts on it without asking which.
  await expect(switcherHud(page)).toBeVisible();
  await expect(switcherHud(page)).toContainText("Scroll: Recent tasks");
  await expect(switcherScrollSelector(page)).toBeHidden();
  await expect(hintDialog(page)).toBeHidden();

  const scrollport = taskTab(dialog);
  expect(await scrollport.evaluate((element) => element.scrollTop)).toBe(0);
  await page.keyboard.press("d");
  await expect
    .poll(() => scrollport.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);

  await page.keyboard.press("f");
  await expect(hintDialog(page)).toBeVisible();
  expect(await visibleHintLabels(page)).not.toEqual(firstLabels);
});

test("brings the chosen Task into view in the Task list", { tag: "@desktop" }, async ({
  page,
}) => {
  // The Task list keeps its own order, so the newest Task sits at its bottom.
  await installSwitcherFixture(page, manySwitcherTasks(40));
  await page.goto("/tasks");
  await waitForInitialRoute(page);
  const listScroll = page.locator("caffold-task-navigator .task-list-scroll");
  await expect(listScroll).toBeVisible();
  expect(await listScroll.evaluate((element) => element.scrollTop)).toBe(0);

  const dialog = await openSwitcher(page);
  const code = await hintCode(page, "Open task: Task 0 in home");
  await page.keyboard.type(code.toLowerCase());
  await expect(dialog).toBeHidden();

  const currentRow = page.locator('caffold-task-navigator .task-row[aria-current="true"]');
  await expect.poll(async () => (await currentRow.count()) ? listScroll.evaluate((element, row) => {
    const view = element.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    return box.top >= view.top - 1 && box.bottom <= view.bottom + 1;
  }, await currentRow.elementHandle()) : null).toBe(true);
});

test("shows each row the time the list is ordered by", { tag: "@server-steady" }, async ({
  page,
}) => {
  // Opening a Task moves its recency to now, so recency must not decide this.
  await installSwitcherFixture(page, [
    switcherTask("looked_at_just_now", "Looked at just now, finished long ago", {
      recencyMs: NOW,
      lastCompletedMs: NOW - 5 * 24 * 60 * 60 * 1000,
    }),
    switcherTask("finished_recently", "Finished an hour ago", {
      recencyMs: NOW - 60 * 60 * 1000,
      lastCompletedMs: NOW - 60 * 60 * 1000,
    }),
  ]);
  await page.goto("/tasks");
  await waitForInitialRoute(page);

  const dialog = await openSwitcher(page);
  await expect(taskTab(dialog).locator(".switcher-row-title")).toHaveText([
    "Finished an hour ago",
    "Looked at just now, finished long ago",
  ]);
  const times = await taskTab(dialog).locator(".switcher-row-time")
    .evaluateAll((elements) => elements.map((element) => element.dateTime));

  // Read top to bottom, the column never goes backwards.
  expect(times).toHaveLength(2);
  expect(new Date(times[0]).getTime())
    .toBeGreaterThan(new Date(times[1]).getTime());
});

test("lists pinned Tasks first, above a divider, each part by when it finished", { tag: "@server-steady" }, async ({
  page,
}) => {
  const tasks = [
    switcherTask("finished_last", "Finished last", {
      recencyMs: NOW,
      lastCompletedMs: NOW,
    }),
    switcherTask("pinned_earlier", "Pinned, finished earlier", {
      recencyMs: NOW - 3_000,
      lastCompletedMs: NOW - 3_000,
    }),
    switcherTask("pinned_later", "Pinned, finished later", {
      recencyMs: NOW - 1_000,
      lastCompletedMs: NOW - 1_000,
    }),
    switcherTask("finished_before", "Finished before", {
      recencyMs: NOW - 2_000,
      lastCompletedMs: NOW - 2_000,
    }),
  ];
  // The list keeps its own pin order; the switcher does not follow it.
  const pinnedIds = ["pinned_earlier", "pinned_later"];
  await installSwitcherFixture(page, tasks);
  await page.route(/\/api\/tasks(?:\?|$)/, (route) => {
    const projection = activeTaskProjection(
      tasks.filter((task) => !pinnedIds.includes(task.taskId)),
    );
    return route.fulfill({
      json: {
        ...projection,
        pinned: pinnedIds.map((taskId) => ({
          sectionId: projection.sections[0].id,
          task: activeListTask(
            tasks.find((task) => task.taskId === taskId),
          ),
        })),
      },
    });
  });
  await page.goto("/tasks");
  await waitForInitialRoute(page);

  const dialog = await openSwitcher(page);
  await expect(taskTab(dialog).locator(".switcher-row-title")).toHaveText([
    "Pinned, finished later",
    "Pinned, finished earlier",
    "Finished last",
    "Finished before",
  ]);
  expect(
    await taskTab(dialog)
      .locator(".switcher-list > li")
      .evaluateAll((items) =>
        items.map((item) =>
          item.classList.contains("switcher-divider")
            ? "divider"
            : item.dataset.conversationId,
        )
      ),
  ).toEqual([
    "pinned_later",
    "pinned_earlier",
    "divider",
    "finished_last",
    "finished_before",
  ]);
});

test("keeps Tasks on their first turn above the Tasks that finish meanwhile", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installSwitcherFixture(page, [
    switcherTask("finished_just_now", "Finished just now", {
      recencyMs: NOW,
      lastCompletedMs: NOW,
    }),
    switcherTask("first_turn_earlier", "First turn, started earlier", {
      recencyMs: NOW - 20 * 60 * 1000,
      state: canonicalTaskState("active"),
    }),
    switcherTask("first_turn_later", "First turn, started later", {
      recencyMs: NOW - 10 * 60 * 1000,
      state: canonicalTaskState("active"),
    }),
  ]);
  await page.goto("/tasks");
  await waitForInitialRoute(page);

  const dialog = await openSwitcher(page);
  await expect(taskTab(dialog).locator(".switcher-row-title")).toHaveText([
    "First turn, started later",
    "First turn, started earlier",
    "Finished just now",
  ]);
});

test("opens from the Task list header by pointer and closes with its X", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installSwitcherFixture(page, switcherTasks());
  await page.goto("/tasks/switcher_oldest");
  await expect(page.locator("caffold-task-detail")).toBeVisible();
  const opener = listSwitcherOpener(page);
  await expect(switcherOpeners(page)).toHaveCount(1);
  await expect(opener).toBeVisible();

  await opener.click();

  const dialog = page.locator("caffold-conversation-switcher-dialog > dialog");
  await expect(dialog).toBeVisible();
  await expect(hintDialog(page)).toBeHidden();
  const rows = taskTab(dialog).locator(".switcher-row");
  await expect(rows.first()).toHaveAccessibleName(
    "Open task: Middle task in a-deliberately-long-section-name-for-clipping",
  );
  // The list takes the opening focus, so no row looks chosen before one is.
  await expect(taskTab(dialog)).toBeFocused();

  await dialog.getByRole("button", { name: "Close conversation switcher" }).click();
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});

test("opens from its button by keyboard with the focus on the list", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installSwitcherFixture(page, switcherTasks());
  await page.goto("/tasks/switcher_oldest");
  await expect(page.locator("caffold-task-detail")).toBeVisible();
  const opener = listSwitcherOpener(page);
  await opener.focus();
  await page.keyboard.press("Enter");

  const dialog = page.locator("caffold-conversation-switcher-dialog > dialog");
  await expect(dialog).toBeVisible();
  const list = taskTab(dialog);
  await expect(list).toBeFocused();
  // The browser would ring this focus; the list is not a control, so it does not.
  expect(await list.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
  await expect(list).toHaveCSS("outline-style", "none");
  await page.keyboard.press("Tab");
  await expect(taskTab(dialog).locator(".switcher-row").first()).toBeFocused();
});

test("hands the Hint session to the switcher when its opener is chosen by Hint", { tag: "@server-steady" }, async ({
  page,
}) => {
  const tasks = switcherTasks();
  await installSwitcherFixture(page, tasks);
  await page.goto("/tasks/switcher_oldest");
  // Hints wait for a loading Task, so this one has to finish loading.
  await emitTaskDetailBootstrap(page, switcherTaskDetail(tasks[2]));
  await expect(page.locator(".task-conversation-pane")).toBeVisible();
  await waitForActionHintTarget(page, "Switch conversation");

  const workspaceHints = await enterActionHints(page);
  const badge = workspaceHints.getByLabel(/ — Switch conversation$/);
  await expect(badge).toBeVisible();
  const code = await badge.getAttribute("data-action-hint-code");
  await page.keyboard.type(code.toLowerCase());

  await expect(page.locator("caffold-conversation-switcher-dialog > dialog"))
    .toBeVisible();
  await expect(hintDialog(page)).toBeVisible();
  await hintCode(page, "Close conversation switcher");
  await hintCode(
    page,
    "Open task: Middle task in a-deliberately-long-section-name-for-clipping",
  );
});

test("keeps the only opener in the Task list header beside a Task on a wide touch screen", { tag: "@foldable" }, async ({
  page,
}) => {
  await installSwitcherFixture(page, switcherTasks());
  await page.goto("/tasks/switcher_oldest");
  await expect(page.locator("caffold-task-detail")).toBeVisible();
  await expect(switcherOpeners(page)).toHaveCount(1);
  await expect(listSwitcherOpener(page)).toBeVisible();
  await expect(routeSwitcherOpener(page)).toBeHidden();

  await listSwitcherOpener(page).tap();
  const dialog = page.locator("caffold-conversation-switcher-dialog > dialog");
  await expect(dialog).toBeVisible();
  await dialog
    .getByRole("button", { name: /^Open task: Middle task/ })
    .tap();

  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/tasks\/switcher_middle$/);
  await expect(page.locator("caffold-task-detail")).toBeVisible();
});

test("offers no opener on a code surface, where the Task list is not shown", { tag: "@foldable" }, async ({
  page,
}) => {
  await installSwitcherFixture(page, switcherTasks());
  await page.goto("/tasks/switcher_oldest/review");
  const workspace = page.locator("caffold-task-workspace");
  await expect(workspace).toHaveAttribute("data-tasks-view", "detail");
  await expect(workspace).toHaveAttribute(
    "data-task-detail-presentation",
    "code",
  );
  await expect(page.locator("caffold-task-navigator")).toBeHidden();

  await expect(switcherOpeners(page)).toHaveCount(0);
});

test("keeps one opener, in the Task list header or beside Back", { tag: "@phone" }, async ({
  page,
}) => {
  await installSwitcherFixture(page, switcherTasks());
  await page.goto("/tasks");
  await expect(page.locator("caffold-task-navigator")).toBeVisible();
  await expect(switcherOpeners(page)).toHaveCount(1);
  await expect(listSwitcherOpener(page)).toBeVisible();

  for (const url of ["/tasks/switcher_oldest", "/tasks/new"]) {
    await page.goto(url);
    await expect(page.locator("caffold-task-navigator"), url).toBeHidden();
    await expect(page.locator(".task-workspace-back"), url).toBeVisible();
    await expect(switcherOpeners(page), url).toHaveCount(1);
    await expect(routeSwitcherOpener(page), url).toBeVisible();
  }
});

test("opens beside Back by tap, closes with its X, and jumps to the chosen Task", { tag: "@phone" }, async ({
  page,
}) => {
  await installSwitcherFixture(page, switcherTasks());
  await page.goto("/tasks/switcher_oldest");
  await expect(page.locator("caffold-task-detail")).toBeVisible();
  const opener = routeSwitcherOpener(page);
  const dialog = page.locator("caffold-conversation-switcher-dialog > dialog");

  await opener.tap();
  await expect(dialog).toBeVisible();
  await expect(hintDialog(page)).toBeHidden();
  await dialog.getByRole("button", { name: "Close conversation switcher" }).tap();
  await expect(dialog).toBeHidden();

  await opener.tap();
  await dialog
    .getByRole("button", { name: /^Open task: Working task, finished long ago/ })
    .tap();

  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/tasks\/switcher_newest$/);
  await expect(page.locator("caffold-task-detail")).toBeVisible();
});

test("returns from successive switched Tasks to the list and then leaves Caffold", { tag: "@server-steady" }, async ({
  page,
}) => {
  const tasks = switcherTasks();
  await installSwitcherFixture(page, tasks);
  await page.goto("data:text/html,<title>Before Caffold</title>");
  await page.goto("/tasks/switcher_oldest/review?file=planner.rs");
  await expect(page.locator("caffold-task-workspace")).toHaveAttribute("data-task-detail-presentation", "code");
  await emitTaskDetailBootstrap(page, switcherTaskDetail(tasks[2]));
  await waitForInitialRoute(page);

  await openSwitcher(page);
  const middleCode = await hintCode(page, "Open task: Middle task in a-deliberately-long-section-name-for-clipping");
  await page.keyboard.type(middleCode.toLowerCase());
  await expect(page).toHaveURL("/tasks/switcher_middle");
  await expect(page.locator(".tasks-detail-pane")).toBeFocused();

  await openSwitcher(page);
  const workingCode = await hintCode(page, "Open task: Working task, finished long ago in home");
  await page.keyboard.type(workingCode.toLowerCase());
  await expect(page).toHaveURL("/tasks/switcher_newest");

  await page.goBack();
  await expect(page).toHaveURL("/");
  await expect(page.locator("caffold-task-navigator")).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL("/tasks/switcher_newest");
  await page.goBack();
  await expect(page).toHaveURL("/");
  await page.goBack();
  await expect(page).toHaveTitle("Before Caffold");
});

test("stands at the end of Back's row, as far from it as Back from the start", { tag: "@phone" }, async ({
  page,
}, testInfo) => {
  await installSwitcherFixture(page, switcherTasks());
  await page.goto("/tasks/switcher_oldest");
  await expect(page.locator("caffold-task-detail")).toBeVisible();
  await expect(routeSwitcherOpener(page)).toBeVisible();

  const layout = await page.locator("caffold-task-workspace").evaluate(
    (workspace, titleElement) => {
      const back = workspace.shadowRoot
        .querySelector(".task-workspace-back")
        .getBoundingClientRect();
      const switcher = workspace.shadowRoot
        .querySelector(".task-workspace-switcher")
        .getBoundingClientRect();
      const title = titleElement.getBoundingClientRect();
      const center = (box) => box.top + box.height / 2;
      return {
        insets: [back.left, workspace.getBoundingClientRect().right - switcher.right],
        sizes: [back.width, back.height, switcher.width, switcher.height],
        controlCenterDelta: Math.abs(center(back) - center(switcher)),
        titleCenterDelta: Math.abs(center(switcher) - center(title)),
        titleClearance: [title.left - back.right, switcher.left - title.right],
      };
    },
    await page.locator("caffold-task-detail-summary .task-detail-heading > h2").elementHandle(),
  );

  expect(layout.insets[1]).toBeCloseTo(layout.insets[0], 1);
  expect(new Set(layout.sizes).size).toBe(1);
  expect(layout.controlCenterDelta).toBeLessThanOrEqual(0.5);
  expect(layout.titleCenterDelta).toBeLessThanOrEqual(2);
  for (const clearance of layout.titleClearance) {
    expect(clearance).toBeGreaterThan(0);
  }
  await captureReviewScreenshot(page, testInfo, "conversation-switcher-route-control");
});

test("draws its header the way the content dialogs draw theirs", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const tasks = switcherTasks();
  await installSwitcherFixture(page, tasks);
  await page.goto("/tasks/switcher_oldest");
  // The Markdown preview lives in a loaded Task.
  await emitTaskDetailBootstrap(page, switcherTaskDetail(tasks[2]));
  await expect(page.locator(".task-conversation-pane")).toBeVisible();

  const preview = page.locator("caffold-markdown-preview-dialog");
  await preview.evaluate((element) =>
    element.openMarkdown({ markdown: "# Reference" }));
  const previewDialog = page.locator(
    "caffold-markdown-preview-dialog > caffold-content-dialog > dialog",
  );
  await expect(previewDialog).toBeVisible();
  const reference = await dialogHeaderGeometry(previewDialog, CONTENT_DIALOG_HEADER);
  await previewDialog
    .getByRole("button", { name: "Close Markdown preview" })
    .click();
  await expect(previewDialog).toBeHidden();

  await switcherOpeners(page).click();
  const dialog = page.locator("caffold-conversation-switcher-dialog > dialog");
  await expect(dialog).toBeVisible();
  const header = await dialogHeaderGeometry(dialog, {
    header: ".switcher-header",
    title: ".switcher-title",
    close: ".switcher-close",
  });

  expect(headerApartFromX(header)).toEqual(headerApartFromX(reference));
  // The X itself, not the square around it, stands as far from the end as
  // the title from the start.
  expect(header.closeGlyphEnd).toBeCloseTo(header.titleStart, 1);
  await captureReviewScreenshot(page, testInfo, "conversation-switcher-header");
});

test("ends its rows where its close button's X ends", { tag: "@all-viewports" }, async ({ page }) => {
  await installSwitcherFixture(page, switcherTasks());
  await page.goto("/tasks");
  const dialog = await openSwitcher(page, { hints: false });
  const { closeGlyphEnd } = await dialogHeaderGeometry(dialog, {
    header: ".switcher-header",
    title: ".switcher-title",
    close: ".switcher-close",
  });
  const rowEnd = await dialog.evaluate((element) => {
    const row = element.querySelector(".switcher-row");
    const frame = element.getBoundingClientRect();
    const content =
      row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingInlineEnd);
    return frame.right - parseFloat(getComputedStyle(element).borderRightWidth) - content;
  });
  expect(rowEnd).toBeCloseTo(closeGlyphEnd, 1);
});

test("is at least half its tallest on a wide screen and a sheet at least half a phone's height", { tag: ["@desktop", "@phone"] }, async ({
  page,
}, testInfo) => {
  // Three Tasks are fewer rows than either least height holds.
  await installSwitcherFixture(page, switcherTasks());
  await page.goto("/tasks");
  const dialog = await openSwitcher(page, { hints: false });
  const frame = await dialog.evaluate(dialogFrame);
  if (testInfo.project.name === "phone") {
    expect(frame).toMatchObject({
      corners: ["16px", "16px", "0px", "0px"],
      bottomBorder: "0px",
    });
    expect(frame.gaps[0]).toBe(0);
    expect(frame.gaps[1]).toBe(0);
    expect(frame.gaps[3]).toBe(0);
    expect(frame.height).toBeCloseTo(frame.viewportHeight / 2, 0);
  } else {
    expect(frame.corners).toEqual(["10px", "10px", "10px", "10px"]);
    expect(frame.height).toBeCloseTo(16 * frame.rem, 0);
  }
});

test("keeps the close button at the left edge of Arabic title-and-X dialogs", { tag: ["@all-viewports", "@webkit"] }, async ({ page }, testInfo) => {
  const tasks = switcherTasks();
  await installSwitcherFixture(page, tasks);
  await page.route("**/api/server/settings", (route) => route.fulfill({
    json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ar" },
  }));
  await page.goto("/tasks/switcher_oldest");
  await emitTaskDetailBootstrap(page, switcherTaskDetail(tasks[2]));
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.locator(".task-conversation-pane")).toBeVisible();

  const markdown = page.locator("caffold-markdown-preview-dialog");
  await markdown.evaluate((element) => element.openMarkdown({ markdown: "# Reference" }));
  const markdownDialog = page.locator(
    "caffold-markdown-preview-dialog > caffold-content-dialog > dialog",
  );
  await expect(markdownDialog).toBeVisible();
  const markdownHeader = await dialogHeaderGeometry(markdownDialog, CONTENT_DIALOG_HEADER);
  expect(markdownHeader.closeDrawnEnd).toBeCloseTo(markdownHeader.titleStart, 1);
  await markdownDialog.locator(".content-dialog-close").click();
  await expect(markdownDialog).toBeHidden();

  await page.getByRole("button", { name: "تبديل المحادثة", exact: true }).click();
  const dialog = page.locator("caffold-conversation-switcher-dialog > dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".switcher-header")).toHaveCSS("direction", "rtl");
  const switcherHeader = await dialogHeaderGeometry(dialog, {
    header: ".switcher-header",
    title: ".switcher-title",
    close: ".switcher-close",
  });
  expect(headerApartFromX(switcherHeader)).toEqual(headerApartFromX(markdownHeader));
  expect(switcherHeader.closeGlyphEnd).toBeCloseTo(switcherHeader.titleStart, 1);
  await captureReviewScreenshot(page, testInfo, "rtl-conversation-switcher-header");
  await dialog.locator(".switcher-close").click();
  await expect(dialog).toBeHidden();
});

test("shortcut help opened over the switcher takes Action Hints until it closes", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installSwitcherFixture(page, switcherTasks());
  await page.goto("/tasks");
  await waitForInitialRoute(page);
  const dialog = await openSwitcher(page);
  const help = page.locator(
    "caffold-keyboard-shortcut-dialog > dialog:modal",
  );
  const helpHints = help.locator("caffold-action-hint-dialog > dialog:modal");

  await page.keyboard.press("?");
  await expect(help).toBeVisible();
  await expect(hintDialog(page)).toBeHidden();
  await expect(dialog).toBeVisible();

  await page.keyboard.press("f");
  await expect(helpHints.locator("button[data-action-hint-code]"))
    .toHaveCount(1);
  await expect(helpHints.getByLabel(/ — Close keyboard shortcuts$/))
    .toBeVisible();
  await page.keyboard.press("Escape");
  await expect(helpHints).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(help).toBeHidden();

  await expect(dialog).toBeVisible();
  await page.keyboard.press("f");
  await expect(hintDialog(page)).toBeVisible();
  await expect(hintDialog(page).getByLabel(
    "Open task: Middle task in a-deliberately-long-section-name-for-clipping",
  )).toBeVisible();
});

test("goes from a Bot to a Task and back, each returning to its own list", { tag: ["@desktop", "@phone"] }, async ({
  page,
}) => {
  await installSwitcherFixture(page, switcherTasks());
  await page.goto("/bots/office_bot");
  await expect(page.locator("caffold-bot-header")).toBeVisible();
  const dialog = page.locator("caffold-conversation-switcher-dialog > dialog");

  await switcherOpeners(page).click();
  await expect(tabButton(dialog, "Bots")).toHaveAttribute("aria-pressed", "true");
  await tabButton(dialog, "Tasks").click();
  await dialog.getByRole("button", { name: /^Open task: Middle task/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL("/tasks/switcher_middle");
  await expect(page.locator("caffold-task-detail")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL("/");
  await expect(page.locator("caffold-task-navigator")).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL("/tasks/switcher_middle");

  await switcherOpeners(page).click();
  await expect(tabButton(dialog, "Tasks")).toHaveAttribute("aria-pressed", "true");
  await tabButton(dialog, "Bots").click();
  await dialog.getByRole("button", { name: "Open bot: Review helper in Office" }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL("/bots/review_bot");
  await expect(page.locator("caffold-bot-header").getByRole("heading")).toHaveText("Review helper");

  await page.goBack();
  await expect(page).toHaveURL("/bots");
  await expect(page.locator("caffold-bot-navigator")).toBeVisible();
});

test("opens from every list's header on the side viewed last", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installSwitcherFixture(page, switcherTasks());
  await page.goto("/notes");
  const dialog = page.locator("caffold-conversation-switcher-dialog > dialog");
  const navigation = page.locator("caffold-task-workspace-navigation");

  const expectFirstTab = async (tab) => {
    await expect(switcherOpeners(page)).toHaveCount(1);
    await switcherOpeners(page).click();
    await expect(tabButton(dialog, tab)).toHaveAttribute("aria-pressed", "true");
  };
  const close = async () => {
    await dialog.getByRole("button", { name: "Close conversation switcher" }).click();
    await expect(dialog).toBeHidden();
  };

  // Neither side has been viewed yet.
  await expectFirstTab("Bots");
  // Looking at the other tab here does not count as viewing that side.
  await tabButton(dialog, "Tasks").click();
  await close();
  await expectFirstTab("Bots");
  await close();

  await navigation.getByRole("button", { name: "Tasks" }).click();
  await expectFirstTab("Tasks");
  await close();
  for (const screen of ["Settings", "Notes"]) {
    await navigation.getByRole("button", { name: screen }).click();
    await expectFirstTab("Tasks");
    await close();
  }

  await navigation.getByRole("button", { name: "Bots" }).click();
  await expectFirstTab("Bots");
  await close();
  await navigation.getByRole("button", { name: "Settings" }).click();
  await expectFirstTab("Bots");
});

test("leaves its button out of a Note and a Settings page, where only T opens it", { tag: "@phone" }, async ({
  page,
}) => {
  await installSwitcherFixture(page, switcherTasks());
  await page.route(/\/api\/notes\/plan(?:\?|$)/, (route) => route.fulfill({
    json: {
      id: "plan",
      name: "Plan",
      content: "# Plan",
      location: [],
      createdAtMs: NOW,
      updatedAtMs: NOW,
      createdBy: { taskId: "writer", state: "deleted" },
      updatedBy: { taskId: "writer", state: "deleted" },
    },
  }));
  for (const [url, back] of [
    ["/notes/plan", "Back to notes"],
    ["/settings/keyboard", "Back to settings"],
  ]) {
    await page.goto(url);
    await waitForInitialRoute(page);
    await expect(page.getByRole("button", { name: back }), url).toBeVisible();
    await expect(switcherOpeners(page), url).toHaveCount(0);
    await openSwitcher(page);
  }
});

test("goes from T through a tab's code to a conversation's code", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installSwitcherFixture(page, switcherTasks());
  await page.goto("/bots/office_bot");
  await expect(page.locator("caffold-bot-header")).toBeVisible();

  const dialog = await openSwitcher(page);
  await hintCode(page, "Open bot: Review helper in Office");
  await expect(hintDialog(page).getByLabel(/ — Open task:/)).toHaveCount(0);

  await chooseByHint(page, / — Select Tasks$/);
  await expect(tabButton(dialog, "Tasks")).toHaveAttribute("aria-pressed", "true");
  await expect(hintDialog(page).getByLabel(/ — Open bot:/)).toHaveCount(0);
  await chooseByHint(page, "Open task: Oldest task in home");

  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL("/tasks/switcher_oldest");
  await expect(page.locator(".tasks-detail-pane")).toBeFocused();
});

test("marks the Task a Bot took the screen from once it finishes", { tag: "@server-changes" }, async ({
  page,
}) => {
  const tasks = switcherTasks().map((task) => ({ ...task, unseen: false }));
  await installSwitcherFixture(page, tasks, { bots: [switcherBots()[1]] });
  await page.goto("/tasks/switcher_middle");
  await expect(page.locator("caffold-task-detail")).toBeVisible();
  await emitTaskDetailBootstrap(page, switcherTaskDetail(tasks[1]));
  await waitForInitialRoute(page);

  const dialog = await openSwitcher(page);
  await chooseByHint(page, / — Select Bots$/);
  await chooseByHint(page, / — Open bot: Office helper/);
  await expect(page).toHaveURL("/bots/office_bot");

  await openSwitcher(page);
  const left = dialog.locator('[data-conversation-id="switcher_middle"]');
  await expect(left.locator(".switcher-row-unseen")).toHaveCount(0);
  await page.evaluate((updated) => {
    window.__taskListEventSource.emit("task-updated", updated);
  }, activeListTask({ ...tasks[1], unseen: true }));
  await expect(left.locator(".switcher-row-unseen")).toHaveCount(1);
});

test("says beside each tab's name what its list has to report", { tag: "@server-changes" }, async ({
  page,
}, testInfo) => {
  const tasks = switcherTasks();
  await installSwitcherFixture(page, tasks, {
    bots: switcherBots().filter(({ botId }) => botId !== "review_bot"),
  });
  await page.goto("/tasks/switcher_middle");
  await expect(page.locator("caffold-task-detail")).toBeVisible();
  const dialog = await openSwitcher(page, { hints: false });

  // One Task works and another finished unviewed: the work is what shows.
  const tabs = dialog.locator("caffold-segmented-control");
  const tasksMark = tabs.locator('[slot="tasks"]');
  const botsMark = tabs.locator('[slot="bots"]');
  await expect(tasksMark).toHaveAttribute("data-status", "running");
  await expect(tabButton(dialog, "Tasks")).toHaveAccessibleDescription("running");
  await expect(botsMark.locator(".task-unseen-complete")).toBeVisible();
  await expect(tabButton(dialog, "Bots")).toHaveAccessibleDescription("Completed - not viewed");
  await captureReviewScreenshot(page, testInfo, "conversation-switcher-tab-marks");

  await page.evaluate((updated) => {
    window.__taskListEventSource.emit("task-updated", updated);
  }, activeListTask({ ...tasks[0], ...canonicalTaskState("idle") }));
  await expect(tasksMark.locator(".task-unseen-complete")).toBeVisible();

  await page.evaluate((updated) => {
    window.__taskListEventSource.emit("task-updated", updated);
  }, activeListTask({ ...tasks[2], unseen: false }));
  await expect(tasksMark).toHaveCount(0);
});

test("keeps its size and tab bar in place when the tab changes", { tag: ["@all-viewports", "@webkit"] }, async ({
  page,
}, testInfo) => {
  await installSwitcherFixture(page, manySwitcherTasks(12));
  await page.goto("/bots");
  await expect(page.locator("caffold-bot-navigator")).toBeVisible();
  await switcherOpeners(page).click();
  const dialog = page.locator("caffold-conversation-switcher-dialog > dialog");
  await expect(botTab(dialog).locator(".switcher-row")).toHaveCount(3);
  await expect(taskTab(dialog).locator(".switcher-row")).toHaveCount(12);

  const layout = () => dialog.evaluate((element) => {
    const box = (target) => target.getBoundingClientRect().toJSON();
    const tabs = element.querySelector("caffold-segmented-control");
    return {
      dialog: box(element),
      tabs: [...tabs.shadowRoot.querySelectorAll("button")].map(box),
    };
  });
  const onBots = await layout();
  await captureReviewScreenshot(page, testInfo, "conversation-switcher-bots");
  await tabButton(dialog, "Tasks").click();
  await expect(taskTab(dialog)).toBeVisible();
  await expect(botTab(dialog)).toBeHidden();
  expect(await layout()).toEqual(onBots);
  await captureReviewScreenshot(page, testInfo, "conversation-switcher-tasks");

  // The tabs share the width between the title's start and the X's end.
  expect(onBots.tabs[0].width).toBeCloseTo(onBots.tabs[1].width, 0);
  // Twelve Tasks need more than the least height three Bots would leave.
  const rows = await taskTab(dialog).locator(".switcher-row").evaluateAll(
    (elements) => elements.reduce((sum, row) => sum + row.getBoundingClientRect().height, 0),
  );
  expect(onBots.dialog.height).toBeGreaterThan(Math.min(rows, page.viewportSize().height / 2));
});

test("tells a list that is loading, could not load, or is empty apart in each tab", { tag: "@server-changes" }, async ({
  page,
}) => {
  const release = deferredTaskList();
  await installSwitcherFixture(page, [], { bots: [], holdTaskList: release.promise });
  let failing = true;
  await page.route(/\/api\/workspaces(?:\?|$)/, (route) => failing
    ? route.fulfill({ status: 500, json: { error: { code: "internal", message: "down" } } })
    : route.fallback());
  await page.goto("/bots");
  await waitForInitialRoute(page);

  const dialog = await openSwitcher(page, { hints: false });
  await expect(botTab(dialog).locator(".switcher-empty")).toHaveText("Could not load bots.");
  await chooseByHint(page, / — Select Tasks$/);
  await expect(taskTab(dialog).locator(".switcher-empty")).toHaveText("Loading tasks…");
  release.resolve();
  await expect(taskTab(dialog).locator(".switcher-empty")).toHaveText("No active tasks.");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // Opening it again asks for the list that failed.
  failing = false;
  await openSwitcher(page, { hints: false });
  await expect(botTab(dialog).locator(".switcher-empty")).toHaveText("No bots yet");
});

test("stands in line in all four lists' headers", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installSwitcherFixture(page, switcherTasks());
  // The drawn square of the header's last button, from the pane's own edges.
  const lastSquare = (navigator) => page.locator(navigator).evaluate((element) => {
    const switcher = element.shadowRoot
      .querySelector("caffold-conversation-switcher-button")
      .shadowRoot.querySelector("button");
    const last = element.shadowRoot.querySelector("header .actions > button, .task-list-actions") ?? switcher;
    const pane = element.getBoundingClientRect();
    const box = last.getBoundingClientRect();
    const square = getComputedStyle(last, "::before");
    const round = (value) => Math.round(value * 10) / 10;
    return {
      end: round(pane.right - box.right + parseFloat(square.right)),
      top: round(box.top + parseFloat(square.top) - pane.top),
      bottom: round(box.bottom - parseFloat(square.bottom) - pane.top),
    };
  });

  await page.goto("/");
  await expect(page.locator("caffold-task-navigator")).toBeVisible();
  const reference = await lastSquare("caffold-task-navigator");
  for (const [url, navigator] of [
    ["/bots", "caffold-bot-navigator"],
    ["/notes", "caffold-notes-navigator"],
    ["/settings", "caffold-settings-navigator"],
  ]) {
    await page.goto(url);
    await expect(page.locator(navigator), url).toBeVisible();
    await expect(switcherOpeners(page), url).toBeVisible();
    expect(await lastSquare(navigator), url).toEqual(reference);
    await captureReviewScreenshot(page, testInfo, `conversation-switcher-header-${navigator}`);
  }
});

test("ends a long Bot name before its button, on the line a Task's stands on", { tag: "@phone" }, async ({
  page,
}, testInfo) => {
  const [release, office] = switcherBots();
  await installSwitcherFixture(page, switcherTasks(), {
    bots: [{ ...office, title: "Release planning and website improvement helper for every platform" }, release],
  });

  const measure = async (heading) => {
    const opener = await routeSwitcherOpener(page).boundingBox();
    const title = await page.locator(heading).boundingBox();
    return { opener, title };
  };
  await page.goto("/tasks/switcher_oldest");
  const taskTitle = "caffold-task-detail-summary .task-detail-heading > h2";
  await expect(page.locator(taskTitle)).toBeVisible();
  const task = await measure(taskTitle);

  await page.goto("/bots/office_bot");
  await expect(page.locator("caffold-bot-header header > h2[title]")).toBeVisible();
  const bot = await measure("caffold-bot-header header > h2[title]");
  expect(bot.opener).toEqual(task.opener);
  expect(bot.title.x + bot.title.width).toBeLessThanOrEqual(bot.opener.x);
  expect(bot.title.x).toBeCloseTo(task.title.x, 0);
  expect(await page.locator("caffold-bot-header header > h2[title] > bdi").evaluate(
    (element) => element.scrollWidth > element.clientWidth,
  )).toBe(true);
  await captureReviewScreenshot(page, testInfo, "conversation-switcher-bot-title");
});

test("lays both tabs out from the right in Arabic, long names cut at their end", { tag: ["@desktop", "@phone"] }, async ({
  page,
}, testInfo) => {
  const [release, office] = switcherBots();
  await installSwitcherFixture(page, switcherTasks(), {
    bots: [{ ...office, title: "مساعد التخطيط للإصدارات وتحسين الموقع على جميع المنصات والأجهزة القابلة للطي والهواتف وأجهزة سطح المكتب والمتصفحات المختلفة" }, release],
  });
  await page.route("**/api/server/settings", (route) => route.fulfill({
    json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ar" },
  }));
  await page.goto("/bots");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await page.getByRole("button", { name: "تبديل المحادثة", exact: true }).click();
  const dialog = page.locator("caffold-conversation-switcher-dialog > dialog");
  await expect(botTab(dialog).locator(".switcher-row")).toHaveCount(2);

  const layout = await dialog.evaluate((element) => {
    const left = (target) => target.getBoundingClientRect().left;
    const tabs = element.querySelector("caffold-segmented-control").shadowRoot;
    const [bots, tasks] = [...tabs.querySelectorAll("button")].map(left);
    const row = element.querySelector('[data-conversation-id="office_bot"]');
    const title = row.querySelector(".switcher-row-title");
    // An English workspace name keeps its first letter in view.
    const place = element.querySelector('[data-conversation-id="release_bot"] .switcher-row-place');
    const text = document.createTreeWalker(place, NodeFilter.SHOW_TEXT).nextNode();
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 1);
    const letter = range.getBoundingClientRect();
    const clip = place.getBoundingClientRect();
    return {
      botsAfterTasks: bots > tasks,
      titleAfterPlace: left(title) > left(row.querySelector(".switcher-row-place")),
      titleCut: title.scrollWidth > title.clientWidth,
      placeCut: place.scrollWidth > place.clientWidth,
      placeStartsInView: letter.left >= clip.left - 0.5 && letter.right <= clip.right + 0.5,
      overflows: element.scrollWidth > element.clientWidth,
    };
  });
  expect(layout).toEqual({
    botsAfterTasks: true,
    titleAfterPlace: true,
    titleCut: true,
    placeCut: true,
    placeStartsInView: true,
    overflows: false,
  });
  await captureReviewScreenshot(page, testInfo, "rtl-conversation-switcher-bots");
});

async function openSwitcher(page, { hints = true } = {}) {
  const surface = page.locator(".task-workspace-surface");
  await surface.evaluate((element) => element.focus({ preventScroll: true }));
  await expect(surface).toBeFocused();
  await page.keyboard.press("t");
  const dialog = page.locator("caffold-conversation-switcher-dialog > dialog");
  await expect(dialog).toBeVisible();
  if (hints) {
    await expect(hintDialog(page)).toBeVisible();
  }
  return dialog;
}

function hintDialog(page) {
  return page.locator(
    "caffold-conversation-switcher-dialog caffold-action-hint-dialog > dialog",
  );
}

function hintBadges(page) {
  return hintDialog(page).locator("button[data-action-hint-code]");
}

async function visibleHintLabels(page) {
  return hintBadges(page).evaluateAll((badges) =>
    badges.map((badge) => badge.getAttribute("aria-label")));
}

/**
 * Every row's badge sits in the leading gutter, clear of the title it names.
 *
 * The gutter is what keeps the two apart, so this checks the gap rather than
 * which side the badge chose. Close has a badge too, so each row finds its
 * own by name.
 */
async function badgesClearTitles(dialog, page) {
  const rows = await taskTab(dialog).locator(".switcher-row").evaluateAll(
    (elements) => elements.map((element) => ({
      label: element.getAttribute("aria-label"),
      titleStart: element
        .querySelector(".switcher-row-title")
        .getBoundingClientRect().left,
    })),
  );
  const badges = await hintBadges(page).evaluateAll((elements) =>
    elements.map((element) => ({
      label: element.getAttribute("aria-label"),
      right: element.getBoundingClientRect().right,
    })));
  return rows.every(({ label, titleStart }) => {
    const badge = badges.find((candidate) =>
      candidate.label.endsWith(` — ${label}`));
    return Boolean(badge) && badge.right <= titleStart;
  });
}

async function hintCode(page, accessibleName) {
  const badge = hintDialog(page).getByLabel(accessibleName);
  await expect(badge).toBeVisible();
  const code = await badge.getAttribute("data-action-hint-code");
  expect(code).toMatch(/^[A-Z]+$/);
  return code;
}

/** The Task tab's list, which also holds its loading and empty text. */
function taskTab(dialog) {
  return dialog.locator('[data-switcher-tab="tasks"]');
}

function botTab(dialog) {
  return dialog.locator('[data-switcher-tab="bots"]');
}

function tabButton(dialog, name) {
  return dialog
    .locator("caffold-segmented-control")
    .getByRole("button", { name, exact: true });
}

/** Types the code of the one badge with this name. */
async function chooseByHint(page, accessibleName) {
  const code = await hintCode(page, accessibleName);
  await page.keyboard.type(code.toLowerCase());
}

/** Every opener a person can see right now; hidden ones are not buttons to them. */
function switcherOpeners(page) {
  return page
    .locator("caffold-task-workspace")
    .getByRole("button", { name: "Switch conversation", exact: true });
}

function listSwitcherOpener(page) {
  return page.locator(
    "caffold-task-navigator .task-list-primary-header .switcher-button",
  );
}

function routeSwitcherOpener(page) {
  return page.locator(
    "caffold-task-workspace > .task-workspace-route-controls > .task-workspace-switcher",
  );
}

/** Header boxes measured from the dialog's own edges, so widths can differ. */
const CONTENT_DIALOG_HEADER = {
  header: "header",
  title: "h2",
  close: ".content-dialog-close",
};

// Where the header's parts sit inside the dialog's border, once the dialog
// has stopped moving, with the close button at rest: focused, it draws its
// square even where it otherwise draws its icon alone.
// The header apart from where its X stands across it: the conversation switcher places
// the X by the X itself, the content dialogs by the square around it.
function headerApartFromX({ closeEnd, closeDrawnEnd, closeGlyphEnd, closeInset, ...rest }) {
  return { ...rest, closeInset: [closeInset[0], closeInset[2]] };
}

async function dialogHeaderGeometry(dialog, selectors) {
  await waitForDialogMotion(dialog);
  await dialog.locator(selectors.close).evaluate((button) => button.blur());
  return dialog.evaluate((element, { header, title, close }) => {
    const round = (value) => Math.round(value * 100) / 100;

    const outer = element.getBoundingClientRect();
    const frame = getComputedStyle(element);
    const box = {
      left: outer.left + parseFloat(frame.borderLeftWidth),
      right: outer.right - parseFloat(frame.borderRightWidth),
      top: outer.top + parseFloat(frame.borderTopWidth),
    };

    const headerElement = element.querySelector(header);
    const headerBox = headerElement.getBoundingClientRect();
    const headerBorder = parseFloat(
      getComputedStyle(headerElement).borderBottomWidth,
    );
    const titleElement = element.querySelector(title);
    const titleBox = titleElement.getBoundingClientRect();
    const titleStyle = getComputedStyle(titleElement);

    const closeButton = element.querySelector(close);
    const closeBox = closeButton.getBoundingClientRect();
    // The square the button draws, or its icon where it draws none.
    const surface = getComputedStyle(closeButton, "::before");
    const closeDrawnBox =
      surface.backgroundColor === "rgba(0, 0, 0, 0)"
        ? closeButton.querySelector("svg").getBoundingClientRect()
        : {
            left: closeBox.left + parseFloat(surface.left),
            right: closeBox.right - parseFloat(surface.right),
          };

    const rtl = getComputedStyle(headerElement).direction === "rtl";
    const startOffset = (outer, inner) => rtl ? outer.right - inner.right : inner.left - outer.left;
    const endOffset = (outer, inner) => rtl ? inner.left - outer.left : outer.right - inner.right;
    return {
      headerTop: round(headerBox.top - box.top),
      headerHeight: round(headerBox.height - headerBorder),
      titleStart: round(startOffset(box, titleBox)),
      titleCenter: round(titleBox.top + titleBox.height / 2 - headerBox.top),
      titleType: [
        titleStyle.fontSize,
        titleStyle.fontWeight,
        titleStyle.lineHeight,
      ],
      closeSize: [round(closeBox.width), round(closeBox.height)],
      closeEnd: round(endOffset(box, closeBox)),
      closeDrawnEnd: round(endOffset(box, closeDrawnBox)),
      closeGlyphEnd: round(endOffset(box, closeButton.querySelector("svg").getBoundingClientRect())),
      closeCenter: round(closeBox.top + closeBox.height / 2 - headerBox.top),
      closeInset: [
        round(closeBox.top - headerBox.top),
        round(endOffset(headerBox, closeBox)),
        round(headerBox.bottom - headerBorder - closeBox.bottom),
      ],
    };
  }, selectors);
}

const LONG_SECTION =
  "frontend/tests/e2e/fixtures/home/a-deliberately-long-section-name-for-clipping";

function switcherTasks() {
  return [
    switcherTask("switcher_newest", "Working task, finished long ago", {
      recencyMs: NOW + 3_000,
      lastCompletedMs: NOW - 500_000,
      state: canonicalTaskState("active"),
    }),
    switcherTask("switcher_middle", "Middle task", {
      recencyMs: NOW + 2_000,
      lastCompletedMs: NOW + 2_000,
      cwdPath: LONG_SECTION,
    }),
    switcherTask("switcher_oldest", "Oldest task", {
      recencyMs: NOW + 1_000,
      lastCompletedMs: NOW + 1_000,
      unseen: true,
    }),
  ];
}

function switcherBots() {
  return [
    switcherBot("release_bot", "Release helper", {
      lastCompletedMs: NOW,
      unseen: true,
      workspaceId: "website",
      place: "Website improvements and release planning",
    }),
    switcherBot("office_bot", "Office helper", { lastCompletedMs: NOW - 60_000 }),
    switcherBot("review_bot", "Review helper", {
      lastCompletedMs: NOW - 120_000,
      state: canonicalTaskState("active"),
    }),
  ];
}

function switcherBot(botId, title, { workspaceId = "office", place = "Office", ...options }) {
  return {
    ...switcherTask(`task_of_${botId}`, title, { recencyMs: options.lastCompletedMs, ...options }),
    botId,
    workspaceId,
    place,
  };
}

function manySwitcherTasks(count) {
  return Array.from({ length: count }, (_, index) =>
    switcherTask(`switcher_${`${index}`.padStart(2, "0")}`, `Task ${index}`, {
      recencyMs: NOW - index,
      lastCompletedMs: NOW - index,
    }));
}

function switcherHud(page) {
  return page.locator(
    "caffold-conversation-switcher-dialog > dialog > " +
      "caffold-keyboard-navigation-presentation caffold-scroll-mode-hud .scroll-mode-status",
  );
}

function switcherScrollSelector(page) {
  return page.locator(
    "caffold-conversation-switcher-dialog > dialog > " +
      "caffold-keyboard-navigation-presentation " +
      "caffold-scroll-surface-selector > dialog:modal",
  );
}

function switcherTask(taskId, title, {
  recencyMs,
  lastCompletedMs,
  state = canonicalTaskState("idle", { latestTurnStatus: "completed" }),
  cwdPath = "frontend/tests/e2e/fixtures/home",
  unseen = false,
} = {}) {
  return {
    id: taskId,
    taskId,
    ...state,
    title,
    preview: `${title} preview`,
    cwd: cwdPath,
    cwdPath,
    relativeCwd: "",
    worktree: null,
    createdMs: NOW,
    updatedMs: recencyMs,
    recencyMs,
    lastCompletedMs,
    lastEventSummary: `${title} summary`,
    unseen,
  };
}

function deferredTaskList() {
  let resolve;
  const promise = new Promise((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

async function installSwitcherFixture(page, tasks, {
  bots = switcherBots(),
  onTaskListRequest = () => {},
  holdTaskList = null,
} = {}) {
  await installEventSourceMock(page, {
    sourceKey: "__taskListEventSource",
    autoOpen: true,
  });
  await mockAgentModels(page);
  await page.route(/\/api\/agent\/permissions(?:\?|$)/, (route) =>
    route.fulfill({ json: TASK_PERMISSION_FIXTURE }),
  );
  await page.route(/\/api\/current-plan(?:\?|$)/, (route) => {
    const path = new URL(route.request().url()).searchParams.get("path") ?? "";
    return route.fulfill({
      json: { status: "absent", watchPath: path, plan: null, problems: [] },
    });
  });
  await page.route(/\/api\/tasks(?:\?|$)/, async (route) => {
    onTaskListRequest();
    if (holdTaskList) {
      await holdTaskList;
    }
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection(tasks)),
    });
  });
  await page.route(/\/api\/workspaces(?:\?|$)/, (route) => {
    const workspaces = new Map();
    for (const { botId, workspaceId, place, ...task } of bots) {
      const workspace = workspaces.get(workspaceId) ?? { workspaceId, name: place, bots: [] };
      workspace.bots.push({ ...activeListTask(task), botId, workspaceId });
      workspaces.set(workspaceId, workspace);
    }
    return route.fulfill({ json: [...workspaces.values()] });
  });
  // Opening an unseen Task marks it seen, as the server does for a Task it has.
  await page.route(/\/api\/tasks\/([^/?]+)\/seen(?:\?|$)/, (route) => {
    const taskId = new URL(route.request().url()).pathname.split("/").at(-2);
    const task = [...tasks, ...bots].find((candidate) => candidate.taskId === taskId);
    return route.fulfill({ json: { ...task, unseen: false } });
  });
  await page.route(
    /\/api\/tasks\/(?!archived(?:[/?]|$))([^/?]+)(?:\?|$)/,
    (route) => {
      const taskId = new URL(route.request().url()).pathname.split("/").at(-1);
      const task = [...tasks, ...bots].find((candidate) => candidate.taskId === taskId);
      return route.fulfill({
        status: task ? 200 : 404,
        contentType: "application/json",
        body: JSON.stringify(
          task ? switcherTaskDetail(task) : { error: "Task not found" },
        ),
      });
    },
  );
}

function switcherTaskDetail(task) {
  return {
    taskId: task.taskId,
    syncState: "ready",
    revision: 1,
    eventRevision: 1,
    task,
    events: [],
    fileLinks: [],
    eventsPage: { nextCursor: null },
    pendingApprovals: [],
    eventsRange: { from: null, to: null },
    historyLoading: false,
    permissionMode: "approveForMe",
  };
}
