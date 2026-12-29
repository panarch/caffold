import { expect, test } from "@playwright/test";
import {
  activateActionHint,
  enterActionHints,
  workspaceTargets,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { clippedName } from "../support/clipped-name.js";
import { setPageDisplayLocale } from "../support/display-locale.js";
import { waitForInitialRoute } from "../support/initial-route.js";
import { TASK_PERMISSION_FIXTURE } from "../support/task-api-fixture.js";
import {
  activeListTask,
  activeLiveUpdateChannels,
  activeTaskProjection,
  archivedListTask,
  canonicalTaskState,
  captureReviewScreenshot,
  emitTaskDetailBootstrap,
  installEventSourceMock,
  mockAgentModels,
  scrollTop,
  stabilizeDynamicText,
  taskPresentation,
} from "../support/task-fixtures.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

function expectedTaskRowHeight(projectName, rootFontSize) {
  return projectName === "desktop" ? rootFontSize * 2 : 36;
}

function deferred() {
  let resolve;
  const promise = new Promise((nextResolve) => {
    resolve = nextResolve;
  });
  return { promise, resolve };
}

function initialNavigatorTask(taskId, title, state = null) {
  const now = Date.now();
  return {
    id: taskId,
    taskId,
    ...(state ?? canonicalTaskState("idle", { latestTurnStatus: "completed" })),
    title,
    preview: `${title} preview`,
    cwd: "frontend/tests/e2e/fixtures/home",
    cwdPath: "frontend/tests/e2e/fixtures/home",
    relativeCwd: "",
    worktree: null,
    createdMs: now,
    updatedMs: now,
    recencyMs: now,
    lastEventSummary: `${title} summary`,
  };
}

async function installInitialTaskListGates(page) {
  const activeStarted = deferred();
  const archivedStarted = deferred();
  const activeRelease = deferred();
  const archivedRelease = deferred();

  await page.route(/\/api\/tasks(?:\?|$)/, async (route) => {
    activeStarted.resolve();
    await route.fulfill(await activeRelease.promise);
  });
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, async (route) => {
    archivedStarted.resolve();
    await route.fulfill(await archivedRelease.promise);
  });

  const response = (body, status = 200) => ({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
  return {
    started: Promise.all([activeStarted.promise, archivedStarted.promise]),
    settleActive: (body, status) =>
      activeRelease.resolve(
        response(body?.tasks ? activeTaskProjection(body.tasks) : body, status),
      ),
    settleArchived: (body, status) =>
      archivedRelease.resolve(response(body, status)),
  };
}

test("selects a second Task from the visible list with one Back to Tasks", { tag: ["@desktop", "@foldable"] }, async ({ page }) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const first = initialNavigatorTask("thread_back_first", "First Task");
  const second = initialNavigatorTask("thread_back_second", "Second Task");
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([first, second]) }),
  );
  await page.route(/\/api\/tasks\/thread_back_(?:first|second)(?:\?|$)/, (route) => {
    const task = new URL(route.request().url()).pathname.endsWith(first.taskId) ? first : second;
    return route.fulfill({ json: {
      task, events: [], eventsPage: { nextCursor: null }, pendingApprovals: [],
    } });
  });

  await page.goto("/");
  await page.locator(`.task-row[data-task-id="${first.taskId}"]`).click();
  await expect(page).toHaveURL(`/tasks/${first.taskId}`);
  const row = page.locator(`.task-row[data-task-id="${second.taskId}"]`);
  await row.click();
  await expect(page).toHaveURL(`/tasks/${second.taskId}`);

  await page.goBack();
  await expect(page).toHaveURL("/");
  await expect(row).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(`/tasks/${second.taskId}`);
});

test("mounts initial loading once and preserves settled Task DOM across refresh", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const initialTasks = deferred();
  const tasks = [
    initialNavigatorTask("thread_initial_dom_a", "Initial DOM Alpha"),
    initialNavigatorTask("thread_initial_dom_b", "Initial DOM Bravo"),
  ];
  let requestCount = 0;
  await page.addInitScript(() => {
    window.__taskLoadingMounts = 0;
    const countedLoadingMessages = new WeakSet();
    const countLoadingMessage = (message) => {
      if (countedLoadingMessages.has(message)) {
        return;
      }
      countedLoadingMessages.add(message);
      window.__taskLoadingMounts += 1;
    };

    const countLoadingMessages = (node) => {
      if (!(node instanceof Element)) {
        return;
      }
      if (node.matches(".task-section-message.task-section-loading")) {
        countLoadingMessage(node);
      }
      for (const message of node.querySelectorAll(
        ".task-section-message.task-section-loading",
      )) {
        countLoadingMessage(message);
      }
    };

    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          countLoadingMessages(node);
        }
      }
    });
    observer.observe(document, { childList: true, subtree: true });
    // Components draw into shadow roots, which a document observer does not see.
    const attachShadow = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function (init) {
      const root = attachShadow.call(this, init);
      observer.observe(root, { childList: true, subtree: true });
      return root;
    };
  });
  await page.route(/\/api\/tasks(?:\?|$)/, async (route) => {
    requestCount += 1;
    if (requestCount === 1) {
      await initialTasks.promise;
    }
    await route.fulfill({ json: activeTaskProjection(tasks) });
  });

  await page.goto("/tasks");
  await expect(page.locator(".task-section-loading")).toHaveText("Loading...");
  await expect.poll(() => page.evaluate(() => window.__taskLoadingMounts)).toBe(1);
  initialTasks.resolve();

  const list = page.locator("caffold-active-task-list");
  await expect(
    list.locator('.task-row[data-task-id="thread_initial_dom_a"]'),
  ).toBeVisible();
  await list.evaluate((element) => {
    const group = element.shadowRoot.querySelector(
      '.task-repository-group[data-task-repository-key="fixture-section-1"]',
    );
    const section = group.querySelector(":scope > caffold-active-task-section");
    element.__settledDom = {
      group,
      section,
      header: section.shadowRoot.querySelector(".task-repository-header"),
      label: section.shadowRoot.querySelector(
        ".task-repository-header > .task-repository-select .task-repository-label",
      ),
      newTask: section.shadowRoot.querySelector(
        ".task-repository-header > .task-repository-end > .section-open",
      ),
      rows: [...section.shadowRoot.querySelectorAll(".task-list > li")],
      components: [
        ...section.shadowRoot.querySelectorAll(".task-list > li > caffold-active-task-row"),
      ],
    };
  });

  await list.evaluate((element) => element.loadTasks({ force: true }));
  await expect.poll(() => requestCount).toBe(2);
  await expect(list.evaluate((element) => {
    const group = element.shadowRoot.querySelector(
      '.task-repository-group[data-task-repository-key="fixture-section-1"]',
    );
    const settled = element.__settledDom;
    const section = group.querySelector(":scope > caffold-active-task-section");
    const rows = [...section.shadowRoot.querySelectorAll(".task-list > li")];
    const components = [
      ...section.shadowRoot.querySelectorAll(".task-list > li > caffold-active-task-row"),
    ];
    return {
      group: group === settled.group,
      section: section === settled.section,
      header: section.shadowRoot.querySelector(".task-repository-header") ===
        settled.header,
      label: section.shadowRoot.querySelector(
        ".task-repository-header > .task-repository-select .task-repository-label",
      ) === settled.label,
      newTask: Boolean(settled.newTask) && section.shadowRoot.querySelector(
        ".task-repository-header > .task-repository-end > .section-open",
      ) === settled.newTask,
      rows: rows.every((row, index) => row === settled.rows[index]),
      components: components.every(
        (component, index) => component === settled.components[index],
      ),
    };
  })).resolves.toEqual({
    group: true,
    section: true,
    header: true,
    label: true,
    newTask: true,
    rows: true,
    components: true,
  });
});

test("retains an initial Archived result without revealing it before active Tasks settle", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const activeTask = initialNavigatorTask("thread_initial_active", "Initial active Task");
  const archivedTask = initialNavigatorTask(
    "thread_initial_archived",
    "Initial archived Task",
  );
  const gates = await installInitialTaskListGates(page);

  await page.goto("/tasks");
  await gates.started;
  const navigator = page.locator("caffold-task-navigator");
  const archivedList = navigator.locator("caffold-archived-task-list");
  await expect(navigator.locator(".task-list-section")).toHaveCount(1);
  await expect(navigator.getByText("Loading...", { exact: true })).toHaveCount(1);
  await expect(
    navigator.getByRole("button", { name: "Task list actions" }),
  ).toBeVisible();

  gates.settleArchived({ tasks: [archivedListTask(archivedTask)], nextCursor: null });
  await expect.poll(() =>
    archivedList.evaluate((element) => element.initialRequestSettled),
  ).toBe(true);
  await expect(
    navigator.locator('.task-list-section[data-task-section="archived"]'),
  ).toHaveCount(0);
  await expect(navigator.getByText("Archived", { exact: true })).toHaveCount(0);
  await expect(navigator.getByText("Loading...", { exact: true })).toHaveCount(1);

  gates.settleActive({ tasks: [activeTask], nextCursor: null });
  await expect(navigator).toContainText("Initial active Task");
  await expect(navigator).toContainText("Initial archived Task");
  await expect(navigator.locator(".task-list-section")).toHaveCount(2);
  await expect(navigator.getByText("Loading...", { exact: true })).toHaveCount(0);
});

test("shows active Tasks first and appends a settled Archived section without replacing active DOM", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const activeTask = initialNavigatorTask(
    "thread_active_first",
    "Active result first",
    canonicalTaskState("active", {
      turnId: "turn_active_first",
      startedAtMs: Date.now(),
      latestTurnStatus: "inProgress",
    }),
  );
  const archivedTask = initialNavigatorTask(
    "thread_archived_after_active",
    "Archived after active",
  );
  const gates = await installInitialTaskListGates(page);

  await page.goto("/tasks");
  await gates.started;
  const navigator = page.locator("caffold-task-navigator");
  gates.settleActive({ tasks: [activeTask], nextCursor: null });
  const activeRow = navigator.locator(
    '.task-row[data-task-id="thread_active_first"]',
  );
  await expect(activeRow).toBeVisible();
  await expect(activeRow.locator(".task-status-spinner")).toBeVisible();
  await expect(
    navigator.locator('.task-list-section[data-task-section="archived"]'),
  ).toHaveCount(0);
  await activeRow.evaluate((row) => {
    window.__initialActiveRow = row;
    window.__initialActiveSpinner = row.querySelector(".task-status-spinner");
  });

  gates.settleArchived({ tasks: [archivedListTask(archivedTask)], nextCursor: null });
  const archivedSection = navigator.locator(
    '.task-list-section[data-task-section="archived"]',
  );
  await expect(archivedSection).toBeVisible();
  await expect(archivedSection.locator(".task-archived-row")).toHaveCount(1);
  await expect(archivedSection).toContainText("Archived after active");
  expect(await activeRow.evaluate((row) =>
    row === window.__initialActiveRow &&
    row.querySelector(".task-status-spinner") === window.__initialActiveSpinner,
  )).toBe(true);
});

test("subscribes to Task list updates once active Tasks settle, before Archived", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const activeTask = initialNavigatorTask(
    "thread_stream_before_archived",
    "Streams before Archived",
  );
  const gates = await installInitialTaskListGates(page);

  await page.goto("/tasks");
  await gates.started;
  expect(await activeLiveUpdateChannels(page)).not.toContain("task-list");

  gates.settleActive({ tasks: [activeTask], nextCursor: null });
  await expect.poll(() => activeLiveUpdateChannels(page)).toContain("task-list");
  const archivedSection = page.locator(
    'caffold-task-navigator .task-list-section[data-task-section="archived"]',
  );
  await expect(archivedSection).toHaveCount(0);

  const archivedTask = initialNavigatorTask(
    "thread_archived_after_stream",
    "Archived after the stream opens",
  );
  gates.settleArchived({ tasks: [archivedListTask(archivedTask)], nextCursor: null });
  await expect(archivedSection).toBeVisible();
});

test("reveals a confirmed empty active state only after both initial requests settle, without an Archived section", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const gates = await installInitialTaskListGates(page);

  await page.goto("/tasks");
  await gates.started;
  const navigator = page.locator("caffold-task-navigator");
  gates.settleArchived({ tasks: [], nextCursor: null });
  await expect.poll(() =>
    navigator.locator("caffold-archived-task-list").evaluate(
      (element) => element.initialRequestSettled,
    ),
  ).toBe(true);
  await expect(navigator.getByText("Archived", { exact: true })).toHaveCount(0);

  gates.settleActive({ tasks: [], nextCursor: null });
  await expect(navigator).toContainText("No active Tasks");
  await expect(navigator.locator("caffold-archived-task-list")).toBeHidden();
  await expect(
    navigator.locator('.task-list-section[data-task-section="archived"]'),
  ).toHaveCount(0);
  await expect(navigator.getByText("Archived", { exact: true })).toHaveCount(0);
});

// Answers the Active and Archived lists with the given Tasks.
async function installTaskLists(page, { active = [], archived = [] }) {
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection(active) }),
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({
      json: { tasks: archived.map(archivedListTask), nextCursor: null },
    }),
  );
}

test("offers New Task and both reorder modes from the Task list actions menu", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  await installTaskLists(page, {
    active: [initialNavigatorTask("thread_menu_alpha", "Menu Alpha")],
  });

  await page.goto("/tasks");
  const navigator = page.locator("caffold-task-navigator");
  await expect(navigator.locator(".task-row")).toHaveCount(1);
  await navigator.getByRole("button", { name: "Task list actions" }).click();
  const popover = navigator.locator(".task-list-actions-popover");
  await expect(popover).toBeVisible();

  // New Task, a divider, then the two reorder modes, each drawn the same way:
  // an icon in one column and its name in the next.
  const items = await popover.evaluate((element) =>
    [...element.children]
      .filter((child) => child.localName === "button" || child.localName === "hr")
      .map((child) => {
        if (child.localName === "hr") {
          return { divider: true };
        }
        const icon = child.querySelector("svg").getBoundingClientRect();
        const label = child.querySelector(":scope > span:not(.sr-only)")
          .getBoundingClientRect();
        return {
          name: child.textContent.trim(),
          firstPath: child.querySelector("svg > :first-child").getAttribute("d"),
          iconLeft: Math.round(icon.left),
          iconWidth: Math.round(icon.width),
          labelLeft: Math.round(label.left),
          height: Math.round(child.getBoundingClientRect().height),
        };
      })
  );
  expect(items.map((item) => item.divider ? "—" : item.name)).toEqual([
    "New Task",
    "—",
    "Reorder Tasks",
    "Reorder Sections",
  ]);
  const buttons = items.filter((item) => !item.divider);
  expect(buttons.map((item) => item.firstPath)).toEqual([
    "M12 5v14",
    "M13 5h8",
    expect.stringMatching(/^M20 20a2 2 0 0 0 2-2V8/),
  ]);
  for (const key of ["iconLeft", "iconWidth", "labelLeft", "height"]) {
    expect(new Set(buttons.map((item) => item[key])).size, key).toBe(1);
  }

  await popover.getByRole("button", { name: "New Task" }).click();
  await expect(page).toHaveURL("/tasks/new");
  await expect(popover).toBeHidden();
});

test("starts Arabic Task action menu rows beside the right edge", { tag: "@server-steady" }, async ({ page }, testInfo) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  await installTaskLists(page, {
    active: [initialNavigatorTask("thread_menu_alpha", "Menu Alpha")],
  });
  await page.route("**/api/server/settings", (route) => route.fulfill({
    json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ar" },
  }));

  await page.goto("/tasks");
  await waitForInitialRoute(page);
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await page.locator(".task-list-actions").click();
  const menu = page.locator(".task-list-actions-popover:popover-open");
  const reorder = menu.getByRole("button", { name: "إعادة ترتيب المهام", exact: true });
  await expect(reorder).toBeVisible();

  const button = await reorder.boundingBox();
  const icon = await reorder.locator("svg").boundingBox();
  const label = await reorder.locator(":scope > span:not(.sr-only)").boundingBox();
  const endPadding = await reorder.evaluate((element) => Number.parseFloat(getComputedStyle(element).paddingLeft));
  expect(label.x + label.width).toBeLessThan(icon.x);
  expect(button.x + button.width - icon.x - icon.width).toBeLessThan(endPadding);
  await captureReviewScreenshot(page, testInfo, "rtl-task-action-menu");
});

test("guides an empty Active list to New Task above the Archived list", { tag: ["@desktop", "@phone"] }, async ({
  page,
}, testInfo) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  await installTaskLists(page, {
    archived: [initialNavigatorTask("thread_guide_archived", "Archived before")],
  });

  await page.goto("/tasks");
  const navigator = page.locator("caffold-task-navigator");
  const guide = navigator.locator(".task-list-empty-guide");
  await expect(guide).toBeVisible();
  await expect(guide.locator(".task-list-empty-guide-title")).toHaveText(
    "No active Tasks",
  );
  const archived = navigator.locator("caffold-archived-task-list");
  await expect(archived).toContainText("Archived before");
  await captureReviewScreenshot(page, testInfo, "tasks-empty-guide-archived");

  // The guide stands across the list's middle near its top, and the Archived
  // list follows it.
  const layout = await guide.evaluate((element) => {
    const root = element.getRootNode();
    const list = root.host.getBoundingClientRect();
    const title = element.querySelector(".task-list-empty-guide-title")
      .getBoundingClientRect();
    const button = element.querySelector("button").getBoundingClientRect();
    const archivedList = root.host.getRootNode()
      .querySelector("caffold-archived-task-list").getBoundingClientRect();
    const rootStyle = getComputedStyle(document.documentElement);
    const rem = Number.parseFloat(rootStyle.fontSize);
    const center = (box) => box.left + box.width / 2;
    return {
      titleCenterDelta: Math.abs(center(title) - center(list)),
      buttonCenterDelta: Math.abs(center(button) - center(list)),
      buttonBelowTitle: button.top >= title.bottom,
      topOffset: title.top - list.top,
      expectedTopOffset: (window.innerWidth <= 520
        ? Number.parseFloat(rootStyle.getPropertyValue("--interface-space-7"))
        : 1.75) * rem,
      archivedBelow: archivedList.top >= button.bottom,
    };
  });
  expect(layout.titleCenterDelta).toBeLessThanOrEqual(1);
  expect(layout.buttonCenterDelta).toBeLessThanOrEqual(1);
  expect(layout.buttonBelowTitle).toBe(true);
  expect(Math.abs(layout.topOffset - layout.expectedTopOffset)).toBeLessThanOrEqual(1);
  expect(layout.archivedBelow).toBe(true);

  await guide.getByRole("button", { name: "New Task" }).click();
  await expect(page).toHaveURL("/tasks/new");
});

test("finishes reordering before the empty-list guide opens New Task", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  await installTaskLists(page, {
    archived: [initialNavigatorTask("thread_guide_reorder", "Archived before")],
  });

  await page.goto("/tasks");
  const navigator = page.locator("caffold-task-navigator");
  const menu = navigator.getByRole("button", { name: "Task list actions" });
  const guide = navigator.locator(".task-list-empty-guide");
  await expect(guide).toBeVisible();
  await menu.click();
  await navigator.getByRole("button", { name: "Reorder Tasks", exact: true }).click();
  await expect(navigator).toHaveAttribute("data-reorder-mode", "tasks");

  await guide.getByRole("button", { name: "New Task" }).click();
  await expect(navigator).toHaveAttribute("data-reorder-mode", "none");
  await expect(page).toHaveURL("/tasks/new");
});

test("holds an initial Archived failure until active Tasks settle", { tag: "@server-changes" }, async ({ page }) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const activeTask = initialNavigatorTask(
    "thread_active_after_archive_failure",
    "Active after Archived failure",
  );
  const gates = await installInitialTaskListGates(page);

  await page.goto("/tasks");
  await gates.started;
  const navigator = page.locator("caffold-task-navigator");
  gates.settleArchived({ error: "Archived list unavailable" }, 503);
  await expect.poll(() =>
    navigator.locator("caffold-archived-task-list").evaluate(
      (element) => element.initialRequestSettled,
    ),
  ).toBe(true);
  await expect(navigator.getByRole("alert")).toHaveCount(0);
  await expect(navigator.getByText("Archived", { exact: true })).toHaveCount(0);

  gates.settleActive({ tasks: [activeTask], nextCursor: null });
  await expect(navigator).toContainText("Active after Archived failure");
  const archivedSection = navigator.locator(
    '.task-list-section[data-task-section="archived"]',
  );
  await expect(archivedSection.getByRole("alert")).toContainText(
    "Archived list unavailable",
  );
  await expect(
    archivedSection.getByRole("button", { name: "Retry" }),
  ).toBeVisible();
  await expect.poll(() => workspaceTargets(page, "task-list:archived:"))
    .toContainEqual(["retry", "Retry"]);
});

test("shows an initial active failure immediately and reveals Archived after it settles", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const archivedTask = initialNavigatorTask(
    "thread_archived_after_active_failure",
    "Archived after active failure",
  );
  const gates = await installInitialTaskListGates(page);

  await page.goto("/tasks");
  await gates.started;
  const navigator = page.locator("caffold-task-navigator");
  gates.settleActive({ error: "Active list unavailable" }, 503);
  const activeSection = navigator.locator(
    '.task-list-section[data-task-section="managed"]',
  );
  await expect(activeSection.getByRole("alert")).toContainText(
    "Active list unavailable",
  );
  await expect(
    activeSection.getByRole("button", { name: "Retry" }),
  ).toBeVisible();
  await expect(navigator.getByText("Archived", { exact: true })).toHaveCount(0);

  gates.settleArchived({ tasks: [archivedListTask(archivedTask)], nextCursor: null });
  const archivedSection = navigator.locator(
    '.task-list-section[data-task-section="archived"]',
  );
  await expect(archivedSection).toContainText("Archived after active failure");
  await expect(activeSection.getByRole("alert")).toContainText(
    "Active list unavailable",
  );
});

test("keeps settled list sections visible during later parallel refreshes", { tag: "@server-changes" }, async ({ page }) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const activeTask = initialNavigatorTask(
    "thread_refresh_active",
    "Retained active refresh row",
  );
  const archivedTask = initialNavigatorTask(
    "thread_refresh_archived",
    "Retained Archived refresh row",
  );
  const activeRefreshStarted = deferred();
  const archivedRefreshStarted = deferred();
  const activeRefreshRelease = deferred();
  const archivedRefreshRelease = deferred();
  let activeReads = 0;
  let archivedReads = 0;
  await page.route(/\/api\/tasks(?:\?|$)/, async (route) => {
    activeReads += 1;
    if (activeReads === 1) {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(activeTaskProjection([activeTask])),
      });
    }
    activeRefreshStarted.resolve();
    await activeRefreshRelease.promise;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection([activeTask])),
    });
  });
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, async (route) => {
    archivedReads += 1;
    if (archivedReads === 1) {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ tasks: [archivedListTask(archivedTask)], nextCursor: null }),
      });
    }
    archivedRefreshStarted.resolve();
    await archivedRefreshRelease.promise;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ tasks: [archivedListTask(archivedTask)], nextCursor: null }),
    });
  });

  await page.goto("/tasks");
  const navigator = page.locator("caffold-task-navigator");
  await expect(navigator).toContainText("Retained active refresh row");
  await expect(navigator).toContainText("Retained Archived refresh row");
  await navigator.evaluate((element) => {
    void element.activate({ force: true });
  });
  await Promise.all([
    activeRefreshStarted.promise,
    archivedRefreshStarted.promise,
  ]);

  await expect(navigator.locator(".task-list-section")).toHaveCount(2);
  await expect(navigator).toContainText("Retained active refresh row");
  await expect(navigator).toContainText("Retained Archived refresh row");
  await expect(navigator.getByText("Loading...", { exact: true })).toHaveCount(0);

  activeRefreshRelease.resolve();
  archivedRefreshRelease.resolve();
  await expect.poll(() => activeReads).toBe(2);
  await expect.poll(() => archivedReads).toBe(2);
});

