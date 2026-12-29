import { expect, test } from "@playwright/test";
import {
  actionHintDialog,
  activateActionHint,
  activateActionHintIntoPopover,
  enterActionHints,
  popoverActionHintDialog,
} from "../support/action-hints.js";
import { installBrowserDefaults, mockCodexStatus } from "../support/browser-defaults.js";
import { waitForInitialRoute } from "../support/initial-route.js";
import {
  activeListTask,
  captureReviewScreenshot,
  canonicalTaskState,
  installEventSourceMock,
  mockAgentModels,
} from "../support/task-fixtures.js";

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
  await installEventSourceMock(page);
});

function task(taskId, title) {
  const now = Date.now();
  return activeListTask({
    taskId,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title,
    updatedMs: now,
    recencyMs: now,
  });
}

function projection(order, { recovery = [], secondSection = [] } = {}) {
  return {
    sections: [
      {
        id: "section-one",
        name: "/workspace/one",
        repository: false,
        tasks: order,
      },
      ...(secondSection.length
        ? [{
            id: "section-two",
            name: "/workspace/two",
            repository: false,
            tasks: secondSection,
          }]
        : []),
    ],
    unsectioned: recovery,
  };
}

function moveBefore(order, taskId, beforeTaskId) {
  const next = order.filter((item) => item.taskId !== taskId);
  const taskToMove = order.find((item) => item.taskId === taskId);
  const index = beforeTaskId
    ? next.findIndex((item) => item.taskId === beforeTaskId)
    : next.length;
  next.splice(index, 0, taskToMove);
  return next;
}

function moveSectionBefore(order, sectionId, beforeSectionId) {
  const next = order.filter((section) => section.id !== sectionId);
  const section = order.find((candidate) => candidate.id === sectionId);
  const index = beforeSectionId
    ? next.findIndex((candidate) => candidate.id === beforeSectionId)
    : next.length;
  next.splice(index, 0, section);
  return next;
}

async function threadOrder(page, sectionId = "section-one") {
  return page
    .locator(
      `caffold-active-task-list .task-repository-group[data-task-repository-key="${sectionId}"] > caffold-active-task-section > .task-list > li`,
    )
    .evaluateAll((rows) => rows.map((row) => row.dataset.taskId));
}

// The outlines Lucide's Menu and ArrowDownUp draw, as the test stand-in has them.
const MENU_PATHS = ["M4 5h16", "M4 12h16", "M4 19h16"];
const ARROW_DOWN_UP_PATHS = ["m3 16 4 4 4-4", "M7 20V4", "m21 8-4-4-4 4", "M17 4v16"];

async function iconPaths(button) {
  return await button
    .locator(":scope > .task-action-icon > path")
    .evaluateAll((paths) => paths.map((path) => path.getAttribute("d")));
}

async function enterReorderMode(page, mode = "Tasks") {
  await waitForInitialRoute(page);
  await page.locator("caffold-task-navigator .task-list-actions").click();
  await page.getByRole("button", { name: `Reorder ${mode}`, exact: true }).click();
}

async function activatePopoverActionHint(page, accessibleName) {
  const hint = popoverActionHintDialog(page);
  await expect(hint).toBeVisible();
  const badge = hint.getByLabel(accessibleName);
  await expect(badge).toBeVisible();
  const code = await badge.getAttribute("data-action-hint-code");
  expect(code).toMatch(/^[A-Z]+$/);
  await page.keyboard.type(code.toLowerCase());
  await expect(hint).toBeHidden();
}

async function sectionOrder(page) {
  return page
    .locator(
      "caffold-active-task-list .task-repository-group:not([data-task-recovery])",
    )
    .evaluateAll((groups) =>
      groups.map((group) => group.dataset.taskRepositoryKey)
    );
}

async function installSectionReorderFixture(page) {
  const state = {
    sections: [
      {
        id: "section-one",
        name: "/workspace/one",
        repository: false,
        tasks: [task("thread-one", "One")],
      },
      {
        id: "section-two",
        name: "/workspace/two",
        repository: false,
        tasks: [task("thread-two", "Two")],
      },
      {
        id: "section-three",
        name: "/workspace/three",
        repository: false,
        tasks: [task("thread-three", "Three")],
      },
    ],
    recovery: [{
      ...task("thread-recovery", "Recovery"),
      recovery: { reason: "threadMissing" },
    }],
    moves: [],
  };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        sections: state.sections,
        unsectioned: state.recovery,
      }),
    })
  );
  await page.route(/\/api\/tasks\/sections\/([^/?]+)\/reorder$/, (route) => {
    const sectionId = new URL(route.request().url()).pathname.split("/").at(-2);
    const body = route.request().postDataJSON();
    state.moves.push({ sectionId, ...body });
    state.sections = moveSectionBefore(
      state.sections,
      sectionId,
      body.beforeSectionId,
    );
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ sectionId, ...body, changed: true }),
    });
  });
  return state;
}

