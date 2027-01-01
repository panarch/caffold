import { expect, test } from "@playwright/test";
import {
  activateActionHintIntoPopover,
  popoverActionHintDialog,
} from "../support/action-hints.js";
import { installBrowserDefaults } from "../support/browser-defaults.js";
import { setPageDisplayLocale } from "../support/display-locale.js";
import { elementHandles } from "../support/element-handles.js";
import {
  activeListTask,
  activeTaskProjection,
  canonicalTaskState,
  captureReviewScreenshot,
  createdTaskResponse,
  emitTaskDetailBootstrap,
  installEventSourceMock,
  mockAgentModels,
} from "../support/task-fixtures.js";
import { openCompletedTaskForReview } from "../support/task-review-test.js";
import { formDialog, formDialogWindow } from "../support/form-dialog.js";

// What the Lucide stub in browser-defaults draws for the icons Task details
// actions show.
const PIN_ICON = 'svg path[d^="M9 10.76"]';
const PIN_OFF_ICON = 'svg path[d="m2 2 20 20"]';
const SPLIT_ICON = 'svg path[d="M16 3h5v5"]';
const BUSY_ICON = '.task-detail-action-icon.is-busy svg path[d="M21 12a9 9 0 1 1-6.2-8.6"]';
// And for the view switch's choices.
const VIEW_ICONS = {
  conversation: 'svg path[d^="M22 17a2 2"]',
  working: 'svg path[d="M9 10h6"]',
  branch: 'svg circle[cx="18"]',
  review: 'svg path[d="m21 21-1.9-1.9"]',
};

test.beforeEach(async ({ page }) => {
  await installBrowserDefaults(page);
});

function summaryTask(taskId, title, rootPath, recencyMs) {
  return {
    id: taskId,
    taskId,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
    title,
    preview: `${title} preview`,
    cwd: rootPath,
    cwdPath: rootPath,
    relativeCwd: "",
    worktree: {
      rootPath,
      branch: "main",
      headSha: "0123456789abcdef",
      relativeCwd: "",
      linked: false,
    },
    createdMs: recencyMs,
    updatedMs: recencyMs,
    recencyMs,
    lastEventSummary: `${title} preview`,
  };
}

function summaryDetail(task, revision = 1, provider = "codex") {
  return {
    provider,
    taskId: task.taskId,
    syncState: "ready",
    revision,
    eventRevision: revision,
    task,
    events: [],
    eventsPage: { nextCursor: null },
    pendingApprovals: [],
    eventsRange: { from: null, to: null },
    historyLoading: false,
    permissionMode: null,
    model: null,
    reasoningEffort: null,
  };
}

async function emitSummarySync(page, taskId, detail, reason) {
  await page.evaluate(
    ({ taskId, detail, reason }) => {
      const source = window.__taskSummaryEventSources.find((candidate) =>
        candidate.url.includes(`/api/tasks/${taskId}/stream`),
      );
      source.emit("task-sync", {
        taskId,
        revision: detail.revision,
        detail,
        reason,
      });
    },
    { taskId, detail, reason },
  );
}

// The summary and its Task details parts, each drawn in its own root.
async function summaryNodes(summary) {
  const [info, infoButton, infoPopover, infoActions, forkButton, archiveButton] =
    await elementHandles(summary, [
      "caffold-task-detail-info",
      ".task-detail-info-button",
      ".task-detail-popover",
      "caffold-task-detail-info-actions",
      '[data-task-info-action="fork"]',
      '[data-task-info-action="archive"]',
    ]);
  return {
    owner: await summary.elementHandle(),
    info,
    infoButton,
    infoPopover,
    infoActions,
    forkButton,
    archiveButton,
  };
}

async function summaryNodeState(page) {
  return page.evaluate((current) => {
    const nodes = window.__taskSummaryNodes;
    return {
      owner: nodes.owner === current.owner,
      info: nodes.info === current.info,
      infoButton: nodes.infoButton === current.infoButton,
      infoPopover: nodes.infoPopover === current.infoPopover,
      infoActions: nodes.infoActions === current.infoActions,
      forkButton: nodes.forkButton === current.forkButton,
      archiveButton: nodes.archiveButton === current.archiveButton,
      infoOpen: nodes.infoPopover.matches(":popover-open"),
    };
  }, await summaryNodes(page.locator("caffold-task-detail-summary")));
}

const stableSummaryNodes = {
  owner: true,
  info: true,
  infoButton: true,
  infoPopover: true,
  infoActions: true,
  forkButton: true,
  archiveButton: true,
};

async function installSummaryFixture(page, tasks) {
  await installEventSourceMock(page, {
    registryKey: "__taskSummaryEventSources",
    autoOpen: true,
  });
  await mockAgentModels(page);
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({
      json: activeTaskProjection(tasks),
    }),
  );
  for (const task of tasks) {
    await page.route(
      new RegExp(`/api/tasks/${task.taskId}(?:\\?|$)`),
      (route) => route.fulfill({ json: summaryDetail(task) }),
    );
  }
}

test("keeps long Task titles clipped in the header and readable in Info", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const taskId = "thread_summary_long_title";
  const title =
    "Review the complete canonical Task title across desktop, foldable, and phone layouts while keeping every diagnostic value available without crowding the header controls";
  const task = {
    ...summaryTask(taskId, title, "repo-long-title", 100),
    worktree: null,
  };
  await installSummaryFixture(page, [task]);

  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task));
  const summary = page.locator("caffold-task-detail-summary");
  const heading = summary.locator(".task-detail-heading > h2");
  // The summary lays its parts into the header and has no box of its own.
  await expect(heading).toBeVisible();
  await expect(summary.locator(".task-detail-heading > *")).toHaveCount(1);
  await expect(heading).toHaveText(title);
  await expect
    .poll(() =>
      heading.locator("bdi").evaluate((element) => element.scrollWidth > element.clientWidth),
    )
    .toBe(true);

  const headerLayout = await summary.evaluate((element) => {
    const heading = element.shadowRoot.querySelector(".task-detail-heading");
    const right = element.shadowRoot.querySelector(".task-detail-right");
    return {
      headingRight: heading.getBoundingClientRect().right,
      noHorizontalOverflow: element.scrollWidth <= element.clientWidth,
      rightLeft: right.getBoundingClientRect().left,
    };
  });
  expect(headerLayout.noHorizontalOverflow).toBe(true);
  if (testInfo.project.name !== "phone") {
    expect(headerLayout.headingRight).toBeLessThanOrEqual(headerLayout.rightLeft);
  }

  await summary.getByRole("button", { name: /Task details/ }).click();
  const popover = summary.locator(".task-detail-popover");
  const taskValue = popover.locator('[data-task-info-field="title"]');
  await expect(popover).toBeVisible();
  await expect(taskValue).toHaveText(title);
  await expect(popover.locator('[data-task-info-field="status"]')).toHaveText("idle");
  await expect(popover.getByText("Task ID", { exact: true })).toBeVisible();
  await expect(popover.locator('[data-task-info-field="thread"]')).toHaveText(
    taskId,
  );
  // A folder outside Git reads as its name alone, with no branch.
  const location = popover.locator('[data-task-info-field="location"]');
  await expect(location.locator(".task-detail-location-repository")).toHaveText(
    "repo-long-title",
  );
  await expect(location.locator(".task-detail-location-branch")).toHaveCount(0);
  await expect(location.locator(".task-detail-location-worktree")).toHaveCount(0);
  await expect(popover.locator('[data-task-info-field="claude-config-dir"]')).toHaveCount(0);
  await expect
    .poll(() =>
      taskValue.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return [...range.getClientRects()].filter(
          ({ width, height }) => width > 0 && height > 0,
        ).length;
      }),
    )
    .toBeGreaterThan(1);
  await expect
    .poll(() =>
      taskValue.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    )
    .toBe(true);
  await captureReviewScreenshot(page, testInfo, "tasks-summary-long-title-info");
});

test("the view switch names each view beside its icon where the header has room and shows the icons alone where it is narrow", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const taskId = "thread_summary_view_switch";
  const task = summaryTask(taskId, "Add a dark theme to Settings", "repo-view-switch", 100);
  await installSummaryFixture(page, [task]);

  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task));
  const header = page.locator(".detail-layout-summary");
  const viewSwitch = header.locator("caffold-segmented-control[data-detail-view-switch]");
  await expect(viewSwitch).toBeVisible();
  for (const value of ["conversation", "working", "branch"]) {
    await expect(
      viewSwitch.locator(`button[data-segmented-value="${value}"]`).locator(VIEW_ICONS[value]),
    ).toHaveCount(1);
  }
  // Only the desktop header has room for the labels beside the title.
  const shown = await viewSwitch
    .locator(".segmented-choice-label")
    .evaluateAll((labels) => labels.map((label) => getComputedStyle(label).display !== "none"));
  expect(shown).toEqual(Array(3).fill(testInfo.project.name === "desktop"));
  await expect(viewSwitch.getByRole("button", { name: "Working Tree", exact: true })).toBeVisible();
  // Where the switch shares the title's row, the title keeps 12rem.
  if (testInfo.project.name !== "phone") {
    const titleRem = await header
      .locator("caffold-task-detail-summary .task-detail-heading")
      .evaluate(
        (heading) =>
          heading.getBoundingClientRect().width /
          Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
      );
    expect(titleRem).toBeGreaterThanOrEqual(12);
  }
});

test("lays a phone's Task header out as the title between Back and Switch conversation over the view switch and the Task's buttons", { tag: "@phone" }, async ({
  page,
}) => {
  const taskId = "thread_summary_phone_rows";
  const task = summaryTask(
    taskId,
    "Add a dark theme to Settings and keep the system choice by default",
    "repo-phone-rows",
    100,
  );
  await installSummaryFixture(page, [task]);

  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task));
  const header = page.locator(".detail-layout-summary");
  const viewSwitch = header.locator("caffold-segmented-control[data-detail-view-switch]");
  await expect(viewSwitch).toBeVisible();

  const box = async (locator) => {
    await expect(locator).toBeVisible();
    return locator.boundingBox();
  };
  const back = await box(page.locator(".task-workspace-back svg"));
  const switcher = await box(page.locator(".task-workspace-switcher svg"));
  const title = await box(header.locator(".task-detail-heading > h2"));
  const views = await box(viewSwitch);
  const git = await box(header.locator(".task-git-icon"));
  const terminal = await box(header.locator(".task-terminal-button svg"));
  const details = await box(header.locator(".task-detail-info-button svg"));
  const middle = (rect) => rect.y + rect.height / 2;
  const width = page.viewportSize().width;

  // The title row: Back, the title clear of both, and Switch conversation at
  // its end.
  expect(Math.abs(middle(title) - middle(back))).toBeLessThan(1);
  expect(Math.abs(middle(switcher) - middle(back))).toBeLessThan(1);
  expect(title.x).toBeGreaterThan(back.x + back.width);
  expect(title.x + title.width).toBeLessThan(switcher.x);
  // The second row: the view switch at its start, then Git, the terminal, and
  // Task details at its end, as far apart as each other.
  for (const rect of [views, git, terminal, details]) {
    expect(rect.y).toBeGreaterThan(title.y + title.height);
    expect(Math.abs(middle(rect) - middle(views))).toBeLessThan(1);
  }
  expect(views.x + views.width).toBeLessThan(git.x);
  expect(git.x).toBeLessThan(terminal.x);
  expect(terminal.x).toBeLessThan(details.x);
  expect(terminal.x - git.x).toBeCloseTo(details.x - terminal.x, 0);
  // Both rows start and end on one line, as far in from each edge.
  expect(views.x).toBeCloseTo(back.x, 0);
  expect(details.x + details.width).toBeCloseTo(switcher.x + switcher.width, 0);
  expect(width - (switcher.x + switcher.width)).toBeCloseTo(back.x, 0);
});