test("renders the backend-exhausted Active projection without cursor paging", { tag: "@server-steady" }, async ({ page }) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);

  const task = (taskId, title, updatedMs, worktree = null) => ({
    id: taskId,
    taskId,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title,
    preview: `${title} preview`,
    cwd: "frontend/tests/e2e/fixtures/home",
    cwdPath: "frontend/tests/e2e/fixtures/home",
    relativeCwd: "frontend/tests/e2e/fixtures/home",
    worktree,
    createdMs: updatedMs,
    updatedMs,
    recencyMs: updatedMs,
    lastEventSummary: `${title} summary`,
  });
  const cursors = [];

  await page.route(/\/api\/tasks(?:\?|$)/, (route) => {
    const cursor = new URL(route.request().url()).searchParams.get("cursor");
    cursors.push(cursor);
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(
        activeTaskProjection([
          task("thread-page-1", "Newest paged task", 20),
          task("thread-page-2", "Older paged task", 10),
        ]),
      ),
    });
  });

  await page.goto("/tasks");
  const tasksPage = page.locator("caffold-task-workspace");
  await expect(tasksPage.locator(".task-row")).toHaveCount(2);
  await expect(tasksPage).toContainText("Newest paged task");
  await expect(tasksPage).toContainText("Older paged task");
  await expect(tasksPage.getByRole("button", { name: "Load more tasks" })).toHaveCount(0);
  expect(cursors).toEqual([null]);
});

test("refreshes persisted identity and order without replacing runtime status", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page, {
    sourceKey: "__taskListRefreshSource",
    autoOpen: true,
  });
  await mockAgentModels(page);
  const first = initialNavigatorTask(
    "thread_order_first",
    "First ordered Task",
    canonicalTaskState("active", {
      turnId: "turn_order_first",
      latestTurnStatus: "inProgress",
    }),
  );
  const second = initialNavigatorTask(
    "thread_order_second",
    "Second ordered Task",
  );
  const refreshedFirst = {
    ...first,
    ...canonicalTaskState("notLoaded"),
    title: "Renamed first Task",
    conversationAvailable: false,
  };
  const refreshedSecond = {
    ...second,
    ...canonicalTaskState("notLoaded"),
    conversationAvailable: false,
  };
  let reads = 0;
  await page.route(/\/api\/tasks(?:\?|$)/, (route) => {
    reads += 1;
    return route.fulfill({
      json: activeTaskProjection(
        reads === 1
          ? [first, second]
          : [refreshedSecond, refreshedFirst],
      ),
    });
  });

  await page.goto("/tasks");
  const rows = page.locator(
    'caffold-task-navigator .task-row[data-task-id]',
  );
  await expect(rows.nth(0)).toHaveAttribute("data-task-id", first.taskId);

  await page.evaluate(() => {
    window.__taskListRefreshSource.emit("task-list-refresh", {});
  });

  await expect.poll(() => reads).toBe(2);
  await expect(rows.nth(0)).toHaveAttribute("data-task-id", second.taskId);
  const firstRow = page.locator(
    `caffold-task-navigator .task-row[data-task-id="${first.taskId}"]`,
  );
  await expect(firstRow.locator(".task-row-title")).toHaveText(
    "Renamed first Task",
  );
  await expect(firstRow).toHaveAttribute("data-task-status", "running");
  await expect(firstRow.locator(".task-status-spinner")).toBeVisible();
  await expect(
    page.locator(
      `caffold-task-navigator .task-row[data-task-id="${second.taskId}"]`,
    ),
  ).toHaveAttribute("data-task-status", "idle");
});

test("keeps a resting Task's background work when the list reads its stored rows again", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page, {
    sourceKey: "__taskListRefreshSource",
    autoOpen: true,
  });
  await mockAgentModels(page);
  const resting = {
    ...initialNavigatorTask("thread_background_refresh", "Resting Task"),
    backgroundWork: true,
  };
  // The stored row knows nothing the agent reported.
  const stored = {
    ...resting,
    ...canonicalTaskState("notLoaded"),
    backgroundWork: false,
    title: "Renamed resting Task",
    conversationAvailable: false,
  };
  let reads = 0;
  await page.route(/\/api\/tasks(?:\?|$)/, (route) => {
    reads += 1;
    return route.fulfill({
      json: activeTaskProjection([reads === 1 ? resting : stored]),
    });
  });

  await page.goto("/tasks");
  const row = page.locator(
    'caffold-task-navigator .task-row[data-task-id="thread_background_refresh"]',
  );
  await expect(row).toHaveAttribute("data-task-status", "background");

  await page.evaluate(() => {
    window.__taskListRefreshSource.emit("task-list-refresh", {});
  });

  await expect(row.locator(".task-row-title")).toHaveText("Renamed resting Task");
  await expect(row).toHaveAttribute("data-task-status", "background");
  await expect(
    row.locator('.task-status-chip[data-status="background"] .task-status-icon'),
  ).toBeVisible();
  await expect(row.locator(".task-row-time")).toHaveCount(0);
});

test("hydrates a cached Task with the task-list stream bootstrap snapshot", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page, {
    sourceKey: "__taskListBootstrapSource",
    autoOpen: true,
  });
  await mockAgentModels(page);
  const cached = initialNavigatorTask(
    "thread_list_bootstrap",
    "Persisted navigator name",
    canonicalTaskState("notLoaded"),
  );
  const cachedSecond = initialNavigatorTask(
    "thread_list_bootstrap_second",
    "Second persisted name",
    canonicalTaskState("notLoaded"),
  );
  cached.conversationAvailable = false;
  cachedSecond.conversationAvailable = false;
  let reads = 0;
  await page.route(/\/api\/tasks(?:\?|$)/, (route) => {
    reads += 1;
    return route.fulfill({
      json: activeTaskProjection([cached, cachedSecond]),
    });
  });

  await page.goto("/tasks");
  const row = page.locator(
    'caffold-task-navigator .task-row[data-task-id="thread_list_bootstrap"]',
  );
  await expect(row).toBeVisible();
  await expect(row).not.toHaveAttribute("data-task-status", "running");
  await expect(row.locator(".task-status-spinner")).toHaveCount(0);

  const running = {
    ...cached,
    ...canonicalTaskState("active", {
      turnId: "turn_list_bootstrap",
      startedAtMs: Date.now(),
      latestTurnStatus: "inProgress",
    }),
    conversationAvailable: true,
  };
  const idleSecond = {
    ...cachedSecond,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    conversationAvailable: true,
  };
  await page.evaluate(({ task, idleSecond }) => {
    window.__taskListBootstrapSource.emit("task-list-snapshot", {
      tasks: [
        task,
        idleSecond,
        { ...task, taskId: "unmanaged-thread" },
      ],
    });
  }, { task: activeListTask(running), idleSecond: activeListTask(idleSecond) });

  await expect(row).toHaveAttribute("data-task-status", "running");
  await expect(row.locator(".task-status-spinner")).toBeVisible();
  await expect(row.locator(".task-row-title")).toHaveText(
    "Persisted navigator name",
  );
  const secondRow = page.locator(
    'caffold-task-navigator .task-row[data-task-id="thread_list_bootstrap_second"]',
  );
  await expect(secondRow).toHaveAttribute("data-task-status", "idle");
  await expect(secondRow.locator(".task-row-title")).toHaveText(
    "Second persisted name",
  );
  await expect(
    page.locator(
      'caffold-task-navigator .task-row[data-task-id="unmanaged-thread"]',
    ),
  ).toHaveCount(0);

  await page.locator("caffold-active-task-list").evaluate((list) => {
    const previous = window.__taskListBootstrapSource;
    list.retryStream();
    window.__previousTaskListBootstrapSource = previous;
  });
  await expect.poll(() =>
    page.evaluate(() =>
      window.__taskListBootstrapSource !==
      window.__previousTaskListBootstrapSource
    ),
  ).toBe(true);
  await page.evaluate((task) => {
    window.__taskListBootstrapSource.emit("task-list-snapshot", {
      tasks: [task],
    });
  }, activeListTask(idleSecond));

  await expect(secondRow).toHaveAttribute("data-task-status", "idle");
  expect(reads).toBe(1);
});

test("a Task restored elsewhere leaves the loaded Archived list", { tag: "@server-changes" }, async ({ page }) => {
  await installEventSourceMock(page, { sourceKey: "__placements", autoOpen: true });
  await mockAgentModels(page);
  const task = initialNavigatorTask("restored", "Restored by a Bot");
  await installTaskLists(page, { archived: [task] });
  await page.goto("/tasks");
  const archived = page.locator('.task-archived-row[data-task-id="restored"]');
  await expect(archived).toBeVisible();
  await expect.poll(() => page.evaluate(() => Boolean(window.__placements))).toBe(true);

  await page.evaluate((task) => {
    window.__placements.emit("task-placed-at-top", {
      task,
      placement: {
        section: { id: "home", name: "Home", repository: false },
        beforeTaskId: null,
        beforeSectionId: null,
      },
    });
  }, activeListTask(task));
  await expect(page.locator('.task-row[data-task-id="restored"]')).toBeVisible();
  await expect(archived).toHaveCount(0);
});

test("an earlier Archived response cannot bring back a restored Task", { tag: "@server-changes" }, async ({ page }) => {
  await installEventSourceMock(page, { sourceKey: "__placements", autoOpen: true });
  await mockAgentModels(page);
  const task = initialNavigatorTask("restored", "Restored by a Bot");
  const retained = initialNavigatorTask("retained", "Still archived");
  const gates = await installInitialTaskListGates(page);
  await page.goto("/tasks");
  await gates.started;
  gates.settleActive({ tasks: [], nextCursor: null });
  await expect.poll(() => page.evaluate(() => Boolean(window.__placements))).toBe(true);

  await page.evaluate((task) => {
    window.__placements.emit("task-placed-at-top", {
      task,
      placement: {
        section: { id: "home", name: "Home", repository: false },
        beforeTaskId: null,
        beforeSectionId: null,
      },
    });
  }, activeListTask(task));
  await expect(page.locator('.task-row[data-task-id="restored"]')).toBeVisible();

  gates.settleArchived({
    tasks: [archivedListTask(task), archivedListTask(retained)],
    nextCursor: null,
  });
  await expect(page.locator('.task-archived-row[data-task-id="retained"]')).toBeVisible();
  await expect(page.locator('.task-archived-row[data-task-id="restored"]')).toHaveCount(0);
});

test("applies canonical top placements without list refetches or duplicate reordering", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page, {
    sourceKey: "__activePlacementSource",
    autoOpen: true,
  });
  await mockAgentModels(page);
  const existing = initialNavigatorTask(
    "thread_placement_existing",
    "Existing placed Task",
  );
  const existingOther = {
    ...initialNavigatorTask(
      "thread_placement_existing_other",
      "Existing Task in another Section",
    ),
    cwd: "frontend/tests/e2e/fixtures/other",
    cwdPath: "frontend/tests/e2e/fixtures/other",
  };
  const first = initialNavigatorTask(
    "thread_placement_first",
    "First placed Task",
    canonicalTaskState("active", {
      turnId: "turn_placement_first",
      latestTurnStatus: "inProgress",
    }),
  );
  const second = initialNavigatorTask(
    "thread_placement_second",
    "Second placed Task",
  );
  const newSectionTask = {
    ...initialNavigatorTask(
      "thread_placement_new_section",
      "Task in newly placed Section",
    ),
    cwd: "frontend/tests/e2e/fixtures/new-section",
    cwdPath: "frontend/tests/e2e/fixtures/new-section",
  };
  let reads = 0;
  await page.route(/\/api\/tasks(?:\?|$)/, (route) => {
    reads += 1;
    return route.fulfill({ json: activeTaskProjection([existing, existingOther]) });
  });

  await page.goto("/tasks");
  const rows = page.locator(
    'caffold-task-navigator .task-row[data-task-id]',
  );
  await expect(rows).toHaveCount(2);
  // Rendered rows only prove the list response arrived. The events below need
  // the live-update subscription, which the fixture publishes on its own
  // round trip through the gateway.
  await expect
    .poll(() => page.evaluate(() => Boolean(window.__activePlacementSource)))
    .toBe(true);

  await page.evaluate((unknown) => {
    window.__activePlacementSource.emit("task-sync", {
      taskId: unknown.taskId,
      revision: 1,
      task: unknown,
    });
  }, activeListTask(initialNavigatorTask("thread_unknown_sync", "Unknown sync Task")));
  await page.waitForTimeout(100);
  expect(reads).toBe(1);

  const firstPlacement = {
    section: {
      id: "fixture-section-1",
      name: "frontend/tests/e2e/fixtures/home",
      repository: false,
    },
    beforeTaskId: existing.taskId,
    beforeSectionId: "fixture-section-2",
  };
  await page.evaluate(({ first, firstPlacement }) => {
    window.__activePlacementSource.emit("task-placed-at-top", {
      task: first,
      placement: firstPlacement,
    });
  }, { first: activeListTask(first), firstPlacement });
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toHaveAttribute("data-task-id", first.taskId);

  await page.evaluate(({ first, second, firstPlacement }) => {
    window.__activePlacementSource.emit("task-sync", {
      taskId: first.taskId,
      revision: 2,
      task: { ...first, title: "First placed Task updated" },
    });
    window.__activePlacementSource.emit("task-placed-at-top", {
      task: second,
      placement: {
        ...firstPlacement,
        beforeTaskId: first.taskId,
      },
    });
    window.__activePlacementSource.emit("task-placed-at-top", {
      task: first,
      placement: firstPlacement,
    });
  }, {
    first: activeListTask(first),
    second: activeListTask(second),
    firstPlacement,
  });

  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toHaveAttribute("data-task-id", second.taskId);
  await expect(rows.nth(1)).toHaveAttribute("data-task-id", first.taskId);
  await expect(rows.nth(1)).toContainText("First placed Task");

  await page.evaluate((task) => {
    window.__activePlacementSource.emit("task-placed-at-top", {
      task,
      placement: {
        section: {
          id: "fixture-section-new",
          name: "frontend/tests/e2e/fixtures/new-section",
          repository: false,
        },
        beforeTaskId: null,
        beforeSectionId: "fixture-section-2",
      },
    });
  }, activeListTask(newSectionTask));
  await expect(rows).toHaveCount(5);
  await expect.poll(() =>
    page.locator(
      "caffold-active-task-list .task-repository-group:not([data-task-recovery])",
    ).evaluateAll((groups) =>
      groups.map((group) => group.dataset.taskRepositoryKey)
    )
  ).toEqual([
    "fixture-section-1",
    "fixture-section-new",
    "fixture-section-2",
  ]);

  const transferred = page.locator(
    `caffold-active-task-list li[data-task-id="${existingOther.taskId}"]`,
  );
  await transferred.evaluate((item) => {
    window.__transferredTaskItem = item;
  });
  await page.evaluate((task) => {
    window.__activePlacementSource.emit("task-placed-at-top", {
      task,
      placement: {
        section: {
          id: "fixture-section-1",
          name: "frontend/tests/e2e/fixtures/home",
          repository: false,
        },
        beforeTaskId: null,
        beforeSectionId: "fixture-section-new",
      },
    });
  }, activeListTask(existingOther));
  await expect(rows).toHaveCount(5);
  // The row sits in its Section's shadow root, the Section in the list's group.
  await expect.poll(() => transferred.evaluate((item) => ({
    itemPreserved: item === window.__transferredTaskItem,
    sectionId: item.getRootNode().host.closest(".task-repository-group")
      ?.dataset.taskRepositoryKey,
  }))).toEqual({
    itemPreserved: true,
    sectionId: "fixture-section-1",
  });
  await page.waitForTimeout(100);
  expect(reads).toBe(1);
});

test("shows relative age from the latest completion instead of thread recency", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const now = Date.now();
  const lastCompletedMs = now - 5 * 60 * 1_000;
  const task = {
    id: "thread-completion-age",
    taskId: "thread-completion-age",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Completion age",
    preview: "Completion age",
    cwd: "frontend/tests/e2e/fixtures/home",
    cwdPath: "frontend/tests/e2e/fixtures/home",
    relativeCwd: "",
    worktree: null,
    createdMs: now - 3 * 60 * 60 * 1_000,
    updatedMs: now - 2 * 60 * 60 * 1_000,
    recencyMs: now - 2 * 60 * 60 * 1_000,
    lastCompletedMs,
    lastEventSummary: "Completed recently",
    unseen: false,
  };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection([task])),
    }),
  );

  await page.goto("/tasks");

  const time = page.locator(
    '.task-row[data-task-id="thread-completion-age"] .task-row-time',
  );
  await expect(time).toHaveText("5m");
  await expect(time).toHaveAttribute("datetime", new Date(lastCompletedMs).toISOString());
});

test("shows the worktree mark from the first Task list response", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const tasks = [
    {
      ...initialNavigatorTask("thread_worktree_mark", "Runs in its worktree"),
      worktree: true,
    },
    initialNavigatorTask("thread_checkout_mark", "Runs in the checkout"),
  ];
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection(tasks) }),
  );
  const detailReads = [];
  page.on("request", (request) => {
    if (/\/api\/tasks\/thread_/.test(new URL(request.url()).pathname)) {
      detailReads.push(request.url());
    }
  });

  await page.goto("/tasks");
  await expect(page.locator("caffold-active-task-list .task-row")).toHaveCount(2);
  await expect(
    page.locator('[data-task-id="thread_worktree_mark"] .task-row-worktree'),
  ).toBeVisible();
  await expect(
    page.locator('[data-task-id="thread_checkout_mark"] .task-row-worktree'),
  ).toHaveCount(0);
  expect(
    await page.evaluate(() => window.__taskListSource?.readyState ?? 0),
  ).not.toBe(1);
  expect(detailReads).toEqual([]);
});

test("keeps a Section whose Tasks are all pinned and draws pinned rows as Section rows", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const longSection =
    "workspace/a-section-whose-directory-name-runs-far-past-the-room-a-row-has";
  const pinned = {
    ...initialNavigatorTask(
      "thread_pinned_long",
      "A pinned Task whose title runs far past the room its row has",
    ),
    worktree: true,
  };
  const listed = initialNavigatorTask("thread_listed", "Listed");
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        pinned: [{ sectionId: "section-long", task: activeListTask(pinned) }],
        sections: [
          {
            id: "section-long",
            name: longSection,
            repository: false,
            tasks: [],
          },
          {
            id: "section-listed",
            name: "workspace/listed",
            repository: false,
            tasks: [activeListTask(listed)],
          },
        ],
        unsectioned: [],
      },
    }),
  );

  await page.goto("/tasks");
  const list = page.locator("caffold-active-task-list");
  await expect.poll(() =>
    list.locator(".task-repository-group").evaluateAll((groups) =>
      groups.map((group) => group.dataset.taskRepositoryKey)
    ),
  ).toEqual(["pinned", "section-long", "section-listed"]);
  const pinnedHeader = list.locator(
    ".task-repository-group[data-task-pinned] .task-repository-header",
  );
  await expect(pinnedHeader.locator("svg.task-repository-pin-icon")).toHaveCSS(
    "rotate",
    "45deg",
  );
  await expect(
    pinnedHeader.locator(".task-repository-label").evaluate((label) => ({
      text: label.textContent.trim(),
      clipped: label.scrollWidth > label.clientWidth,
    })),
  ).resolves.toEqual({ text: "Pinned", clipped: false });

  const emptySection = list.locator(
    '.task-repository-group[data-task-repository-key="section-long"]',
  );
  await expect(emptySection.locator(".task-list > li")).toHaveCount(0);
  // With no row of its own the Section has nothing to fold, and still opens.
  await expect(emptySection.locator("div.task-repository-select")).toBeVisible();
  await expect(emptySection.locator(".task-repository-chevron")).toHaveCount(0);
  await expect(emptySection.locator(".section-open")).toBeVisible();

  const rowShape = (taskId) =>
    list.locator(`[data-task-id="${taskId}"] .task-row`).evaluate((row) => {
      const title = row.querySelector(".task-row-title");
      const indicators = row.querySelector(".task-row-indicators");
      return {
        columns: getComputedStyle(row).gridTemplateColumns.split(" ").length,
        titleClipped: title.scrollWidth > title.clientWidth,
        titleRight: Math.round(title.getBoundingClientRect().right),
        indicatorsLeft: Math.round(indicators.getBoundingClientRect().left),
        worktree: Boolean(row.querySelector(".task-row-worktree")),
      };
    });
  const pinnedRow = await rowShape("thread_pinned_long");
  const sectionRow = await rowShape("thread_listed");
  expect(pinnedRow).toMatchObject({
    columns: 2,
    titleClipped: true,
    worktree: true,
    indicatorsLeft: sectionRow.indicatorsLeft,
  });
  expect(pinnedRow.titleRight).toBeLessThanOrEqual(pinnedRow.indicatorsLeft);
  expect(sectionRow.columns).toBe(2);

  await setPageDisplayLocale(page, "ko");
  await expect(pinnedHeader.locator(".task-repository-label")).toHaveText("고정됨");
  await expect(pinnedHeader.locator("svg.task-repository-pin-icon")).toBeVisible();
  await expect(emptySection.locator("svg.task-repository-icon")).toBeVisible();
  await expect(emptySection.locator(".task-repository-label")).toHaveText(longSection.split("/").at(-1));
  await expect(pinnedHeader.getByRole("button", { name: /고정됨/ })).toHaveAttribute("title", "고정된 작업");
  await expect(pinnedHeader.locator(".task-repository-label")).toBeVisible();
  await setPageDisplayLocale(page, "en");
  await expect(pinnedHeader.locator(".task-repository-label")).toHaveText("Pinned");
});