test("moves a Task and finishes reorder through Action Hints", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await mockAgentModels(page);
  let order = [
    task("thread-alpha", "Alpha"),
    task("thread-bravo", "Bravo"),
    task("thread-charlie", "Charlie"),
  ];
  const recovery = [{
    ...task("thread-recovery", "Recovery"),
    recovery: { reason: "threadMissing" },
  }];
  const moves = [];
  let releaseMove;
  const moveGate = new Promise((resolve) => {
    releaseMove = resolve;
  });
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      json: projection(order, { recovery }),
    })
  );
  await page.route(/\/api\/tasks\/([^/?]+)\/reorder$/, async (route) => {
    const taskId = new URL(route.request().url()).pathname.split("/").at(-2);
    const body = route.request().postDataJSON();
    moves.push({ taskId, ...body });
    await moveGate;
    order = moveBefore(order, taskId, body.beforeTaskId);
    await route.fulfill({
      json: { taskId, ...body, changed: true },
    });
  });

  await page.goto("/");
  const navigator = page.locator("caffold-task-navigator");
  await activateActionHintIntoPopover(page, "Task list actions");
  await expect(navigator.locator(".task-list-actions-popover")).toBeVisible();
  await activatePopoverActionHint(page, "Reorder Tasks");
  await expect(navigator).toHaveAttribute("data-reorder-mode", "tasks");

  let hint = await enterActionHints(page);
  await expect(
    hint.getByLabel(/ — Reorder Alpha\. Use Up and Down arrow keys to move\.$/),
  ).toBeVisible();
  await expect(
    hint.getByLabel(/ — Reorder Bravo\. Use Up and Down arrow keys to move\.$/),
  ).toBeVisible();
  await expect(
    hint.getByLabel(/ — Reorder Charlie\. Use Up and Down arrow keys to move\.$/),
  ).toBeVisible();
  await expect(hint.getByLabel(/ — Reorder Recovery\./)).toHaveCount(0);
  await expect(hint.getByLabel(/ — Finish reordering Tasks$/)).toBeVisible();
  await expect(hint.getByLabel(/ — Open task:/)).toHaveCount(0);
  await captureReviewScreenshot(
    page,
    testInfo,
    "tasks-reorder-action-hints",
  );
  await page.keyboard.press("Escape");

  await activateActionHint(
    page,
    "Reorder Bravo. Use Up and Down arrow keys to move.",
  );
  const bravoHandle = navigator.getByRole("button", {
    name: "Reorder Bravo. Use Up and Down arrow keys to move.",
  });
  await expect(bravoHandle).toBeFocused();
  await bravoHandle.press("ArrowUp");
  await expect.poll(() => moves).toEqual([
    { taskId: "thread-bravo", beforeTaskId: "thread-alpha" },
  ]);
  await expect(bravoHandle).toBeDisabled();
  await expect(navigator.evaluate((element) =>
    element.actionHintScope().targets.map((target) => target.label)
  )).resolves.toEqual(["Finish reordering Tasks"]);

  releaseMove();
  await expect.poll(() => threadOrder(page)).toEqual([
    "thread-bravo",
    "thread-alpha",
    "thread-charlie",
  ]);
  await expect(bravoHandle).toBeEnabled();
  await expect(bravoHandle).toBeFocused();
  await expect(navigator.locator(".task-reorder-announcement")).toContainText(
    "Bravo moved to position 1 of 3 in one.",
  );

  await activateActionHint(page, "Finish reordering Tasks");
  await expect(navigator).toHaveAttribute("data-reorder-mode", "none");
  await expect(navigator.locator(".task-reorder-handle")).toHaveCount(0);
  hint = await enterActionHints(page);
  await expect(hint.getByLabel(/ — Open task: Bravo$/)).toBeVisible();
  await expect(hint.getByLabel(/ — Finish reordering Tasks$/)).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test("moves a Section and finishes reorder through Action Hints", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const state = await installSectionReorderFixture(page);
  await page.goto("/");

  const navigator = page.locator("caffold-task-navigator");
  await activateActionHintIntoPopover(page, "Task list actions");
  await activatePopoverActionHint(page, "Reorder Sections");
  await expect(navigator).toHaveAttribute("data-reorder-mode", "sections");

  let hint = await enterActionHints(page);
  for (const label of ["one", "two", "three"]) {
    await expect(hint.getByLabel(new RegExp(` — Reorder ${label}$`))).toBeVisible();
  }
  await expect(hint.getByLabel(/ — Reorder Recovery$/)).toHaveCount(0);
  await expect(hint.getByLabel(/ — Finish reordering Sections$/)).toBeVisible();
  await expect(hint.getByLabel(/Use Up and Down arrow keys/)).toHaveCount(0);
  await captureReviewScreenshot(
    page,
    testInfo,
    "sections-reorder-action-hints",
  );
  await page.keyboard.press("Escape");

  await activateActionHint(page, "Reorder two");
  const twoHandle = navigator.getByRole("button", { name: "Reorder two" });
  await expect(twoHandle).toBeFocused();
  await twoHandle.press("ArrowUp");
  await expect.poll(() => state.moves).toEqual([
    { sectionId: "section-two", beforeSectionId: "section-one" },
  ]);
  await expect.poll(() => sectionOrder(page)).toEqual([
    "section-two",
    "section-one",
    "section-three",
  ]);
  await expect(twoHandle).toBeFocused();
  await expect(navigator.locator(".task-reorder-announcement")).toContainText(
    "Section two moved to position 1 of 3.",
  );

  await activateActionHint(page, "Finish reordering Sections");
  await expect(navigator).toHaveAttribute("data-reorder-mode", "none");
  await expect(navigator.locator(".section-reorder-handle")).toHaveCount(3);
  await expect(navigator.locator(".section-reorder-handle").first()).toBeHidden();
  const normalTargetLabels = await navigator.evaluate((element) =>
    element.actionHintScope().targets.map((target) => target.label)
  );
  expect(normalTargetLabels).toContain("New Task in two");
  expect(normalTargetLabels).not.toContain("Finish reordering Sections");
});