test("the view switch of a Task outside Git offers Review with its icon", { tag: "@server-steady" }, async ({
  page,
}) => {
  const taskId = "thread_summary_view_switch_outside_git";
  const task = {
    ...summaryTask(taskId, "Draft the launch announcement", "launch", 100),
    worktree: null,
  };
  await installSummaryFixture(page, [task]);

  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task));
  const viewSwitch = page.locator(".detail-layout-summary caffold-segmented-control[data-detail-view-switch]");
  await expect(viewSwitch.locator("button")).toHaveText(["Conversation", "Review"]);
  await expect(viewSwitch.locator('button[data-segmented-value="conversation"]').locator(VIEW_ICONS.conversation)).toHaveCount(1);
  await expect(viewSwitch.locator('button[data-segmented-value="review"]').locator(VIEW_ICONS.review)).toHaveCount(1);
});

test("keeps the Detail header on its own layer, apart from the layers of the screen under it", { tag: "@server-steady" }, async ({
  page,
}) => {
  const taskId = "thread_summary_own_layer";
  const task = summaryTask(taskId, "Add a dark theme to Settings", "repo-own-layer", 100);
  await installSummaryFixture(page, [task]);

  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task));
  const header = page.locator(".detail-layout-summary");
  await expect(header).toBeVisible();
  expect(await header.evaluate((element) => getComputedStyle(element).willChange)).toBe("transform");
});

test("shows the config directory a Claude Task runs under in Task details", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const taskId = "thread_summary_claude_config_dir";
  const configDir =
    "/Users/someone/Library/Application Support/Claude Accounts/work-account-with-a-long-name/.claude";
  const task = {
    ...summaryTask(taskId, "Work account Task", "repo-claude", 100),
    worktree: null,
    claudeConfigDir: configDir,
  };
  await installEventSourceMock(page, {
    registryKey: "__taskSummaryEventSources",
    autoOpen: true,
  });
  await mockAgentModels(page);
  await page.route(/\/api\/tasks(?:\?|$)/, (route) =>
    route.fulfill({ json: activeTaskProjection([task]) }),
  );
  await page.route(new RegExp(`/api/tasks/${taskId}(?:\\?|$)`), (route) =>
    route.fulfill({ json: summaryDetail(task, 1, "claude") }),
  );

  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task, 1, "claude"));
  const summary = page.locator("caffold-task-detail-summary");
  await summary.getByRole("button", { name: /Task details/ }).click();
  const popover = summary.locator(".task-detail-popover");
  const value = popover.locator('[data-task-info-field="claude-config-dir"]');
  const row = popover.locator(
    '.task-detail-meta-line:has([data-task-info-field="claude-config-dir"])',
  );

  await expect(row).toBeVisible();
  await expect(row.locator(".task-detail-meta-name")).toHaveText("Claude config");
  await expect(value).toHaveText(configDir);
  await expect(row.locator("caffold-copy-value")).toHaveCount(1);
  await expect
    .poll(() =>
      value.evaluate((element) => element.scrollWidth <= element.clientWidth),
    )
    .toBe(true);

  // The name and Copy stand on the middle of the value's first line.
  const firstLine = await row.evaluate((line) => {
    const value = line.querySelector('[data-task-info-field="claude-config-dir"]');
    const range = document.createRange();
    range.selectNodeContents(value);
    const lines = [...range.getClientRects()].filter(({ width, height }) => width > 0 && height > 0);
    const valueMiddle = lines[0].top + lines[0].height / 2;
    const offset = (node) => {
      const rect = node.getBoundingClientRect();
      return Math.abs(rect.top + rect.height / 2 - valueMiddle);
    };
    return {
      lines: new Set(lines.map(({ top }) => Math.round(top))).size,
      name: offset(line.querySelector(".task-detail-meta-name")),
      copy: offset(line.querySelector("caffold-copy-value")),
    };
  });
  expect(firstLine.lines).toBeGreaterThan(1);
  expect(firstLine.name).toBeLessThanOrEqual(1);
  expect(firstLine.copy).toBeLessThanOrEqual(1);
  await captureReviewScreenshot(page, testInfo, "tasks-summary-claude-config-dir-info");
});

// A Task in a worktree Caffold made, working in a folder inside it, on a
// branch whose name is longer than the popover is wide, served from the
// filesystem root so its paths read from `/` and `~`.
const WORKTREE_ROOT =
  "Users/me/Library/Application Support/Caffold/data/worktrees/1737fabc-38e0-4dee-8d60-d875e0cc5f31";
const LONG_BRANCH = "try-ai-text-detectors-on-every-review-surface-before-release";

function worktreeTask(taskId) {
  return {
    ...summaryTask(taskId, "Try the AI text detectors", WORKTREE_ROOT, 100),
    cwd: `/${WORKTREE_ROOT}/frontend`,
    cwdPath: `${WORKTREE_ROOT}/frontend`,
    relativeCwd: "frontend",
    worktree: {
      rootPath: WORKTREE_ROOT,
      repositoryRootPath: "Users/me/Workspace/rust/codger",
      branch: LONG_BRANCH,
      headSha: "1290ff05aa0011",
      relativeCwd: "frontend",
      linked: true,
    },
  };
}

async function serveFromFilesystemRoot(page) {
  await page.route(/\/api\/server\/bootstrap(?:\?|$)/, async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), root: "/", homePath: "Users/me" },
    });
  });
}