test("keeps a Section whose Tasks are all archived until the last one is deleted", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page, {
    sourceKey: "__taskListEventSource",
    autoOpen: true,
  });
  await mockAgentModels(page);
  const task = initialNavigatorTask("thread_last", "Last Task");
  const section = {
    id: "section-project",
    name: "workspace/project",
    repository: false,
    tasks: [activeListTask(task)],
  };
  let sections = [section];
  let archived = [];
  let reads = 0;
  await page.route(/\/api\/tasks(?:\?|$)/, (route) => {
    reads += 1;
    return route.fulfill({ json: { sections, unsectioned: [] } });
  });
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({
      json: { tasks: archived.map(archivedListTask), nextCursor: null },
    }),
  );
  const streamOpen = () =>
    expect
      .poll(() => page.evaluate(() => Boolean(window.__taskListEventSource)))
      .toBe(true);
  const removed = (reason) =>
    page.evaluate(
      ([taskId, why]) => {
        window.__taskListEventSource.emit("task-removed", {
          taskId,
          reason: why,
        });
      },
      [task.taskId, reason],
    );

  await page.goto("/tasks");
  const list = page.locator("caffold-active-task-list");
  const group = list.locator(
    '.task-repository-group[data-task-repository-key="section-project"]',
  );
  const guide = list.locator(".task-list-empty-guide");
  const expectOnlyItsHeader = async () => {
    await expect(group).toBeVisible();
    await expect(group.locator(".task-row")).toHaveCount(0);
    await expect(group.locator("caffold-active-task-section")).toHaveAttribute(
      "data-header-only",
      "",
    );
    await expect(guide).toHaveCount(0);
  };
  await expect(group.locator(".task-row")).toHaveCount(1);
  await streamOpen();

  sections = [{ ...section, tasks: [] }];
  archived = [task];
  await removed("archived");
  await expectOnlyItsHeader();

  await page.reload();
  await streamOpen();
  await expectOnlyItsHeader();
  await group.getByRole("button", { name: /New Task/ }).click();
  await expect(page).toHaveURL(/[?&]section=section-project/);
  await expectOnlyItsHeader();

  sections = [];
  archived = [];
  await removed("deleted");
  await expectOnlyItsHeader();
  const readsBefore = reads;
  await page.evaluate(() => {
    window.__taskListEventSource.emit("task-list-refresh", {});
  });
  await expect.poll(() => reads).toBeGreaterThan(readsBefore);
  await expect(group).toHaveCount(0);
  await expect(guide).toBeVisible();
  // Its open page has nothing left to show.
  await expect(page).not.toHaveURL(/[?&]section=/);
});

const FOLDED_GROUPS_KEY = "caffold:task-list-folded-groups";
const CHEVRON_DOWN_PATH = "m6 9 6 6 6-6";
const CHEVRON_RIGHT_PATH = "m9 18 6-6-6-6";

function foldTasks() {
  return {
    pinned: initialNavigatorTask("thread_fold_pinned", "Pinned work"),
    alphaRunning: initialNavigatorTask(
      "thread_fold_alpha_running",
      "Alpha running",
      canonicalTaskState("active", { latestTurnStatus: "inProgress" }),
    ),
    alphaIdle: {
      ...initialNavigatorTask("thread_fold_alpha_idle", "Alpha idle"),
      worktree: true,
    },
    betaUnseen: {
      ...initialNavigatorTask("thread_fold_beta_unseen", "Beta unseen"),
      unseen: true,
    },
    betaApproval: initialNavigatorTask(
      "thread_fold_beta_approval",
      "Beta approval",
      canonicalTaskState("active", {
        activeFlags: ["waitingOnApproval"],
        latestTurnStatus: "inProgress",
      }),
    ),
    recovery: initialNavigatorTask("thread_fold_recovery", "Needs recovery"),
  };
}

// Two Sections, a pinned Task from the first, and one Task awaiting recovery.
// `folded` seeds this browser's folds once, so a reload reads what the page
// stored since.
async function installFoldFixture(page, {
  folded = null,
  alphaName = "workspace/alpha",
  pinnedUnseen = false,
} = {}) {
  await installEventSourceMock(page, {
    sourceKey: "__taskListEventSource",
    autoOpen: true,
  });
  await mockAgentModels(page);
  if (folded) {
    await page.addInitScript(({ key, groups }) => {
      if (!sessionStorage.getItem("fold-fixture-seeded")) {
        localStorage.setItem(key, JSON.stringify(groups));
        sessionStorage.setItem("fold-fixture-seeded", "true");
      }
    }, { key: FOLDED_GROUPS_KEY, groups: folded });
  }

  const tasks = foldTasks();
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        pinned: [{
          sectionId: "section-alpha",
          task: activeListTask({ ...tasks.pinned, unseen: pinnedUnseen }),
        }],
        sections: [
          {
            id: "section-alpha",
            name: alphaName,
            repository: true,
            tasks: [activeListTask(tasks.alphaRunning), activeListTask(tasks.alphaIdle)],
          },
          {
            id: "section-beta",
            name: "workspace/beta",
            repository: false,
            tasks: [activeListTask(tasks.betaUnseen), activeListTask(tasks.betaApproval)],
          },
        ],
        unsectioned: [{
          ...activeListTask(tasks.recovery),
          recovery: { reason: "threadMissing", actions: ["recheck"] },
        }],
      },
    }),
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: [], nextCursor: null } }),
  );

  // An opened Task shows its empty conversation.
  const byThread = new Map(Object.values(tasks).map((task) => [task.taskId, task]));
  await page.route(/\/api\/agent\/permissions(?:\?|$)/, (route) =>
    route.fulfill({ json: TASK_PERMISSION_FIXTURE }),
  );
  await page.route(/\/api\/tasks\/([^/?]+)\/seen(?:\?|$)/, (route) => {
    const taskId = new URL(route.request().url()).pathname.split("/").at(-2);
    return route.fulfill({ json: { ...byThread.get(taskId), unseen: false } });
  });
  await page.route(/\/api\/tasks\/(?!archived(?:[/?]|$))([^/?]+)(?:\?|$)/, (route) => {
    const taskId = new URL(route.request().url()).pathname.split("/").at(-1);
    const task = byThread.get(taskId);
    return route.fulfill({
      status: task ? 200 : 404,
      json: task
        ? {
            taskId,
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
          }
        : { error: "Task not found" },
    });
  });
  return tasks;
}

function foldGroup(page, key) {
  return page.locator(
    `caffold-active-task-list .task-repository-group[data-task-repository-key="${key}"]`,
  );
}

async function chevronPath(group) {
  return group.locator(".task-repository-chevron path").getAttribute("d");
}

async function storedFolds(page) {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "null"), FOLDED_GROUPS_KEY);
}

test("folds Sections and the Pinned group from their headers, kept in this browser", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installFoldFixture(page);
  await page.goto("/tasks");
  const pinned = foldGroup(page, "pinned");
  const alpha = foldGroup(page, "section-alpha");
  const beta = foldGroup(page, "section-beta");
  const recovery = foldGroup(page, "unsectioned");
  const alphaHeader = alpha.locator(".task-repository-select");
  await expect(alpha.locator(".task-row")).toHaveCount(2);
  const listUrl = page.url();
  await expect(alphaHeader).toHaveAttribute("aria-expanded", "true");
  expect(await chevronPath(alpha)).toBe(CHEVRON_DOWN_PATH);

  await alphaHeader.click();
  await expect(alphaHeader).toHaveAttribute("aria-expanded", "false");
  await expect(alpha.locator(".task-row")).toHaveCount(2);
  await expect(alpha.locator(".task-row").first()).toBeHidden();
  expect(await chevronPath(alpha)).toBe(CHEVRON_RIGHT_PATH);
  await expect(page).toHaveURL(listUrl);
  await expect(beta.locator(".task-row").first()).toBeVisible();

  await pinned.locator(".task-repository-select").click();
  await expect(pinned.locator(".task-repository-select")).toHaveAttribute("aria-expanded", "false");
  await expect(pinned.locator(".task-row")).toBeHidden();
  expect(await storedFolds(page)).toEqual(["section-alpha", "pinned"]);

  // The Tasks awaiting recovery always show.
  await expect(recovery.locator("div.task-repository-select")).toBeVisible();
  await expect(recovery.locator(".task-repository-chevron")).toHaveCount(0);
  await expect(recovery.locator(".task-row")).toBeVisible();

  await page.reload();
  await expect(beta.locator(".task-row").first()).toBeVisible();
  await expect(alphaHeader).toHaveAttribute("aria-expanded", "false");
  await expect(alpha.locator(".task-row").first()).toBeHidden();
  await expect(pinned.locator(".task-row")).toBeHidden();

  await alphaHeader.click();
  await expect(alphaHeader).toHaveAttribute("aria-expanded", "true");
  await expect(alpha.locator(".task-row").first()).toBeVisible();
  expect(await storedFolds(page)).toEqual(["pinned"]);
});

test("a folded header shows what its hidden Tasks are doing and follows them", { tag: "@server-changes" }, async ({
  page,
}) => {
  const tasks = await installFoldFixture(page, {
    folded: ["section-alpha", "section-beta"],
  });
  await page.goto("/tasks");
  const alpha = foldGroup(page, "section-alpha");
  const beta = foldGroup(page, "section-beta");
  const betaStatus = beta.locator(".task-repository-end > caffold-conversation-status-chip");
  const betaUnseen = beta.locator(".task-repository-end > .task-unseen-complete");
  await expect(alpha.locator(".task-repository-select")).toHaveAttribute("aria-expanded", "false");

  // What a hidden Task is doing comes first, as in a row, so another Task's
  // unseen finish does not hide the approval it waits for.
  await expect(betaStatus).toHaveAttribute("data-status", "waiting_for_approval");
  await expect(betaStatus).toContainText("approval");
  await expect(betaStatus.locator(".task-status-icon")).toBeVisible();
  await expect(betaUnseen).toHaveCount(0);
  await expect(
    alpha.locator(".task-repository-end > caffold-conversation-status-chip .task-status-spinner"),
  ).toBeVisible();

  await page.evaluate((update) => {
    window.__taskListEventSource.emit("task-updated", update);
  }, activeListTask({
    ...tasks.alphaRunning,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
  }));
  await expect(alpha.locator(".task-repository-end > caffold-conversation-status-chip")).toHaveCount(0);
  await expect(alpha.locator(".task-repository-end > .task-unseen-complete")).toHaveCount(0);

  // With nothing left to report, the unseen finish shows.
  await page.evaluate((update) => {
    window.__taskListEventSource.emit("task-updated", update);
  }, activeListTask({
    ...tasks.betaApproval,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
  }));
  await expect(betaUnseen).toBeVisible();
  await expect(betaStatus).toHaveCount(0);

  // Unfolded, the rows speak for themselves.
  await beta.locator(".task-repository-select").click();
  await expect(betaUnseen).toHaveCount(0);
  await expect(
    beta.locator('.task-row[data-task-id="thread_fold_beta_unseen"] .task-unseen-complete'),
  ).toBeVisible();
  await expect(beta.locator(".task-repository-end > .section-open")).toBeVisible();
});

test("a row shows what its Task is doing over an unseen finish, which shows again once it rests", { tag: "@server-changes" }, async ({
  page,
}) => {
  const tasks = await installFoldFixture(page);
  await page.goto("/tasks");
  const row = foldGroup(page, "section-beta").locator(
    '.task-row[data-task-id="thread_fold_beta_unseen"]',
  );
  const status = row.locator("caffold-conversation-status-chip");
  const unseen = row.locator(".task-unseen-complete");
  const update = (state) =>
    page.evaluate((task) => {
      window.__taskListEventSource.emit("task-updated", task);
    }, activeListTask({ ...tasks.betaUnseen, ...state }));
  const resting = canonicalTaskState("idle", { latestTurnStatus: "completed" });
  await expect(unseen).toBeVisible();

  // A follow-up starts before anyone opens the finished turn.
  for (const [state, shown] of [
    [canonicalTaskState("active", { latestTurnStatus: "inProgress" }), "running"],
    [
      canonicalTaskState("active", {
        activeFlags: ["waitingOnApproval"],
        latestTurnStatus: "inProgress",
      }),
      "waiting_for_approval",
    ],
    [
      canonicalTaskState("active", {
        activeFlags: ["waitingOnUserInput"],
        latestTurnStatus: "inProgress",
      }),
      "waiting_on_user_input",
    ],
    [canonicalTaskState("systemError", { latestTurnStatus: "failed" }), "failed"],
    [{ ...resting, backgroundWork: true }, "background"],
  ]) {
    await update({ ...state, unseen: true });
    await expect(status).toHaveAttribute("data-status", shown);
    await expect(unseen).toHaveCount(0);
  }

  await update({ ...resting, unseen: true });
  await expect(unseen).toBeVisible();
  await expect(status).toHaveCount(0);

  await update({ ...resting, unseen: false });
  await expect(unseen).toHaveCount(0);
  await expect(row.locator(".task-row-time")).toBeVisible();
});

test("folds and unfolds a Section from the keyboard", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installFoldFixture(page);
  await page.goto("/tasks");
  const header = foldGroup(page, "section-alpha").locator(".task-repository-select");
  await expect(header).toHaveAttribute("aria-expanded", "true");

  await activateActionHint(page, "Collapse alpha");
  await expect(header).toHaveAttribute("aria-expanded", "false");
  const hint = await enterActionHints(page);
  await expect(hint.getByLabel(/ — Expand alpha$/)).toBeVisible();
  await expect(hint.getByLabel(/ — Open task: Alpha /)).toHaveCount(0);
  await expect(hint.getByLabel(/ — Open task: Beta unseen$/)).toBeVisible();
  await expect(hint.getByLabel(/ — New Task in alpha$/)).toBeVisible();
  await page.keyboard.press("Escape");

  await header.focus();
  await page.keyboard.press("Enter");
  await expect(header).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press(" ");
  await expect(header).toHaveAttribute("aria-expanded", "false");
});

test("a folded group unfolds when its Task is selected from outside the list", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installFoldFixture(page, { folded: ["section-alpha", "section-beta"] });
  await page.goto("/tasks/thread_fold_beta_unseen");
  const alpha = foldGroup(page, "section-alpha");
  const beta = foldGroup(page, "section-beta");
  const betaHeader = beta.locator(".task-repository-select");
  const betaRow = beta.locator('.task-row[data-task-id="thread_fold_beta_unseen"]');
  await expect(betaHeader).toHaveAttribute("aria-expanded", "true");
  await expect(betaRow).toBeVisible();
  await expect(betaRow).toHaveAttribute("aria-current", "true");
  await expect(alpha.locator(".task-repository-select")).toHaveAttribute("aria-expanded", "false");
  expect(await storedFolds(page)).toEqual(["section-alpha"]);

  // Folding the open Task's group is the person's choice and stays.
  await betaHeader.click();
  await expect(betaHeader).toHaveAttribute("aria-expanded", "false");
  await expect(betaRow).toBeHidden();

  await foldGroup(page, "pinned").locator(".task-row").click();
  await expect(page).toHaveURL("/tasks/thread_fold_pinned");
  await expect(betaHeader).toHaveAttribute("aria-expanded", "false");

  // Chosen from the conversation switcher, the Task's group opens again.
  await page
    .locator("caffold-task-navigator .task-list-primary-header .switcher-button")
    .click();
  const switcher = page.locator("caffold-conversation-switcher-dialog > dialog");
  await expect(switcher).toBeVisible();
  await switcher.getByRole("button", { name: "Open task: Beta unseen in beta" }).click();
  await expect(page).toHaveURL("/tasks/thread_fold_beta_unseen");
  await expect(betaHeader).toHaveAttribute("aria-expanded", "true");
  await expect(betaRow).toBeVisible();
  await expect(betaRow).toHaveAttribute("aria-current", "true");
});

test("lays the Section header on the columns its rows keep", { tag: ["@desktop", "@phone"] }, async ({
  page,
}, testInfo) => {
  await installFoldFixture(page, {
    folded: ["section-beta", "pinned"],
    alphaName: `workspace/${"a-very-long-section-name-".repeat(6)}`,
    pinnedUnseen: true,
  });
  await page.goto("/tasks");
  const beta = foldGroup(page, "section-beta");
  await expect(beta.locator(".task-repository-end > caffold-conversation-status-chip")).toBeVisible();

  const measure = (key) =>
    foldGroup(page, key).locator("caffold-active-task-section").evaluate((host) => {
      const root = host.shadowRoot;
      const box = (element) => element.getBoundingClientRect();
      const center = (bounds) => bounds.left + bounds.width / 2;
      const header = box(root.querySelector(".task-repository-header"));
      const label = root.querySelector(".task-repository-label");
      const chevron = box(root.querySelector(".task-repository-chevron"));
      const open = root.querySelector(".section-open");
      const openBox = box(open);
      const icon = box(open.querySelector("svg"));
      const mark = root.querySelector(".task-repository-mark");
      // The press reaches over the box's own border, from its padding box.
      const after = getComputedStyle(open, "::after");
      const border = Number.parseFloat(getComputedStyle(open).borderLeftWidth);
      const hit = {
        left: openBox.left + border + Number.parseFloat(after.left) + 1,
        right: openBox.right - border - Number.parseFloat(after.right) - 1,
        top: openBox.top + border + Number.parseFloat(after.top) + 1,
        bottom: openBox.bottom - border - Number.parseFloat(after.bottom) - 1,
      };
      const hitAt = (x, y) => {
        let hitElement = document.elementFromPoint(x, y);
        while (hitElement?.shadowRoot) {
          const inner = hitElement.shadowRoot.elementFromPoint(x, y);
          if (!inner || inner === hitElement) break;
          hitElement = inner;
        }
        return hitElement?.closest("button")?.className ?? "";
      };
      const row = root.querySelector("caffold-active-task-row")?.shadowRoot;
      const time = row ? box(row.querySelector(".task-row-meta")) : null;
      return {
        labelClipped: label.scrollWidth > label.clientWidth,
        chevronGap: chevron.left - box(label).right,
        chevronBeforeOpen: chevron.right < openBox.left,
        openCenter: center(openBox),
        timeCenter: time ? center(time) : null,
        markCenter: mark ? center(box(mark)) : null,
        open: { width: openBox.width, height: openBox.height },
        iconInsets: [
          icon.left - openBox.left,
          openBox.right - icon.right,
          icon.top - openBox.top,
          openBox.bottom - icon.bottom,
        ],
        hitWidth: hit.right - hit.left + 2,
        hitHeight: hit.bottom - hit.top + 2,
        headerHeight: header.height,
        hits: [
          hitAt(hit.left, openBox.top + openBox.height / 2),
          hitAt(hit.right, openBox.top + openBox.height / 2),
          hitAt(center(openBox), header.top + 1),
          hitAt(center(openBox), header.bottom - 1),
          hitAt(hit.left - 3, header.top + header.height / 2),
        ],
      };
    });

  const alpha = await measure("section-alpha");
  const betaHeader = await measure("section-beta");
  const worktreeColumn = await foldGroup(page, "section-alpha")
    .locator(".task-row-worktree")
    .evaluate((icon) => {
      const bounds = icon.getBoundingClientRect();
      return bounds.left + bounds.width / 2;
    });
  const rootFontSize = await page.evaluate(() =>
    Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
  );

  expect(alpha.labelClipped).toBe(true);
  expect(alpha.chevronGap).toBeCloseTo(rootFontSize * 0.25, 0);
  expect(alpha.chevronBeforeOpen).toBe(true);
  for (const header of [alpha, betaHeader]) {
    expect(Math.abs(header.openCenter - alpha.timeCenter)).toBeLessThanOrEqual(1);
    expect(header.open.width).toBeCloseTo(header.open.height, 1);
    for (const inset of header.iconInsets) {
      expect(inset).toBeCloseTo(header.iconInsets[0], 0);
    }
    expect(header.hitHeight).toBeCloseTo(header.headerHeight, 0);
    expect(header.hitWidth).toBeCloseTo(
      testInfo.project.name === "phone" ? 40 : 30,
      0,
    );
    expect(header.hits.slice(0, 4)).toEqual([
      "section-open",
      "section-open",
      "section-open",
      "section-open",
    ]);
    expect(header.hits[4]).toBe("task-repository-select");
  }
  expect(Math.abs(betaHeader.markCenter - worktreeColumn)).toBeLessThanOrEqual(1);
  expect(alpha.markCenter).toBeNull();

  // With no New Task, the Pinned header's mark takes the end, as a row's does.
  const pinnedMark = await foldGroup(page, "pinned")
    .locator("caffold-active-task-section")
    .evaluate((host) => {
      const bounds = host.shadowRoot.querySelector(".task-repository-mark").getBoundingClientRect();
      return bounds.left + bounds.width / 2;
    });
  expect(Math.abs(pinnedMark - alpha.timeCenter)).toBeLessThanOrEqual(1);
});

test("stands a phone's Task list on the edge line, with this host's meerkat where a Task shows Back", { tag: "@phone" }, async ({
  page,
}) => {
  const tasks = await installFoldFixture(page);
  const archived = initialNavigatorTask("thread_fold_archived", "Archived work");
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: [archivedListTask(archived)], nextCursor: null } }),
  );

  const box = (locator) => locator.evaluate((element) => element.getBoundingClientRect().toJSON());

  const textLeft = (locator) =>
    locator.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect().left;
    });

  const width = page.viewportSize().width;

  // A Task's Back draws its icon on the edge line, Switch conversation ends its
  // icon there, and the title starts on the line every screen's title shares.
  await page.goto(`/tasks/${tasks.alphaIdle.taskId}`);
  const back = page.locator(".task-workspace-back");
  await expect(back).toBeVisible();
  const line = (await box(back.locator("svg"))).left;
  const end = width - (await box(page.locator(".task-workspace-switcher svg"))).right;
  const titleLine = await textLeft(page.locator("caffold-task-detail-summary .task-detail-heading h2"));
  expect(end).toBeCloseTo(line, 1);

  await back.click();
  const navigator = page.locator("caffold-task-navigator");
  await expect(navigator.getByText("Archived work", { exact: true })).toBeVisible();
  const header = navigator.locator(".task-list-primary-header");
  const mark = header.locator("caffold-server-mark");
  await expect(mark.locator("img")).toHaveAttribute("src", "/icons/default/caffold.png");
  const headerBox = await box(header);
  const markBox = await box(mark);
  const room = await page.evaluate(() =>
    Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue("--interface-space-3"),
    ) * Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
  );
  // The meerkat stands on the header's bottom edge where Back stands, with
  // room above its head, and the title starts where the Task's did.
  expect(markBox.left).toBeCloseTo(line, 1);
  expect(markBox.bottom).toBeCloseTo(headerBox.bottom, 1);
  expect(markBox.top - headerBox.top).toBeCloseTo(room, 1);
  expect(await textLeft(header.locator(".task-list-title"))).toBeCloseTo(titleLine, 1);
  expect(width - (await box(navigator.locator(".task-list-actions svg"))).right).toBeCloseTo(end, 1);

  // Section icons, row titles, and the Archived list start on the line; New
  // Task's icon and an archived Task's last action end on it, and the time
  // column's marks share New Task's center.
  const onLine = (left) => expect(left).toBeCloseTo(line, 1);
  const onEnd = async (locator) => expect(width - (await box(locator)).right).toBeCloseTo(end, 1);
  const center = (bounds) => bounds.left + bounds.width / 2;
  const alpha = foldGroup(page, "section-alpha");
  onLine((await box(alpha.locator(".task-repository-icon"))).left);
  for (const key of ["section-alpha", "section-beta"]) {
    for (const title of await foldGroup(page, key).locator(".task-row-title").all()) {
      onLine(await textLeft(title));
    }
  }
  onLine(await textLeft(navigator.getByText("Needs recovery", { exact: true })));
  // The pin leans; it turns about the center the upright icons share.
  expect(center(await box(foldGroup(page, "pinned").locator(".task-repository-pin-icon"))))
    .toBeCloseTo(center(await box(alpha.locator(".task-repository-icon"))), 1);
  const open = alpha.locator(".section-open-icon");
  await onEnd(open);
  expect(center(await box(alpha.locator("caffold-conversation-status-chip"))))
    .toBeCloseTo(center(await box(open)), 1);
  const archivedList = navigator.locator("caffold-archived-task-list");
  onLine(await textLeft(archivedList.locator(".task-list-section-header > h2")));
  onLine((await box(archivedList.locator(".task-repository-icon"))).left);
  await onEnd(archivedList.locator(".task-repository-header .task-archived-action-icon"));
  await onEnd(
    archivedList.getByRole("button", { name: "Delete Archived work" }).locator("svg"),
  );
});