test("keeps each Section's fold through both reorder modes", { tag: "@server-steady" }, async ({
  page,
}) => {
  const state = await installSectionReorderFixture(page);
  state.sections[0].tasks[0].unseen = true;
  await page.addInitScript(() => {
    localStorage.setItem(
      "caffold:task-list-folded-groups",
      JSON.stringify(["section-one"]),
    );
  });
  await page.goto("/");
  const navigator = page.locator("caffold-task-navigator");
  const group = (id) =>
    navigator.locator(`.task-repository-group[data-task-repository-key="${id}"]`);
  const oneHeader = group("section-one").locator(".task-repository-select");
  const oneMark = group("section-one").locator(".task-repository-end > .task-unseen-complete");
  await expect(oneHeader).toHaveAttribute("aria-expanded", "false");
  await expect(group("section-one").locator(".task-row")).toBeHidden();
  await expect(oneMark).toBeVisible();

  await enterReorderMode(page, "Sections");
  await expect(navigator.locator(".task-repository-chevron")).toHaveCount(0);
  await expect(navigator.locator(".section-open")).toHaveCount(0);
  await expect(navigator.locator(".task-repository-end")).toHaveCount(0);
  await expect(oneHeader).toHaveJSProperty("tagName", "DIV");
  await page.keyboard.press("Escape");
  await expect(navigator).toHaveAttribute("data-reorder-mode", "none");
  await expect(oneHeader).toHaveAttribute("aria-expanded", "false");
  await expect(group("section-two").locator(".task-row")).toBeVisible();
  await expect(oneMark).toBeVisible();

  // While Tasks reorder, the headers show no marks, as the rows show none.
  await enterReorderMode(page, "Tasks");
  await expect(navigator.locator(".task-repository-end")).toHaveCount(0);
  await expect(oneHeader).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Escape");
  await expect(navigator).toHaveAttribute("data-reorder-mode", "none");
  await expect(oneMark).toBeVisible();

  await enterReorderMode(page, "Tasks");
  await expect(group("section-one").locator(".task-reorder-handle")).toBeHidden();
  const hint = await enterActionHints(page);
  await expect(hint.getByLabel(/ — Reorder One\./)).toHaveCount(0);
  await expect(hint.getByLabel(/ — Expand one$/)).toBeVisible();
  await page.keyboard.press("Escape");
  await activateActionHint(page, "Expand one");
  await expect(oneHeader).toHaveAttribute("aria-expanded", "true");
  await expect(group("section-one").locator(".task-reorder-handle")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(navigator).toHaveAttribute("data-reorder-mode", "none");
  await expect(group("section-one").locator(".task-row")).toBeVisible();
  await expect(page.evaluate(() =>
    localStorage.getItem("caffold:task-list-folded-groups")
  )).resolves.toBe("[]");
});

test("exits Task reorder with Escape after dismissing Action Hints", { tag: "@server-steady" }, async ({
  page,
}) => {
  await installSectionReorderFixture(page);
  await page.goto("/");

  const navigator = page.locator("caffold-task-navigator");
  const toggle = navigator.locator(".task-list-actions");
  await enterReorderMode(page);
  const handleLabel = "Reorder One. Use Up and Down arrow keys to move.";
  const handle = navigator.getByRole("button", {
    name: handleLabel,
  });
  await activateActionHint(page, handleLabel);
  await expect(handle).toBeFocused();

  await page.keyboard.press("f");
  const hint = actionHintDialog(page);
  await expect(hint).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(hint).toBeHidden();
  await expect(navigator).toHaveAttribute("data-reorder-mode", "tasks");
  await expect(handle).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(navigator).toHaveAttribute("data-reorder-mode", "none");
  await expect(navigator.locator(".task-reorder-handle")).toHaveCount(0);
  await expect(toggle).toBeFocused();
});

test("reorders by keyboard, preserves row geometry, and persists across reloads", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await mockAgentModels(page);
  let order = [
    task("thread-a", "Alpha"),
    task("thread-b", "Bravo"),
    task("thread-c", "Charlie"),
  ];
  const secondSection = [task("thread-d", "Delta")];
  const recovery = [{
    ...task("thread-recovery", "Recovery"),
    recovery: { reason: "threadMissing" },
  }];
  const moves = [];
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(projection(order, { recovery, secondSection })),
    })
  );
  await page.route(/\/api\/tasks\/([^/?]+)\/reorder$/, (route) => {
    const taskId = new URL(route.request().url()).pathname.split("/").at(-2);
    const body = route.request().postDataJSON();
    moves.push({ taskId, ...body });
    order = moveBefore(order, taskId, body.beforeTaskId);
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ taskId, ...body, changed: true }),
    });
  });

  await page.goto("/");
  const navigator = page.locator("caffold-task-navigator");
  const toggle = navigator.locator(".task-list-actions");
  const firstRow = navigator.locator('.task-row[data-task-id="thread-a"]');
  await expect(firstRow).toBeVisible();
  await captureReviewScreenshot(page, testInfo, "tasks-reorder-normal");
  const normalMetrics = await firstRow.evaluate((row) => {
    const title = row.querySelector(".task-row-title").getBoundingClientRect();
    const bounds = row.getBoundingClientRect();
    return { height: bounds.height, titleLeft: title.left, titleWidth: title.width };
  });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => iconPaths(toggle)).toEqual(MENU_PATHS);
  // Switch conversation and the menu are the header's only actions, the menu last.
  const headerActionGap = await navigator.evaluate((element) => {
    const actions = element.shadowRoot.querySelectorAll(
      ".task-list-primary-actions > :not([popover])",
    );
    const [opener, menu] = actions;
    const switcher = opener.shadowRoot.querySelector("button");
    const switcherBounds = switcher.getBoundingClientRect();
    const menuBounds = menu.getBoundingClientRect();
    const switcherStyle = getComputedStyle(switcher, "::before");
    const menuStyle = getComputedStyle(menu, "::before");
    const switcherRightInset = Number.parseFloat(switcherStyle.right) || 0;
    const menuLeftInset = Number.parseFloat(menuStyle.left) || 0;
    return {
      count: actions.length,
      menuIsLast: menu.classList.contains("task-list-actions"),
      gap: menuBounds.left + menuLeftInset -
        (switcherBounds.right - switcherRightInset),
    };
  });
  expect(headerActionGap.count).toBe(2);
  expect(headerActionGap.menuIsLast).toBe(true);
  expect(headerActionGap.gap).toBeGreaterThanOrEqual(8);

  const entryMotion = await navigator
    .locator('[data-task-action="select-reorder-mode"][data-reorder-mode="tasks"]')
    .evaluate(async (button) => {
    button.click();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    // The first Section draws in the list's root, its rows in their own.
    const list = button.getRootNode().querySelector("caffold-active-task-list");
    const section = list.shadowRoot.querySelector("caffold-active-task-section").shadowRoot;
    const row = section.querySelector("caffold-active-task-row").shadowRoot;
    const icon = row.querySelector(".task-reorder-handle-icon");
    return {
      marks: section.querySelectorAll(".task-repository-end").length,
      iconTransitions: icon.getAnimations()
        .map((animation) => animation.transitionProperty)
        .filter(Boolean)
        .sort(),
    };
  });
  expect(entryMotion).toEqual({
    marks: 0,
    iconTransitions: ["opacity", "translate"],
  });
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(toggle).toHaveAttribute("aria-label", "Finish reordering Tasks");
  expect(await iconPaths(toggle)).toEqual(ARROW_DOWN_UP_PATHS);
  // A folded Section unfolds from its header while Tasks reorder.
  await expect(
    navigator.locator(".task-repository-select").first(),
  ).toHaveAttribute("data-active-task-section-action", "toggle-section");
  await expect(navigator.locator(".section-open")).toHaveCount(0);

  const toggleMotion = await toggle
    .locator(".task-action-icon")
    .evaluate((icon) =>
      [...icon.children].map((part) => {
        const style = getComputedStyle(part);
        const animation = part.getAnimations().find(
          (candidate) => candidate.animationName === "task-reorder-arrow-shift",
        );
        return {
          duration: animation?.effect.getTiming().duration,
          iterations: animation?.effect.getTiming().iterations,
          keyframeOffsets: animation?.effect.getKeyframes().map(
            (keyframe) => keyframe.offset,
          ),
          offset: style.getPropertyValue("--task-reorder-arrow-offset").trim(),
        };
      })
    );
  expect(toggleMotion).toEqual([
    {
      duration: 1500,
      iterations: Infinity,
      keyframeOffsets: [0, 0.333333, 0.666667, 1],
      offset: "3px",
    },
    {
      duration: 1500,
      iterations: Infinity,
      keyframeOffsets: [0, 0.333333, 0.666667, 1],
      offset: "3px",
    },
    {
      duration: 1500,
      iterations: Infinity,
      keyframeOffsets: [0, 0.333333, 0.666667, 1],
      offset: "-3px",
    },
    {
      duration: 1500,
      iterations: Infinity,
      keyframeOffsets: [0, 0.333333, 0.666667, 1],
      offset: "-3px",
    },
  ]);
  await expect(toggle.evaluate(async (button) => {
    const navigator = button.getRootNode().host;
    const icon = button.querySelector(":scope > .task-action-icon");
    const animation = icon.firstElementChild.getAnimations()[0];
    navigator.requestUpdate();
    await navigator.updateComplete;
    const renderedIcon = button.querySelector(":scope > .task-action-icon");
    return {
      sameAnimation:
        animation === renderedIcon.firstElementChild.getAnimations()[0],
      sameIcon: icon === renderedIcon,
    };
  })).resolves.toEqual({ sameAnimation: true, sameIcon: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(toggle.locator(".task-action-icon").evaluate((icon) =>
    [...icon.children].flatMap((part) => part.getAnimations()).length
  )).resolves.toBe(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });

  await expect(
    navigator.locator(
      '.task-repository-group[data-task-repository-key="section-one"] .task-reorder-handle',
    ),
  ).toHaveCount(3);
  await expect(
    navigator.locator(
      '.task-repository-group[data-task-repository-key="section-two"] .task-reorder-handle',
    ),
  ).toHaveCount(1);
  await expect(
    navigator.locator(
      '.task-repository-group[data-task-repository-key="unsectioned"] .task-reorder-handle',
    ),
  ).toHaveCount(0);
  await expect(
    navigator.locator('.task-row[data-task-id="thread-a"] .task-row-meta'),
  ).toHaveCount(0);
  await captureReviewScreenshot(page, testInfo, "tasks-reorder-active");
  const handleAlignment = await navigator
    .locator('.task-row[data-task-id="thread-a"]')
    .evaluate((row) => {
      const indicators = row.querySelector(".task-row-indicators")
        .getBoundingClientRect();
      const handle = row.querySelector(".task-reorder-handle")
        .getBoundingClientRect();
      const handleIcon = row.querySelector(".task-reorder-handle-icon")
        .getBoundingClientRect();
      return {
        iconCenter: handleIcon.left + handleIcon.width / 2,
        indicatorCenter: indicators.left + indicators.width / 2,
        handleLeft: handle.left,
        handleRight: handle.right,
        indicatorLeft: indicators.left,
        indicatorRight: indicators.right,
      };
    });
  expect(Math.abs(handleAlignment.iconCenter - handleAlignment.indicatorCenter))
    .toBeLessThan(0.6);
  expect(Math.abs(handleAlignment.handleLeft - handleAlignment.indicatorLeft))
    .toBeLessThan(0.6);
  expect(Math.abs(handleAlignment.handleRight - handleAlignment.indicatorRight))
    .toBeLessThan(0.6);
  const reorderMetrics = await navigator
    .locator('.task-row[data-task-id="thread-a"]')
    .evaluate((row) => {
      const title = row.querySelector(".task-row-title").getBoundingClientRect();
      const bounds = row.getBoundingClientRect();
      return { height: bounds.height, titleLeft: title.left, titleWidth: title.width };
    });
  expect(reorderMetrics).toEqual(normalMetrics);
  expect(Math.round(reorderMetrics.height)).toBe(
    testInfo.project.name === "desktop" ? 32 : 36,
  );
  await expect(navigator.evaluate((element) =>
    element.scrollWidth <= element.clientWidth
  )).resolves.toBe(true);

  const returnMotion = await toggle.evaluate(async (button) => {
    button.click();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const list = button.getRootNode().querySelector("caffold-active-task-list");
    const section = list.shadowRoot.querySelector("caffold-active-task-section").shadowRoot;
    const marks = section.querySelector(".task-repository-end");
    const indicators = section
      .querySelector("caffold-active-task-row")
      .shadowRoot.querySelector(".task-row-indicators:not(.task-row-reorder-slot)");
    const transitionProperties = (element) => element.getAnimations()
      .map((animation) => animation.transitionProperty)
      .filter(Boolean)
      .sort();
    return {
      marksTransitionDuration: getComputedStyle(marks).transitionDuration,
      marksTransitions: transitionProperties(marks),
      indicatorTransitionDuration: getComputedStyle(indicators).transitionDuration,
      indicatorTransitions: transitionProperties(indicators),
    };
  });
  expect(returnMotion).toEqual({
    marksTransitionDuration: "0.12s",
    marksTransitions: ["opacity"],
    indicatorTransitionDuration: "0.12s",
    indicatorTransitions: ["opacity"],
  });

  await enterReorderMode(page);
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await navigator.locator("caffold-active-task-list").evaluate((list, update) => {
    list.handleStreamEvent("task-updated", {
      data: JSON.stringify(update),
    });
  }, activeListTask({
    ...order[0],
    ...canonicalTaskState("active", {
      turnId: "turn-alpha",
      startedAtMs: Date.now(),
      latestTurnStatus: "inProgress",
    }),
  }));
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(
    navigator.locator('.task-row[data-task-id="thread-a"] .task-reorder-handle'),
  ).toBeVisible();
  await expect(
    navigator.locator('.task-row[data-task-id="thread-a"] .task-status-spinner'),
  ).toHaveCount(0);
  order = order.map((item) =>
    item.taskId === "thread-a"
      ? { ...item, ...canonicalTaskState("notLoaded") }
      : item
  );

  const bravoHandle = navigator.getByRole("button", {
    name: /Reorder Bravo\./,
  });
  await page.waitForTimeout(180);
  const activeList = navigator.locator("caffold-active-task-list");
  await activeList.evaluate((element) => {
    // The group is the list's; the rows are its Section's, each drawing in its
    // own root.
    const group = element.shadowRoot.querySelector(
      '.task-repository-group[data-task-repository-key="section-one"]',
    );
    const section = group.querySelector(":scope > caffold-active-task-section");
    const rows = [...section.shadowRoot.querySelectorAll(".task-list > li")];
    const components = rows.map((row) =>
      row.querySelector(":scope > caffold-active-task-row")
    );
    const handles = components.map((component) =>
      component.shadowRoot.querySelector(".task-reorder-handle")
    );
    const handleIcons = handles.map((handle) =>
      handle.querySelector(".task-reorder-handle-icon")
    );
    const taskList = section.shadowRoot.querySelector(".task-list");
    element.__reorderDom = {
      group,
      section,
      header: section.shadowRoot.querySelector(".task-repository-header"),
      label: section.shadowRoot.querySelector(".task-repository-header > .task-repository-select .task-repository-label"),
      title: section.shadowRoot.querySelector(".task-repository-header > .task-repository-select .task-repository-title"),
      rows: Object.fromEntries(rows.map((row) => [row.dataset.taskId, row])),
      components: Object.fromEntries(
        rows.map((row, index) => [row.dataset.taskId, components[index]]),
      ),
      handles: Object.fromEntries(
        rows.map((row, index) => [row.dataset.taskId, handles[index]]),
      ),
      handleIcons: Object.fromEntries(
        rows.map((row, index) => [row.dataset.taskId, handleIcons[index]]),
      ),
      transitionRestarts: 0,
      addedRows: [],
      removedRows: [],
    };
    for (const icon of handleIcons) {
      icon.addEventListener("transitionrun", () => {
        element.__reorderDom.transitionRestarts += 1;
      });
    }
    new MutationObserver((records) => {
      for (const record of records) {
        element.__reorderDom.addedRows.push(
          ...[...record.addedNodes]
            .filter((node) => node instanceof HTMLElement)
            .map((row) => row.dataset.taskId),
        );
        element.__reorderDom.removedRows.push(
          ...[...record.removedNodes]
            .filter((node) => node instanceof HTMLElement)
            .map((row) => row.dataset.taskId),
        );
      }
    }).observe(taskList, { childList: true });
  });

  await bravoHandle.focus();
  await bravoHandle.press("ArrowUp");
  await expect.poll(() => moves).toEqual([
    { taskId: "thread-b", beforeTaskId: "thread-a" },
  ]);
  await expect.poll(() => threadOrder(page)).toEqual([
    "thread-b",
    "thread-a",
    "thread-c",
  ]);
  await expect(activeList.evaluate((element) => {
    const group = element.shadowRoot.querySelector(
      '.task-repository-group[data-task-repository-key="section-one"]',
    );
    const stable = element.__reorderDom;
    const section = group.querySelector(":scope > caffold-active-task-section");
    const rows = [...section.shadowRoot.querySelectorAll(".task-list > li")];
    const rowRoot = (row) => row.querySelector(":scope > caffold-active-task-row").shadowRoot;
    return {
      group: group === stable.group,
      section: section === stable.section,
      header: section.shadowRoot.querySelector(".task-repository-header") === stable.header,
      label: section.shadowRoot.querySelector(".task-repository-header > .task-repository-select .task-repository-label") === stable.label,
      title: Boolean(stable.title) &&
        section.shadowRoot.querySelector(".task-repository-header > .task-repository-select .task-repository-title") === stable.title,
      rows: rows.every((row) => row === stable.rows[row.dataset.taskId]),
      components: rows.every((row) =>
        row.querySelector(":scope > caffold-active-task-row") ===
          stable.components[row.dataset.taskId]
      ),
      handles: rows.every((row) =>
        rowRoot(row).querySelector(".task-reorder-handle") ===
          stable.handles[row.dataset.taskId]
      ),
      handleIcons: rows.every((row) =>
        rowRoot(row).querySelector(".task-reorder-handle-icon") ===
          stable.handleIcons[row.dataset.taskId]
      ),
      transitionRestarts: stable.transitionRestarts,
      addedRows: stable.addedRows,
      removedRows: stable.removedRows,
    };
  })).resolves.toEqual({
    group: true,
    section: true,
    header: true,
    label: true,
    title: true,
    rows: true,
    components: true,
    handles: true,
    handleIcons: true,
    transitionRestarts: 0,
    addedRows: ["thread-b"],
    removedRows: ["thread-b"],
  });
  await expect(
    navigator.locator(".task-reorder-announcement"),
  ).toContainText("Bravo moved to position 1 of 3 in one.");
  await expect(bravoHandle).toBeFocused();

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(toggle).toHaveAttribute("aria-label", "Task list actions");
  expect(await iconPaths(toggle)).toEqual(MENU_PATHS);
  await expect(navigator.locator(".task-reorder-handle")).toHaveCount(0);
  await expect(
    navigator.locator('.task-row[data-task-id="thread-a"] .task-status-spinner'),
  ).toBeVisible();

  await page.reload();
  await expect.poll(() => threadOrder(page)).toEqual([
    "thread-b",
    "thread-a",
    "thread-c",
  ]);
});