test("keeps Task details one width, wrapping a long branch and long paths inside it", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const task = worktreeTask("thread_summary_location_layout");
  await serveFromFilesystemRoot(page);
  await installSummaryFixture(page, [task]);

  await page.goto(`/tasks/${task.taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task));
  const summary = page.locator("caffold-task-detail-summary");
  await summary.getByRole("button", { name: /Task details/ }).click();
  const popover = summary.locator(".task-detail-popover");
  const location = popover.locator('[data-task-info-field="location"]');
  await expect(location.locator(".task-detail-location-repository")).toHaveText(
    "codger/frontend",
  );
  await expect(location.locator(".task-detail-location-branch")).toHaveText(LONG_BRANCH);
  await expect(location.locator(".task-detail-location-worktree")).toHaveText("worktree");
  await location.click();
  await expect(popover.locator(".task-detail-path-value")).toHaveText([
    "~/Workspace/rust/codger",
    `~/${WORKTREE_ROOT.slice("Users/me/".length)}`,
    `~/${WORKTREE_ROOT.slice("Users/me/".length)}/frontend`,
  ]);

  const layout = await popover.evaluate((element) => {
    const rootFontSize = Number.parseFloat(
      getComputedStyle(document.documentElement).fontSize,
    );
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const content = {
      left: box.left + Number.parseFloat(style.paddingLeft),
      right: box.right - Number.parseFloat(style.paddingRight),
    };

    const lines = (node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return new Set(
        [...range.getClientRects()]
          .filter(({ width, height }) => width > 0 && height > 0)
          .map(({ top }) => Math.round(top)),
      ).size;
    };

    const location = element.querySelector(".task-detail-location");
    const chevron = location
      .querySelector(".task-detail-location-chevron")
      .getBoundingClientRect();
    const words = [
      ...element.querySelectorAll(
        ".task-detail-location-parts > span, .task-detail-path-value, .task-detail-meta-line > span",
      ),
    ];
    const copies = [...element.querySelectorAll(".task-detail-path caffold-copy-value")]
      .map((copy) => copy.getBoundingClientRect());

    // How far each icon, the chevron, and each Copy stand from the middle of
    // the first line of the words they go with.
    const firstLineMiddle = (node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const first = [...range.getClientRects()].find(({ width, height }) => width > 0 && height > 0);
      return first.top + first.height / 2;
    };

    const offFirstLine = (node, words) => {
      const rect = node.getBoundingClientRect();
      return Math.abs(rect.top + rect.height / 2 - firstLineMiddle(words));
    };

    const repository = location.querySelector(".task-detail-location-repository");
    const branch = location.querySelector(".task-detail-location-branch");
    return {
      rootFontSize,
      viewportWidth: document.documentElement.clientWidth,
      left: box.left,
      width: box.width,
      scrollsSideways: element.scrollWidth > element.clientWidth,
      wordsInside: words.every((word) => {
        const rect = word.getBoundingClientRect();
        return rect.left >= content.left - 0.5 && rect.right <= content.right + 0.5 &&
          word.scrollWidth <= word.clientWidth + 1;
      }),
      chevronAtEnd: Math.abs(chevron.right - location.getBoundingClientRect().right) <=
        Number.parseFloat(getComputedStyle(location).paddingRight) + 0.5,
      copiesAtEnd: copies.every((copy) => copy.right <= content.right + 0.5),
      branchLines: lines(element.querySelector(".task-detail-location-branch")),
      offFirstLine: [
        offFirstLine(repository.querySelector("svg"), repository.querySelector(":scope > span:not(.sr-only)")),
        offFirstLine(branch.querySelector("svg"), branch.querySelector(":scope > span:not(.sr-only)")),
        offFirstLine(
          location.querySelector(".task-detail-location-chevron"),
          repository.querySelector(":scope > span:not(.sr-only)"),
        ),
        ...[...element.querySelectorAll(".task-detail-path")].map((path) =>
          offFirstLine(path.querySelector("caffold-copy-value"), path.querySelector(".task-detail-path-value"))),
      ],
      worktreeLines: lines(
        element.querySelector('[data-task-info-path="worktree"] .task-detail-path-value'),
      ),
    };
  });

  if (testInfo.project.name === "phone") {
    // As Note details does: from the left inset, no wider than the viewport
    // less 1.5rem.
    expect(Math.abs(layout.left - 0.5 * layout.rootFontSize)).toBeLessThan(1);
    expect(
      Math.abs(layout.width - (layout.viewportWidth - 1.5 * layout.rootFontSize)),
    ).toBeLessThan(1);
  } else {
    expect(Math.abs(layout.width - 28 * layout.rootFontSize)).toBeLessThan(1);
  }
  expect(layout.scrollsSideways).toBe(false);
  expect(layout.wordsInside).toBe(true);
  expect(layout.chevronAtEnd).toBe(true);
  expect(layout.copiesAtEnd).toBe(true);
  expect(layout.worktreeLines).toBeGreaterThan(1);
  // A wrapped line keeps its icon, the chevron, and Copy on its first line.
  for (const offset of layout.offFirstLine) {
    expect(offset).toBeLessThanOrEqual(1);
  }
  if (testInfo.project.name === "phone") {
    expect(layout.branchLines).toBeGreaterThan(1);
  }
  await captureReviewScreenshot(page, testInfo, "tasks-summary-location-paths");
});

test("unfolds the paths from the location line and copies each value, folding again once the popover closes", { tag: "@server-steady" }, async ({
  context,
  page,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const task = worktreeTask("thread_summary_location_copy");
  await serveFromFilesystemRoot(page);
  await installSummaryFixture(page, [task]);

  await page.goto(`/tasks/${task.taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task));
  const summary = page.locator("caffold-task-detail-summary");
  const detailsButton = summary.getByRole("button", { name: /Task details/ });
  await detailsButton.click();
  const popover = summary.locator(".task-detail-popover");
  const location = popover.locator('[data-task-info-field="location"]');
  const paths = popover.locator(".task-detail-paths");
  await expect(location).toHaveAttribute("aria-expanded", "false");
  await expect(paths).toBeHidden();

  await location.click();
  await expect(location).toHaveAttribute("aria-expanded", "true");
  await expect(paths).toBeVisible();

  const worktree = popover.locator('[data-task-info-path="worktree"]');
  await setPageDisplayLocale(page, "ja");
  const copyWorktree = worktree.locator(".copy-value-button");
  await expect(copyWorktree).toHaveAccessibleName("ワークツリーパスをコピー");
  await expect(copyWorktree.locator("svg rect")).toBeVisible();
  await copyWorktree.click();
  await expect(copyWorktree).toHaveAccessibleName("コピーしました");
  await expect(copyWorktree.locator('svg path[d="m20 6-11 11-5-5"]')).toBeVisible();
  await expect(worktree.locator('.copy-value-button[data-copy-state="copied"]')).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(
    `~/${WORKTREE_ROOT.slice("Users/me/".length)}`,
  );

  await setPageDisplayLocale(page, "en");
  await popover.getByRole("button", { name: "Copy Task ID" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(
    task.taskId,
  );

  await page.keyboard.press("Escape");
  await expect(popover).toBeHidden();
  await detailsButton.click();
  await expect(location).toHaveAttribute("aria-expanded", "false");
  await expect(paths).toBeHidden();
});

test("reaches the location line and each Copy from the keyboard inside Task details", { tag: "@server-steady" }, async ({
  page,
}) => {
  const task = worktreeTask("thread_summary_location_keys");
  await installSummaryFixture(page, [task]);

  await page.goto(`/tasks/${task.taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task));
  await activateActionHintIntoPopover(page, /Task details, idle$/);
  const popover = page.locator("caffold-task-detail-summary .task-detail-popover");
  const hint = popoverActionHintDialog(page);
  await expect(hint.getByRole("button", { name: / — Copy Task ID$/ })).toBeVisible();
  const showPaths = hint.getByRole("button", { name: / — Show paths$/ });
  const code = await showPaths.getAttribute("data-action-hint-code");
  await page.keyboard.type(code.toLowerCase());
  await expect(popover.locator(".task-detail-paths")).toBeVisible();

  await popover.locator('[data-task-info-field="location"]').focus();
  await page.keyboard.press("f");
  await expect(hint).toBeVisible();
  for (const name of ["Repository path", "Worktree path", "Working directory path"]) {
    await expect(
      hint.getByRole("button", { name: new RegExp(` — Copy ${name.toLowerCase()}$`) }),
    ).toBeVisible();
  }
  await expect(hint.getByRole("button", { name: / — Hide paths$/ })).toBeVisible();
});

test("aligns the browser link with Pin and Archive in Task details", { tag: ["@all-viewports", "@webkit"] }, async ({
  page, browserName,
}) => {
  const task = summaryTask("thread_summary_browser_rows", "Browser actions", "repo-browser", 100);
  await installSummaryFixture(page, [task]);

  await page.goto(`/tasks/${task.taskId}`);
  await emitTaskDetailBootstrap(page, { ...summaryDetail(task), browserPrepared: true, previewCount: 3 });
  const summary = page.locator("caffold-task-detail-summary");
  await summary.getByRole("button", { name: /Task details/ }).click();

  const actions = summary.locator("caffold-task-detail-info-actions");
  const pin = actions.locator('[data-task-info-action="pin"]');
  const archive = actions.locator('[data-task-info-action="archive"]');

  function rowLayout(row) {
    return row.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const icon = element.querySelector(".task-detail-action-icon").getBoundingClientRect();
      const label = element.querySelector(".task-detail-action-label").getBoundingClientRect();
      const description = element.querySelector(".task-detail-action-description");
      const detail = description.getBoundingClientRect();

      return {
        left: box.left,
        right: box.right,
        iconLeft: icon.left,
        iconTop: icon.top - box.top,
        iconWidth: icon.width,
        labelLeft: label.left,
        labelTop: label.top - box.top,
        descriptionLeft: detail.left,
        descriptionTop: detail.top - label.top,
        bottomPadding: box.bottom - detail.bottom,
        descriptionColor: getComputedStyle(description).color,
        textDecoration: getComputedStyle(element).textDecorationLine,
      };
    });
  }

  const pinLayout = await rowLayout(pin);
  expect(await rowLayout(archive)).toEqual(pinLayout);

  const link = actions.getByRole("link", { name: "Browser view", exact: true });
  await expect(link).toHaveAccessibleDescription("Watch this Task's current browser tab.");
  await expect(link).toHaveAttribute("href", `/tasks/${task.taskId}/browser`);
  expect(await rowLayout(link)).toEqual(pinLayout);
  const previews = actions.locator('[data-task-info-action="pin"] + [data-task-info-action="previews"]');
  await expect(previews.locator('svg path[d="M2 8h20"]')).toHaveCount(1);
  await expect(link.locator('svg path[d="M2 12h20"]')).toHaveCount(1);
  expect(await rowLayout(previews)).toEqual(pinLayout);
  await expect(actions.locator('[data-task-info-action="previews"] + a')).toHaveAttribute(
    "data-task-info-action", "view-browser",
  );

  // macOS WebKit uses Option+Tab to include links in keyboard navigation.
  const next = browserName === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
  await pin.focus();
  await page.keyboard.press(next);
  await expect(previews).toBeFocused();
  await page.keyboard.press(next);
  await expect(link).toBeFocused();
});

test("puts each action's badge on the action's icon, clear of its label", { tag: "@server-steady" }, async ({
  page,
}) => {
  const task = summaryTask("thread_summary_action_badges", "Action badges", "repo-badges", 100);
  await installSummaryFixture(page, [task]);

  await page.goto(`/tasks/${task.taskId}`);
  await emitTaskDetailBootstrap(page, { ...summaryDetail(task), browserPrepared: true, previewCount: 3 });
  const popover = page.locator("caffold-task-detail-summary .task-detail-popover");
  await page.getByRole("button", { name: /Task details, idle$/ }).press("Enter");
  await expect(popover.getByRole("link", { name: "Browser view" })).toBeVisible();

  const previews = popover.locator('[data-task-info-action="previews"]');
  await expect(previews).toContainText("Web previews (3)");
  await popover.locator('[data-task-info-action="pin"]').focus();
  await page.keyboard.press("f");
  const hint = popoverActionHintDialog(page);
  for (const [action, name] of [
    ["pin", "Pin task"],
    ["previews", "Web previews (3)"],
    ["view-browser", "Browser view"],
    ["fork", "Fork task"],
    ["archive", "Archive task"],
  ]) {
    const row = popover.locator(`[data-task-info-action="${action}"]`);
    const badge = hint.getByRole("button", {
      name: new RegExp(` — ${RegExp.escape(name)}$`),
    });
    await expect(badge).toBeVisible();
    await expect.poll(async () => {
      const [badgeBox, icon, label] = await Promise.all([
        badge.boundingBox(),
        row.locator(".task-detail-action-icon").boundingBox(),
        row.locator(".task-detail-action-label").boundingBox(),
      ]);
      return {
        centered:
          Math.abs(badgeBox.x + badgeBox.width / 2 - (icon.x + icon.width / 2)) <= 0.5 &&
          Math.abs(badgeBox.y + badgeBox.height / 2 - (icon.y + icon.height / 2)) <= 0.5,
        clearOfLabel: badgeBox.x + badgeBox.width <= label.x + 0.5,
      };
    }, { message: name }).toEqual({ centered: true, clearOfLabel: true });
  }

  await setPageDisplayLocale(page, "ko");
  await expect(previews).toContainText("웹 프리뷰 (3)");
  await expect(popover.locator('[data-task-info-action="pin"] .task-detail-action-svg')).toBeVisible();
  await expect(popover.locator('[data-task-info-action="view-browser"] .task-detail-action-svg')).toBeVisible();
  await expect(popover.locator('[data-task-info-action="fork"] .task-detail-action-svg')).toBeVisible();
  await expect(popover.locator('[data-task-info-action="archive"] .task-detail-action-svg')).toBeVisible();
});

test("keeps the task info leaf and popover stable across canonical sync", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const taskId = "thread_summary_stable";
  const task = summaryTask(taskId, "Stable summary", "repo-stable", 100);
  await installSummaryFixture(page, [task]);

  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task));
  const summary = page.locator("caffold-task-detail-summary");
  const detailHeader = page.locator(".detail-layout-summary");
  await expect(summary.locator(".task-detail-heading")).toBeVisible();
  await expect(
    detailHeader.getByRole("button", { name: "Open Git and GitHub" }),
  ).toHaveCount(1);
  const taskDetailsButton = summary.getByRole("button", {
    name: /Task details/,
  });
  const taskDetailsPopover = summary.locator(".task-detail-popover");
  await page.evaluate((nodes) => {
    window.__taskSummaryNodes = nodes;
  }, await summaryNodes(summary));

  await taskDetailsButton.click();
  await expect(taskDetailsPopover).toBeVisible();
  await expect(
    taskDetailsPopover.locator('[data-task-info-field="title"]'),
  ).toHaveText("Stable summary");
  await expect(
    taskDetailsPopover.locator('[data-task-info-action="fork"]'),
  ).toBeEnabled();

  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent("caffold:icons-ready"));
  });
  await expect(taskDetailsButton.locator(".task-action-icon")).toHaveCount(1);
  await expect
    .poll(() => summaryNodeState(page))
    .toEqual({ ...stableSummaryNodes, infoOpen: true });

  const activeTask = {
    ...task,
    ...canonicalTaskState("active", {
      turnId: "turn_summary_live",
      latestTurnStatus: "inProgress",
    }),
    title: "Canonical summary update",
    updatedMs: task.updatedMs + 1,
    recencyMs: task.recencyMs + 1,
  };
  await emitSummarySync(
    page,
    taskId,
    summaryDetail(activeTask, 2),
    "summary-state-update",
  );
  await expect(summary.locator(".task-detail-heading > h2")).toHaveText("Canonical summary update");
  await expect(
    taskDetailsPopover.locator('[data-task-info-field="title"]'),
  ).toHaveText("Canonical summary update");
  await expect(taskDetailsButton).toHaveAttribute("title", "Status: active");
  await expect(
    taskDetailsPopover.locator('[data-task-info-field="status"]'),
  ).toHaveText("active");
  await expect(
    taskDetailsPopover.locator('[data-task-info-action="archive"]'),
  ).toBeDisabled();
  await expect(
    taskDetailsPopover.locator('[data-task-info-action="fork"]'),
  ).toBeDisabled();
  await expect(
    taskDetailsPopover.locator('[data-task-info-action="fork"]'),
  ).toHaveCSS("cursor", "default");
  // A row that cannot be used now says why where it says what it does.
  await expect(
    taskDetailsPopover.locator(
      '[data-task-info-action="fork"] .task-detail-action-description',
    ),
  ).toHaveText("Available when the Task is idle.");
  await expect(
    taskDetailsPopover.locator(
      '[data-task-info-action="archive"] .task-detail-action-description',
    ),
  ).toHaveText("Available when the Task is idle.");
  await expect
    .poll(() => summaryNodeState(page))
    .toEqual({ ...stableSummaryNodes, infoOpen: true });

  const [buttonBox, popoverBox] = await Promise.all([
    taskDetailsButton.boundingBox(),
    taskDetailsPopover.boundingBox(),
  ]);
  expect(buttonBox).not.toBeNull();
  expect(popoverBox).not.toBeNull();
  expect(popoverBox.x).toBeGreaterThanOrEqual(7);
  expect(popoverBox.x + popoverBox.width).toBeLessThanOrEqual(
    page.viewportSize().width - 7,
  );
  expect(popoverBox.y).toBeGreaterThanOrEqual(
    buttonBox.y + buttonBox.height + 4,
  );
  expect(buttonBox.x + buttonBox.width / 2).toBeGreaterThanOrEqual(
    popoverBox.x - 1,
  );
  expect(buttonBox.x + buttonBox.width / 2).toBeLessThanOrEqual(
    popoverBox.x + popoverBox.width + 1,
  );
  const forkActionVisible = await taskDetailsPopover.evaluate((popover, action) => {
    const actionBox = action.getBoundingClientRect();
    const popoverBox = popover.getBoundingClientRect();
    return {
      bottom: actionBox.bottom <= popoverBox.bottom + 1,
      top: actionBox.top >= popoverBox.top - 1,
    };
  }, await taskDetailsPopover.locator('[data-task-info-action="fork"]').elementHandle());
  expect(forkActionVisible).toEqual({ bottom: true, top: true });
  await captureReviewScreenshot(page, testInfo, "tasks-summary-live-popover");
});

test("offers Git and GitHub from the listed Section before Task details arrive", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const repositoryTask = summaryTask("thread_summary_repository", "Repository work", "repo-header", 200);
  const folderTask = {
    ...summaryTask("thread_summary_folder", "Folder work", "notes-header", 100),
    worktree: null,
  };
  await installSummaryFixture(page, [repositoryTask, folderTask]);

  // Details arrive only when the test hands them over, whether the page waits
  // on the stream or has fallen back to reading them.
  const handedOver = new Set();
  const heldReads = [];
  await page.route(/\/api\/tasks\/thread_summary_(?:repository|folder)(?:\?|$)/, (route) => {
    const task = [repositoryTask, folderTask].find((candidate) =>
      route.request().url().includes(candidate.taskId));
    if (handedOver.has(task.taskId)) {
      return route.fulfill({ json: summaryDetail(task) });
    }
    heldReads.push({ route, task });
  });

  const handOverDetails = async (task) => {
    handedOver.add(task.taskId);
    for (const read of heldReads.filter((held) => held.task === task)) {
      await read.route.fulfill({ json: summaryDetail(task) });
    }
    await page.evaluate(
      (detail) => window.__caffoldTaskSse.bootstrap(detail),
      summaryDetail(task),
    );
  };

  const header = page.locator(".detail-layout-summary");
  const heading = header.locator("caffold-task-detail-summary .task-detail-heading > h2");
  const viewSwitch = header.locator("caffold-segmented-control[data-detail-view-switch]");
  const git = header.locator("caffold-task-detail-git");
  const gitButton = git.locator(":scope > .task-git-button");
  const headerHeight = () =>
    header.evaluate((element) => element.getBoundingClientRect().height);

  await page.goto(`/tasks/${repositoryTask.taskId}`);
  await expect(heading).toHaveText("Repository work");
  await expect(viewSwitch).toBeHidden();
  await expect(gitButton).toBeVisible();
  await expect(gitButton).toBeDisabled();
  const gitBoxBeforeDetails = await gitButton.boundingBox();
  const repositoryHeightBeforeDetails = await headerHeight();
  await captureReviewScreenshot(page, testInfo, "tasks-header-repository-before-details");
  await handOverDetails(repositoryTask);
  await expect(viewSwitch).toBeVisible();
  await expect(gitButton).toBeEnabled();
  expect(await gitButton.boundingBox()).toEqual(gitBoxBeforeDetails);
  expect(await headerHeight()).toBe(repositoryHeightBeforeDetails);
  await captureReviewScreenshot(page, testInfo, "tasks-header-repository");

  await page.goto(`/tasks/${folderTask.taskId}`);
  await expect(heading).toHaveText("Folder work");
  await expect(viewSwitch).toBeHidden();
  await expect(git).toBeHidden();
  const folderHeightBeforeDetails = await headerHeight();
  await captureReviewScreenshot(page, testInfo, "tasks-header-folder-before-details");
  await handOverDetails(folderTask);
  await expect(viewSwitch).toBeVisible();
  await expect(git).toBeHidden();
  // The view switch arrives with the details into a row already kept for it.
  expect(await headerHeight()).toBe(folderHeightBeforeDetails);
  await captureReviewScreenshot(page, testInfo, "tasks-header-folder");
});

test("keeps Git menu names on one line when the language changes or an icon is missing", { tag: "@all-viewports" }, async ({ page }, testInfo) => {
  const task = summaryTask("thread_git_menu", "Repository task", "repo-menu", 100);
  await installSummaryFixture(page, [task]);
  await page.goto(`/tasks/${task.taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task));
  const git = page.locator("caffold-task-detail-git");
  await git.getByRole("button", { name: "Open Git and GitHub" }).click();
  const menu = git.locator(".task-git-popover");
  await expect(menu.getByRole("button", { name: "Log", exact: true }).locator("svg")).toBeVisible();

  await setPageDisplayLocale(page, "ko");
  const log = menu.getByRole("button", { name: "로그", exact: true });
  await expect(log.locator("svg")).toBeVisible();
  const label = log.locator(".task-git-action-label");
  const reference = await menu.getByRole("button", { name: "비교" }).locator(".task-git-action-label").boundingBox();
  const measure = (target) => target.evaluate((name) => {
    const range = document.createRange();
    range.selectNodeContents(name);
    return { left: name.getBoundingClientRect().left, lines: range.getClientRects().length };
  });
  expect(await measure(label)).toEqual({ left: reference.x, lines: 1 });
  await captureReviewScreenshot(page, testInfo, "git-menu-ko");

  await setPageDisplayLocale(page, "ja");
  const japaneseLog = menu.getByRole("button", { name: "ログ", exact: true });
  await expect(japaneseLog.locator("svg")).toBeVisible();
  const japaneseCompare = await menu.getByRole("button", { name: "比較", exact: true }).locator(".task-git-action-label").boundingBox();
  const japaneseLabel = japaneseLog.locator(".task-git-action-label");
  expect(await measure(japaneseLabel)).toEqual({ left: japaneseCompare.x, lines: 1 });
  await captureReviewScreenshot(page, testInfo, "git-menu-ja");

  await setPageDisplayLocale(page, "es");
  const spanishLog = menu.getByRole("button", { name: "Historial", exact: true });
  await expect(spanishLog.locator("svg")).toBeVisible();
  const spanishCompare = await menu.getByRole("button", { name: "Comparar", exact: true }).locator(".task-git-action-label").boundingBox();
  const spanishLabel = spanishLog.locator(".task-git-action-label");
  expect(await measure(spanishLabel)).toEqual({ left: spanishCompare.x, lines: 1 });
  await captureReviewScreenshot(page, testInfo, "git-menu-es");

  for (const { locale, comparison, history } of [
    { locale: "zh-Hans", comparison: "比较", history: "日志" },
    { locale: "zh-Hant", comparison: "比較", history: "記錄" },
    { locale: "de", comparison: "Vergleichen", history: "Verlauf" },
    { locale: "ru", comparison: "Сравнить", history: "История" },
  ]) {
    await setPageDisplayLocale(page, locale);
    const localizedLog = menu.getByRole("button", { name: history, exact: true });
    await expect(localizedLog.locator("svg")).toBeVisible();
    const localizedCompare = menu.getByRole("button", { name: comparison, exact: true }).locator(".task-git-action-label");
    const origin = await localizedCompare.boundingBox();
    expect(await measure(localizedLog.locator(".task-git-action-label"))).toEqual({ left: origin.x, lines: 1 });
    await captureReviewScreenshot(page, testInfo, `git-menu-${locale.toLowerCase()}`);
  }

  await setPageDisplayLocale(page, "es");
  await spanishLog.locator("svg").evaluate((icon) => icon.remove());
  expect(await measure(spanishLabel)).toEqual({ left: spanishCompare.x, lines: 1 });
});

// Folders as the server lists them, below a server root of `/`. A path in
// `hold` answers only once its promise settles.
async function installFolders(page, listings, { hold = new Map() } = {}) {
  const requests = [];
  await page.route(/\/api\/list(?:\?|$)/, async (route) => {
    const path = new URL(route.request().url()).searchParams.get("path") ?? "";
    requests.push(path);
    await hold.get(path);
    if (!(path in listings)) {
      return route.fulfill({
        status: 404,
        json: { error: { code: "not_found", message: `path not found: ${path}` } },
      });
    }
    return route.fulfill({
      json: {
        root: "/",
        path,
        git: null,
        entries: listings[path].map((name) => ({
          name,
          path: [path, name].filter(Boolean).join("/"),
          kind: "directory",
          isSymlink: false,
          supported: true,
          gitIgnored: false,
          git: null,
        })),
      },
    });
  });
  return requests;
}

function forkDialog(page) {
  return formDialog(page, { name: "Fork task" });
}

function folderRow(dialog, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const exact = new RegExp(`^${escaped}$`);
  return dialog.locator("caffold-file-tree button.file-tree-entry").filter({
    has: dialog.page().locator(".file-tree-name", { hasText: exact }),
  });
}

// Opens the fork dialog from the Task's details.
async function openForkDialog(page) {
  const summary = page.locator("caffold-task-detail-summary");
  await summary.getByRole("button", { name: /Task details/ }).click();
  await summary
    .locator('.task-detail-popover [data-task-info-action="fork"]')
    .click();
  const dialog = forkDialog(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

test("updates Fork and Archive in the open Task details as background work ends", { tag: "@server-changes" }, async ({ page }) => {
  const task = {
    ...summaryTask("thread-muse-background", "Busy tools", "project", 100),
    backgroundWork: true,
    backgroundBlocksArchive: true,
  };
  await installSummaryFixture(page, [task]);
  await page.goto(`/tasks/${task.taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task, 1, "muse"));
  const summary = page.locator("caffold-task-detail-summary");
  await summary.getByRole("button", { name: /Task details/ }).click();
  const fork = summary.locator('[data-task-info-action="fork"]');
  const archive = summary.locator('[data-task-info-action="archive"]');
  await expect(fork).toBeDisabled();
  await expect(archive).toBeDisabled();

  const idle = summaryTask(task.taskId, task.title, "project", 100);
  await emitSummarySync(page, task.taskId, summaryDetail(idle, 2, "muse"), "state");
  await expect(fork).toBeEnabled();
  await expect(archive).toBeEnabled();
});

test("background work can block Fork without blocking Archive", { tag: "@server-steady" }, async ({ page }) => {
  const task = {
    ...summaryTask("thread-claude-background", "Background review", "project", 100),
    backgroundWork: true,
  };
  await installSummaryFixture(page, [task]);
  await page.goto(`/tasks/${task.taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task, 1, "claude"));
  const summary = page.locator("caffold-task-detail-summary");
  await summary.getByRole("button", { name: /Task details/ }).click();
  await expect(summary.locator('[data-task-info-action="fork"]')).toBeDisabled();
  await expect(summary.locator('[data-task-info-action="archive"]')).toBeEnabled();
});

for (const provider of ["codex", "claude", "grok", "antigravity", "copilot", "muse", "goose"]) {
test(`forks an idle ${provider} Task into a chosen folder and opens the distinct child`, { tag: "@server-changes" }, async ({
  page,
}) => {
  const sourceTaskId = "thread_summary_fork_source";
  const childTaskId = "thread_summary_fork_child";
  const rootPath = "repo-fork";
  const source = {
    ...summaryTask(sourceTaskId, "Source task", rootPath, 100),
    worktree: null,
  };
  const child = {
    ...summaryTask(childTaskId, "Fork of Source task", `${rootPath}/other`, 101),
    worktree: null,
  };
  const childDetail = { ...summaryDetail(child), provider };
  const childFork = createdTaskResponse(childDetail, {
    section: {
      id: "section-fork-other",
      name: `${rootPath}/other`,
      repository: false,
    },
    beforeSectionId: "fixture-section-1",
    beforeTaskId: null,
  });
  let releaseFork;
  const forkGate = new Promise((resolve) => {
    releaseFork = resolve;
  });
  let observeFork;
  const forkObserved = new Promise((resolve) => {
    observeFork = resolve;
  });
  const forkBodies = [];
  await installSummaryFixture(page, [source]);
  await installFolders(page, {
    [rootPath]: ["docs", "other"],
    [`${rootPath}/other`]: [],
  });
  await page.route(`**/api/tasks/${sourceTaskId}/fork`, async (route) => {
    expect(route.request().method()).toBe("POST");
    forkBodies.push(route.request().postDataJSON());
    observeFork();
    await forkGate;
    await route.fulfill({ json: childFork });
  });
  await page.route(
    new RegExp(`/api/tasks/${childTaskId}(?:\\?|$)`),
    (route) => route.fulfill({ json: childDetail }),
  );

  await page.goto(`/tasks/${sourceTaskId}`);
  await emitTaskDetailBootstrap(page, { ...summaryDetail(source), provider });
  const summary = page.locator("caffold-task-detail-summary");
  await activateActionHintIntoPopover(page, /Task details, idle$/);
  const popover = summary.locator(".task-detail-popover");
  const forkButton = popover.locator('[data-task-info-action="fork"]');
  await expect(forkButton).toBeEnabled();
  await expect(forkButton.locator(SPLIT_ICON)).toHaveCount(1);

  const hint = popoverActionHintDialog(page);
  await expect(hint).toBeVisible();
  const forkHint = hint.getByRole("button", { name: / — Fork task$/ });
  const forkCode = await forkHint.getAttribute("data-action-hint-code");
  expect(forkCode).toBeTruthy();
  await page.keyboard.type(forkCode.toLowerCase());

  // Opening the dialog forks nothing yet.
  const dialog = forkDialog(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[slot="description"]')).toHaveText([
    "Copies this Task's conversation into a new Task in the folder you choose.",
    "Files are not copied.",
  ]);
  const field = dialog.locator("caffold-task-directory-field");
  await expect(field).toHaveAttribute("data-node", "browsing");
  await expect(field.locator(".task-directory-field-path")).toHaveText(rootPath);
  await expect(field.locator(".task-directory-field-chevron")).toBeHidden();

  await folderRow(dialog, "other").click();
  await expect(field.locator(".task-directory-field-path")).toHaveText(
    `${rootPath}/other`,
  );
  await expect(field).toHaveAttribute("data-node", "browsing");

  const submit = dialog.locator('[data-task-fork-action="fork"]');
  await submit.click();
  await forkObserved;
  await expect(submit).toBeDisabled();
  await expect(submit).toHaveText("Forking…");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  releaseFork();

  await expect(page).toHaveURL(new RegExp(`/tasks/${childTaskId}$`));
  await expect(dialog).toBeHidden();
  await expect(page.locator("caffold-task-detail-summary .task-detail-heading > h2")).toHaveText(
    "Fork of Source task",
  );
  await expect(
    page.locator("caffold-task-navigator .task-row-title"),
  ).toHaveText(["Fork of Source task", "Source task"]);
  expect(forkBodies).toEqual([{ cwd: `${rootPath}/other` }]);
});

}

test("the fork dialog keeps its size from opening while folders are browsed and a path is typed", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const rootPath = "repo-fork-size";
  const task = {
    ...summaryTask("thread_fork_size", "Worktree task", `${rootPath}-worktree`, 100),
    worktree: {
      rootPath: `${rootPath}-worktree`,
      repositoryRootPath: rootPath,
      branch: "a-branch-name-long-enough-to-matter-in-a-sentence",
      headSha: "0123456789abcdef",
      relativeCwd: "",
      linked: true,
    },
  };
  await installSummaryFixture(page, [task]);
  let releaseFirstFolders;
  const firstFolders = new Promise((resolve) => {
    releaseFirstFolders = resolve;
  });
  const listRequests = await installFolders(
    page,
    {
      [rootPath]: Array.from({ length: 30 }, (_, index) => `folder-${index}`),
      [`${rootPath}/folder-0`]: [],
    },
    { hold: new Map([[rootPath, firstFolders]]) },
  );

  await page.goto(`/tasks/${task.taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task));
  const dialog = await openForkDialog(page);
  const size = () =>
    dialog.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return [Math.round(box.width), Math.round(box.height)];
    });
  // Opened while its first folders are on their way, the dialog already has
  // the size it keeps.
  await expect.poll(() => listRequests.includes(rootPath)).toBe(true);
  const waiting = await size();
  releaseFirstFolders();
  await expect(dialog.locator('[slot="description"]').nth(1)).toHaveText(
    "The new Task won't have the changes in this Task's worktree.",
  );
  const field = dialog.locator("caffold-task-directory-field");
  await expect(field.locator(".task-directory-field-path")).toHaveText(rootPath);
  await expect(folderRow(dialog, "folder-29")).toHaveCount(1);
  const opened = await size();
  expect(opened).toEqual(waiting);

  // With no list toggle, the edit glyph sits as far from the box's right edge
  // as the folder glyph from its left.
  const insets = await field.evaluate((element) => {
    const root = element.shadowRoot;
    const box = root.querySelector(".task-directory-field-box").getBoundingClientRect();
    const folder = root.querySelector(".task-directory-field-icon svg").getBoundingClientRect();
    const edit = root.querySelector(".task-directory-field-edit svg").getBoundingClientRect();
    return { left: folder.left - box.left, right: box.right - edit.right };
  });
  expect(Math.abs(insets.left - insets.right)).toBeLessThanOrEqual(1);
  // One row: the path, its glyphs, and the edit button share the box's middle.
  const middles = await field.evaluate((element) => {
    const root = element.shadowRoot;
    const middle = (selector) => {
      const box = root.querySelector(selector).getBoundingClientRect();
      return Math.round((box.top + box.bottom) / 2);
    };
    return [
      middle(".task-directory-field-box"),
      middle(".task-directory-field-icon"),
      middle(".task-directory-field-path"),
      middle(".task-directory-field-edit"),
    ];
  });
  expect(new Set(middles).size, `${middles}`).toBe(1);
  await captureReviewScreenshot(page, testInfo, "task-fork-dialog");

  // Into an empty folder: only the parent row where thirty folders were.
  await folderRow(dialog, "folder-0").click();
  await expect(field.locator(".task-directory-field-path")).toHaveText(
    `${rootPath}/folder-0`,
  );
  await expect(field.locator("caffold-file-tree .file-tree-name")).toHaveText([".."]);
  expect(await size()).toEqual(opened);

  // Typing a path into a folder that cannot be listed.
  await field.getByRole("button", { name: "Type a path" }).click();
  await expect(field).toHaveAttribute("data-node", "editing");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("nowhere/missing");
  await expect(field.locator(".task-directory-field-error")).toHaveText(
    "path not found: nowhere",
  );
  expect(await size()).toEqual(opened);
});

test("Escape in the fork dialog's path input steps back to its folder list before it closes the dialog", { tag: ["@server-steady", "@webkit"] }, async ({
  page,
}) => {
  const rootPath = "repo-fork-escape";
  const task = summaryTask("thread_fork_escape", "Fork from a folder", rootPath, 100);
  await installSummaryFixture(page, [task]);
  await installFolders(page, { [rootPath]: ["src"] });
  await page.goto(`/tasks/${task.taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task));

  const dialog = await openForkDialog(page);
  const field = dialog.locator("caffold-task-directory-field");
  await expect(folderRow(dialog, "src")).toBeVisible();
  await field.getByRole("button", { name: "Type a path" }).click();
  await expect(field).toHaveAttribute("data-node", "editing");

  await page.keyboard.press("Escape");
  await expect(field).toHaveAttribute("data-node", "browsing");
  await expect(formDialogWindow(dialog)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(formDialogWindow(dialog)).toBeHidden();
});

test("pins and unpins the open Task, holding the button until the list reads it back", { tag: "@server-changes" }, async ({
  page,
}) => {
  const rootPath = "repo-pin";
  const other = summaryTask("thread_pin_other", "Other task", rootPath, 200);
  const target = summaryTask("thread_pin_target", "Pinned task", rootPath, 100);
  const state = { pinned: [], order: [other, target] };
  const requests = [];
  let holdList = null;
  await installSummaryFixture(page, [other, target]);
  await page.route(/\/api\/tasks(?:\?|$)/, async (route) => {
    await holdList;
    await route.fulfill({
      json: {
        pinned: state.pinned.map((task) => ({
          sectionId: "section-pin",
          task: activeListTask(task),
        })),
        sections: [
          {
            id: "section-pin",
            name: rootPath,
            repository: true,
            tasks: state.order.map(activeListTask),
          },
        ],
        unsectioned: [],
      },
    });
  });
  let releasePin;
  const pinGate = new Promise((resolve) => {
    releasePin = resolve;
  });
  await page.route(/\/api\/tasks\/thread_pin_target\/(pin|unpin)$/, async (route) => {
    const action = new URL(route.request().url()).pathname.split("/").at(-1);
    requests.push(action);
    if (action === "pin") {
      await pinGate;
      state.order = state.order.filter((task) => task !== target);
      state.pinned = [target];
    } else {
      state.pinned = [];
      state.order = [target, ...state.order];
    }
    await route.fulfill({
      json: { taskId: target.taskId, pinned: action === "pin", changed: true },
    });
  });

  await page.goto(`/tasks/${target.taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(target));
  const summary = page.locator("caffold-task-detail-summary");
  await summary.getByRole("button", { name: /Task details/ }).click();
  const popover = summary.locator(".task-detail-popover");
  const pin = popover.locator(
    '[data-task-info-action="pin"], [data-task-info-action="unpin"]',
  );
  const pinLabel = pin.locator(".task-detail-action-label");
  await expect(pin.locator(".task-detail-action-description")).toHaveText(
    "Keep it at the top of the Task list.",
  );
  await expect(pinLabel).toHaveText("Pin task");
  await expect(pin.locator(PIN_ICON)).toHaveCount(1);

  let releaseList;
  holdList = new Promise((resolve) => {
    releaseList = resolve;
  });
  await pin.click();
  await expect.poll(() => requests).toEqual(["pin"]);
  await expect(pinLabel).toHaveText("Pinning...");
  await expect(pin).toBeDisabled();
  await expect(pin.locator(BUSY_ICON)).toHaveCount(1);
  const listRead = page.waitForRequest(/\/api\/tasks(?:\?|$)/);
  releasePin();
  await listRead;
  await expect(pinLabel).toHaveText("Pinning...");
  releaseList();

  await expect(pinLabel).toHaveText("Unpin task");
  await expect(pin).toBeEnabled();
  await expect(pin.locator(PIN_OFF_ICON)).toHaveCount(1);
  await expect(pin.locator(".task-detail-action-description")).toHaveText(
    "Return it to its Section.",
  );
  const list = page.locator("caffold-active-task-list");
  const pinnedGroup = list.locator(".task-repository-group[data-task-pinned]");
  await expect(pinnedGroup.locator(".task-row-title")).toHaveText(["Pinned task"]);
  const section = list.locator(
    '.task-repository-group[data-task-repository-key="section-pin"]',
  );
  await expect(section.locator(".task-row-title")).toHaveText(["Other task"]);

  await pin.click();
  await expect(pinLabel).toHaveText("Pin task");
  await expect(pin.locator(PIN_ICON)).toHaveCount(1);
  await expect(pinnedGroup).toHaveCount(0);
  await expect(section.locator(".task-row-title")).toHaveText([
    "Pinned task",
    "Other task",
  ]);
  expect(requests).toEqual(["pin", "unpin"]);
});

test("holds the other Task actions while Archive runs, and frees them when Archive is refused", { tag: "@server-changes" }, async ({
  page,
}) => {
  const task = summaryTask(
    "thread_summary_archiving",
    "Archiving task",
    "repo-archiving",
    100,
  );
  await installSummaryFixture(page, [task]);
  let observeArchive;
  const archiveObserved = new Promise((resolve) => {
    observeArchive = resolve;
  });
  let refuseArchive;
  const archiveGate = new Promise((resolve) => {
    refuseArchive = resolve;
  });
  await page.route(`**/api/tasks/${task.taskId}/archive`, async (route) => {
    observeArchive();
    await archiveGate;
    await route.fulfill({
      status: 409,
      json: {
        error: {
          code: "managed_worktree_dirty",
          message: "managed worktree has uncommitted changes: /tmp/worktree",
          allowedActions: ["forceArchive"],
          worktreeId: "worktree-archiving",
        },
      },
    });
  });

  await page.goto(`/tasks/${task.taskId}`);
  await emitTaskDetailBootstrap(page, { ...summaryDetail(task), browserPrepared: true, previewCount: 3 });
  const summary = page.locator("caffold-task-detail-summary");
  await summary.getByRole("button", { name: /Task details/ }).click();
  const popover = summary.locator(".task-detail-popover");
  const row = (type) => popover.locator(`[data-task-info-action="${type}"]`);
  const description = (type) =>
    row(type).locator(".task-detail-action-description");
  const browser = popover.getByRole("link", { name: "Browser view", exact: true });
  await expect(row("pin")).toBeEnabled();
  await expect(browser).toBeVisible();
  await expect(row("fork")).toBeEnabled();

  await row("archive").click();
  await archiveObserved;
  await expect(row("archive").locator(".task-detail-action-label")).toHaveText(
    "Archiving...",
  );
  for (const type of ["pin", "previews", "view-browser", "fork"]) {
    await expect(row(type)).toBeDisabled();
    await expect(description(type)).toHaveText(
      "Unavailable while the Task is archiving.",
    );
  }

  refuseArchive();
  await expect(row("force-archive")).toBeVisible();
  await expect(browser).toHaveAttribute("href", `/tasks/${task.taskId}/browser`);
  await expect(row("pin")).toBeEnabled();
  await expect(description("pin")).toHaveText(
    "Keep it at the top of the Task list.",
  );
  await expect(row("fork")).toBeEnabled();
  await expect(description("fork")).toHaveText(
    "Copies the conversation, not the files, into a new Task.",
  );
});

test("a reopened Task confirms the current worktree even when its previous archive refusal arrives last", { tag: "@server-changes" }, async ({ page }) => {
  const task = summaryTask("archive_reopened", "Task to archive", "repo", 100);
  task.worktree.linked = true;
  const other = summaryTask("archive_other", "Other Task", "repo-other", 200);
  await installSummaryFixture(page, [task, other]);
  const archiveUrl = `/api/tasks/${task.taskId}/archive`;
  const firstRequest = Promise.withResolvers();
  const releaseFirst = Promise.withResolvers();
  let normalRequests = 0;
  await page.route(`**${archiveUrl}`, async (route) => {
    normalRequests++;
    if (normalRequests === 1) {
      firstRequest.resolve();
      await releaseFirst.promise;
      return route.fulfill({ status: 409, json: { error: {
        message: "Previous checkout is dirty", allowedActions: ["forceArchive"],
        worktreeId: "previous", worktreePath: "/managed/previous",
      } } });
    }
    return route.fulfill({ status: 409, json: { error: {
      message: "Current checkout is dirty", allowedActions: ["forceArchive"],
      worktreeId: "current", worktreePath: "/managed/current",
    } } });
  });
  const confirmed = [];
  await page.route(`**${archiveUrl}/force`, (route) => {
    confirmed.push(route.request().postDataJSON());
    return route.fulfill({ status: 400, json: { error: {
      code: "task_active", message: "Finish or stop the running Task before archiving it.",
    } } });
  });

  await page.goto(`/tasks/${task.taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task));
  const info = page.getByRole("button", { name: /^Task details/ });
  const actions = page.locator("caffold-task-detail-info-actions");
  const archive = actions.locator('[data-task-info-action="archive"]');
  const discard = actions.getByRole("button", { name: "Discard changes and archive", exact: true });

  // Keep the public intent's promise so the final confirmation follows the
  // old response being handled by Task Detail, including any resulting draw.
  const previousArchive = page.locator("caffold-task-detail").evaluate((detail) =>
    detail.archiveSelectedTask(),
  );
  await firstRequest.promise;

  await page.locator(`.task-row[data-task-id="${other.taskId}"]`).click();
  await emitTaskDetailBootstrap(page, summaryDetail(other));
  await page.locator(`.task-row[data-task-id="${task.taskId}"]`).click();
  await emitTaskDetailBootstrap(page, summaryDetail(task));
  await info.click();
  await archive.click();
  await expect(actions).toContainText("Current checkout is dirty");

  releaseFirst.resolve();
  await previousArchive;
  await discard.click();
  const dialog = formDialog(page, { name: "Discard changes and archive?", exact: true });
  await expect(dialog).toContainText("/managed/current");
  expect(confirmed).toEqual([]);
  await dialog.getByRole("button", { name: "Discard changes and archive", exact: true }).click();
  await info.click();
  await expect(actions).toContainText("Finish or stop the running Task before archiving it.");
  await expect(discard).toHaveCount(0);
  expect(confirmed).toEqual([{ expectedWorktreeId: "current" }]);
});

test("offers Open forked task in the fork dialog when the creation response reports unavailable details, and opens the claimed fork", { tag: "@server-steady" }, async ({ page }) => {
  const task = summaryTask("fork_response_source", "Source", "repo", 100);
  const child = summaryTask("fork_response_child", "Fork of Source", "repo", 101);
  await installSummaryFixture(page, [task]);
  await installFolders(page, { repo: [] });
  let requests = 0;
  await page.route(`**/api/tasks/${task.taskId}/fork`, route => {
    requests++;
    return route.fulfill({status:409,json:{error:{code:"task_fork_created",message:"The fork was created; details are temporarily unavailable.",createdTaskId:child.taskId}}});
  });
  await page.route(`**/api/tasks/${child.taskId}`, route => route.fulfill({json:summaryDetail(child)}));

  await page.goto(`/tasks/${task.taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task));
  const dialog = await openForkDialog(page);
  const submit = dialog.locator('[data-task-fork-action="fork"]');
  await submit.click();
  const error = dialog.locator(".error");
  await expect(error).toHaveText("The fork was created; details are temporarily unavailable.");
  const open = dialog.getByRole("link", { name: "Open forked task" });
  await expect(open).toHaveAttribute("href", `/tasks/${child.taskId}`);
  // Fork stays in its place, dimmed, so nothing forks again.
  await expect(submit).toBeDisabled();
  await expect(submit).toHaveText("Fork task");

  await open.click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${child.taskId}$`));
  expect(requests).toBe(1);
});

test("opens the fork it made when the screen could not open it, without forking again", { tag: "@server-steady" }, async ({
  page,
}) => {
  const rootPath = "repo-fork-handoff";
  const source = {
    ...summaryTask("thread_fork_handoff_source", "Source task", rootPath, 100),
    worktree: null,
  };
  const child = {
    ...summaryTask("thread_fork_handoff_child", "Fork of Source task", rootPath, 101),
    worktree: null,
  };
  const childDetail = summaryDetail(child);
  let requests = 0;
  await installSummaryFixture(page, [source]);
  await installFolders(page, { [rootPath]: [] });
  await page.route(`**/api/tasks/${source.taskId}/fork`, (route) => {
    requests += 1;
    return route.fulfill({
      json: createdTaskResponse(childDetail, {
        section: { id: "fixture-section-1", name: rootPath, repository: false },
        beforeSectionId: null,
        beforeTaskId: source.taskId,
      }),
    });
  });
  await page.route(
    new RegExp(`/api/tasks/${child.taskId}(?:\\?|$)`),
    (route) => route.fulfill({ json: childDetail }),
  );

  await page.goto(`/tasks/${source.taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(source));
  // Nothing takes up the created Task while this holds the handoff, as when
  // the Task screen cannot open it.
  await page.evaluate(() => {
    window.holdTaskHandoff = true;
    window.addEventListener("caffold:task-created", (event) => {
      if (window.holdTaskHandoff) {
        event.stopImmediatePropagation();
      }
    }, { capture: true });
  });
  const dialog = await openForkDialog(page);
  const submit = dialog.locator('[data-task-fork-action="fork"]');
  await submit.click();

  await expect(dialog.locator(".error")).toHaveText(
    "The forked Task was created but could not be opened. Retry to open the same Task.",
  );
  await expect(submit).toHaveText("Open forked task");
  await expect(submit).toBeEnabled();

  await page.evaluate(() => {
    window.holdTaskHandoff = false;
  });
  await submit.click();
  await expect(page).toHaveURL(new RegExp(`/tasks/${child.taskId}$`));
  await expect(dialog).toBeHidden();
  expect(requests).toBe(1);
});

test("Task details follow-up buttons place a small icon before the label, all at one gap", { tag: "@all-viewports" }, async ({
  page,
}) => {
  // The icon sits before the label on one line, and the frame leaves the same
  // space before the icon as after the label.
  const iconPlacement = (control) => control.evaluate((element) => {
    const frame = element.getBoundingClientRect();
    const icon = element.querySelector(":scope > span:first-child").getBoundingClientRect();
    const label = element.querySelector(":scope > span:last-child").getBoundingClientRect();
    return {
      iconBeforeLabel: icon.right <= label.left,
      centerOffset: Math.abs((icon.top + icon.bottom) / 2 - (label.top + label.bottom) / 2),
      insetDifference: Math.abs((icon.left - frame.left) - (frame.right - label.right)),
      iconSize: [icon.width, icon.height],
      gap: label.left - icon.right,
    };
  });

  await mockAgentModels(page);
  const { taskScenario } = await openCompletedTaskForReview(page);
  // An Archive refused over the worktree's changes hangs Discard changes and
  // archive under Archive.
  await page.route(`**/api/tasks/${taskScenario.taskId}/archive`, (route) =>
    route.fulfill({
      status: 409,
      json: {
        error: {
          code: "managed_worktree_dirty",
          message: "managed worktree has uncommitted changes: /tmp/worktree",
          allowedActions: ["forceArchive"],
          worktreeId: "worktree-follow-up",
        },
      },
    }),
  );
  await page.locator("caffold-task-detail-info .task-detail-info-button").click();
  await page.locator('.task-detail-popover [data-task-info-action="archive"]').click();
  const actions = page.locator(
    ".task-detail-popover .task-detail-action-under > .task-secondary-button",
  );
  await expect(actions.filter({ hasText: "Discard changes and archive" })).toBeVisible();

  const placements = [];
  for (const action of await actions.all()) {
    await expect(action.locator("svg")).toBeVisible();
    placements.push([(await action.innerText()).trim(), await iconPlacement(action)]);
  }

  const smallIcon = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.width = "var(--interface-icon-small-size)";
    document.body.append(probe);
    const width = probe.getBoundingClientRect().width;
    probe.remove();
    return width;
  });

  const [, first] = placements[0];
  for (const [label, placement] of placements) {
    expect(placement.iconBeforeLabel, label).toBe(true);
    expect(placement.centerOffset, label).toBeLessThanOrEqual(0.5);
    expect(placement.insetDifference, label).toBeLessThanOrEqual(0.5);
    expect(placement.iconSize, label).toEqual([smallIcon, smallIcon]);
    expect(placement.gap, label).toBeCloseTo(first.gap, 1);
  }
});

test("keeps the source selected and shows a fork failure in the dialog", { tag: "@server-steady" }, async ({
  page,
}) => {
  const taskId = "thread_summary_fork_failure";
  const task = {
    ...summaryTask(taskId, "Fork failure", "repo-fork-failure", 100),
    worktree: null,
  };
  await installSummaryFixture(page, [task]);
  await installFolders(page, { "repo-fork-failure": [] });
  await page.route(`**/api/tasks/${taskId}/fork`, (route) =>
    route.fulfill({
      status: 409,
      json: {
        error: {
          code: "task_fork_source_changed",
          message: "The source Task changed while Codex was forking it.",
        },
      },
    }),
  );

  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task));
  const dialog = await openForkDialog(page);
  const submit = dialog.locator('[data-task-fork-action="fork"]');
  await submit.click();

  await expect(dialog.locator(".error")).toHaveText(
    "The source Task changed while Codex was forking it.",
  );
  await expect(page).toHaveURL(new RegExp(`/tasks/${taskId}$`));
  await expect(submit).toBeEnabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
});

test("cancels Fork from the Review header by keyboard and returns focus to Task details", { tag: ["@server-steady", "@webkit"] }, async ({ page }) => {
  const task = {
    ...summaryTask("fork_from_review", "Source in Review", "repo-fork-review", 100),
    worktree: null,
  };
  await installSummaryFixture(page, [task]);
  await installFolders(page, { "repo-fork-review": [] });
  await page.goto(`/tasks/${task.taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task));
  await page.getByRole("button", { name: "Review", exact: true }).click();
  const review = page.locator("caffold-task-review");
  await expect(review).toBeVisible();

  const dialog = await openForkDialog(page);
  const cancel = dialog.getByRole("button", { name: "Cancel", exact: true });
  await cancel.focus();
  await page.keyboard.press("f");
  const cancelHint = dialog.locator("caffold-action-hint-dialog > dialog:modal")
    .getByRole("button", { name: / — Cancel$/ });
  await expect(cancelHint).toBeVisible();
  const code = await cancelHint.getAttribute("data-action-hint-code");
  await page.keyboard.type(code.toLowerCase());
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: /^Task details/ })).toBeFocused();
  await expect(review).toBeVisible();
});