test("keeps Task titles inside the Arabic section's start edge", { tag: ["@desktop", "@phone"] }, async ({ page }, testInfo) => {
  const { alphaIdle } = await installFoldFixture(page);
  await page.route("**/api/server/settings", (route) => route.fulfill({
    json: { name: "Caffold", icon: "default", icons: [], displayLocale: "ar" },
  }));

  await page.goto("/tasks");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  const section = foldGroup(page, "section-alpha");
  const title = section.locator(".task-row-title").filter({ hasText: alphaIdle.title });
  await expect(title).toBeVisible();

  const header = await section.locator(".task-repository-header").boundingBox();
  const row = await section.locator(".task-row").filter({ hasText: alphaIdle.title }).boundingBox();
  expect(row.x + row.width).toBeCloseTo(header.x + header.width, 0);
  const titleEnd = await title.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getBoundingClientRect().right;
  });
  expect(titleEnd).toBeLessThan(header.x + header.width);
  if (testInfo.project.name === "phone") {
    const icon = await section.locator(".task-repository-icon").boundingBox();
    expect(titleEnd).toBeCloseTo(icon.x + icon.width, 0);
  }
});

test("keeps a long Task title's beginning in the list and header, whichever way it reads", { tag: "@server-steady" }, async ({ page }) => {
  const { alphaIdle } = await installFoldFixture(page);
  for (const [locale, title] of [
    ["ar", "릴리스 준비와 화면 검토 ".repeat(12).trim()],
    ["en", "مراجعة الإصدار القادم ".repeat(12).trim()],
  ]) {
    alphaIdle.title = title;
    await page.goto(`/tasks/${alphaIdle.taskId}`);
    await setPageDisplayLocale(page, locale);
    const row = page.locator(`.task-row[data-task-id="${alphaIdle.taskId}"] .task-row-title`);
    const heading = page.locator(".task-detail-heading > h2 > bdi");
    for (const name of [row, heading]) {
      await expect(name).toHaveText(title);
      expect(await clippedName(name), locale).toEqual({ cut: true, startsInView: true });
    }
  }
});

test("keeps the meerkat off a wide Task list", { tag: "@desktop" }, async ({
  page,
}) => {
  await installFoldFixture(page);
  await page.goto("/tasks");
  const navigator = page.locator("caffold-task-navigator");
  await expect(navigator.getByText("Alpha idle", { exact: true })).toBeVisible();
  await expect(navigator.locator(".task-list-title")).toBeVisible();
  await expect(navigator.locator("caffold-server-mark")).toHaveCSS("display", "none");
});

test("lines the Archived list up with the active list", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installFoldFixture(page);
  const archived = (taskId, title, repositoryPath, conversationAvailable = true) =>
    archivedListTask({
      ...initialNavigatorTask(taskId, title),
      repositoryPath,
      conversationAvailable,
    });
  const longPath = `projects/${"a-long-archived-section-name-".repeat(5)}`;
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        tasks: [
          archived("thread_archived_first", "Archived first", "projects/alpha"),
          archived("thread_archived_gone", "Archived without its conversation", "projects/alpha", false),
          archived("thread_archived_long", `Archived ${"with a long title ".repeat(8)}`, longPath),
        ],
        nextCursor: null,
      },
    }),
  );

  await page.goto("/tasks");
  const archivedList = page.locator("caffold-archived-task-list");
  await expect(archivedList.locator(".task-archived-row")).toHaveCount(3);
  // elementFromPoint measures the buttons only once the startup screen is gone.
  await expect(page.locator("#app-startup")).toBeHidden();

  const box = (locator) => locator.evaluate((element) => element.getBoundingClientRect().toJSON());

  const textBox = (locator) =>
    locator.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect().toJSON();
    });

  // A button takes presses over its box widened by its ::after.
  const press = (locator) =>
    locator.evaluate((button) => {
      const bounds = button.getBoundingClientRect();
      const style = getComputedStyle(button);
      const after = getComputedStyle(button, "::after");
      return {
        left: bounds.left + Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(after.left),
        right: bounds.right - Number.parseFloat(style.borderRightWidth) - Number.parseFloat(after.right),
        top: bounds.top + Number.parseFloat(style.borderTopWidth) + Number.parseFloat(after.top),
        bottom: bounds.bottom - Number.parseFloat(style.borderBottomWidth) - Number.parseFloat(after.bottom),
      };
    });

  const actionAt = (x, y) =>
    page.evaluate(({ x, y }) => {
      let hit = document.elementFromPoint(x, y);
      while (hit?.shadowRoot) {
        const inner = hit.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === hit) break;
        hit = inner;
      }
      return hit?.closest("button")?.dataset.taskAction ?? "";
    }, { x, y });

  const alpha = foldGroup(page, "section-alpha");
  const beta = foldGroup(page, "section-beta");
  const newTask = alpha.locator(".section-open");
  const newTaskBox = await box(newTask);
  const newTaskPress = await press(newTask);
  const newTaskIcon = await box(newTask.locator("svg"));
  const columnGap = await alpha
    .locator(".task-repository-end")
    .evaluate((end) => Number.parseFloat(getComputedStyle(end).columnGap));

  const groups = archivedList.locator(".task-repository-group");
  const first = archivedList.locator('[data-task-repository-key="repository:projects/alpha"]');
  const long = archivedList.locator(`[data-task-repository-key="repository:${longPath}"]`);

  // Each group's icon, name, and height and each row's title stand where a
  // Section's do, and groups stand as far apart as Sections.
  const icon = await box(first.locator(".task-repository-icon"));
  expect(icon.left).toBeCloseTo((await box(alpha.locator(".task-repository-icon"))).left, 1);
  expect((await textBox(first.locator(".task-repository-label"))).left).toBeCloseTo(
    (await textBox(alpha.locator(".task-repository-label"))).left,
    1,
  );
  expect((await box(first.locator(".task-repository-header"))).height).toBeCloseTo(
    (await box(alpha.locator(".task-repository-header"))).height,
    1,
  );
  const titleLeft = (await textBox(alpha.locator(".task-row-title").first())).left;
  for (const title of await archivedList.locator(".task-row-title").all()) {
    expect((await textBox(title)).left).toBeCloseTo(titleLeft, 1);
  }
  const titleRoom = async (titled) =>
    (await box(titled.locator(".task-row-indicators"))).left -
    (await box(titled.locator(".task-row-title"))).right;
  const row = first.locator('.task-archived-row[data-task-id="thread_archived_first"]');
  expect(await titleRoom(row)).toBeCloseTo(await titleRoom(alpha.locator(".task-row").first()), 1);
  expect((await box(groups.nth(1))).top - (await box(groups.nth(0))).bottom).toBeCloseTo(
    (await box(beta)).top - (await box(alpha)).bottom,
    1,
  );
  expect((await textBox(archivedList.locator(".task-list-section-header > h2"))).left)
    .toBeCloseTo(icon.left, 1);

  // Restore, its unavailable mark, and Delete take New Task's square, and
  // every Delete ends its icon where New Task does.
  const restore = row.locator('[data-task-action="restore-archived-task"]');
  const remove = row.locator('[data-task-action="delete-archived-task"]');
  for (const square of [
    restore,
    remove,
    first.locator(".task-archived-unavailable-status"),
    first.locator('[data-task-action="delete-archived-group"]'),
  ]) {
    const bounds = await box(square);
    expect(bounds.width).toBeCloseTo(newTaskBox.width, 1);
    expect(bounds.height).toBeCloseTo(newTaskBox.width, 1);
  }
  for (const trash of await archivedList.locator('[data-task-action^="delete-archived"] svg').all()) {
    expect((await box(trash)).right).toBeCloseTo(newTaskIcon.right, 1);
  }

  // Restore and Delete take New Task's press and stand just far enough apart
  // that neither press reaches over the other, which on a desktop is still the
  // gap a Section header's columns keep. Restore follows the time column at
  // the same gap.
  const restoreBox = await box(restore);
  const removeBox = await box(remove);
  const actionGap = removeBox.left - restoreBox.right;
  const restorePress = await press(restore);
  const removePress = await press(remove);
  for (const target of [restorePress, removePress]) {
    expect(target.right - target.left).toBeCloseTo(newTaskPress.right - newTaskPress.left, 1);
  }
  const rowBox = await box(row);
  expect(restorePress.top).toBeCloseTo(rowBox.top, 1);
  expect(restorePress.bottom).toBeCloseTo(rowBox.bottom, 1);
  expect(removePress.left).toBeCloseTo(restorePress.right, 1);
  expect(actionGap).toBeGreaterThanOrEqual(columnGap - 0.01);
  if (testInfo.project.name === "desktop") {
    expect(actionGap).toBeLessThan(columnGap + 0.5);
  }
  expect(restoreBox.left - (await box(row.locator(".task-row-indicators"))).right)
    .toBeCloseTo(actionGap, 1);
  const middle = rowBox.top + rowBox.height / 2;
  expect(await actionAt(restorePress.left + 1, middle)).toBe("restore-archived-task");
  expect(await actionAt(restorePress.right - 1, middle)).toBe("restore-archived-task");
  expect(await actionAt(removePress.left + 1, middle)).toBe("delete-archived-task");
  expect(await actionAt(removeBox.left + removeBox.width / 2, rowBox.top + 1))
    .toBe("delete-archived-task");

  // A long name or title keeps one line and gives way at its end.
  for (const text of [
    long.locator(".task-repository-label"),
    long.locator(".task-row-title"),
  ]) {
    expect(await text.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
  }
  expect((await box(long.locator(".task-archived-row"))).height).toBeCloseTo(rowBox.height, 1);
});

test("stands the Archived heading about as far below its rule as the active list ends above it", { tag: ["@desktop", "@foldable"] }, async ({
  page,
}) => {
  await installFoldFixture(page);
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        tasks: [archivedListTask(initialNavigatorTask("thread_rule_archived", "Archived work"))],
        nextCursor: null,
      },
    }),
  );

  await page.goto("/tasks");
  const archivedList = page.locator("caffold-archived-task-list");
  await expect(archivedList.locator(".task-archived-row")).toHaveCount(1);

  const textBox = (locator) =>
    locator.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect().toJSON();
    });
  const rule = await archivedList.evaluate((list) => {
    const top = list.getBoundingClientRect().top;
    return { top, bottom: top + Number.parseFloat(getComputedStyle(list).borderTopWidth) };
  });
  const lastTitle = page.locator("caffold-active-task-list .task-row-title").last();
  const above = rule.top - (await textBox(lastTitle)).bottom;
  const below =
    (await textBox(archivedList.locator(".task-list-section-header > h2"))).top - rule.bottom;
  expect(Math.abs(below - above)).toBeLessThanOrEqual(2);
});

test("lets groups that show only their header sit close together", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  await page.addInitScript(() => {
    localStorage.setItem(
      "caffold:task-list-folded-groups",
      JSON.stringify(["section-folded"]),
    );
  });
  const listed = (id) => activeListTask(initialNavigatorTask(id, id));
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      json: {
        pinned: [{ sectionId: "section-empty", task: listed("thread_pinned") }],
        sections: [
          { id: "section-open", name: "workspace/open", repository: false, tasks: [listed("thread_open")] },
          { id: "section-folded", name: "workspace/folded", repository: false, tasks: [listed("thread_folded")] },
          { id: "section-empty", name: "workspace/empty", repository: false, tasks: [] },
          { id: "section-last", name: "workspace/last", repository: false, tasks: [listed("thread_last")] },
        ],
        unsectioned: [],
      },
    }),
  );

  await page.goto("/tasks");
  const groups = page.locator("caffold-active-task-list .task-repository-group");
  await expect(groups).toHaveCount(5);

  const gaps = await groups.evaluateAll((elements) => {
    const token = (name) => {
      const probe = document.createElement("span");
      probe.style.marginTop = `var(${name})`;
      document.body.append(probe);
      const value = getComputedStyle(probe).marginTop;
      probe.remove();
      return value;
    };
    const tight = token("--interface-space-2");
    const wide = token("--interface-space-8");
    return elements.slice(1).map((group) => {
      const margin = getComputedStyle(group).marginTop;
      return `${group.dataset.taskRepositoryKey}:${margin === tight ? "tight" : margin === wide ? "wide" : margin}`;
    });
  });
  // After rows the groups stay apart; after a header alone they close up.
  expect(gaps).toEqual([
    "section-open:wide",
    "section-folded:wide",
    "section-empty:tight",
    "section-last:tight",
  ]);
});

test("gives New Task a box of its own on hover and focus, and shows the open Section on it", { tag: "@desktop" }, async ({
  page,
}) => {
  await installFoldFixture(page);
  await page.goto("/tasks");
  const group = foldGroup(page, "section-beta");
  const header = group.locator(".task-repository-header");
  const toggle = group.locator(".task-repository-select");
  const newTask = group.locator(".section-open");
  await expect(newTask).toBeVisible();

  const token = (name) =>
    header.evaluate((element, value) => {
      const probe = document.createElement("span");
      probe.style.color = `var(${value})`;
      element.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    }, name);
  const [muted, strong, activeBackground, activeBorder] = await Promise.all([
    token("--surface-muted"),
    token("--border-strong"),
    token("--control-active-bg"),
    token("--control-active-border"),
  ]);

  const look = async () => ({
    header: await header.evaluate((element) => getComputedStyle(element).backgroundColor),
    box: await newTask.evaluate((element) => ({
      background: getComputedStyle(element).backgroundColor,
      border: getComputedStyle(element).borderTopColor,
    })),
  });
  const transparent = "rgba(0, 0, 0, 0)";
  const rest = { header: transparent, box: { background: transparent, border: transparent } };
  const boxed = { header: muted, box: { background: muted, border: strong } };

  await page.mouse.move(1, 1);
  expect(await look()).toEqual(rest);
  await newTask.hover();
  await expect.poll(look).toEqual(boxed);
  await toggle.hover({ position: { x: 40, y: 8 } });
  await expect.poll(look).toEqual({ ...rest, header: muted });
  await page.mouse.move(1, 1);
  await toggle.focus();
  await page.keyboard.press("Tab");
  await expect(newTask).toBeFocused();
  await expect.poll(look).toEqual(boxed);

  // The open Section shows on New Task, pressed; the header is not painted.
  await newTask.click();
  await expect(newTask).toHaveAttribute("aria-current", "page");
  await page.mouse.move(1, 1);
  await page.locator(".task-workspace-surface").evaluate((element) => element.focus());
  await expect.poll(look).toEqual({
    header: transparent,
    box: { background: activeBackground, border: activeBorder },
  });
});

test("keeps Task row indicator columns aligned across worktree and meta states", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installEventSourceMock(page, {
    registryKey: "__indicatorEventSources",
    autoOpen: true,
  });
  await mockAgentModels(page);
  const minute = 60_000;
  const hour = 60 * minute;
  const month = 30 * 24 * hour;
  const now = Date.now();
  const worktree = {
    rootPath: "frontend/tests/e2e/fixtures/home/.caffold-worktrees/indicator-columns",
    repositoryRootPath: "frontend/tests/e2e/fixtures/home",
    branch: "fix/task-navigator-indicator-columns",
    headSha: "1111111111111111111111111111111111111111",
    relativeCwd: "",
    linked: true,
  };
  const task = ({
    taskId,
    title,
    elapsed,
    state = canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    linked = true,
    unseen = false,
  }) => ({
    id: taskId,
    taskId,
    ...state,
    title,
    preview: `${title} preview`,
    cwd: worktree.rootPath,
    cwdPath: worktree.rootPath,
    relativeCwd: "",
    worktree: { ...worktree, linked },
    createdMs: now - elapsed,
    updatedMs: now - elapsed,
    recencyMs: now - elapsed,
    lastCompletedMs: now - elapsed,
    lastEventSummary: `${title} summary`,
    unseen,
  });
  const tasks = [
    task({
      taskId: "thread_indicator_11_months",
      title: "Three-character month age",
      elapsed: 11 * month,
    }),
    task({
      taskId: "thread_indicator_1_hour",
      title: "Short hour age",
      elapsed: hour,
    }),
    task({
      taskId: "thread_indicator_running",
      title: "Running status",
      elapsed: minute,
      state: canonicalTaskState("active", {
        turnId: "turn_indicator_running",
        startedAtMs: now - minute,
        latestTurnStatus: "inProgress",
      }),
    }),
    task({
      taskId: "thread_indicator_unseen",
      title: "Unseen completion",
      elapsed: 2 * hour,
      unseen: true,
    }),
    task({
      taskId: "thread_indicator_approval",
      title: "Approval status",
      elapsed: 3 * hour,
      state: canonicalTaskState("active", {
        activeFlags: ["waitingOnApproval"],
        latestTurnStatus: "inProgress",
      }),
    }),
    task({
      taskId: "thread_indicator_failed",
      title: "Failed status",
      elapsed: 4 * hour,
      state: canonicalTaskState("systemError", { latestTurnStatus: "failed" }),
    }),
    task({
      taskId: "thread_indicator_unlinked",
      title: "Unlinked worktree",
      elapsed: 23 * hour,
      linked: false,
    }),
  ];
  const recoveryTask = {
    ...task({
      taskId: "thread_indicator_recovery",
      title: "Recovery status",
      elapsed: 5 * hour,
    }),
    conversationAvailable: false,
    recovery: { reason: "threadMissing" },
  };

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection(tasks, [recoveryTask])),
    }),
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ tasks: [], nextCursor: null }),
    }),
  );

  await page.goto("/tasks");
  const rows = page.locator("caffold-active-task-list .task-row");
  await expect(rows).toHaveCount(8);
  await expect(
    page.locator(
      '[data-task-id="thread_indicator_11_months"] .task-row-time',
    ),
  ).toHaveText("11M");
  await expect(
    page.locator(
      '[data-task-id="thread_indicator_11_months"] .task-row-time',
    ),
  ).toHaveAttribute("aria-label", "11 months ago");
  await expect(
    page.locator(
      '[data-task-id="thread_indicator_unlinked"] .task-row-worktree',
    ),
  ).toHaveCount(0);

  const layout = await rows.evaluateAll((elements) =>
    elements.map((row) => {
      const indicators = row.querySelector(":scope > .task-row-indicators");
      const worktreeIndicator = indicators.querySelector(
        ":scope > .task-row-worktree",
      );
      const meta = indicators.querySelector(
        ":scope > .task-row-meta, :scope > .task-row-recovery-status",
      );
      const rowBounds = row.getBoundingClientRect();
      const indicatorBounds = indicators.getBoundingClientRect();
      const worktreeBounds = worktreeIndicator?.getBoundingClientRect();
      const metaBounds = meta.getBoundingClientRect();
      // The row draws in its own root, inside its Section's.
      const section = row.getRootNode().host.getRootNode().host;
      const openBounds = section.shadowRoot
        .querySelector(".task-repository-header .section-open")
        ?.getBoundingClientRect();
      return {
        openCenter: openBounds ? openBounds.left + openBounds.width / 2 : null,
        display: getComputedStyle(indicators).display,
        hasHorizontalOverflow: row.scrollWidth > row.clientWidth,
        indicatorWidth: indicatorBounds.width,
        metaCenter: metaBounds.left + metaBounds.width / 2,
        taskId: row.dataset.taskId,
        titleWidth: row.querySelector(".task-row-title").getBoundingClientRect().width,
        worktreeLeft: worktreeBounds?.left ?? null,
        worktreeOutsideRow:
          worktreeBounds != null &&
          (worktreeBounds.left < rowBounds.left || worktreeBounds.right > rowBounds.right),
      };
    }),
  );
  const rootFontSize = await page.evaluate(() =>
    Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
  );
  const baseline = layout.find(
    ({ taskId }) => taskId === "thread_indicator_11_months",
  );
  expect(baseline.worktreeLeft).not.toBeNull();
  expect(baseline.openCenter).not.toBeNull();
  for (const metrics of layout) {
    expect(metrics.display).toBe("grid");
    expect(metrics.indicatorWidth).toBeCloseTo(rootFontSize * 3, 1);
    expect(metrics.metaCenter).toBeCloseTo(baseline.metaCenter, 1);
    if (metrics.openCenter != null) {
      expect(Math.abs(metrics.openCenter - baseline.metaCenter)).toBeLessThanOrEqual(1);
    }
    expect(metrics.hasHorizontalOverflow).toBe(false);
    expect(metrics.worktreeOutsideRow).toBe(false);
    if (metrics.worktreeLeft != null) {
      expect(metrics.worktreeLeft).toBeCloseTo(baseline.worktreeLeft, 1);
    }
  }
  expect(new Set(layout.map(({ titleWidth }) => Math.round(titleWidth))).size).toBe(1);
  await captureReviewScreenshot(page, testInfo, "tasks-indicator-columns");

  const updatedAgeTask = {
    ...tasks[0],
    updatedMs: now - month,
    recencyMs: now - month,
    lastCompletedMs: now - month,
  };
  const updatedTime = page.locator(
    '[data-task-id="thread_indicator_11_months"] .task-row-time',
  );
  await updatedTime.evaluate((element) => {
    window.__indicatorAgeNode = element;
  });
  await page.evaluate((updatedTask) => {
    const source = window.__indicatorEventSources.find(({ url }) =>
      url.includes("/api/tasks/stream"),
    );
    source.emit("task-updated", updatedTask);
  }, activeListTask(updatedAgeTask));
  await expect(updatedTime).toHaveText("1M");
  await expect(updatedTime).toHaveAttribute("aria-label", "1 month ago");

  await setPageDisplayLocale(page, "ko");
  await expect(updatedTime).toHaveText("1M");
  await expect(updatedTime).toHaveAttribute("aria-label", "1개월 전");
  expect(
    await updatedTime.evaluate((element) => window.__indicatorAgeNode === element),
  ).toBe(true);
});