test("chooses Section mode and presents compact headers", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  await installSectionReorderFixture(page);

  await page.goto("/");
  const navigator = page.locator("caffold-task-navigator");
  const toggle = navigator.locator(".task-list-actions");
  const groups = navigator.locator(
    "caffold-active-task-list .task-repository-group:not([data-task-recovery])",
  );
  await expect(groups).toHaveCount(3);
  await expect(
    groups.nth(0).locator(".task-repository-select"),
  ).toHaveJSProperty("tagName", "BUTTON");
  await expect(groups.nth(1).evaluate((group) => ({
    margin: getComputedStyle(group).marginTop,
    token: getComputedStyle(document.documentElement)
      .getPropertyValue("--interface-space-8").trim(),
  }))).resolves.toEqual({
    margin: testInfo.project.name === "desktop" ? "16px" : "17px",
    token: "1rem",
  });
  const normalGeometry = await groups.nth(0).evaluate((group) => {
    const section = group.querySelector(":scope > caffold-active-task-section").shadowRoot;
    const header = section.querySelector(".task-repository-header")
      .getBoundingClientRect();
    const row = section.querySelector(".task-list > li")
      .getBoundingClientRect();
    return { headerHeight: header.height, headerTaskGap: row.top - header.bottom };
  });
  expect(Math.round(normalGeometry.headerHeight)).toBe(
    testInfo.project.name === "desktop" ? 32 : 36,
  );
  expect(Math.abs(normalGeometry.headerTaskGap)).toBeLessThan(0.6);

  await toggle.click();
  await expect(
    navigator.getByRole("button", { name: "Reorder Tasks", exact: true }),
  ).toBeVisible();
  await expect(
    navigator.getByRole("button", { name: "Reorder Sections", exact: true }),
  ).toBeVisible();
  const popoverBounds = await navigator.locator(".task-list-actions-popover")
    .evaluate((popover) => {
      const bounds = popover.getBoundingClientRect();
      return {
        left: bounds.left,
        right: bounds.right,
        top: bounds.top,
        bottom: bounds.bottom,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      };
    });
  expect(popoverBounds.left).toBeGreaterThanOrEqual(0);
  expect(popoverBounds.right).toBeLessThanOrEqual(popoverBounds.viewportWidth);
  expect(popoverBounds.top).toBeGreaterThanOrEqual(0);
  expect(popoverBounds.bottom).toBeLessThanOrEqual(popoverBounds.viewportHeight);
  await captureReviewScreenshot(page, testInfo, "sections-reorder-options");

  await navigator
    .getByRole("button", { name: "Reorder Sections", exact: true })
    .click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(toggle).toHaveAttribute("aria-label", "Finish reordering Sections");
  await expect(
    groups.nth(0).locator(".task-repository-select"),
  ).toHaveJSProperty("tagName", "DIV");
  await expect(
    groups.nth(0).locator(".task-repository-select"),
  ).not.toHaveAttribute("data-active-task-section-action");
  await expect(groups.nth(1).evaluate((group) => ({
    margin: getComputedStyle(group).marginTop,
    token: getComputedStyle(document.documentElement)
      .getPropertyValue("--interface-space-2").trim(),
  }))).resolves.toEqual({
    margin: testInfo.project.name === "desktop" ? "4px" : "4.25px",
    token: "0.25rem",
  });
  await expect(
    navigator.locator(".task-repository-group[data-task-recovery]"),
  ).toBeHidden();
  await expect(navigator.locator("caffold-archived-task-list")).toBeHidden();
  await expect(navigator.locator(".task-list > li")).toHaveCount(4);
  await expect(navigator.locator(".task-list > li").first()).toBeHidden();
  await expect(navigator.locator(".section-reorder-handle")).toHaveCount(3);
  const firstHandle = navigator.locator(".section-reorder-handle").first();
  await expect(firstHandle).toBeVisible();
  const handleGeometry = await firstHandle.evaluate((handle) => {
    const bounds = handle.getBoundingClientRect();
    return {
      height: bounds.height,
      rootFontSize: Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      ),
      width: bounds.width,
    };
  });
  expect(handleGeometry.width).toBeCloseTo(handleGeometry.rootFontSize * 3, 1);
  expect(handleGeometry.height).toBeCloseTo(normalGeometry.headerHeight, 1);
  await captureReviewScreenshot(page, testInfo, "sections-reorder-active");
});