test("shows a missing source reported by Fork in place of the Task", { tag: "@server-steady" }, async ({ page }) => {
  const task = summaryTask("gone_fork_source", "Missing fork source", "repo-fork-missing", 100);
  await installSummaryFixture(page, [task]);
  await installFolders(page, { "repo-fork-missing": [] });
  await page.route(`**/api/tasks/${task.taskId}/fork`, (route) =>
    route.fulfill({
      status: 404,
      json: { error: { code: "task_not_found", message: "Source Task is gone." } },
    }),
  );
  await page.goto(`/tasks/${task.taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task));
  const dialog = await openForkDialog(page);
  await dialog.getByRole("button", { name: "Fork task", exact: true }).click();
  await expect(page.locator("caffold-task-absence")).toContainText("Task not found");
  await expect(dialog).toBeHidden();
});

test("uses light-dismiss review popovers and preserves them across same-Task sync", { tag: "@all-viewports" }, async ({
  page,
}, testInfo) => {
  const taskId = "thread_summary_review_popovers";
  const task = summaryTask(
    taskId,
    "Stable review popovers",
    "repo-review-popovers",
    100,
  );
  await installSummaryFixture(page, [task]);

  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task));
  const summary = page.locator("caffold-task-detail-summary");
  const detailHeader = page.locator(".detail-layout-summary");
  const gitTrigger = detailHeader.getByRole("button", {
    name: "Open Git and GitHub",
  });
  const infoTrigger = summary.getByRole("button", { name: /Task details/ });
  const gitPopover = detailHeader.locator(
    "caffold-task-detail-git > .task-git-popover",
  );
  const infoPopover = summary.locator(".task-detail-popover");

  const [gitTarget, gitId] = await Promise.all([
    gitTrigger.getAttribute("popovertarget"),
    gitPopover.getAttribute("id"),
  ]);
  expect(gitTarget).toBe(gitId);
  await expect(gitPopover).toHaveAttribute("popover", "auto");
  await expect(gitPopover).toHaveAttribute("role", "group");
  await expect(detailHeader.getByRole("menuitem", { includeHidden: true })).toHaveCount(
    0,
  );

  await detailHeader.evaluate((element) => {
    const git = element.querySelector("caffold-task-detail-git");
    window.__taskReviewPopoverNodes = {
      git,
      gitTrigger: git.shadowRoot.querySelector(".task-git-button"),
      gitPopover: git.shadowRoot.querySelector(".task-git-popover"),
    };
    window.__taskReviewSummaryIntents = [];
    element.addEventListener("caffold:task-detail-summary-intent", (event) => {
      window.__taskReviewSummaryIntents.push(event.detail?.type ?? null);
    });
  });

  await gitTrigger.click();
  await expect(gitPopover).toBeVisible();
  await expect(gitPopover.getByRole("button")).toHaveText([
    "Compare", "Log", "Pull Requests", "Issues",
  ]);
  await infoTrigger.click();
  await expect(gitPopover).toBeHidden();
  await expect(infoPopover).toBeVisible();
  // On a phone Task details spreads under its button over the actions row, so
  // it closes from its own button before Git opens.
  if (testInfo.project.name === "phone") {
    await infoTrigger.click();
    await expect(infoPopover).toBeHidden();
  }
  await gitTrigger.click();
  await expect(infoPopover).toBeHidden();
  await expect(gitPopover).toBeVisible();

  const renamedTask = {
    ...task,
    title: "Canonical review popover update",
    updatedMs: task.updatedMs + 1,
    recencyMs: task.recencyMs + 1,
  };
  await emitSummarySync(
    page,
    taskId,
    summaryDetail(renamedTask, 2),
    "review-popover-update",
  );
  await expect(summary.locator(".task-detail-heading > h2")).toHaveText(
    "Canonical review popover update",
  );
  await expect(gitPopover).toBeVisible();
  expect(
    await detailHeader.evaluate((element) => {
      const nodes = window.__taskReviewPopoverNodes;
      const git = element.querySelector("caffold-task-detail-git");
      return {
        git: nodes.git === git,
        gitTrigger:
          nodes.gitTrigger === git.shadowRoot.querySelector(".task-git-button"),
        gitPopover:
          nodes.gitPopover === git.shadowRoot.querySelector(".task-git-popover"),
      };
    }),
  ).toEqual({
    git: true,
    gitTrigger: true,
    gitPopover: true,
  });

  const taskUrl = page.url();
  await page.locator(".task-conversation-scroll").click({
    position: { x: 8, y: 8 },
  });
  await expect(gitPopover).toBeHidden();
  expect(page.url()).toBe(taskUrl);
  expect(
    await page.evaluate(() => window.__taskReviewSummaryIntents),
  ).toEqual([]);

  await gitTrigger.click();
  const compareAction = gitPopover.getByRole("button", {
    name: "Compare",
    exact: true,
  });
  await compareAction.focus();
  await expect(compareAction).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(gitPopover).toBeHidden();
  await expect(gitTrigger).toBeFocused();

  await gitTrigger.click();
  await emitSummarySync(
    page, taskId, summaryDetail({ ...renamedTask, worktree: null }, 3),
    "repository-removed",
  );
  await expect(gitTrigger).toBeHidden();
  await expect.poll(() => gitPopover.evaluate((element) => element.matches(":popover-open"))).toBe(false);

  await infoTrigger.click();
  await expect(infoPopover).toBeVisible();
  const settings = page.getByRole("button", { name: /^Settings/ });
  if (testInfo.project.name === "phone") {
    await page.getByRole("button", { name: "Back to tasks" }).click();
    await expect(page).toHaveURL("/");
  } else {
    await expect(settings).toBeVisible();
    await settings.click();
    await expect(page).toHaveURL(/\/settings(?:\/appearance)?$/);
  }
  await expect(infoPopover).toBeHidden();
});

test("closes the repository menu when the keyboard selects another Task in the same repository", { tag: "@server-changes" }, async ({ page }) => {
  const first = summaryTask("thread_first", "First task", "shared-repo", 100);
  const second = summaryTask("thread_second", "Second task", "shared-repo", 200);
  await installSummaryFixture(page, [first, second]);
  await page.goto(`/tasks/${first.taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(first));
  const header = page.locator(".detail-layout-summary");
  const trigger = header.getByRole("button", { name: "Open Git and GitHub" });
  const menu = header.getByRole("group", { name: "Git and GitHub actions" });
  await trigger.click();
  await expect(menu).toBeVisible();
  const otherTask = page.locator(`.task-row[data-task-id="${second.taskId}"]`);
  await otherTask.focus();
  await expect(menu).toBeVisible();
  await otherTask.press("Enter");
  await expect(page).toHaveURL(`/tasks/${second.taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(second));
  await expect(trigger).toBeEnabled();
  await expect(menu).toBeHidden();
});

// The box of a menu of icon-and-name items, one item's placement inside it,
// and the divider between groups, measured from the menu's own edges.
function actionMenuGeometry(menu) {
  const box = menu.getBoundingClientRect();
  const style = getComputedStyle(menu);
  const items = [...menu.children].filter((child) => child.localName === "button");
  const rows = items.map((item) => {
    const row = item.getBoundingClientRect();
    const icon = item.querySelector("svg").getBoundingClientRect();
    const name = item.querySelector(":scope > span:not(.sr-only)").getBoundingClientRect();
    const itemStyle = getComputedStyle(item);
    return JSON.stringify({
      inset: row.left - box.left,
      height: row.height,
      icon: [icon.left - row.left, icon.top - row.top, icon.width, icon.height],
      name: [name.left - row.left, name.top - row.top],
      text: [itemStyle.fontSize, itemStyle.lineHeight, itemStyle.color],
      radius: itemStyle.borderRadius,
    });
  });
  const divider = menu.querySelector(":scope > hr");
  const line = divider.getBoundingClientRect();
  return {
    box: [style.padding, style.borderTopWidth, style.borderTopColor, style.borderRadius],
    surface: [style.backgroundColor, style.boxShadow],
    ends: [
      items[0].getBoundingClientRect().top - box.top,
      box.bottom - items.at(-1).getBoundingClientRect().bottom,
    ],
    rows: [...new Set(rows)],
    divider: [
      line.top - divider.previousElementSibling.getBoundingClientRect().bottom,
      divider.nextElementSibling.getBoundingClientRect().top - line.bottom,
      line.left - box.left,
      box.right - line.right,
      line.height,
      getComputedStyle(divider).backgroundColor,
    ],
  };
}

test("draws the repository menu as the Task list actions menu draws its items", { tag: "@all-viewports" }, async ({
  page,
}) => {
  const task = summaryTask("thread_summary_menu_parity", "Menu parity", "repo-menu-parity", 100);
  await installSummaryFixture(page, [task]);

  await page.goto("/tasks");
  const navigator = page.locator("caffold-task-navigator");
  await expect(navigator.locator(".task-row")).toHaveCount(1);
  await navigator.getByRole("button", { name: "Task list actions" }).click();
  const tasksMenu = navigator.locator(".task-list-actions-popover");
  await expect(tasksMenu.locator("button svg")).toHaveCount(3);
  const tasksGeometry = await tasksMenu.evaluate(actionMenuGeometry);
  expect(tasksGeometry.rows).toHaveLength(1);
  await page.keyboard.press("Escape");
  await expect(tasksMenu).toBeHidden();

  await page.goto(`/tasks/${task.taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task));
  const header = page.locator(".detail-layout-summary");
  await header.getByRole("button", { name: "Open Git and GitHub" }).click();
  const gitMenu = header.locator("caffold-task-detail-git > .task-git-popover");
  await expect(gitMenu.locator("button svg")).toHaveCount(4);
  expect(await gitMenu.evaluate(actionMenuGeometry)).toEqual(tasksGeometry);
});

test("keeps the task info spinner stable across equivalent detail activity", { tag: "@server-changes" }, async ({
  page,
}) => {
  const taskId = "thread_summary_spinner_equivalent";
  const task = {
    ...summaryTask(taskId, "Stable info spinner", "repo-spinner", 100),
    ...canonicalTaskState("active", {
      turnId: "turn_summary_spinner_equivalent",
      latestTurnStatus: "inProgress",
    }),
    worktree: null,
  };
  await installSummaryFixture(page, [task]);

  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task));
  const infoButton = page.locator(
    "caffold-task-detail-summary .task-detail-info-button",
  );
  await expect(infoButton.locator(".task-status-spinner")).toHaveCount(1);
  await infoButton.evaluate((button) => {
    const records = [];
    const observer = new MutationObserver((mutations) => {
      records.push(...mutations);
    });
    observer.observe(button, {
      attributes: true,
      characterData: true,
      childList: true,
      subtree: true,
    });
    window.__taskInfoStatusProbe = {
      button,
      chip: button.querySelector(":scope > .task-status-chip"),
      spinner: button.querySelector(".task-status-spinner"),
      observer,
      records,
    };
  });

  await emitSummarySync(
    page,
    taskId,
    summaryDetail(task, 2),
    "equivalent-status-update",
  );
  const renamedTask = {
    ...task,
    title: "Renamed stable info spinner",
    updatedMs: task.updatedMs + 1,
    recencyMs: task.recencyMs + 1,
  };
  await emitSummarySync(
    page,
    taskId,
    summaryDetail(renamedTask, 3),
    "unrelated-summary-update",
  );
  await expect(
    page.locator("caffold-task-detail-summary .task-detail-heading > h2"),
  ).toHaveText("Renamed stable info spinner");
  await page.evaluate((taskId) => {
    const source = window.__taskSummaryEventSources.find((candidate) =>
      candidate.url.includes(`/api/tasks/${taskId}/stream`),
    );
    source.emit("task-event", {
      taskId,
      revision: 4,
      eventRevision: 4,
      event: {
        id: "event_summary_spinner_equivalent",
        taskId,
        type: "assistant_message",
        summary: "Assistant response",
        payload: {
          turnId: "turn_summary_spinner_equivalent",
          text: "Only the conversation changed.",
        },
        position: { anchorMs: 101, index: 0 },
      },
    });
    window.dispatchEvent(new CustomEvent("caffold:icons-ready"));
  }, taskId);
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );

  expect(
    await infoButton.evaluate((button) => {
      const probe = window.__taskInfoStatusProbe;
      probe.observer.disconnect();
      return {
        buttonPreserved: probe.button === button,
        chipPreserved:
          probe.chip === button.querySelector(":scope > .task-status-chip"),
        mutationCount: probe.records.length,
        spinnerPreserved:
          probe.spinner === button.querySelector(".task-status-spinner"),
      };
    }),
  ).toEqual({
    buttonPreserved: true,
    chipPreserved: true,
    mutationCount: 0,
    spinnerPreserved: true,
  });
});