test("keeps Archived Task indicator columns aligned with unavailable warning actions", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const hour = 60 * 60_000;
  const month = 30 * 24 * hour;
  const now = Date.now();
  const worktree = {
    rootPath: "frontend/tests/e2e/fixtures/home/.caffold-worktrees/archived-indicator-columns",
    repositoryRootPath: "frontend/tests/e2e/fixtures/home",
    branch: "archive/task-navigator-indicator-columns",
    headSha: "2222222222222222222222222222222222222222",
    relativeCwd: "",
    linked: true,
  };
  const archivedTask = (taskId, title, elapsed, overrides = {}) => ({
    taskId,
    conversationAvailable: overrides.conversationAvailable ?? true,
    title,
    cwd: worktree.rootPath,
    cwdPath: worktree.rootPath,
    relativeCwd: "",
    worktree: { ...worktree, linked: overrides.linked ?? true },
    createdMs: now - elapsed,
    updatedMs: now - elapsed,
    recencyMs: now - elapsed,
    lastCompletedMs: now - elapsed,
    repositoryPath: null,
  });
  const archivedTasks = [
    archivedTask(
      "thread_archived_indicator_11_months",
      "Archived three-character month age",
      11 * month,
    ),
    archivedTask(
      "thread_archived_indicator_1_hour",
      "Archived short hour age",
      hour,
    ),
    archivedTask(
      "thread_archived_indicator_unlinked",
      "Archived unlinked worktree",
      23 * hour,
      { linked: false },
    ),
    archivedTask(
      "thread_archived_indicator_unavailable",
      "Archived unavailable conversation",
      2 * hour,
      { conversationAvailable: false, linked: false },
    ),
  ];

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection([])),
    }),
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ tasks: archivedTasks.map(archivedListTask), nextCursor: null }),
    }),
  );

  await page.goto("/tasks");
  const archivedRows = page.locator(
    "caffold-archived-task-list .task-archived-row",
  );
  await expect(archivedRows).toHaveCount(4);
  await expect(
    page.locator(
      '[data-task-id="thread_archived_indicator_11_months"] .task-row-time',
    ),
  ).toHaveText("11M");

  await expect(
    page.locator(
      '[data-task-id="thread_archived_indicator_unavailable"] .task-row-time',
    ),
  ).toHaveText("2h");

  const layout = await archivedRows.evaluateAll((elements) =>
    elements.map((row) => {
      const indicators = row.querySelector(".task-row-indicators");
      const worktreeBounds = indicators
        .querySelector(":scope > .task-row-worktree")
        ?.getBoundingClientRect();
      const metaBounds = indicators
        .querySelector(":scope > .task-row-meta")
        .getBoundingClientRect();
      return {
        actionWidth: row
          .querySelector(".task-archived-actions")
          .getBoundingClientRect().width,
        display: getComputedStyle(indicators).display,
        hasHorizontalOverflow: row.scrollWidth > row.clientWidth,
        indicatorWidth: indicators.getBoundingClientRect().width,
        metaCenter: metaBounds.left + metaBounds.width / 2,
        taskId: row.dataset.taskId,
        titleWidth: row
          .querySelector(".task-row-title")
          .getBoundingClientRect().width,
        worktreeLeft: worktreeBounds?.left ?? null,
      };
    }),
  );
  const rootFontSize = await page.evaluate(() =>
    Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
  );
  const baseline = layout.find(
    ({ taskId }) => taskId === "thread_archived_indicator_11_months",
  );
  expect(baseline.worktreeLeft).not.toBeNull();
  for (const metrics of layout) {
    expect(metrics.display).toBe("grid");
    expect(metrics.indicatorWidth).toBeCloseTo(rootFontSize * 3, 1);
    expect(metrics.metaCenter).toBeCloseTo(baseline.metaCenter, 1);
    expect(metrics.hasHorizontalOverflow).toBe(false);
    if (metrics.worktreeLeft != null) {
      expect(metrics.worktreeLeft).toBeCloseTo(baseline.worktreeLeft, 1);
    }
  }
  expect(new Set(layout.map(({ actionWidth }) => actionWidth)).size).toBe(1);
  expect(new Set(layout.map(({ titleWidth }) => Math.round(titleWidth))).size).toBe(1);
  const unavailableRow = page.locator(
    '[data-task-id="thread_archived_indicator_unavailable"]',
  );
  await expect(
    unavailableRow.getByRole("img", {
      name: "Conversation unavailable; restore is not available",
    }),
  ).toBeVisible();
  await expect(
    unavailableRow.getByRole("button", { name: /Restore/ }),
  ).toHaveCount(0);
  await captureReviewScreenshot(page, testInfo, "tasks-archived-indicator-columns");

  await setPageDisplayLocale(page, "ko");
  const age = page.locator('[data-task-id="thread_archived_indicator_11_months"] .task-row-time');
  await expect(age).toHaveText("11M");
  await expect(age).toHaveAttribute("aria-label", "11개월 전");
});

test("starts active Task navigator spinners at independent phases", { tag: "@all-viewports" }, async ({
  page,
}) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const now = Date.now();
  const tasks = ["alpha", "bravo", "charlie"].map((suffix, index) => ({
    id: `thread_spinner_${suffix}`,
    taskId: `thread_spinner_${suffix}`,
    ...canonicalTaskState("active", {
      turnId: `turn_spinner_${suffix}`,
      startedAtMs: now - index * 1_000,
      latestTurnStatus: "inProgress",
    }),
    title: `Running spinner ${suffix}`,
    preview: `Running spinner ${suffix}`,
    cwd: "frontend/tests/e2e/fixtures/home",
    cwdPath: "frontend/tests/e2e/fixtures/home",
    relativeCwd: "",
    worktree: null,
    createdMs: now - index * 1_000,
    updatedMs: now - index * 1_000,
    recencyMs: now - index * 1_000,
    lastEventSummary: `Running ${suffix}`,
    unseen: false,
  }));
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection(tasks)),
    }),
  );
  await page.route(/\/api\/tasks\/thread_spinner_alpha(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        revision: 1,
        eventRevision: 1,
        taskId: tasks[0].taskId,
        syncState: "ready",
        task: tasks[0],
        events: [],
        eventsPage: { nextCursor: null },
        eventsRange: { from: null, to: null },
        pendingApprovals: [],
      }),
    }),
  );

  await page.goto("/tasks/thread_spinner_alpha");
  await emitTaskDetailBootstrap(page, {
    revision: 1,
    eventRevision: 1,
    taskId: tasks[0].taskId,
    syncState: "ready",
    task: tasks[0],
    events: [],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  });

  const navigatorSpinners = page.locator(
    'caffold-task-navigator .task-row[data-task-status="running"] .task-status-spinner',
  );
  const spinnerPhases = () => navigatorSpinners.evaluateAll((elements) =>
    elements
      .map((spinner) => {
        // The spinner is the status chip's, inside the row.
        const row = spinner.getRootNode().host.closest(".task-row");
        const style = getComputedStyle(spinner);
        return {
          animationDelay: style.animationDelay,
          animationDuration: style.animationDuration,
          animationName: style.animationName,
          phase: spinner.style.animationDelay,
          taskId: row.dataset.taskId,
        };
      })
      .sort((left, right) => left.taskId.localeCompare(right.taskId)),
  );

  await expect(navigatorSpinners).toHaveCount(3);
  const initial = await spinnerPhases();
  for (const spinner of initial) {
    expect(spinner.animationName).toBe("caffold-busy-spin");
    expect(spinner.animationDuration).toBe("0.8s");
    expect(Number.parseFloat(spinner.animationDelay)).toBeLessThan(0);
    expect(Number.parseFloat(spinner.animationDelay)).toBeGreaterThan(-0.8);
    expect(spinner.phase).toMatch(/^-\d+(?:\.\d+)?ms$/);
  }
  expect(new Set(initial.map(({ phase }) => phase)).size).toBe(3);

  const detailSpinner = page.locator(
    ".task-detail-info-button .task-status-spinner",
  );
  await expect(detailSpinner).toHaveCount(1);
  await expect(detailSpinner).toHaveCSS("animation-name", "caffold-busy-spin");
  await expect(detailSpinner).toHaveCSS("animation-delay", "0s");
});

test("shows a resting Task with background work as a still circle, and a working one as a spinner", { tag: "@all-viewports" }, async ({
  page,
}) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const now = Date.now();
  const task = (suffix, state) => ({
    id: `thread_background_${suffix}`,
    taskId: `thread_background_${suffix}`,
    ...state,
    backgroundWork: true,
    title: `Background work ${suffix}`,
    preview: `Background work ${suffix}`,
    cwd: "frontend/tests/e2e/fixtures/home",
    cwdPath: "frontend/tests/e2e/fixtures/home",
    relativeCwd: "",
    worktree: null,
    createdMs: now,
    updatedMs: now,
    recencyMs: now,
    lastCompletedMs: now,
    lastEventSummary: `Background work ${suffix}`,
    unseen: false,
  });
  const resting = task("resting", canonicalTaskState("idle", { latestTurnStatus: "completed" }));
  const working = task(
    "working",
    canonicalTaskState("active", { turnId: "turn_background_working", latestTurnStatus: "inProgress" }),
  );
  const detail = {
    revision: 1,
    eventRevision: 1,
    taskId: resting.taskId,
    syncState: "ready",
    task: resting,
    events: [],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([resting, working]) }),
  );
  await page.route(/\/api\/tasks\/thread_background_resting(?:\?|$)/, (route) =>
    route.fulfill({ json: detail }),
  );

  await page.goto("/tasks");

  const restingRow = page.locator(
    'caffold-task-navigator .task-row[data-task-id="thread_background_resting"]',
  );
  await expect(restingRow).toHaveAttribute("data-task-status", "background");
  await expect(restingRow).not.toHaveAttribute("aria-busy", "true");
  const restingChip = restingRow.locator('.task-status-chip[data-status="background"]');
  await expect(restingChip).toHaveAttribute("aria-label", "background");
  await expect(restingChip.locator(".task-status-icon")).toBeVisible();
  await expect(restingChip.locator(".task-status-spinner")).toHaveCount(0);
  await expect(restingRow.locator(".task-row-time")).toHaveCount(0);

  const workingRow = page.locator(
    'caffold-task-navigator .task-row[data-task-id="thread_background_working"]',
  );
  await expect(workingRow).toHaveAttribute("data-task-status", "running");
  await expect(workingRow.locator(".task-status-spinner")).toBeVisible();

  const runningChip = workingRow.locator(".task-status-chip");
  const neutral = await taskPresentation(runningChip);
  expect(await taskPresentation(restingChip)).toEqual(
    expect.objectContaining({
      backgroundColor: neutral.backgroundColor,
      color: neutral.color,
      height: neutral.height,
      width: neutral.width,
    }),
  );

  await page.goto("/tasks/thread_background_resting");
  await emitTaskDetailBootstrap(page, detail);
  const infoButton = page.locator("caffold-task-detail-info .task-detail-info-button");
  await expect(infoButton).toHaveAttribute("aria-label", "Task details, background work");
  await expect(infoButton).toHaveAttribute("title", "Status: background work");
  await expect(
    infoButton.locator('.task-status-chip[data-status="background"] .task-status-icon'),
  ).toBeVisible();
});

test("paints the Task details status icon over the button's surface", { tag: "@all-viewports" }, async ({
  page,
}) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const now = Date.now();
  const task = {
    id: "thread_waiting_icon",
    taskId: "thread_waiting_icon",
    ...canonicalTaskState("active", { activeFlags: ["waitingOnApproval"] }),
    title: "Waiting for approval",
    preview: "Waiting for approval",
    cwd: "frontend/tests/e2e/fixtures/home",
    cwdPath: "frontend/tests/e2e/fixtures/home",
    relativeCwd: "",
    worktree: null,
    createdMs: now,
    updatedMs: now,
    recencyMs: now,
    lastEventSummary: "Waiting for approval",
    unseen: false,
  };
  const detail = {
    revision: 1,
    eventRevision: 1,
    taskId: task.taskId,
    syncState: "ready",
    task,
    events: [],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(/\/api\/tasks\/thread_waiting_icon(?:\?|$)/, (route) =>
    route.fulfill({ json: detail }),
  );

  await page.goto("/tasks/thread_waiting_icon");
  await emitTaskDetailBootstrap(page, detail);
  const button = page.locator("caffold-task-detail-info .task-detail-info-button");
  await expect(button).toHaveAttribute("aria-label", /waiting for approval/);
  const icon = button.locator(".task-status-icon");
  await expect(icon).toBeVisible();

  const painted = await button.screenshot({ animations: "disabled" });
  await icon.evaluate((element) => {
    element.style.visibility = "hidden";
  });
  // An icon the button's own surface paints over leaves the same pixels
  // whether it is shown or hidden.
  expect((await button.screenshot({ animations: "disabled" })).equals(painted)).toBe(false);
});

test("keeps unseen completion markers blinking, phase-shifted, and motion-safe", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const now = Date.now();
  const tasks = ["alpha", "bravo", "charlie"].map((suffix, index) => ({
    id: `thread-unseen-${suffix}`,
    taskId: `thread-unseen-${suffix}`,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: `Unseen completion ${suffix}`,
    preview: `Unseen completion ${suffix}`,
    cwd: "frontend/tests/e2e/fixtures/home",
    cwdPath: "frontend/tests/e2e/fixtures/home",
    relativeCwd: "",
    worktree: null,
    createdMs: now - index * 1_000,
    updatedMs: now - index * 1_000,
    recencyMs: now - index * 1_000,
    lastCompletedMs: now - index * 1_000,
    lastEventSummary: `Completed ${suffix}`,
    unseen: true,
  }));
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection(tasks)),
    }),
  );

  await page.goto("/tasks");
  const markers = page.locator(".task-unseen-complete");
  await expect(markers).toHaveCount(3);
  const animated = await markers.evaluateAll((elements) =>
    elements.map((element) => {
      const marker = getComputedStyle(element, "::before");
      return {
        animationName: marker.animationName,
        backgroundColor: marker.backgroundColor,
        delay: marker.animationDelay,
        duration: marker.animationDuration,
        phase: element.style.getPropertyValue("--task-unseen-attention-delay"),
      };
    }),
  );
  for (const marker of animated) {
    expect(marker).toEqual(
      expect.objectContaining({
        animationName: "task-unseen-complete-blink",
        backgroundColor: "rgb(22, 124, 92)",
        duration: "2.4s",
      }),
    );
  }
  expect(new Set(animated.map(({ delay }) => delay)).size).toBe(3);
  expect(new Set(animated.map(({ phase }) => phase)).size).toBe(3);
  await captureReviewScreenshot(page, testInfo, "tasks-unseen-attention");

  await page.emulateMedia({ reducedMotion: "reduce" });
  const staticMarkers = await markers.evaluateAll((elements) =>
    elements.map((element) => {
      const marker = getComputedStyle(element, "::before");
      return {
        animationName: marker.animationName,
        backgroundColor: marker.backgroundColor,
        opacity: marker.opacity,
      };
    }),
  );
  for (const marker of staticMarkers) {
    expect(marker).toEqual(
      expect.objectContaining({
        animationName: "none",
        backgroundColor: "rgb(22, 124, 92)",
        opacity: "1",
      }),
    );
  }
  await captureReviewScreenshot(page, testInfo, "tasks-unseen-attention-reduced-motion");
});

test("archives and restores an idle Caffold task through the grouped Archived section", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const requestedPaths = [];
  page.on("request", (request) => {
    requestedPaths.push(new URL(request.url()).pathname);
  });
  const task = (taskId, title, updatedMs) => ({
    id: taskId,
    taskId,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title,
    preview: `${title} preview`,
    cwd: "frontend/tests/e2e/fixtures/home/project",
    cwdPath: "frontend/tests/e2e/fixtures/home/project",
    relativeCwd: "",
    worktree: null,
    createdMs: updatedMs,
    updatedMs,
    recencyMs: updatedMs,
    lastEventSummary: `${title} summary`,
    unseen: false,
  });
  const now = Date.now();
  const activeTask = task("thread_archive", "Archive round trip", now, {
    rootPath: "frontend/tests/e2e/fixtures/home/project",
    repositoryRootPath: "frontend/tests/e2e/fixtures/home/project",
    branch: "feature/archive-round-trip",
    headSha: "1111111111111111111111111111111111111111",
    relativeCwd: "",
    linked: true,
  });
  const existingArchivedTask = task(
    "thread_archived_existing",
    "Earlier archive",
    now - 1_000,
  );
  let activeTasks = [activeTask];
  let archivedTasks = [existingArchivedTask];
  let releaseArchivedRefresh;
  const archivedRefreshGate = new Promise((resolve) => { releaseArchivedRefresh = resolve; });
  const mutations = [];
  let releaseRestore;
  const restoreGate = new Promise((resolve) => {
    releaseRestore = resolve;
  });
  const activeDetail = {
    taskId: activeTask.taskId,
    syncState: "ready",
    revision: 1,
    eventRevision: 1,
    task: activeTask,
    events: [],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  };

  await page.route(/\/api\/tasks\/archived(?:\?|$)/, async (route) => {
    if (archivedTasks.length > 1) await archivedRefreshGate;
    await route.fulfill({ json: { tasks: archivedTasks.map(archivedListTask), nextCursor: null } });
  });
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection(activeTasks)),
    }),
  );
  await page.route(/\/api\/tasks\/thread_archive(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeDetail),
    }),
  );
  await page.route(/\/api\/tasks\/thread_archive\/archive$/, (route) => {
    mutations.push("archive");
    activeTasks = [];
    archivedTasks = [activeTask, existingArchivedTask];
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(archivedListTask(activeTask)),
    });
  });
  await page.route(/\/api\/tasks\/thread_archive\/restore$/, async (route) => {
    mutations.push("restore");
    await restoreGate;
    activeTasks = [activeTask];
    archivedTasks = [existingArchivedTask];
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        task: activeListTask(activeTask),
        activeTopPlacement: {
          section: {
            id: "fixture-section-1",
            name: "frontend/tests/e2e/fixtures/home/project",
            repository: false,
          },
        },
      }),
    });
  });

  await page.goto("/tasks/thread_archive");
  await emitTaskDetailBootstrap(page, activeDetail);
  const navigator = page.locator("caffold-task-navigator");
  await expect(navigator.locator(".task-list-section")).toHaveCount(2);
  // The header names the list, and the Archived section names its own.
  await expect(navigator.locator(".task-list-section-header h2")).toHaveText([
    "Tasks",
    "Archived",
  ]);
  await expect(
    navigator.locator('.task-list-section[data-task-section="managed"]'),
  ).toHaveAttribute("aria-label", "Caffold Tasks");

  // The list's title takes the Task title's size in the header icons' color,
  // a step quieter than the Task title.
  const headerTypography = await navigator.locator(".task-list-title").evaluate(
    (listTitle, detailTitle) => {
      const switcher = listTitle.getRootNode()
        .querySelector("caffold-conversation-switcher-button")
        .shadowRoot.querySelector("button");
      return {
        rootFontSize: Number.parseFloat(
          getComputedStyle(document.documentElement).fontSize,
        ),
        listTitleSize: Number.parseFloat(getComputedStyle(listTitle).fontSize),
        listTitleColor: getComputedStyle(listTitle).color,
        detailTitleSize: Number.parseFloat(getComputedStyle(detailTitle).fontSize),
        detailTitleColor: getComputedStyle(detailTitle).color,
        iconColor: getComputedStyle(switcher).color,
      };
    },
    await page.locator(".task-detail-heading > h2").elementHandle(),
  );
  expect(headerTypography.listTitleSize).toBeCloseTo(
    headerTypography.rootFontSize * 0.8125,
    2,
  );
  expect(headerTypography.detailTitleSize).toBeCloseTo(
    headerTypography.listTitleSize,
    2,
  );
  expect(headerTypography.listTitleColor).toBe(headerTypography.iconColor);
  expect(headerTypography.listTitleColor).not.toBe(
    headerTypography.detailTitleColor,
  );

  expect(requestedPaths).not.toContain("/api/task-history");
  await expect(
    navigator.locator('.task-list-section[data-task-section="archived"]'),
  ).toContainText("Earlier archive");

  await page.getByRole("button", { name: /Task details/ }).click();
  await expect(
    page.locator('[data-task-info-action="archive"] .task-detail-action-description'),
  ).toHaveText(/^Removes /);
  await page.getByRole("button", { name: "Archive task" }).click();

  await expect(page).toHaveURL("/");
  const prompt = page.locator('caffold-task-new textarea[name="prompt"]');
  if (testInfo.project.name === "phone") {
    await expect(prompt).toBeHidden();
  } else {
    await expect(prompt).toBeVisible();
  }
  await expect(prompt).not.toBeFocused();
  await page.keyboard.press("f");
  const actionHints = page.locator("caffold-action-hint-dialog > dialog:modal");
  await expect(actionHints).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(actionHints).toBeHidden();

  await expect(
    navigator.locator('.task-list-section[data-task-section="managed"]'),
  ).not.toContainText("Archive round trip");
  const archivedSection = navigator.locator(
    '.task-list-section[data-task-section="archived"]',
  );
  await expect(archivedSection).toContainText("Archive round trip");
  // The refreshed GET is held: this row must come from the command response.
  const insertedRow = archivedSection.locator(`[data-task-id="${activeTask.taskId}"]`);
  await expect(insertedRow.locator("time")).toBeVisible();
  await expect(insertedRow.locator("caffold-conversation-status-chip")).toHaveCount(0);
  releaseArchivedRefresh();

  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
  const archivedGroup = archivedSection.locator(".task-repository-group").first();
  await expect(archivedGroup.locator(".task-archived-row").first()).toBeVisible();
  const archivedTreeLayout = await archivedGroup
    .evaluate((group) => {
      const row = group.querySelector(".task-archived-row");
      const title = group.querySelector(".task-row-title");
      const restoreButton = group.querySelector(
        ".task-archived-action-button:not(.task-delete-button)",
      );
      const rowBounds = row.getBoundingClientRect();
      const titleBounds = title.getBoundingClientRect();
      const restoreBounds = restoreButton.getBoundingClientRect();
      return {
        rootFontSize: Number.parseFloat(
          getComputedStyle(document.documentElement).fontSize,
        ),
        rowHeight: rowBounds.height,
        restoreCenterDelta: Math.abs(
          restoreBounds.top + restoreBounds.height / 2 -
            (rowBounds.top + rowBounds.height / 2),
        ),
        titleCenterDelta: Math.abs(
          titleBounds.top + titleBounds.height / 2 -
            (rowBounds.top + rowBounds.height / 2),
        ),
        titleFontSize: Number.parseFloat(getComputedStyle(title).fontSize),
      };
    });
  const expectedArchivedRowHeight = expectedTaskRowHeight(
    testInfo.project.name,
    archivedTreeLayout.rootFontSize,
  );
  expect(archivedTreeLayout.rowHeight).toBeCloseTo(expectedArchivedRowHeight, 1);
  expect(archivedTreeLayout.titleFontSize).toBeCloseTo(
    archivedTreeLayout.rootFontSize * 0.75,
    2,
  );
  expect(archivedTreeLayout.restoreCenterDelta).toBeLessThanOrEqual(0.5);
  expect(archivedTreeLayout.titleCenterDelta).toBeLessThanOrEqual(0.5);
  await captureReviewScreenshot(page, testInfo, "tasks-archived-section");

  const restoreButton = archivedSection.getByRole("button", {
    name: "Restore Archive round trip",
  });
  await expect(restoreButton.locator(".task-archived-action-icon")).toBeVisible();
  await restoreButton.click();
  const restoringButton = archivedSection.getByRole("button", {
    name: "Restoring Archive round trip",
  });
  await expect(restoringButton).toBeDisabled();
  await expect(restoringButton).toHaveClass(/is-loading/);
  await expect(restoringButton.locator(".task-archived-action-icon")).toBeVisible();
  await expect(restoringButton.locator(".task-archived-action-icon")).toHaveCSS("animation-name", "caffold-busy-spin");
  releaseRestore();

  await expect(
    navigator.locator('.task-list-section[data-task-section="managed"]'),
  ).toContainText("Archive round trip");
  await expect(archivedSection).not.toContainText("Archive round trip");
  expect(
    requestedPaths.filter((path) => path === "/api/tasks"),
  ).toHaveLength(2);
  expect(mutations).toEqual(["archive", "restore"]);
});