test("reorders Sections by keyboard and primary pointer with capture", { tag: "@all-viewports" }, async ({
  page,
}) => {
  const state = await installSectionReorderFixture(page);
  await page.goto("/");
  const navigator = page.locator("caffold-task-navigator");
  await enterReorderMode(page, "Sections");

  const oneHandle = navigator.getByRole("button", { name: "Reorder one" });
  await expect(oneHandle.evaluate((handle) => {
    const component = handle.getRootNode().host;
    handle.dispatchEvent(new PointerEvent("pointerdown", {
      bubbles: true,
      button: 0,
      clientX: 10,
      clientY: 10,
      isPrimary: false,
      pointerId: 91,
      pointerType: "touch",
    }));
    return component.pointerGesture;
  })).resolves.toBeNull();
  await expect(oneHandle.evaluate((handle) => {
    const component = handle.getRootNode().host;
    const setPointerCapture = handle.setPointerCapture;
    let capturedPointerId = null;
    handle.setPointerCapture = (pointerId) => {
      capturedPointerId = pointerId;
    };
    handle.dispatchEvent(new PointerEvent("pointerdown", {
      bubbles: true,
      button: 0,
      clientX: 10,
      clientY: 10,
      isPrimary: true,
      pointerId: 92,
      pointerType: "touch",
    }));
    const result = {
      capturedPointerId,
      pointerId: component.pointerGesture?.pointerId,
      pointerType: "touch",
    };
    component.cancelPointerGesture({ announce: false });
    handle.setPointerCapture = setPointerCapture;
    return result;
  })).resolves.toEqual({
    capturedPointerId: 92,
    pointerId: 92,
    pointerType: "touch",
  });

  const oneBounds = await oneHandle.boundingBox();
  await page.mouse.move(
    oneBounds.x + oneBounds.width / 2,
    oneBounds.y + oneBounds.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    oneBounds.x + oneBounds.width / 2 + 3,
    oneBounds.y + oneBounds.height / 2,
  );
  await expect(oneHandle).toBeFocused();
  await expect(oneHandle.evaluate((handle) => {
    const component = handle.getRootNode().host;
    return {
      captured: handle.hasPointerCapture(component.pointerGesture.pointerId),
      dragging: component.pointerGesture.dragging,
      parentDragging: Boolean(
        component.getRootNode().host.sectionDragState,
      ),
    };
  })).resolves.toEqual({
    captured: true,
    dragging: false,
    parentDragging: false,
  });
  await page.mouse.move(
    oneBounds.x + oneBounds.width / 2 + 8,
    oneBounds.y + oneBounds.height / 2,
  );
  await expect(oneHandle.evaluate((handle) => {
    const component = handle.getRootNode().host;
    return {
      componentDragging: component.hasAttribute("data-dragging"),
      parentSectionId:
        component.getRootNode().host.sectionDragState?.sectionId,
    };
  })).resolves.toEqual({
    componentDragging: true,
    parentSectionId: "section-one",
  });
  await oneHandle.evaluate((handle) => {
    const component = handle.getRootNode().host;
    component.dispatchEvent(new PointerEvent("lostpointercapture", {
      bubbles: true,
      pointerId: component.pointerGesture.pointerId,
    }));
  });
  await expect(oneHandle.evaluate((handle) => {
    const component = handle.getRootNode().host;
    return {
      componentDragging: component.hasAttribute("data-dragging"),
      gesture: component.pointerGesture,
      parentDragging:
        component.getRootNode().host.sectionDragState,
    };
  })).resolves.toEqual({
    componentDragging: false,
    gesture: null,
    parentDragging: null,
  });
  await page.mouse.up();

  await oneHandle.press("ArrowDown");
  await expect.poll(() => state.moves).toEqual([
    { sectionId: "section-one", beforeSectionId: "section-three" },
  ]);
  await expect.poll(() => sectionOrder(page)).toEqual([
    "section-two",
    "section-one",
    "section-three",
  ]);
  await expect(navigator.locator(".task-reorder-announcement")).toContainText(
    "Section one moved to position 2 of 3.",
  );
  await expect(oneHandle).toBeFocused();
  await expect(oneHandle).toBeEnabled();

  const threeHandle = navigator.getByRole("button", { name: "Reorder three" });
  const twoGroup = navigator.locator(
    '.task-repository-group[data-task-repository-key="section-two"]',
  );
  const sourceBounds = await threeHandle.boundingBox();
  const targetBounds = await twoGroup.boundingBox();
  await expect(page.evaluate(({ x, y }) => {
    // The document names only the outermost host at a point.
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return {
      tag: hit?.tagName,
      sectionId: hit?.closest?.(".section-reorder-handle")?.dataset.sectionId,
    };
  }, {
    x: sourceBounds.x + sourceBounds.width / 2,
    y: sourceBounds.y + sourceBounds.height / 2,
  })).resolves.toEqual({ tag: "svg", sectionId: "section-three" });
  await page.mouse.move(
    sourceBounds.x + sourceBounds.width / 2,
    sourceBounds.y + sourceBounds.height / 2,
  );
  await page.mouse.down();
  await expect(navigator.locator("caffold-active-task-list").evaluate((list) =>
    list.sectionDragState
  )).resolves.toBeNull();
  await page.mouse.move(
    targetBounds.x + targetBounds.width / 2,
    targetBounds.y + 2,
    { steps: 5 },
  );
  await expect(navigator.locator("caffold-active-task-list").evaluate((list) => ({
    sectionId: list.sectionDragState?.sectionId,
    beforeSectionId: list.sectionDragState?.beforeSectionId,
  }))).resolves.toEqual({
    sectionId: "section-three",
    beforeSectionId: "section-two",
  });
  await page.mouse.up();
  await expect.poll(() => state.moves).toEqual([
    { sectionId: "section-one", beforeSectionId: "section-three" },
    { sectionId: "section-three", beforeSectionId: "section-two" },
  ]);
  await expect.poll(() => sectionOrder(page)).toEqual([
    "section-three",
    "section-two",
    "section-one",
  ]);

  await navigator.locator(".task-list-actions").click();
  await page.reload();
  await expect.poll(() => sectionOrder(page)).toEqual([
    "section-three",
    "section-two",
    "section-one",
  ]);
});