test("keeps canonical task status stable while the detail transport reconnects", { tag: "@server-changes" }, async ({
  page,
}) => {
  const taskId = "thread_summary_spinner_reconnecting";
  const task = {
    ...summaryTask(taskId, "Reconnecting info spinner", "repo-spinner", 100),
    ...canonicalTaskState("active", {
      turnId: "turn_summary_spinner_reconnecting",
      latestTurnStatus: "inProgress",
    }),
    worktree: null,
  };
  await installSummaryFixture(page, [task]);

  await page.goto(`/tasks/${taskId}`);
  await emitTaskDetailBootstrap(page, summaryDetail(task));
  const infoButton = page.locator(
    "caffold-task-detail-summary .task-detail-info-button",
  );
  const statusChip = infoButton.locator(":scope > .task-status-chip");
  const statusText = page.locator(
    'caffold-task-detail-summary [data-task-info-field="status"]',
  );
  await expect(statusChip).toHaveAttribute("data-status", "running");
  await infoButton.evaluate((button) => {
    window.__taskInfoStatusNodes = {
      chip: button.querySelector(":scope > .task-status-chip"),
      spinner: button.querySelector(".task-status-spinner"),
    };
  });

  await page.evaluate((taskId) => {
    const source = window.__taskSummaryEventSources.find((candidate) =>
      candidate.url.includes(`/api/tasks/${taskId}/stream`),
    );
    source.emitError();
  }, taskId);
  await expect(statusChip).toHaveAttribute("data-status", "running");
  await expect(statusChip).toHaveAttribute("aria-label", "running");
  await expect(infoButton).toHaveAttribute(
    "aria-label",
    "Task details, active",
  );
  await expect(infoButton).toHaveAttribute("title", "Status: active");
  await expect(statusText).toHaveText("active");
  await expect(
    page.locator(
      '.app-foreground-recovery[data-recovery-state="reconnecting"]',
    ),
  ).toContainText("Reconnecting to Caffold server");
  expect(
    await infoButton.evaluate((button) => ({
      chipPreserved:
        window.__taskInfoStatusNodes.chip ===
        button.querySelector(":scope > .task-status-chip"),
      spinnerPreserved:
        window.__taskInfoStatusNodes.spinner ===
        button.querySelector(".task-status-spinner"),
    })),
  ).toEqual({ chipPreserved: true, spinnerPreserved: true });

  await emitTaskDetailBootstrap(page, summaryDetail(task));
  await expect(page.locator(".app-foreground-recovery")).toBeHidden();
  await expect(statusChip).toHaveAttribute("data-status", "running");
  await expect(statusChip).toHaveAttribute("aria-label", "running");
  await expect(infoButton).toHaveAttribute(
    "aria-label",
    "Task details, active",
  );
  await expect(infoButton).toHaveAttribute("title", "Status: active");
  await expect(statusText).toHaveText("active");
  expect(
    await infoButton.evaluate((button) => ({
      chipPreserved:
        window.__taskInfoStatusNodes.chip ===
        button.querySelector(":scope > .task-status-chip"),
      spinnerPreserved:
        window.__taskInfoStatusNodes.spinner ===
        button.querySelector(".task-status-spinner"),
    })),
  ).toEqual({ chipPreserved: true, spinnerPreserved: true });

  const idleTask = {
    ...task,
    ...canonicalTaskState("idle", { latestTurnStatus: "completed" }),
  };
  await emitSummarySync(
    page,
    taskId,
    summaryDetail(idleTask, 2),
    "completed-status-update",
  );
  await expect(infoButton.locator(".task-status-chip")).toHaveCount(0);
  await expect(infoButton.locator(".task-status-spinner")).toHaveCount(0);
  await expect(infoButton.locator(".task-action-icon")).toHaveCount(1);
  await expect(infoButton).toHaveAttribute("title", "Status: idle");
});