test("keeps an idle task active when the archive request fails", { tag: "@server-steady" }, async ({ page }) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const task = {
    id: "thread_archive_failure",
    taskId: "thread_archive_failure",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Archive failure stays active",
    preview: "Archive failure fixture",
    cwd: "frontend/tests/e2e/fixtures/home/project",
    cwdPath: "frontend/tests/e2e/fixtures/home/project",
    relativeCwd: "",
    worktree: null,
    createdMs: 10,
    updatedMs: 20,
    recencyMs: 20,
    lastEventSummary: "Archive failure fixture",
    unseen: false,
  };
  const detail = {
    taskId: task.taskId,
    syncState: "ready",
    revision: 1,
    eventRevision: 1,
    task,
    events: [],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  };

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection([task])),
    }),
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ tasks: [], nextCursor: null }),
    }),
  );
  await page.route(/\/api\/tasks\/thread_archive_failure(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(detail),
    }),
  );
  await page.route(/\/api\/tasks\/thread_archive_failure\/archive$/, (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "codex_unavailable", message: "Archive failed by fixture." },
      }),
    }),
  );

  await page.goto("/tasks/thread_archive_failure");
  await emitTaskDetailBootstrap(page, detail);
  await page.getByRole("button", { name: /Task details/ }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByRole("button", { name: "Archive task" }).click();

  await expect(page).toHaveURL(/\/tasks\/thread_archive_failure$/);
  await expect(page.getByRole("alert")).toHaveText("Archive failed by fixture.");
  await expect(
    page.locator(
      'caffold-task-navigator .task-list-section[data-task-section="managed"]',
    ),
  ).toContainText("Archive failure stays active");
  await expect(
    page.locator(
      'caffold-task-navigator .task-archived-row[data-task-id="thread_archive_failure"]',
    ),
  ).toHaveCount(0);
});

test("keeps a task archived when restore fails", { tag: "@server-steady" }, async ({ page }) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const task = {
    taskId: "thread_restore_failure",
    conversationAvailable: true,
    title: "Restore failure stays archived",
    cwd: "frontend/tests/e2e/fixtures/home/project",
    cwdPath: "frontend/tests/e2e/fixtures/home/project",
    relativeCwd: "",
    worktree: null,
    createdMs: 10,
    updatedMs: 20,
    recencyMs: 20,
    lastCompletedMs: null,
    repositoryPath: null,
  };

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection()),
    }),
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ tasks: [task], nextCursor: null }),
    }),
  );
  await page.route(/\/api\/tasks\/thread_restore_failure\/restore$/, (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        error: { code: "codex_unavailable", message: "Restore failed by fixture." },
      }),
    }),
  );

  await page.goto("/tasks");
  const archivedSection = page.locator(
    'caffold-task-navigator .task-list-section[data-task-section="archived"]',
  );
  await archivedSection
    .getByRole("button", { name: "Restore Restore failure stays archived" })
    .click();

  await expect(archivedSection.getByRole("alert")).toHaveText(
    "Restore failed by fixture.",
  );
  await expect(
    archivedSection.getByRole("button", {
      name: "Retry restoring Restore failure stays archived",
    }),
  ).toBeVisible();
  await expect(archivedSection).toContainText("Restore failure stays archived");
  await expect(
    page.locator(
      'caffold-task-navigator .task-list-section[data-task-section="managed"]',
    ),
  ).not.toContainText("Restore failure stays archived");
});

test("does not offer archive while the canonical task is active", { tag: "@server-steady" }, async ({ page }) => {
  await installEventSourceMock(page);
  await mockAgentModels(page);
  const task = {
    id: "thread_active_archive",
    taskId: "thread_active_archive",
    ...canonicalTaskState("active", {
      turnId: "turn_active_archive",
      startedAtMs: 20,
      latestTurnStatus: "inProgress",
    }),
    title: "Active archive guard",
    preview: "Active archive guard",
    cwd: "frontend/tests/e2e/fixtures/home/project",
    cwdPath: "frontend/tests/e2e/fixtures/home/project",
    relativeCwd: "",
    worktree: null,
    createdMs: 10,
    updatedMs: 20,
    recencyMs: 20,
    lastEventSummary: "Active archive guard",
    unseen: false,
  };
  const detail = {
    taskId: task.taskId,
    syncState: "ready",
    revision: 1,
    eventRevision: 1,
    task,
    events: [],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  };

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection([task])),
    }),
  );
  await page.route(/\/api\/tasks\/thread_active_archive(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(detail),
    }),
  );

  await page.goto("/tasks/thread_active_archive");
  await emitTaskDetailBootstrap(page, detail);
  await page.getByRole("button", { name: /Task details/ }).click();

  await expect(page.getByRole("button", { name: "Archive task" })).toBeDisabled();
});

test("keeps cached task rows visible when a list refresh fails", { tag: "@server-changes" }, async ({ page }) => {
  await installEventSourceMock(page, {
    sourceKey: "__taskListEventSource",
    autoOpen: true,
  });
  await mockAgentModels(page);

  const task = {
    id: "thread_stale_list",
    taskId: "thread_stale_list",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Must survive failed reload",
    preview: "Stale projection",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    worktree: null,
    createdMs: 1,
    updatedMs: 2,
    recencyMs: 2,
    lastEventSummary: "Stale projection",
  };
  let taskReads = 0;
  let failTaskReads = false;
  await page.route(/\/api\/tasks(?:\?|$)/, (route) => {
    taskReads += 1;
    if (!failTaskReads) {
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify(activeTaskProjection([task])),
      });
    }
    return route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({ error: "Canonical task list unavailable" }),
    });
  });

  await page.goto("/tasks");
  const navigator = page.locator("caffold-task-navigator");
  await expect(navigator).toContainText("Must survive failed reload");

  const readsBeforeFailure = taskReads;
  failTaskReads = true;
  await page.evaluate(() => {
    window.__taskListEventSource.emit("task-list-refresh", {});
  });

  await expect(navigator).toContainText("Must survive failed reload");
  const recoveryNotice = page.locator(".app-foreground-recovery");
  await expect(recoveryNotice).toHaveAttribute(
    "data-recovery-state",
    "unavailable",
  );
  await expect(recoveryNotice).toContainText("Caffold server unavailable.");
  await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(1);
  await expect(navigator.getByRole("button", { name: "Retry" })).toHaveCount(0);
  expect(taskReads).toBe(readsBeforeFailure + 1);
});

test("uses a global grouped Tasks master-detail list", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  await installEventSourceMock(page, {
    bootstrapFunctionKey: "__groupedNavigatorDetailBootstrap",
  });
  await mockAgentModels(page);
  const now = 1_767_300_000_000;
  const taskRecord = (overrides) => ({
    id: overrides.taskId,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: overrides.title,
    preview: `${overrides.title} preview`,
    cwd: overrides.cwd,
    cwdPath: overrides.cwd,
    relativeCwd: overrides.relativeCwd ?? "",
    worktree: overrides.worktree ?? null,
    createdMs: now,
    updatedMs: overrides.updatedMs,
    recencyMs: overrides.updatedMs,
    lastEventSummary: `${overrides.title} summary`,
    ...overrides,
  });
  const mainWorktree = {
    rootPath: "src",
    repositoryRootPath: "src",
    branch: "main",
    headSha: "1111111111111111111111111111111111111111",
    relativeCwd: "",
    linked: false,
  };
  const tasks = [
    taskRecord({
      taskId: "thread_main_root",
      title: "Main root task",
      cwd: "src",
      worktree: mainWorktree,
      updatedMs: now + 300,
    }),
    taskRecord({
      taskId: "thread_main_core",
      title: "Main core task",
      cwd: "src/core",
      relativeCwd: "core",
      worktree: { ...mainWorktree, relativeCwd: "core" },
      updatedMs: now + 200,
    }),
    taskRecord({
      taskId: "thread_feature",
      title: "Feature worktree task",
      cwd: "worktrees/feature",
      ...canonicalTaskState("active", {
        turnId: "turn_feature",
        latestTurnStatus: "inProgress",
      }),
      worktree: {
        rootPath: "worktrees/feature",
        repositoryRootPath: "src",
        branch: "feature/long-worktree-branch-name",
        headSha: "2222222222222222222222222222222222222222",
        relativeCwd: "",
        linked: true,
      },
      updatedMs: now + 400,
    }),
    taskRecord({
      taskId: "thread_docs",
      title: "Documentation directory task with an intentionally long title",
      cwd: "docs",
      ...canonicalTaskState("active", {
        activeFlags: ["waitingOnApproval"],
        latestTurnStatus: "inProgress",
      }),
      updatedMs: now + 100,
    }),
  ];

  const detailFor = (task) => ({
    taskId: task.taskId,
    syncState: "ready",
    revision: 1,
    eventRevision: 1,
    task,
    events: [
      {
        id: `event_${task.taskId}`,
        taskId: task.taskId,
        type: "assistant_message",
        summary: "Assistant response",
        payload: { text: `${task.title} detail response` },
        position: { anchorMs: task.updatedMs, index: 0 },
      },
    ],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  });
  await page.exposeFunction(
    "__groupedNavigatorDetailBootstrap",
    (taskId) => {
      const task = tasks.find((candidate) => candidate.taskId === taskId);
      return task ? detailFor(task) : null;
    },
  );

  await page.route(/\/api\/tasks(?:\?|$)/, (route) => {
    const url = new URL(route.request().url());
    expect(url.searchParams.get("cwd")).toBeNull();
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection(tasks)),
    });
  });
  await page.route(/\/api\/tasks\/thread_[^/?]+(?:\?|$)/, (route) => {
    const url = new URL(route.request().url());
    const taskId = url.pathname.split("/").at(-1);
    const task = tasks.find((candidate) => candidate.taskId === taskId);
    expect(task).toBeTruthy();
    expect(url.searchParams.get("cwd")).toBeNull();
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(detailFor(task)),
    });
  });

  await page.goto("/tasks?cwd=src");
  await expect(page).toHaveURL("/");
  const tasksPage = page.locator("caffold-task-workspace");
  const listPane = tasksPage.locator(".task-workspace-master-pane");
  const detailPane = tasksPage.locator(".tasks-detail-pane");
  const resizer = tasksPage.locator(".task-workspace-master-detail > caffold-pane-resizer");
  const workspaceNavigation = page.locator(
    "caffold-task-workspace .task-workspace-navigation",
  );
  const rows = tasksPage.locator(".task-row");
  const managedHeader = tasksPage.locator(".task-list-primary-header");
  const actionsButton = managedHeader.getByRole("button", {
    name: "Task list actions",
  });

  await expect(tasksPage.locator(".task-repository-group")).toHaveCount(2);
  await expect(rows).toHaveCount(4);
  await expect(actionsButton).toBeVisible();
  await expect(managedHeader.locator(":scope > .task-list-title")).toHaveText(
    "Tasks",
  );

  const headerActionAlignment = await page.locator(".task-list-actions").evaluate((button) => {
    const header = button.closest(".task-list-section-header");
    const headerBounds = header.getBoundingClientRect();
    const buttonBounds = button.getBoundingClientRect();
    const buttonPaint = getComputedStyle(button, "::before");
    const icon = button.querySelector(".task-action-icon");
    const iconBounds = icon.getBoundingClientRect();
    const iconSize = Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue(
        "--interface-icon-size",
      ),
    ) * Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    const topInset =
      buttonBounds.top + Number.parseFloat(buttonPaint.top) - headerBounds.top;
    const rightInset =
      headerBounds.right -
      (buttonBounds.right - Number.parseFloat(buttonPaint.right));
    return {
      edgeInsetDelta: Math.abs(topInset - rightInset),
      iconWidthDelta: Math.abs(iconBounds.width - iconSize),
      iconHeightDelta: Math.abs(iconBounds.height - iconSize),
    };
  });
  expect(headerActionAlignment.edgeInsetDelta).toBeLessThanOrEqual(1);
  expect(headerActionAlignment.iconWidthDelta).toBeLessThanOrEqual(0.1);
  expect(headerActionAlignment.iconHeightDelta).toBeLessThanOrEqual(0.1);

  await expect(rows.nth(0)).toContainText("Main root task");
  await expect(rows.nth(1)).toContainText("Main core task");
  await expect(rows.nth(2)).toContainText("Feature worktree task");
  await expect(rows.nth(3)).toContainText(
    "Documentation directory task with an intentionally long title",
  );
  await expect(tasksPage.locator(".task-row-summary")).toHaveCount(0);
  await expect(
    tasksPage.locator('.task-row[data-task-id="thread_feature"] .task-row-worktree'),
  ).toHaveCount(1);
  await expect(
    tasksPage.locator('.task-row[data-task-id="thread_main_root"] .task-row-worktree'),
  ).toHaveCount(0);
  await expect(
    tasksPage.locator('.task-row[data-task-id="thread_feature"] .task-status-spinner'),
  ).toBeVisible();
  await expect(
    tasksPage.locator('.task-row[data-task-id="thread_feature"]'),
  ).toHaveAttribute("data-task-status", "running");
  await expect(
    tasksPage.locator('.task-row[data-task-id="thread_feature"]'),
  ).toHaveAttribute("aria-busy", "true");
  await expect(
    tasksPage.locator('.task-row[data-task-id="thread_main_root"] .task-row-time'),
  ).toBeVisible();
  await expect(
    tasksPage.locator(
      '.task-row[data-task-id="thread_docs"] [data-status="waiting_for_approval"]',
    ),
  ).toBeVisible();
  await expect(tasksPage.locator('.task-row .task-status-label')).toHaveCount(0);

  await test.step("keeps navigator status presentation stable", async () => {
    const rootFontSize = await page.evaluate(() =>
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
    const expectedSlotSize = Math.round(rootFontSize * 1.25);
    const expectedIconSize = rootFontSize * 0.875;
    const runningChip = tasksPage.locator(
      '.task-row[data-task-id="thread_feature"] .task-status-chip',
    );
    const waitingChip = tasksPage.locator(
      '.task-row[data-task-id="thread_docs"] .task-status-chip',
    );
    expect(await taskPresentation(runningChip)).toEqual(
      expect.objectContaining({
        backgroundColor: "rgba(0, 0, 0, 0)",
        borderRadius: "999px",
        borderWidth: "0px",
        color: "rgb(74, 74, 74)",
        display: "grid",
        height: expectedSlotSize,
        padding: "0px",
        width: expectedSlotSize,
      }),
    );
    expect(await taskPresentation(runningChip.locator(".task-status-spinner"))).toEqual(
      expect.objectContaining({
        animationName: "caffold-busy-spin",
        borderRadius: "999px",
      }),
    );
    const spinnerPresentation = await taskPresentation(
      runningChip.locator(".task-status-spinner"),
    );
    expect(Number.parseFloat(spinnerPresentation.cssHeight)).toBeCloseTo(
      expectedIconSize,
      2,
    );
    expect(Number.parseFloat(spinnerPresentation.cssWidth)).toBeCloseTo(
      expectedIconSize,
      2,
    );
    expect(await taskPresentation(waitingChip)).toEqual(
      expect.objectContaining({
        backgroundColor: "rgb(255, 244, 217)",
        borderRadius: "999px",
        borderWidth: "0px",
        color: "rgb(127, 86, 0)",
        display: "grid",
        height: expectedSlotSize,
        padding: "0px",
        width: expectedSlotSize,
      }),
    );
  });

  const rowLayout = await rows.evaluateAll((elements) =>
    elements.map((element) => {
      const title = element.querySelector(".task-row-title");
      const indicators = element.querySelector(".task-row-indicators");
      const rowBounds = element.getBoundingClientRect();
      const titleBounds = title.getBoundingClientRect();
      const indicatorBounds = indicators.getBoundingClientRect();
      return {
        height: rowBounds.height,
        hasHorizontalOverflow: element.scrollWidth > element.clientWidth,
        indicatorCenterDelta: Math.abs(
          indicatorBounds.top + indicatorBounds.height / 2 -
            (rowBounds.top + rowBounds.height / 2),
        ),
        indicatorWidth: Math.round(indicatorBounds.width),
        titleCenterDelta: Math.abs(
          titleBounds.top + titleBounds.height / 2 -
            (rowBounds.top + rowBounds.height / 2),
        ),
        titleFontSize: Number.parseFloat(getComputedStyle(title).fontSize),
        titleWidth: Math.round(titleBounds.width),
      };
    }),
  );
  const rootFontSize = await page.evaluate(() =>
    Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
  );
  const expectedRowHeight = expectedTaskRowHeight(testInfo.project.name, rootFontSize);
  expect(
    rowLayout.every(({ height }) => Math.abs(height - expectedRowHeight) <= 0.1),
  ).toBe(true);
  expect(
    rowLayout.every(
      ({ titleFontSize }) =>
        Math.abs(titleFontSize - rootFontSize * 0.75) <= 0.01,
    ),
  ).toBe(true);
  expect(rowLayout.every(({ titleCenterDelta }) => titleCenterDelta <= 0.5)).toBe(true);
  expect(
    rowLayout.every(({ indicatorCenterDelta }) => indicatorCenterDelta <= 0.5),
  ).toBe(true);
  expect(new Set(rowLayout.map(({ titleWidth }) => titleWidth)).size).toBe(1);
  expect(new Set(rowLayout.map(({ indicatorWidth }) => indicatorWidth))).toEqual(
    new Set([Math.round(rootFontSize * 3)]),
  );
  expect(rowLayout.every(({ hasHorizontalOverflow }) => !hasHorizontalOverflow)).toBe(true);

  const longTitleLayout = await tasksPage
    .locator('.task-row[data-task-id="thread_docs"] .task-row-title')
    .evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        isTruncated: element.scrollWidth > element.clientWidth,
        textOverflow: style.textOverflow,
        whiteSpace: style.whiteSpace,
      };
    });
  expect(longTitleLayout.textOverflow).toBe("ellipsis");
  expect(longTitleLayout.whiteSpace).toBe("nowrap");
  expect(longTitleLayout.isTruncated).toBe(true);

  const taskScrollerPresentation = await tasksPage
    .locator(".task-list-scroll")
    .evaluate((element) => {
      const style = getComputedStyle(element);
      const webkitScrollbar = getComputedStyle(element, "::-webkit-scrollbar");
      return {
        overflowY: style.overflowY,
        scrollbarWidth: style.scrollbarWidth,
        webkitScrollbarDisplay: webkitScrollbar.display,
      };
    });
  expect(taskScrollerPresentation).toEqual({
    overflowY: "auto",
    scrollbarWidth: "none",
    webkitScrollbarDisplay: "none",
  });

  if (testInfo.project.name !== "phone") {
    await expect(listPane).toBeVisible();
    await expect(detailPane).toBeVisible();
    await expect(resizer).toBeVisible();
    await expect(tasksPage.locator('textarea[name="prompt"]')).toBeVisible();
    const initialLayout = await tasksPage.evaluate((element) => {
      // The workspace draws in its own root, and the Tasks page in its.
      const root = element.shadowRoot;
      const list = root
        .querySelector(".task-workspace-master-pane")
        .getBoundingClientRect();
      const detail = root
        .querySelector("caffold-tasks-page")
        .shadowRoot.querySelector(".tasks-detail-pane")
        .getBoundingClientRect();
      const separator = root
        .querySelector(".task-workspace-master-detail > caffold-pane-resizer")
        .getBoundingClientRect();
      return {
        detailOffsetFromList: detail.left - list.right,
        hasHorizontalOverflow: element.scrollWidth > element.clientWidth,
        listWidth: list.width,
        separatorCenterOffsetFromList:
          separator.left + separator.width / 2 - list.right,
        separatorWidth: separator.width,
      };
    });
    expect(initialLayout.detailOffsetFromList).toBe(0);
    expect(initialLayout.hasHorizontalOverflow).toBe(false);
    expect(Math.round(initialLayout.listWidth)).toBe(380);
    // Just past the list's edge, clear of the touch target that ends its header.
    expect(initialLayout.separatorCenterOffsetFromList).toBeGreaterThan(0);
    expect(initialLayout.separatorCenterOffsetFromList).toBeLessThan(1.5);
    expect(Math.round(initialLayout.separatorWidth)).toBe(6);
    const homeHeaderHeight = await managedHeader.evaluate(
      (element) => element.getBoundingClientRect().height,
    );
    await stabilizeDynamicText(page);
    await captureReviewScreenshot(page, testInfo, "tasks-master-detail-home-composer");

    const separatorBox = await resizer.boundingBox();
    expect(separatorBox).not.toBeNull();
    await page.mouse.move(
      separatorBox.x + separatorBox.width / 2,
      separatorBox.y + separatorBox.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(420, separatorBox.y + 20);
    await page.mouse.up();
    const maximumListWidth = Number(
      await resizer.getAttribute("aria-valuemax"),
    );
    await expect(resizer).toHaveAttribute(
      "aria-valuenow",
      `${Math.min(420, maximumListWidth)}`,
    );

    await resizer.focus();
    await resizer.press("End");
    await expect(resizer).toHaveAttribute(
      "aria-valuenow",
      `${maximumListWidth}`,
    );
    await resizer.press("Home");
    await expect(resizer).toHaveAttribute("aria-valuenow", "280");
    await resizer.press("ArrowRight");
    await expect(resizer).toHaveAttribute("aria-valuenow", "304");

    const resizedNavigationLayout = await tasksPage.evaluate((element) => {
      const list = element.shadowRoot.querySelector(".task-workspace-master-pane");
      const navigation = list.parentElement.querySelector(
        ":scope > caffold-task-workspace-navigation",
      );
      const listRect = list.getBoundingClientRect();
      const navigationRect = navigation.getBoundingClientRect();
      const inset = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) * 0.625;
      return {
        besideTheList: navigation.parentElement === list.parentElement,
        listWidth: Math.round(listRect.width),
        navigationFitsListContent:
          navigationRect.width <= list.clientWidth - 2 * inset + 1,
        navigationUsesLeftInset:
          Math.abs(navigationRect.left - listRect.left - inset) <= 1,
        navigationUsesBottomInset:
          Math.abs(listRect.bottom - navigationRect.bottom - inset) <= 1,
      };
    });
    expect(resizedNavigationLayout).toEqual({
      besideTheList: true,
      listWidth: 304,
      navigationFitsListContent: true,
      navigationUsesLeftInset: true,
      navigationUsesBottomInset: true,
    });
    await expect(workspaceNavigation).toBeVisible();

    const managedList = tasksPage
      .locator('.task-list-section[data-task-section="managed"] .task-list')
      .first();
    const coreRow = tasksPage.locator('.task-row[data-task-id="thread_main_core"]');
    const rootRow = tasksPage.locator('.task-row[data-task-id="thread_main_root"]');
    const listScrollBeforeSelection = await tasksPage
      .locator("caffold-task-navigator .task-list-scroll")
      .evaluate((scroller) => {
        scroller.style.height = "90px";
        scroller.scrollTop = 40;
        return scroller.scrollTop;
      });
    await managedList.evaluate((list) => {
      list.dataset.domProbe = "preserved";
    });
    await coreRow.evaluate((row) => {
      // The row draws in its own root; its item is its Section's.
      row.dataset.domProbe = "preserved";
      row.getRootNode().host.closest("li").dataset.domProbe = "preserved";
    });
    expect(listScrollBeforeSelection).toBeGreaterThan(0);

    await rootRow.evaluate((row) => row.click());
    await expect(page).toHaveURL("/tasks/thread_main_root");
    await expect(listPane).toBeVisible();
    await expect(detailPane).toContainText("Main root task detail response");
    await expect(
      tasksPage.locator('.task-row[data-task-id="thread_main_root"]'),
    ).toHaveAttribute("aria-current", "true");
    const selectedRowLayout = await rootRow.evaluate((selected, [peer, navigator]) => {
      const navigatorRect = navigator.getBoundingClientRect();
      const selectedRect = selected.getBoundingClientRect();
      const selectedTitleRect = selected
        .querySelector(".task-row-title")
        .getBoundingClientRect();
      const selectedIndicatorsRect = selected
        .querySelector(".task-row-indicators")
        .getBoundingClientRect();
      const peerTitleRect = peer
        .querySelector(".task-row-title")
        .getBoundingClientRect();
      return {
        indicatorGap: selectedIndicatorsRect.left - selectedTitleRect.right,
        indicatorWidth: selectedIndicatorsRect.width,
        leftInset: selectedRect.left - navigatorRect.left,
        titleOffset: selectedTitleRect.left - peerTitleRect.left,
      };
    }, [await coreRow.elementHandle(), await page.locator("caffold-task-navigator").elementHandle()]);
    expect(selectedRowLayout.indicatorGap).toBeCloseTo(rootFontSize * 0.25, 1);
    expect(selectedRowLayout.indicatorWidth).toBeCloseTo(rootFontSize * 3, 1);
    expect(selectedRowLayout.leftInset).toBeCloseTo(0, 1);
    expect(selectedRowLayout.titleOffset).toBeCloseTo(0, 1);

    await expect(
      tasksPage
        .locator('.task-list-section[data-task-section="managed"] .task-list')
        .first(),
    ).toHaveAttribute("data-dom-probe", "preserved");
    await expect(
      tasksPage.locator('li[data-task-id="thread_main_core"]'),
    ).toHaveAttribute("data-dom-probe", "preserved");
    await expect(
      tasksPage.locator('.task-row[data-task-id="thread_main_core"]'),
    ).toHaveAttribute("data-dom-probe", "preserved");
    await expect
      .poll(() =>
        tasksPage.locator(".task-list-scroll").evaluate((element) => element.scrollTop),
      )
      .toBe(listScrollBeforeSelection);
    await tasksPage.locator(".task-list-scroll").evaluate((element) => {
      element.style.height = "";
    });
    await captureReviewScreenshot(page, testInfo, "tasks-master-detail-selected");

    await tasksPage.locator('.task-row[data-task-id="thread_main_core"]').click();
    await expect(page).toHaveURL("/tasks/thread_main_core");
    await expect(detailPane).toContainText("Main core task detail response");
    await expect(detailPane).not.toContainText("Main root task detail response");

    await tasksPage.locator('.task-row[data-task-id="thread_main_root"]').click();
    await expect(page).toHaveURL("/tasks/thread_main_root");
    await expect(detailPane).toContainText("Main root task detail response");
    await expect(detailPane).not.toContainText("Main core task detail response");

    await expect(
      tasksPage.locator(
        'caffold-task-detail-summary [data-task-action="open-new"]',
      ),
    ).toHaveCount(0);
    const detailHeaderHeight = await managedHeader.evaluate(
      (element) => element.getBoundingClientRect().height,
    );
    expect(detailHeaderHeight).toBeCloseTo(homeHeaderHeight, 1);

    await actionsButton.click();
    await managedHeader.getByRole("button", { name: "New Task" }).click();
    await expect(page).toHaveURL("/tasks/new?cwd=src");
    await expect(listPane).toBeVisible();
    await expect(detailPane.locator(".task-new-form")).toBeVisible();
    await expect(resizer).toHaveAttribute("aria-valuenow", "304");
    const newTaskHeaderHeight = await managedHeader.evaluate(
      (element) => element.getBoundingClientRect().height,
    );
    expect(newTaskHeaderHeight).toBeCloseTo(homeHeaderHeight, 1);
    await captureReviewScreenshot(page, testInfo, "tasks-master-detail-new");
  } else {
    await expect(listPane).toBeVisible();
    await expect(detailPane).toBeHidden();
    await expect(resizer).toBeHidden();

    await tasksPage.locator('.task-row[data-task-id="thread_main_root"]').click();
    await expect(page).toHaveURL("/tasks/thread_main_root");
    await expect(listPane).toBeHidden();
    await expect(detailPane).toBeVisible();
    await expect(detailPane).toContainText("Main root task detail response");
    await captureReviewScreenshot(page, testInfo, "tasks-single-pane-detail");

    await page.locator("caffold-task-workspace .task-workspace-back").click();
    await expect(page).toHaveURL("/");
    await expect(listPane).toBeVisible();
    await expect(detailPane).toBeHidden();
  }
});