test("reveals Tasks on explicit Section mode exit", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  await installSectionReorderFixture(page);
  await page.goto("/");
  const navigator = page.locator("caffold-task-navigator");
  const toggle = navigator.locator(".task-list-actions");
  const groups = navigator.locator(
    "caffold-active-task-list .task-repository-group:not([data-task-recovery])",
  );
  await enterReorderMode(page, "Sections");

  const reveal = await toggle.evaluate((button) => {
    button.click();
    // Each Section draws its Tasks in its own root, in the list's root.
    const lists = [...button
      .getRootNode()
      .querySelector("caffold-active-task-list")
      .shadowRoot.querySelectorAll(
        ".task-repository-group:not([data-task-recovery]) > caffold-active-task-section",
      )].map((section) => section.shadowRoot.querySelector(".task-list"));
    const animations = lists.map((list) => list.getAnimations().find(
      (animation) => animation.animationName === "task-section-tasks-reveal",
    ));
    return {
      visible: lists.every((list) => getComputedStyle(list).display !== "none"),
      durations: animations.map((animation) => animation?.effect.getTiming().duration),
      startSpread: Math.max(...animations.map((animation) => animation?.startTime ?? 0)) -
        Math.min(...animations.map((animation) => animation?.startTime ?? 0)),
      firstTransform: animations[0]?.effect.getKeyframes()[0]?.transform,
    };
  });
  expect(reveal).toEqual({
    visible: true,
    durations: [160, 160, 160],
    startSpread: 0,
    firstTransform: "translateY(-8px)",
  });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(groups.nth(1).evaluate((group) => getComputedStyle(group).marginTop))
    .resolves.toBe(testInfo.project.name === "desktop" ? "16px" : "17px");

  await page.emulateMedia({ reducedMotion: "reduce" });
  await enterReorderMode(page, "Sections");
  await toggle.click();
  await expect(navigator.locator("caffold-active-task-list").evaluate((list) =>
    [...list.shadowRoot.querySelectorAll(".task-repository-group > caffold-active-task-section")]
      .map((section) => section.shadowRoot.querySelector(".task-list"))
      .flatMap((taskList) => taskList.getAnimations())
      .filter((animation) => animation.animationName === "task-section-tasks-reveal")
      .length
  )).resolves.toBe(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
});

test("preserves the visible Section scroll anchor across compact mode", { tag: "@all-viewports" }, async ({
  page,
}) => {
  // Compact Sections must still have enough scroll range to restore the anchor.
  const sections = Array.from({ length: 40 }, (_, index) => ({
    id: `section-${index}`,
    name: `/workspace/section-${index}`,
    repository: false,
    tasks: [task(`thread-${index}`, `Task ${index}`)],
  }));
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ sections, unsectioned: [] }),
    })
  );

  await page.goto("/");
  const navigator = page.locator("caffold-task-navigator");
  const activeList = navigator.locator("caffold-active-task-list");
  const anchorGroup = activeList.locator(
    '.task-repository-group[data-task-repository-key="section-4"]',
  );
  await expect(anchorGroup).toHaveCount(1);
  const anchor = await anchorGroup.evaluate((group) => {
    // The group is the list's; the scroller is the navigator's around it.
    const scroller = group.getRootNode().host.closest(".task-list-scroll");
    scroller.scrollTop = group.offsetTop - 18;
    return {
      sectionId: group.dataset.taskRepositoryKey,
      offset: group.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
    };
  });
  const currentAnchor = () => activeList.evaluate((list, sectionId) => {
    const scroller = list.closest(".task-list-scroll");
    const group = list.shadowRoot.querySelector(
      `.task-repository-group[data-task-repository-key="${CSS.escape(sectionId)}"]`,
    );
    return group.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  }, anchor.sectionId);

  await enterReorderMode(page, "Sections");
  await expect.poll(currentAnchor).toBeCloseTo(anchor.offset, 0);
  await navigator.locator(".task-list-actions").click();
  await expect.poll(currentAnchor).toBeCloseTo(anchor.offset, 0);
});