test("draws the task info status chip without the pill border, like the Task list", { tag: "@server-steady" }, async ({
  page,
}) => {
  const states = {
    running: canonicalTaskState("active", { turnId: "turn_summary_chip_running" }),
    waiting_for_approval: canonicalTaskState("active", {
      activeFlags: ["waitingOnApproval"],
    }),
    waiting_on_user_input: canonicalTaskState("active", {
      activeFlags: ["waitingOnUserInput"],
    }),
    failed: canonicalTaskState("systemError"),
  };
  const cases = Object.entries(states).map(([status, state], index) => [status, {
    ...summaryTask(`thread_summary_chip_${status}`, `Chip ${status}`, "repo-chip", 100 + index),
    ...state,
    worktree: null,
  }]);
  await installSummaryFixture(page, cases.map(([, task]) => task));

  for (const [status, task] of cases) {
    await page.goto(`/tasks/${task.taskId}`);
    await emitTaskDetailBootstrap(page, summaryDetail(task));
    const detailChip = page.locator(
      "caffold-task-detail-summary .task-detail-info-button > .task-status-chip",
    );
    const rowChip = page.locator(
      `.task-row[data-task-id="${task.taskId}"] .task-status-chip`,
    );
    await expect(detailChip).toHaveAttribute("data-status", status);
    await expect(rowChip).toHaveAttribute("data-status", status);
    const [detail, row] = await Promise.all(
      [detailChip, rowChip].map((chip) =>
        chip.evaluate((element) => {
          const style = getComputedStyle(element);
          return {
            borderWidth: style.borderWidth,
            backgroundColor: style.backgroundColor,
          };
        }),
      ),
    );
    expect(detail.borderWidth).toBe("0px");
    expect(detail.borderWidth).toBe(row.borderWidth);
    if (status === "running") {
      expect(detail.backgroundColor).toBe("rgba(0, 0, 0, 0)");
      expect(detail.backgroundColor).toBe(row.backgroundColor);
    }
  }
});