test("keeps the list title whole beside the corner toggle and header actions in the narrowest navigation pane", { tag: "@foldable" }, async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    window.localStorage.setItem("caffold:pane-width:task-workspace", "280");
  });
  await installEventSourceMock(page);
  await mockAgentModels(page);
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection([
        initialNavigatorTask("thread-narrow-pane", "Narrow pane"),
      ])),
    }),
  );

  await page.goto("/tasks");
  const header = page.locator(
    "caffold-task-navigator .task-list-primary-header",
  );
  await expect(header.getByRole("button", { name: "Switch conversation" }))
    .toBeVisible();

  const measure = () => header.evaluate((element) => {
    const title = element.querySelector(".task-list-title");
    const actions = [
      ...element.querySelectorAll(
        "caffold-conversation-switcher-button, .task-list-header-action",
      ),
    ].map((action) => action.getBoundingClientRect());
    return {
      paneWidth: element
        .getRootNode()
        .host.closest(".task-workspace-master-pane")
        .getBoundingClientRect().width,
      paneRight: element
        .getRootNode()
        .host.closest(".task-workspace-master-pane")
        .getBoundingClientRect().right,
      actionCount: actions.length,
      titleText: title.textContent,
      titleClipped: title.scrollWidth > title.clientWidth,
      titleLeft: title.getBoundingClientRect().left,
      titleRight: title.getBoundingClientRect().right,
      firstActionLeft: actions[0].left,
      lastActionRight: actions.at(-1).right,
      headerRight: element.getBoundingClientRect().right,
    };
  });

  const toggle = page.locator("caffold-task-workspace .task-workspace-side-pane-toggle");
  const expectWholeTitle = async () => {
    const layout = await measure();
    expect(layout.paneWidth).toBeLessThanOrEqual(281);
    expect(layout.actionCount).toBe(2);
    expect(layout.titleText).toBe("Tasks");
    expect(layout.titleClipped).toBe(false);
    expect(layout.titleRight).toBeLessThanOrEqual(layout.firstActionLeft);
    expect(layout.lastActionRight).toBeLessThanOrEqual(layout.headerRight);
    expect(layout.headerRight).toBeLessThanOrEqual(layout.paneRight);
    await expect(toggle).toBeVisible();
    const toggleBox = await toggle.boundingBox();
    expect(layout.titleLeft).toBeGreaterThanOrEqual(toggleBox.x + toggleBox.width);
  };

  await expectWholeTitle();
  await captureReviewScreenshot(page, testInfo, "task-navigator-narrowest-header");

  // The largest interface size still fits the title beside the toggle and the
  // actions.
  await page.evaluate(() => {
    window.localStorage.setItem(
      "caffold:settings",
      JSON.stringify({ interfaceScalePercent: 120 }),
    );
  });
  await page.reload();
  await expect(header.getByRole("button", { name: "Switch conversation" }))
    .toBeVisible();
  expect(
    await page.evaluate(() => getComputedStyle(document.documentElement).fontSize),
  ).toBe("20.4px");
  await expectWholeTitle();
  await captureReviewScreenshot(page, testInfo, "task-navigator-narrowest-header-scaled");
});

test("switches Tasks to master-detail at the Fold8 landscape boundary", { tag: "@all-viewports" }, async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.EventSource = class MockEventSource {
      addEventListener() {}

      close() {}
    };
  });
  await mockAgentModels(page);
  const now = 1_767_300_000_000;
  const task = {
    id: "thread-fold8-boundary",
    taskId: "thread-fold8-boundary",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Fold8 landscape task",
    preview: "Fold8 landscape task preview",
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    createdMs: now,
    updatedMs: now,
    recencyMs: now,
    lastEventSummary: "Fold8 landscape task summary",
  };

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection([task])),
    }),
  );
  await page.route("**/api/tasks/thread-fold8-boundary", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        revision: 1,
        taskId: task.taskId,
        task,
        model: "gpt-test",
        reasoningEffort: "medium",
        permissionMode: "askForApproval",
        events: [],
        eventsPage: { nextCursor: null },
        eventsRange: { from: null, to: null },
        pendingApprovals: [],
      }),
    }),
  );

  await page.setViewportSize({ width: 899, height: 704 });
  await page.goto(`/tasks/${task.taskId}`);
  const tasksPage = page.locator("caffold-task-workspace");
  const listPane = tasksPage.locator(".task-workspace-master-pane");
  const detailPane = tasksPage.locator(".tasks-detail-pane");
  const resizer = tasksPage.locator(".task-workspace-master-detail > caffold-pane-resizer");
  await expect(listPane).toBeHidden();
  await expect(detailPane).toBeVisible();
  await expect(resizer).toBeHidden();

  await page.setViewportSize({ width: 900, height: 704 });
  await expect(listPane).toBeVisible();
  await expect(detailPane).toBeVisible();
  await expect(resizer).toBeVisible();
  const layout = await tasksPage.evaluate((element) => {
    // The workspace draws in its own root, and the Tasks page in its.
    const root = element.shadowRoot;
    const list = root
      .querySelector(".task-workspace-master-pane")
      .getBoundingClientRect();
    const detail = root
      .querySelector("caffold-tasks-page")
      .shadowRoot.querySelector(".tasks-detail-pane")
      .getBoundingClientRect();
    return {
      detailWidth: detail.width,
      listWidth: list.width,
      overflow: element.scrollWidth > element.clientWidth,
    };
  });
  expect(layout.overflow).toBe(false);
  expect(layout.listWidth).toBeGreaterThanOrEqual(280);
  expect(layout.detailWidth).toBeGreaterThanOrEqual(520);
});

test("keeps the Tasks list DOM stable while opening a managed task", { tag: "@server-changes" }, async ({ page }) => {
  await installEventSourceMock(page, {
    sourceKey: "__taskListEventSource",
    autoOpen: true,
  });
  await mockAgentModels(page);

  const now = 1_767_300_000_000;
  const tasks = [
    {
      id: "thread_dom_stability",
      taskId: "thread_dom_stability",
      ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
      title: "DOM stability task",
      preview: "DOM stability task preview",
      cwd: "src",
      cwdPath: "src",
      relativeCwd: "",
      worktree: null,
      createdMs: now,
      updatedMs: now + 200,
      recencyMs: now + 200,
      lastEventSummary: "DOM stability task summary",
      unseen: true,
    },
    {
      id: "thread_dom_sibling",
      taskId: "thread_dom_sibling",
      ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
      title: "DOM sibling task",
      preview: "DOM sibling task preview",
      cwd: "src",
      cwdPath: "src",
      relativeCwd: "",
      worktree: null,
      createdMs: now,
      updatedMs: now + 100,
      recencyMs: now + 100,
      lastEventSummary: "DOM sibling task summary",
      unseen: false,
    },
  ];
  let seenRequests = 0;
  const selectedTask = { ...tasks[0], unseen: false };
  const selectedDetail = {
    taskId: selectedTask.taskId,
    syncState: "ready",
    revision: 1,
    eventRevision: 1,
    task: tasks[0],
    events: [
      {
        id: "event_dom_stability",
        taskId: selectedTask.taskId,
        type: "assistant_message",
        summary: "Assistant response",
        payload: { text: "DOM stability detail response" },
        position: { anchorMs: selectedTask.updatedMs, index: 0 },
      },
    ],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  };

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection(tasks)),
    }),
  );
  await page.route(/\/api\/tasks\/thread_dom_stability\/seen$/, (route) => {
    seenRequests += 1;
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ ...tasks[0], unseen: false }),
    });
  });
  await page.route(/\/api\/tasks\/thread_dom_stability(?:\?|$)/, async (route) => {
    await page.evaluate((updatedTask) => {
      window.__taskListEventSource.emit("task-updated", updatedTask);
    }, activeListTask(selectedTask));
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(selectedDetail),
    });
  });

  await page.goto("/tasks");
  const tasksPage = page.locator("caffold-task-workspace");
  const target = tasksPage.locator(
    '.task-row[data-task-id="thread_dom_stability"]',
  );
  await expect(target.locator(".task-unseen-complete")).toBeVisible();
  await target.evaluate((row, scroller) => {
    // The row draws in its own root; its item and list are its Section's.
    const item = row.getRootNode().host.closest("li");
    row.dataset.domProbe = "preserved";
    item.dataset.domProbe = "preserved";
    window.__taskListDomProbe = {
      scroller,
      list: item.closest(".task-list"),
      item,
      row,
    };
  }, await page.locator("caffold-task-navigator").evaluateHandle(
    (navigator) => navigator.shadowRoot.querySelector(".task-list-scroll"),
  ));

  await target.click();
  await page.evaluate((updatedTask) => {
    window.__taskListEventSource.emit("task-updated", updatedTask);
  }, activeListTask(selectedTask));
  await emitTaskDetailBootstrap(page, selectedDetail);
  await expect(page).toHaveURL("/tasks/thread_dom_stability");
  await expect(tasksPage.locator(".tasks-detail-pane")).toContainText(
    "DOM stability detail response",
  );

  const result = await target.evaluate((row, scroller) => {
    const item = row.getRootNode().host.closest("li");
    const probe = window.__taskListDomProbe;
    return {
      scrollerPreserved: probe.scroller === scroller,
      listPreserved: probe.list === item.closest(".task-list"),
      itemPreserved: probe.item === item,
      rowPreserved: probe.row === row,
      itemStatePreserved: item.dataset.domProbe,
      rowStatePreserved: row.dataset.domProbe,
      selected: row.getAttribute("aria-current"),
      unseenIndicatorCount: row.querySelectorAll(".task-unseen-complete").length,
    };
  }, await page.locator("caffold-task-navigator").evaluateHandle(
    (navigator) => navigator.shadowRoot.querySelector(".task-list-scroll"),
  ));
  expect({ ...result, seenRequests }).toEqual({
    scrollerPreserved: true,
    listPreserved: true,
    itemPreserved: true,
    rowPreserved: true,
    itemStatePreserved: "preserved",
    rowStatePreserved: "preserved",
    selected: "true",
    unseenIndicatorCount: 0,
    seenRequests: 1,
  });
});

test("keeps a seen Task seen when a list read taken before the seen mark answers after it", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page, {
    sourceKey: "__taskListEventSource",
    autoOpen: true,
  });
  await mockAgentModels(page);
  const now = 1_767_300_000_000;
  const listedTask = (taskId, title, recencyMs, unseen) => ({
    id: taskId,
    taskId,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title,
    preview: `${title} preview`,
    cwd: "src",
    cwdPath: "src",
    relativeCwd: "",
    worktree: null,
    createdMs: now,
    updatedMs: recencyMs,
    recencyMs,
    lastCompletedMs: recencyMs,
    lastEventSummary: `${title} summary`,
    unseen,
  });
  const tasks = [
    listedTask("thread_seen_finished", "Finished task", now + 200, true),
    listedTask("thread_seen_other", "Other task", now + 100, false),
  ];
  // Each read answers with the list as it stood when the read arrived.
  let holding = false;
  const heldReads = [];
  await page.route(/\/api\/tasks(?:\?|$)/, async (route) => {
    const body = JSON.stringify(activeTaskProjection(tasks));
    if (holding) {
      await new Promise((release) => heldReads.push(release));
    }
    return route.fulfill({ contentType: "application/json", body });
  });
  await page.route(/\/api\/tasks\/thread_seen_finished\/seen$/, (route) =>
    route.fulfill({ json: { ...tasks[0], unseen: false } }),
  );
  await page.route(/\/api\/tasks\/(thread_seen_finished|thread_seen_other)(?:\?|$)/, (route) => {
    const taskId = new URL(route.request().url()).pathname.split("/").at(-1);
    return route.fulfill({
      json: {
        taskId,
        syncState: "ready",
        revision: 1,
        eventRevision: 1,
        task: tasks.find((task) => task.taskId === taskId),
        events: [],
        eventsPage: { nextCursor: null },
        eventsRange: { from: null, to: null },
        pendingApprovals: [],
      },
    });
  });

  await page.goto("/tasks/thread_seen_finished");
  await expect(page.locator("caffold-task-detail")).toBeVisible();
  const finished = page.locator('.task-row[data-task-id="thread_seen_finished"]');
  await expect(finished).toBeVisible();

  holding = true;
  await page.evaluate(() => {
    window.__taskListEventSource.emit("task-list-refresh", {});
  });
  await expect.poll(() => heldReads.length).toBe(1);
  tasks[0].unseen = false;
  await page.evaluate((updated) => {
    window.__taskListEventSource.emit("task-updated", updated);
  }, activeListTask(tasks[0]));
  await page.locator('.task-row[data-task-id="thread_seen_other"]').click();
  await expect(page).toHaveURL("/tasks/thread_seen_other");

  heldReads[0]();
  await expect.poll(() => heldReads.length).toBe(2);
  await expect(finished.locator(".task-unseen-complete")).toHaveCount(0);
  holding = false;
  heldReads[1]();
});

test("keeps a Task placed while a list read taken before it is in flight", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page, {
    sourceKey: "__taskListEventSource",
    autoOpen: true,
  });
  await mockAgentModels(page);
  const existing = initialNavigatorTask("thread_placed_existing", "Existing Task");
  const placed = initialNavigatorTask(
    "thread_placed_elsewhere",
    "Task created on another device",
  );
  const stored = [existing];
  // Each read answers with the list as it stood when the read arrived.
  let holding = false;
  const heldReads = [];
  await page.route(/\/api\/tasks(?:\?|$)/, async (route) => {
    const body = JSON.stringify(activeTaskProjection(stored));
    if (holding) {
      await new Promise((release) => heldReads.push(release));
    }
    return route.fulfill({ contentType: "application/json", body });
  });

  await page.goto("/tasks");
  await expect(
    page.locator(`.task-row[data-task-id="${existing.taskId}"]`),
  ).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => Boolean(window.__taskListEventSource)))
    .toBe(true);
  const placedRow = page.locator(
    `.task-row[data-task-id="${placed.taskId}"]`,
  );

  holding = true;
  // Another Task's turn ended.
  await page.evaluate(() => {
    window.__taskListEventSource.emit("task-list-refresh", {});
  });
  await expect.poll(() => heldReads.length).toBe(1);
  stored.unshift(placed);
  await page.evaluate(
    ({ task, placement }) => {
      window.__taskListEventSource.emit("task-placed-at-top", {
        task,
        placement,
      });
    },
    {
      task: activeListTask(placed),
      placement: {
        section: {
          id: "fixture-section-1",
          name: "frontend/tests/e2e/fixtures/home",
          repository: false,
        },
        beforeTaskId: existing.taskId,
        beforeSectionId: null,
      },
    },
  );
  await expect(placedRow).toBeVisible();

  heldReads[0]();
  await expect.poll(() => heldReads.length).toBe(2);
  await expect(placedRow).toBeVisible();
  holding = false;
  heldReads[1]();
  await expect(placedRow).toBeVisible();
});

test("shows a pin stored while a list read taken before it is in flight", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page, {
    sourceKey: "__taskListEventSource",
    autoOpen: true,
  });
  await mockAgentModels(page);
  const other = initialNavigatorTask("thread_pin_other", "Other Task");
  const target = initialNavigatorTask(
    "thread_pin_elsewhere",
    "Task pinned on another device",
  );
  let pinned = false;
  const storedList = () =>
    pinned
      ? {
          ...activeTaskProjection([other]),
          pinned: [
            { sectionId: "fixture-section-1", task: activeListTask(target) },
          ],
        }
      : activeTaskProjection([target, other]);
  // Each read answers with the list as it stood when the read arrived.
  let holding = false;
  const heldReads = [];
  await page.route(/\/api\/tasks(?:\?|$)/, async (route) => {
    const body = JSON.stringify(storedList());
    if (holding) {
      await new Promise((release) => heldReads.push(release));
    }
    return route.fulfill({ contentType: "application/json", body });
  });

  await page.goto("/tasks");
  await expect(
    page.locator(`.task-row[data-task-id="${target.taskId}"]`),
  ).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => Boolean(window.__taskListEventSource)))
    .toBe(true);
  const pinnedRow = page.locator(
    `caffold-active-task-list .task-repository-group[data-task-pinned] .task-row[data-task-id="${target.taskId}"]`,
  );
  await expect(pinnedRow).toHaveCount(0);

  holding = true;
  // Another Task's turn ended.
  await page.evaluate(() => {
    window.__taskListEventSource.emit("task-list-refresh", {});
  });
  await expect.poll(() => heldReads.length).toBe(1);
  pinned = true;
  await page.evaluate(() => {
    window.__taskListEventSource.emit("task-list-refresh", {});
  });

  heldReads[0]();
  await expect.poll(() => heldReads.length).toBe(2);
  holding = false;
  heldReads[1]();
  await expect(pinnedRow).toBeVisible();
});