test("starts pointer reordering only from a handle and keeps moves inside a Section", { tag: "@all-viewports" }, async ({
  page,
}) => {
  let order = [
    task("thread-a", "Alpha"),
    task("thread-b", "Bravo"),
    task("thread-c", "Charlie"),
  ];
  const secondSection = [task("thread-d", "Delta", "/workspace/two")];
  const moves = [];
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(projection(order, { secondSection })),
    })
  );
  await page.route(/\/api\/tasks\/([^/?]+)\/reorder$/, (route) => {
    const taskId = new URL(route.request().url()).pathname.split("/").at(-2);
    const body = route.request().postDataJSON();
    moves.push({ taskId, ...body });
    order = moveBefore(order, taskId, body.beforeTaskId);
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ taskId, ...body, changed: true }),
    });
  });

  await page.goto("/");
  const alphaRow = page.locator('.task-row[data-task-id="thread-a"]');
  const charlieRow = page.locator('.task-row[data-task-id="thread-c"]');
  await charlieRow.dragTo(alphaRow);
  expect(moves).toEqual([]);
  await expect.poll(() => threadOrder(page)).toEqual([
    "thread-a",
    "thread-b",
    "thread-c",
  ]);

  await enterReorderMode(page);
  const handle = page.getByRole("button", { name: /Reorder Charlie\./ });
  const handleBounds = await handle.boundingBox();
  const alphaBounds = await alphaRow.boundingBox();
  await page.mouse.move(
    handleBounds.x + 2,
    handleBounds.y + handleBounds.height / 2,
  );
  await page.mouse.down();
  await expect(handle.evaluate((element) =>
    Boolean(element.getRootNode().host.pointerGesture)
  )).resolves.toBe(true);
  await page.mouse.move(
    alphaBounds.x + alphaBounds.width / 2,
    alphaBounds.y + 2,
    { steps: 5 },
  );
  await expect(page.locator("caffold-active-task-list").evaluate((element) => ({
    taskId: element.dragState?.taskId,
    beforeTaskId: element.dragState?.beforeTaskId,
  }))).resolves.toEqual({
    taskId: "thread-c",
    beforeTaskId: "thread-a",
  });
  await page.mouse.up();
  await expect.poll(() => moves).toEqual([
    { taskId: "thread-c", beforeTaskId: "thread-a" },
  ]);
  await expect.poll(() => threadOrder(page)).toEqual([
    "thread-c",
    "thread-a",
    "thread-b",
  ]);
  await expect.poll(() => threadOrder(page, "section-two")).toEqual([
    "thread-d",
  ]);
});

test("moves pinned Tasks among themselves and keeps them above every Section", { tag: "@server-steady" }, async ({
  page,
}) => {
  const state = {
    pinned: [task("thread-pin-a", "Pinned A"), task("thread-pin-b", "Pinned B")],
    sections: [
      {
        id: "section-one",
        name: "/workspace/one",
        repository: false,
        tasks: [task("thread-one", "One")],
      },
      {
        id: "section-two",
        name: "/workspace/two",
        repository: false,
        tasks: [task("thread-two", "Two")],
      },
    ],
    moves: [],
  };
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        pinned: state.pinned.map((pinned) => ({
          sectionId: "section-two",
          task: pinned,
        })),
        sections: state.sections,
        unsectioned: [],
      }),
    })
  );
  await page.route(/\/api\/tasks\/([^/?]+)\/reorder$/, (route) => {
    const taskId = new URL(route.request().url()).pathname.split("/").at(-2);
    const body = route.request().postDataJSON();
    state.moves.push({ taskId, ...body });
    state.pinned = moveBefore(state.pinned, taskId, body.beforeTaskId);
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ taskId, ...body, changed: true }),
    });
  });
  await page.route(/\/api\/tasks\/sections\/([^/?]+)\/reorder$/, (route) => {
    const sectionId = new URL(route.request().url()).pathname.split("/").at(-2);
    const body = route.request().postDataJSON();
    state.moves.push({ sectionId, ...body });
    state.sections = moveSectionBefore(
      state.sections,
      sectionId,
      body.beforeSectionId,
    );
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ sectionId, ...body, changed: true }),
    });
  });
  const groupKeys = () =>
    page
      .locator("caffold-active-task-list .task-repository-group")
      .evaluateAll((groups) =>
        groups.map((group) => group.dataset.taskRepositoryKey)
      );

  await page.goto("/");
  const navigator = page.locator("caffold-task-navigator");
  const pinnedGroup = navigator.locator(
    "caffold-active-task-list .task-repository-group[data-task-pinned]",
  );
  await expect.poll(groupKeys).toEqual(["pinned", "section-one", "section-two"]);
  await expect(pinnedGroup.locator(".task-repository-label")).toHaveText("Pinned");

  await enterReorderMode(page);
  await navigator
    .getByRole("button", { name: /^Reorder Pinned A\./ })
    .press("ArrowUp");
  await expect(navigator.locator(".task-reorder-announcement")).toHaveText(
    "Pinned A is already first in Pinned.",
  );
  await navigator
    .getByRole("button", { name: /^Reorder Pinned B\./ })
    .press("ArrowUp");
  await expect.poll(() => state.moves).toEqual([
    { taskId: "thread-pin-b", beforeTaskId: "thread-pin-a" },
  ]);
  await expect.poll(() => threadOrder(page, "pinned")).toEqual([
    "thread-pin-b",
    "thread-pin-a",
  ]);
  await expect(navigator.locator(".task-reorder-announcement")).toHaveText(
    "Pinned B moved to position 1 of 2 in Pinned.",
  );

  await page.keyboard.press("Escape");
  await enterReorderMode(page, "Sections");
  await expect(pinnedGroup.locator(".section-reorder-handle")).toHaveCount(0);
  await navigator.getByRole("button", { name: "Reorder two" }).press("ArrowUp");
  await expect.poll(groupKeys).toEqual(["pinned", "section-two", "section-one"]);
  expect(state.moves.at(-1)).toEqual({
    sectionId: "section-two",
    beforeSectionId: "section-one",
  });
});

test("reconciles an optimistic move to a newer canonical order", { tag: "@server-changes" }, async ({
  page,
}) => {
  const a = task("thread-a", "Alpha");
  const b = task("thread-b", "Bravo");
  const c = task("thread-c", "Charlie");
  let order = [a, b, c];
  const saving = Promise.withResolvers();
  const releaseSave = Promise.withResolvers();
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(projection(order)),
    })
  );
  await page.route(/\/api\/tasks\/([^/?]+)\/reorder$/, async (route) => {
    const taskId = new URL(route.request().url()).pathname.split("/").at(-2);
    const body = route.request().postDataJSON();
    saving.resolve();
    await releaseSave.promise;
    order = [a, c, b];
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ taskId, ...body, changed: true }),
    });
  });

  await page.goto("/");
  await enterReorderMode(page);
  await page.getByRole("button", { name: /Reorder Bravo\./ }).press("ArrowUp");

  await saving.promise;
  order = [c, a, b];
  await expect.poll(() => page.evaluate(() => Boolean(window.__taskListSource))).toBe(true);
  await page.evaluate(() => window.__taskListSource.emit("task-list-refresh", {}));
  await expect.poll(() => threadOrder(page)).toEqual(["thread-c", "thread-b", "thread-a"]);

  releaseSave.resolve();
  await expect.poll(() => threadOrder(page)).toEqual([
    "thread-a",
    "thread-c",
    "thread-b",
  ]);
});

test("holds both reorder modes through the fresh read and leaves focus in the chosen mode", { tag: ["@server-changes", "@webkit"] }, async ({ page }) => {
  const state = await installSectionReorderFixture(page);
  const reading = Promise.withResolvers();
  const releaseRead = Promise.withResolvers();
  await page.route(/\/api\/tasks(?:\?|$)/, async (route) => {
    if (state.moves.length === 0) return route.fallback();
    reading.resolve();
    await releaseRead.promise;
    return route.fulfill({ json: { sections: state.sections, unsectioned: state.recovery } });
  });

  await page.goto("/");
  await enterReorderMode(page, "Sections");
  const section = page.getByRole("button", { name: "Reorder two", exact: true });
  await section.press("ArrowUp");
  await reading.promise;
  await expect(section).toBeDisabled();

  const navigator = page.locator("caffold-task-navigator");
  await navigator.getByRole("button", { name: "Finish reordering Sections" }).click();
  await enterReorderMode(page);
  const taskHandle = page.getByRole("button", { name: /Reorder One\./ });
  await expect(taskHandle).toBeDisabled();
  const switcher = navigator.locator(".switcher-button");
  await switcher.focus();
  await expect(switcher).toBeFocused();

  releaseRead.resolve();
  await expect(taskHandle).toBeEnabled();
  await expect(switcher).toBeFocused();
  await expect(navigator.locator(".task-reorder-announcement")).toBeEmpty();
});