test(
  "task previews keep the open popover stable and refresh the open list on count changes",
  { tag: ["@server-changes", "@webkit"] },
  async ({ page }) => {
    const task = summaryTask("thread_summary_previews", "Calendar", "calendar", 100);
    const { taskId } = task;
    await installSummaryFixture(page, [task]);
    let reads = 0;
    await page.route(`**/api/tasks/${taskId}/previews`, (route) => {
      reads++;
      if (reads === 1) {
        return route.fulfill({ status: 503, json: { error: { message: "offline" } } });
      }
      return route.fulfill({
        json: [
          { previewId: "week", title: "Week", description: "", url: null },
          { previewId: "day", title: "Day", description: "", url: null },
        ],
      });
    });
    await page.goto(`/tasks/${taskId}`);
    await emitTaskDetailBootstrap(page, { ...summaryDetail(task), previewCount: 0 });

    const trigger = page.getByRole("button", { name: /Task details/ });
    const actions = page.locator("caffold-task-detail-info-actions");
    const action = actions.locator('[data-task-info-action="previews"]');
    await trigger.click();
    await expect(actions).toBeVisible();
    await expect(action).toHaveCount(0);
    const before = await actions.boundingBox();
    await page.evaluate((state) => {
      window.__caffoldTaskSse.source(state.taskId).emit("task-state", state);
    }, { taskId, task, provider: "codex", revision: 2, previewCount: 1 });
    await expect.poll(() => actions.evaluate((el) => el.snapshot.previewCount)).toBe(1);
    await expect(action).toHaveCount(0);
    expect(await actions.boundingBox()).toEqual(before);
    await page.keyboard.press("Escape");

    await trigger.click();
    await expect(action).toContainText("Web previews (1)");
    const muted = await action
      .locator(".task-detail-action-description")
      .evaluate((el) => getComputedStyle(el).color);
    await expect(action.getByText("(1)", { exact: true })).toHaveCSS("color", muted);
    await expect(action.locator(".task-detail-action-label")).not.toHaveCSS("color", muted);
    expect(reads).toBe(0);

    await action.press("Enter");
    const list = page.locator("caffold-preview-dialog");
    await expect(list.getByRole("alert")).toHaveText("Could not load web previews.");
    await expect(list.getByText("No web previews yet")).toHaveCount(0);
    expect(reads).toBe(1);

    const recover = (revision, previewCount) =>
      emitSummarySync(
        page,
        taskId,
        { ...summaryDetail(task, revision), previewCount },
        "stream-recovery",
      );
    await recover(3, 1);
    await expect(list.getByRole("alert")).toBeVisible();
    await recover(4, 2);
    await expect(list.getByRole("button", { name: /Delete.*(Week|Day)/ })).toHaveCount(2);
    await expect(list.getByRole("alert")).toHaveCount(0);
    expect(reads).toBe(2);
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await recover(5, 0);
    await expect.poll(() => actions.evaluate((el) => el.snapshot.previewCount)).toBe(0);
    await trigger.click();
    await expect(actions).toBeVisible();
    await expect(action).toHaveCount(0);
    expect(reads).toBe(2);
  },
);