test("keeps an archived Task out when a list read taken before the archive answers", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page, {
    sourceKey: "__taskListEventSource",
    autoOpen: true,
  });
  await mockAgentModels(page);
  const kept = initialNavigatorTask("thread_archive_kept", "Kept Task");
  const archived = initialNavigatorTask(
    "thread_archive_elsewhere",
    "Task archived on another device",
  );
  let stored = [archived, kept];
  // Each read answers with the list as it stood when the read arrived.
  let holding = false;
  const heldReads = [];
  await page.route(/\/api\/tasks(?:\?|$)/, async (route) => {
    const body = JSON.stringify(activeTaskProjection(stored));
    if (holding) {
      await new Promise((release) => heldReads.push(release));
    }
    return route.fulfill({ contentType: "application/json", body });
  });
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, (route) =>
    route.fulfill({ json: { tasks: [], nextCursor: null } }),
  );

  await page.goto("/tasks");
  const archivedRow = page.locator(
    `.task-row[data-task-id="${archived.taskId}"]`,
  );
  await expect(archivedRow).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => Boolean(window.__taskListEventSource)))
    .toBe(true);

  holding = true;
  // Another Task's turn ended.
  await page.evaluate(() => {
    window.__taskListEventSource.emit("task-list-refresh", {});
  });
  await expect.poll(() => heldReads.length).toBe(1);
  stored = [kept];
  await page.evaluate((taskId) => {
    window.__taskListEventSource.emit("task-removed", {
      taskId,
      reason: "archived",
    });
  }, archived.taskId);
  await expect(archivedRow).toHaveCount(0);

  heldReads[0]();
  await expect.poll(() => heldReads.length).toBe(2);
  await expect(archivedRow).toHaveCount(0);
  holding = false;
  heldReads[1]();
  await expect(archivedRow).toHaveCount(0);
});

test("brings the Archived section in once the first Task archived elsewhere is read", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page, {
    sourceKey: "__taskListEventSource",
    autoOpen: true,
  });
  await mockAgentModels(page);
  const kept = initialNavigatorTask("thread_first_archive_kept", "Kept Task");
  const archived = initialNavigatorTask(
    "thread_first_archive",
    "First Task archived on another device",
  );
  let activeTasks = [archived, kept];
  let archivedTasks = [];
  const refreshStarted = deferred();
  const refreshRelease = deferred();
  let archivedReads = 0;
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection(activeTasks) }),
  );
  await page.route(/\/api\/tasks\/archived(?:\?|$)/, async (route) => {
    archivedReads += 1;
    if (archivedReads > 1) {
      refreshStarted.resolve();
      await refreshRelease.promise;
    }
    return route.fulfill({
      json: { tasks: archivedTasks.map(archivedListTask), nextCursor: null },
    });
  });

  await page.goto("/tasks");
  const navigator = page.locator("caffold-task-navigator");
  const archivedList = navigator.locator("caffold-archived-task-list");
  const activeRow = navigator.locator(
    `.task-row[data-task-id="${archived.taskId}"]`,
  );
  await expect(activeRow).toBeVisible();
  await expect
    .poll(() => archivedList.evaluate((list) => list.initialRequestSettled))
    .toBe(true);
  await expect(archivedList).toBeHidden();
  await expect
    .poll(() => page.evaluate(() => Boolean(window.__taskListEventSource)))
    .toBe(true);

  activeTasks = [kept];
  archivedTasks = [archived];
  await page.evaluate((taskId) => {
    window.__taskListEventSource.emit("task-removed", {
      taskId,
      reason: "archived",
    });
  }, archived.taskId);
  await refreshStarted.promise;
  await expect(activeRow).toHaveCount(0);
  await expect(archivedList).toBeHidden();
  await expect(navigator.getByText("Loading...", { exact: true })).toHaveCount(0);

  refreshRelease.resolve();
  const archivedSection = navigator.locator(
    '.task-list-section[data-task-section="archived"]',
  );
  await expect(
    archivedSection.locator(`.task-archived-row[data-task-id="${archived.taskId}"]`),
  ).toBeVisible();
  await expect(archivedSection.locator(".task-archived-row")).toHaveCount(1);
});

test("patches Task rows in place without reordering and preserves a running spinner", { tag: "@server-changes" }, async ({
  page,
}) => {
  await installEventSourceMock(page, {
    registryKey: "__taskDomEventSources",
    autoOpen: true,
  });
  await mockAgentModels(page);

  const now = 1_767_300_000_000;
  const worktree = {
    rootPath: "worktrees/spinner-stability/caffold",
    repositoryRootPath: "Workspace/rust/caffold",
    branch: "fix/task-navigator-spinner-stability",
    headSha: "1111111111111111111111111111111111111111",
    relativeCwd: "",
    linked: false,
  };
  const runningTask = {
    id: "thread_spinner_stability",
    taskId: "thread_spinner_stability",
    ...canonicalTaskState("active", {
      turnId: "turn_spinner_stability",
      startedAtMs: now,
      latestTurnStatus: "inProgress",
    }),
    title: "Spinner stability",
    preview: "Spinner stability preview",
    cwd: worktree.rootPath,
    cwdPath: worktree.rootPath,
    relativeCwd: "",
    worktree,
    createdMs: now,
    updatedMs: now + 100,
    recencyMs: now + 100,
    lastEventSummary: "Running",
    unseen: false,
  };
  const siblingTask = {
    id: "thread_spinner_sibling",
    taskId: "thread_spinner_sibling",
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title: "Spinner sibling",
    preview: "Spinner sibling preview",
    cwd: worktree.rootPath,
    cwdPath: worktree.rootPath,
    relativeCwd: "",
    worktree: { ...worktree, linked: true },
    createdMs: now,
    updatedMs: now + 200,
    recencyMs: now + 200,
    lastCompletedMs: now + 200,
    lastEventSummary: "Completed",
    unseen: false,
  };
  const tasks = [siblingTask, runningTask];

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection(tasks)),
    }),
  );
  await page.route(/\/api\/tasks\/thread_spinner_stability(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        revision: 1,
        eventRevision: 1,
        taskId: runningTask.taskId,
        syncState: "ready",
        task: runningTask,
        events: [],
        eventsPage: { nextCursor: null },
        eventsRange: { from: null, to: null },
        pendingApprovals: [],
      }),
    }),
  );

  await page.goto("/tasks/thread_spinner_stability");
  await emitTaskDetailBootstrap(page, {
    revision: 1,
    eventRevision: 1,
    taskId: runningTask.taskId,
    syncState: "ready",
    task: runningTask,
    events: [],
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  });

  const tasksPage = page.locator("caffold-task-workspace");
  const target = tasksPage.locator(
    '.task-row[data-task-id="thread_spinner_stability"]',
  );
  await expect(target.locator(".task-status-spinner")).toHaveCount(1);
  await target.evaluate((row) => {
    // The row draws in its own root, and its status chip in another.
    const item = row.getRootNode().host.closest("li");
    const chip = row.querySelector("caffold-conversation-status-chip");
    const records = [];
    const observer = new MutationObserver((mutations) => records.push(...mutations));
    for (const node of [item, row.getRootNode(), chip.shadowRoot]) {
      observer.observe(node, {
        attributes: true,
        characterData: true,
        childList: true,
        subtree: true,
      });
    }
    window.__taskDomProbe = {
      item,
      row,
      spinner: chip.shadowRoot.querySelector(".task-status-spinner"),
      observer,
      records,
    };
  });

  await page.evaluate(({ task, row }) => {
    const detailSource = window.__taskDomEventSources.find(
      ({ url }) =>
        url.includes("/api/tasks/thread_spinner_stability/stream"),
    );
    const listSource = window.__taskDomEventSources.find(({ url }) =>
      url.includes("/api/tasks/stream"),
    );
    detailSource.emit("task-sync", {
      taskId: task.taskId,
      revision: 2,
      detail: {
        revision: 2,
        eventRevision: 2,
        taskId: task.taskId,
        syncState: "ready",
        task,
        events: [],
        eventsPage: { nextCursor: null },
        eventsRange: { from: null, to: null },
        pendingApprovals: [],
      },
      reason: "canonical-repeat",
    });
    listSource.emit("task-updated", row);
  }, { task: runningTask, row: activeListTask(runningTask) });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));

  expect(
    await target.evaluate((row) => {
      return {
        itemPreserved: window.__taskDomProbe.item === row.getRootNode().host.closest("li"),
        mutationCount: window.__taskDomProbe.records.length,
        rowPreserved: window.__taskDomProbe.row === row,
        spinnerPreserved:
          window.__taskDomProbe.spinner ===
          row
            .querySelector("caffold-conversation-status-chip")
            .shadowRoot.querySelector(".task-status-spinner"),
      };
    }),
  ).toEqual({
    itemPreserved: true,
    mutationCount: 0,
    rowPreserved: true,
    spinnerPreserved: true,
  });

  await page.evaluate((task) => {
    const listSource = window.__taskDomEventSources.find(({ url }) =>
      url.includes("/api/tasks/stream"),
    );
    listSource.emit("task-updated", {
      ...task,
      title: "Updated sibling",
    });
  }, activeListTask(siblingTask));
  await expect(
    tasksPage.locator(
      '.task-row[data-task-id="thread_spinner_sibling"] .task-row-title',
    ),
  ).toHaveText("Updated sibling");
  expect(
    await target.evaluate((row) => {
      return {
        rowPreserved: window.__taskDomProbe.row === row,
        spinnerPreserved:
          window.__taskDomProbe.spinner ===
          row
            .querySelector("caffold-conversation-status-chip")
            .shadowRoot.querySelector(".task-status-spinner"),
      };
    }),
  ).toEqual({ rowPreserved: true, spinnerPreserved: true });

  const updatedRunningTask = {
    ...runningTask,
    title: "Updated spinner stability",
    worktree: { ...worktree, linked: true },
    updatedMs: now + 300,
    recencyMs: now + 300,
  };
  await page.evaluate((task) => {
    const listSource = window.__taskDomEventSources.find(({ url }) =>
      url.includes("/api/tasks/stream"),
    );
    listSource.emit("task-updated", task);
  }, activeListTask(updatedRunningTask));
  await expect(target).toHaveAttribute("title", "Updated spinner stability");
  await expect(target.locator(".task-row-worktree")).toHaveCount(1);
  await expect(
    tasksPage.locator('.task-list .task-row[data-task-id]').first(),
  ).toHaveAttribute("data-task-id", "thread_spinner_sibling");
  expect(
    await target.evaluate((row) => {
      return {
        rowPreserved: window.__taskDomProbe.row === row,
        spinnerPreserved:
          window.__taskDomProbe.spinner ===
          row
            .querySelector("caffold-conversation-status-chip")
            .shadowRoot.querySelector(".task-status-spinner"),
      };
    }),
  ).toEqual({ rowPreserved: true, spinnerPreserved: true });

  const idleTask = {
    ...updatedRunningTask,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    lastCompletedMs: now + 400,
    unseen: true,
  };
  await page.evaluate((task) => {
    const listSource = window.__taskDomEventSources.find(({ url }) =>
      url.includes("/api/tasks/stream"),
    );
    listSource.emit("task-updated", task);
  }, activeListTask(idleTask));
  await expect(target).toHaveAttribute("data-task-status", "idle");
  await expect(target).not.toHaveAttribute("aria-busy", "true");
  await expect(target.locator(".task-status-spinner")).toHaveCount(0);
  await expect(target.locator(".task-unseen-complete")).toHaveCount(0);
  expect(
    await target.evaluate((row) => {
      window.__taskDomProbe.observer.disconnect();
      return window.__taskDomProbe.row === row;
    }),
  ).toBe(true);
});

test("groups Tasks by repository without worktree accordions", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  await installEventSourceMock(page, {
    sourceKey: "__taskListEventSource",
    autoOpen: true,
  });
  await mockAgentModels(page);
  const now = 1_767_300_000_000;
  const task = (taskId, title, worktree, updatedMs) => ({
    id: taskId,
    taskId,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title,
    preview: `${title} preview`,
    cwd: worktree?.rootPath ?? "notes",
    cwdPath: worktree?.rootPath ?? "notes",
    relativeCwd: "",
    worktree,
    createdMs: now,
    updatedMs,
    recencyMs: updatedMs,
    lastEventSummary: `${title} summary`,
  });
  const tasks = [
    task(
      "thread_gluesql_feature",
      "Feature review",
      {
        rootPath: "worktrees/feature/gluesql",
        repositoryRootPath: "Workspace/rust/gluesql",
        branch: "feature/review",
        headSha: "2222222222222222222222222222222222222222",
        relativeCwd: "",
        linked: true,
      },
      now + 400,
    ),
    task(
      "thread_gluesql_main",
      "Main review",
      {
        rootPath: "Workspace/rust/gluesql",
        repositoryRootPath: "Workspace/rust/gluesql",
        branch: "main",
        headSha: "1111111111111111111111111111111111111111",
        relativeCwd: "",
        linked: false,
      },
      now + 300,
    ),
    task(
      "thread_caffold",
      "Caffold review",
      {
        rootPath: "Workspace/rust/codger",
        repositoryRootPath: "Workspace/rust/codger",
        branch: "main",
        headSha: "3333333333333333333333333333333333333333",
        relativeCwd: "",
        linked: false,
      },
      now + 200,
    ),
    task("thread_notes", "Notes task", null, now + 100),
  ];
  const detailEvents = [];

  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(activeTaskProjection(tasks)),
    }),
  );
  await page.route(/\/api\/tasks\/thread_gluesql_feature(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        task: tasks[0],
        events: detailEvents,
        eventsPage: { nextCursor: null },
        eventsRange: { from: null, to: null },
        pendingApprovals: [],
      }),
    }),
  );

  await page.goto("/tasks");
  const tasksPage = page.locator("caffold-task-workspace");
  const groups = tasksPage.locator(".task-repository-group");
  await expect(tasksPage.locator("caffold-tasks-page")).toHaveAttribute(
    "data-tasks-view",
    "home",
  );
  await expect(
    page.locator(
      'caffold-task-workspace .task-workspace-navigation [data-workspace-mode="settings"] svg',
    ),
  ).toBeVisible();
  await expect(groups).toHaveCount(3);
  await expect(groups.nth(0).locator(".task-repository-header")).toContainText("gluesql");
  await expect(groups.nth(0).locator(".task-row")).toHaveCount(2);
  await expect(groups.nth(1).locator(".task-repository-header")).toContainText("codger");
  await expect(groups.nth(2).locator(".task-repository-header")).toContainText("notes");
  await expect(tasksPage.locator('[data-task-action="toggle-task-group"]')).toHaveCount(0);
  await expect(
    groups.nth(0).locator('.task-row[data-task-id="thread_gluesql_feature"] .task-row-worktree'),
  ).toHaveCount(1);
  const featureTask = groups.nth(0).locator(
    '.task-row[data-task-id="thread_gluesql_feature"]',
  );
  await expect(featureTask).toHaveAttribute("data-task-status", "idle");
  await expect(featureTask.locator(".task-status-spinner")).toHaveCount(0);

  await page.evaluate(() => {
    window.__taskListEventSource.emit("task-event", {
      taskId: "thread_gluesql_feature",
      revision: 2,
      event: {
        id: "live-running",
        taskId: "thread_gluesql_feature",
        type: "thread_status_changed",
        payload: { status: "running" },
        position: { anchorMs: Date.now(), index: 0 },
      },
    });
  });
  await expect(featureTask).toHaveAttribute("data-task-status", "idle");
  await expect(featureTask.locator(".task-status-spinner")).toHaveCount(0);

  tasks[0] = {
    ...tasks[0],
    ...canonicalTaskState("active", {
      turnId: "turn_elsewhere",
      startedAtMs: now + 500,
      latestTurnStatus: "inProgress",
    }),
  };
  await page.evaluate((task) => {
    window.__taskListEventSource.emit("task-sync", {
      taskId: task.taskId,
      revision: 3,
      task,
    });
  }, activeListTask(tasks[0]));
  await expect(featureTask).toHaveAttribute("data-task-status", "running");
  await expect(featureTask.locator(".task-status-spinner")).toBeVisible();

  detailEvents.push(
    {
      id: "external-user",
      taskId: "thread_gluesql_feature",
      type: "user_message",
      summary: "User prompt",
      payload: { text: "Continue this task from Codex desktop" },
      position: { anchorMs: now + 500, index: 0 },
    },
    {
      id: "external-reasoning",
      taskId: "thread_gluesql_feature",
      type: "reasoning",
      summary: "Reasoning",
      payload: { summary: [], content: [] },
      position: { anchorMs: now + 750, index: 0 },
    },
  );
  await page.evaluate(() => {
    window.__taskListEventSource.emit("task-event", {
      taskId: "thread_gluesql_feature",
      revision: 4,
      event: {
        id: "live-idle",
        taskId: "thread_gluesql_feature",
        type: "thread_status_changed",
        payload: { status: "idle" },
        position: { anchorMs: Date.now(), index: 0 },
      },
    });
  });
  await expect(featureTask).toHaveAttribute("data-task-status", "running");

  const idleTask = {
    ...tasks[0],
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    unseen: true,
  };
  await page.evaluate((task) => {
    window.__taskListEventSource.emit("task-sync", {
      taskId: task.taskId,
      revision: 5,
      task,
    });
  }, activeListTask(idleTask));
  await expect(featureTask).toHaveAttribute("data-task-status", "idle");
  await expect(featureTask.locator(".task-status-spinner")).toHaveCount(0);
  await expect(featureTask.locator(".task-unseen-complete")).toBeVisible();
  await expect(featureTask.locator(".task-row-time")).toHaveCount(0);
  await captureReviewScreenshot(page, testInfo, "tasks-completed-unseen");

  await featureTask.click();
  await emitTaskDetailBootstrap(page, {
    taskId: "thread_gluesql_feature",
    syncState: "ready",
    revision: 1,
    eventRevision: 1,
    task: tasks[0],
    events: detailEvents,
    eventsPage: { nextCursor: null },
    eventsRange: { from: null, to: null },
    pendingApprovals: [],
  });
  await expect(page).toHaveURL(/\/tasks\/thread_gluesql_feature$/);
  const externalActiveTurn = tasksPage.locator(
    '.task-turn-active[data-turn-id="implicit-0"]',
  );
  await expect(externalActiveTurn).toBeVisible();
  await expect(tasksPage.locator(".task-turn-active")).toHaveCount(1);
  await expect(externalActiveTurn.locator(".task-turn-active-state")).toHaveText(
    "Thinking",
  );
  await expect(featureTask.locator(".task-unseen-complete")).toHaveCount(0);

  if (testInfo.project.name !== "phone") {
    await tasksPage.getByRole("button", { name: "Task list actions" }).click();
    await tasksPage.getByRole("button", { name: "New Task", exact: true }).click();
    // The menu closed under the pointer; the Section headers below it rest.
    await page.mouse.move(0, 0);
    await expect(page).toHaveURL(
      "/tasks/new?cwd=Workspace%2Frust%2Fgluesql",
    );
  }

  await page.goto("/tasks");
  await expect(
    tasksPage.locator(
      '.task-row[data-task-id="thread_gluesql_feature"] .task-unseen-complete',
    ),
  ).toHaveCount(0);
  await expect(tasksPage.locator('.task-row .task-status-label')).toHaveCount(0);
  await expect(tasksPage.locator(".task-row-summary")).toHaveCount(0);

  const treeLayout = await groups.nth(0).evaluate((group) => {
    // The group is the list's; its header and rows are its Section's, and each
    // row draws in its own root.
    const sectionRoot = (item) =>
      item.querySelector("caffold-active-task-section").shadowRoot;
    const rowRoot = (item) =>
      item.querySelector("caffold-active-task-row").shadowRoot;
    const scroller = group.getRootNode().host.closest(".task-list-scroll");
    const section = sectionRoot(group);
    const header = section.querySelector(".task-repository-header");
    const headerIcon = header.querySelector(".task-repository-icon");
    const headerLabel = header.querySelector(".task-repository-label");
    const row = rowRoot(section).querySelector(".task-row");
    const rowTitle = row.querySelector(".task-row-title");
    const nextGroup = group.nextElementSibling;
    const lastRowTitle = rowRoot(
      section.querySelector(".task-list > li:last-child"),
    ).querySelector(".task-row-title");
    const nextHeaderLabel = sectionRoot(nextGroup).querySelector(
      ".task-repository-label",
    );
    return {
      bottomPadding: Number.parseFloat(getComputedStyle(scroller).paddingBottom),
      betweenGroupTextGap:
        nextHeaderLabel.getBoundingClientRect().top -
        lastRowTitle.getBoundingClientRect().bottom,
      headerBackground: getComputedStyle(header).backgroundColor,
      headerHeight: header.getBoundingClientRect().height,
      rootFontSize: Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      ),
      rowBorderBottom: getComputedStyle(row).borderBottomWidth,
      rowHeight: row.getBoundingClientRect().height,
      rowTitleInset:
        rowTitle.getBoundingClientRect().left - group.getBoundingClientRect().left,
      rowTitleOffsetFromIcon:
        rowTitle.getBoundingClientRect().left - headerIcon.getBoundingClientRect().left,
      titleIsIndentedPastIcon:
        rowTitle.getBoundingClientRect().left > headerIcon.getBoundingClientRect().left,
      withinGroupTextGap:
        rowTitle.getBoundingClientRect().top -
        headerLabel.getBoundingClientRect().bottom,
    };
  });
  expect(treeLayout.bottomPadding).toBeGreaterThanOrEqual(20);
  expect(treeLayout.headerBackground).toBe("rgba(0, 0, 0, 0)");
  expect(Math.abs(treeLayout.headerHeight - treeLayout.rowHeight)).toBeLessThanOrEqual(
    0.6,
  );
  expect(treeLayout.rowBorderBottom).toBe("0px");
  if (testInfo.project.name === "phone") {
    // A phone stands the Section's icon and its rows' titles on one edge line.
    expect(treeLayout.rowTitleOffsetFromIcon).toBeCloseTo(0, 1);
  } else {
    expect(treeLayout.rowTitleInset).toBeCloseTo(treeLayout.rootFontSize, 1);
    expect(treeLayout.rowTitleOffsetFromIcon).toBeGreaterThan(0);
    expect(treeLayout.rowTitleOffsetFromIcon).toBeLessThanOrEqual(5);
    expect(treeLayout.titleIsIndentedPastIcon).toBe(true);
  }
  expect(treeLayout.betweenGroupTextGap).toBeGreaterThan(
    treeLayout.withinGroupTextGap + treeLayout.rootFontSize * 0.5,
  );
  const secondGroupGap = await groups.nth(1).evaluate((group) =>
    Number.parseFloat(getComputedStyle(group).marginTop),
  );
  expect(secondGroupGap).toBeCloseTo(treeLayout.rootFontSize, 1);
  if (testInfo.project.name === "phone") {
    await expect(tasksPage.locator(".task-workspace-master-pane")).toBeVisible();
    await expect(tasksPage.locator(".tasks-detail-pane")).toBeHidden();
  }
  await stabilizeDynamicText(page);
  await captureReviewScreenshot(page, testInfo, "tasks-all-repository-groups");

  await page.evaluate(() => {
    window.__taskListEventSource.emit("task-removed", {
      taskId: "thread_notes",
      reason: "archived",
    });
  });
  await expect(
    tasksPage.locator('.task-row[data-task-id="thread_notes"]'),
  ).toHaveCount(0);
  await expect(groups).toHaveCount(3);
  await expect(groups.nth(2).locator(".task-repository-header")).toContainText("notes");
  await expect(groups.nth(2).locator(".task-row")).toHaveCount(0);
});