test("keeps reordering functional without state-preserving DOM moves", { tag: "@server-steady" }, async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(Element.prototype, "moveBefore", {
      configurable: true,
      value: undefined,
    });
  });
  let order = [
    task("thread-a", "Alpha"),
    task("thread-b", "Bravo"),
    task("thread-c", "Charlie"),
  ];
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(projection(order)),
    })
  );
  await page.route(/\/api\/tasks\/([^/?]+)\/reorder$/, (route) => {
    const taskId = new URL(route.request().url()).pathname.split("/").at(-2);
    const body = route.request().postDataJSON();
    order = moveBefore(order, taskId, body.beforeTaskId);
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ taskId, ...body, changed: true }),
    });
  });

  await page.goto("/");
  await enterReorderMode(page);
  await expect(
    page.locator("caffold-active-task-list").evaluate(
      (element) => typeof element.moveBefore,
    ),
  ).resolves.toBe("undefined");
  await page.getByRole("button", { name: /Reorder Bravo\./ }).press("ArrowUp");
  await expect.poll(() => threadOrder(page)).toEqual([
    "thread-b",
    "thread-a",
    "thread-c",
  ]);
});

test("preserves touch scrolling away from handles and drags from a handle", { tag: ["@foldable", "@phone"] }, async ({
  page,
}, testInfo) => {
  let order = Array.from({ length: 24 }, (_, index) =>
    task(`thread-${index}`, `Task ${index}`)
  );
  const moves = [];
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(projection(order)),
    })
  );
  await page.route(/\/api\/tasks\/([^/?]+)\/reorder$/, (route) => {
    const taskId = new URL(route.request().url()).pathname.split("/").at(-2);
    const body = route.request().postDataJSON();
    moves.push({ taskId, ...body });
    order = moveBefore(order, taskId, body.beforeTaskId);
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ taskId, ...body, changed: true }),
    });
  });

  await page.goto("/");
  await enterReorderMode(page);
  const scroller = page.locator("caffold-task-navigator .task-list-scroll");
  const scrollerBounds = await scroller.boundingBox();
  const cdp = await page.context().newCDPSession(page);
  const touch = async (type, x, y) => {
    await cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd"
        ? []
        : [{ x, y, id: 1, radiusX: 4, radiusY: 4, force: 1 }],
    });
  };

  const scrollX = scrollerBounds.x + 80;
  const navigationBounds = await page.locator("caffold-task-workspace-navigation").boundingBox();
  const scrollStartY = Math.min(
    scrollerBounds.y + scrollerBounds.height - 60,
    navigationBounds.y - 24,
  );
  await touch("touchStart", scrollX, scrollStartY);
  for (const distance of [30, 70, 110, 150]) {
    await touch("touchMove", scrollX, scrollStartY - distance);
  }
  await touch("touchEnd", scrollX, scrollStartY - 150);
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect(moves).toEqual([]);

  await page.reload();
  await enterReorderMode(page);
  const source = page.getByRole("button", { name: /Reorder Task 2\./ });
  const target = page.locator('.task-row[data-task-id="thread-0"]');
  const sourceBounds = await source.boundingBox();
  const targetBounds = await target.boundingBox();
  const sourceX = sourceBounds.x + 2;
  const sourceY = sourceBounds.y + sourceBounds.height / 2;
  const targetY = targetBounds.y + 2;
  await touch("touchStart", sourceX, sourceY);
  for (const ratio of [0.25, 0.5, 0.75, 1]) {
    await touch(
      "touchMove",
      sourceX,
      sourceY + (targetY - sourceY) * ratio,
    );
  }
  await touch("touchEnd", sourceX, targetY);
  await expect.poll(() => moves).toEqual([
    { taskId: "thread-2", beforeTaskId: "thread-0" },
  ]);
  await expect.poll(() => threadOrder(page)).toEqual([
    "thread-2",
    ...Array.from({ length: 24 }, (_, index) => `thread-${index}`).filter(
      (taskId) => taskId !== "thread-2",
    ),
  ]);
});

test("serializes moves and restores canonical order with a retryable error", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const longTitle =
    "Charlie with an exceptionally long Task title that does not fit in the navigator";
  let order = [
    task("thread-a", "Alpha"),
    task("thread-b", "Bravo"),
    task("thread-c", longTitle),
  ];
  let releaseFirstMove;
  const firstMoveGate = new Promise((resolve) => {
    releaseFirstMove = resolve;
  });
  let requestCount = 0;
  let failNext = false;
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(projection(order)),
    })
  );
  await page.route(/\/api\/tasks\/([^/?]+)\/reorder$/, async (route) => {
    requestCount += 1;
    const taskId = new URL(route.request().url()).pathname.split("/").at(-2);
    const body = route.request().postDataJSON();
    if (requestCount === 1) {
      await firstMoveGate;
    }
    if (failNext) {
      failNext = false;
      return route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({
          error: { code: "task_reorder_conflict", message: "Order changed. Try again." },
        }),
      });
    }
    order = moveBefore(order, taskId, body.beforeTaskId);
    return route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ taskId, ...body, changed: true }),
    });
  });

  await page.goto("/");
  const toggle = page.locator("caffold-task-navigator .task-list-actions");
  await enterReorderMode(page);
  const bravo = page.getByRole("button", { name: /Reorder Bravo\./ });
  const charlie = page.locator(
    'li[data-task-id="thread-c"] .task-reorder-handle',
  );
  await bravo.press("ArrowUp");
  await expect.poll(() => requestCount).toBe(1);
  await expect(bravo).toBeDisabled();
  await charlie.dispatchEvent("keydown", { key: "ArrowUp" });
  expect(requestCount).toBe(1);
  releaseFirstMove();
  await expect.poll(() => threadOrder(page)).toEqual([
    "thread-b",
    "thread-a",
    "thread-c",
  ]);
  await expect(charlie).toBeEnabled();

  failNext = true;
  await charlie.press("ArrowUp");
  const error = page.getByRole("alert");
  await expect(error).toContainText("Move wasn't saved. Move it again to retry.");
  await expect(error.locator(".sr-only")).toContainText(longTitle);
  await expect(error).not.toContainText("Order changed. Try again.");
  await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
  await expect(page.locator("caffold-task-navigator").evaluate((element) =>
    element.scrollWidth <= element.clientWidth
  )).resolves.toBe(true);
  await captureReviewScreenshot(page, testInfo, "tasks-reorder-failure");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => threadOrder(page)).toEqual([
    "thread-b",
    "thread-a",
    "thread-c",
  ]);

  await charlie.press("ArrowUp");
  await expect.poll(() => threadOrder(page)).toEqual([
    "thread-b",
    "thread-c",
    "thread-a",
  ]);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("keeps local reordering available while Codex is unavailable and exits on navigation", { tag: "@server-steady" }, async ({
  page,
}) => {
  const order = [task("thread-a", "Alpha"), task("thread-b", "Bravo")];
  await page.route(/\/api\/codex\/status(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(mockCodexStatus({
        readiness: {
          state: "error",
          blocksTaskOperations: true,
          reasonCode: "appServerUnavailable",
          diagnosticMessage: "Codex is unavailable.",
        },
      })),
    })
  );
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify(projection(order)),
    })
  );

  await page.goto("/");
  await waitForInitialRoute(page);
  const toggle = page.locator("caffold-task-navigator .task-list-actions");
  await expect(toggle).toBeEnabled();
  await page
    .locator('[data-task-action="select-reorder-mode"][data-reorder-mode="tasks"]')
    .evaluate((button) => button.click());
  await expect(page.locator(".task-reorder-handle")).toHaveCount(2);
  await page.locator("caffold-task-workspace").evaluate((workspace) => {
    workspace.prepareRoute({ kind: "settings", section: "appearance" });
  });
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
});