test(
  "task previews refresh once when state arrives before the last delete response",
  { tag: ["@all-viewports", "@webkit"] },
  async ({ page }, testInfo) => {
    const task = summaryTask("thread_summary_delete", "Calendar", "calendar", 100);
    const { taskId } = task;
    await installSummaryFixture(page, [task]);
    const path = `**/api/tasks/${taskId}/previews`;
    const row = { previewId: "week", title: "Week", description: "", url: null };
    const started = Promise.withResolvers();
    const response = Promise.withResolvers();
    let reads = 0;
    let rows = [row];
    await page.route(path, (route) => {
      reads++;
      return route.fulfill({ json: rows });
    });
    await page.route(`${path}/week`, async (route) => {
      rows = [];
      started.resolve();
      await response.promise;
      await route.fulfill({ json: { previewId: "week", filesRemoved: false } });
    });
    await page.goto(`/tasks/${taskId}`);
    await emitTaskDetailBootstrap(page, { ...summaryDetail(task), previewCount: 1 });
    const trigger = page.getByRole("button", { name: /Task details/ });
    await trigger.click();
    const action = page.locator('[data-task-info-action="previews"]');
    await action.click();
    const list = page.locator("caffold-preview-dialog");
    await list.getByRole("button", { name: /Delete.*Week/ }).click();
    const confirm = formDialog(page, { name: /Delete.*Week/ });
    await confirm.getByRole("button", { name: "Delete", exact: true }).click();
    await started.promise;
    try {
      await page.evaluate((state) => {
        window.__caffoldTaskSse.source(state.taskId).emit("task-state", state);
      }, { taskId, task, provider: "codex", revision: 2, previewCount: 0 });
      await expect(list.getByText("No web previews yet")).toBeAttached();
      await expect(confirm).toBeVisible();
    } finally {
      response.resolve();
    }
    await expect(confirm).toBeHidden();
    await expect(list.getByRole("alert")).toContainText("Some files could not be deleted");
    await expect(list.getByText("No web previews yet")).toBeVisible();
    await expect(list.getByText(/calendar loading/)).toBeVisible();
    await expect(list.locator(".list")).toBeFocused();
    expect(reads).toBe(2);
    await captureReviewScreenshot(page, testInfo, "preview-empty");
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await trigger.click();
    await expect(page.locator('[data-task-info-action="pin"]')).toBeVisible();
    await expect(action).toHaveCount(0);
  },
);
